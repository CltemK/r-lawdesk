// 分类页「项目」页签：Twenty CRM RecordTable 风格。
// 支持按视图区分默认列（消除顾问/专项「案名」与「客户」重合问题）、列头拖动调宽（双击恢复默认）、
// 「字段」自定义列显隐/顺序并持久化至 ui_prefs + localStorage。

import {
  $, CAT_LABEL, CAT_ORDER, ICON, RUN_LABEL, STATUS_LABEL, askAI, call, catKey, copy, esc, findProject, hasItems, norm,
  on, onChange, prefs, seg, setHtml, setPref, state, timeAgo, toast, toastErr,
} from './core.js';
import { catStats } from './home.js';
import { isScheduleDeadline } from './deadlines.js';
import { refresh } from './nav.js';
import './preservation.js';

export function catHead() {
  const s = catStats(state.cat);
  return seg([['projects', '案卷', s.total], ['intake', '归集', s.pending]], state.catTab, 'cat-tab', 'sm cat-tabs');
}

const PROFILE_META = {
  litigation: { label: '诉讼案卷', defaultCols: ['name', 'stage', 'client', 'role', 'case_number', 'cause', 'deadline', 'recent'] },
  // 顾问/专项默认不重复显示「客户」列（其案名通常即客户单位），用户可在「字段」里随时勾回
  item: { label: '顾问 · 专项', defaultCols: ['name', 'items', 'cause', 'lead_lawyer', 'deadline', 'recent'] },
  all: { label: '全部 · 其他', defaultCols: ['name', 'category', 'client', 'stage', 'case_number', 'items', 'deadline', 'recent'] },
};

function currentProfile() {
  if (state.cat === 'litigation') return 'litigation';
  if (hasItems(state.cat)) return 'item';
  return 'all';
}

function quickFilter() {
  return state.projQuick || 'all';
}

function sortState() {
  if (!state.projSort) state.projSort = 'deadline';
  if (!state.projSortDir) state.projSortDir = ['recent', 'items', 'updated'].includes(state.projSort) ? 'desc' : 'asc';
  return { key: state.projSort, dir: state.projSortDir };
}

function since(iso) {
  const ms = Date.now() - Date.parse(iso);
  if (!Number.isFinite(ms) || ms < 0) return '';
  const m = Math.floor(ms / 60000);
  return m < 1 ? '刚刚' : m < 60 ? `${m} 分钟` : `${Math.floor(m / 60)} 小时`;
}

/** 项目一句话信息：客户 · 我方地位 · 案由 · 案号（沉浸页共用）。 */
export function projMeta(p) {
  return [p.client, p.role && p.role !== 'unknown' && `我方${p.role}`, p.cause, p.case_number].filter(Boolean);
}

/** 项目状态徽标：仅异常/活跃/非在办态显示，普通「在办」不贴冗余灰签。 */
export function stateBadge(p, runLabel = RUN_LABEL) {
  return p.running ? runLabel
    : p.unread ? '<span class="ok-label">待查看</span>'
      : p.status === 'active' ? '' : `<span class="st ${p.status}">${esc(p.status_label)}</span>`;
}

/** 当前程序文案「诉讼 · 一审」（阶段 unknown 不显示；都没有时为空串）。 */
export function procText(p) {
  return [p.procedure_kind, p.stage !== 'unknown' ? p.stage : ''].filter(Boolean).join(' · ');
}

/** 历经阶段文案：推断出来的加「推断」标记。 */
export function histText(p) {
  const h = p.procedure_history || [];
  if (!h.length) return '';
  return `历经 ${h.join(' → ')}${p.procedure_history_implied ? '（推断）' : ''}`;
}

/** 诉讼案要不要显示「程序」行：有程序类型、阶段或历经阶段任一。 */
export const hasProc = (p) => p.category === 'litigation' && !!(p.procedure_kind || (p.stage && p.stage !== 'unknown') || p.procedure_history?.length);

/** 首列对象徽章（Twenty CRM Entity Chip）：首字 + 低饱和底色，运行态加微点。 */
const AV_TONES = ['blu', 'grn', 'amb', 'pur', 'gry', 'red'];
function avatarHtml(p) {
  const ch = Array.from(String(p.name || '案').trim())[0] || '案';
  let h = 0;
  for (const c of String(p.id || p.name || '')) h = (h * 31 + c.charCodeAt(0)) & 0x7fffffff;
  const tone = p.running ? 'red' : p.unread ? 'grn' : AV_TONES[h % AV_TONES.length];
  return `<span class="tw-av tone-${tone}" aria-hidden="true">${esc(ch)}</span>`;
}

function nextDlOf(p) {
  return p.next_deadline && isScheduleDeadline(p.category, p.next_deadline) ? p.next_deadline : null;
}

/** 临近期限单元格：平铺微色块标签（带 5px 状态圆点），远期静默展示日期。 */
function deadlineCell(p) {
  const dl = nextDlOf(p);
  const ps = p.preservation;
  if (!dl) {
    if (ps?.alert) {
      return `<button class="crm-pill tone-red" data-act="pres-dl" data-id="${esc(p.id)}" title="已申请财产保全，未登记查封/冻结期限"><i class="pill-dot"></i>保全待登</button>`;
    }
    return '<span class="crm-dash">—</span>';
  }
  const d = dl.days_left;
  const shortTitle = dl.title.length > 8 ? `${dl.title.slice(0, 8)}…` : dl.title;
  const tip = `${dl.title} · ${dl.date}${dl.verified ? '' : '（待核对）'}`;
  if (d !== null && d !== undefined && d <= 7) {
    const tone = d <= 0 ? 'red' : 'orange';
    const when = d < 0 ? `逾期${-d}天` : d === 0 ? '今天' : `${d}天后`;
    return `<span class="crm-pill tone-${tone} tabular" title="${esc(tip)}"><i class="pill-dot"></i><span class="crm-pill-t">${esc(when)} · ${esc(shortTitle)}</span></span>`;
  }
  if (d !== null && d !== undefined && d <= 15) {
    return `<span class="crm-pill tone-yellow tabular" title="${esc(tip)}"><i class="pill-dot"></i><span class="crm-pill-t">${d}天后 · ${esc(shortTitle)}</span></span>`;
  }
  return `<span class="crm-dl-muted tabular" title="${esc(tip)}">${esc(dl.date || '')}</span>`;
}

