// WP-04：飞书日历同步（基于本机 lark-cli calendar）。
//
// 设计原则：
//   - 单向权威同步：工作台案件期限（_case_state.json）→ 飞书日历
//   - 幂等映射账本：~/.zcode/r-lawdesk/feishu-calendar-sync.json
//     键为 `${projectId}:${deadlineId}` → `{ eventId, hash, calendarId, ... }`
//   - 严格隔离安全边界：只对映射账本内已登记的 eventId 执行 +update / +delete，
//     绝不触碰用户个人原生飞书日程；支持 dryRun 预演与 onClose ('mark' | 'delete')。
//   - 零外部 npm 依赖，支持 execImpl 注入以便单测。

import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { escapeCmdArg, findBin } from './ocr.mjs';

import {
  deadlinesOf,
  HOME,
  isScheduleDeadline,
  nowIso,
  readJson,
  resolveProject,
  scanProjects,
  today,
  withFileLock,
  writeJsonAtomic,
} from './store.mjs';

export const DEFAULT_LEDGER_PATH = () => path.join(HOME, 'feishu-calendar-sync.json');
const CLOSED_PREFIX = '[已办结]';

// ---------------------------------------------------------------- 基础工具

function localTzOffset() {
  const off = -new Date().getTimezoneOffset();
  const sign = off >= 0 ? '+' : '-';
  const pad = (n) => String(Math.trunc(Math.abs(n))).padStart(2, '0');
  return `${sign}${pad(off / 60)}:${pad(off % 60)}`;
}

/** 将 YYYY-MM-DD 转为当天上午 09:00–09:30 的 ISO 8601 时间段。 */
function deadlineWindow(dateStr, tz = localTzOffset()) {
  const d = String(dateStr || '').slice(0, 10);
  return {
    start: `${d}T09:00:00${tz}`,
    end: `${d}T09:30:00${tz}`,
  };
}

