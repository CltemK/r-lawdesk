#!/usr/bin/env node
// r-lawdesk · RSY
// 律所工作台 Pro 入口。可用系统 node 运行，也可借 ZCode 自带运行时：
//   ELECTRON_RUN_AS_NODE=1 <ZCode 可执行文件> cli.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

import { run } from './src/host/main.mjs';

// 快捷方式静默启动时 stderr 不可见（start.vbs 隐藏了控制台）：
// 致命错误必须落盘，否则排障时一片空白（2026-11-07 端口未开即为此盲区）。
const LOG = path.join(process.env.LAWDESK_HOME || path.join(os.homedir(), '.zcode', 'r-lawdesk'), 'lawdesk-pro.log');

// 致命错误再弹一个可见提示框：只落日志的话，用户看到的就是「点了没反应」
// （2026-11-14 真机实录：退出窗口期双击快捷方式，报错全被吞，用户连点数次数分钟无反应）。
function showErrorBox(title, text) {
  if (process.platform !== 'win32') return;
  try {
    const t = String(text || '').replace(/'/g, "''");
    const ps = `Add-Type -AssemblyName System.Windows.Forms|Out-Null;[void][System.Windows.Forms.MessageBox]::Show('${t}', '${String(title).replace(/'/g, "''")}')`;
    spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(ps, 'utf16le').toString('base64')], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
  } catch { /* 弹不出就算了，日志里已有 */ }
}

run(process.argv.slice(2)).catch((e) => {
  const msg = (e?.stack || e?.message || String(e)).split('\n').slice(0, 3).join(' | ');
  try { fs.mkdirSync(path.dirname(LOG), { recursive: true }); fs.appendFileSync(LOG, `[${new Date().toISOString()}] 致命错误：${msg}${os.EOL}`); } catch { /* */ }
  console.error(`[lawdesk-pro] ${e?.message || e}`);
  showErrorBox('ZCode 律所版启动器', e?.message || String(e));
  process.exit(1);
});