/** 我方地位微胶囊（Twenty Tag 风格）。 */
function roleCell(p) {
  if (!p.role || p.role === 'unknown') return '<span class="crm-dash">—</span>';
  const r = String(p.role);
  const tone = /上诉人|申请人/.test(r) && !/被|再审/.test(r) ? 'plaintiff'
    : /原告|申请执行人/.test(r) ? 'plaintiff'
      : /被告|被申请人|被上诉人|被执行人/.test(r) ? 'defendant' : 'neutral';
  return `<span class="crm-role tone-${tone}" title="我方${esc(r)}"><i class="pill-dot"></i>${esc(r)}</span>`;
}

/** 列注册表：所有字段均来自 projectView 真实属性。 */
const COL_ORDER_ALL = ['name', 'category', 'stage', 'client', 'role', 'case_number', 'cause', 'items', 'court', 'opponents', 'lead_lawyer', 'deadline', 'updated', 'recent'];

const COL_DEFS = {
  name: {
    label: (prof) => (prof === 'litigation' ? '案名' : prof === 'item' ? '项目 / 客户单位' : '项目名称'),
    menuLabel: '案名 / 项目名称',
    icon: ICON.textLines,
    sortKey: 'name',
    locked: true,
    sticky: true,
    width: (prof) => (prof === 'item' ? 280 : 250),
    minWidth: 150,
    cls: 'crm-c-name sticky-col',
    cell: (p) => `
      <div class="crm-name-cell">
        ${avatarHtml(p)}
        <span class="crm-name title" role="link" tabindex="0" data-act="focus-proj" data-id="${esc(p.id)}" title="${esc(p.name)}">${esc(p.name)}</span>
        ${p.running ? `<i class="crm-sdot run" title="运行中${since(p.running_since) ? `（${since(p.running_since)}）` : ''}"></i>` : p.unread ? '<i class="crm-sdot unread" title="待查看"></i>' : ''}
        ${p.status !== 'active' && !p.running && !p.unread ? `<span class="crm-st-tag">${esc(p.status_label)}</span>` : ''}
        <span class="tw-open-pill" aria-hidden="true">打开 ↗</span>
      </div>`,
  },
  category: {
    label: '类别',
    icon: ICON.grid,
    sortKey: 'category',
    width: 84,
    minWidth: 68,
    cls: 'crm-c-cat',
    cell: (p) => {
      const k = catKey(p.category);
      return `<span class="crm-cat-tag"><i class="cat-dot" style="background:var(--cat-${k})"></i>${esc(CAT_LABEL[k] || '其他')}</span>`;
    },
  },
  stage: {
    label: '阶段',
    icon: ICON.layers,
    sortKey: 'stage',
    width: 84,
    minWidth: 68,
    cls: 'crm-c-stage',
    cell: (p) => {
      const s = p.category === 'litigation' && p.stage && p.stage !== 'unknown' ? p.stage : '';
      return s ? `<span class="crm-stage-cell">${esc(s)}</span>` : '<span class="crm-dash">—</span>';
    },
  },
  client: {
    label: '客户',
    icon: ICON.building,
    sortKey: 'client',
    width: 164,
    minWidth: 88,
    cls: 'crm-c-client',
    title: (p) => p.client || '',
    cell: (p, prof) => {
      if (!p.client) return '<span class="crm-dash">—</span>';
      if (prof === 'all' && norm(p.client) === norm(p.name)) {
        return `<span class="crm-dash" title="客户名称与项目名称相同：${esc(p.client)}">同项目名</span>`;
      }
      return `<span class="crm-clip">${esc(p.client)}</span>`;
    },
  },
  role: {
    label: '我方地位',
    icon: ICON.user,
    sortKey: 'role',
    width: 108,
    minWidth: 86,
    cls: 'crm-c-role',
    cell: (p) => roleCell(p),
  },
  case_number: {
    label: '案号',
    icon: ICON.hash,
    sortKey: 'case_number',
    width: 176,
    minWidth: 100,
    cls: 'crm-c-caseno',
    title: (p) => p.case_number || '',
    cell: (p) => (p.case_number ? `<span class="crm-mono tabular">${esc(p.case_number)}</span>` : '<span class="crm-dash">—</span>'),
  },
  cause: {
    label: (prof) => (prof === 'item' ? '服务内容' : '案由 / 事由'),
    menuLabel: '案由 / 服务内容',
    icon: ICON.tag,
    sortKey: 'cause',
    width: (prof) => (prof === 'item' ? 210 : 156),
    minWidth: 90,
    cls: 'crm-c-cause',
    title: (p) => p.cause || '',
    cell: (p) => (p.cause ? `<span class="crm-clip">${esc(p.cause)}</span>` : '<span class="crm-dash">—</span>'),
  },
  items: {
    label: '事项数',
    icon: ICON.layers,
    sortKey: 'items',
    num: true,
    width: 96,
    minWidth: 82,
    cls: 'crm-c-items tabular',
    cell: (p) => {
      if (!hasItems(p.category)) return '<span class="crm-dash">—</span>';
      const itemCount = p.items?.length ?? p.item_count ?? 0;
      return `<span class="crm-cnt-pill">${itemCount}</span>`;
    },
  },
  court: {
    label: '法院 / 机构',
    icon: ICON.scale,
    sortKey: 'court',
    width: 160,
    minWidth: 96,
    cls: 'crm-c-client',
    title: (p) => p.court || '',
    cell: (p) => (p.court ? `<span class="crm-clip">${esc(p.court)}</span>` : '<span class="crm-dash">—</span>'),
  },
  opponents: {
    label: '对方当事人',
    icon: ICON.user,
    width: 160,
    minWidth: 96,
    cls: 'crm-c-client',
    title: (p) => (p.opponents || []).join('、'),
    cell: (p) => (p.opponents?.length ? `<span class="crm-clip">${esc(p.opponents.join('、'))}</span>` : '<span class="crm-dash">—</span>'),
  },
  lead_lawyer: {
    label: '承办律师',
    icon: ICON.user,
    sortKey: 'lead_lawyer',
    width: 108,
    minWidth: 84,
    cls: 'crm-c-lawyer',
    title: (p) => p.lead_lawyer || '',
    cell: (p) => (p.lead_lawyer ? `<span class="crm-clip">${esc(p.lead_lawyer)}</span>` : '<span class="crm-dash">—</span>'),
  },
  deadline: {
    label: '临近期限',
    icon: ICON.calendar,
    sortKey: 'deadline',
    width: 158,
    minWidth: 112,
    cls: 'crm-c-dl',
    cell: (p) => deadlineCell(p),
  },
  updated: {
    label: '更新时间',
    icon: ICON.clock,
    sortKey: 'updated',
    num: true,
    width: 104,
    minWidth: 84,
    cls: 'crm-c-updated tabular',
    cell: (p) => {
      const ts = p.updated_at ? Date.parse(p.updated_at) : NaN;
      return Number.isFinite(ts) ? `<span class="crm-time">${esc(timeAgo(ts))}</span>` : '<span class="crm-dash">—</span>';
    },
  },
  recent: {
    label: '会话',
    icon: ICON.clock,
    sortKey: 'recent',
    num: true,
    width: 92,
    minWidth: 78,
    cls: 'crm-c-sess tabular',
    cell: (p, _prof, menuOpen) => {
      const lastSess = p.sessions?.[0];
      const lastAt = lastSess?.updated_at ? timeAgo(lastSess.updated_at) : '—';
      return `<span class="${lastSess?.updated_at ? 'crm-time' : 'crm-dash'}">${esc(lastAt)}</span>
        <div class="crm-row-acts">
          <button class="crm-act-btn" data-act="dl-open" data-id="${esc(p.id)}" title="管理期限">期限</button>
          <button class="crm-act-btn crm-act-icon menu-wrap" data-act="menu" data-id="${esc(p.id)}" title="更多操作" aria-haspopup="menu" aria-expanded="${menuOpen}">${ICON.more}</button>
        </div>`;
    },
  },
};

