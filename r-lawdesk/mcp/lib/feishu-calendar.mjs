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
    if (!res.ok) {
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
          if (!res.ok) {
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
          if (!res.ok) {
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
        const args = [
          'calendar', '+update',
          '--event-id', existing.eventId,
          '--summary', payload.summary,
          '--start', payload.start,
          '--end', payload.end,
          '--description', payload.description,
          '--format', 'json',
        ];
        if (targetCal && targetCal !== 'primary') args.push('--calendar-id', targetCal);
        if (dryRun) {
          summary.closed++;
          actions.push({ action: 'close_mark', dryRun: true, key, eventId: existing.eventId, summary: payload.summary });
          continue;
        }
        const res = await runLark(args, { execImpl, larkBin });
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
        const args = [
          'calendar', '+create',
          '--summary', payload.summary,
          '--start', payload.start,
          '--end', payload.end,
          '--description', payload.description,
          '--format', 'json',
        ];
        if (targetCal && targetCal !== 'primary') args.push('--calendar-id', targetCal);
        if (dryRun) {
          summary.created++;
          actions.push({ action: 'create', dryRun: true, key, calendarId: targetCal, summary: payload.summary, start: payload.start });
          continue;
        }
        const res = await runLark(args, { execImpl, larkBin });
        const eventId = extractEventId(res.json);
        if (!res.ok || !eventId) {
          summary.failed++;
          const msg = res.stderr || res.stdout || (res.ok ? '返回结果缺少 event_id' : `exit ${res.code}`);
          errors.push(`创建飞书日程失败（${key}）：${msg}`);
          actions.push({ action: 'error', op: 'create', key, error: msg });
          continue;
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
        actions.push({ action: 'create', key, eventId, calendarId: targetCal, summary: payload.summary });
        continue;
      }

      // 已存在映射：哈希一致则幂等跳过
      if (existing.hash === payload.hash) {
        summary.skipped++;
        actions.push({ action: 'skip', reason: 'unchanged', key, eventId: existing.eventId, title: dl.title });
        continue;
      }

      // 哈希变更：更新
      const args = [
        'calendar', '+update',
        '--event-id', existing.eventId,
        '--summary', payload.summary,
        '--start', payload.start,
        '--end', payload.end,
        '--description', payload.description,
        '--format', 'json',
      ];
      if (targetCal && targetCal !== 'primary') args.push('--calendar-id', targetCal);
      if (dryRun) {
        summary.updated++;
        actions.push({ action: 'update', dryRun: true, key, eventId: existing.eventId, summary: payload.summary, start: payload.start });
        continue;
      }
      const res = await runLark(args, { execImpl, larkBin });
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
      if (!res.ok) {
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
      if (!res.ok) {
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
      const args = [
        'calendar', '+update',
        '--event-id', entry.eventId,
        '--summary', payload.summary,
        '--start', payload.start,
        '--end', payload.end,
        '--description', payload.description,
        '--format', 'json',
      ];
      if (targetCal && targetCal !== 'primary') args.push('--calendar-id', targetCal);
      if (dryRun) {
        summary.closed++;
        actions.push({ action: 'close_mark', dryRun: true, reason: 'removed_from_case', key, eventId: entry.eventId, summary: payload.summary });
        continue;
      }
      const res = await runLark(args, { execImpl, larkBin });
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
