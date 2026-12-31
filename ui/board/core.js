// 面板公共层：常量、全局状态、DOM/渲染基础设施（setHtml 契约在这里）、宿主通信、格式化小工具、事件注册表。
// 本文件是依赖图的叶子——不 import 任何视图模块；视图模块都从这里取状态与工具。

import { applyDocumentTheme, applyHostStyleVariables } from '@modelcontextprotocol/ext-apps';

export const POLL_MS = 6000;
export const CAT_ORDER = ['litigation', 'counsel', 'special', 'other'];
export const CAT_LABEL = { litigation: '诉讼', counsel: '顾问', special: '专项', other: '其他' };
export const NAME_LABEL = { litigation: '诉讼', counsel: '常法', special: '专项', other: '其他' };
export const STATUS_LABEL = { active: '在办', paused: '暂停', closed: '结案' };
export const CAUSE_LABEL = { litigation: '案由', counsel: '顾问事项', special: '专项事务', other: '事项' };
export const ROLES = ['原告', '被告', '第三人', '上诉人', '被上诉人', '原审原告', '原审被告', '原审第三人', '再审申请人', '申请人', '被申请人', '申请执行人', '被执行人', '案外人'];
/** 各阶段的我方地位候选（2026-11-25：地位随阶段变，一审被告→二审上诉人）；没有专表的阶段用 ROLES 全集。 */
const ROLE_BY_STAGE = {
  '诉讼·一审': ['原告', '被告', '第三人'],
  '诉讼·二审': ['上诉人', '被上诉人', '原审原告', '原审被告', '原审第三人'],
  '诉讼·执行': ['申请执行人', '被执行人', '案外人'],
  '诉讼·再审': ['再审申请人', '被申请人', '原审原告', '原审被告'],
  '仲裁·审理': ['申请人', '被申请人'],
  '仲裁·撤销裁决': ['申请人', '被申请人'],
  '劳动仲裁·审理': ['申请人', '被申请人'],
};
export const rolesFor = (kind, stage) => ROLE_BY_STAGE[`${kind}·${stage}`] || ROLES;
/** 「我方地位」全集按程序分组（下拉浮层显示分组标题，14 个地位不再一长条平铺难找）。 */
const ROLE_GROUPS = [
  ['一审', ['原告', '被告', '第三人']],
  ['二审 / 再审', ['上诉人', '被上诉人', '原审原告', '原审被告', '原审第三人', '再审申请人']],
  ['仲裁 / 申请类', ['申请人', '被申请人']],
  ['执行', ['申请执行人', '被执行人', '案外人']],
];
/** 地位选项 HTML：首项「（未定）」＋分组；当前值不在全集里（旧自由文本）也单列防丢。 */
export function roleOptionsHtml(v, empty = '（未定）') {
  const e = (x) => String(x).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const opt = (r) => `<option value="${e(r)}" ${r === v ? 'selected' : ''}>${e(r)}</option>`;
  const extra = v && !ROLES.includes(v) ? opt(v) : '';
  return `<option value="" ${!v ? 'selected' : ''}>${empty}</option>${extra}${ROLE_GROUPS.map(([g, list]) => `<optgroup label="${g}">${list.map(opt).join('')}</optgroup>`).join('')}`;
}
/** 支持事项机制的分类：常法卷 + 专项卷（0.4.45 起专项与常法同构：类别＝业务目录）。 */
export const hasItems = (category) => category === 'counsel' || category === 'special';

// 程序＝类型 + 阶段（用户定案 2026-11-09）：诉讼（一审/二审/执行/再审/检察监督）、仲裁（审理/撤销裁决，
// 无一审二审）、劳动仲裁（仅审理；后续转诉讼直接切「诉讼」选一审/二审，既往自动灰显进历史）。
export const PROC_KINDS = ['诉讼', '仲裁', '劳动仲裁'];
export const PROC_STAGES = {
  诉讼: ['一审', '二审', '执行', '再审', '检察监督'],
  仲裁: ['审理', '撤销裁决'],
  劳动仲裁: ['审理'],
};
export function loadList(k) { try { return JSON.parse(localStorage.getItem(k) || '[]'); } catch { return []; } }
export function saveList(k, arr) { try { localStorage.setItem(k, JSON.stringify([...new Set(arr)].filter(Boolean).slice(0, 30))); } catch { /* */ } }

// 「接下来处理」的本地操作线索：新建项目/事项、完成归集后记住入口，重载面板也不丢。
// 只存导航与操作元数据，不存材料内容；用户点进对应项目/事项即消费，避免长期占用看板。
const NEXT_KEY = 'lawdesk.next.v1';
const NEXT_TTL = 14 * 86400000;
export function nextMemory() {
  try {
    const rows = JSON.parse(localStorage.getItem(NEXT_KEY) || '[]');
    const cutoff = Date.now() - NEXT_TTL;
    return Array.isArray(rows) ? rows.filter((x) => x?.pid && Date.parse(x.at) >= cutoff) : [];
  } catch { return []; }
}
export function rememberNext({ pid, rel = '', kind = 'open', dest = '', count = 0 }) {
  if (!pid) return;
  const rows = nextMemory().filter((x) => !(x.pid === pid && (x.rel || '') === rel));
  rows.unshift({ pid, rel, kind, dest, count, at: new Date().toISOString() });
  try { localStorage.setItem(NEXT_KEY, JSON.stringify(rows.slice(0, 30))); } catch { /* */ }
}
export function consumeNext(pid, rel = '', kind = '') {
  const rows = nextMemory().filter((x) => !((x.pid === pid && (x.rel || '') === rel) && (!kind || x.kind === kind)));
  try { localStorage.setItem(NEXT_KEY, JSON.stringify(rows)); } catch { /* */ }
}