const colLabel = (k, prof) => {
  const def = COL_DEFS[k];
  return typeof def.label === 'function' ? def.label(prof) : def.label;
};

const colDefaultWidth = (k, prof) => {
  const def = COL_DEFS[k];
  return typeof def.width === 'function' ? def.width(prof) : def.width;
};

function allProjColsPref() {
  const raw = prefs().projCols;
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
}

function getProfileConfig(prof = currentProfile()) {
  const all = allProjColsPref();
  const saved = all[prof] && typeof all[prof] === 'object' ? all[prof] : {};
  const meta = PROFILE_META[prof] || PROFILE_META.all;
  let cols = Array.isArray(saved.cols) ? saved.cols.filter((k) => COL_DEFS[k]) : [...meta.defaultCols];
  cols = [...new Set(cols)];
  if (!cols.includes('name')) cols.unshift('name');
  else if (cols[0] !== 'name') cols = ['name', ...cols.filter((k) => k !== 'name')];
  const widths = saved.widths && typeof saved.widths === 'object' ? { ...saved.widths } : {};
  return { cols, widths };
}

function saveProfileConfig(prof, nextEntry) {
  const next = { ...allProjColsPref() };
  if (nextEntry === null) delete next[prof];
  else next[prof] = nextEntry;
  setPref('projCols', Object.keys(next).length ? next : null);
}

function colWidthOf(k, prof, widths) {
  const w = Number(widths?.[k]);
  const min = COL_DEFS[k]?.minWidth || 56;
  if (Number.isFinite(w) && w >= min && w <= 800) return Math.round(w);
  return colDefaultWidth(k, prof);
}

const SORT_OPTS = [
  ['deadline', '按临近期限'],
  ['recent', '按最近会话'],
  ['updated', '按最近更新'],
  ['name', '按案名/项目'],
  ['client', '按客户'],
  ['stage', '按阶段'],
  ['case_number', '按案号'],
  ['cause', '按案由/服务'],
  ['items', '按事项数'],
  ['lead_lawyer', '按承办律师'],
  ['category', '按类别'],
];

