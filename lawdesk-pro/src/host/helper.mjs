// r-lawdesk · RSY
// 本地辅助服务（仅监听 127.0.0.1）：
//   GET  /api/sidebar   侧栏增强所需的项目清单（分类/状态/运行中）+ ZCode 自己的项目索引（project_id→文件夹、最近会话），注入脚本轮询
//   POST /api/call      代理 r-lawdesk 的 MCP 工具（工作台抽屉面板用）
//   GET  /panel         抽屉宿主页（官方 AppBridge 承载 board.html）
//   GET  /board.html    面板页（r-lawdesk/dist/board.html）
//   POST /api/seen      已在 ZCode 打开的会话 → 清除其「运行完未读」
//   POST /api/dom-running  侧栏 loader 观察到的运行中项目（与钩子信号合并给面板）
//   GET/POST /api/prefs 界面增强开关（~/.zcode/r-lawdesk/ui.json）
//   POST /api/session-intent  事项页「＋新会话」登记归属意图（配对在 /api/sidebar 每次刷新时做：只认意图之后新建的会话）
//   POST /api/start-draft     「＋新会话并填目录」官方通道：经扩展桥让 ZCode 自己开草稿并预填文字
//   /api/ext/*                扩展桥：ZCode 扩展宿主里的 r-lawdesk 扩展在这里登记、领指令、回结果、上报可见会话
// /api/* 一律校验 X-Lawdesk-Token（启动时随机生成，只注入进 ZCode 应用页面与抽屉宿主页）。
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const PRO_ROOT = path.resolve(here, '..', '..');
const LAWDESK_ROOT = path.resolve(PRO_ROOT, '..', 'r-lawdesk');
// Windows 上动态 import 必须用 file:// URL（裸 D:\ 路径会抛 ERR_UNSUPPORTED_ESM_URL_SCHEME）
const importAbs = (p) => import(pathToFileURL(p).href);

import { zcodeProjects } from './zcode-index.mjs';
import { findZcode } from './paths.mjs';
import { maybeTriggerDailyDigest } from './digest-trigger.mjs';
import { sessionStats } from './session-stats.mjs';

let zcodeExe = null; // 懒查找一次；找不到时记录原因，别每次请求都去翻注册表
let zcodeExeError = '';

/** 用官方命令行通道打开工作区：ZCode.exe --open-workspace <路径>（资源管理器右键集成同款）。
 *  与 zcode:// 深链的关键差别：深链来自浏览器要防投毒，主进程 handleDeepLink 会弹「是否打开此文件夹」确认；
 *  命令行参数走 second-instance → handleOpenWorkspacePath → 渲染层 OpenWorkspacePath 事件，全程无确认。
 *  ZCode 已在运行时，新进程被单实例锁转发后立即退出；未运行则顺便把它拉起来。 */
function openWorkspace(root) {
  if (!root || typeof root !== 'string' || !path.isAbsolute(root)) return { ok: false, error: '要传案件文件夹的绝对路径' };
  if (!fs.existsSync(root)) return { ok: false, error: `文件夹不存在：${root}` };
  if (!zcodeExe && !zcodeExeError) {
    try { zcodeExe = findZcode(); } catch (e) { zcodeExeError = e.code === 'ZCODE_NOT_FOUND' ? '找不到 ZCode 可执行文件（可用 LAWDESK_ZCODE_PATH 指定）' : String(e?.message || e); }
  }
  if (!zcodeExe) return { ok: false, error: zcodeExeError || 'ZCode 未找到' };
  try {
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE; // 启动器可能借 ZCode 运行时跑，这个变量不能带给 ZCode 本体
    const child = spawn(zcodeExe, ['--open-workspace', root], { detached: true, stdio: 'ignore', windowsHide: true, env });
    child.unref();
    // spawn 的失败（EACCES/文件被锁）多以异步 error 事件到达：等一小拍再回执，拿得到失败就报失败，
    // 不再「立即返回 ok」让启动失败无反馈（2026-11-10 审计 R7）
    return new Promise((resolve) => {
      let settled = false;
      child.on('error', (e) => { settled = true; resolve({ ok: false, error: `启动失败：${e.message || e}` }); });
      setTimeout(() => { if (!settled) resolve({ ok: true, dispatched: true }); }, 150);
    });
  } catch (e) {
    return { ok: false, error: `启动失败：${e?.message || e}` };
  }
}