// 建案时的阶段建议：全部阶段并集（建案只填个起点，正式维护在「程序」弹窗）+ 用户用过的
export function stageHints() { return [...new Set([...Object.values(PROC_STAGES).flat(), ...loadList('lawdesk.stages')])]; }
// 抽屉（lawdesk-pro 辅助服务承载）里才能借 postMessage 指挥注入层开会话/切会话/收抽屉
export const IN_DRAWER = /^http:$/i.test(location.protocol) && /^(127\.0\.0\.1|localhost)$/i.test(location.hostname);

// MCP Apps 宿主连接：main() 里建好后经 setApp 交进来，call/askAI/applyTheme 共用这一个实例
let app;
export function setApp(a) { app = a; }
export function getApp() { return app; }

export const state = {
  data: null,
  view: 'home', // home=看板首页 | cat=分类页 | proj=项目沉浸页 | item=事项页（0.4.22，0.4.45 起常法/专项同构）
  cat: '', // 分类页当前分类（litigation/counsel/special/other）；进分类页时由 go() 校正
  projId: '',
  itemRel: '', // item 视图：事项相对路径（01_合同审核/261107_xxx）
  ws: null, // 沉浸页/事项页工作区数据 {pid, rel, items[], outputs[], at}（project_workspace 按需拉取）
  catTab: 'projects', // 分类页：projects | intake
  calMonth: '', // 期限日历当前月 YYYY-MM
  calDay: '', // 日历选中日 YYYY-MM-DD
  status: 'open', // open=在办+暂停 | active | closed | all
  query: '',
  itemQuery: '', // 项目页「事项」卡片内的即时检索词（切项目时清空）
  open: new Set(),
  intakeCat: 'litigation',
  intake: null, // {kind:'ok',data,cat,sel,prefix,collapsed} | {kind:'busy'} | {kind:'error',text}
  intakeSeq: 0, // 中转站扫描的请求代际（慢响应过期丢弃，见 openIntake）
  collect: null, // 归集去向弹窗：{rels[], category, q, auto, seg, sel, nm}
  dl: null, // 期限弹窗当前数据 {pid, list, edit, rule, date, focus, armed}
  proc: null, // 程序弹窗草稿 {pid, kind, stage}
  edit: null, // 编辑项目弹窗草稿 {pid, f, histDirty}
  doctor: null, // 最近一次技能冲突检查结果（lawdesk_doctor）
  form: { category: 'litigation' },
  created: null,
  settings: false,
  busy: false,
  menu: null, // 项目卡「⋯」菜单当前打开的项目 id
  nav: [], // 导航栈（0.4.24）：go() 视图切换前压栈快照，返回键按栈回退——从分类页进项目页
  // 返回回分类页而不是一律跳看板；点标题/收口行的 go-home 消息清栈（明确「回看板」意图）
  msgSeq: 0, // 注入层消息（focus-case / go-home / resume）的统一序号下限：同号补发只处理一次，
  // 更新过的序号成为下限——点案件行后马上点标题回看板，迟到的 focus-case 补发（旧号）不再拽回沉浸页
  locDone: false, // 位置记忆：首轮数据到达时恢复过（或用户已先行导航）就不再恢复
  remoteLoc: null, // 服务端记的上次位置（ui_prefs.last_location），与本地 localStorage 取较新的一份
  resumeReq: null, // 早到的「回到工作台」请求（点侧栏标题时面板还在加载）：首轮数据到达后处理
};

export const $ = (id) => document.getElementById(id);
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// 内容没变就不重设 innerHTML（v0.4.19）：轮询刷新不再无谓换掉整棵 DOM——
// 旧实现每 6 秒把「‹ 看板」等按钮节点整个换新，点击恰好落在重绘瞬间就落在旧节点上静默失灵
// （用户报「有几率点不动返回看板」的根因）。
// ⚠ 契约（0.4.20 修复的教训）：#view / #crumb / #plist 的 innerHTML **只准经 setHtml 写**——
// 任何一处直写都会让 __lwHtml 与真实 DOM 脱节，之后内容恰好相同的渲染被误判「没变」跳过，
// 视图卡死不切换（0.4.19 漏了 renderProjectsTab/renderSetup 两处直写：首页→分类页→点「‹ 看板」
// 命中旧首页缓存、面板停在分类页——用户「无法返回看板」的确定复现路径）。
export function setHtml(el, html) {
  if (!el || el.__lwHtml === html) return false;
  el.__lwHtml = html;
  el.innerHTML = html;
  return true;
}

// 按住鼠标期间推迟重绘（v0.4.19）：即使内容真的变了，也等松手后再换 DOM，
// 把「点击进行到一半按钮被换掉」的竞态窗口整个关掉。冲刷要异步（setTimeout）——
// pointerup 监听先于紧随其后的 click 派发跑，同步重绘会把正要点中的按钮又换掉。
let pointerHeld = false;
let pendingRender = null;
document.addEventListener('pointerdown', () => { pointerHeld = true; }, true);
for (const t of ['pointerup', 'pointercancel']) document.addEventListener(t, () => {
  if (!pointerHeld) return;
  pointerHeld = false;
  const fn = pendingRender;
  pendingRender = null;
  if (fn) setTimeout(fn, 0);
}, true);
export function renderSafe(fn) {
  if (!pointerHeld) { fn(); return; }
  pendingRender = fn; // 只留最新一次，不排队积压
}

export function toast(text, ms = 2600) {
  const t = $('toast');
  t.textContent = text;
  t.classList.add('show');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => t.classList.remove('show'), ms);
}

export function showErr(text) {
  $('err').textContent = text || '';
}