/** 默认 lark-cli 调用器（Windows 优先直调 npm 全局 run.js；兜底使用 cmd.exe /d /s /c + windowsVerbatimArguments 零 shell 注入）。 */
export function defaultExecImpl(bin, args, { timeout = 30_000, cwd } = {}) {
  return new Promise((resolve) => {
    const isWin = process.platform === 'win32';
    let cmd = bin;
    let finalArgs = args;
    let extraOpts = {};

    if (isWin && bin === 'lark-cli') {
      const npmRunJs = process.env.APPDATA
        ? path.join(process.env.APPDATA, 'npm', 'node_modules', '@larksuite', 'cli', 'scripts', 'run.js')
        : '';
      if (npmRunJs && fs.existsSync(npmRunJs)) {
        cmd = process.execPath;
        finalArgs = [npmRunJs, ...args];
      } else {
        const foundCmd = findBin('lark-cli') || 'lark-cli.cmd';
        const line = [`"${String(foundCmd).replace(/"/g, '')}"`.replace(/[()%!^"<>&|]/g, '^$&'), ...args.map(escapeCmdArg)].join(' ');
        cmd = process.env.ComSpec || 'cmd.exe';
        finalArgs = ['/d', '/s', '/c', `"${line}"`];
        extraOpts = { windowsVerbatimArguments: true };
      }
    } else if (isWin && /\.(cmd|bat)$/i.test(bin)) {
      const line = [`"${String(bin).replace(/"/g, '')}"`.replace(/[()%!^"<>&|]/g, '^$&'), ...args.map(escapeCmdArg)].join(' ');
      cmd = process.env.ComSpec || 'cmd.exe';
      finalArgs = ['/d', '/s', '/c', `"${line}"`];
      extraOpts = { windowsVerbatimArguments: true };
    }

    execFile(
      cmd,
      finalArgs,
      {
        timeout,
        cwd,
        windowsHide: true,
        shell: false,
        maxBuffer: 10 * 1024 * 1024,
        encoding: 'utf8',
        ...extraOpts,
      },
      (err, stdout = '', stderr = '') => {
        const code = err ? (typeof err.code === 'number' ? err.code : 1) : 0;
        resolve({
          code,
          stdout: String(stdout || ''),
          stderr: String(stderr || (err && !stderr ? err.message : '')),
        });
      },
    );
  });
}

async function runLark(args, { execImpl = defaultExecImpl, larkBin = 'lark-cli', timeout = 30_000 } = {}) {
  const res = await execImpl(larkBin, args, { timeout });
  const stdout = String(res?.stdout || '').trim();
  const stderr = String(res?.stderr || '').trim();
  const code = typeof res?.code === 'number' ? res.code : 0;
  let json = null;
  if (stdout) {
    try {
      json = JSON.parse(stdout);
    } catch {
      // 某些 CLI 输出前面可能夹带提示行，尝试取最后一个 JSON 对象/数组
      const idx = stdout.indexOf('{');
      const idxArr = stdout.indexOf('[');
      const start = idx >= 0 && (idxArr < 0 || idx < idxArr) ? idx : idxArr;
      if (start >= 0) {
        try { json = JSON.parse(stdout.slice(start)); } catch { /* ignore */ }
      }
    }
  }
  return { ok: code === 0, code, stdout, stderr, json };
}

/** 从 lark-cli 返回的 JSON 中提取 event_id。 */
function extractEventId(json) {
  if (!json || typeof json !== 'object') return '';
  return String(
    json.event_id
    || json.eventId
    || json.id
    || json.data?.event?.event_id
    || json.data?.event_id
    || json.event?.event_id
    || '',
  ).trim();
}

/**
 * `calendar +update` 的命令参数。统一带 --skip-room-check：工作台日程从不带会议室参会人，而 lark-cli 1.0.101
 * 默认先调会议室可用性预检接口（/calendar/v4/freebusy/room_availability_check，实测 404），不带该开关每次更新都会失败。
 */
function buildUpdateArgs(eventId, payload, calendarId) {
  const args = [
    'calendar', '+update', '--skip-room-check',
    '--event-id', eventId,
    '--summary', payload.summary,
    '--start', payload.start,
    '--end', payload.end,
    '--description', payload.description,
    '--format', 'json',
  ];
  if (calendarId && calendarId !== 'primary') args.push('--calendar-id', calendarId);
  return args;
}

/** 执行 +update；lark-cli 版本不认识 --skip-room-check 时（参数解析阶段即报错、未发出请求）去掉该开关重试一次。 */
async function runLarkUpdate(args, opts) {
  const res = await runLark(args, opts);
  if (res.ok || !/unknown (flag|shorthand flag)/i.test(`${res.stderr}\n${res.stdout}`)) return res;
  return runLark(args.filter((a) => a !== '--skip-room-check'), opts);
}

/** 飞书侧这条日程已被手动删除：飞书留有只读墓碑（+get 仍能读到 status=cancelled），但改、删都报 code 193003 event is deleted。
 *  对账本映射来说等同「飞书里已经没有了」：该标办结/该撤销的直接移出账本，期限本身还活跃的按新建处理。 */
function isEventGone(res) {
  return /193003|event is deleted/i.test(`${res.stdout}\n${res.stderr}`);
}

/** 构造日历事件载荷与内容哈希。 */
function buildEventPayload(project, deadline, { calendarId = 'primary', closed = false, tz } = {}) {
  const catLabel = project.category_label || project.category || '案件';
  const baseSummary = `[${catLabel}] ${project.name} · ${deadline.title}`;
  const summary = closed ? `${CLOSED_PREFIX} ${baseSummary}` : baseSummary;
  const { start, end } = deadlineWindow(deadline.date, tz);
  const descLines = [
    `项目：${project.name}`,
    project.case_number ? `案号：${project.case_number}` : '',
    project.court ? `机构：${project.court}` : '',
    deadline.basis ? `依据：${deadline.basis}` : '',
    `核验：${deadline.verified ? '已人工核验' : '待回原件核验'}`,
    `状态：${closed ? '已办结' : '进行中'}`,
    project.root ? `目录：${project.root}` : '',
    `[r-lawdesk:${project.id}:${deadline.id}]`,
  ].filter(Boolean);
  const description = descLines.join('\n');
  const hash = crypto
    .createHash('sha256')
    .update(JSON.stringify({ calendarId, summary, start, end, description, closed }))
    .digest('hex')
    .slice(0, 16);
  return { summary, start, end, description, hash };
}

export function readFeishuLedger(ledgerPath = DEFAULT_LEDGER_PATH()) {
  const raw = readJson(ledgerPath, null);
  if (!raw || typeof raw !== 'object') {
    return { version: 1, lastSyncAt: '', entries: {} };
  }
  const entries = raw.entries && typeof raw.entries === 'object' ? raw.entries : {};
  return { version: raw.version || 1, lastSyncAt: raw.lastSyncAt || '', entries };
}

function writeLedger(ledgerPath, ledger) {
  fs.mkdirSync(path.dirname(ledgerPath), { recursive: true });
  withFileLock(ledgerPath, () => {
    writeJsonAtomic(ledgerPath, ledger, { backup: true });
  });
}

// ---------------------------------------------------------------- 同步互斥锁
// 各会话各有一个工作台服务进程：开了自动同步后，两个进程同时同步会「读账本→各改各的→整表回写」互相覆盖，
// 丢掉的映射会让下次同步在飞书里重复建日程。整次同步（含中间的 lark-cli 调用）用锁目录串行化；
// store.withFileLock 只适合毫秒级临界区（30s 就会被破门），这里是长操作，自带心跳续期。

const SYNC_LOCK_STALE_MS = 30_000;
const SYNC_LOCK_HEARTBEAT_MS = 5_000;
const SYNC_LOCK_WAIT_MS = 180_000;

async function withSyncLock(ledgerPath, fn) {
  const lockPath = `${ledgerPath}.sync-lock`;
  const ownerPath = path.join(lockPath, 'owner.json');
  fs.mkdirSync(path.dirname(lockPath), { recursive: true });
  const beat = () => {
    try { fs.writeFileSync(ownerPath, `${JSON.stringify({ pid: process.pid, at: Date.now() })}\n`); } catch { /* 心跳写失败不影响互斥 */ }
  };
  const waitUntil = Date.now() + SYNC_LOCK_WAIT_MS;
  for (;;) {
    try {
      fs.mkdirSync(lockPath);
      break;
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      // 与 store.withFileLock 同一套破门规则：锁目录与 owner 心跳都陈旧（持锁进程已死）才回收
      let stale = false;
      try {
        if (Date.now() - fs.statSync(lockPath).mtimeMs > SYNC_LOCK_STALE_MS) {
          const ow = readJson(ownerPath, null);
          stale = !ow?.at || Date.now() - ow.at > SYNC_LOCK_STALE_MS;
        }
      } catch { stale = false; }
      if (stale) {
        const hostage = `${lockPath}.stale-${process.pid}-${Date.now()}`;
        try {
          fs.renameSync(lockPath, hostage);
          fs.rmSync(hostage, { recursive: true, force: true });
          continue;
        } catch { /* 别人先破，继续等 */ }
      }
      if (Date.now() > waitUntil) throw new Error('另一次飞书日历同步长时间未结束，本次放弃；若持续出现，请关闭其他会话后重试');
      await new Promise((r) => setTimeout(r, 200));
    }
  }
  beat();
  const timer = setInterval(beat, SYNC_LOCK_HEARTBEAT_MS);
  try {
    return await fn();
  } finally {
    clearInterval(timer);
    try { fs.rmSync(lockPath, { recursive: true, force: true }); } catch { /* */ }
  }
}

/**
 * 按账本键精确撤销并删除飞书日历事件（严格隔离：只处理映射账本内已登记的 eventId，绝不触碰未映射的个人日程）。
 *
 * @param {string[]} keys 账本键列表（`${projectId}:${deadlineId}`）
 * @param {object} [options]
 * @param {string} [options.ledgerPath]
 * @param {boolean} [options.dryRun]
 * @param {string} [options.reason]
 * @param {Function} [options.execImpl]
 * @param {string} [options.larkBin]
 */
export async function revokeFeishuLedgerEntries(keys, options = {}) {
  if (options.dryRun) return revokeUnlocked(keys, options);
  return withSyncLock(options.ledgerPath || DEFAULT_LEDGER_PATH(), () => revokeUnlocked(keys, options));
}

async function revokeUnlocked(keys, options = {}) {
  const {
    ledgerPath = DEFAULT_LEDGER_PATH(),
    dryRun = false,
    reason = 'ineligible_non_litigation',
    execImpl = defaultExecImpl,
    larkBin = 'lark-cli',
  } = options;

  const ledger = readFeishuLedger(ledgerPath);
  const nextEntries = { ...ledger.entries };
  const actions = [];
  const errors = [];
  let revoked = 0;
  let failed = 0;

  for (const key of new Set((Array.isArray(keys) ? keys : []).map((k) => String(k || '')).filter(Boolean))) {
    const entry = nextEntries[key];
    if (!entry || !entry.eventId) continue;
    const targetCal = entry.calendarId || 'primary';
    const args = ['calendar', '+delete', '--event-id', entry.eventId, '--yes', '--format', 'json'];
    if (targetCal && targetCal !== 'primary') args.push('--calendar-id', targetCal);

    if (dryRun) {
      revoked++;
      actions.push({
        action: 'revoke',
        dryRun: true,
        reason,
        key,
        eventId: entry.eventId,
        calendarId: targetCal,
        projectName: entry.projectName || '',
        title: entry.title || '',
      });
      continue;
    }

    const res = await runLark(args, { execImpl, larkBin });
    if (!res.ok && !isEventGone(res)) {
      failed++;
      const msg = res.stderr || res.stdout || `exit ${res.code}`;
      errors.push(`撤销飞书日程失败（${key}）：${msg}`);
      actions.push({ action: 'error', op: 'revoke', key, eventId: entry.eventId, error: msg });
      continue;
    }

    delete nextEntries[key];
    revoked++;
    actions.push({
      action: 'revoke',
      reason,
      key,
      eventId: entry.eventId,
      calendarId: targetCal,
      projectName: entry.projectName || '',
      title: entry.title || '',
    });
  }

  if (!dryRun && revoked > 0) {
    writeLedger(ledgerPath, {
      version: ledger.version || 1,
      lastSyncAt: ledger.lastSyncAt || nowIso(),
      entries: nextEntries,
    });
  }

  return {
    ok: errors.length === 0,
    dryRun,
    revoked,
    failed,
    actions,
    errors,
    ledgerPath,
    mappedCount: Object.keys(nextEntries).length,
  };
}

function resolveProjectsForSync({ projectRef, projects }) {
  if (Array.isArray(projects)) return projects;
  if (projectRef) {
    const p = resolveProject(projectRef);
    return [{ ...p, deadlines: p.deadlines || deadlinesOf(p.root) }];
  }
  return scanProjects().map((p) => ({ ...p, deadlines: p.deadlines || deadlinesOf(p.root) }));
}

// ---------------------------------------------------------------- 对外导出

/**
 * 将工作台案件期限单向同步到飞书日历（幂等）。
 *
 * @param {object} [options]
 * @param {string} [options.projectRef]   仅同步单个项目（id / 名称 / 路径）；不传则全库同步
 * @param {Array}  [options.projects]     直接注入项目列表（含 deadlines），便于测试与上层复用
 * @param {string} [options.calendarId]   目标日历 ID，默认 'primary'
 * @param {boolean} [options.dryRun]      预演模式：不执行写命令、不改账本
 * @param {'mark'|'delete'} [options.onClose] 已办结/已移除期限处理策略，默认 'mark'（加 [已办结]）
 * @param {boolean} [options.includeClosed] 对未曾同步过的已办结期限是否新建事件，默认 false
 * @param {string} [options.ledgerPath]   映射账本路径，默认 ~/.zcode/r-lawdesk/feishu-calendar-sync.json
 * @param {Function} [options.execImpl]   可注入的 CLI 执行器（测试用）
 * @param {string} [options.larkBin]      lark-cli 可执行名，默认 'lark-cli'
 */
export async function syncDeadlinesToFeishu(options = {}) {
  if (options.dryRun) return syncUnlocked(options); // 预演不写账本，不必排队
  return withSyncLock(options.ledgerPath || DEFAULT_LEDGER_PATH(), () => syncUnlocked(options));
}

async function syncUnlocked(options = {}) {
  const {
    projectRef,
    projects: injectedProjects,
    calendarId = 'primary',
    dryRun = false,
    onClose = 'mark',
    includeClosed = false,
    ledgerPath = DEFAULT_LEDGER_PATH(),
    execImpl = defaultExecImpl,
    larkBin = 'lark-cli',
    tz,
  } = options;

  if (onClose !== 'mark' && onClose !== 'delete') {
    throw new Error(`onClose 仅支持 'mark' 或 'delete'，收到：${onClose}`);
  }

  const projects = resolveProjectsForSync({ projectRef, projects: injectedProjects });
  const ledger = readFeishuLedger(ledgerPath);
  const nextEntries = { ...ledger.entries };
  const actions = [];
  const errors = [];
  const summary = { created: 0, updated: 0, closed: 0, deleted: 0, revoked: 0, skipped: 0, failed: 0 };

  const activeKeys = new Set();
  const syncedProjectIds = new Set();
  const projectById = new Map();

  // 新建日程并写入账本条目（首次同步与「飞书侧日程被删后重建」共用）；返回 true＝已记新建，false＝已记失败
  const createNow = async (key, project, pid, dl, did, payload, targetCal, isClosed, reason = '') => {
    const args = [
      'calendar', '+create',
      '--summary', payload.summary,
      '--start', payload.start,
      '--end', payload.end,
      '--description', payload.description,
      '--format', 'json',
    ];
    if (targetCal && targetCal !== 'primary') args.push('--calendar-id', targetCal);
    const res = await runLark(args, { execImpl, larkBin });
    const eventId = extractEventId(res.json);
    if (!res.ok || !eventId) {
      summary.failed++;
      const msg = res.stderr || res.stdout || (res.ok ? '返回结果缺少 event_id' : `exit ${res.code}`);
      errors.push(`创建飞书日程失败（${key}）：${msg}`);
      actions.push({ action: 'error', op: 'create', key, error: msg });
      return false;
    }
    nextEntries[key] = {
      eventId,
      hash: payload.hash,
      calendarId: targetCal,
      projectId: pid,
      projectName: project.name,
      projectCategory: project.category || '',
      deadlineId: did,
      title: dl.title,
      date: dl.date,
      source: dl.source || '',
      verified: Boolean(dl.verified),
      status: isClosed ? 'closed' : 'open',
      closedMarked: isClosed,
      syncedAt: nowIso(),
    };
    summary.created++;
    actions.push({ action: 'create', ...(reason ? { reason } : {}), key, eventId, calendarId: targetCal, summary: payload.summary });
    return true;
  };

  for (const project of projects) {
    const pid = String(project.id || project.root || project.name || '');
    if (!pid) continue;
    syncedProjectIds.add(pid);
    projectById.set(pid, project);
    const list = Array.isArray(project.deadlines) ? project.deadlines : [];

    for (const dl of list) {
      if (!dl || !dl.date) continue;
      const did = String(dl.deadline_id || dl.id || `${dl.title}|${dl.date}`);
      const key = `${pid}:${did}`;
      const existing = nextEntries[key];

      // 0. 严格执行日程准入边界（isScheduleDeadline）：
      //    非诉讼项目未人工核验且非手动登记的历史自动期限绝不同步；
      //    若此前已被误同步进账本，自动通过 +delete 撤销飞书事件并移出账本（绝不碰账本外个人日程）。
      if (!isScheduleDeadline(project.category, dl)) {
        if (existing) {
          activeKeys.add(key);
          const targetCal = existing.calendarId || calendarId;
          const args = ['calendar', '+delete', '--event-id', existing.eventId, '--yes', '--format', 'json'];
          if (targetCal && targetCal !== 'primary') args.push('--calendar-id', targetCal);
          if (dryRun) {
            summary.revoked++;
            actions.push({
              action: 'revoke',
              dryRun: true,
              reason: 'ineligible_non_litigation',
              key,
              eventId: existing.eventId,
              calendarId: targetCal,
              project: project.name,
              title: dl.title,
            });
            continue;
          }
          const res = await runLark(args, { execImpl, larkBin });
          if (!res.ok && !isEventGone(res)) {
            summary.failed++;
            errors.push(`撤销误同步非诉期限失败（${key}）：${res.stderr || res.stdout || `exit ${res.code}`}`);
            actions.push({ action: 'error', op: 'revoke', key, eventId: existing.eventId, error: res.stderr || res.stdout });
            continue;
          }
          delete nextEntries[key];
          summary.revoked++;
          actions.push({
            action: 'revoke',
            reason: 'ineligible_non_litigation',
            key,
            eventId: existing.eventId,
            calendarId: targetCal,
            project: project.name,
            title: dl.title,
          });
          continue;
        }
        summary.skipped++;
        actions.push({ action: 'skip', reason: 'ineligible_non_litigation', key, project: project.name, title: dl.title, date: dl.date });
        continue;
      }

      activeKeys.add(key);
      const isClosed = dl.status === 'closed' || dl.status === 'done';

      // 1. 从未同步过的已办结期限：默认跳过（除非 includeClosed=true）
      if (isClosed && !existing && !includeClosed) {
        summary.skipped++;
        actions.push({ action: 'skip', reason: 'closed_untracked', key, project: project.name, title: dl.title, date: dl.date });
        continue;
      }

      // 2. 已同步期限变为已办结
      if (isClosed && existing) {
        if (onClose === 'delete') {
          const targetCal = existing.calendarId || calendarId;
          const args = ['calendar', '+delete', '--event-id', existing.eventId, '--yes', '--format', 'json'];
          if (targetCal && targetCal !== 'primary') args.push('--calendar-id', targetCal);
          if (dryRun) {
            summary.deleted++;
            actions.push({ action: 'delete', dryRun: true, key, eventId: existing.eventId, calendarId: targetCal, title: dl.title });
            continue;
          }
          const res = await runLark(args, { execImpl, larkBin });
          if (!res.ok && !isEventGone(res)) {
            summary.failed++;
            errors.push(`删除已办结事件失败（${key}）：${res.stderr || res.stdout || `exit ${res.code}`}`);
            actions.push({ action: 'error', op: 'delete', key, eventId: existing.eventId, error: res.stderr || res.stdout });
            continue;
          }
          delete nextEntries[key];
          summary.deleted++;
          actions.push({ action: 'delete', key, eventId: existing.eventId, calendarId: targetCal, title: dl.title });
          continue;
        }

        // onClose === 'mark'
        const payload = buildEventPayload(project, dl, { calendarId: existing.calendarId || calendarId, closed: true, tz });
        if (existing.hash === payload.hash && existing.closedMarked) {
          summary.skipped++;
          actions.push({ action: 'skip', reason: 'already_marked_closed', key, eventId: existing.eventId, title: dl.title });
          continue;
        }
        const targetCal = existing.calendarId || calendarId;
        if (dryRun) {
          summary.closed++;
          actions.push({ action: 'close_mark', dryRun: true, key, eventId: existing.eventId, summary: payload.summary });
          continue;
        }
        const res = await runLarkUpdate(buildUpdateArgs(existing.eventId, payload, targetCal), { execImpl, larkBin });
        if (!res.ok && isEventGone(res)) {
          // 飞书侧已被手动删除：无从标记，直接移出账本
          delete nextEntries[key];
          summary.deleted++;
          actions.push({ action: 'delete', reason: 'event_gone', key, eventId: existing.eventId, title: dl.title });
          continue;
        }
        if (!res.ok) {
          summary.failed++;
          errors.push(`标记已办结失败（${key}）：${res.stderr || res.stdout || `exit ${res.code}`}`);
          actions.push({ action: 'error', op: 'close_mark', key, eventId: existing.eventId, error: res.stderr || res.stdout });
          continue;
        }
        nextEntries[key] = {
          ...existing,
          hash: payload.hash,
          title: dl.title,
          date: dl.date,
          status: 'closed',
          closedMarked: true,
          syncedAt: nowIso(),
        };
        summary.closed++;
        actions.push({ action: 'close_mark', key, eventId: existing.eventId, summary: payload.summary });
        continue;
      }

      // 3. 活跃期限（或 includeClosed=true 的新建）
      const targetCal = existing?.calendarId || calendarId;
      const payload = buildEventPayload(project, dl, { calendarId: targetCal, closed: isClosed, tz });

      if (!existing) {
        if (dryRun) {
          summary.created++;
          actions.push({ action: 'create', dryRun: true, key, calendarId: targetCal, summary: payload.summary, start: payload.start });
          continue;
        }
        await createNow(key, project, pid, dl, did, payload, targetCal, isClosed);
        continue;
      }

      // 已存在映射：哈希一致则幂等跳过
      if (existing.hash === payload.hash) {
        summary.skipped++;
        actions.push({ action: 'skip', reason: 'unchanged', key, eventId: existing.eventId, title: dl.title });
        continue;
      }

      // 哈希变更：更新
      if (dryRun) {
        summary.updated++;
        actions.push({ action: 'update', dryRun: true, key, eventId: existing.eventId, summary: payload.summary, start: payload.start });
        continue;
      }
      const res = await runLarkUpdate(buildUpdateArgs(existing.eventId, payload, targetCal), { execImpl, larkBin });
      if (!res.ok && isEventGone(res)) {
        // 飞书侧日程已被手动删除而期限仍在：工作台是权威方，按新建处理并改记新的 eventId
        await createNow(key, project, pid, dl, did, payload, targetCal, isClosed, 'event_gone');
        continue;
      }
      if (!res.ok) {
        summary.failed++;
        errors.push(`更新飞书日程失败（${key}）：${res.stderr || res.stdout || `exit ${res.code}`}`);
        actions.push({ action: 'error', op: 'update', key, eventId: existing.eventId, error: res.stderr || res.stdout });
        continue;
      }
      nextEntries[key] = {
        ...existing,
        hash: payload.hash,
        projectCategory: project.category || existing.projectCategory || '',
        title: dl.title,
        date: dl.date,
        source: dl.source || existing.source || '',
        verified: Boolean(dl.verified),
        status: isClosed ? 'closed' : 'open',
        closedMarked: isClosed,
        syncedAt: nowIso(),
      };
      summary.updated++;
      actions.push({ action: 'update', key, eventId: existing.eventId, summary: payload.summary });
    }
  }

  // 4. 账本中存在但已从对应项目删除的期限（仅处理本次扫描范围内的项目，绝不触碰映射表外事件）
  for (const [key, entry] of Object.entries(nextEntries)) {
    if (activeKeys.has(key)) continue;
    const entryPid = entry.projectId || key.split(':')[0];
    if (projectRef && !syncedProjectIds.has(entryPid)) continue;
    const targetCal = entry.calendarId || calendarId;
    const proj = projectById.get(entryPid);
    const entryCategory = proj?.category || entry.projectCategory || '';
    const isIneligibleOrphan = Boolean(entryCategory) && !isScheduleDeadline(entryCategory, entry);

    if (isIneligibleOrphan) {
      const args = ['calendar', '+delete', '--event-id', entry.eventId, '--yes', '--format', 'json'];
      if (targetCal && targetCal !== 'primary') args.push('--calendar-id', targetCal);
      if (dryRun) {
        summary.revoked++;
        actions.push({ action: 'revoke', dryRun: true, reason: 'ineligible_non_litigation_orphan', key, eventId: entry.eventId, calendarId: targetCal });
        continue;
      }
      const res = await runLark(args, { execImpl, larkBin });
      if (!res.ok && !isEventGone(res)) {
        summary.failed++;
        errors.push(`撤销已删非诉期限失败（${key}）：${res.stderr || res.stdout || `exit ${res.code}`}`);
        continue;
      }
      delete nextEntries[key];
      summary.revoked++;
      actions.push({ action: 'revoke', reason: 'ineligible_non_litigation_orphan', key, eventId: entry.eventId, calendarId: targetCal });
      continue;
    }

    if (onClose === 'delete') {
      const args = ['calendar', '+delete', '--event-id', entry.eventId, '--yes', '--format', 'json'];
      if (targetCal && targetCal !== 'primary') args.push('--calendar-id', targetCal);
      if (dryRun) {
        summary.deleted++;
        actions.push({ action: 'delete', dryRun: true, reason: 'removed_from_case', key, eventId: entry.eventId });
        continue;
      }
      const res = await runLark(args, { execImpl, larkBin });
      if (!res.ok && !isEventGone(res)) {
        summary.failed++;
        errors.push(`清理已删期限失败（${key}）：${res.stderr || res.stdout || `exit ${res.code}`}`);
        continue;
      }
      delete nextEntries[key];
      summary.deleted++;
      actions.push({ action: 'delete', reason: 'removed_from_case', key, eventId: entry.eventId });
    } else {
      if (entry.closedMarked) {
        summary.skipped++;
        actions.push({ action: 'skip', reason: 'already_marked_removed', key, eventId: entry.eventId });
        continue;
      }
      const fakeProject = { id: entryPid, name: entry.projectName || entryPid, category_label: '案件' };
      const fakeDl = { id: entry.deadlineId || key.split(':')[1], title: entry.title || '已移除期限', date: entry.date || today(), verified: false };
      const payload = buildEventPayload(fakeProject, fakeDl, { calendarId: targetCal, closed: true, tz });
      if (dryRun) {
        summary.closed++;
        actions.push({ action: 'close_mark', dryRun: true, reason: 'removed_from_case', key, eventId: entry.eventId, summary: payload.summary });
        continue;
      }
      const res = await runLarkUpdate(buildUpdateArgs(entry.eventId, payload, targetCal), { execImpl, larkBin });
      if (!res.ok && isEventGone(res)) {
        // 期限已从项目移除、飞书侧日程也被手动删除：两边都没有了，账本条目直接清掉
        delete nextEntries[key];
        summary.deleted++;
        actions.push({ action: 'delete', reason: 'event_gone', key, eventId: entry.eventId });
        continue;
      }
      if (!res.ok) {
        summary.failed++;
        errors.push(`标记已移除期限失败（${key}）：${res.stderr || res.stdout || `exit ${res.code}`}`);
        continue;
      }
      nextEntries[key] = { ...entry, hash: payload.hash, status: 'closed', closedMarked: true, syncedAt: nowIso() };
      summary.closed++;
      actions.push({ action: 'close_mark', reason: 'removed_from_case', key, eventId: entry.eventId, summary: payload.summary });
    }
  }

  if (!dryRun) {
    writeLedger(ledgerPath, {
      version: 1,
      lastSyncAt: nowIso(),
      entries: nextEntries,
    });
  }

  return {
    ok: errors.length === 0,
    dryRun,
    calendarId,
    onClose,
    summary,
    actions,
    errors,
    ledgerPath,
    mappedCount: Object.keys(nextEntries).length,
  };
}

/**
 * 期限保存/删除后的自动增量同步：只处理指定的一个项目，等待有上限，任何失败都只体现在返回值里——
 * 期限本身已经保存成功，飞书同步只是附带动作，不能反过来让保存失败。
 *
 * @param {object} [options]
 * @param {boolean} [options.enabled]     未开启直接返回 attempted=false（调用方按设置传入）
 * @param {string} [options.projectRef]   仅同步该项目（id / 名称 / 路径）
 * @param {Array}  [options.projects]     测试注入；与 projectRef 都没有时拒绝执行，绝不退化成全库同步
 * @param {number} [options.budgetMs]     最多等多久，超时后同步在后台继续、结果不再上报
 * @param {number} [options.callTimeoutMs] 单次 lark-cli 调用上限（手动同步是 30s，这里压短免得拖住保存）
 */
export async function autoSyncProjectDeadlines(options = {}) {
  const {
    enabled = false,
    projectRef,
    projects,
    calendarId = 'primary',
    onClose = 'mark',
    ledgerPath = DEFAULT_LEDGER_PATH(),
    execImpl = defaultExecImpl,
    larkBin = 'lark-cli',
    budgetMs = 20_000,
    callTimeoutMs = 8_000,
  } = options;
  if (!enabled) return { attempted: false, ok: true, timedOut: false, summary: null, errors: [] };
  if (!projectRef && !Array.isArray(projects)) {
    return { attempted: false, ok: false, timedOut: false, summary: null, errors: ['自动同步缺少项目，未执行'] };
  }
  const cappedExec = (bin, args, opts) => execImpl(bin, args, { ...opts, timeout: Math.min(opts?.timeout ?? callTimeoutMs, callTimeoutMs) });
  const run = syncDeadlinesToFeishu({ projectRef, projects, calendarId, onClose, ledgerPath, execImpl: cappedExec, larkBin })
    .then((r) => ({ attempted: true, timedOut: false, ok: r.ok, summary: r.summary, errors: r.errors }))
    .catch((e) => ({ attempted: true, timedOut: false, ok: false, summary: null, errors: [e?.message || String(e)] }));
  let timer;
  const budget = new Promise((resolve) => {
    timer = setTimeout(() => resolve({ attempted: true, timedOut: true, ok: false, summary: null, errors: ['自动同步等待超时（可能另一次同步正在进行）'] }), budgetMs);
  });
  const r = await Promise.race([run, budget]);
  clearTimeout(timer);
  return r;
}

/**
 * 拉取飞书日历议程（只读，调用 `lark-cli calendar +agenda`）。
 */
export async function feishuAgenda(options = {}) {
  const {
    calendarId = 'primary',
    start,
    end,
    execImpl = defaultExecImpl,
    larkBin = 'lark-cli',
  } = options;

  const args = ['calendar', '+agenda', '--format', 'json'];
  if (calendarId && calendarId !== 'primary') args.push('--calendar-id', calendarId);
  if (start) args.push('--start', String(start));
  if (end) args.push('--end', String(end));

  const res = await runLark(args, { execImpl, larkBin });
  if (!res.ok) {
    return {
      ok: false,
      calendarId,
      start: start || '',
      end: end || '',
      items: [],
      count: 0,
      error: res.stderr || res.stdout || `lark-cli exited with ${res.code}`,
    };
  }
  const raw = res.json;
  const list = Array.isArray(raw)
    ? raw
    : Array.isArray(raw?.items)
      ? raw.items
      : Array.isArray(raw?.data?.items)
        ? raw.data.items
        : Array.isArray(raw?.events)
          ? raw.events
          : [];
  const items = list.map((ev) => ({
    eventId: ev.event_id || ev.eventId || ev.id || '',
    summary: ev.summary || ev.title || '',
    start: ev.start_time?.timestamp || ev.start_time?.date || ev.start || '',
    end: ev.end_time?.timestamp || ev.end_time?.date || ev.end || '',
    status: ev.status || '',
    description: ev.description || '',
  }));
  return {
    ok: true,
    calendarId,
    start: start || '',
    end: end || '',
    items,
    count: items.length,
    error: '',
  };
}

/**
 * 检查飞书日历同步状态与可用日历列表（调用 `lark-cli calendar calendars list`）。
 */
export async function feishuCalendarStatus(options = {}) {
  const {
    ledgerPath = DEFAULT_LEDGER_PATH(),
    calendarId = 'primary',
    checkCli = true,
    execImpl = defaultExecImpl,
    larkBin = 'lark-cli',
  } = options;

  const ledger = readFeishuLedger(ledgerPath);
  const mappedCount = Object.keys(ledger.entries).length;
  let cliAvailable = false;
  let calendars = [];
  let error = '';

  if (checkCli) {
    const res = await runLark(['calendar', 'calendars', 'list', '--format', 'json'], { execImpl, larkBin });
    if (res.ok) {
      cliAvailable = true;
      const raw = res.json;
      const list = Array.isArray(raw)
        ? raw
        : Array.isArray(raw?.calendar_list)
          ? raw.calendar_list
          : Array.isArray(raw?.data?.calendar_list)
            ? raw.data.calendar_list
            : Array.isArray(raw?.items)
              ? raw.items
              : [];
      calendars = list.map((c) => ({
        calendarId: c.calendar_id || c.id || '',
        summary: c.summary || c.name || '',
        role: c.role || '',
        type: c.type || '',
      }));
    } else {
      error = res.stderr || res.stdout || `lark-cli exited with ${res.code}`;
    }
  }

  return {
    ok: !checkCli || cliAvailable,
    cliAvailable,
    calendarId,
    calendars,
    ledgerPath,
    ledgerExists: fs.existsSync(ledgerPath),
    mappedCount,
    lastSyncAt: ledger.lastSyncAt || '',
    error,
  };
}