export function renderProjectsTab() {
  const prof = currentProfile();
  const ph = prof === 'item' ? '搜索项目、客户、事项或服务内容…' : '搜索案名、客户、案号、案由或对方…';
  const { key: sortVal } = sortState();
  const qf = quickFilter();
  const cfg = getProfileConfig(prof);
  const visibleSortOpts = SORT_OPTS.filter(([k]) => {
    if (k === 'case_number' && prof === 'item' && !cfg.cols.includes('case_number')) return false;
    if (k === 'items' && prof === 'litigation' && !cfg.cols.includes('items')) return false;
    if (k === 'stage' && prof === 'item' && !cfg.cols.includes('stage')) return false;
    if (k === 'category' && prof !== 'all' && !cfg.cols.includes('category')) return false;
    return true;
  });
  const colMenuOpen = !!state.colMenu;
  const changed = setHtml($('view'), `
    <div class="crm-page">
      <div class="crm-toolbar tw-bar">
        <div class="crm-toolbar-l">
          ${catHead()}
          ${seg([['open', '未结'], ['closed', '结案'], ['all', '全部']], state.status === 'active' ? 'open' : state.status, 'st', 'sm tw-seg')}
          <div class="crm-qfilters">
            <button class="crm-qpill${qf === 'soon' ? ' on' : ''}" data-act="proj-qf" data-v="soon" title="只看 15 日内或已逾期期限">${ICON.filter}临近期限</button>
            <button class="crm-qpill${qf === 'active-ai' ? ' on' : ''}" data-act="proj-qf" data-v="active-ai" title="只看运行中或待查看">运行/待看</button>
          </div>
          <select id="proj-sort" class="crm-sort" data-act="proj-sort" aria-label="排序方式">
            ${visibleSortOpts.map(([k, l]) => `<option value="${k}"${sortVal === k ? ' selected' : ''}>${l}</option>`).join('')}
          </select>
        </div>
        <div class="crm-toolbar-r">
          <button class="crm-col-btn${colMenuOpen ? ' on' : ''}" type="button" data-act="col-menu" aria-haspopup="dialog" aria-expanded="${colMenuOpen}" title="自定义显示列、顺序与列宽">${ICON.columns}<span>字段</span></button>
          <div class="crm-search">
            ${ICON.search}
            <input id="q" placeholder="${ph}" value="${esc(state.query)}" autocomplete="off" spellcheck="false" />
            ${state.query ? '<button class="crm-q-clear" data-act="clear-search" title="清空搜索">×</button>' : ''}
          </div>
          <span class="crm-view-count tabular" id="crm-count"></span>
        </div>
      </div>
      <div id="plist" class="crm-table-wrap" role="region" aria-label="案卷列表" tabindex="0"></div>
      <footer class="tw-foot" id="crm-foot"></footer>
    </div>`);
  if (changed) {
    $('q')?.addEventListener('input', (e) => {
      state.query = e.target.value;
      renderProjectList();
    });
    const wrap = $('plist');
    if (wrap) {
      wrap.addEventListener('scroll', () => {
        wrap.classList.toggle('is-scrolled-x', wrap.scrollLeft > 1);
      }, { passive: true });
    }
  }
  renderProjectList();
}

function matchedItems(p, q) {
  if (!q || !p.items?.length) return [];
  const terms = q.split(/\s+/).filter(Boolean);
  if (!terms.length) return [];
  return p.items.filter((it) => {
    const hay = norm(`${it.label} ${it.cat} ${it.date} ${it.rel}`);
    return terms.every((t) => hay.includes(t));
  });
}

export function filtered() {
  const q = norm(state.query);
  const qf = quickFilter();
  return (state.data?.projects || []).filter((p) => {
    if (state.cat !== 'all' && p.category !== state.cat) return false;
    if (state.status === 'open' && p.status === 'closed' && !p.running && !p.unread) return false;
    if (state.status === 'active' && p.status !== 'active') return false;
    if (state.status === 'closed' && p.status !== 'closed') return false;
    if (qf === 'soon') {
      const dl = nextDlOf(p);
      const urgentPres = !!p.preservation?.alert;
      const isSoon = dl && dl.days_left !== null && dl.days_left !== undefined && dl.days_left <= 15;
      if (!isSoon && !urgentPres) return false;
    } else if (qf === 'active-ai') {
      if (!p.running && !p.unread) return false;
    }
    if (q) {
      const hitProj = [p.name, p.client, p.cause, p.case_number, p.court, p.lead_lawyer, ...(p.opponents || [])].some((v) => norm(v).includes(q));
      if (!hitProj && !matchedItems(p, q).length) return false;
    }
    return true;
  });
}

function menuInnerHtml(p) {
  return `
    ${hasItems(p.category) ? `<button role="menuitem" data-act="item-new" data-id="${esc(p.id)}">新建事项</button>` : ''}
    ${p.category === 'litigation' ? `<button role="menuitem" data-act="proc-open" data-id="${esc(p.id)}">程序管理</button>` : ''}
    <button role="menuitem" data-act="dl-open" data-id="${esc(p.id)}">管理期限${p.deadlines?.length ? ` (${p.deadlines.length})` : ''}</button>
    <button role="menuitem" data-act="ask" data-id="${esc(p.id)}">交给 AI</button>
    <hr/>
    ${Object.entries(STATUS_LABEL).filter(([k]) => k !== p.status).map(([k, l]) => `<button role="menuitem" data-act="set-status" data-id="${esc(p.id)}" data-v="${k}">设为${l}</button>`).join('')}
    ${p.running || p.unread ? `<button role="menuitem" data-act="clear-run" data-id="${esc(p.id)}">清除运行标记</button>` : ''}
    <hr/>
    <button role="menuitem" data-act="edit" data-id="${esc(p.id)}">编辑信息</button>
    <button role="menuitem" data-act="copy-path" data-id="${esc(p.id)}">复制路径</button>
    <hr/>
    <button role="menuitem" class="danger" data-act="del" data-id="${esc(p.id)}">删除…</button>`;
}

/** 固定视口定位弹出菜单，防止被表格横滚容器裁剪或撑出滚动条。 */
function closeCtxMenu() {
  document.getElementById('crm-ctx-menu')?.remove();
  state.menu = null;
}

function openCtxMenu(pid, anchorEl) {
  const p = findProject(pid);
  if (!p) return;
  closeCtxMenu();
  closeColMenu();
  state.menu = pid;
  const menu = document.createElement('div');
  menu.id = 'crm-ctx-menu';
  menu.className = 'menu menu-fixed menu-wrap';
  menu.setAttribute('role', 'menu');
  menu.innerHTML = menuInnerHtml(p);
  document.body.appendChild(menu);
  const r = anchorEl.getBoundingClientRect();
  const mw = menu.offsetWidth || 156;
  const mh = menu.offsetHeight || 220;
  const left = Math.max(8, Math.min(r.right - mw, window.innerWidth - mw - 8));
  const top = r.bottom + 4 + mh > window.innerHeight - 8 ? Math.max(8, r.top - mh - 4) : r.bottom + 4;
  menu.style.left = `${left}px`;
  menu.style.top = `${top}px`;
}