/** 操作失败的统一提示口径：MCP 工具/辅助服务报错一律 toast 原文、停留 5 秒（错误文案比成功提示长，要留够阅读时间）。 */
export function toastErr(e) {
  toast(e?.message || String(e), 5000);
}

/** 按钮型异步操作的统一模板：执行期间禁用按钮防连点，失败走 toastErr。
 *  成功后默认恢复可点；keepOnOk=true 时成功后保持禁用——用于「成功即关弹窗/整行重绘」的按钮，
 *  避免成功到重绘之间的空档被再点一次。返回 fn 的结果（失败返回 undefined）。 */
export async function withBtn(btn, fn, { keepOnOk = false } = {}) {
  if (btn) btn.disabled = true;
  let ok = false;
  try {
    const r = await fn();
    ok = true;
    return r;
  } catch (e) {
    toastErr(e);
    return undefined;
  } finally {
    if (btn && !(ok && keepOnOk)) btn.disabled = false;
  }
}

// ---------------------------------------------------------------- 事件注册表
// 各视图模块在加载时把自己的 data-act 处理函数登记进来；board.js 的全局事件委托按 data-act 分发。
// click 与 change 分两张表：select / checkbox 的值变化走 change 通道（click 委托对 SELECT 不分发）。
export const handlers = {};
export const changeHandlers = {};
export function on(map) { Object.assign(handlers, map); }
export function onChange(map) { Object.assign(changeHandlers, map); }

// 键盘无障碍：非原生按钮/链接的 [data-act="focus-proj"] 元素（如案卷表首列案名）支持 Enter/Space 触发进入
if (typeof document !== 'undefined') {
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    if (e.isComposing || e.keyCode === 229) return;
    const t = e.target instanceof Element ? e.target : null;
    if (!t || /^(BUTTON|A|INPUT|SELECT|TEXTAREA)$/.test(t.tagName)) return;
    if (t.dataset?.act === 'focus-proj' && handlers['focus-proj']) {
      e.preventDefault();
      handlers['focus-proj'](t, e);
    }
  });
}

// ---------------------------------------------------------------- 通用 HTML 片段