// safeTop：抽屉从 ZCode 顶部拖拽条下方开始（no-drag 声明在个别 ZCode 版本上不生效时的兜底，默认关）
// statsBar：会话输入框下方的统计条（token 速度、用量、上下文、当前模型对应的订阅余量），默认开
const DEFAULT_PREFS = { group: true, autoHide: false, badges: true, runningGlow: true, entry: true, safeTop: false, statsBar: true };

export async function startHelper({ port, token, log = () => {} }) {
  const { callTool } = await importAbs(path.join(LAWDESK_ROOT, 'mcp', 'server.mjs'));
  const store = await importAbs(path.join(LAWDESK_ROOT, 'mcp', 'lib', 'store.mjs'));
  const digest = await importAbs(path.join(LAWDESK_ROOT, 'mcp', 'lib', 'digest.mjs'));
  const { zcodeSessions, normRoot } = await importAbs(path.join(LAWDESK_ROOT, 'mcp', 'lib', 'zcode-sessions.mjs'));
  const { ALL_STAGING_DIRS } = await importAbs(path.join(LAWDESK_ROOT, 'mcp', 'lib', 'presets.mjs'));
  const quota = await importAbs(path.join(LAWDESK_ROOT, 'mcp', 'lib', 'ai-quota.mjs'));
  const prefsFile = path.join(store.HOME, 'ui.json');
  const getPrefs = () => ({ ...DEFAULT_PREFS, ...(store.readJson(prefsFile, {}) || {}) });

  // ---- 扩展桥：跑在 ZCode 扩展宿主里的 r-lawdesk 扩展（r-lawdesk/extension/index.mjs）经长轮询到这里领指令。
  // 扩展带来两项官方接口能力：workbench.startDraft（在指定工作区开新草稿并预填文字——「＋新会话并填目录」
  // 不再模拟点击打字）与可见会话上报（草稿 → 归属意图绑定到具体草稿）。扩展没连上时一切走原备用路径。
  // 存活窗口按「每轮长轮询（≤20 秒）都心跳」留足余量；测试可调短（仿扩展停掉后立刻按离线处理）。
  const EXT_ALIVE_MS = Number(process.env.LAWDESK_EXT_ALIVE_MS) || 90000;
  const ext = { seenAt: 0, pid: 0, version: '', caps: {}, waiters: new Set(), queue: [], pending: new Map() };
  // 正挂着长轮询（连接未断）本身就是最强的在线信号：长轮询挂起期间不刷 seenAt，只看时间窗时
  // 窗口短于一轮长轮询（测试调短、或扩展宿主卡顿错过心跳）就会把在线的扩展误判离线、指令改走备用路径。
  // 扩展进程退出时连接关闭，res 'close' 会把 waiter 摘掉，不会把死连接当在线。
  const extAlive = () => ext.waiters.size > 0 || Date.now() - ext.seenAt < EXT_ALIVE_MS;
  /** 领一条指令：有排队的立刻给，否则挂起长轮询（最多 waitMs）。返回 { id, cmd, args } 或 null。 */
  const extNext = (res, waitMs = 20000) => new Promise((resolve) => {
    const w = { resolve, timer: null };
    if (ext.queue.length) return resolve(ext.queue.shift());
    ext.waiters.add(w);
    w.timer = setTimeout(() => { ext.waiters.delete(w); resolve(null); }, waitMs);
    if (res) res.on('close', () => { if (!res.writableEnded && ext.waiters.delete(w)) { clearTimeout(w.timer); resolve(null); } });
  });
  /** 给扩展派一条指令并等结果。扩展不在线立即回 { ok:false, error:'offline' }；超时回 'timeout'。 */
  const extCall = (cmd, args, timeoutMs = 10000) => {
    if (!extAlive()) return Promise.resolve({ ok: false, error: 'offline' });
    return new Promise((resolve) => {
      const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
      const timer = setTimeout(() => { ext.pending.delete(id); resolve({ ok: false, error: 'timeout' }); }, timeoutMs);
      ext.pending.set(id, { resolve, timer });
      const job = { id, cmd, args };
      const waiter = [...ext.waiters][0];
      if (waiter) { ext.waiters.delete(waiter); clearTimeout(waiter.timer); waiter.resolve(job); }
      else ext.queue.push(job);
    });
  };
  /** 归属意图配对：事项页「＋新会话」之后，该工作区里新建的会话挂到对应事项（只认创建时间不早于意图的会话）。 */
  const resolveIntents = () => {
    if (!store.sessionIntents().length) return [];
    const sess = zcodeSessions();
    return store.resolveSessionIntents((root) => sess.byRootFull.get(normRoot(root)) || []);
  };

  // 预览只开给中转站内的文件；reveal（资源管理器定位）放宽到案件库内任意路径 + 简报产物目录（成果卡/事项页/简报卡用）。
  // 路径限定防止 helper 变成任意文件读取口：一切以「落在库根/分类文件夹/简报目录内」为界。
  const STAGING_NAMES = new Set(ALL_STAGING_DIRS);
  const DANGEROUS_OPEN_EXTS = new Set(['.exe', '.bat', '.cmd', '.ps1', '.psm1', '.vbs', '.vbe', '.js', '.jse', '.wsf', '.wsh', '.hta', '.lnk', '.url', '.msi', '.msp', '.scr', '.com', '.pif', '.reg', '.cpl', '.jar', '.chm']);
  const canonPath = (p) => {
    const abs = path.resolve(String(p || ''));
    let real = abs;
    const tail = [];
    let cur = abs;
    for (;;) {
      try { real = path.join(fs.realpathSync(cur), ...tail); break; } catch {
        const parent = path.dirname(cur);
        if (parent === cur) break;
        tail.unshift(path.basename(cur));
        cur = parent;
      }
    }
    return process.platform === 'win32' ? real.toLowerCase() : real;
  };
  const libraryRoots = () => {
    const cfg = store.getConfig();
    return [cfg.library_root, ...Object.values(cfg.category_dirs || {})].filter(Boolean).map((r) => canonPath(r));
  };
  const inLibrary = (p) => {
    const target = canonPath(p);
    return libraryRoots().some((r) => target === r || target.startsWith(r + path.sep));
  };
  // reveal 的根集合：案件库 + 简报产物目录（digestDir() 已处理 config 三态：'' 关闭 → 空、null 自动 → 默认目录）
  const inReveal = (p) => {
    const target = canonPath(p);
    const roots = [...libraryRoots(), digest.digestDir()].filter(Boolean).map((r) => canonPath(r));
    return roots.some((r) => target === r || target.startsWith(r + path.sep));
  };
  // 中转站内＝先在案件库内，且路径上有一段是中转站目录名（新旧名都认）
  const inStaging = (p) => inLibrary(p) && canonPath(p).split(path.sep).some((seg) => STAGING_NAMES.has(seg));
  const PREVIEW_TYPES = {
    '.pdf': 'application/pdf', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
    '.gif': 'image/gif', '.webp': 'image/webp', '.bmp': 'image/bmp',
    '.txt': 'text/plain; charset=utf-8', '.md': 'text/plain; charset=utf-8', '.csv': 'text/plain; charset=utf-8',
  };
  const PREVIEW_LIMIT = 64 * 1024 * 1024;

  let cache = { at: 0, data: null };
  // 注入脚本从侧栏 loader 观察到的运行中项目（钩子之外的第二路信号），合并进面板数据
  let domRunning = new Set();
  const withDom = (p) => (domRunning.has(store.pathKey(p.root)) ? { ...p, running: true, unread: false } : p);
  function mergeBoard(r) {
    const sc = r?.structuredContent;
    if (!sc || !Array.isArray(sc.projects) || !domRunning.size) return r;
    const projects = store.sortProjects(sc.projects.map(withDom));
    const counts = sc.counts ? { ...sc.counts, running: Math.max(sc.counts.running || 0, projects.filter((p) => p.running).length) } : sc.counts;
    return { ...r, structuredContent: { ...sc, projects, counts } };
  }
  async function sidebar() {
    if (Date.now() - cache.at < 1500 && cache.data) return cache.data;
    const cfg = store.getConfig();
    let projects = [];
    let error = '';
    if (cfg.library_root) {
      try {
        projects = store.listProjects({}).map((p) => ({
          root: p.root, folder: path.basename(p.root), name: p.name, client: p.client,
          category: p.category, category_label: p.category_label, status: p.status, status_label: p.status_label,
          running: p.running, running_ids: p.running_ids || [], unread: p.unread, unread_sessions: p.unread_sessions, next_deadline: p.next_deadline,
        }));
      } catch (e) { error = e.message; }
    }
    const zcode = await zcodeProjects().catch((e) => ({ available: false, reason: String(e?.message || e), projects: [] }));
    // 归属意图配对（每次缓存刷新配一轮）：只认「意图登记之后新建」的会话，旧会话不会被改挂
    let linked = [];
    try { linked = resolveIntents(); } catch (e) { log(`归属意图配对失败：${e?.stack || e}`); }
    cache = { at: Date.now(), data: { configured: !!cfg.library_root, library_root: cfg.library_root, projects, zcode, prefs: getPrefs(), ext_connected: extAlive(), linked, error } };
    return cache.data;
  }

  const allowOriginFor = (origin) => {
    const o = String(origin || '').trim();
    if (!o) return '';
    if (o === 'null') return '';
    if (/^(file|app|vscode-webview):\/\//i.test(o)) return o;
    if (/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(o)) return o;
    return '';
  };
  const send = (res, code, body, type = 'application/json; charset=utf-8', extraHeaders = {}, reqOrigin = '') => {
    const allowed = allowOriginFor(reqOrigin || res.__reqOrigin || '');
    res.writeHead(code, {
      'content-type': type,
      'cache-control': 'no-store',
      ...(allowed ? { 'access-control-allow-origin': allowed, vary: 'Origin' } : {}),
      'access-control-allow-headers': 'content-type, x-lawdesk-token',
      'access-control-allow-methods': 'GET, POST, OPTIONS',
      ...extraHeaders,
    });
    res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
  };
  const nonEmpty = (...vals) => vals.every((v) => typeof v === 'string' && v);
  const readBody = async (req) => {
    let s = '';
    for await (const ch of req) { s += ch; if (s.length > 5e6) throw new Error('请求过大'); }
    return s ? JSON.parse(s) : {};
  };

  const hostJs = fs.readFileSync(path.join(PRO_ROOT, 'dist', 'panel-host.js'), 'utf8');
  const panelHtml = (t) => `<!doctype html><html><head><meta charset="utf-8"><title>律所工作台</title>
<style>html,body{margin:0;height:100%;background:transparent}iframe{border:0;width:100%;height:100%;display:block}</style></head>
<body><iframe id="panel" sandbox="allow-scripts allow-same-origin allow-forms allow-modals allow-popups"></iframe>
<script>window.__LAWDESK_TOKEN__=${JSON.stringify(t)};</script><script>${hostJs.replace(/<\/script/gi, '<\\/script')}</script></body></html>`;

  const server = http.createServer(async (req, res) => {
    res.__reqOrigin = String(req.headers.origin || '');
    try {
      const url = new URL(req.url, 'http://127.0.0.1');
      if (req.method === 'OPTIONS') return send(res, 204, '');
      if (url.pathname === '/health') return send(res, 200, { ok: true, app: 'lawdesk-pro' });
      if (url.pathname === '/panel') {
        if (url.searchParams.get('t') !== token) return send(res, 403, 'forbidden', 'text/plain');
        return send(res, 200, panelHtml(token), 'text/html; charset=utf-8');
      }
      if (url.pathname === '/board.html') {
        return send(res, 200, fs.readFileSync(path.join(LAWDESK_ROOT, 'dist', 'board.html')), 'text/html; charset=utf-8');
      }
      if (!url.pathname.startsWith('/api/')) return send(res, 404, { error: 'not found' });
      // 昨日简报图卡：<img> 带 query token 取最新一期 PNG。只回 digestInfo() 扫到的固定文件，
      // 不接收任何调用方路径——helper 不能变成任意文件读取口。
      if (url.pathname === '/api/digest.png') {
        if (req.headers['x-lawdesk-token'] !== token && url.searchParams.get('t') !== token) return send(res, 403, 'bad token', 'text/plain');
        const d = digest.digestInfo();
        if (!d.has_png || !d.png_path) return send(res, 200, { error: '还没有简报图卡' });
        try {
          const buf = fs.readFileSync(d.png_path);
          return send(res, 200, buf, 'image/png', { 'cache-control': 'max-age=60' });
        } catch (e) {
          return send(res, 200, { error: `图卡读取失败：${e?.message || e}` });
        }
      }
      // 手动触发/补跑简报（force 绕过「已出/已跑」查重，仍复用同一自动化任务配置）
      if (url.pathname === '/api/digest-run' && req.method === 'POST') {
        if (req.headers['x-lawdesk-token'] !== token && url.searchParams.get('t') !== token) return send(res, 403, 'bad token', 'text/plain');
        const { force } = await readBody(req);
        const r = await maybeTriggerDailyDigest({ log, force: force === true });
        return send(res, 200, r);
      }
      // 预览（iframe/img 带 query token）与「打开所在文件夹」：先于通用头校验，token 双通道。
      // 预览仍限中转站；reveal 放宽到案件库内（成果卡/事项页定位文件）。
      if (url.pathname === '/api/preview' || url.pathname === '/api/reveal') {
        if (req.headers['x-lawdesk-token'] !== token && url.searchParams.get('t') !== token) return send(res, 403, 'bad token', 'text/plain');
        const p = String(url.searchParams.get('p') || '');
        const isReveal = url.pathname === '/api/reveal';
        // 预览：中转站之外，案件库内的文件也可预览（2026-11-28：回信弹窗里看要发出的附件）
        if (!(isReveal ? inReveal(p) : inStaging(p) || inLibrary(p))) return send(res, 200, { error: isReveal ? '只开放案件库与简报产物目录内的路径' : '只开放案件库内的文件' });
        if (isReveal) {
          // 打开文件夹 / 定位文件，并把窗口带到前台（0.4.47 前台修复）：
          // 后台进程开的窗口会被 Windows 前台锁压在 ZCode 后面——用户「从来没打开成功过」的
          // 真相（0.4.26 的反斜杠/存在性修复其实都生效了，窗口一直有开，只是看不见）。
          // 打开与置顶都交给 reveal.ps1：Alt 键技巧绕前台锁 + SW_RESTORE 还原最小化。
          // macOS / Linux 暂不支持（走到 catch 报「打开失败」）。
          const target = path.resolve(p);
          let stTarget;
          try { stTarget = fs.statSync(target); } catch { return send(res, 200, { error: `路径不存在：${target}` }); }
          if (process.platform !== 'win32') return send(res, 200, { error: '打开文件夹目前只支持 Windows' });
          const wantOpen = url.searchParams.get('open') === '1' && !stTarget.isDirectory();
          if (wantOpen && DANGEROUS_OPEN_EXTS.has(path.extname(target).toLowerCase())) {
            return send(res, 200, { error: '安全限制：不允许直接运行可执行或脚本文件，请仅在文件夹中定位查看' });
          }
          try {
            // ⚠ detached:true 的 powershell 在 Windows 上立即 EXIT 0 且不执行命令
            //（2026-11-20 spawn 矩阵实测），必须普通 spawn + unref；explorer 旧写法无此问题。
            const c = spawn('powershell.exe',
              ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', path.join(here, 'reveal.ps1'), '-Target', target, ...(wantOpen ? ['-Open'] : [])],
              { stdio: 'ignore', windowsHide: true });
            c.unref();
            return send(res, 200, { ok: true });
          } catch (e) { return send(res, 200, { error: `打开失败：${e?.message || e}` }); }
        }
        let st; try { st = fs.statSync(p); } catch { return send(res, 200, { error: '文件不存在（可能刚被归集走，点「刷新」）' }); }
        if (!st.isFile()) return send(res, 200, { error: '不是文件' });
        const type = PREVIEW_TYPES[path.extname(p).toLowerCase()];
        if (!type) return send(res, 200, { unsupported: true, ext: path.extname(p).toLowerCase() });
        if (st.size > PREVIEW_LIMIT) return send(res, 200, { unsupported: true, ext: 'too-large' });
        return send(res, 200, fs.readFileSync(p), type);
      }
      if (req.headers['x-lawdesk-token'] !== token) return send(res, 403, { error: 'bad token' });
      if (url.pathname === '/api/sidebar') return send(res, 200, await sidebar());
      // 会话统计条：只读 ZCode 会话库；顺带给出当前模型对应的 AI 订阅账号余量（额度缓存 10 分钟内复用，
      // 过期才在后台补查一次，不让统计条的 2 秒轮询打到各家接口）
      if (url.pathname === '/api/session-stats') {
        const prefs = getPrefs();
        if (!prefs.statsBar) return send(res, 200, { off: true });
        const st = await sessionStats(url.searchParams.get('sid') || '');
        if (st.available && !st.empty) {
          const prov = quota.providerOfModel(st.providerId, st.modelId);
          if (prov) {
            const cached = quota.quotaCached();
            if (!cached || Date.now() - cached.fetched_at > 10 * 60000) quota.quotaAll({ maxAgeMs: 10 * 60000 }).catch(() => {});
            const acc = (cached?.accounts || []).find((a) => a.provider === prov && a.ok) || (cached?.accounts || []).find((a) => a.provider === prov);
            if (acc) st.quota = { label: acc.label, provider: prov, provider_label: acc.provider_label, ok: !!acc.ok, error: acc.error || '', tight: quota.tightest(acc), windows: acc.windows || null, balance: acc.balance || null, fetched_at: cached.fetched_at };
          }
        }
        return send(res, 200, st);
      }
      if (url.pathname === '/api/open-workspace' && req.method === 'POST') {
        const { root } = await readBody(req);
        return send(res, 200, await openWorkspace(root));
      }
      // 注入脚本执行轨迹（排障用）：写 ~/.zcode/r-lawdesk/inject-trace.log，用户点一次即可回读
      if (url.pathname === '/api/trace' && req.method === 'POST') {
        try {
          const body = await readBody(req);
          const line = `${new Date().toISOString()} v${body.v || '?'} ${body.tag || ''} ${body.extra || ''}\n`;
          fs.mkdirSync(store.HOME, { recursive: true });
          fs.appendFileSync(path.join(store.HOME, 'inject-trace.log'), line);
        } catch { /* 排障日志失败不影响功能 */ }
        return send(res, 200, { ok: true });
      }
      if (url.pathname === '/api/dom-running' && req.method === 'POST') {
        const { roots } = await readBody(req);
        domRunning = new Set((Array.isArray(roots) ? roots : []).map((r) => store.pathKey(r)));
        // 同步落盘一份给别的进程（MCP 删除保护）：这路信号只在 helper 内存里，钩子失效时
        // project_delete 看不见它，UI 显示运行中却仍可删（2026-11-10 审计 R2）
        try { store.saveDomRunning(Array.isArray(roots) ? roots : []); } catch { /* 落盘失败只影响删除保护 */ }
        return send(res, 200, { ok: true });
      }
      if (url.pathname === '/api/seen' && req.method === 'POST') {
        const { session_ids: ids } = await readBody(req);
        const n = store.clearUnread({ sessionIds: Array.isArray(ids) ? ids : [] });
        cache.at = 0;
        return send(res, 200, { cleared: n });
      }
      // 会话→事项归属：事项页「＋新会话」时登记意图（列表；同一事项连点不重复）。配对在 sidebar() 每次刷新时做，
      // 只认「意图登记之后新建」的会话——旧实现由注入层把选中的会话直接报上来挂，意图生效期内点开任何旧会话都会被改挂。
      if (url.pathname === '/api/session-intent' && req.method === 'POST') {
        const { root, item_rel: rel } = await readBody(req);
        if (!nonEmpty(root, rel) || rel.includes('..')) return send(res, 200, { error: 'root/item_rel 必填且不允许相对上跳' });
        store.setSessionIntent(root, rel);
        cache.at = 0;
        return send(res, 200, { ok: true });
      }
      // 「＋新会话并填目录」官方通道：扩展（跑在 ZCode 扩展宿主里）调 workbench.startDraft，
      // ZCode 自己切工作区、开草稿、落文字。扩展不在线 / 不支持 / 超时一律回 { ok:false, error }，注入层转走备用路径。
      if (url.pathname === '/api/start-draft' && req.method === 'POST') {
        const { root, text } = await readBody(req);
        if (!nonEmpty(root, text)) return send(res, 200, { ok: false, error: 'bad-request' });
        const r = await extCall('startDraft', { text, workspacePath: root }, 12000);
        if (r.ok) {
          // 刚开的草稿若已在可见列表里：立刻绑到该工作区最早的未绑定意图（没在也不怕，后续变更推送会补绑）
          try { store.bindSessionDrafts(r.data?.sessions || [], Date.now(), { root }); } catch (e) { log(`草稿绑定失败：${e?.message || e}`); }
          cache.at = 0;
          return send(res, 200, { ok: true });
        }
        log(`start-draft 未走官方通道：${r.error || ''} ${r.message || ''}`);
        return send(res, 200, { ok: false, error: r.error || 'error', message: r.message || '' });
      }
      // 兼容还开着旧注入层（≤0.5.30）的页面：它仍会把选中的会话 POST 上来。不再照它说的挂，
      // 只触发一轮按创建时间的配对——创建时间早于意图的旧会话不会被挂过去。
      if (url.pathname === '/api/link' && req.method === 'POST') {
        let linked = [];
        try { linked = resolveIntents(); } catch (e) { log(`归属意图配对失败：${e?.message || e}`); }
        cache.at = 0;
        return send(res, 200, { ok: true, linked });
      }
      // ---- 扩展桥（r-lawdesk/extension/index.mjs）：心跳登记 / 领指令 / 回结果 / 上报可见会话
      if (url.pathname === '/api/ext/hello' && req.method === 'POST') {
        const b = await readBody(req);
        ext.seenAt = Date.now();
        ext.pid = Number(b.pid) || 0;
        ext.version = String(b.version || '');
        ext.caps = b.caps || {};
        return send(res, 200, { ok: true });
      }
      if (url.pathname === '/api/ext/poll' && req.method === 'GET') {
        ext.seenAt = Date.now();
        const cmd = await extNext(res);
        return cmd ? send(res, 200, cmd) : send(res, 204, '');
      }
      if (url.pathname === '/api/ext/result' && req.method === 'POST') {
        const b = await readBody(req);
        const id = String(b.id || '');
        const p = ext.pending.get(id);
        if (p) {
          clearTimeout(p.timer);
          ext.pending.delete(id);
          p.resolve({ ok: b.ok !== false, error: b.error, message: b.message, data: b.data });
        }
        return send(res, 200, { ok: true });
      }
      if (url.pathname === '/api/ext/sessions' && req.method === 'POST') {
        const b = await readBody(req);
        ext.seenAt = Date.now();
        let linked = [];
        try { store.bindSessionDrafts(b.sessions || []); linked = resolveIntents(); } catch (e) { log(`会话上报处理失败：${e?.message || e}`); }
        if (linked.length) cache.at = 0;
        return send(res, 200, { ok: true, linked });
      }
      if (url.pathname === '/api/prefs') {
        if (req.method === 'POST') {
          const body = await readBody(req);
          const next = store.withFileLock(prefsFile, () => {
            const cur = { ...DEFAULT_PREFS, ...(store.readJsonStrict(prefsFile) || {}) };
            for (const k of Object.keys(DEFAULT_PREFS)) if (typeof body[k] === 'boolean') cur[k] = body[k];
            store.writeJsonAtomic(prefsFile, cur);
            return cur;
          });
          cache.at = 0;
          return send(res, 200, next);
        }
        return send(res, 200, getPrefs());
      }
      if (url.pathname === '/api/call' && req.method === 'POST') {
        const { name, arguments: args } = await readBody(req);
        const r = await callTool(name, args || {});
        cache.at = 0;
        return send(res, 200, name === 'board_data' || name === 'lawdesk_board' ? mergeBoard(r) : r);
      }
      return send(res, 404, { error: 'not found' });
    } catch (e) {
      log(`helper 错误：${e?.stack || e}`);
      return send(res, 500, { error: String(e?.message || e) });
    }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
  // 把实际端口落盘给扩展（r-lawdesk/extension）：扩展宿主是 ZCode 拉起的另一个进程，拿不到启动参数
  try { fs.mkdirSync(store.HOME, { recursive: true }); fs.writeFileSync(path.join(store.HOME, 'helper-port'), String(server.address().port)); } catch { /* 写不了则扩展按默认端口 47899 找 */ }
  return server;
}