// ---------------------------------------------------------------- 字段自定义弹窗

function closeColMenu() {
  document.getElementById('crm-col-menu')?.remove();
  state.colMenu = false;
  document.querySelector('[data-act="col-menu"]')?.classList.remove('on');
  document.querySelector('[data-act="col-menu"]')?.setAttribute('aria-expanded', 'false');
}

function renderColMenuInner(prof) {
  const meta = PROFILE_META[prof] || PROFILE_META.all;
  const cfg = getProfileConfig(prof);
  const visible = cfg.cols;
  const hidden = COL_ORDER_ALL.filter((k) => !visible.includes(k));
  const saved = allProjColsPref()[prof];
  const hasCustom = !!(saved && (saved.cols?.length || Object.keys(saved.widths || {}).length));
  const rowItem = (k, idx, shown) => {
    const def = COL_DEFS[k];
    const name = def.menuLabel || colLabel(k, prof);
    const w = colWidthOf(k, prof, cfg.widths);
    const canUp = shown && idx > 1; // 0 位固定为 name
    const canDown = shown && idx > 0 && idx < visible.length - 1;
    return `<div class="col-pop-row${shown ? ' is-on' : ''}">
      <label class="col-pop-chk">
        <input type="checkbox" data-act="col-toggle" data-k="${k}" ${shown ? 'checked' : ''} ${def.locked ? 'disabled' : ''} />
        <span>${esc(name)}${def.locked ? '<em class="col-pop-lock">固定</em>' : ''}</span>
      </label>
      <span class="col-pop-w tabular">${w}px</span>
      <span class="col-pop-move">
        ${shown && !def.locked
          ? `<button type="button" class="col-mv-btn" data-act="col-move" data-k="${k}" data-dir="-1" ${canUp ? '' : 'disabled'} title="上移">↑</button><button type="button" class="col-mv-btn" data-act="col-move" data-k="${k}" data-dir="1" ${canDown ? '' : 'disabled'} title="下移">↓</button>`
          : ''}
      </span>
    </div>`;
  };
  return `
    <div class="col-pop-head">
      <div><b>字段与列宽</b><span>${esc(meta.label)}</span></div>
      <button type="button" class="btn xs ghost" data-act="col-reset" ${hasCustom ? '' : 'disabled'}>恢复默认</button>
    </div>
    <div class="col-pop-list">
      <div class="col-pop-sec">显示中（${visible.length}）</div>
      ${visible.map((k, i) => rowItem(k, i, true)).join('')}
      ${hidden.length ? `<div class="col-pop-sec">可添加（${hidden.length}）</div>${hidden.map((k, i) => rowItem(k, i, false)).join('')}` : ''}
    </div>
    <div class="col-pop-foot">拖动表头右边框调整宽度，双击边框恢复单列默认</div>`;
}

function openColMenu(anchorEl) {
  closeCtxMenu();
  const prof = currentProfile();
  let pop = document.getElementById('crm-col-menu');
  if (!pop) {
    pop = document.createElement('div');
    pop.id = 'crm-col-menu';
    pop.className = 'col-pop menu-fixed';
    pop.setAttribute('role', 'dialog');
    pop.setAttribute('aria-label', '自定义字段与列宽');
    document.body.appendChild(pop);
  }
  pop.innerHTML = renderColMenuInner(prof);
  state.colMenu = true;
  anchorEl?.classList.add('on');
  anchorEl?.setAttribute('aria-expanded', 'true');
  if (anchorEl) {
    const r = anchorEl.getBoundingClientRect();
    const mw = pop.offsetWidth || 268;
    const mh = pop.offsetHeight || 340;
    const left = Math.max(8, Math.min(r.right - mw, window.innerWidth - mw - 8));
    const top = r.bottom + 4 + mh > window.innerHeight - 8 ? Math.max(8, r.top - mh - 4) : r.bottom + 4;
    pop.style.left = `${left}px`;
    pop.style.top = `${top}px`;
  }
}

function refreshColMenu() {
  const pop = document.getElementById('crm-col-menu');
  if (pop) pop.innerHTML = renderColMenuInner(currentProfile());
}

// ---------------------------------------------------------------- 列宽拖拽

let resizing = null;

document.addEventListener('pointerdown', (ev) => {
  const handle = ev.target.closest?.('.th-resizer');
  if (!handle || ev.button !== 0) return;
  const colKey = handle.dataset.resizeCol;
  const table = handle.closest('table.crm-table');
  const colEl = table?.querySelector(`colgroup col[data-col="${colKey}"]`);
  const thEl = handle.closest('th');
  if (!colKey || !table || !colEl || !thEl) return;
  ev.preventDefault();
  ev.stopPropagation();
  const startX = ev.clientX;
  const startW = Math.round(thEl.getBoundingClientRect().width);
  const startTableW = Math.round(table.getBoundingClientRect().width);
  const minW = COL_DEFS[colKey]?.minWidth || 56;
  resizing = { colKey, table, colEl, handle, startX, startW, startTableW, minW, curW: startW };
  handle.classList.add('is-dragging');
  document.body.classList.add('is-col-resizing');
  try { handle.setPointerCapture(ev.pointerId); } catch { /* */ }
}, true);

document.addEventListener('pointermove', (ev) => {
  if (!resizing) return;
  ev.preventDefault();
  const dx = ev.clientX - resizing.startX;
  const nextW = Math.max(resizing.minW, Math.min(640, Math.round(resizing.startW + dx)));
  resizing.curW = nextW;
  resizing.colEl.style.width = `${nextW}px`;
  const delta = nextW - resizing.startW;
  resizing.table.style.width = `${Math.max(400, resizing.startTableW + delta)}px`;
  resizing.table.style.minWidth = `${Math.max(400, resizing.startTableW + delta)}px`;
}, { passive: false });

