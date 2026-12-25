#!/usr/bin/env node
// 清理历史非诉讼项目（顾问/专项/其他）自动写入的未核验日程期限，并撤销已误同步的飞书日历事件。
//
// 用法：
//   node scripts/clean-legacy-deadlines.mjs [--dry-run] [--apply] [--library-root <dir>] [--ledger <path>] [--json]
//
// 默认为 --dry-run（只报告受影响项目、期限与飞书 eventId，不做任何写入或删除）。
// 传 --apply 时：
//   1) 先通过 feishu-calendar.mjs / lark-cli 撤销映射账本中对应非诉讼误同步飞书事件（绝不碰账本外个人日程）；
//   2) 再通过 store.mjs deadlineRemove 原子移除各非诉讼项目 _case_state.json 中的历史未核验自动期限。

import path from 'node:path';
import { pathToFileURL } from 'node:url';

import {
  DEFAULT_LEDGER_PATH,
  defaultExecImpl,
  readFeishuLedger,
  revokeFeishuLedgerEntries,
} from '../r-lawdesk/mcp/lib/feishu-calendar.mjs';
import {
  deadlineRemove,
  deadlinesOf,
  isScheduleDeadline,
  scanProjects,
} from '../r-lawdesk/mcp/lib/store.mjs';

/**
 * 扫描并清理非诉讼项目历史自动写入的未核验期限及对应飞书日历误同步事件。
 *
 * @param {object} [options]
 * @param {boolean} [options.apply=false]        false=预演（dry-run），true=执行撤销与清理
 * @param {string}  [options.libraryRoot]        指定案件库根目录（不传则读已配置的 library_root）
 * @param {string}  [options.ledgerPath]         飞书同步映射账本路径
 * @param {Function} [options.execImpl]          可注入 lark-cli 执行器（测试用）
 * @param {string}  [options.larkBin='lark-cli']
 */
export async function cleanLegacyDeadlines(options = {}) {
  const {
    apply = false,
    libraryRoot,
    ledgerPath = DEFAULT_LEDGER_PATH(),
    execImpl = defaultExecImpl,
    larkBin = 'lark-cli',
  } = options;

  const prevEnvRoot = process.env.LAWDESK_LIBRARY_ROOT;
  if (libraryRoot) process.env.LAWDESK_LIBRARY_ROOT = path.resolve(libraryRoot);

  try {
    const projects = libraryRoot ? scanProjects(path.resolve(libraryRoot)) : scanProjects();
    const ledger = readFeishuLedger(ledgerPath);
    const projectById = new Map();
    for (const p of projects) {
      if (p.id) projectById.set(String(p.id), p);
      if (p.root) projectById.set(String(p.root), p);
    }

    const affectedProjects = [];
    const affectedDeadlines = [];
    const affectedFeishuEvents = [];
    const seenLedgerKeys = new Set();

    for (const p of projects) {
      if (p.category === 'litigation') continue;
      const list = Array.isArray(p.deadlines) ? p.deadlines : deadlinesOf(p.root);
      const legacy = list.filter((dl) => dl && !isScheduleDeadline(p.category, dl));
      if (!legacy.length) continue;

      const projItems = [];
      for (const dl of legacy) {
        const did = String(dl.deadline_id || dl.id || `${dl.title}|${dl.date}`);
        const candidateKeys = [
          p.id ? `${p.id}:${did}` : '',
          p.root ? `${p.root}:${did}` : '',
          p.name ? `${p.name}:${did}` : '',
        ].filter(Boolean);

        let matchedKey = '';
        let matchedEntry = null;
        for (const k of candidateKeys) {
          if (ledger.entries[k]) {
            matchedKey = k;
            matchedEntry = ledger.entries[k];
            break;
          }
        }

        const item = {
          projectId: p.id,
          projectName: p.name,
          category: p.category,
          categoryLabel: p.category_label,
          root: p.root,
          deadlineId: did,
          title: dl.title || '',
          date: dl.date || '',
          status: dl.status || 'open',
          source: dl.source || '',
          verified: Boolean(dl.verified),
          feishuKey: matchedKey || null,
          feishuEventId: matchedEntry?.eventId || null,
          feishuCalendarId: matchedEntry?.calendarId || null,
        };
        projItems.push(item);
        affectedDeadlines.push(item);

        if (matchedKey && matchedEntry && !seenLedgerKeys.has(matchedKey)) {
          seenLedgerKeys.add(matchedKey);
          affectedFeishuEvents.push({
            key: matchedKey,
            eventId: matchedEntry.eventId,
            calendarId: matchedEntry.calendarId || 'primary',
            projectId: p.id,
            projectName: p.name,
            category: p.category,
            deadlineId: did,
            title: dl.title || matchedEntry.title || '',
            date: dl.date || matchedEntry.date || '',
            orphaned: false,
          });
        }
      }

      affectedProjects.push({
        id: p.id,
        name: p.name,
        category: p.category,
        categoryLabel: p.category_label,
        root: p.root,
        deadlines: projItems,
      });
    }

    // 补充检查账本中已从 _case_state.json 删除但仍残留的非诉讼自动同步飞书事件
    for (const [key, entry] of Object.entries(ledger.entries)) {
      if (seenLedgerKeys.has(key) || !entry?.eventId) continue;
      const entryPid = String(entry.projectId || key.split(':')[0] || '');
      const proj = projectById.get(entryPid);
      const cat = proj?.category || entry.projectCategory || '';
      if (!cat || cat === 'litigation') continue;

      if (proj) {
        const list = Array.isArray(proj.deadlines) ? proj.deadlines : deadlinesOf(proj.root);
        const did = String(entry.deadlineId || key.slice(entryPid.length + 1));
        const live = list.find((d) => d && (d.deadline_id === did || d.id === did || `${d.title}|${d.date}` === did));
        if (live && isScheduleDeadline(cat, live)) continue;
      }
      if (entry.source === 'manual' || entry.verified) continue;

      seenLedgerKeys.add(key);
      affectedFeishuEvents.push({
        key,
        eventId: entry.eventId,
        calendarId: entry.calendarId || 'primary',
        projectId: entryPid,
        projectName: proj?.name || entry.projectName || entryPid,
        category: cat,
        deadlineId: entry.deadlineId || key.slice(entryPid.length + 1),
        title: entry.title || '',
        date: entry.date || '',
        orphaned: true,
      });
    }

    const errors = [];
    let revoked = 0;
    let removed = 0;
    let failed = 0;

    if (apply) {
      // (a) 先撤销飞书日历误同步事件并清理账本
      if (affectedFeishuEvents.length > 0) {
        const rev = await revokeFeishuLedgerEntries(
          affectedFeishuEvents.map((e) => e.key),
          {
            ledgerPath,
            dryRun: false,
            reason: 'clean_legacy_non_litigation',
            execImpl,
            larkBin,
          },
        );
        revoked += rev.revoked;
        failed += rev.failed;
        errors.push(...rev.errors);
      }

      // (b) 再从各非诉讼项目 _case_state.json 原子移除历史未核验自动期限
      for (const item of affectedDeadlines) {
        try {
          deadlineRemove(item.root, item.deadlineId);
          removed++;
        } catch (e) {
          failed++;
          errors.push(`移除期限失败（${item.projectName} / ${item.deadlineId}）：${e?.message || e}`);
        }
      }
    }

    return {
      ok: errors.length === 0,
      dryRun: !apply,
      ledgerPath,
      affectedProjects,
      affectedDeadlines,
      affectedFeishuEvents,
      summary: {
        projects: affectedProjects.length,
        deadlines: affectedDeadlines.length,
        feishuEvents: affectedFeishuEvents.length,
        revoked,
        removed,
        failed,
      },
      errors,
    };
  } finally {
    if (libraryRoot) {
      if (prevEnvRoot === undefined) delete process.env.LAWDESK_LIBRARY_ROOT;
      else process.env.LAWDESK_LIBRARY_ROOT = prevEnvRoot;
    }
  }
}

