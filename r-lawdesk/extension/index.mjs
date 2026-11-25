// r-lawdesk · RSY
// r-lawdesk 扩展：由 ZCode 的扩展宿主加载（声明在 .zcode-plugin/plugin.json 的 extension 字段），
// 把 ZCode 官方扩展接口里工作台要用的两项能力接到本地辅助服务（lawdesk-pro helper，127.0.0.1）：
//
//   ① workbench.startDraft —— 在指定工作区开新草稿并预填文字。「＋新会话并填目录」的官方通道：
//      ZCode 自己完成切工作区、开草稿、落文字，不再靠注入脚本模拟点按钮、往输入框打字、猜草稿是否就绪。
//   ② workbench.onDidChange / visibleSessions —— 上报当前可见会话（带 isDraft）。辅助服务据此把
//      「事项归属意图」绑定到具体草稿，会话发出首条消息后精确挂到该事项，不会误挂同项目下的旧会话。
//
// 两项能力的授权要求都是 none（不需要用户在 ZCode 里授权）。本模块只用 Node 内置能力；
// 接口缺失（旧版 ZCode）或辅助服务没开时安静降级，不影响插件其余部分。
//
// 与辅助服务的协议（一律带 X-Lawdesk-Token，token 与端口从 <LAWDESK_HOME>/ 下读）：
//   POST /api/ext/hello      { pid, version, caps }        心跳兼登记
//   GET  /api/ext/poll       → 200 { id, cmd, args } | 204 长轮询领指令（最多等 20 秒）
//   POST /api/ext/result     { id, ok, error?, message?, data? }
//   POST /api/ext/sessions   { sessions: [{ sessionId, workspacePath, isDraft, focused }] }
// 指令：startDraft { text, workspacePath? } | visibleSessions | ping

import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const VERSION = '1.0.0';
const DEFAULT_PORT = 47899;
const HOME_DIR = () => process.env.LAWDESK_HOME || path.join(os.homedir(), '.zcode', 'r-lawdesk');
const LOG_MAX_BYTES = 512 * 1024;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const errCode = (e) => String(e?.code || (typeof e === 'string' ? e : 'error'));
const errText = (e) => String(e?.message || e);

function readHomeFile(name) {
  try { return fs.readFileSync(path.join(HOME_DIR(), name), 'utf8').trim(); } catch { return ''; }
}

/** 辅助服务地址：以它启动时落盘的 helper-port 为准（每次请求现读，辅助服务换端口重启也能跟上）。 */
export function helperBase() {
  const p = Number(readHomeFile('helper-port'));
  return `http://127.0.0.1:${Number.isInteger(p) && p > 0 && p < 65536 ? p : DEFAULT_PORT}`;
}

function fileLog(line) {
  try {
    const f = path.join(HOME_DIR(), 'ext-bridge.log');
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.appendFileSync(f, `${new Date().toISOString()} ${line}\n`);
    if (fs.statSync(f).size > LOG_MAX_BYTES) fs.renameSync(f, `${f}.1`);
  } catch { /* 日志失败不影响功能 */ }
}

/** POST/GET 一个 JSON 请求：204 返回 null，其余非 2xx 抛错。优先全局 fetch，宿主进程没给 fetch 时走 node:http。 */
function fetchRequest({ base, token, method, pathname, body, timeoutMs = 45000 }) {
  return new Promise((resolve, reject) => {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), timeoutMs);
    const done = (fn, v) => { clearTimeout(timer); fn(v); };
    fetch(base + pathname, {
      method, signal: ac.signal,
      headers: { 'content-type': 'application/json', 'x-lawdesk-token': token },
      body: body === undefined ? undefined : JSON.stringify(body),
    }).then(async (r) => {
      if (r.status === 204) return done(resolve, null);
      if (!r.ok) return done(reject, new Error(`${pathname} ${r.status}`));
      done(resolve, await r.json());
    }, (e) => done(reject, new Error(errText(e))));
  });
}

function httpRequest({ base, token, method, pathname, body, timeoutMs = 45000 }) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const req = http.request(`${base}${pathname}`, {
      method, timeout: timeoutMs,
      headers: { 'content-type': 'application/json', 'x-lawdesk-token': token, ...(payload ? { 'content-length': Buffer.byteLength(payload) } : {}) },
    }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { text += c; });
      res.on('end', () => {
        if (res.statusCode === 204) return resolve(null);
        if (res.statusCode < 200 || res.statusCode >= 300) return reject(new Error(`${pathname} ${res.statusCode}`));
        try { resolve(text ? JSON.parse(text) : null); } catch (e) { reject(e); }
      });
    });
    req.on('timeout', () => req.destroy(new Error(`${pathname} 超时`)));
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

const request = typeof fetch === 'function' ? fetchRequest : httpRequest;

const pickSessions = (list) => (Array.isArray(list) ? list : [])
  .filter((s) => s && typeof s.sessionId === 'string')
  .map((s) => ({ sessionId: s.sessionId, workspacePath: String(s.workspace?.workspacePath || ''), isDraft: !!s.isDraft, focused: !!s.focused }));

