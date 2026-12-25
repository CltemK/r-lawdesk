// r-lawdesk · RSY
// 律所工作台面板：侧栏面板（ui.surfaces）与 lawdesk_board 工具结果卡片共用。
// 数据全部经插件 MCP 工具读写（app.callServerTool），页面本身不碰文件系统。
// 运行中状态来自插件钩子（UserPromptSubmit/Stop），面板每 6 秒刷新一次。
//
// 本文件只是入口：全局事件委托、头部按钮、注入层消息、启动与轮询。视图与数据逻辑按职责拆在 ui/board/：
//   core.js            常量、全局状态、setHtml / renderSafe、宿主通信（call / askAI）、小工具、事件注册表
//   modal.js           专注弹窗（open / close / 确认）
//   nav.js             render 统一入口、refresh 轮询、go / goBack 导航栈、面包屑
//   home.js            首页看板（抬头、分类入口卡、进行中、期限日历）
//   digest.js          首页「昨日简报」卡（微信+邮件摘要、生成状态、手动触发）
//   quota.js           首页「AI 额度」卡与 设置 → AI 额度（GLM/Kimi/DeepSeek/MiniMax 账号）
//   projects.js        分类页「项目」页签（项目卡、菜单、筛选）
//   project-modals.js  新建 / 编辑 / 删除项目、程序、新建事项
//   focus.js           项目沉浸页、常法事项页、会话入口
//   intake.js          分类页「文件归集」页签、归集去向弹窗、文件预览
//   deadlines.js       期限弹窗与期限小工具
//   select.js          主题化下拉浮层（接管所有 <select> 的弹出列表）
//   settings.js        设置（分区：常规 / 外观 / 期限 / 事项类型 / 文档识别 / 技能 / MCP / 简报 / 关于）
// 各模块在加载时用 on() / onChange() 登记自己的 data-act 处理函数；这里按 data-act 统一分发。
// 仍是 HTML 字符串注入式渲染、不引入框架；esbuild 打成单文件内联进 dist/board.html。
//
// ⚠ 两条不能破的契约（细节见 core.js 与下方注释）：
//   ① #view / #crumb / #plist 的 innerHTML 只准经 setHtml() 写；
//   ② 注入层消息按 msgSeq 去重 + main() 完成后发 lawdesk:panel-ready。

import { App, PostMessageTransport } from '@modelcontextprotocol/ext-apps';

import {
  $, CAT_LABEL, IN_DRAWER, POLL_MS, applyTheme, call, changeHandlers, getApp, handlers, hydratePrefs, initMotion, isTyping, prefs, setApp, setPref, showErr, state,
  toInject, toast,
} from './board/core.js';
import { closeModal, modalOpen } from './board/modal.js';
import { go, refresh, render, resumeAt } from './board/nav.js';
import { renderCreate } from './board/project-modals.js';
import { renderProjectList } from './board/projects.js';
import { installSelects } from './board/select.js';
// 以下模块没有被入口直接引用的导出，但必须加载——它们在加载时登记各自的事件处理函数
import './board/deadlines.js';
import './board/digest.js';
import './board/focus.js';
import './board/quota.js';
import './board/home.js';
import './board/intake.js';
import './board/kb.js';
import './board/bid-radar.js';
import './board/palette.js';
import './board/settings.js';

installSelects(); // 所有 <select> 改弹主题化浮层（原生弹出列表与面板风格不符）

// ---------------------------------------------------------------- 事件委托

document.addEventListener('click', (ev) => {
  // v0.4.19：遮罩空白处的点击不再关弹窗（防误关丢输入），只有 ✕ / 取消 / 关闭 按钮才收
  const el = ev.target.closest('[data-act]');
  // 「⋯」菜单：点菜单外任何地方先收起（点的若是别的按钮，照常执行）
  if (state.menu && !ev.target.closest('.menu-wrap')) { state.menu = null; renderProjectList(); }
  if (!el || el.tagName === 'SELECT') return;
  const fn = handlers[el.dataset.act];
  if (fn) {
    ev.stopPropagation();
    fn(el, ev);
  }
});

document.addEventListener('keydown', (ev) => {
  // v0.4.19：Esc 不再关弹窗（防误关丢输入）——只收「⋯」菜单；弹窗一律点按钮关
  if (ev.key === 'Escape' && state.menu) { state.menu = null; renderProjectList(); ev.stopPropagation(); return; }
  // v0.4.22：全屏专注时焦点在面板 iframe 里，顶层窗口收不到 Esc——转发给注入层分层处理
  // （全屏→先退全屏；非全屏→收抽屉）。弹窗开着不转发（防误关输入），正在输入不收抽屉。
  if (ev.key === 'Escape' && IN_DRAWER && !modalOpen() && !isTyping()) toInject({ type: 'lawdesk:esc' });
});

document.addEventListener('change', (ev) => {
  const fn = changeHandlers[ev.target.dataset?.act];
  if (fn) fn(ev.target, ev);
});

// ---------------------------------------------------------------- 头部按钮

