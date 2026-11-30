// 首轮初稿的运行状态（2026-11-28）：draft.mjs 起会话、inbox.mjs 出看板都要用，单独一个模块免得互相引用。
//
// 状态只看三样东西：进程还在不在、跑了多久、02_律师工作里有没有新出现回信草稿。
//   running  进程在，未满 45 分钟
//   stuck    进程在，已满 45 分钟——只标「疑似卡住」，不自动杀进程
//   done     进程退出，回信草稿写出来了＝已出初稿
//   failed   进程退出，没有回信草稿（可能一个文件都没写，也可能写了初稿没写回信草稿）＝失败，看板给「看日志」「重跑」

import fs from 'node:fs';
import path from 'node:path';

import { pidAlive } from './headless.mjs';

export const DRAFT_STUCK_MIN = 45;
export const isReplyDraft = (n) => /回信草稿.*\.(md|txt)$/.test(n);
const LOG_TAIL = 3000;

/** 本轮在共享日志 draft-run.log 里的那一段（从启动时记下的偏移到下一轮的分隔行），只留最后 3000 字。 */
export function draftLogTail(d) {
  if (!d?.log) return '';
  let buf;
  try { buf = fs.readFileSync(d.log); } catch { return ''; }
  const start = Number.isInteger(d.log_offset) && d.log_offset >= 0 && d.log_offset <= buf.length ? d.log_offset : 0;
  let seg = buf.subarray(start).toString('utf8');
  const next = seg.indexOf('\n===== ', 2); // 本段自己的分隔行在开头，跳过它找下一轮的
  if (next > 0) seg = seg.slice(0, next);
  seg = seg.trim();
  return seg.length > LOG_TAIL ? `…${seg.slice(-LOG_TAIL)}` : seg;
}

/**
 * 草稿状态：none / running / stuck / done / failed（见文件头）。
 * outputs＝02_律师工作里启动后新出现的文件（任务书除外）；reply_draft＝其中的回信草稿；minutes＝已跑分钟数。
 * withLog＝结束了的带上本轮日志末尾（看板「看日志」用）。
 */
export function draftView(meta, { now = Date.now(), withLog = false } = {}) {
  const d = meta?.draft;
  if (!d) return { status: 'none' };
  const started = Date.parse(d.started_at) || 0;
  let outputs = [];
  try {
    outputs = fs.readdirSync(d.out_dir)
      .filter((n) => n !== path.basename(d.brief))
      .filter((n) => { try { return fs.statSync(path.join(d.out_dir, n)).mtimeMs >= started - 1000; } catch { return false; } });
  } catch { /* 目录被挪走 */ }
  const replyDraft = outputs.find(isReplyDraft) || '';
  const alive = pidAlive(d.pid);
  const minutes = started ? Math.max(0, Math.floor((now - started) / 60000)) : 0;
  const status = alive ? (minutes >= DRAFT_STUCK_MIN ? 'stuck' : 'running') : replyDraft ? 'done' : 'failed';
  const v = { status, started_at: d.started_at, minutes, out_dir: d.out_dir, brief: d.brief, log: d.log, outputs, reply_draft: replyDraft };
  if (withLog && !alive) v.log_tail = draftLogTail(d);
  return v;
}

/** 给人看的一句话。 */
export function draftLabel(v) {
  if (!v || v.status === 'none') return '';
  if (v.status === 'running') return `首轮初稿运行中 · 已 ${v.minutes} 分钟`;
  if (v.status === 'stuck') return `首轮初稿疑似卡住 · 已跑 ${v.minutes} 分钟`;
  if (v.status === 'done') return '首轮初稿已出';
  return v.outputs?.length ? `首轮初稿失败：写了 ${v.outputs.length} 个文件，但没有回信草稿` : '首轮初稿失败：会话结束了，什么都没写出来';
}