/** 线性小图标（统一 1.5px 线宽、14–16px 几何尺寸，跟随 currentColor）。 */
const svg = (d, size = 16) => `<svg class="ico" viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
export const ICON = {
  chevron: svg('<path d="m9 18 6-6-6-6"/>', 14),
  chevronDown: svg('<path d="m6 9 6 6 6-6"/>', 14),
  sortNone: svg('<path d="m8 9 4-4 4 4"/><path d="m16 15-4 4-4-4"/>', 14),
  sortAsc: svg('<path d="m8 14 4-4 4 4"/>', 14),
  sortDesc: svg('<path d="m8 10 4 4 4-4"/>', 14),
  file: svg('<path d="M14.5 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7.5L14.5 2z"/><polyline points="14 2 14 8 20 8"/>', 15),
  chat: svg('<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>', 14),
  folder: svg('<path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/>', 15),
  image: svg('<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.09-3.09a2 2 0 0 0-2.82 0L6 21"/>', 14),
  refresh: svg('<path d="M21 12a9 9 0 1 1-2.64-6.36L21 8"/><path d="M21 3v5h-5"/>', 14),
  inbox: svg('<polyline points="22 12 16 12 14 15 10 15 8 12 2 12"/><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/>', 15),
  spark: svg('<path d="M12 3v3m0 12v3M3 12h3m12 0h3"/><path d="m12 7 1.4 3.6L17 12l-3.6 1.4L12 17l-1.4-3.6L7 12l3.6-1.4Z"/>', 14),
  search: svg('<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>', 14),
  grid: svg('<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>', 15),
  gear: svg('<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>', 15),
  upRight: svg('<path d="M7 17 17 7"/><path d="M8 7h9v9"/>', 14),
  arrow: svg('<path d="M5 12h14"/><path d="m13 6 6 6-6 6"/>', 14),
  check: svg('<path d="m5 12.5 4.5 4.5L19 7.5"/>', 14),
  clock: svg('<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>', 14),
  bolt: svg('<path d="M13 2 4 14h7l-1 8 9-12h-7z"/>', 14),
  sun: svg('<circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M4.93 4.93l1.41 1.41m11.32 11.32 1.41 1.41M2 12h2m16 0h2M4.93 19.07l1.41-1.41m11.32-11.32 1.41-1.41"/>', 15),
  moon: svg('<path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/>', 15),
  auto: svg('<circle cx="12" cy="12" r="9"/><path d="M12 3a9 9 0 0 0 0 18Z" fill="currentColor" stroke="none"/>', 15),
  doc: svg('<path d="M14.5 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7.5L14.5 2z"/><polyline points="14 2 14 8 20 8"/><path d="M8 13h8M8 17h5"/>', 15),
  scale: svg('<path d="M12 3v18M7 21h10M5 7h14"/><path d="m5 7-3 7a3 3 0 0 0 6 0zM19 7l-3 7a3 3 0 0 0 6 0z"/>', 15),
  shieldCheck: svg('<path d="M12 3 4 6.5V12c0 5 3.4 8.4 8 9.8 4.6-1.4 8-4.8 8-9.8V6.5L12 3Z"/><path d="m9 12 2 2 4-4"/>', 15),
  plug: svg('<path d="M9 2v5M15 2v5M6 7h12v4a6 6 0 0 1-12 0zM12 17v5"/>', 15),
  scan: svg('<path d="M3 7V5a2 2 0 0 1 2-2h2M17 3h2a2 2 0 0 1 2 2v2M21 17v2a2 2 0 0 1-2 2h-2M7 21H5a2 2 0 0 1-2-2v-2"/><path d="M7 12h10"/>', 15),
  palette: svg('<circle cx="13.5" cy="6.5" r=".5" fill="currentColor"/><circle cx="17.5" cy="10.5" r=".5" fill="currentColor"/><circle cx="8.5" cy="7.5" r=".5" fill="currentColor"/><circle cx="6.5" cy="12.5" r=".5" fill="currentColor"/><path d="M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10c.93 0 1.65-.75 1.65-1.69 0-.44-.18-.84-.44-1.12a1.65 1.65 0 0 1-.44-1.13c0-.94.75-1.69 1.69-1.69H16c3.31 0 6-2.69 6-6 0-4.96-4.49-8.37-10-8.37z"/>', 15),
  library: svg('<path d="M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H20v20H6.5a2.5 2.5 0 0 1 0-5H20"/>', 15),
  list: svg('<line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><circle cx="3.5" cy="6" r=".8" fill="currentColor"/><circle cx="3.5" cy="12" r=".8" fill="currentColor"/><circle cx="3.5" cy="18" r=".8" fill="currentColor"/>', 15),
  upgrade: svg('<path d="M12 19V5"/><path d="m6 11 6-6 6 6"/>', 14),
  info: svg('<circle cx="12" cy="12" r="9"/><path d="M12 16v-4M12 8h.01"/>', 15),
  mail: svg('<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3 7 9 6 9-6"/>', 14),
  x: svg('<path d="M18 6 6 18M6 6l12 12"/>', 14),
  copy: svg('<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>', 14),
  book: svg('<path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/>', 15),
  radar: svg('<circle cx="12" cy="12" r="9"/><path d="M12 12 17 7"/><circle cx="12" cy="12" r="4.5"/><circle cx="12" cy="12" r="1" fill="currentColor" stroke="none"/>', 15),
  wrench: svg('<path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/>', 15),
  eye: svg('<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/>', 14),
  calendarSync: svg('<path d="M8 2v4M16 2v4M3 10h18"/><path d="M21 12V6a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h7"/><path d="M16 19h5v-5"/><path d="M21 19a4 4 0 0 0-6.7-2.9"/>', 14),
  more: svg('<circle cx="5" cy="12" r="1.2" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.2" fill="currentColor" stroke="none"/><circle cx="19" cy="12" r="1.2" fill="currentColor" stroke="none"/>', 14),
  plus: svg('<path d="M12 5v14M5 12h14"/>', 14),
  // Plane/Linear 语义状态图标（14px / 1.5px 线宽）
  stRunning: svg('<circle cx="12" cy="12" r="8.5" stroke-opacity=".28"/><path d="M12 3.5a8.5 8.5 0 0 1 8.5 8.5"/>', 14),
  stDeadline: svg('<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l2.8 1.8"/>', 14),
  stIntake: svg('<polyline points="21 12 15.5 12 14 14.5 10 14.5 8.5 12 3 12"/><path d="M5.7 5.2 3 12v6a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-6l-2.7-6.8A2 2 0 0 0 16.45 4H7.55a2 2 0 0 0-1.85 1.2z"/>', 14),
  stReview: svg('<circle cx="12" cy="12" r="8.5"/><path d="M12 3.5a8.5 8.5 0 0 1 0 17Z" fill="currentColor" stroke="none" opacity=".82"/>', 14),
  stPending: svg('<circle cx="12" cy="12" r="8.5" stroke-dasharray="3.2 2.8"/>', 14),
  stDone: svg('<circle cx="12" cy="12" r="8.5"/><path d="m8.5 12.2 2.4 2.4 4.7-4.8"/>', 14),
  stAlert: svg('<circle cx="12" cy="12" r="8.5"/><path d="M12 8v4.5M12 16h.01"/>', 14),
  stError: svg('<circle cx="12" cy="12" r="8.5"/><path d="m15 9-6 6M9 9l6 6"/>', 14),
  // Twenty CRM 列头与视图条图标（12.5–13px / 1.5px 线宽）
  layers: svg('<path d="m12 2 9 5-9 5-9-5 9-5z"/><path d="m3 12 9 5 9-5"/><path d="m3 17 9 5 9-5"/>', 13),
  building: svg('<rect x="4" y="3" width="16" height="18" rx="1.5"/><path d="M9 8h1M14 8h1M9 12h1M14 12h1M9 16h6"/>', 13),
  user: svg('<circle cx="12" cy="8" r="4"/><path d="M4 20c1.5-3.5 4.5-5 8-5s6.5 1.5 8 5"/>', 13),
  hash: svg('<path d="M4 9h16M4 15h16M10 3 8 21M16 3l-2 18"/>', 13),
  tag: svg('<path d="M20.59 13.41 11 3H4v7l9.59 9.59a2 2 0 0 0 2.82 0l4.18-4.18a2 2 0 0 0 0-2.82z"/><circle cx="7.5" cy="7.5" r=".8" fill="currentColor" stroke="none"/>', 13),
  filter: svg('<path d="M22 3H2l8 9.46V19l4 2v-8.54L22 3z"/>', 13),
  columns: svg('<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M9 3v18M15 3v18M3 9h18M3 15h18"/>', 13),
  textLines: svg('<path d="M4 6h16M4 12h10M4 18h14"/>', 13),
  calendar: svg('<rect x="3" y="4" width="18" height="17" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/>', 13),
  chevronsUD: svg('<path d="m7 15 5 5 5-5"/><path d="m7 9 5-5 5 5"/>', 13),
};

/** 生成等宽短编号（用于 Plane 议程行）：优先提取案号数字，否则由分类与项目 id 派生。 */
const CODE_PREFIX = { litigation: 'SS', counsel: 'GW', special: 'ZX', other: 'QT' };
export function projCode(p, fallback = '') {
  if (!p) return fallback;
  const pref = CODE_PREFIX[catKey(p.category)] || 'AJ';
  const m = String(p.case_number || '').match(/(\d{3,5})号?$/);
  if (m) return `${pref}-${m[1].slice(-4).padStart(4, '0')}`;
  const tail = String(p.id || '').replace(/[^a-zA-Z0-9]/g, '').slice(-4).toUpperCase();
  return `${pref}-${tail || '0001'}`;
}

export const DOTS = '<span class="timeline-quiet-dots"><span></span><span></span><span></span></span>';
export const RUN_LABEL = '<span class="run-label">运行中</span>';

/* ── 分类图标（统一 1.5px 线宽、15px 几何尺寸） ── */
export const CAT_ICON = {
  litigation: svg('<path d="m16 16 3-8 3 8c-.87.65-1.92 1-3 1s-2.13-.35-3-1Z"/><path d="m2 16 3-8 3 8c-.87.65-1.92 1-3 1s-2.13-.35-3-1Z"/><path d="M7 21h10"/><path d="M12 3v18"/><path d="M3 7h2c2 0 5-1 7-2 2 1 5 2 7 2h2"/>', 15),
  counsel: svg('<rect width="20" height="14" x="2" y="7" rx="2"/><path d="M16 21V5a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v16"/>', 15),
  special: svg('<path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M4.27 21A2 2 0 0 0 6 22h12a2 2 0 0 0 2-2V7l-5-5H6a2 2 0 0 0-2 2v3"/><circle cx="11" cy="15" r="2.5"/><path d="m13 17 2.5 2.5"/>', 15),
  other: svg('<rect width="20" height="5" x="2" y="3" rx="1"/><path d="M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8"/><path d="M10 12h4"/>', 15),
  deadline: svg('<path d="M8 2v4"/><path d="M16 2v4"/><rect width="18" height="18" x="3" y="4" rx="2"/><path d="M3 10h18"/>', 14),
  intake: svg('<polyline points="22 12 16 12 14 15 10 15 8 12 2 12"/><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/>', 14),
};

/** 点阵数字（5×7 白点 SVG，Atlas 统计卡签名元素）。digits 只含 0-9。 */
const MX_GLYPHS = {
  0: ['01110', '10001', '10011', '10101', '11001', '10001', '01110'],
  1: ['00100', '01100', '00100', '00100', '00100', '00100', '01110'],
  2: ['01110', '10001', '00001', '00010', '00100', '01000', '11111'],
  3: ['11111', '00010', '00100', '00010', '00001', '10001', '01110'],
  4: ['00010', '00110', '01010', '10010', '11111', '00010', '00010'],
  5: ['11111', '10000', '11110', '00001', '00001', '10001', '01110'],
  6: ['00110', '01000', '10000', '11110', '10001', '10001', '01110'],
  7: ['11111', '00001', '00010', '00100', '01000', '01000', '01000'],
  8: ['01110', '10001', '10001', '01110', '10001', '10001', '01110'],
  9: ['01110', '10001', '10001', '01111', '00001', '00010', '01100'],
};
export function mxNum(digits, { cell = 12, dot = 9 } = {}) {
  // Atlas v2：5×7 方点阵，熄灭点以低透明度保留（LED 屏质感）；亮点带列序 --c，入场时逐列点亮
  const s = String(digits).replace(/[^\d]/g, '');
  if (!s) return '';
  const off = (cell - dot) / 2;
  let rects = '';
  [...s].forEach((ch, ci) => {
    const g = MX_GLYPHS[ch];
    if (!g) return;
    g.forEach((row, ry) => [...row].forEach((b, rx) => {
      const x = (ci * 6 + rx) * cell + off, y = ry * cell + off;
      const col = ci * 6 + rx;
      rects += b === '1'
        ? `<rect class="on" style="--c:${col}" x="${x}" y="${y}" width="${dot}" height="${dot}" rx="2.4"/>`
        : `<rect class="o" x="${x}" y="${y}" width="${dot}" height="${dot}" rx="2.4"/>`;
    }));
  });
  const w = (s.length * 6 - 1) * cell, h = 7 * cell;
  return `<svg class="mx" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" aria-hidden="true">${rects}</svg>`;
}