function finishResize() {
  if (!resizing) return;
  const { colKey, handle, curW, startW } = resizing;
  handle.classList.remove('is-dragging');
  document.body.classList.remove('is-col-resizing');
  resizing = null;
  if (curW !== startW) {
    const prof = currentProfile();
    const cfg = getProfileConfig(prof);
    cfg.widths[colKey] = curW;
    saveProfileConfig(prof, cfg);
    refreshColMenu();
  }
}

document.addEventListener('pointerup', finishResize, true);
document.addEventListener('pointercancel', finishResize, true);

document.addEventListener('dblclick', (ev) => {
  const handle = ev.target.closest?.('.th-resizer');
  if (!handle) return;
  const colKey = handle.dataset.resizeCol;
  if (!colKey) return;
  ev.preventDefault();
  ev.stopPropagation();
  const prof = currentProfile();
  const cfg = getProfileConfig(prof);
  if (cfg.widths[colKey] !== undefined) {
    delete cfg.widths[colKey];
    saveProfileConfig(prof, cfg);
    renderProjectList();
    refreshColMenu();
    toast(`已恢复「${colLabel(colKey, prof)}」默认列宽`, 1500);
  }
}, true);

// ---------------------------------------------------------------- 选择 / 排序 / 渲染

function selectedSet() {
  if (!state.selectedRows) state.selectedRows = new Set();
  return state.selectedRows;
}

function rowHtml(p, prof, cols) {
  const menuOpen = state.menu === p.id;
  const sel = selectedSet().has(p.id);
  const hitItems = matchedItems(p, norm(state.query));
  const colSpan = 1 + cols.length;

  const cells = cols.map((k) => {
    const def = COL_DEFS[k];
    const titleVal = typeof def.title === 'function' ? def.title(p) : '';
    return `<td class="${def.cls || ''}"${titleVal ? ` title="${esc(titleVal)}"` : ''}>${def.cell(p, prof, menuOpen)}</td>`;
  }).join('');

  const mainRow = `
    <tr class="crm-row item ${p.status}${p.running ? ' is-running' : ''}${p.unread ? ' is-unread' : ''}${menuOpen ? ' menu-on' : ''}${sel ? ' is-sel' : ''}" data-id="${esc(p.id)}" data-act="focus-proj">
      <td class="crm-c-cb sticky-cb" data-act="row-sel" data-id="${esc(p.id)}">
        <button class="tw-cb${sel ? ' checked' : ''}" type="button" data-act="row-sel" data-id="${esc(p.id)}" aria-label="选择${esc(p.name)}" aria-pressed="${sel}">${sel ? '✓' : ''}</button>
      </td>
      ${cells}
    </tr>`;

  if (!hitItems.length) return mainRow;
  return `${mainRow}<tr class="crm-hit-row"><td colspan="${colSpan}"><div class="crm-hit-items">
    <span class="crm-hit-label">命中事项</span>
    ${hitItems.slice(0, 5).map((it) => `<button class="crm-hit-chip" data-act="go-item" data-id="${esc(p.id)}" data-rel="${esc(it.rel)}">${esc(it.cat)} · ${esc(it.label)}</button>`).join('')}
  </div></td></tr>`;
}

const STATUS_RANK = (p) => (p.running ? 0 : p.unread ? 1 : ({ active: 2, paused: 3, closed: 4 })[p.status] ?? 5);
const STAGE_RANK = { 一审: 1, 二审: 2, 再审: 3, 执行: 4, 检察监督: 5 };

function sortProjects(list) {
  const { key: mode, dir } = sortState();
  const sign = dir === 'desc' ? -1 : 1;
  const collator = new Intl.Collator('zh', { numeric: true, sensitivity: 'base' });
  return list.slice().sort((a, b) => {
    const sr = STATUS_RANK(a) - STATUS_RANK(b);
    if (sr !== 0) return sr;
    let cmp = 0;
    if (mode === 'name') cmp = collator.compare(String(a.name || ''), String(b.name || ''));
    else if (mode === 'client') cmp = collator.compare(String(a.client || ''), String(b.client || ''));
    else if (mode === 'case_number') cmp = collator.compare(String(a.case_number || ''), String(b.case_number || ''));
    else if (mode === 'cause') cmp = collator.compare(String(a.cause || ''), String(b.cause || ''));
    else if (mode === 'court') cmp = collator.compare(String(a.court || ''), String(b.court || ''));
    else if (mode === 'lead_lawyer') cmp = collator.compare(String(a.lead_lawyer || ''), String(b.lead_lawyer || ''));
    else if (mode === 'role') cmp = collator.compare(String(a.role || ''), String(b.role || ''));
    else if (mode === 'category') cmp = collator.compare(String(a.category_label || ''), String(b.category_label || ''));
    else if (mode === 'stage') cmp = (STAGE_RANK[a.stage] || 99) - (STAGE_RANK[b.stage] || 99);
    else if (mode === 'items') cmp = (a.items?.length ?? a.item_count ?? 0) - (b.items?.length ?? b.item_count ?? 0);
    else if (mode === 'updated') cmp = (Date.parse(a.updated_at) || 0) - (Date.parse(b.updated_at) || 0);
    else if (mode === 'recent') cmp = (Number(a.sessions?.[0]?.updated_at) || 0) - (Number(b.sessions?.[0]?.updated_at) || 0);
    else {
      const da = nextDlOf(a)?.days_left ?? (a.preservation?.alert ? -999 : 9999);
      const db = nextDlOf(b)?.days_left ?? (b.preservation?.alert ? -999 : 9999);
      cmp = da - db;
    }
    if (cmp !== 0) return cmp * sign;
    const ta = Number(a.sessions?.[0]?.updated_at) || 0;
    const tb = Number(b.sessions?.[0]?.updated_at) || 0;
    return tb - ta || collator.compare(String(a.name || ''), String(b.name || ''));
  });
}