/** 建一条「扩展 → 辅助服务」的桥。context 在 activate 时才拿到，所以经 getContext() 取。 */
export function createBridge({ getContext, base = helperBase, token = () => readHomeFile('helper-token'), log = console, file = fileLog, transport = request }) {
  let running = false;
  let lastSessions = '';
  let warnAt = 0;
  const ctx = () => getContext() || {};
  const caps = () => {
    const wb = ctx().workbench || {};
    return { startDraft: typeof wb.startDraft === 'function', visibleSessions: typeof wb.visibleSessions === 'function', onDidChange: typeof wb.onDidChange === 'function' };
  };
  const call = (method, pathname, body, timeoutMs) => transport({ base: base(), token: token(), method, pathname, body, timeoutMs });

  /** 执行辅助服务下发的一条指令，结果永远是可回传的普通对象（异常转成错误码，不让循环断掉）。 */
  async function run(cmd) {
    const a = cmd?.args || {};
    const wb = ctx().workbench || {};
    try {
      switch (cmd?.cmd) {
        case 'ping':
          return { ok: true, data: { version: VERSION, caps: caps() } };
        case 'startDraft': {
          if (typeof wb.startDraft !== 'function') return { ok: false, error: 'not-supported', message: '当前 ZCode 没有 workbench.startDraft 接口' };
          const input = { text: String(a.text || '') };
          if (a.workspacePath) input.workspace = { workspacePath: String(a.workspacePath) };
          await wb.startDraft(input);
          let sessions = null;
          try { sessions = pickSessions(await wb.visibleSessions()); } catch { /* 草稿可能还没进可见列表：后续变更推送会补 */ }
          return { ok: true, data: { sessions } };
        }
        case 'visibleSessions':
          if (typeof wb.visibleSessions !== 'function') return { ok: false, error: 'not-supported', message: '当前 ZCode 没有 workbench.visibleSessions 接口' };
          return { ok: true, data: { sessions: pickSessions(await wb.visibleSessions()) } };
        default:
          return { ok: false, error: 'unknown-command', message: `未知指令：${cmd?.cmd}` };
      }
    } catch (e) {
      return { ok: false, error: errCode(e), message: errText(e) };
    }
  }

  /** 上报可见会话（内容没变不重发）。辅助服务只拿它做草稿绑定，失败不打扰。 */
  async function pushSessions(list) {
    const sessions = pickSessions(list);
    const key = JSON.stringify(sessions);
    if (key === lastSessions) return;
    lastSessions = key;
    try { await call('POST', '/api/ext/sessions', { sessions }, 8000); } catch { /* 辅助服务没开 */ }
  }

  /** 领指令循环：每轮先心跳（兼登记），再长轮询；辅助服务不可达时每 3 秒重试。 */
  async function pollLoop() {
    while (running) {
      let cmd;
      try {
        await call('POST', '/api/ext/hello', { pid: process.pid, version: VERSION, caps: caps() }, 5000);
        cmd = await call('GET', '/api/ext/poll', undefined, 45000);
      } catch (e) {
        if (Date.now() - warnAt > 60000) { warnAt = Date.now(); log.warn?.(`辅助服务暂不可达，3 秒后重试：${errText(e)}`); }
        await sleep(3000);
        continue;
      }
      if (!cmd?.id) continue;
      const r = await run(cmd);
      try { await call('POST', '/api/ext/result', { id: cmd.id, ok: r.ok !== false, ...r }, 8000); } catch { /* 结果送不回去：辅助服务会按超时处理 */ }
      if (cmd.cmd === 'startDraft' || cmd.cmd === 'visibleSessions') await pushSessions(r.data?.sessions || []);
    }
  }

  return {
    run, pushSessions, caps,
    start() { if (running) return; running = true; return pollLoop(); },
    stop() { running = false; },
    get running() { return running; },
  };
}

let bridge = null;
let offChange = null;

export async function activate(context) {
  const log = context?.log && typeof context.log.info === 'function' ? context.log : console;
  try {
    bridge = createBridge({ getContext: () => context, log });
    fileLog(`activate pid=${process.pid} caps=${JSON.stringify(bridge.caps())}`);
    log.info(`r-lawdesk extension ${VERSION} 激活 caps=${JSON.stringify(bridge.caps())}`);
    const wb = context?.workbench;
    if (typeof wb?.onDidChange === 'function') {
      try {
        offChange = wb.onDidChange((ev) => { bridge.pushSessions(ev?.sessions || []).catch(() => { /* */ }); }, (e) => log.warn?.(`workbench.onDidChange 结束：${errCode(e)} ${errText(e)}`));
      } catch (e) { log.warn?.(`订阅 workbench.onDidChange 失败：${errText(e)}`); }
    }
    if (typeof wb?.visibleSessions === 'function') {
      wb.visibleSessions().then((list) => bridge.pushSessions(list || []), () => { /* 窗口还没就绪 */ });
    }
    bridge.start().catch((e) => log.error(`指令循环异常退出：${errText(e)}`));
  } catch (e) {
    // activate 抛错会让 ZCode 把本扩展记成 failed（直到重载插件）；这里只记日志
    fileLog(`activate error ${errText(e)}`);
    log.error(`r-lawdesk extension 激活过程出错：${errText(e)}`);
  }
}

export async function deactivate() {
  try { offChange?.dispose?.(); } catch { /* */ }
  offChange = null;
  bridge?.stop();
  bridge = null;
  fileLog('deactivate');
}

export { VERSION };