/** 动效初始化钩子：B+A 扁平桌面体系下按钮按压反馈由纯 CSS :active 承担，不再在 pointerdown 期间向按钮注入 .rp 节点（避免无样式流内节点撑宽按钮、引起换行移位和吞点击）。 */
export function initMotion() {}

/** 入场 stagger + 数字滚动：sig 未变则跳过（轮询重绘不重播）。 */
export function animateIfChanged(key, sig, fn) {
  (state._animSig ||= {});
  if (state._animSig[key] === sig) return;
  state._animSig[key] = sig;
  // 视图级入场门控：#view.enter 期间的 CSS 入场动效（点阵点亮、刻度生长、时间轴条滑入）才播放；
  // 之后轮询重绘的新节点不带此类，不会每 6 秒重播一遍
  const view = document.getElementById('view');
  if (view) {
    view.classList.remove('enter');
    void view.offsetWidth;
    view.classList.add('enter');
    clearTimeout(animateIfChanged.t);
    animateIfChanged.t = setTimeout(() => view.classList.remove('enter'), 1600);
  }
  const els = [...document.querySelectorAll('#view .bx > *, #view .cat-head, .cal-wrap > .card, .cal-wrap .card.digest, #plist > .item, .proj-grid > * > .card, .proj-grid > .card')];
  els.forEach((el, i) => {
    el.classList.add('mk-enter');
    el.style.animationDelay = `${Math.min(i * 55, 500)}ms`;
  });
  fn?.();
}