function thHtml(colKey, prof) {
  const def = COL_DEFS[colKey];
  const label = colLabel(colKey, prof);
  const { key, dir } = sortState();
  const sortKey = def.sortKey || '';
  const active = sortKey && key === sortKey;
  const sIcon = active ? (dir === 'asc' ? ICON.sortAsc : ICON.sortDesc) : (sortKey ? ICON.sortNone : '');
  const classes = [`col-${colKey}`, def.sticky && 'sticky-col', def.num && 'num', sortKey && 'is-sortable', active && 'is-sorted'].filter(Boolean).join(' ');
  const ariaSort = active ? ` aria-sort="${dir === 'asc' ? 'ascending' : 'descending'}"` : '';
  const lead = def.icon ? `<span class="th-lead">${def.icon}</span>` : '';
  const resizer = `<span class="th-resizer" data-resize-col="${colKey}" title="拖动调整列宽（双击恢复默认）" aria-hidden="true"></span>`;
  if (!sortKey) {
    return `<th scope="col" class="${classes}"><span class="th-in">${lead}<span class="th-label">${esc(label)}</span></span>${resizer}</th>`;
  }
  return `<th scope="col" class="${classes}"${ariaSort}><button type="button" class="th-sort-btn" data-act="proj-sort-col" data-k="${sortKey}" aria-description="可排序" title="点击按${esc(label)}排序">${lead}<span class="th-label">${esc(label)}</span><span class="th-ico">${sIcon}</span></button>${resizer}</th>`;
}

function renderFooterStats(list, itemMode) {
  const foot = $('crm-foot');
  if (!foot) return;
  const selN = [...selectedSet()].filter((id) => list.some((p) => p.id === id)).length;
  if (!list.length) { foot.innerHTML = '<span>计数 <b>0</b></span>'; return; }
  const urgentN = list.filter((p) => { const d = nextDlOf(p)?.days_left; return p.preservation?.alert || (d !== null && d !== undefined && d <= 0); }).length;
  if (itemMode) {
    const itemsSum = list.reduce((a, p) => a + (p.items?.length ?? p.item_count ?? 0), 0);
    const soonN = list.filter((p) => { const d = nextDlOf(p)?.days_left; return d !== null && d !== undefined && d <= 15; }).length;
    foot.innerHTML = `<span>计数 <b>${list.length}</b></span><span>事项合计 <b>${itemsSum}</b></span>${soonN ? `<span>临近 <b>${soonN}</b></span>` : ''}${selN ? `<span class="tw-foot-sel">已选 <b>${selN}</b></span>` : ''}<span class="right">双击表头边框重置列宽</span>`;
    return;
  }
  const s1 = list.filter((p) => p.stage === '一审').length;
  const s2 = list.filter((p) => p.stage === '二审' || p.stage === '再审').length;
  const sx = list.filter((p) => p.stage === '执行').length;
  foot.innerHTML = `<span>计数 <b>${list.length}</b></span>${s1 ? `<span>一审 <b>${s1}</b></span>` : ''}${s2 ? `<span>二审/再审 <b>${s2}</b></span>` : ''}${sx ? `<span>执行 <b>${sx}</b></span>` : ''}${urgentN ? `<span class="tw-foot-red">逾期/今日 <b>${urgentN}</b></span>` : ''}${selN ? `<span class="tw-foot-sel">已选 <b>${selN}</b></span>` : ''}<span class="right">双击表头边框重置列宽</span>`;
}

export function renderProjectList() {
  const el = $('plist');
  if (!el) return;
  const prof = currentProfile();
  const cfg = getProfileConfig(prof);
  const cols = cfg.cols;
  const list = sortProjects(filtered());
  const cntEl = $('crm-count');
  if (cntEl) cntEl.textContent = `${list.length} 案`;
  renderFooterStats(list, prof === 'item');
  if (!list.length) {
    setHtml(el, `<div class="crm-empty">${state.data?.projects?.length
      ? `没有匹配的案卷${state.query || quickFilter() !== 'all' ? ' · <button class="btn xs ghost" data-act="clear-search">重置筛选</button>' : ''}`
      : '还没有案卷，点击右上角「＋ 新建项目」开始建卷'}</div>`);
    return;
  }
  const colSpan = 1 + cols.length;
  const allChecked = list.length > 0 && list.every((p) => selectedSet().has(p.id));
  const cats = state.cat === 'all' ? CAT_ORDER : [state.cat];
  const bodyRows = [];
  for (const k of cats) {
    const items = list.filter((p) => catKey(p.category) === k);
    if (!items.length) continue;
    if (state.cat === 'all') {
      bodyRows.push(`<tr class="crm-group-row"><td colspan="${colSpan}"><span class="cat-dot" style="background:var(--cat-${k})"></span><b>${CAT_LABEL[k]}</b><span class="crm-group-n tabular">${items.length}</span></td></tr>`);
    }
    bodyRows.push(items.map((p) => rowHtml(p, prof, cols)).join(''));
  }

  const totalW = 36 + cols.reduce((sum, k) => sum + colWidthOf(k, prof, cfg.widths), 0);
  const colgroup = `<colgroup><col class="col-cb" data-col="cb" style="width:36px" />${cols.map((k) => `<col class="col-${k}" data-col="${k}" style="width:${colWidthOf(k, prof, cfg.widths)}px" />`).join('')}</colgroup>`;
  const cbHead = `<th scope="col" class="col-cb sticky-cb"><button class="tw-cb${allChecked ? ' checked' : ''}" type="button" data-act="row-sel-all" aria-label="全选当前列表" aria-pressed="${allChecked}">${allChecked ? '✓' : ''}</button></th>`;
  const headCols = `${cbHead}${cols.map((k) => thHtml(k, prof)).join('')}`;

  setHtml(el, `
    <table class="crm-table${prof === 'item' ? ' is-item-mode' : ''}" style="min-width:${totalW}px;width:100%">
      ${colgroup}
      <thead><tr>${headCols}</tr></thead>
      <tbody>${bodyRows.join('')}</tbody>
    </table>`);
}

