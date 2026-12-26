// 律所工作台 Pro 端到端测试（无需真 ZCode）：
// 仿 ZCode 3.16 侧栏 DOM（项目 section 折叠即卸载会话行、点会话行切主区）+ 仿 ZCode 任务索引库 tasks-index.sqlite
// + 带调试端口的 Chromium + 真实启动器 --inject-only 注入。
// 重点回归（v0.5.0 起）：点项目**全程不弹确认**——
//   折叠中的项目 / 没有会话的项目 / 从没在 ZCode 打开过的项目，一律走 helper 的
//   `ZCode.exe --open-workspace` 通道（测试里指向 node.exe，spawn 后立即退出，无副作用），
//   zcode:// 深链只剩 helper 不可用时兜底，正常流程一个都不发；
//   0.5.15 未读专属行后：侧栏只列「待查看」（运行中/当前案归原生列表），会话跳转走抽屉沉浸页会话卡
//   （lawdesk:open-session → 代理点击原生行），「＋ 新会话」＝沉浸页会话卡按钮（lawdesk:new-session）。
//   1.1.0 起「＋新会话」不走官方通道（真机 startDraft 不认目标工作区），扩展在线也点分区原生按钮；下行为 0.5.31 旧说明：
//   （旧）「＋新会话」先走官方通道（面板 → 注入层 → helper /api/start-draft → 仿扩展领 startDraft → 仿 ZCode 开草稿预填），
//   扩展离线才退回备用路径（点分区原生「新建任务」+ 按主区顶栏 draft 标记认草稿 + 预填）；
//   会话→事项归属改由 helper 按「会话创建时间不早于意图」配对（④′-1 是旧实现把旧会话改挂的回归）。
// 用法：node scripts/e2e-pro.mjs [截图目录]
import assert from 'node:assert/strict';
import { spawn, execSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const shots = process.argv[2] || '';
const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require('playwright')); }
catch {
  // 全局 playwright（npm root -g），本机与云机都兜到
  let g = '';
  try { g = execSync('npm root -g', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { /* */ }
  ({ chromium } = require(path.join(g || '/usr/local/lib/node_modules', 'playwright')));
}
let DatabaseSync;
try { ({ DatabaseSync } = await import('node:sqlite')); } catch { console.log('跳过：本机 Node 没有 node:sqlite'); process.exit(0); }

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lawdesk-pro-'));
process.env.LAWDESK_HOME = path.join(tmp, 'home');
process.env.HOME = path.join(tmp, 'userhome');
process.env.ZCODE_DATA_BASE_DIR = path.join(tmp, 'zc');
// 仿扩展停掉后 1.5 秒即按离线处理（生产是 90 秒）：后面测「扩展不在线 → 备用路径」不用干等
process.env.LAWDESK_EXT_ALIVE_MS = '1500';
// 测试绝不能 spawn 真 ZCode：指向 node.exe，spawn("node.exe --open-workspace …") 参数非法立即静默退出
process.env.LAWDESK_ZCODE_PATH = process.execPath;
const imp = (p) => import(pathToFileURL(p).href);
const { callTool } = await imp(path.join(root, 'r-lawdesk', 'mcp', 'server.mjs'));
const store = await imp(path.join(root, 'r-lawdesk', 'mcp', 'lib', 'store.mjs'));
const c = async (n, a) => { const r = await callTool(n, a); if (r.isError) throw new Error(r.content[0].text); return r.structuredContent; };
await c('lawdesk_settings', { library_root: path.join(tmp, '律所案件库') });
const lit = (await c('project_create', { name: '某某贸易诉我方买卖合同纠纷', category: '诉讼', client: '湖北某某科技', role: '被告' })).project;
const empty = (await c('project_create', { name: '某某建工工程款仲裁', category: '诉讼', client: '某某建工' })).project;
const counsel = (await c('project_create', { category: '顾问', client: '某某集团有限公司' })).project;
const couItem = (await c('counsel_item_add', { project: counsel.id, category: '合同审核', name: '季度合同审查' })).item_dir; // 事项（0.4.22 勾稽链用）
fs.writeFileSync(path.join(couItem, '02_律师工作', '审查意见.md'), '# 意见');
// 事项分组沙箱：新建未开工（无本地记忆也可识别）+ 历史低优先级（有区隔但不抢视觉）
await c('counsel_item_add', { project: counsel.id, category: '合同审核', name: '新建施工合同审查' });
const oldItem = (await c('counsel_item_add', { project: counsel.id, category: '日常咨询', name: '历史合同咨询' })).item_dir;
fs.renameSync(oldItem, path.join(path.dirname(oldItem), '200101_历史合同咨询'));
const fresh = (await c('project_create', { name: '新收的劳动争议', category: '诉讼', client: '某某物流' })).project;
const special = (await c('project_create', { name: '股权收购尽调', category: '专项', client: '湖北某某科技' })).project;
const spItem = (await c('counsel_item_add', { project: special.id, category: '研究与分析', name: '标的公司章程网核' })).item_dir; // 0.4.45 专项事项
fs.writeFileSync(path.join(spItem, '02_律师工作', '网核记录.md'), '# 网核');
const closed = (await c('project_create', { name: '某某旧案', category: '其他', client: '<b>某某</b>' })).project;
await c('project_update', { project: closed.id, status: '结案' });
store.markRunning('sess_hook', counsel.root, '审合同');          // 顾问项目：钩子标记运行中（折叠也亮——只进标题计数，不占行）
store.markRunning('s9', fresh.root, 'x'); store.markFinished('s9', fresh.root); // 新案：运行完未读（但 ZCode 侧栏没有它）
store.markRunning('s_old', lit.root, 'x'); store.markFinished('s_old', lit.root); // 诉讼案也标未读：有两行「待查看」可测

// ---- 仿 ZCode 任务索引库（只建本插件读到的列；created_at 与真表一致——归属意图按它配对）
const dbFile = path.join(tmp, 'zc', '.zcode', 'v2', 'tasks-index.sqlite');
fs.mkdirSync(path.dirname(dbFile), { recursive: true });
const db = new DatabaseSync(dbFile);
db.exec(`CREATE TABLE projects (project_id TEXT PRIMARY KEY, name TEXT, deleted INTEGER DEFAULT 0, host_id TEXT DEFAULT 'local', name_overridden INTEGER DEFAULT 0);
  CREATE TABLE project_roots (project_id TEXT, root_path TEXT, is_primary INTEGER DEFAULT 1);
  CREATE TABLE tasks (task_id TEXT PRIMARY KEY, workspace_path TEXT, workspace_key TEXT, updated_at INTEGER, created_at INTEGER, title TEXT, task_status TEXT, archived INTEGER DEFAULT 0, deleted INTEGER DEFAULT 0);`);
const addProject = (id, p) => {
  db.prepare('INSERT INTO projects (project_id, name) VALUES (?, ?)').run(id, path.basename(p.root));
  db.prepare('INSERT INTO project_roots (project_id, root_path) VALUES (?, ?)').run(id, p.root);
};
addProject('pid-lit', lit); addProject('pid-empty', empty); addProject('pid-cou', counsel); addProject('pid-closed', closed);
const addTask = (id, p, at, title) => db.prepare('INSERT INTO tasks (task_id, workspace_path, workspace_key, updated_at, created_at, title, task_status) VALUES (?, ?, ?, ?, ?, ?, ?)').run(id, p.root, p.root, at, at, title, 'completed');
addTask('s_old', lit, 1000, '证据目录'); addTask('s_new', lit, 2000, '起草答辩状'); addTask('s_cou', counsel, 1500, '合同审查');
db.close();

// ---- 仿 ZCode 侧栏：折叠的项目不挂载会话行（与真实虚拟列表一致），点会话行 = 进入对话，点项目行 = 切到项目
// pid-foreign＝不在案件库里的「别人的项目」（ZCode 原生分区）：点它的分区行应收抽屉（v0.5.12）
const sections = [
  { pid: 'pid-lit', p: lit, tasks: [['s_new', '起草答辩状', true], ['s_old', '证据目录']], open: false },
  { pid: 'pid-empty', p: empty, tasks: [], open: false },
  { pid: 'pid-cou', p: counsel, tasks: [['s_cou', '合同审查']], open: false },
  { pid: 'pid-closed', p: closed, tasks: [], open: false },
  { pid: 'pid-foreign', p: { root: path.join(tmp, '别人的项目'), folder: '别人的项目' }, tasks: [], open: false },
];
const mock = `<!doctype html><html><head><meta charset="utf-8"><title>ZCode (mock)</title><style>
body{margin:0;display:flex;font:13px -apple-system,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;background:#fafaf8;color:#1f2328;height:100vh}
aside{width:300px;border-right:1px solid #e5e7eb;padding:8px 0;background:#f5f5f2;overflow:auto}
.nav{padding:4px 12px 8px;color:#555}.toggle{display:flex;gap:6px;align-items:center;width:100%;border:0;background:none;padding:6px 18px;font:inherit;font-weight:600;cursor:pointer;text-align:left}
ul{list-style:none;margin:0;padding:0 0 4px 30px}li{padding:4px 8px;color:#4b5563;cursor:pointer;border-radius:6px}li.bg-selected{background:#e8e6e1}
main{flex:1;display:flex;flex-direction:column;padding:16px}#view{flex:1;color:#666}textarea{width:100%;height:70px;border:1px solid #d1d5db;border-radius:10px;padding:8px;font:inherit}
</style></head><body>
<aside data-testid="sidebar"><div class="nav" data-testid="sidebar-primary-navigation"><button id="nav-new-task">新建任务</button> · 自动化 · 插件市场</div>
<div data-testid="sidebar-task-list-region" id="list"></div></aside>
<main><header data-testid="workspace-header" data-workspace-header-variant="task"></header><div id="view" data-view="">（主区）</div><textarea placeholder="输入消息…"></textarea></main>
<script>
const SECTIONS = ${JSON.stringify(sections)};
window.__prompts = 0; window.__deepLinks = []; window.__ows = []; window.__cmds = []; window.__workspaceRoot = ''; window.__openWorkspaceListeners = new Set();
// __owsMode（⑤′/⑤″ 用）：仿真机「工作区切过去了，但官方 onOpenWorkspacePath 没送达」的两种形态——见下面 fetch 拦截里的说明
window.__owsMode = ''; window.__owsPid = ''; window.__owsEvents = 0;
// 仿真机细节（2026-11-24 真机 DOM 实证）：主区顶栏带 data-workspace-header-variant，只在「当前是新建的空白任务」时是 draft；
// 开草稿时旧会话的高亮行可能还留在侧栏（__keepSel=true 时保留 __sel）——注入层不能再靠「侧栏没有选中行」认草稿
window.__keepSel = false; window.__draftSeq = 0; window.__nextDraftId = ''; window.__draftId = ''; window.__extDrafts = 0;
function setHeader(v){ document.querySelector('[data-testid="workspace-header"]').setAttribute('data-workspace-header-variant', v); }
function openDraft(s){ if(!s)return; window.__workspaceRoot=s.p.root; if(!window.__keepSel) window.__sel='';
  window.__draftId = window.__nextDraftId || ('draft-'+(++window.__draftSeq)); window.__nextDraftId=''; setHeader('draft'); setView('newtask:'+s.pid); render(); }
// 仿 workbench.visibleSessions：当前可见的那一条（草稿态看主区是不是 newtask）
function mockSessions(){ const v=document.getElementById('view').dataset.view; return [{sessionId:window.__draftId||'', workspacePath:window.__workspaceRoot||'', isDraft:v.startsWith('newtask:'), focused:true}]; }
// 仿「草稿发出首条消息」：草稿变成正式会话（id 不变）
window.__promoteDraft = () => { setHeader('task'); setView('task:'+window.__draftId); render(); };
// 仿官方桥：preload 暴露的命令桥与工作区打开事件（空工作区没有选中会话行，事件是唯一的根信号）
window.zcode = {
  executeDesktopCommand(cmd) { window.__cmds.push(cmd); if(cmd==='zcode:new-task') openDraft(SECTIONS.find(x=>x.p.root===window.__workspaceRoot)); },
  onOpenWorkspacePath(cb) { window.__openWorkspaceListeners.add(cb); return ()=>window.__openWorkspaceListeners.delete(cb); },
};
const spin = '<svg class="lucide lucide-loader-circle animate-spin" width="12" height="12" viewBox="0 0 24 24"><path d="M21 12a9 9 0 1 1-6.219-8.56" fill="none" stroke="currentColor"/></svg>';
function setView(v){ const el=document.getElementById('view'); el.dataset.view=v; el.textContent='主区：'+v; }
function render(){
  const list=document.getElementById('list');
  list.innerHTML=SECTIONS.map(s=>'<section data-project-id="'+s.pid+'" data-project-host="local"><div data-testid="virtual-project-row"><button data-testid="virtual-project-toggle" aria-expanded="'+s.open+'" class="toggle">📁 '+s.p.folder+'</button><button data-testid="virtual-project-create-task" aria-label="新建任务" class="toggle" style="padding:2px 8px">＋</button></div>'
   +(s.open&&s.tasks.length?'<ul>'+s.tasks.map(t=>'<li data-task-item-key="'+s.p.root+':'+t[0]+'"'+(window.__sel===t[0]?' class="bg-selected"':'')+'>'+(t[2]?spin:'')+t[1]+'</li>').join('')+'</ul>':'')+'</section>').join('');
}
document.addEventListener('click',(e)=>{
  const navNew=e.target.closest('#nav-new-task');
  if(navNew){ openDraft(SECTIONS.find(x=>x.p.root===window.__workspaceRoot)); return; }
  const nt=e.target.closest('[data-testid="virtual-project-create-task"]');
  if(nt){ const s=SECTIONS.find(x=>x.pid===nt.closest('section').dataset.projectId); window.__cmds.push('native-create-task:'+s.pid); openDraft(s); return; }
  const tg=e.target.closest('[data-testid="virtual-project-toggle"]');
  if(tg){ const s=SECTIONS.find(x=>x.pid===tg.closest('section').dataset.projectId); s.open=!s.open; window.__toggles=(window.__toggles||0)+1; setView('project:'+s.pid); render(); return; }
  const li=e.target.closest('li[data-task-item-key]');
  if(li){ const k=li.dataset.taskItemKey; window.__sel=k.slice(k.lastIndexOf(':')+1); window.__workspaceRoot=k.slice(0,k.lastIndexOf(':')); window.__taskClicks=(window.__taskClicks||0)+1; window.__draftId=''; setHeader('task'); setView('task:'+window.__sel); render(); return; }
  const a=e.target.closest('a[href^="zcode:"]');
  if(a){ e.preventDefault(); window.__prompts++; window.__deepLinks.push(a.getAttribute('href')); }
},true);
window.addEventListener('error',(e)=>{ window.__jsErrors=(window.__jsErrors||[]).concat(String(e.message)); });
window.__ctx = [];
document.addEventListener('contextmenu',(e)=>{ const li=e.target.closest('li[data-task-item-key]'); if(li){ e.preventDefault(); window.__ctx.push(li.dataset.taskItemKey); } },true);
// 仿「--open-workspace 后 ZCode 把主区切到该工作区并登记项目」：
// 注入脚本经 helper 请求 /api/open-workspace（fetch），helper 真实处理（spawn node.exe 立即退出）；
// 这里拦截 fetch 记账，成功后按 root 找 pid 切主区（没有该项目的就补登记）
const of = window.fetch;
window.fetch = (u, ...r) => {
  const url = String(u);
  if (url.includes('/api/open-workspace')) {
    return of(u, ...r).then(async (res) => {
      let body = null; try { body = await res.clone().json(); } catch { /* */ }
      window.__ows.push({ url, ok: !!(body && body.ok) });
      if (body && body.ok) {
        const root = JSON.parse(r[0] && r[0].body || '{}').root;
        let s = SECTIONS.find(x => x.p.root === root);
        if (!s) { s = { pid: window.__owsPid || 'pid-'+root.length+'-'+SECTIONS.length, p: { root, folder: root.split(/[\\\\/]/).pop() }, tasks: [], open: false }; SECTIONS.push(s); }
        // 真机 2026-12-10（inject-trace：20 次兜底里 3 次 switchConfirmed=null，ZCode 日志显示 1.6 秒就已切到目标并开出草稿）：
        //   draft-silent＝切过去并自己开了空白草稿，官方事件没送达；button-silent＝只登记了项目（侧栏出它自己的分区与「新建任务」），主区没动
        if (window.__owsMode === 'draft-silent') { openDraft(s); return res; }
        if (window.__owsMode === 'button-silent') { render(); return res; }
        window.__owsEvents++;
        window.__sel = ''; window.__workspaceRoot = root; // 空工作区：没有选中会话行
        for (const cb of window.__openWorkspaceListeners) cb(root);
        setView('project:'+s.pid); render();
      }
      return res;
    });
  }
  return of(u, ...r);
};
render();
</script></body></html>`;
const e2ePort = Number(process.env.E2E_PORT || 8398); // 并行跑多套 e2e 时各给一个端口
const mockSrv = http.createServer((q, s) => { s.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); s.end(mock); }).listen(e2ePort, '127.0.0.1');

const CDP = 9449;
// 全局 playwright 想要的浏览器版本可能没下载：兜底用本机 ms-playwright 里已有的 chromium，再不行用 Edge
function chromiumExecutable() {
  const base = path.join(os.homedir(), 'AppData', 'Local', 'ms-playwright');
  try {
    const cands = fs.readdirSync(base).filter((d) => /^chromium-\d+$/.test(d)).sort()
      .flatMap((d) => [path.join(base, d, 'chrome-win64', 'chrome.exe'), path.join(base, d, 'chrome-win', 'chrome.exe')]);
    for (const c of cands) if (fs.existsSync(c)) return c;
  } catch { /* */ }
  for (const c of ['C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe']) if (fs.existsSync(c)) return c;
  return undefined;
}
let browser;
try { browser = await chromium.launch({ args: [`--remote-debugging-port=${CDP}`] }); }
catch {
  const exe = chromiumExecutable();
  if (!exe) throw new Error('找不到可用的 Chromium/Edge，先 npx playwright install chromium');
  browser = await chromium.launch({ executablePath: exe, args: [`--remote-debugging-port=${CDP}`] });
}
const page = await browser.newPage({ viewport: { width: 1100, height: 760 } });
const errs = [];
page.on('pageerror', (e) => errs.push(e.message));
const cons = [];
page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') cons.push(`${m.type()}: ${m.text().slice(0, 160)}`); });
await page.goto(`http://127.0.0.1:${e2ePort}/`);

const launcher = spawn(process.execPath, [path.join(root, 'lawdesk-pro', 'cli.mjs'), '--inject-only', '--cdp-port', String(CDP), '--helper-port', '47998', '-v'], { env: process.env, stdio: ['ignore', 'pipe', 'pipe'] });
let out = '';
launcher.stdout.on('data', (d) => { out += d; });
launcher.stderr.on('data', (d) => { out += d; });
const view = () => page.$eval('#view', (e) => e.dataset.view);
const row = (p) => `#lawdesk-block .lw-row[data-root="${encodeURIComponent(p.root)}"]`;

// ---- 仿扩展（真机上是 ZCode 扩展宿主里的 r-lawdesk/extension）：长轮询 helper 领指令。
// startDraft＝真 ZCode 收到 workbench.startDraft 后自己开草稿并落文字，这里让仿侧栏照做（不经过注入层的模拟点击）。
let helperOrigin = '';
const extHeaders = () => ({ 'content-type': 'application/json', 'x-lawdesk-token': fs.readFileSync(path.join(process.env.LAWDESK_HOME, 'helper-token'), 'utf8').trim() });
const fakeExt = {
  on: false, cmds: [],
  start() { if (this.on) return; this.on = true; this.loop().catch(() => { /* 停掉时fetch被拒属正常 */ }); },
  stop() { this.on = false; },
  async loop() {
    while (this.on) {
      try {
        const h = extHeaders();
        await fetch(`${helperOrigin}/api/ext/hello`, { method: 'POST', headers: h, body: JSON.stringify({ pid: process.pid, version: 'e2e-fake', caps: { startDraft: true } }), signal: AbortSignal.timeout(4000) }).catch(() => null);
        const r = await fetch(`${helperOrigin}/api/ext/poll`, { headers: h, signal: AbortSignal.timeout(45000) });
        if (r.status !== 200) continue;
        const cmd = await r.json();
        if (!this.on) { // 已停：回一个「没执行」，别让 helper 干等
          await fetch(`${helperOrigin}/api/ext/result`, { method: 'POST', headers: h, body: JSON.stringify({ id: cmd.id, ok: false, error: 'offline' }) }).catch(() => null);
          break;
        }
        const out = await this.run(cmd).catch((e) => ({ ok: false, error: 'error', message: String(e?.message || e) }));
        await fetch(`${helperOrigin}/api/ext/result`, { method: 'POST', headers: h, body: JSON.stringify({ id: cmd.id, ...out }) }).catch(() => null);
      } catch { await new Promise((r) => setTimeout(r, 300)); }
    }
  },
  async run(cmd) {
    this.cmds.push(cmd.cmd);
    if (cmd.cmd === 'startDraft') {
      this.last = cmd.args || {};
      await page.evaluate(({ workspacePath, text }) => {
        const s = SECTIONS.find((x) => x.p.root === workspacePath);
        if (!s) throw new Error('mock 没有这个工作区的分区');
        window.__extDrafts++;
        openDraft(s);
        document.querySelector('textarea').value = text; // initialPrompt 预填
      }, cmd.args || {});
    }
    return { ok: true, data: { sessions: await page.evaluate(() => mockSessions()) } };
  },
  /** 仿 workbench.onDidChange 推送（可指定内容） */
  report: (sessions) => fetch(`${helperOrigin}/api/ext/sessions`, { method: 'POST', headers: extHeaders(), body: JSON.stringify({ sessions }) }).then((r) => r.json()),
};
// 全屏专注时侧栏被抽屉盖住：页面级点击前先退全屏（Esc 只退全屏不收抽屉；非全屏时不按，免得收了抽屉）
const exitFull = async () => {
  // focus-proj → lawdesk:geom 是异步消息：先让它落定，避免读到旧 full=false 后又被晚到的 full=true 盖住原生按钮。
  await page.waitForTimeout(350);
  const full = await page.$eval('#lawdesk-drawer', (e) => e?.dataset.lwFull === '1').catch(() => false);
  if (!full) return;
  const open = await page.$eval('#lawdesk-drawer', (e) => e?.classList.contains('open')).catch(() => false);
  if (open) await page.keyboard.press('Escape'); // 抽屉开着：走真实键盘路径
  else await page.evaluate(() => { document.getElementById('lawdesk-drawer').dataset.lwFull = '0'; }); // 关着：Esc 不会被注入层处理，直接清标记
  await page.waitForFunction(() => document.getElementById('lawdesk-drawer')?.dataset.lwFull === '0', null, { timeout: 4000 });
};

try {
  await page.waitForSelector('#lawdesk-block .lw-head', { timeout: 15000 });
  await page.waitForSelector(row(lit), { timeout: 10000 });
  await page.waitForTimeout(1200);

  // 区块在 ZCode 任务列表之前、不改 ZCode 自己的节点
  assert.equal(await page.$eval('#lawdesk-block', (e) => e.nextElementSibling?.dataset.testid), 'sidebar-task-list-region');
  // 正在处理/接下来处理统一在看板；原生项目与任务保持 ZCode 自己的顺序和样式（0.5.26）
  assert.equal(await page.$$eval('[data-lw-order-unit],.lawdesk-native-order,section[data-lw-state],li[data-lw-state]', (els) => els.length), 0, '不往原生列表写排序或状态属性');
  assert.equal(await page.$$eval('section[data-project-id]', (els) => els.filter((e) => e.style.order).length), 0, '原生项目保持原顺序');
  // v0.5.15 未读专属行：无分类行/无会话子列表/无行尾＋按钮——案件与会话导航归原生列表
  assert.equal(await page.$$eval('#lawdesk-block .lw-cat,#lawdesk-block .lw-cat-row,#lawdesk-block .lw-sessions,#lawdesk-block .lw-sess,#lawdesk-block .lw-new', (els) => els.length), 0, '未读专属行形态：无分类行/无会话子列表/无行尾＋');
  // 2026-11-26 起「待查看」与「运行中」都占行（同一行样式，只换标识）；空闲案不占行
  assert.match(await page.textContent(row(lit)), /待查看/, '未读案 lit 占行');
  assert.match(await page.textContent(row(fresh)), /待查看/, '未读案 fresh 占行（ZCode 里从未打开）');
  assert.match(await page.textContent(row(counsel)), /运行中/, '运行中案 counsel 占行');
  assert.doesNotMatch(await page.textContent(row(counsel)), /待查看/, 'counsel 只有运行中标识');
  assert.equal(await page.$$eval('#lawdesk-block .lw-row', (els) => els.filter((e) => !/待查看|运行中/.test(e.textContent)).length), 0, '只有待查看/运行中占行');
  assert.equal(await page.$$eval(row(empty), (els) => els.length), 0, '空闲案不占行');
  assert.equal(await page.$eval(`${row(counsel)} .lw-badge[data-k="running"] .lw-dot`, (e) => e.dataset.kind), 'running', '运行中用陶土呼吸点');
  assert.equal(await page.$eval(`${row(fresh)} .lw-cdot`, (e) => e.dataset.cat), 'litigation', '分类用行首色点表达');
  const headMeta = await page.textContent('#lawdesk-block .lw-head .lw-meta');
  assert.match(headMeta, /1/, '标题计数含运行中（counsel）');
  assert.match(headMeta, /2/, '标题计数含待查看（lit+fresh）');
  assert.match(headMeta, /在办 5/, '标题计数含在办总数');
  assert.equal(await page.$$eval('#lawdesk-block .lw-more', (els) => els.length), 0, '不再有「全部 N 案 · 看板」重复入口');
  // 名称转义：客户名带尖括号也不会变成 HTML
  assert.equal(await page.$$eval('#lawdesk-block b', (e) => e.length), 0, '项目名已转义');
  if (shots) await page.screenshot({ path: path.join(shots, 'pro-sidebar.png') });

  // ① 点未读行（lit）＝直接切到该案最新未读会话 s_old（0.5.17 对话优先）：进对话、不开抽屉、零弹窗；
  //    会话行在折叠分区里 → openSession 先展开再代理点击；点开后该案未读自动清除、行消失
  const viewBefore = await view();
  await exitFull();
  await page.click(row(lit));
  await page.waitForFunction(() => document.getElementById('view').dataset.view === 'task:s_old', null, { timeout: 6000 });
  assert.notEqual(await view(), viewBefore, '直接进对话（主区切到该会话）');
  assert.equal(await page.$eval('#lawdesk-drawer', (e) => e.classList.contains('open')).catch(() => false), false, '不再绕工作台抽屉');
  assert.equal(await page.evaluate(() => window.__prompts), 0, '零确认弹窗');
  assert.equal(await page.evaluate(() => window.__ows.length), 0, '不切工作区（分区挂载后代理点击直达）');
  await page.waitForFunction((sel) => !/待查看/.test(document.querySelector(sel)?.textContent || ''), row(lit), { timeout: 8000 });
  // 分区展开后 s_new 在转圈：lit 行留着、只剩「运行中」；未读清除以 unread.json 为准
  await page.waitForFunction((sel) => /运行中/.test(document.querySelector(sel)?.textContent || ''), row(lit), { timeout: 8000 });
  for (let i = 0; i < 24 && store.loadUnread().s_old; i++) await page.waitForTimeout(500);
  assert.equal(store.loadUnread().s_old, undefined, '点开会话后未读已清除（seen 上报）');
  assert.ok(await page.$(row(fresh)), 'fresh 的未读行不受影响');
  if (shots) await page.screenshot({ path: path.join(shots, 'pro-open-latest.png') });

  // ①″ 直接点 ZCode 原生会话行也应清待查看（不再只等选中样式识别）
  await page.evaluate(() => { const s = SECTIONS.find((x) => x.pid === 'pid-lit'); if (s) { s.tasks[0][2] = false; render(); } });
  await page.click('li[data-task-item-key$=":s_new"]'); // 先离开 s_old，避免重新制造未读时被选中态兜底立即清掉
  await page.waitForTimeout(1100); // 同一会话 1s 内的重复「已看过」上报会被节流
  store.markRunning('s_old', lit.root, 'x'); store.markFinished('s_old', lit.root);
  await page.waitForSelector(row(lit), { timeout: 10000 });
  await page.click('li[data-task-item-key$=":s_old"]');
  for (let i = 0; i < 24 && store.loadUnread().s_old; i++) await page.waitForTimeout(500);
  assert.equal(store.loadUnread().s_old, undefined, '原生会话行点击直接清除 unread.json');
  await page.waitForFunction((sel) => !document.querySelector(sel), row(lit), { timeout: 8000 });

  // ①‴ 一直停在选中态的会话跑完：不算看过（2026-11-26「没点进去待查看就自己消失」）；在主区有操作才清
  store.markRunning('s_old', lit.root, 'x'); store.markFinished('s_old', lit.root);
  await page.waitForSelector(row(lit), { timeout: 10000 });
  await page.waitForTimeout(4000); // 跨过一轮以上注入层轮询（3s）
  assert.ok(store.loadUnread().s_old, '选中态未变：未读保留');
  assert.match(await page.textContent(row(lit)), /待查看/);
  await page.click('#view');
  for (let i = 0; i < 24 && store.loadUnread().s_old; i++) await page.waitForTimeout(500);
  assert.equal(store.loadUnread().s_old, undefined, '在该会话主区点击＝看过，清除未读');
  await page.waitForFunction((sel) => !document.querySelector(sel), row(lit), { timeout: 8000 });

  // ①⁗ 运行中行：点＝切到正在运行的会话
  await page.evaluate(() => { const s = SECTIONS.find((x) => x.pid === 'pid-lit'); if (s) { s.tasks[0][2] = true; render(); } });
  await page.waitForFunction((sel) => /运行中/.test(document.querySelector(sel)?.textContent || ''), row(lit), { timeout: 8000 });
  await page.click(row(lit));
  await page.waitForFunction(() => document.getElementById('view').dataset.view === 'task:s_new', null, { timeout: 6000 });
  await page.evaluate(() => { const s = SECTIONS.find((x) => x.pid === 'pid-lit'); if (s) { s.tasks[0][2] = false; render(); } });

  // ①′ 面板首取（后续用）：点区块标题＝开抽屉。2026-12-09 起不再强制回看板，而是回到上次停的页面；
  //    首次打开（没有上次位置）、面板在首页而当前会话属于某个案件 → 直达该案件的项目页（当前停在 lit 的 s_new）
  await page.click('#lawdesk-block .lw-head');
  await page.waitForFunction(() => document.getElementById('lawdesk-drawer').classList.contains('open'), null, { timeout: 5000 });
  let boardFrame = null;
  for (let i = 0; i < 40 && !boardFrame; i++) {
    await page.waitForTimeout(300);
    boardFrame = page.frames().find((f) => f.url().includes('/board.html'));
  }
  if (!boardFrame) throw new Error('①′ 抽屉面板未加载（无 board.html frame）');
  await boardFrame.waitForFunction(() => /买卖合同/.test(document.querySelector('.proj-name')?.textContent || ''), null, { timeout: 20000 });
  assert.ok(!(await boardFrame.$('.hero')), '①′ 首次打开：面板在首页而当前会话属于某案 → 直达该案项目页，不停在首页');
  /** 点侧栏标题开抽屉（回到上次停的页面）→ 面板里点「R」回看板首页。后面各步「回看板」都走这里。 */
  const openBoardHome = async (frame = boardFrame) => {
    await page.click('#lawdesk-block .lw-head');
    await page.waitForFunction(() => document.getElementById('lawdesk-drawer').classList.contains('open'), null, { timeout: 5000 });
    await frame.waitForSelector('.rail-logo[data-act="go-home"]', { timeout: 8000 });
    if (!(await frame.$('.hero'))) await frame.click('.rail-logo[data-act="go-home"]');
    await frame.waitForFunction(() => !!document.querySelector('.hero'), null, { timeout: 8000 });
  };
  await boardFrame.click('.rail-logo[data-act="go-home"]');
  await boardFrame.waitForFunction(() => !!document.querySelector('.hero'), null, { timeout: 8000 });

  // ② 沉浸页会话卡跳会话（lawdesk:open-session → 代理点击原生行）：进对话 + 收抽屉（对话优先）
  //    （0.5.17 起侧栏未读行已直通会话，会话卡路径仍保留——从面板浏览案件的律师用；lit 未读已清，走分类页进）
  await page.evaluate(() => { const s = SECTIONS.find((x) => x.pid === 'pid-lit'); if (s) { s.tasks[0][2] = false; render(); } });
  await boardFrame.locator('.rail-btn[data-cat="litigation"]').click();
  await boardFrame.waitForFunction(() => /诉讼/.test(document.querySelector('#crumb')?.textContent || ''), null, { timeout: 8000 });
  await boardFrame.locator('.item', { hasText: '买卖合同' }).locator('.title[data-act="focus-proj"]').click();
  await boardFrame.waitForFunction(() => /买卖合同/.test(document.querySelector('.proj-name')?.textContent || ''), null, { timeout: 8000 });
  // ⑩ 材料 / 前置工作卡（2026-12-09）：项目页多出这两张卡；「更新索引」在没有材料时如实回「已是最新」；
  //    「开始前置工作」弹窗能开、能填，点「开始」会真调服务端（e2e 里没有 ZCode 命令行 → 如实报找不到，不空转）
  store.setConfig({ draft_guard_ok: 'e2e' });
  await boardFrame.waitForSelector('#pk-mat', { timeout: 10000 });
  await boardFrame.waitForSelector('#pk-prep', { timeout: 10000 });
  assert.match(await boardFrame.$eval('#pk-prep .card-title', (e) => e.textContent), /前置工作/, '⑩ 项目页有前置工作卡');
  await boardFrame.waitForFunction(() => !/正在读取/.test(document.querySelector('#pk-mat')?.textContent || ''), null, { timeout: 15000 });
  await boardFrame.locator('#pk-mat [data-act="mat-update"]').click();
  await boardFrame.waitForFunction(() => /材料索引已是最新/.test(document.querySelector('#toast')?.textContent || ''), null, { timeout: 20000 });
  assert.match(await boardFrame.$eval('#pk-mat', (e) => e.textContent), /暂无登记|暂无已登记材料/, '⑩ 没有材料时材料卡如实显示');
  // ②（续）会话卡点会话行 → lawdesk:open-session → 代理点击原生行：进对话 + 收抽屉
  //    （下面「填入任务指令」成功后注入层也会收抽屉，这一步放在它前面）
  await boardFrame.click('.ps-row[data-task="s_old"]');
  await page.waitForFunction(() => document.getElementById('view').dataset.view === 'task:s_old', null, { timeout: 5000 });
  await page.waitForFunction(() => !document.getElementById('lawdesk-drawer').classList.contains('open'), null, { timeout: 4000 });

  // ⑩′ 前置工作「新开会话并填入指令」：与「＋新会话」同一条通道（lawdesk:new-session，多带一段任务指令）。
  //    生成任务书 → 点该案分区自带的「新建任务」→ 新草稿的输入框里落下任务指令（含工作目录），只填不发，填完收抽屉。
  //    面板只报「已发出」，成没成看 ZCode 页面的输入框与提示（2026-12-10 前面板提前报成功，真机上其实没填进去）。
  await page.click('#lawdesk-block .lw-head'); // 抽屉已收：点标题重开，面板回到上次停的本案项目页
  await page.waitForFunction(() => document.getElementById('lawdesk-drawer').classList.contains('open'), null, { timeout: 5000 });
  await boardFrame.waitForFunction(() => /买卖合同/.test(document.querySelector('.proj-name')?.textContent || ''), null, { timeout: 8000 });
  await page.frameLocator('#lawdesk-drawer iframe').frameLocator('#panel').locator('#pk-prep [data-act="prep-start"]').click({ timeout: 10000 });
  await boardFrame.waitForSelector('#pp-focus', { timeout: 5000 });
  await boardFrame.fill('#pp-focus', '违约责任');
  await boardFrame.click('[data-act="pp-tier"][data-v="heavy"]');
  assert.equal(await boardFrame.$eval('#pp-focus', (e) => e.value), '违约责任', '⑩ 换档位不丢已填的重点关注');
  await boardFrame.click('[data-act="prep-go"]');
  await boardFrame.waitForFunction(() => /正在新开会话并填入任务指令|前置工作已在后台开始/.test(document.querySelector('#toast')?.textContent || ''), null, { timeout: 15000 });
  assert.match(await boardFrame.$eval('#toast', (e) => e.textContent), /正在新开会话并填入任务指令/, '⑩ 开始前置工作：生成任务书并发出「新开会话并填入指令」（成没成由 ZCode 页面提示，面板不提前报成功）');
  await page.waitForFunction((dir) => {
    const v = document.querySelector('textarea')?.value || '';
    return v.startsWith('【律所工作台 · 前置工作】') && v.includes(`工作目录：${dir}`);
  }, lit.root, { timeout: 10000 });
  const prepPrompt = await page.$eval('textarea', (e) => e.value);
  assert.ok(prepPrompt.includes('00_前置工作任务书.md'), '⑩′ 输入框里是任务指令本身（指向任务书）；仍是草稿＝只填不发');
  const prepBrief = fs.readFileSync(path.join(lit.root, '03_研究与分析', '00_前置工作任务书.md'), 'utf8');
  assert.match(prepBrief, /重点关注：违约责任/, '⑩′ 任务书带上「重点关注」');
  assert.match(prepBrief, /L3 重案档/, '⑩′ 任务书按所选档位执行');
  assert.match(await view(), /^newtask:pid-lit$/, '⑩′ 前置工作会话开在本案分区下');
  await page.waitForFunction(() => !document.getElementById('lawdesk-drawer').classList.contains('open'), null, { timeout: 4000 });

  // ③ 无会话未读案（fresh，也从未在 ZCode 打开过）：点行同样只开抽屉+沉浸页，不切工作区
  await exitFull();
  await page.click(row(fresh));
  await page.waitForFunction(() => document.getElementById('lawdesk-drawer').classList.contains('open'), null, { timeout: 5000 });
  await boardFrame.waitForFunction(() => /劳动争议/.test(document.querySelector('.proj-name')?.textContent || ''), null, { timeout: 8000 });
  assert.equal(await page.evaluate(() => window.__ows.length), 0, '案件行点击从不切工作区');
  assert.equal(await page.evaluate(() => window.__prompts), 0, '零确认弹窗');

  // ③′ 看板「运行中」精确直达当前会话；会话动态不再混入其他待办分组
  await exitFull();
  await openBoardHome();
  await boardFrame.waitForSelector('.pl-group[data-g="running"] .current-row', { timeout: 8000 });
  assert.match(await boardFrame.$eval('.pl-group[data-g="running"]', (e) => e.textContent), /运行中/, '项目运行标记对应会话不在索引时也保留运行中');
  assert.match(await boardFrame.$eval('.pl-group[data-g="running"]', (e) => e.textContent), /集团/, '运行中显示所属项目');
  assert.ok(!/起草答辩状|证据目录/.test(await boardFrame.$eval('.pl-group[data-g="running"]', (e) => e.textContent)), '已完成且已查看的会话不再占运行中');
  assert.equal(await boardFrame.$$eval('.pl-group[data-g="running"] .current-row', (e) => e.length), 1, '运行中仅保留集团 1 个会话（不含已查看的买卖合同会话）');
  assert.equal(await boardFrame.$$eval('.pl-group:not([data-g="running"]) [data-kind="session"]', (e) => e.length), 0, '其他待办分组不重复放会话动态');
  await boardFrame.locator('.pl-group[data-g="running"] .current-row', { hasText: '集团' }).click();
  await page.waitForFunction(() => document.getElementById('view').dataset.view === 'task:s_cou', null, { timeout: 6000 });
  await page.waitForFunction(() => !document.getElementById('lawdesk-drawer').classList.contains('open'), null, { timeout: 4000 });
  assert.equal(await page.evaluate(() => window.__prompts), 0, '直通对话零弹窗');

  // ⑤ 扩展不在线（旧版 ZCode / 扩展没激活 / 辅助服务刚重启）→「＋新会话」走备用路径：从未打开案件（fresh）的全链——
  //    沉浸页 sess-new → helper /api/start-draft 回 offline → 无分区 → helper `--open-workspace`（测试里=node.exe 立退）
  //    → mock 补登记该案分区并切主区 → 命令桥开草稿 → 主区顶栏标 draft → 预填
  //    （放在 ④ 之前：此时仿扩展还没向 helper 登记过，offline 是即时返回的）
  const owsBefore = await page.evaluate(() => window.__ows.length);
  await exitFull();
  await openBoardHome();
  await boardFrame.locator('.rail-btn[data-cat="litigation"]').click();
  await boardFrame.waitForFunction(() => /诉讼/.test(document.querySelector('#crumb')?.textContent || ''), null, { timeout: 8000 });
  await boardFrame.locator('.item', { hasText: '劳动争议' }).locator('.title[data-act="focus-proj"]').click();
  await boardFrame.waitForFunction(() => /劳动争议/.test(document.querySelector('.proj-name')?.textContent || ''), null, { timeout: 8000 });
  await boardFrame.locator('.proj-page [data-act="sess-new"]').click();
  await page.waitForFunction((n) => window.__ows.length > n, owsBefore, { timeout: 8000 });
  await page.waitForFunction(() => document.getElementById('view').dataset.view.startsWith('newtask:'), null, { timeout: 10000 });
  assert.match(await view(), /^newtask:pid-/, '空工作区经官方事件确认后，最终落到新任务草稿（不再停在 project）');
  await page.waitForFunction((dir) => document.querySelector('textarea')?.value === `工作目录：${dir}`, fresh.root, { timeout: 8000 });
  assert.equal(await page.$eval('textarea', (e) => e.value), `工作目录：${fresh.root}`, '项目新会话自动预填项目绝对目录');
  assert.ok(!/没能切到|没确认到空白输入框/.test(await page.textContent('#lawdesk-toast').catch(() => '')), '不再把空工作区误判为切换失败');
  assert.equal(fakeExt.cmds.length, 0, '扩展没登记：辅助服务直接回 offline，不派指令');

  // ⑤′ 头一回在 ZCode 打开的项目（special，侧栏里还没有它），官方事件没送达（真机 2026-11-19、11-30、12-10 三次误判的形态）：
  //    ZCode 切过去了、自己开了空白草稿，旧会话的高亮行还留在侧栏——「当前根」一直是旧项目。旧版只认当前根，
  //    等满 5 秒报「没能切到」，目录（前置工作则是任务指令）没填。现在：主区从会话变成了空白草稿就认，直接预填。
  const owsBefore5b = await page.evaluate(() => window.__ows.length);
  const evBefore5b = await page.evaluate(() => window.__owsEvents); // ⑤（默认形态）已经送达过一次，这里比的是「没有新增」
  await page.evaluate(() => { window.__keepSel = true; window.__owsMode = 'draft-silent'; const s = SECTIONS.find((x) => x.pid === 'pid-lit'); if (s) { s.open = true; render(); } });
  await page.click('li[data-task-item-key$=":s_new"]'); // 用户此前停在别的工作区的会话上
  await page.waitForFunction(() => document.querySelector('[data-testid="workspace-header"]')?.getAttribute('data-workspace-header-variant') === 'task', null, { timeout: 4000 });
  await exitFull();
  await openBoardHome();
  await boardFrame.locator('.rail-btn[data-cat="special"]').click();
  await boardFrame.waitForFunction(() => /专项/.test(document.querySelector('#crumb')?.textContent || ''), null, { timeout: 8000 });
  await boardFrame.locator('.item', { hasText: '股权收购尽调' }).locator('.title[data-act="focus-proj"]').click();
  await boardFrame.waitForFunction(() => /股权收购尽调/.test(document.querySelector('.proj-name')?.textContent || ''), null, { timeout: 8000 });
  await boardFrame.locator('.proj-page [data-act="sess-new"]').click();
  await boardFrame.waitForSelector('#np-item', { timeout: 8000 });
  await boardFrame.selectOption('#np-item', { label: '不归到事项' });
  await boardFrame.click('[data-act="np-go"]');
  await page.waitForFunction((n) => window.__ows.length > n, owsBefore5b, { timeout: 8000 });
  await page.waitForFunction((dir) => document.querySelector('textarea')?.value === `工作目录：${dir}`, special.root, { timeout: 12000 });
  assert.match(await view(), /^newtask:pid-\d+-\d+$/, '⑤′ 会话落在刚打开的这个项目下（空白草稿）');
  assert.equal(await page.$eval('li[data-task-item-key$=":s_new"]', (e) => e.classList.contains('bg-selected')), true, '⑤′ 回归前提：旧会话的高亮行还留在侧栏，「当前根」仍是旧项目');
  assert.equal(await page.evaluate(() => window.__owsEvents), evBefore5b, '⑤′ 官方事件没有送达，只靠「主区变成了空白草稿」认出切换成功');
  await page.waitForFunction(() => !document.getElementById('lawdesk-drawer').classList.contains('open'), null, { timeout: 4000 });
  await page.evaluate(() => { window.__keepSel = false; window.__owsMode = ''; });

  // ⑤″ 官方事件同样没送达，主区也没变成草稿（用户停在别的会话上）：ZCode 只是登记了这个项目——
  //    索引随之带出它，侧栏出现它自己的分区与「新建任务」：点那个按钮（与 ① 同一个），ZCode 自己在该项目下开草稿。
  //    索引先登记、分区在派发 --open-workspace 之后才出现（与真机一致）；注入层要等到索引轮询带出它（最长约 7 秒）。
  const db5 = new DatabaseSync(dbFile);
  db5.prepare('INSERT INTO projects (project_id, name) VALUES (?, ?)').run('pid-special', path.basename(special.root));
  db5.prepare('INSERT INTO project_roots (project_id, root_path) VALUES (?, ?)').run('pid-special', special.root);
  db5.close();
  await page.evaluate((root) => {
    window.__owsMode = 'button-silent'; window.__owsPid = 'pid-special';
    const i = SECTIONS.findIndex((x) => x.p.root === root); if (i >= 0) SECTIONS.splice(i, 1); // 侧栏里又看不到它了
    render();
  }, special.root);
  await page.click('li[data-task-item-key$=":s_new"]');
  await page.waitForFunction(() => document.querySelector('[data-testid="workspace-header"]')?.getAttribute('data-workspace-header-variant') === 'task', null, { timeout: 4000 });
  await exitFull();
  await page.click('#lawdesk-block .lw-head'); // 抽屉已收：点标题重开，面板还在这个项目的项目页
  await page.waitForFunction(() => document.getElementById('lawdesk-drawer').classList.contains('open'), null, { timeout: 5000 });
  await boardFrame.waitForFunction(() => /股权收购尽调/.test(document.querySelector('.proj-name')?.textContent || ''), null, { timeout: 8000 });
  const owsBefore5c = await page.evaluate(() => window.__ows.length);
  const evBefore5c = await page.evaluate(() => window.__owsEvents);
  await boardFrame.locator('.proj-page [data-act="sess-new"]').click();
  await boardFrame.waitForSelector('#np-item', { timeout: 8000 });
  await boardFrame.selectOption('#np-item', { label: '不归到事项' });
  await boardFrame.click('[data-act="np-go"]');
  await page.waitForFunction((n) => window.__ows.length > n, owsBefore5c, { timeout: 8000 });
  await page.waitForFunction(() => window.__cmds.includes('native-create-task:pid-special'), null, { timeout: 15000 });
  await page.waitForFunction((dir) => document.querySelector('textarea')?.value === `工作目录：${dir}`, special.root, { timeout: 8000 });
  assert.equal(await page.evaluate(() => window.__owsEvents), evBefore5c, '⑤″ 官方事件没有送达，靠「项目自己的新建按钮出现在侧栏」接上路径 ①');
  assert.equal(await view(), 'newtask:pid-special', '⑤″ 会话开在目标项目自己的分区下');
  await page.waitForFunction(() => !document.getElementById('lawdesk-drawer').classList.contains('open'), null, { timeout: 4000 });
  await page.evaluate(() => { window.__owsMode = ''; window.__owsPid = ''; });

  // ④ 「＋ 新会话」走面板（v0.5.15 起侧栏不再有 ＋）：回看板 → 分类页进 counsel 沉浸页 →「＋ 新会话」
  //    → 顾问项目先弹「挂在哪个事项」选择器（0.4.22 定案）→ 选季度合同审查 → np-go 带 item_rel
  //    1.1.0 起（实测 workbench.startDraft 不认目标工作区，会话落到别的工作区挂不上事项）：
  //    扩展在线也不走官方通道——注入层登记意图 → 点该案分区原生「新建任务」→ 主区草稿 → 预填事项目录；
  //    扩展照常上报可见会话，helper 据此把意图绑到这张草稿
  //    （0.4.26 起进行中行直通对话，进沉浸页改走分类页项目卡标题）
  helperOrigin = 'http://127.0.0.1:' + fs.readFileSync(path.join(process.env.LAWDESK_HOME, 'helper-port'), 'utf8').trim();
  fakeExt.start();
  const owsBefore4 = await page.evaluate(() => window.__ows.length); // ⑤ 已经 spawn 过一次：这里比的是「没有新增」
  await page.evaluate(() => { window.__cmds.length = 0; window.__nextDraftId = 's_new2'; });
  for (let i = 0; i < 20; i++) { await page.waitForTimeout(150); } // 让仿扩展先心跳登记上（确认「在线也不派 startDraft」）
  await exitFull();
  await openBoardHome();
  await boardFrame.locator('.rail-btn[data-cat="counsel"]').click();
  await boardFrame.waitForFunction(() => /顾问/.test(document.querySelector('#crumb')?.textContent || ''), null, { timeout: 8000 });
  await boardFrame.locator('.item', { hasText: '集团' }).locator('.title[data-act="focus-proj"]').click();
  await boardFrame.waitForFunction(() => /集团/.test(document.querySelector('.proj-name')?.textContent || ''), null, { timeout: 8000 });
  await boardFrame.locator('.proj-page [data-act="sess-new"]').click();
  await boardFrame.waitForSelector('#np-item', { timeout: 8000 });
  await boardFrame.selectOption('#np-item', { label: '合同审核 · 季度合同审查' });
  assert.match(await boardFrame.$eval('#np-item', (e) => e.selectedOptions[0]?.textContent || ''), /季度合同审查/, '选择器可明确选择季度合同审查');
  await boardFrame.click('[data-act="np-go"]');
  await page.waitForFunction(() => window.__cmds.includes('native-create-task:pid-cou'), null, { timeout: 6000 });
  await page.waitForFunction(() => document.getElementById('view').dataset.view === 'newtask:pid-cou', null, { timeout: 5000 });
  await page.waitForFunction((dir) => document.querySelector('textarea')?.value === `工作目录：${dir}`, couItem, { timeout: 8000 });
  assert.equal(await page.$eval('textarea', (e) => e.value), `工作目录：${couItem}`, '事项新会话自动预填事项绝对目录（不自动发送）');
  assert.ok(!fakeExt.cmds.includes('startDraft'), `扩展在线也不走 startDraft（cmds=${fakeExt.cmds.join(',')}）`);
  assert.equal(await page.evaluate(() => window.__extDrafts), 0, '没有经官方通道开草稿');
  assert.equal(await page.evaluate(() => window.__ows.length), owsBefore4, '原生按钮路径零 spawn');
  await page.waitForFunction(() => !document.getElementById('lawdesk-drawer').classList.contains('open'), null, { timeout: 4000 });
  // 意图已登记；扩展上报可见草稿（真机是 workbench.onDidChange 推送）→ 绑定到这张草稿
  const intent = store.sessionIntents()[0];
  assert.ok(intent && intent.root === counsel.root && /季度合同审查$/.test(intent.item_rel), '意图已登记到 helper');
  await fakeExt.report(await page.evaluate(() => mockSessions()));
  for (let i = 0; i < 20 && store.sessionIntents()[0]?.draft_id !== 's_new2'; i++) await page.waitForTimeout(200);
  assert.equal(store.sessionIntents()[0]?.draft_id, 's_new2', '原生按钮开的草稿经扩展上报绑定到意图');

  // ④′-1 乱跑回归（用户 2026-11-24 报）：意图还在等的时候，用户点开了同项目下的旧会话 s_cou、它今天又有更新——
  //    旧实现按「选中行 / 更新时间」认会话，会把 s_cou 改挂到新事项（真机 sess_ae97c11f 就是这样被挂错的）。
  //    现在：创建时间早于意图的会话永远不挂。
  const dbx = new DatabaseSync(dbFile);
  dbx.prepare('UPDATE tasks SET updated_at = ? WHERE task_id = ?').run(Date.now(), 's_cou');
  dbx.close();
  await page.evaluate(() => { const s = SECTIONS.find((x) => x.pid === 'pid-cou'); if (s) { s.open = true; render(); } });
  await page.click('li[data-task-item-key$=":s_cou"]'); // 用户点开旧会话：侧栏选中行落在同一项目下
  for (let i = 0; i < 6; i++) {
    await fakeExt.report([{ sessionId: 's_cou', workspacePath: counsel.root, isDraft: false, focused: true }]);
    await page.waitForTimeout(600); // 让注入层轮询 /api/sidebar 触发几轮配对
  }
  assert.equal(store.sessionLinks().s_cou, undefined, '旧会话不会被改挂到新事项');
  assert.ok(store.sessionIntents().some((x) => x.draft_id === 's_new2'), '意图仍在等它自己的那张草稿');

  // ④′ 勾稽链：草稿 s_new2 发出首条消息成为正式会话（索引出现该行，创建时间＝现在）→ 扩展上报 → helper 配对
  //    → session-links.json → 面板事项页可见挂到该事项的会话
  const db2 = new DatabaseSync(dbFile);
  db2.prepare('INSERT INTO tasks (task_id, workspace_path, workspace_key, updated_at, created_at, title, task_status) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run('s_new2', counsel.root, counsel.root, Date.now(), Date.now(), '勾稽验证会话', 'completed');
  db2.close();
  await page.evaluate(() => { window.__draftId = 's_new2'; window.__promoteDraft(); });
  await fakeExt.report([{ sessionId: 's_new2', workspacePath: counsel.root, isDraft: false, focused: true }]);
  for (let i = 0; i < 20; i++) {
    await page.waitForTimeout(700);
    const l = store.sessionLinks().s_new2;
    if (l && /季度合同审查$/.test(l.item_rel)) break;
    if (i === 19) throw new Error('④′ 勾稽未在 14s 内解析（session-links.json 无 s_new2）');
  }
  assert.equal(store.sessionIntents().length, 0, '配上的意图即消费');
  assert.equal(store.sessionLinks().s_cou, undefined, '④′ 旧会话 s_cou 始终没被挂');
  fakeExt.stop(); // 后面测的是扩展离线时的备用路径
  await exitFull();
  await openBoardHome();
  await boardFrame.locator('.rail-btn[data-cat="counsel"]').click();
  await boardFrame.waitForFunction(() => /顾问/.test(document.querySelector('#crumb')?.textContent || ''), null, { timeout: 8000 });
  await boardFrame.locator('.item', { hasText: '集团' }).locator('.title[data-act="focus-proj"]').click();
  await boardFrame.waitForSelector('.proj-page [data-act="go-item"]', { timeout: 10000 });
  // 事项视觉分组：新建未开工进「待处理」并有状态签；季度事项进最近工作；历史事项进其他且降权
  await boardFrame.waitForSelector('.item-group.attention .item-flag', { timeout: 8000 });
  assert.match(await boardFrame.$eval('.item-group.attention', (e) => e.textContent), /新建施工合同审查/, '新建未开工事项进入待处理组');
  assert.match(await boardFrame.$eval('.item-group.attention .item-flag', (e) => e.textContent), /新建待开始/, '新建事项有醒目状态签');
  await boardFrame.waitForSelector('.item-group.recent', { timeout: 15000 }); // 等下一轮 board_data 带上刚挂接的会话
  assert.match(await boardFrame.$eval('.item-group.recent', (e) => e.textContent), /季度合同审查/, '近期有会话事项进入最近工作组');
  assert.match(await boardFrame.$eval('.item-group.other', (e) => e.textContent), /历史合同咨询/, '低优先级事项进入其他事项组');
  assert.ok(await boardFrame.$eval('.item-group.other .ps-row', (e) => Number(getComputedStyle(e).opacity) < 1), '其他事项视觉降权');
  await boardFrame.locator('.proj-page [data-act="go-item"][data-rel$="季度合同审查"]').click();
  await boardFrame.waitForFunction(() => /季度合同审查/.test(document.querySelector('.proj-name')?.textContent || ''), null, { timeout: 8000 });
  await boardFrame.waitForFunction(() => !!document.querySelector('.proj-page .ps-row[data-task="s_new2"]'), null, { timeout: 12000 });
  assert.match(await boardFrame.$eval('#crumb', (e) => e.textContent), /集团/, '事项页面包屑带项目名');
  // ④″a 会话移动（0.4.49，用户报「会话不能移动到别的事项」）：事项页会话行「移动」→ 挂到别的事项 →
  //     本事项页不再列它 → 项目页「新建施工合同审查」计 1 个会话、会话清单里带事项名
  await boardFrame.locator('.sess-move[data-task="s_new2"]').click();
  await boardFrame.waitForSelector('#sm-item', { timeout: 8000 });
  assert.match(await boardFrame.$eval('#sm-item', (e) => e.selectedOptions[0]?.textContent || ''), /季度合同审查/, '移动弹窗默认停在当前所在事项');
  await boardFrame.selectOption('#sm-item', { label: '合同审核 · 新建施工合同审查' });
  await boardFrame.click('[data-act="sess-move-save"]');
  for (let i = 0; i < 20 && !/新建施工合同审查$/.test(store.sessionLinks().s_new2?.item_rel || ''); i++) await page.waitForTimeout(200);
  assert.match(store.sessionLinks().s_new2?.item_rel || '', /新建施工合同审查$/, 'session_link 把会话改挂到别的事项');
  // （事项页上有好几块空状态：材料卡、成果、期限都在会话卡前后——按文字找那一块，不能只看页面上第一个 .ag-empty）
  await boardFrame.waitForFunction(() => !document.querySelector('.ps-row[data-task="s_new2"]') && [...document.querySelectorAll('.ag-empty')].some((e) => /这个事项还没有会话/.test(e.textContent || '')), null, { timeout: 12000 });
  // ④″ 事项页返回项目页（用户报「顾问项目的返回案件失效」回归检查）：
  //     点 hero「‹ 项目页」→ 应回项目专注页（有事项行、无事项页按钮）
  await boardFrame.locator('[data-act="go-back"][data-to="proj"]').first().click();
  await boardFrame.waitForFunction(() => !!document.querySelector('.proj-page [data-act="go-item"]') && !document.querySelector('[data-act="item-rename"]'), null, { timeout: 8000 });
  // ④″b 回到项目页：「新建施工合同审查」计 1 个会话；会话清单「已挂事项」组里带着事项名，再把它移回季度合同审查
  await boardFrame.waitForFunction(() => !!document.querySelector('.sess-line.has-move .sess-item-tag'), null, { timeout: 12000 });
  assert.ok(await boardFrame.$('.proj-page .item-group.recent [data-act="go-item"][data-rel$="新建施工合同审查"]'), '目标事项已挂接会话并进入「最近工作」');
  const movedLine = boardFrame.locator('.sess-line', { has: boardFrame.locator('.sess-move[data-task="s_new2"]') });
  assert.match(await movedLine.locator('.sess-item-tag').textContent(), /新建施工合同审查/, '已挂事项的会话行带事项名');
  await boardFrame.locator('.sess-move[data-task="s_new2"]').click();
  await boardFrame.waitForSelector('#sm-item', { timeout: 8000 });
  await boardFrame.selectOption('#sm-item', { label: '合同审核 · 季度合同审查' });
  await boardFrame.click('[data-act="sess-move-save"]');
  for (let i = 0; i < 20 && !/季度合同审查$/.test(store.sessionLinks().s_new2?.item_rel || ''); i++) await page.waitForTimeout(200);
  assert.match(store.sessionLinks().s_new2?.item_rel || '', /季度合同审查$/, '会话移回原事项');
  await boardFrame.waitForFunction(() => {
    const line = document.querySelector('.sess-line .ps-row[data-task="s_new2"]');
    return line && line.parentElement.querySelector('.sess-item-tag')?.textContent.includes('季度合同审查');
  }, null, { timeout: 12000 });
  // ④‴ 再用面包屑返回键回分类页（完整返回链）
  await boardFrame.locator('#crumb [data-act="go-back"]').first().click();
  await boardFrame.waitForFunction(() => !!document.querySelector('.item .title[data-act="focus-proj"]'), null, { timeout: 8000 });

  // ④⁴ 备用路径 + 侧栏残留旧会话高亮（真机 2026-11-24 两次复现的失败形态）：扩展离线 → 注入层点该案分区的原生「新建任务」；
  //     ZCode 开了草稿（主区已是空对话），但上一个工作区那条会话的高亮行还留在侧栏——旧判据「侧栏没有选中行」
  //     整整 8 秒不成立，提示「没确认到空白输入框」。现在按主区顶栏的 draft 标记认草稿，照样预填。
  await page.waitForTimeout(1800); // 扩展存活窗口（测试里 1.5 秒）过去，helper 才按离线处理
  assert.ok(!fakeExt.cmds.includes('startDraft'), '全程没有 startDraft 派给扩展');
  await page.evaluate(() => { window.__keepSel = true; }); // 仿 ZCode：开新草稿时不清上一个工作区/会话的选中态
  await page.evaluate(() => { const s = SECTIONS.find((x) => x.pid === 'pid-cou'); if (s) { s.open = true; render(); } });
  await page.click('li[data-task-item-key$=":s_cou"]'); // 用户此前停在 counsel 的旧会话上
  await page.waitForFunction(() => document.querySelector('[data-testid="workspace-header"]')?.getAttribute('data-workspace-header-variant') === 'task', null, { timeout: 4000 });
  await page.evaluate(() => { window.__cmds.length = 0; });
  await exitFull();
  await openBoardHome();
  await boardFrame.locator('.rail-btn[data-cat="counsel"]').click();
  await boardFrame.waitForFunction(() => /顾问/.test(document.querySelector('#crumb')?.textContent || ''), null, { timeout: 8000 });
  await boardFrame.locator('.item', { hasText: '集团' }).locator('.title[data-act="focus-proj"]').click();
  await boardFrame.waitForFunction(() => /集团/.test(document.querySelector('.proj-name')?.textContent || ''), null, { timeout: 8000 });
  await boardFrame.locator('.proj-page [data-act="sess-new"]').click();
  await boardFrame.waitForSelector('#np-item', { timeout: 8000 });
  await boardFrame.selectOption('#np-item', { label: '不归到事项' });
  await boardFrame.click('[data-act="np-go"]');
  await page.waitForFunction(() => window.__cmds.includes('native-create-task:pid-cou'), null, { timeout: 5000 });
  assert.equal(await page.$eval('[data-testid="workspace-header"]', (e) => e.getAttribute('data-workspace-header-variant')), 'draft', '主区顶栏标成 draft（ZCode 已开出空对话）');
  assert.equal(await page.$eval('li[data-task-item-key$=":s_cou"]', (e) => e.classList.contains('bg-selected')), true, '旧会话的高亮行确实还留在侧栏（回归前提成立）');
  await page.waitForFunction((dir) => document.querySelector('textarea')?.value === `工作目录：${dir}`, counsel.root, { timeout: 6000 });
  assert.equal(await page.$eval('textarea', (e) => e.value), `工作目录：${counsel.root}`, '备用路径：主区已标 draft 就认，不再被侧栏残留的高亮卡住');
  await page.evaluate(() => { window.__keepSel = false; window.__sel = ''; render(); });
  await page.waitForFunction(() => !document.getElementById('lawdesk-drawer').classList.contains('open'), null, { timeout: 4000 });

  // ④⁑ 0.4.45 专项项目页：事项卡（与顾问同构）＋「＋新会话」事项选择器＋事项页往返
  await exitFull();
  await openBoardHome();
  await boardFrame.locator('.rail-btn[data-cat="special"]').click();
  await boardFrame.waitForFunction(() => /专项/.test(document.querySelector('#crumb')?.textContent || ''), null, { timeout: 8000 });
  await boardFrame.locator('.item', { hasText: '股权收购尽调' }).locator('.title[data-act="focus-proj"]').click();
  await boardFrame.waitForFunction(() => /股权收购尽调/.test(document.querySelector('.proj-name')?.textContent || ''), null, { timeout: 8000 });
  await boardFrame.waitForSelector('.proj-page [data-act="go-item"]', { timeout: 10000 });
  assert.match(await boardFrame.$eval('.proj-page [data-act="go-item"]', (e) => e.textContent), /标的公司章程网核/, '专项项目页列事项行');
  assert.match(await boardFrame.$eval('.proj-page [data-act="go-item"] .badge', (e) => e.textContent), /研究与分析/, '事项行带类别徽标');
  await boardFrame.locator('.proj-page [data-act="sess-new"]').click();
  await boardFrame.waitForSelector('#np-item', { timeout: 8000 });
  assert.match(await boardFrame.$eval('#np-item option', (e) => e.textContent), /研究与分析/, '新会话选择器列出专项事项');
  await boardFrame.click('#modal-root .modal-head [data-act="modal-close"]'); // 只验选择器，不真发起（开会话的路径已在 ⑤′/⑤″ 验过）
  await boardFrame.waitForFunction(() => !document.querySelector('#modal-root .modal-overlay'), null, { timeout: 3000 });
  await boardFrame.locator('.proj-page [data-act="go-item"]').first().click();
  await boardFrame.waitForFunction(() => /标的公司章程网核/.test(document.querySelector('.proj-name')?.textContent || ''), null, { timeout: 8000 });
  assert.match(await boardFrame.$eval('#crumb', (e) => e.textContent), /股权收购尽调/, '专项事项页面包屑带项目名');
  await boardFrame.locator('[data-act="go-back"][data-to="proj"]').first().click();
  await boardFrame.waitForFunction(() => !!document.querySelector('.proj-page [data-act="go-item"]'), null, { timeout: 8000 });

  // ⑥ 原生转圈信号＝运行中（2026-11-26 起占行，标识「运行中」、不带「待查看」）：挂回 s_new 转圈并展开 lit 分区
  //    （① 里 openCaseLatest→openSession 已把 lit 分区展开过，这里直接改 mock 状态重渲染，避免再点 toggle 把它收起）
  await page.evaluate(() => { const s = SECTIONS.find((x) => x.pid === 'pid-lit'); if (s) { s.tasks[0][2] = true; s.open = true; render(); } });
  await page.waitForTimeout(4000);
  assert.match(await page.textContent(row(lit)), /运行中/, 'DOM 转圈＝运行中：占行');
  assert.doesNotMatch(await page.textContent(row(lit)), /待查看/, '运行中行不带待查看');

  // ⑧ 抽屉（⑤ 结束时还开着——面板内点击不收）：先把手收起，再点未读行重新打开。
  //     0.4.22 全屏专注：进专注页自动全屏（left=0 盖住侧栏）；Esc 分层＝先退全屏（恢复贴侧栏几何）再收抽屉
  if (await page.$eval('#lawdesk-drawer', (e) => e.classList.contains('open'))) await page.click('#lawdesk-drawer .lw-drawer-grip');
  await page.waitForFunction(() => !document.getElementById('lawdesk-drawer').classList.contains('open'), null, { timeout: 4000 });
  await exitFull();
  await page.click(row(fresh));
  await page.waitForFunction(() => document.getElementById('lawdesk-drawer')?.classList.contains('open'), null, { timeout: 5000 });
  await page.waitForFunction(() => document.getElementById('lawdesk-drawer')?.dataset.lwFull === '1', null, { timeout: 5000 });
  // 滑入动画（300ms）停稳再量几何——重开抽屉后立即读 rect 会量到动画中间帧
  await page.waitForFunction(() => { const d = document.getElementById('lawdesk-drawer'); if (!d) return false; const t = getComputedStyle(d).transform; if (t === 'none') return true; return Math.abs(d.getBoundingClientRect().left - (parseFloat(d.style.left) || 0)) < 0.5; }, null, { timeout: 3000 });
  assert.equal(await page.evaluate(() => Math.round(document.getElementById('lawdesk-drawer')?.getBoundingClientRect().left ?? -1)), 0, '进专注页自动全屏（左缘推到 0 盖住侧栏）');
  // ⑧a 回归（注入 0.5.23）：几何变化不得重载面板——在面板 window 上打个标记，退全屏、等过落定窗口后标记必须还在
  //    （0.5.22 用「重载 iframe + 恢复视图」绕拖拽区，用户看到的就是每次开合/切全屏闪一下、未保存输入丢失）
  await boardFrame.evaluate(() => { window.__lwNoReloadMark = 1; });
  // Esc ①：退全屏，抽屉仍开、几何恢复贴侧栏右缘
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => { const d = document.getElementById('lawdesk-drawer'); return d && d.dataset.lwFull === '0' && d.classList.contains('open'); }, null, { timeout: 4000 });
  await page.waitForFunction(() => { const d = document.getElementById('lawdesk-drawer'); if (!d) return false; const t = getComputedStyle(d).transform; if (t === 'none') return true; return Math.abs(d.getBoundingClientRect().left - (parseFloat(d.style.left) || 0)) < 0.5; }, null, { timeout: 3000 });
  const drawerLeft = await page.evaluate(() => Math.round(document.getElementById('lawdesk-drawer')?.getBoundingClientRect().left ?? -1));
  const sbRight = await page.evaluate(() => Math.round(document.querySelector('aside[data-testid="sidebar"]')?.getBoundingClientRect().right ?? -2));
  assert.ok(Math.abs(drawerLeft - sbRight) <= 2, `Esc 退全屏后恢复贴侧栏（left=${drawerLeft} = 侧栏右缘 ${sbRight}）`);
  await page.waitForTimeout(900); // 落定补偿 360+60ms；旧的重载是 450+60ms
  assert.equal(await boardFrame.evaluate(() => window.__lwNoReloadMark).catch(() => 0), 1, '⑧a 切全屏/退全屏后面板没有被重载');
  assert.equal(await page.$eval('#lawdesk-drawer', (e) => e.style.paddingBottom), '', '⑧a 落定补偿的 1px 已还原');
  // 抽屉声明 no-drag（把自己从 ZCode 窗口拖拽区里挖掉）；不认识 app-region 的浏览器内核返回空串，跳过
  const region = await page.$eval('#lawdesk-drawer', (e) => { const cs = getComputedStyle(e); return (cs.getPropertyValue('-webkit-app-region') || cs.getPropertyValue('app-region')).trim(); });
  if (region) assert.equal(region, 'no-drag', '⑧a 抽屉声明 -webkit-app-region:no-drag');
  else console.log('（本内核不支持 app-region 计算值，no-drag 断言跳过）');
  // 点侧栏未读行 → 面板进入该案的沉浸式管理页（focus-case 消息链：注入 → 宿主页 → 面板；v0.4.17 起不再走分类页高亮）
  await exitFull();
  await page.click(row(fresh));
  await boardFrame.waitForFunction(() => /劳动争议/.test(document.querySelector('.proj-name')?.textContent || ''), null, { timeout: 8000 });
  assert.match(await boardFrame.$eval('.proj-name', (e) => e.textContent), /劳动争议/, '⑧ 面板进入该案沉浸页');
  if (shots) await page.screenshot({ path: path.join(shots, 'pro-drawer.png') });
  // 左缘把手：收回 → 抽屉关 + 右缘小把手出现 → 点开（真实命中级点击）
  await page.click('#lawdesk-drawer .lw-drawer-grip');
  await page.waitForFunction(() => !document.getElementById('lawdesk-drawer').classList.contains('open') && document.getElementById('lawdesk-drawer-tab').classList.contains('show'), null, { timeout: 4000 });
  await page.click('#lawdesk-drawer-tab');
  await page.waitForFunction(() => document.getElementById('lawdesk-drawer').classList.contains('open'), null, { timeout: 4000 });
  // 面板真实命中级点击（曾经被空 #modal-root 全屏遮罩吃掉点击——:empty{display:none} 修复，这里就是回归断言）
  await page.frameLocator('#lawdesk-drawer iframe').frameLocator('#panel').locator('.proj-actions button[data-act="ask"]').first().click({ timeout: 10000 });
  await page.waitForFunction(() => document.querySelector('textarea').value.includes('接下来处理项目'), null, { timeout: 10000 });
  // ⑧′ 点区块标题「律所工作台」＝开抽屉并回到上次停的页面（2026-12-09 起，用户反馈「切到会话再回来每次都被打回看板、还得重新进项目」）。
  //     此时抽屉刚被「交给 AI」收起（＝去对话了），面板停在 fresh 沉浸页：点标题回来应还在那一页，而不是首页。回看板走面板里的「R」
  await exitFull();
  await page.click('#lawdesk-block .lw-head');
  await page.waitForFunction(() => document.getElementById('lawdesk-drawer').classList.contains('open'), null, { timeout: 5000 });
  await page.waitForTimeout(3200); // 等 resume 的补发（1.2 / 2.6s）发完：面板不在首页，不该被带走
  assert.match(await boardFrame.$eval('.proj-name', (e) => e.textContent), /劳动争议/, '⑧′ 点标题＝回到上次停的项目页');
  assert.ok(!(await boardFrame.$('.hero')), '⑧′ 没有被打回看板首页');
  await boardFrame.click('.rail-logo[data-act="go-home"]');
  await boardFrame.waitForFunction(() => !!document.querySelector('.hero'), null, { timeout: 8000 });
  await page.waitForFunction(() => document.getElementById('lawdesk-drawer')?.dataset.lwFull === '0', null, { timeout: 4000 });
  // ⑧″ 点非案件库项目的原生分区行 → 自动收抽屉；点自己案件的原生分区行 → 不收（v0.5.12）
  //     （pid-lit 的分区在 ⑥ 展开挂着转圈，别动它；收/开用 pid-foreign 与 fresh 行）
  await exitFull();
  await page.click('section[data-project-id="pid-foreign"] [data-testid="virtual-project-toggle"]');
  await page.waitForFunction(() => !document.getElementById('lawdesk-drawer').classList.contains('open'), null, { timeout: 4000 });
  await exitFull();
  await page.click(row(fresh));
  await page.waitForFunction(() => document.getElementById('lawdesk-drawer')?.classList.contains('open'), null, { timeout: 4000 });
  await exitFull();
  await page.click('section[data-project-id="pid-empty"] [data-testid="virtual-project-toggle"]');
  await page.waitForTimeout(600);
  assert.ok(await page.$eval('#lawdesk-drawer', (e) => e.classList.contains('open')), '⑧″ 点自己案件的原生分区行不收抽屉');
  // ⑧‴ 位置记忆 + 补发竞态回归（v0.5.13 统一序号）：重载面板 → 回到重载前停的 fresh 沉浸页（不是首页）；
  //     再点标题（回到上次位置＝还在沉浸页）→ 面板里回看板 → 迟到的 focus-case 补发（旧号）不得把面板拽回沉浸页
  const oldBoard = page.frames().find((x) => x.url().includes('/board.html'));
  await page.waitForTimeout(4200); // 先让 ⑧″ 那次 focus-case 的补发（最长 3.6s）发完，免得与「重载后自己恢复」混在一起
  await page.evaluate(() => { const f = document.querySelector('#lawdesk-drawer iframe'); f.src = f.src; });
  let b2 = null;
  for (let i = 0; i < 60 && !b2; i++) {
    await page.waitForTimeout(300);
    // 重载会重建 frame 对象：只认「不是旧对象」的那个（旧 frame 上等条件会秒过然后 detach）
    b2 = page.frames().find((x) => x.url().includes('/board.html') && x !== oldBoard);
  }
  if (!b2) throw new Error('⑧‴ 面板重载后新 frame 未出现');
  await b2.waitForFunction(() => !!document.querySelector('.hero, .proj-name'), null, { timeout: 20000 });
  await page.waitForTimeout(800);
  assert.match(await b2.$eval('.proj-name', (e) => e.textContent).catch(() => ''), /劳动争议/, '⑧‴ 重载面板后回到重载前停的项目页（位置记忆），不是首页');
  await exitFull();
  await page.click(row(fresh));
  // 等首次 focus-case 生效 + 全部补发（0.9 / 2 / 3.6s）发完再退全屏——否则迟到的补发会把全屏重新拉满，
  // 侧栏标题又点不到（补发到面板时被 msgSeq 去重、不重进沉浸页，这正是本段要验的）
  await b2.waitForFunction(() => /劳动争议/.test(document.querySelector('.proj-name')?.textContent || ''), null, { timeout: 15000 });
  await page.waitForTimeout(4200);
  await exitFull();
  await page.click('#lawdesk-block .lw-head');
  await page.waitForFunction(() => document.getElementById('lawdesk-drawer').classList.contains('open'), null, { timeout: 5000 });
  await page.waitForTimeout(3200); // 等 resume 补发发完
  assert.match(await b2.$eval('.proj-name', (e) => e.textContent), /劳动争议/, '⑧‴ 点标题回到上次位置（fresh 沉浸页），不打回看板');
  await b2.click('.rail-logo[data-act="go-home"]');
  await b2.waitForFunction(() => !!document.querySelector('.hero'), null, { timeout: 8000 });
  await page.waitForTimeout(4200); // 等全部补发（0.9 / 2 / 3.6s）发完
  assert.ok(!(await b2.$('.proj-name')), '⑧‴ 迟到的 focus-case 补发没有拽回沉浸页');
  // ⑧⁗ 用户报障路径回归（0.4.20 setHtml 缓存脱节）：看板 → 点案件行（沉浸页）→
  //     点面板「‹ 看板」必须真的回首页——0.4.19 曾因直写绕过缓存，同内容渲染被跳过、视图卡死
  await exitFull();
  await openBoardHome(b2);
  await exitFull();
  await page.click(row(fresh));
  await b2.waitForFunction(() => !!document.querySelector('.proj-name'), null, { timeout: 8000 });
  await b2.click('#crumb [data-act="go-back"]');
  await b2.waitForFunction(() => !!document.querySelector('.hero'), null, { timeout: 5000 });
  assert.ok(!(await b2.$('.proj-name')), '⑧⁗ 沉浸页点返回键回到首页（栈空 fallback=看板）');

  // ⑨ 返回键按来路回退（0.4.24 导航栈）：看板 → 诉讼分类 → 项目沉浸页 → 返回回**分类页**（不再一律跳看板）
  //    再返回才回看板；项目卡 meta 显示最近会话时间（0.4.24：判断哪个案子最近工作过）
  await b2.locator('.rail-btn[data-cat="litigation"]').click();
  await b2.waitForFunction(() => /诉讼/.test(document.querySelector('#crumb')?.textContent || ''), null, { timeout: 8000 });
  const litCard = b2.locator('.item', { hasText: '买卖合同' });
  await litCard.locator('.title[data-act="focus-proj"]').click();
  await b2.waitForFunction(() => !!document.querySelector('.proj-name'), null, { timeout: 8000 });
  assert.match(await b2.$eval('.crumb-back', (e) => e.textContent), /诉讼/, '⑨ 沉浸页返回键文案＝来路（诉讼分类）');
  await b2.click('.crumb-back');
  await b2.waitForFunction(() => !document.querySelector('.proj-name') && /诉讼/.test(document.querySelector('#crumb')?.textContent || ''), null, { timeout: 8000 });
  assert.ok(await b2.$('.item'), '⑨ 返回落在分类页（不是看板）');
  assert.match(await b2.$eval('.crumb-back', (e) => e.textContent), /看板/, '⑨ 分类页返回键＝看板');
  assert.match(await litCard.locator('.crm-c-sess .crm-time').first().textContent(), /\S+/, '⑨ 项目行显示最近会话时间');
  await b2.click('.crumb-back');
  await b2.waitForFunction(() => !!document.querySelector('.hero'), null, { timeout: 8000 });
  // 原生「新建任务」（ZCode 自己的导航按钮）→ 自动收起工作台
  await page.click('#nav-new-task');
  await page.waitForFunction(() => !document.getElementById('lawdesk-drawer').classList.contains('open'), null, { timeout: 4000 });
  assert.ok(!(await page.$eval('#lawdesk-drawer', (e) => e.classList.contains('open'))), '⑧ 原生新建任务自动收起工作台');

  // ⑧b 热更新重注入（启动器在 ZCode 不重启的情况下换新版注入脚本）：新一代的 window 级监听必须生效
  //     （≤0.5.7 回归：旧代被过代守卫拦、新代因一次性标记不注册 → Alt+L/Esc/面板开会话全失灵）
  const injSrc = fs.readFileSync(path.join(root, 'lawdesk-pro', 'src', 'inject', 'inject.js'), 'utf8').replace(/const VERSION = '([^']+)'/, "const VERSION = '$1-hot'");
  await page.evaluate(injSrc);
  await page.waitForSelector('#lawdesk-block .lw-row', { timeout: 10000 });
  assert.equal(await page.$$eval('#lawdesk-block', (e) => e.length), 1, '热更新后只有一个区块');
  await page.keyboard.press('Alt+L');
  await page.waitForFunction(() => document.getElementById('lawdesk-drawer')?.classList.contains('open'), null, { timeout: 4000 });
  await page.keyboard.press('Alt+L');
  await page.waitForFunction(() => !document.getElementById('lawdesk-drawer')?.classList.contains('open'), null, { timeout: 4000 });

  // ⑨ 刷新页面后重新注入
  await page.reload();
  await page.waitForSelector('#lawdesk-block .lw-row', { timeout: 10000 });

  // 全程零深链、零确认（深链只剩 helper 不可用时的兜底，本用例 helper 正常）
  assert.deepEqual(await page.evaluate(() => window.__deepLinks), []);
  assert.equal(await page.evaluate(() => window.__prompts), 0);
  assert.deepEqual(errs, []);
  console.log('e2e-pro ok');
} catch (e) {
  console.error(out.slice(-3000));
  try {
    console.error('view=', await view(), 'prompts=', await page.evaluate(() => window.__prompts),
      'ows=', JSON.stringify(await page.evaluate(() => window.__ows)),
      'toggles=', await page.evaluate(() => window.__toggles || 0),
      'taskClicks=', await page.evaluate(() => window.__taskClicks || 0),
      'jsErrors=', JSON.stringify(await page.evaluate(() => window.__jsErrors || [])),
      'litOpen=', await page.evaluate(() => { const s = window.SECTIONS?.[0]; return s ? s.open : 'n/a'; }),
      'freshRowText=', await page.evaluate((sel) => document.querySelector(sel)?.textContent || 'none', row(fresh)),
      'litRowGone=', await page.evaluate((sel) => !!document.querySelector(sel), row(lit)),
      'unreadFile=', JSON.stringify(store.loadUnread()).slice(0, 200));
  } catch { /* */ }
  try {
    console.error('frames=', page.frames().map((f) => f.url()).join(' | ').slice(0, 300));
    console.error('drawer=', await page.evaluate(() => { const d = document.getElementById('lawdesk-drawer'); const f = d?.querySelector('iframe'); const r = f?.getBoundingClientRect(); const ds = d ? getComputedStyle(d) : null; return JSON.stringify({ open: d?.classList.contains('open'), rect: r ? { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) } : null, transform: ds?.transform, vis: ds?.visibility, z: ds?.zIndex }); }));
  } catch { /* */ }
  try {
    for (const f of page.frames()) {
      if (f.url().includes('board.html')) console.error('board-items=', await f.evaluate(() => document.querySelectorAll('.item').length));
    }
    console.error('console=', [...new Set(cons)].slice(0, 6).join(' ; ').slice(0, 400));
  } catch { /* */ }
  if (shots) await page.screenshot({ path: path.join(shots, 'pro-fail.png') }).catch(() => {});
  throw e;
} finally {
  launcher.kill();
  await browser.close();
  mockSrv.close();
  try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }); } catch { /* Windows SQLite/Chromium 偶发占用，不掩盖原始报错 */ }
}
