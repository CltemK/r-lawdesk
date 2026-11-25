#!/usr/bin/env node
// r-lawdesk · RSY
// 运行中标记钩子：UserPromptSubmit 时把「会话 → 所在项目」记为运行中，Stop 时转为「运行完未读」。
// 面板据此把正在被 ZCode 处理的项目置顶并加醒目的运行中标识。
// 用法：running.mjs start|stop（钩子 stdin 是 JSON 负载：session_id、cwd 等）。
// fail-open：任何异常都静默退出 0，绝不阻断对话；不输出任何内容（钩子输出有严格 schema）。

import { markRunning, markFinished } from '../mcp/lib/store.mjs';

const mode = process.argv[2];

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

try {
  const raw = await readStdin();
  let payload = {};
  try { payload = raw ? JSON.parse(raw) : {}; } catch { payload = {}; }
  const sid = payload.session_id || process.env.ZCODE_SESSION_ID || process.env.CLAUDE_SESSION_ID || '';
  const cwd = payload.cwd || process.env.ZCODE_PROJECT_DIR || process.env.CLAUDE_PROJECT_DIR || process.cwd();
  if (sid) {
    if (mode === 'start') markRunning(sid, cwd, typeof payload.prompt === 'string' ? payload.prompt : '');
    else if (mode === 'stop') markFinished(sid, cwd); // 跑完 → 运行完未读，在 ZCode 里打开该会话后清除
  }
} catch {
  // 静默
}
process.exit(0);