document.addEventListener('click', (ev) => {
  if (state.menu && !ev.target.closest('.menu-wrap') && !ev.target.closest('[data-act="menu"]')) {
    closeCtxMenu();
    renderProjectList();
  }
  if (state.colMenu && !ev.target.closest('#crm-col-menu') && !ev.target.closest('[data-act="col-menu"]')) {
    closeColMenu();
  }
}, true);

document.addEventListener('keydown', (ev) => {
  if (ev.key === 'Escape') {
    if (state.menu) { closeCtxMenu(); renderProjectList(); }
    if (state.colMenu) { closeColMenu(); }
  }
}, true);

on({
  st: (el) => { closeCtxMenu(); closeColMenu(); state.status = el.dataset.v; renderProjectsTab(); },
  'col-menu': (el) => {
    if (state.colMenu) closeColMenu();
    else openColMenu(el);
  },
  'col-toggle': (el) => {
    const k = el.dataset.k;
    if (!COL_DEFS[k] || COL_DEFS[k].locked) return;
    const prof = currentProfile();
    const cfg = getProfileConfig(prof);
    if (cfg.cols.includes(k)) cfg.cols = cfg.cols.filter((x) => x !== k);
    else {
      // 新加的列放在「会话」操作列前面，体验更顺手
      const sessIdx = cfg.cols.indexOf('recent');
      if (sessIdx >= 0) cfg.cols.splice(sessIdx, 0, k);
      else cfg.cols.push(k);
    }
    saveProfileConfig(prof, cfg);
    renderProjectList();
    refreshColMenu();
  },
  'col-move': (el) => {
    const k = el.dataset.k;
    const dir = Number(el.dataset.dir);
    const prof = currentProfile();
    const cfg = getProfileConfig(prof);
    const idx = cfg.cols.indexOf(k);
    const to = idx + dir;
    if (idx <= 0 || to <= 0 || to >= cfg.cols.length) return;
    const tmp = cfg.cols[idx];
    cfg.cols[idx] = cfg.cols[to];
    cfg.cols[to] = tmp;
    saveProfileConfig(prof, cfg);
    renderProjectList();
    refreshColMenu();
  },
  'col-reset': () => {
    const prof = currentProfile();
    saveProfileConfig(prof, null);
    renderProjectList();
    refreshColMenu();
    toast(`已恢复「${PROFILE_META[prof].label}」默认列与宽度`, 1800);
  },
  'row-sel': (el) => {
    const id = el.dataset.id;
    const s = selectedSet();
    if (s.has(id)) s.delete(id); else s.add(id);
    renderProjectList();
  },
  'row-sel-all': () => {
    const list = sortProjects(filtered());
    const s = selectedSet();
    const allChecked = list.length > 0 && list.every((p) => s.has(p.id));
    if (allChecked) list.forEach((p) => s.delete(p.id));
    else list.forEach((p) => s.add(p.id));
    renderProjectList();
  },
  'proj-qf': (el) => {
    closeCtxMenu();
    state.projQuick = state.projQuick === el.dataset.v ? 'all' : el.dataset.v;
    renderProjectsTab();
  },
  'proj-sort-col': (el) => {
    closeCtxMenu();
    const k = el.dataset.k;
    const { key, dir } = sortState();
    if (key === k) state.projSortDir = dir === 'asc' ? 'desc' : 'asc';
    else {
      state.projSort = k;
      state.projSortDir = ['recent', 'items', 'updated'].includes(k) ? 'desc' : 'asc';
    }
    const sel = $('proj-sort');
    if (sel && [...sel.options].some((o) => o.value === state.projSort)) sel.value = state.projSort;
    renderProjectList();
  },
  toggle: (el) => {
    const id = el.dataset.id;
    if (state.open.has(id)) state.open.delete(id); else state.open.add(id);
    renderProjectList();
  },
  menu: (el) => {
    const id = el.dataset.id;
    if (state.menu === id) {
      closeCtxMenu();
      renderProjectList();
      return;
    }
    openCtxMenu(id, el);
    document.querySelectorAll('.crm-row.menu-on').forEach((r) => r.classList.remove('menu-on'));
    document.querySelector(`.crm-row[data-id="${CSS.escape(id)}"]`)?.classList.add('menu-on');
  },
  'set-status': async (el) => {
    closeCtxMenu();
    try {
      const r = await call('project_update', { project: el.dataset.id, status: el.dataset.v });
      toast(`已改为「${r.project.status_label}」`);
      await refresh({ force: true });
    } catch (e) { toastErr(e); renderProjectList(); }
  },
  'clear-search': () => {
    closeCtxMenu();
    state.query = '';
    state.projQuick = 'all';
    renderProjectsTab();
  },
  ask: (el) => {
    closeCtxMenu();
    const p = findProject(el.dataset.id) || state.created?.project;
    if (!p) return;
    askAI(`接下来处理项目「${p.name}」（${p.category_label}·${p.status_label}，id=${p.id}，目录：${p.root}）。请先用 project_info 了解现状，然后问我要做什么。`);
  },
  'copy-path': (el) => { closeCtxMenu(); renderProjectList(); const p = findProject(el.dataset.id); if (p) copy(p.root, '已复制项目路径'); },
  'copy-text': (el) => copy(el.dataset.text),
  'clear-run': async (el) => {
    closeCtxMenu();
    try { await call('running_clear', { project: el.dataset.id }); await refresh(); } catch (e) { toastErr(e); }
  },
});

onChange({
  'proj-sort': (el) => {
    closeCtxMenu();
    state.projSort = el.value;
    state.projSortDir = ['recent', 'items', 'updated'].includes(el.value) ? 'desc' : 'asc';
    renderProjectList();
  },
});