/** 数字滚动（tile-num 等纯数字文本；reduced-motion 直接跳过）。 */
export function countUp(el) {
  if (reducedMotion()) return;
  const raw = el.textContent;
  const target = parseInt(raw.replace(/[^\d]/g, ''), 10);
  if (!isFinite(target) || target === 0 || el._counting) return;
  el._counting = true;
  const t0 = performance.now(), dur = 650;
  const tick = (t) => {
    const p = Math.min((t - t0) / dur, 1);
    el.textContent = raw.replace(/[\d]+/, String(Math.round(target * (1 - (1 - p) ** 3))));
    if (p < 1) requestAnimationFrame(tick);
    else el._counting = false;
  };
  requestAnimationFrame(tick);
}

/** 分类色变量的键：四个已知分类原样，其余一律落「其他」。 */
export function catKey(category) { return CAT_LABEL[category] ? category : 'other'; }

/** 分段胶囊：items=[[值, 文案, 计数?]]，点击走 data-act=act、data-v=值。 */
export function seg(items, value, act, extraCls = '') {
  return `<div class="seg ${extraCls}" role="tablist">${items.map(([k, label, n]) =>
    `<button role="tab" class="${value === k ? 'on' : ''}" data-act="${act}" data-v="${k}">${label}${n !== undefined ? `<span class="n">${n}</span>` : ''}</button>`).join('')}</div>`;
}

/** 「逗号/顿号分隔」的当事人输入 → 名称数组。 */
export function splitNames(s) {
  return String(s || '').split(/[,，、;；]+/).map((x) => x.trim()).filter(Boolean);
}

// 抽屉里借注入层完成「开会话 / 切会话 / 收抽屉」：面板 → 宿主页 → ZCode 页面注入脚本
export function toInject(msg) { try { window.parent.postMessage(msg, '*'); } catch { /* */ } }

// ---------------------------------------------------------------- 宿主通信

function contentText(res) {
  return (res?.content || []).filter((c) => c.type === 'text').map((c) => c.text || '').join('\n');
}

/** 仅放行 HTTP/HTTPS 外链（拦截 javascript: / data: / file: / zcode: 等危险协议）。 */
export function safeHttpUrl(u) {
  const s = String(u || '').trim();
  return /^https?:\/\/\S+$/i.test(s) ? s : '';
}

export async function call(name, args = {}) {
  const payload = (typeof window !== 'undefined' && window.__LAWDESK_APP_TOKEN__ && args && typeof args === 'object' && !Array.isArray(args))
    ? { ...args, __app_token: window.__LAWDESK_APP_TOKEN__ }
    : args;
  const res = await app.callServerTool({ name, arguments: payload });
  if (res.isError) throw new Error(contentText(res) || `${name} 调用失败`);
  return res.structuredContent ?? JSON.parse(contentText(res) || '{}');
}

/** 在系统浏览器打开外部链接：优先宿主 openLink（iframe 沙箱里 target=_blank 可能被拦），失败再 window.open，最后复制。 */
export async function openLink(url) {
  const safe = safeHttpUrl(url);
  if (!safe) {
    toast('已拦截非 HTTP/HTTPS 外部链接');
    return;
  }
  try {
    const r = await app.openLink({ url: safe });
    if (!r?.isError) return;
  } catch { /* 降级 */ }
  try { if (window.open(safe, '_blank', 'noopener,noreferrer')) return; } catch { /* 降级 */ }
  await copy(safe, '已复制链接，粘贴到浏览器打开');
}

function hostSupportsMessage() {
  const caps = app?.getHostCapabilities?.();
  if (!caps || !Object.keys(caps).length) return true;
  return Boolean(caps.message);
}

/** 把一段话交给对话里的 AI：优先 sendMessage，其次附加上下文，最后复制到剪贴板。 */
export async function askAI(text) {
  if (hostSupportsMessage()) {
    try {
      const r = await Promise.race([
        app.sendMessage({ role: 'user', content: [{ type: 'text', text }] }),
        new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 8000)),
      ]);
      if (!r?.isError) {
        toast('已交给对话');
        return;
      }
    } catch { /* 降级 */ }
  }
  const caps = app?.getHostCapabilities?.() || {};
  if (caps.updateModelContext) {
    try {
      await app.updateModelContext({ content: [{ type: 'text', text }] });
      toast('已附加到输入区，接着发送即可');
      return;
    } catch { /* 降级 */ }
  }
  await copy(text, '已复制指令，粘贴到对话框发送');
}

/** 设置页一键让 AI 帮忙配置/排障（或发起独立项目会话）：
 *  - ZCode 律所版抽屉：新开草稿会话并填入引导；
 *  - Antigravity 侧栏/内联面板：带 target:'new' 发起独立新对话；
 *  - 其他无消息通道宿主（如 Antigravity 独立全页侧栏）：复制到剪贴板并提示。 */
export async function askAISetup(text) {
  if (IN_DRAWER) {
    toInject({ type: 'lawdesk:compose-new', text });
    toast('正在新开配置会话并填入引导…', 2400);
    return;
  }
  if (hostSupportsMessage()) {
    try {
      const r = await Promise.race([
        app.sendMessage({
          role: 'user',
          content: [{ type: 'text', text }],
          _meta: { 'com.google.antigravity/message': { target: 'new' } },
        }),
        new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 6000)),
      ]);
      if (!r?.isError) {
        toast('已新开对话并发送引导', 2400);
        return;
      }
    } catch { /* 降级 */ }
    return askAI(text);
  }
  await copy(text, '已复制指令，粘贴到对话发送（在右侧辅助窗「+」打开工作台可直接一键新开对话）');
  toast('已复制指令，粘贴到对话发送（在右侧辅助窗「+」打开工作台可直接一键新开对话）', 4200);
}

