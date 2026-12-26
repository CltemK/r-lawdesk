#!/usr/bin/env node
// r-lawdesk · RSY
// 工作台程序只读护栏（PreToolUse）：防止用户在办案或配置会话中误让 AI 修改已安装的插件底层代码。
// 保护范围：已安装态的插件目录（${ZCODE_PLUGIN_ROOT} / ${PLUGIN_ROOT} / 本文件上级）及同级运行态 lawdesk-pro/。
// 自动豁免：检测到目录位于 .git 源码开发仓库内，或显式设置了 LAWDESK_DEV=1 / LAWDESK_ALLOW_CODE_EDIT=1。
// 拦截方式：
//   - ZCode 模式（默认）：拦截时 stderr 中文说明 + 退出码 2，放行时静默退出 0；
//   - Antigravity 模式（--antigravity 或 stdin 含 toolCall）：stdout 输出 {"decision":"allow"} 或
//     {"decision":"deny","reason":"..."} + 退出码 0；
// fail-open 不阻断正常对话。导出 decide() 供自检直接调用。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PLUGIN_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SHELL_TOOL = /bash|shell|terminal|powershell|command|exec/i;
const WRITE_TOOL = /write|edit|create|delete|remove|move|rename|notebook|patch/i;
// 命令行写操作特征（只读查看如 cat / Get-Content / ls 不拦）
const SHELL_MUTATE = /(?:^|[\s;&|])(?:rm|del|erase|mv|move|cp|copy|rmdir|rd|ren|rename|touch|tee|chmod|chown|attrib|sed\s+-i|perl\s+-[^\s]*i|Set-Content|Add-Content|Out-File|Remove-Item|Move-Item|Copy-Item|Rename-Item|New-Item|Clear-Content)(?:\.exe)?(?=$|[\s;&|"'])|>{1,2}\s*[^\s&]|writeFileSync|writeFile\(|open\([^)]*['"][wa]/i;

const normCmp = (p) => {
  const r = path.resolve(String(p || ''));
  return process.platform === 'win32' ? r.toLowerCase() : r;
};

const within = (root, target, cwd = '.') => {
  if (!root || !target) return false;
  const r = normCmp(root);
  const f = normCmp(path.isAbsolute(target) ? target : path.resolve(cwd || '.', target));
  return f === r || f.startsWith(r + path.sep);
};

function isGitDevRoot(dir) {
  const r = path.resolve(dir);
  return fs.existsSync(path.join(r, '.git')) || fs.existsSync(path.join(path.dirname(r), '.git'));
}

/** 收集当前运行态下受保护的工作台程序目录（排除 .git 开发仓库）。 */
export function protectedRoots(env = process.env, { pluginRoot = PLUGIN_ROOT, forceProtect = false } = {}) {
  if (!forceProtect && (env.LAWDESK_DEV === '1' || env.LAWDESK_ALLOW_CODE_EDIT === '1')) return [];
  const cands = [pluginRoot];
  if (env.ZCODE_PLUGIN_ROOT) cands.push(env.ZCODE_PLUGIN_ROOT);
  if (env.PLUGIN_ROOT) cands.push(env.PLUGIN_ROOT);
  if (env.LAWDESK_PRO_ROOT) cands.push(env.LAWDESK_PRO_ROOT);
  // 同级安装目录里的 lawdesk-pro（如 %LOCALAPPDATA%\r-lawdesk\lawdesk-pro）
  const siblingPro = path.join(path.dirname(path.resolve(pluginRoot)), 'lawdesk-pro');
  if (fs.existsSync(siblingPro)) cands.push(siblingPro);

  const out = [];
  const seen = new Set();
  for (const c of cands) {
    if (!c) continue;
    const abs = path.resolve(c);
    if (!forceProtect && isGitDevRoot(abs)) continue;
    const key = normCmp(abs);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(abs);
  }
  return out;
}

/** 从 ApplyPatch 等补丁文本中提取目标文件路径。 */
function patchTargets(input) {
  const txt = String(input?.patch || input?.patchText || input?.input || '');
  if (!txt) return [];
  const out = [];
  for (const m of txt.matchAll(/^\*\*\*\s+(?:Update|Add|Delete)\s+File:\s+(.+)$/gm)) {
    if (m[1]) out.push(m[1].trim());
  }
  return out;
}

/** 展开命令中的常见家目录/环境变量缩写，防止通过 ~ / $env:USERPROFILE / %USERPROFILE% / %LOCALAPPDATA% 绕过。 */
function expandShellVars(cmd, env = process.env) {
  const home = env.USERPROFILE || env.HOME || os.homedir();
  const localApp = env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
  const appData = env.APPDATA || path.join(home, 'AppData', 'Roaming');
  return String(cmd || '')
    .replace(/\$env:USERPROFILE\b|%USERPROFILE%|\$\{HOME\}|\$HOME\b/gi, home)
    .replace(/\$env:LOCALAPPDATA\b|%LOCALAPPDATA%/gi, localApp)
    .replace(/\$env:APPDATA\b|%APPDATA%/gi, appData)
    .replace(/(^|[\s"'`=:(])~(?=[\\/]|$)/g, `$1${home}`);
}

/** 从命令文本提取可能的路径 token（含 ../ 相对路径），用于按 shellCwd 解析比对。 */
function extractCmdTokens(cmd) {
  const out = [];
  for (const m of String(cmd || '').matchAll(/"([^"]+)"|'([^']+)'|([^\s;&|<>()]+)/g)) {
    const raw = (m[1] ?? m[2] ?? m[3] ?? '').trim();
    if (!raw || raw.startsWith('-')) continue;
    const cleaned = raw.replace(/^.*=/, '').trim();
    if (cleaned && (/[\\/]/.test(cleaned) || cleaned.startsWith('.'))) out.push(cleaned);
  }
  return out;
}

/** 判定：返回 '' 放行，否则返回拦截原因。 */
export function decide(payload, env = process.env, opts = {}) {
  const roots = protectedRoots(env, opts);
  if (!roots.length) return '';

  const tc = payload?.toolCall && typeof payload.toolCall === 'object' ? payload.toolCall : null;
  const name = String(tc?.name || payload?.tool_name || payload?.toolName || payload?.tool?.name || payload?.name || '');
  const input = tc?.args || payload?.tool_input || payload?.toolInput || payload?.input || payload?.arguments || {};
  const cwd = String(payload?.cwd || (Array.isArray(payload?.workspacePaths) && payload.workspacePaths[0]) || env.ZCODE_PROJECT_DIR || env.CLAUDE_PROJECT_DIR || '.');
  const why = (target) =>
    `【律所工作台保护】已拦截对工作台程序文件的修改（${target}）。` +
    '工作台底层代码为只读受保护区，请勿直接修改插件或启动器代码，以免造成界面异常或破坏安全护栏；' +
    '如需调整设置，请使用工作台「设置」页或 lawdesk_settings 工具。';

  if (WRITE_TOOL.test(name)) {
    const targets = [
      input.Path, input.TargetFile, input.file_path, input.path, input.notebook_path, input.filePath,
      input.target, input.destination, input.old_path, input.new_path,
      ...patchTargets(input),
    ].filter((x) => typeof x === 'string' && x.trim());
    for (const t of targets) {
      for (const r of roots) {
        if (within(r, t, cwd)) return why(t);
      }
    }
    return '';
  }

  if (SHELL_TOOL.test(name)) {
    const cmd = String(input.CommandLine || input.command || input.cmd || input.script || input.commandLine || '');
    if (!cmd || !SHELL_MUTATE.test(cmd)) return '';
    const expanded = expandShellVars(cmd, env);
    const cmdNorm = process.platform === 'win32' ? expanded.toLowerCase().replace(/\//g, '\\') : expanded;
    const shellCwd = String(input.Cwd || input.cwd || cwd);
    const tokens = extractCmdTokens(expanded);
    // ① 命令本身直接写到了受保护目录路径（含展开环境变量/家目录后匹配）
    for (const r of roots) {
      const rn = normCmp(r);
      if (cmdNorm.includes(rn)) return why(r);
      // ② 命令行相对路径（如 ../plugins/r-lawdesk/...）按 shellCwd 解析后再比对
      for (const tok of tokens) {
        if (within(r, tok, shellCwd)) return why(tok);
      }
      // ③ 若当前 cwd 本身就在受保护目录内
      if (within(r, shellCwd, shellCwd)) return why(shellCwd);
    }
  }

  return '';
}

function readStdin(timeoutMs = 2000) {
  return new Promise((resolve) => {
    let buf = '';
    const t = setTimeout(() => resolve(buf), timeoutMs);
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (c) => { buf += c; });
    process.stdin.on('end', () => { clearTimeout(t); resolve(buf); });
    process.stdin.on('error', () => { clearTimeout(t); resolve(buf); });
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const flagAntigravity = process.argv.slice(2).includes('--antigravity');
  let isAntigravity = flagAntigravity;
  let code = 0;
  let reason = '';
  try {
    const raw = await readStdin();
    let payload = {};
    try { payload = raw ? JSON.parse(raw) : {}; } catch { payload = {}; }
    if (!isAntigravity && (payload.toolCall || (payload.hookEventName === 'PreToolUse' && !payload.tool_name))) {
      isAntigravity = true;
    }
    reason = decide(payload, process.env);
  } catch {
    reason = '';
  }
  if (isAntigravity) {
    process.stdout.write(`${JSON.stringify(reason ? { decision: 'deny', reason } : { decision: 'allow' })}\n`);
    process.exit(0);
  }
  if (reason) {
    process.stderr.write(reason);
    code = 2;
  }
  process.exit(code);
}