$('btn-new').addEventListener('click', () => {
  state.settings = false;
  state.created = null;
  if (!state.data?.configured) { render(); return; }
  if (state.view === 'cat') state.form = { ...state.form, category: state.cat };
  renderCreate();
});
$('btn-refresh').addEventListener('click', () => refresh().then(() => toast('已刷新')));
$('btn-close').addEventListener('click', () => {
  if (IN_DRAWER) { toInject({ type: 'lawdesk:close-drawer' }); return; }
  try { if (typeof getApp()?.close === 'function') return getApp().close(); } catch { /* */ }
  try { window.close(); } catch { /* */ }
  toast('请点面板右上角的 × 收起');
});
$('btn-settings').addEventListener('click', () => { state.settings = !state.settings; render(); });
// 外观快捷切换（2026-11-26）：跟随 ZCode → 浅色 → 深色 循环；设置页「外观与动效」里也可选
$('btn-theme').addEventListener('click', () => {
  const order = ['auto', 'light', 'dark'];
  const next = order[(order.indexOf(prefs().theme) + 1) % order.length];
  setPref('theme', next);
  toast(next === 'auto' ? '外观：跟随应用' : next === 'light' ? '外观：浅色' : '外观：深色', 1400);
  if (state.settings) render();
});
matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', () => applyTheme());
matchMedia('(prefers-reduced-motion: reduce)').addEventListener?.('change', () => applyTheme());

// ---------------------------------------------------------------- 启动

// 注入层消息（v0.5.13 统一序号）：点侧栏案件行 → 聚焦该案（沉浸页）；点区块标题 → 回看板。
// 注入层对两类消息用同一计数器发号，面板按「序号下限」去重——任何已处理的消息序号都会挡掉
// 更旧的补发（点案件行后马上点标题回看板，迟到的 focus-case 补发不再把面板拽回沉浸页）。
window.addEventListener('message', (ev) => {
  const t = ev.data?.type;
  // 点侧栏标题「律所工作台」回来（2026-12-09）：面板停在首页、而当前会话属于某个案件 → 直接进该案件项目页；
  // 停在别的页面（上次的分类/项目/事项）就原样不动。位置由面板自己记（见 nav.js 位置记忆）。
  if (t === 'lawdesk:resume') {
    // 首次打开抽屉时面板还在加载、数据没到：先记下这个请求，首轮数据到达后再处理（nav.js applyResume）——
    // 不能靠补发：补发会随面板就绪被叫停，赶不上就永远丢了
    if (!state.data?.configured) { state.resumeReq = { seq: Number(ev.data.seq) || 0, root: ev.data.root }; return; }
    resumeAt(ev.data.root, Number(ev.data.seq) || 0);
    return;
  }
  if (t !== 'lawdesk:focus-case' && t !== 'lawdesk:go-home') return;
  const seq = Number(ev.data.seq) || 0;
  if (seq && seq <= state.msgSeq) return;
  if (t === 'lawdesk:go-home') {
    if (seq) state.msgSeq = seq;
    if (modalOpen()) closeModal();
    state.nav.length = 0; // 点区块标题/收口行＝明确「回看板」，导航栈作废
    if (state.view !== 'home' || state.settings) go('home', {}, { push: false });
    return;
  }
  if (!ev.data.root) return;
  const p = (state.data?.projects || []).find((x) => x.root === ev.data.root);
  if (!p) return; // 数据还没到：不记序号，等补发
  if (seq) state.msgSeq = seq;
  if (modalOpen()) closeModal();
  // 沉浸式管理这一案（用户定案 2026-11-09：不再是分类页里高亮一张卡）
  go('proj', { pid: p.id });
});

applyTheme(); // 宿主连上之前先按本机偏好上色，避免首屏闪一下浅色

async function main() {
  const app = new App({ name: 'r-lawdesk-board', version: '0.1.0' }, { availableDisplayModes: ['inline', 'fullscreen'] });
  setApp(app);
  app.onhostcontextchanged = () => applyTheme();
  app.ontoolinput = (p) => {
    const a = p?.arguments || {};
    const catMap = { 诉讼: 'litigation', 仲裁: 'litigation', 顾问: 'counsel', 常法: 'counsel', 专项: 'special', 非诉专项: 'special', 其他: 'other', 投标: 'other' };
    const c = catMap[a.category] || a.category;
    if (c && CAT_LABEL[c]) { state.cat = c; state.view = 'cat'; state.catTab = 'projects'; state.locDone = true; }
    const stMap = { 在办: 'active', 结案: 'closed', 暂停: 'paused' };
    const s = stMap[a.status] || a.status;
    if (s === 'active' || s === 'closed') state.status = s;
  };
  app.ontoolresult = (p) => {
    const sc = p?.structuredContent;
    if (sc && Array.isArray(sc.projects) && !state.data) {
      state.data = sc;
      render();
    }
  };
  await app.connect(new PostMessageTransport(window.parent, window.parent));
  applyTheme();
  // 外观偏好与上次位置：先于首轮刷新取回——位置要在第一次渲染前就位，否则会先闪一下首页再跳走。
  // 偏好接口偶尔慢也不拖住面板：最多等 2.5 秒。
  await Promise.race([
    call('ui_prefs', {}).then((p) => { state.uiPrefs = p; state.remoteLoc = p.last_location || null; hydratePrefs(p); }).catch(() => {}),
    new Promise((r) => setTimeout(r, 2500)),
  ]);
  initMotion(); // Atlas 镜面高光跟随（card/item/tile 上的 --mx/--my）
  await refresh();
  render(); // 用户在加载完成前已进分类页的话，尊重之（不拽回首页）
  // 面板就绪信号（0.4.24）：叫停注入层还在补发的 focus-case / go-home——
  // 抽屉首次打开+面板慢加载时补发会全丢，就绪后迟到的「第一条」会把用户已导航的视图打回
  if (IN_DRAWER) toInject({ type: 'lawdesk:panel-ready' });
  setInterval(() => {
    if (document.visibilityState === 'visible' && state.data?.configured) refresh({ quiet: true });
  }, POLL_MS);
}

main().catch((e) => showErr(`面板初始化失败：${e?.message || e}`));