export async function copy(text, okMsg = '已复制') {
  try {
    await navigator.clipboard.writeText(text);
    toast(okMsg);
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch { ok = false; }
    ta.remove();
    toast(ok ? okMsg : `复制失败，请手动复制：${text}`, 5000);
  }
}

// ---------------------------------------------------------------- 外观偏好（2026-11-26）：主题 / 动效
// 主题：auto＝跟随 ZCode（宿主上下文 theme）；light / dark＝手动指定，覆盖宿主。
// 动效：full＝始终播放（默认——Windows「显示动画」关掉、远程桌面等环境下系统会报 reduced-motion，
//   以前面板因此整片失去动效，用户感受「一点动效都没有」）；reduce＝减弱；system＝跟随系统。
// 偏好优先同步到服务端 <HOME>/ui.json（Antigravity 等隔离 origin iframe 重载不丢失，且与 ZCode 共用），
// localStorage 仅作首屏防闪烁本地镜像。
const PREF_KEY = 'lawdesk.prefs.v1';
const PREF_DEFAULTS = { theme: 'auto', style: 'atlas', motion: 'full', soonDays: 7, tlStyle: 'strip', quotaCard: true, projCols: null };
const SERVER_PREF_KEY = { theme: 'theme', style: 'style', motion: 'motion', soonDays: 'soon_days', tlStyle: 'tl_style', quotaCard: 'quota_card', projCols: 'proj_cols' };
let memPrefs = null;
function readLocalPrefs() {
  try { return JSON.parse(localStorage.getItem(PREF_KEY) || '{}') || {}; } catch { return {}; }
}
export function prefs() {
  if (!memPrefs) memPrefs = { ...PREF_DEFAULTS, ...readLocalPrefs() };
  return memPrefs;
}
/** 启动时从服务端 ui_prefs 水合偏好；首次升级若服务端未保存过但本地已有自定义偏好，则自动回迁到服务端。 */
export function hydratePrefs(sv) {
  if (!sv || typeof sv !== 'object') return false;
  const cur = prefs();
  if (!sv.panel_saved) {
    const patch = {};
    for (const [lk, sk] of Object.entries(SERVER_PREF_KEY)) {
      if (cur[lk] !== PREF_DEFAULTS[lk]) patch[sk] = cur[lk];
    }
    if (Object.keys(patch).length && app) call('ui_prefs', patch).catch(() => {});
    return false;
  }
  const next = { ...cur };
  if (['atlas', 'minimal'].includes(sv.style)) next.style = sv.style;
  if (['auto', 'light', 'dark'].includes(sv.theme)) next.theme = sv.theme;
  if (['full', 'reduce', 'system'].includes(sv.motion)) next.motion = sv.motion;
  if (Number.isFinite(Number(sv.soon_days))) next.soonDays = Number(sv.soon_days);
  if (['strip', 'axis', 'cluster'].includes(sv.tl_style)) next.tlStyle = sv.tl_style;
  if (typeof sv.quota_card === 'boolean') next.quotaCard = sv.quota_card;
  if (sv.proj_cols && typeof sv.proj_cols === 'object' && !Array.isArray(sv.proj_cols)) next.projCols = sv.proj_cols;
  const changed = Object.keys(SERVER_PREF_KEY).some((k) => JSON.stringify(next[k]) !== JSON.stringify(cur[k]));
  memPrefs = next;
  try { localStorage.setItem(PREF_KEY, JSON.stringify(next)); } catch { /* */ }
  applyTheme();
  return changed;
}
export function setPref(k, v) {
  const p = { ...prefs(), [k]: v };
  memPrefs = p;
  try { localStorage.setItem(PREF_KEY, JSON.stringify(p)); } catch { /* */ }
  const sk = SERVER_PREF_KEY[k];
  if (sk && app) call('ui_prefs', { [sk]: v }).catch(() => {});
  const root = document.documentElement;
  if ((k === 'theme' || k === 'style') && !reducedMotion()) {
    // 深浅色/界面风格切换时短暂给全部颜色加过渡（不常驻：常驻会拖慢轮询重绘）
    root.classList.add('theme-anim');
    clearTimeout(setPref.t);
    setPref.t = setTimeout(() => root.classList.remove('theme-anim'), 450);
    if (k === 'theme') {
      const b = document.getElementById('btn-theme');
      if (b) { b.classList.remove('spin'); void b.offsetWidth; b.classList.add('spin'); }
    }
  }
  applyTheme();
  return p;
}
/** 是否减弱动效（取代散落各处的 matchMedia 判断，跟随「动效」偏好）。 */
export function reducedMotion() {
  const m = prefs().motion;
  if (m === 'reduce') return true;
  if (m === 'system') return matchMedia('(prefers-reduced-motion: reduce)').matches;
  return false;
}
let hostTheme = '';
export function effectiveTheme() {
  const t = prefs().theme;
  if (t === 'light' || t === 'dark') return t;
  return hostTheme || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
}

export function applyTheme() {
  const ctx = app?.getHostContext?.();
  if (ctx?.theme) hostTheme = ctx.theme;
  if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
  applyDocumentTheme(effectiveTheme());
  const root = document.documentElement;
  root.dataset.motion = reducedMotion() ? 'reduce' : 'full';
  root.dataset.themePref = prefs().theme;
  root.dataset.style = prefs().style === 'minimal' ? 'minimal' : 'atlas';
  const b = document.getElementById('btn-theme');
  if (b) {
    const t = prefs().theme;
    b.innerHTML = t === 'dark' ? ICON.moon : t === 'light' ? ICON.sun : ICON.auto;
    b.title = `外观：${t === 'dark' ? '深色' : t === 'light' ? '浅色' : '跟随应用'}（点击切换）`;
  }
}

