// 无头 ZCode 会话：用 ZCode 自带 CLI（<安装目录>/resources/glm/zcode.cjs）在后台跑一轮。
// 启动方式与 lawdesk-pro/src/host/digest-trigger.mjs（每日简报首开触发，真机跑通）一致；插件安装时只带 r-lawdesk/，
// 不能跨包引用，所以这里是插件自包含的一份：
//   node zcode.cjs --prompt <任务> --cwd <工作区> --mode yolo --json
//   env：ZCODE_BUILTIN_PROVIDER_CONFIG_FILE + ZCODE_PERSONAL_PROVIDER_CONFIG_FILE 两个都在 CLI 才不去猜 provider 目录（2026-11-14 实证）；
//        ZCODE_DATA_BASE_DIR 与桌面端同一数据目录（会话才出现在 ZCode 侧栏）。
// 子代理（2026-11-28 实证）：无头 CLI 的 Provider Registry 里没有任何 `account:` 前缀的 provider（那是应用内登录账号的注册方式），
//   代理定义（~/.zcode/agents/*.md）的 model 钉成 `account:…/…` 时，应用里能派、无头会话里报「Provider Registry 中不存在 Provider」。
//   代理要么不钉 model（继承会话默认，插件自带的就是这样），要么钉非 `account:` 前缀的 provider，并留意该账号额度。
// 无头没人点「允许」，只能 yolo；安全边界由调用方加的环境变量 + 插件 PreToolUse 钩子（hooks/draft-guard.mjs）把守。
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { HOME } from './store.mjs';
import { tasksDbFile } from './zcode-sessions.mjs';

function zcodeExeCandidates() {
  const home = os.homedir();
  if (process.platform === 'win32') {
    const lad = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
    const pf = process.env.ProgramFiles || 'C:\\Program Files';
    return [path.join(lad, 'Programs', 'ZCode', 'ZCode.exe'), path.join(pf, 'ZCode', 'ZCode.exe'), 'D:\\Program Files\\ZCode\\ZCode.exe', 'D:\\ZCode\\ZCode.exe', 'C:\\ZCode\\ZCode.exe'];
  }
  if (process.platform === 'darwin') return ['/Applications/ZCode.app/Contents/MacOS/ZCode', path.join(home, 'Applications', 'ZCode.app', 'Contents', 'MacOS', 'ZCode')];
  return ['/opt/ZCode/zcode', '/usr/lib/zcode/zcode', '/usr/share/zcode/zcode', path.join(home, '.local', 'share', 'ZCode', 'zcode')];
}

/** 找 CLI：LAWDESK_ZCODE_CLI（zcode.cjs）→ LAWDESK_ZCODE_PATH / 常见安装位的 ZCode 可执行文件旁 resources/glm/zcode.cjs。 */
export function findCli() {
  const custom = process.env.LAWDESK_ZCODE_CLI;
  if (custom && fs.existsSync(custom)) return { cjs: custom, root: path.dirname(path.dirname(path.dirname(custom))) };
  for (const exe of [process.env.LAWDESK_ZCODE_PATH, ...zcodeExeCandidates()].filter(Boolean)) {
    let d = path.dirname(exe);
    for (let i = 0; i < 3; i++) {
      for (const sub of [['resources', 'glm'], ['Contents', 'Resources', 'glm'], ['Resources', 'glm']]) {
        const cjs = path.join(d, ...sub, 'zcode.cjs');
        if (fs.existsSync(cjs)) return { cjs, root: path.dirname(path.dirname(path.dirname(cjs))) };
      }
      d = path.dirname(d);
    }
  }
  return { error: '找不到 ZCode 的命令行（resources/glm/zcode.cjs）。ZCode 装在非默认位置的话，设环境变量 LAWDESK_ZCODE_PATH 指向 ZCode.exe' };
}

function builtinProviderConfig(root) {
  for (const p of [path.join(root, 'resources', 'config', 'provider', 'zcode-builtin.json'), path.join(root, 'resources', 'glm', 'provider', 'zcode-builtin.json')]) {
    if (fs.existsSync(p)) return p;
  }
  return '';
}

/** 个人 provider 配置的原样副本（CLI 取「排第一」的模型＝桌面端当前默认）。读不到写空壳，CLI 走默认模型。 */
function personalProviderConfig(dataDir) {
  const out = path.join(HOME, 'headless-model.json');
  fs.mkdirSync(HOME, { recursive: true });
  try {
    fs.writeFileSync(out, fs.readFileSync(path.join(dataDir, 'v2', 'provider_config.json')));
  } catch {
    fs.writeFileSync(out, JSON.stringify({ schemaVersion: 1, config: {} }), 'utf8');
  }
  return out;
}

/** 进程还活着吗（detached 子进程退出后 pid 不再可探）。 */
export function pidAlive(pid) {
  if (!pid || !Number.isInteger(pid)) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e?.code === 'EPERM'; }
}

/**
 * 后台起一轮无头会话。返回 {ok, pid, log, error}。
 * extraEnv：调用方的标记（如 LAWDESK_DRAFT），钩子据此限制本会话。omitEnv：排查用，去掉指定变量。spawnImpl 可注入（自检）。
 */
export function startHeadless({ prompt, cwd, extraEnv = {}, logName = 'headless-run.log', omitEnv = [] }, { spawnImpl = spawn, cli = findCli() } = {}) {
  if (cli.error) return { ok: false, error: cli.error };
  const dbFile = tasksDbFile();
  const dataDir = path.dirname(path.dirname(dbFile)); // <数据目录>/.zcode
  const builtin = builtinProviderConfig(cli.root);
  const env = { ...process.env, ...extraEnv };
  if (/electron|zcode(\.exe)?$/i.test(process.execPath)) env.ELECTRON_RUN_AS_NODE = '1';
  else delete env.ELECTRON_RUN_AS_NODE;
  if (builtin) env.ZCODE_BUILTIN_PROVIDER_CONFIG_FILE = builtin;
  env.ZCODE_PERSONAL_PROVIDER_CONFIG_FILE = personalProviderConfig(dataDir);
  env.ZCODE_DATA_BASE_DIR = dataDir; // 与简报触发器同一写法（真机跑通）
  for (const k of omitEnv) delete env[k]; // 排查用（scripts/subagent-try.mjs）：去掉某个变量看 CLI 怎么走
  const log = path.join(HOME, logName);
  fs.mkdirSync(HOME, { recursive: true });
  const fd = fs.openSync(log, 'a');
  fs.writeSync(fd, `\n===== ${new Date().toISOString()} 无头会话 cwd=${cwd} =====\n${builtin ? '' : '（没找到 zcode-builtin.json，CLI 可能报「无法定位 Built-in Provider Config」）\n'}`);
  try {
    const child = spawnImpl(process.execPath, [cli.cjs, '--prompt', prompt, '--cwd', cwd, '--mode', 'yolo', '--json'], { cwd, detached: true, stdio: ['ignore', fd, fd], windowsHide: true, env });
    child.unref?.();
    return { ok: true, pid: child.pid || null, log };
  } catch (e) {
    return { ok: false, error: `起无头会话失败：${e?.message || e}`, log };
  } finally {
    try { fs.closeSync(fd); } catch { /* */ }
  }
}