function parseCliArgs(argv) {
  const opts = { apply: false, json: false, libraryRoot: undefined, ledgerPath: undefined };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--apply') opts.apply = true;
    else if (a === '--dry-run') opts.apply = false;
    else if (a === '--json') opts.json = true;
    else if (a === '--library-root' && i + 1 < argv.length) opts.libraryRoot = argv[++i];
    else if (a === '--ledger' && i + 1 < argv.length) opts.ledgerPath = argv[++i];
    else if (a === '-h' || a === '--help') {
      console.log('用法: node scripts/clean-legacy-deadlines.mjs [--dry-run] [--apply] [--library-root <dir>] [--ledger <path>] [--json]');
      process.exit(0);
    }
  }
  return opts;
}

async function main() {
  const opts = parseCliArgs(process.argv.slice(2));
  const res = await cleanLegacyDeadlines({
    apply: opts.apply,
    libraryRoot: opts.libraryRoot,
    ledgerPath: opts.ledgerPath || DEFAULT_LEDGER_PATH(),
  });

  if (opts.json) {
    console.log(JSON.stringify(res, null, 2));
    process.exit(res.ok ? 0 : 1);
  }

  const mode = res.dryRun ? '[DRY-RUN 预演]' : '[APPLY 已执行]';
  console.log(`\n${mode} 非诉讼历史自动期限清理报告`);
  console.log(`  受影响非诉讼项目：${res.summary.projects} 个`);
  console.log(`  待清理历史自动期限：${res.summary.deadlines} 条`);
  console.log(`  待撤销飞书误同步事件：${res.summary.feishuEvents} 条`);
  if (!res.dryRun) {
    console.log(`  已撤销飞书事件：${res.summary.revoked} 条｜已移除项目期限：${res.summary.removed} 条｜失败：${res.summary.failed} 条`);
  }

  if (res.affectedProjects.length) {
    console.log('\n受影响项目与期限：');
    for (const p of res.affectedProjects) {
      console.log(`  - [${p.categoryLabel}] ${p.name} (${p.id || p.root})`);
      for (const d of p.deadlines) {
        const ev = d.feishuEventId ? ` | feishu=${d.feishuEventId}` : '';
        console.log(`      * ${d.deadlineId} | ${d.date} | ${d.title} (status=${d.status}, source=${d.source || 'auto'}, verified=${d.verified}${ev})`);
      }
    }
  }

  if (res.affectedFeishuEvents.length) {
    console.log('\n受影响飞书映射事件：');
    for (const e of res.affectedFeishuEvents) {
      console.log(`  - ${e.eventId} (${e.calendarId}) <- ${e.key} [${e.projectName} · ${e.title}${e.orphaned ? ' · 账本孤儿' : ''}]`);
    }
  }

  if (res.errors.length) {
    console.error('\n错误：');
    for (const err of res.errors) console.error(`  ! ${err}`);
  }

  if (res.dryRun && (res.summary.deadlines > 0 || res.summary.feishuEvents > 0)) {
    console.log('\n提示：当前为 --dry-run 预演，未作任何修改；确认无误后加 --apply 执行清理。');
  }
  console.log('');
  process.exit(res.ok ? 0 : 1);
}

const isEntrypoint = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isEntrypoint) {
  main().catch((e) => {
    console.error(e?.stack || e);
    process.exit(1);
  });
}