export function isTyping() {
  const a = document.activeElement;
  return a && ['INPUT', 'TEXTAREA', 'SELECT'].includes(a.tagName) && a.id !== 'q';
}

// ---------------------------------------------------------------- 小工具（路径 / 文本 / 日期 / 大小）

/** 按库根的分隔符风格拼路径（Windows 用 \\，其余用 /）；name 里的相对路径分隔符一并统一成同一风格。
 *  不能写死 \\：macOS/Linux 上拼出来的「目录」不存在，定位文件夹、开会话预填目录都会落空。 */
export function joinPath(base, name) {
  const b = String(base || '');
  if (!b) return name;
  const sep = b.includes('\\') || /^[a-z]:/i.test(b) ? '\\' : '/';
  return b.replace(/[\\/]+$/, '') + sep + String(name ?? '').replace(/[\\/]+/g, sep);
}

export function norm(s) {
  return String(s || '').replace(/\s+/g, '').toLowerCase();
}

export function helperToken() {
  try { return window.parent.__LAWDESK_TOKEN__ || ''; } catch { return ''; }
}

function pathToFileUri(absPath) {
  const s = String(absPath || '').replace(/\\/g, '/');
  const norm = /^[a-z]:\//i.test(s) ? `/${s}` : s;
  return `file://${encodeURI(norm).replace(/#/g, '%23').replace(/\?/g, '%3F')}`;
}
const HOST_FILEVIEW_EXT = /\.(?:md|markdown|txt|json|jsonl|csv|log|js|mjs|ts|py|html|htm|css|xml|yaml|yml|pdf|png|jpe?g|gif|webp|svg)$/i;

/** 在资源管理器里定位文件/文件夹（抽屉走 helper /api/reveal，Antigravity 等原生面板走服务端 ui_reveal）。 */
export async function reveal(absPath, { what = '文件', okMsg = '已在资源管理器中定位' } = {}) {
  const t = helperToken();
  if (t) {
    try {
      const r = await fetch(`/api/reveal?t=${encodeURIComponent(t)}&p=${encodeURIComponent(absPath || '')}`, { headers: { 'x-lawdesk-token': t } });
      const j = await r.json().catch(() => ({}));
      toast(j.error || okMsg, j.error ? 4500 : 2200);
    } catch { toast('打开失败，请稍后再试', 4000); }
    return;
  }
  if (app && absPath) {
    try {
      await call('ui_reveal', { path: absPath, open: false });
      toast(okMsg, 2200);
      return;
    } catch (e) {
      toast(e?.message || `无法打开${what}`, 4500);
      return;
    }
  }
  toast(`请在左侧「律所工作台」里打开${what}`);
}

/** 用默认程序或宿主预览窗打开文件：抽屉走 helper；Antigravity 优先在右侧文件窗打开文本/PDF/图片，其余走服务端系统默认程序。 */
export async function openFile(absPath) {
  const t = helperToken();
  if (t) {
    try {
      const r = await fetch(`/api/reveal?open=1&t=${encodeURIComponent(t)}&p=${encodeURIComponent(absPath || '')}`, { headers: { 'x-lawdesk-token': t } });
      const j = await r.json().catch(() => ({}));
      toast(j.error || '正在用默认程序打开…', j.error ? 4500 : 2200);
    } catch { toast('打开失败，请稍后再试', 4000); }
    return;
  }
  if (app && absPath) {
    if (HOST_FILEVIEW_EXT.test(absPath) && typeof app.request === 'function') {
      try {
        await app.request({ method: 'com.google.antigravity/toggle-aux-pane', params: { tabType: 'fileView', uri: pathToFileUri(absPath) } });
        return;
      } catch { /* 宿主不支持 fileView 时降级到系统默认程序 */ }
    }
    try {
      await call('ui_reveal', { path: absPath, open: true });
      toast('正在用默认程序打开…', 2200);
      return;
    } catch (e) {
      toast(e?.message || '打开文件失败', 4500);
      return;
    }
  }
  toast('请在左侧「律所工作台」里打开文件');
}

export const WEEK = ['日', '一', '二', '三', '四', '五', '六'];
const pad2 = (n) => String(n).padStart(2, '0');
export const ymd = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
export const todayStr = () => ymd(new Date());
export function parseYmd(s) { const [y, m, d] = String(s).split('-').map(Number); return new Date(y, (m || 1) - 1, d || 1); }
export function cnDate(s, withWeek = true) { const d = parseYmd(s); return `${d.getMonth() + 1}月${d.getDate()}日${withWeek ? ` 周${WEEK[d.getDay()]}` : ''}`; }

export function timeAgo(ms) {
  if (!ms) return '';
  const d = new Date(ms);
  const now = new Date();
  const days = Math.floor((now - d) / 86400000);
  const hm = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  return days <= 0 ? `今天 ${hm}` : days === 1 ? `昨天 ${hm}` : days < 30 ? `${days} 天前` : `${d.getMonth() + 1}月${d.getDate()}日`;
}

export function fmtSize(n) {
  if (!n) return '';
  if (n < 1024) return `${n} B`;
  if (n < 1048576) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / 1048576).toFixed(1)} MB`;
}

export function findProject(id) {
  return (state.data?.projects || []).find((p) => p.id === id);
}

/** 路径比较键：统一分隔符、去尾斜杠；Windows 盘符路径不分大小写（与服务端 store.pathKey 同口径，面板侧不依赖 node:path）。 */
export function pathKey(p) {
  const s = String(p || '').replace(/[\\/]+/g, '/').replace(/\/+$/, '');
  return /^[a-z]:/i.test(s) ? s.toLowerCase() : s;
}
