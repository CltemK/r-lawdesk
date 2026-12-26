// 律所工作台 Pro 启动器：
// 1. 找到 ZCode；CDP 端口没开时以 --remote-debugging-port 启动它（ZCode 已在运行但没开端口：只提示，绝不杀进程）
// 2. 起本地辅助服务（127.0.0.1，随机 token）
// 3. 连 CDP，向 ZCode 应用页面注入 inject.js + stats-bar.js（新文档自动注入 + 已打开页面立即注入）
// 4. 常驻；CDP 断开自动重连，ZCode 退出后启动器随之退出
import { spawn, execSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { Cdp, browserWsUrl, cdpAlive } from './cdp.mjs';
import { findZcode } from './paths.mjs';
import { startHelper } from './helper.mjs';
import { maybeTriggerDailyDigest } from './digest-trigger.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const INJECT = path.resolve(here, '..', 'inject', 'inject.js');
const STATS_BAR = path.resolve(here, '..', 'inject', 'stats-bar.js'); // 会话统计条（与 inject.js 同源注入，独立版本与清理）
const LOG = path.join(process.env.LAWDESK_HOME || path.join(os.homedir(), '.zcode', 'r-lawdesk'), 'lawdesk-pro.log');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const USAGE = `律所工作台 Pro —— ZCode 界面增强启动器（侧栏分类分区、自动隐藏、运行中/未读高亮、工作台浮层）

用法: lawdesk-pro [选项]
  --cdp-port <端口>     ZCode 调试端口（默认动态分配空闲端口，持久化于 cdp-port）
  --helper-port <端口>  本地辅助服务端口（默认 47899）
  --zcode-path <路径>   ZCode 可执行文件
  --inject-only         只注入已开调试端口的 ZCode，不启动新实例
  -v, --verbose         详细日志
  -h, --help            帮助`;

function parseArgs(argv) {
  const envCdp = Number(process.env.LAWDESK_CDP_PORT) || 0;
  const o = { cdpPort: envCdp, cdpExplicit: envCdp > 0, helperPort: Number(process.env.LAWDESK_HELPER_PORT) || 47899, zcodePath: '', injectOnly: false, verbose: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--cdp-port') { o.cdpPort = Number(argv[++i]); o.cdpExplicit = true; }
    else if (a === '--helper-port') o.helperPort = Number(argv[++i]);
    else if (a === '--zcode-path') o.zcodePath = argv[++i];
    else if (a === '--inject-only' || a === '--no-launch') o.injectOnly = true;
    else if (a === '-v' || a === '--verbose') o.verbose = true;
    else if (a === '-h' || a === '--help') o.help = true;
    else { console.error(`未知参数：${a}`); o.help = true; o.bad = true; }
  }
  return o;
}

function allocFreePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const addr = s.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      s.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

function fileLog(line) {
  try {
    fs.mkdirSync(path.dirname(LOG), { recursive: true });
    if (fs.existsSync(LOG) && fs.statSync(LOG).size > 512 * 1024) fs.renameSync(LOG, `${LOG}.old`);
    fs.appendFileSync(LOG, `[${new Date().toISOString()}] ${line}${os.EOL}`);
  } catch { /* */ }
}

function zcodeRunning() {
  try {
    if (process.platform === 'win32') {
      const out = execSync('tasklist /FI "IMAGENAME eq ZCode.exe" /NH', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
      return out.split(/\r?\n/).some((l) => { const m = /^\S+\s+(\d+)/.exec(l.trim()); return m && Number(m[1]) !== process.pid; });
    }
    const out = execSync(`pgrep -x ${process.platform === 'darwin' ? 'ZCode' : 'zcode'} || true`, { encoding: 'utf8' });
    return out.split('\n').some((s) => /^\d+$/.test(s.trim()) && Number(s) !== process.pid);
  } catch { return false; }
}

/** 只注入 ZCode 自己的应用页面：插件沙箱、外部网站、devtools、本启动器的抽屉页一律跳过（防 token 外泄）。 */
export function injectable(url, helperOrigin) {
  const u = String(url || '');
  if (!u || u.startsWith(helperOrigin)) return false;
  if (/^(zcode-sandbox|devtools|chrome|chrome-extension|about|data|blob|view-source):/i.test(u)) return false;
  if (/^https?:\/\//i.test(u)) return /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$|\?|#)/i.test(u);
  return true; // file:// 与 app:// 等应用自身协议
}

export async function run(argv) {
  const args = parseArgs(argv);
  if (args.help) { console.log(USAGE); process.exitCode = args.bad ? 1 : 0; return; }
  const log = (...a) => { const s = a.join(' '); fileLog(s); if (args.verbose) console.log('[lawdesk-pro]', s); };
  const say = (s) => { fileLog(s); console.log(`[lawdesk-pro] ${s}`); };
  log('启动器启动');

  // token 持久化（~/.zcode/r-lawdesk/helper-token）：启动器重启不换 token——
  // 已打开的抽屉面板/注入页揣着旧 token，随机换新会让它们全部 403（真机实录：读取侧栏设置失败（403））。
  const lawdeskHome = process.env.LAWDESK_HOME || path.join(os.homedir(), '.zcode', 'r-lawdesk');
  const tokenFile = path.join(lawdeskHome, 'helper-token');
  const cdpPortFile = path.join(lawdeskHome, 'cdp-port');
  if (!args.cdpExplicit) {
    let savedPort = 0;
    try { savedPort = Number(fs.readFileSync(cdpPortFile, 'utf8').trim()) || 0; } catch { /* */ }
    if (savedPort > 0 && savedPort <= 65535 && await cdpAlive(savedPort)) {
      args.cdpPort = savedPort;
    } else if (!args.injectOnly) {
      args.cdpPort = await allocFreePort();
      try { fs.mkdirSync(path.dirname(cdpPortFile), { recursive: true }); fs.writeFileSync(cdpPortFile, String(args.cdpPort), { mode: 0o600 }); } catch (e) { log(`cdp-port 文件写失败：${e.message}`); }
    } else {
      args.cdpPort = savedPort || 9339;
    }
  }
  let token = '';
  try { token = fs.readFileSync(tokenFile, 'utf8').trim(); } catch { /* */ }
  if (!/^[0-9a-f]{32}$/.test(token)) {
    token = crypto.randomBytes(16).toString('hex');
    try { fs.mkdirSync(path.dirname(tokenFile), { recursive: true }); fs.writeFileSync(tokenFile, token, { mode: 0o600 }); } catch (e) { log(`token 文件写失败（继续用内存 token）：${e.message}`); }
  }
  const helperOrigin = `http://127.0.0.1:${args.helperPort}`;
  let server;
  // 先起辅助服务再拉 ZCode：端口被占＝已有启动器实例在跑，这里直接退出，
  // 不再像旧版那样先 spawn 一个多余的 ZCode 才发现要退出（真机实录 02:05/05:30 两条日志）。
  // 例外（2026-11-24）：ZCode 已经退出、上一个启动器实例还在收尾（它要等调试端口持续 10 秒不可达才结束）——
  // 这十几秒里用户点快捷方式重开 ZCode，原先会撞端口后静默退出、ZCode 打不开。这种情况等它收尾，最多 15 秒。
  for (let attempt = 0; ; attempt++) {
    try {
      server = await startHelper({ port: args.helperPort, token, log });
      break;
    } catch (e) {
      if (!String(e?.code || e?.message).includes('EADDRINUSE')) throw e;
      const zcodeUp = await cdpAlive(args.cdpPort).catch(() => false);
      if (args.injectOnly || zcodeUp || attempt >= 30) {
        say(`辅助服务端口 ${args.helperPort} 已被占用——另一个启动器实例正在运行，本次退出（不重复注入）。`);
        process.exit(0);
      }
      if (attempt === 0) say(`辅助服务端口 ${args.helperPort} 暂被上一个启动器实例占着（ZCode 已退出、它在收尾）：最多等 15 秒…`);
      await sleep(500);
    }
  }
  say(`辅助服务：${helperOrigin}`);

  if (!(await cdpAlive(args.cdpPort))) {
    if (args.injectOnly) throw new Error(`--inject-only：端口 ${args.cdpPort} 上没有开调试端口的 ZCode`);
    const exe = findZcode(args.zcodePath);
    if (zcodeRunning()) {
      // 进程在而端口没开，最常见是「ZCode 正在退出」（调试端口先关、进程后走）——等它退净再拉新，
      // 避免用户在退出窗口期点快捷方式时静默失败（真机实录：2026-11-14 18:35/18:48/21:29/22:06 四轮）。
      say('ZCode 进程仍在但没有调试端口：可能在退出中，最多等 20 秒…');
      const t0 = Date.now();
      while (zcodeRunning() && Date.now() - t0 < 20000) await sleep(500);
      if (zcodeRunning()) {
        throw new Error('ZCode 已在运行但没有开调试端口，无法注入。常见原因：ZCode 是用别的方式打开的（比如任务栏固定的 ZCode.exe，不带调试端口）。请完全退出 ZCode（含托盘图标）后，再用「ZCode 律所版」打开。（启动器不会替你关闭正在运行的 ZCode）');
      }
      say('旧 ZCode 进程已退出，继续拉起新实例。');
    }
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE; // 启动器自身可能借 ZCode 运行时跑，这个变量绝不能带给 ZCode 本体
    // 移除 --remote-allow-origins=*：保留 Chromium 默认跨源保护（本地 Node WebSocket 不发 Origin，浏览器恶意网页会被拦截）
    const child = spawn(exe, [`--remote-debugging-port=${args.cdpPort}`], { detached: true, stdio: 'ignore', env });
    child.on('error', (e) => say(`启动 ZCode 失败：${e.message}`));
    child.unref();
    say(`已启动 ZCode：${exe}（pid=${child.pid}），等待调试端口 ${args.cdpPort}…`);
    const t0 = Date.now();
    while (!(await cdpAlive(args.cdpPort))) {
      if (Date.now() - t0 > 240000) {
        say(`超时：240 秒内调试端口 ${args.cdpPort} 未开。ZCode 进程${zcodeRunning() ? '存在' : '不存在'}（存在但无端口=启动参数被丢弃或被安全软件拦截）。`);
        throw new Error(`等待 ZCode 调试端口 ${args.cdpPort} 超时（240s）`);
      }
      if ((Date.now() - t0) % 10000 < 450) log(`仍在等待端口 ${args.cdpPort}…（${Math.round((Date.now() - t0) / 1000)}s）`);
      await sleep(400);
    }
  } else {
    log(`复用已开调试端口 ${args.cdpPort} 的 ZCode`);
  }

  // 每个自然日第一次打开 ZCode（＝本启动器随 ZCode 启动）：替「每日邮件微信简报」自动化任务跑一轮。
  // 延迟 20 秒让 ZCode 启动与 sqlite 空闲下来；当天已出产物/原生定时已跑过会自动让路（digest-trigger 内三层查重）。
  setTimeout(() => {
    maybeTriggerDailyDigest({ log }).catch((e) => log(`简报触发异常：${e?.stack || e}`));
  }, 20000);

  const source = () => {
    let bar = '';
    try { bar = fs.readFileSync(STATS_BAR, 'utf8'); } catch { /* 统计条缺失不影响侧栏增强 */ }
    return `window.__LAWDESK__=${JSON.stringify({ helper: helperOrigin, token })};\n${fs.readFileSync(INJECT, 'utf8')}\n;${bar}`;
  };

  async function attach() {
    const cdp = new Cdp(await browserWsUrl(args.cdpPort));
    await cdp.connect();
    const done = new Set();
    const sessions = new Map(); // targetId -> sessionId（autoattach 抓到的所有 page 目标，含尚未可注入的空白页）
    async function injectTarget(sessionId, targetInfo) {
      try {
        const src = source();
        await cdp.send('Page.enable', {}, sessionId);
        await cdp.send('Page.setBypassCSP', { enabled: true }, sessionId).catch(() => {});
        // 新文档注入与手动注入共用同一份 injectable 判定（此前这里是只排 zcode-sandbox/devtools/helperOrigin
        // 的宽松版：已注入页面导航到外部网站时，新文档脚本仍会带上 helper token——2026-11-10 审计 R4）
        await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: `if((${String(injectable)})(location.href, ${JSON.stringify(helperOrigin)})){${src}}`, runImmediately: true }, sessionId);
        const r = await cdp.send('Runtime.evaluate', { expression: src, silent: true }, sessionId);
        if (r?.exceptionDetails) log(`注入异常：${r.exceptionDetails.exception?.description || ''}`);
        log(`已注入：${targetInfo.url.slice(0, 100)}`);
      } catch (e) {
        done.delete(targetInfo.targetId);
        log(`注入失败：${e.message}`);
      }
    }
    cdp.on(async (msg) => {
      if (msg.method !== 'Target.attachedToTarget') return;
      const { sessionId, targetInfo } = msg.params;
      if (targetInfo.type !== 'page') return;
      sessions.set(targetInfo.targetId, sessionId);
      if (!injectable(targetInfo.url, helperOrigin) || done.has(targetInfo.targetId)) return;
      done.add(targetInfo.targetId);
      await injectTarget(sessionId, targetInfo);
    });
    await cdp.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true });
    // 兜底扫尾：冷启动时页面目标常以 about:blank/空 URL 附加，一次性逻辑会错过；
    // 每 3 秒查目标表，对「现在可注入且还没注入」的页面手动附加注入（含导航完成后与后来新开的窗口）。
    const sweep = setInterval(async () => {
      if (cdp.closed) { clearInterval(sweep); return; }
      try {
        const { targetInfos } = await cdp.send('Target.getTargets');
        for (const t of targetInfos) {
          if (t.type !== 'page' || !injectable(t.url, helperOrigin) || done.has(t.targetId)) continue;
          done.add(t.targetId);
          let sid;
          try { sid = (await cdp.send('Target.attachToTarget', { targetId: t.targetId, flatten: true })).sessionId; }
          catch { sid = sessions.get(t.targetId); }
          if (sid) await injectTarget(sid, t);
          else done.delete(t.targetId);
        }
      } catch (e) { log(`sweep 失败：${e.message}`); }
    }, 3000);
    return cdp;
  }

  let cdp = await attach();
  say('已注入 ZCode。保持本进程运行以维持增强（关掉不影响 ZCode 本身）。');
  const stop = () => { try { cdp.close(); } catch { /* */ } server.close(); process.exit(0); };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);

  // 断线重连；ZCode 关闭（端口持续不可达）后退出
  let downSince = 0;
  for (;;) {
    await sleep(2000);
    if (!cdp.closed) { downSince = 0; continue; }
    if (await cdpAlive(args.cdpPort)) {
      try { cdp = await attach(); log('CDP 已重连'); downSince = 0; } catch (e) { log(`重连失败：${e.message}`); }
      continue;
    }
    downSince ||= Date.now();
    if (Date.now() - downSince > 10000) { say('ZCode 已退出，启动器结束。'); stop(); }
  }
}
