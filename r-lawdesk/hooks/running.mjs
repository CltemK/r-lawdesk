#!/usr/bin/env node
// r-lawdesk · RSY
// 运行中标记钩子：
//   - ZCode：UserPromptSubmit / Stop（stdin 为 snake_case JSON，静默退出 0，不输出 stdout）
//   - Antigravity：PreInvocation / Stop（传 --antigravity 或 stdin 含 conversationId，stdout 必须输出 {} 后退出 0）
// 面板据此把正在被 ZCode 或 Antigravity 处理的项目置顶并加醒目的运行中标识。
// 用法：running.mjs start|stop [--antigravity]
// fail-open：任何异常都退出 0，绝不阻断对话。

import { findProjectRoot, markRunning, markFinished } from '../mcp/lib/store.mjs';

const args = process.argv.slice(2);
const mode = args.find((a) => a === 'start' || a === 'stop') || '';
const flagAntigravity = args.includes('--antigravity');

function readStdin(timeoutMs = 2000) {
  return new Promise((resolve) => {
    let buf = '';
    const done = () => resolve(buf);
    const t = setTimeout(done, timeoutMs);
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (c) => { buf += c; });
    process.stdin.on('end', () => { clearTimeout(t); done(); });
    process.stdin.on('error', () => { clearTimeout(t); done(); });
  });
}

function pickCwd(payload) {
  const cands = [];
  if (typeof payload.cwd === 'string' && payload.cwd.trim()) cands.push(payload.cwd.trim());
  if (Array.isArray(payload.workspacePaths)) {
    for (const p of payload.workspacePaths) {
      if (typeof p === 'string' && p.trim()) cands.push(p.trim());
    }
  }
  for (const c of cands) {
    if (findProjectRoot(c)) return c;
  }
  return cands[0] || process.env.ZCODE_PROJECT_DIR || process.env.CLAUDE_PROJECT_DIR || process.cwd();
}

let isAntigravity = flagAntigravity;
try {
  const raw = await readStdin();
  let payload = {};
  try { payload = raw ? JSON.parse(raw) : {}; } catch { payload = {}; }
  if (!isAntigravity && (payload.conversationId || payload.hookEventName === 'PreInvocation')) {
    isAntigravity = true;
  }
  const sid = payload.session_id || payload.conversationId || process.env.ZCODE_SESSION_ID || process.env.CLAUDE_SESSION_ID || '';
  const cwd = pickCwd(payload);
  const preview = typeof payload.prompt === 'string' ? payload.prompt
    : typeof payload.lastUserInput === 'string' ? payload.lastUserInput : '';
  if (sid && process.env.LAWDESK_HEADLESS !== '1') {
    if (mode === 'start') markRunning(sid, cwd, preview);
    else if (mode === 'stop') markFinished(sid, cwd); // 跑完 → 运行完未读，打开对应会话后清除
  }
} catch {
  // fail-open
}
if (isAntigravity) process.stdout.write('{}\n');
process.exit(0);
