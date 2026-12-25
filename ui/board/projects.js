// 分类页「项目」页签：对标 Twenty CRM RecordTable。
// 单行紧凑工具栏（分类页签 + 搜索 + 状态筛选 + 快捷胶囊 + 排序 + 计数），
// 吸顶可排序表头（1px 细竖分隔）、40px 精准行高、左侧固定首列（案名 + 极简状态小圆点，无粗竖条、无底部进度线）、
// 等宽案号列、微底色期限/地位胶囊、悬停时右侧渐隐浮现轻操作按钮（静止态零视觉噪音）。

import {
  $, CAT_LABEL, CAT_ORDER, ICON, RUN_LABEL, STATUS_LABEL, askAI, call, catKey, copy, esc, findProject, hasItems, norm,
  on, onChange, seg, setHtml, state, timeAgo, toast, toastErr,
} from './core.js';
import { catStats } from './home.js';
import { isScheduleDeadline } from './deadlines.js';
import { refresh } from './nav.js';
import './preservation.js';

export function catHead() {
  const s = catStats(state.cat);
  return seg([['projects', '案卷', s.total], ['intake', '归集', s.pending]], state.catTab, 'cat-tab', 'sm cat-tabs');
}

const SORT_OPTS = [
  ['deadline', '按临近期限'],
  ['recent', '按最近会话'],
  ['name', '按案名'],
  ['client', '按客户'],
  ['case_number', '按案号'],
  ['items', '按事项数'],
];

function quickFilter() {
  return state.projQuick || 'all';
}

function sortState() {
  if (!state.projSort) state.projSort = 'deadline';
  if (!state.projSortDir) state.projSortDir = state.projSort === 'recent' || state.projSort === 'items' ? 'desc' : 'asc';
  return { key: state.projSort, dir: state.projSortDir };
}

export function renderProjectsTab() {
  const ph = hasItems(state.cat) ? '搜索案名、客户、事项或类别…' : '搜索案名、客户、案号、案由或对方…';
  const { key: sortVal } = sortState();
  const qf = quickFilter();
  const itemMode = hasItems(state.cat);
  const visibleSortOpts = SORT_OPTS.filter(([k]) => (itemMode ? k !== 'case_number' : k !== 'items'));
  const changed = setHtml($('view'), `
    <div class="crm-page">
      <div class="crm-toolbar">
        <div class="crm-toolbar-l">
          ${catHead()}
          <div class="crm-search">
            ${ICON.search}
            <input id="q" placeholder="${ph}" value="${esc(state.query)}" autocomplete="off" spellcheck="false" />
            ${state.query ? '<button class="crm-q-clear" data-act="clear-search" title="清空搜索">×</button>' : ''}
          </div>
          <div class="crm-qfilters">
            <button class="crm-qpill${qf === 'soon' ? ' on' : ''}" data-act="proj-qf" data-v="soon" title="只看 15 日内或已逾期期限">临近期限</button>
            <button class="crm-qpill${qf === 'active-ai' ? ' on' : ''}" data-act="proj-qf" data-v="active-ai" title="只看运行中或待查看">运行/待看</button>
          </div>
        </div>
        <div class="crm-toolbar-r">
          ${seg([['open', '未结'], ['closed', '结案'], ['all', '全部']], state.status === 'active' ? 'open' : state.status, 'st', 'sm')}
          <select id="proj-sort" class="crm-sort" data-act="proj-sort" aria-label="排序方式">
            ${visibleSortOpts.map(([k, l]) => `<option value="${k}"${sortVal === k ? ' selected' : ''}>${l}</option>`).join('')}
          </select>
          <span class="crm-view-count tabular" id="crm-count"></span>
        </div>
      </div>
      <div id="plist" class="crm-table-wrap"></div>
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

function nextDlOf(p) {
  return p.next_deadline && isScheduleDeadline(p.category, p.next_deadline) ? p.next_deadline : null;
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
      const hitProj = [p.name, p.client, p.cause, p.case_number, p.court, ...(p.opponents || [])].some((v) => norm(v).includes(q));
      if (!hitProj && !matchedItems(p, q).length) return false;
    }
    return true;
  });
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

/** 极简状态小圆点（首列唯一状态信号，无粗竖条、无底部进度线）。 */
function statusDotHtml(p) {
  if (p.running) return `<i class="crm-sdot run" title="AI 正在处理${since(p.running_since) ? `（${since(p.running_since)}）` : ''}"></i>`;
  if (p.unread) return '<i class="crm-sdot unread" title="有已完成待查看的会话"></i>';
  if (p.status === 'paused') return '<i class="crm-sdot paused" title="暂停"></i>';
  if (p.status === 'closed') return '<i class="crm-sdot closed" title="结案"></i>';
  return `<i class="crm-sdot active" style="--dot-c:var(--cat-${catKey(p.category)})" title="在办"></i>`;
}

/** 临近期限单元格：微底色胶囊仅用于 ≤15 天或逾期/保全预警，远期静默展示日期。 */
function deadlineCell(p) {
  const dl = nextDlOf(p);
  const ps = p.preservation;
  if (!dl) {
    if (ps?.alert) {
      return `<button class="crm-pill tone-red" data-act="pres-dl" data-id="${esc(p.id)}" title="已申请财产保全，未登记查封/冻结期限">保全待登</button>`;
    }
    return '<span class="crm-dash">—</span>';
  }
  const d = dl.days_left;
  const shortTitle = dl.title.length > 9 ? `${dl.title.slice(0, 9)}…` : dl.title;
  const tip = `${dl.title} · ${dl.date}${dl.verified ? '' : '（待核对）'}`;
  if (d !== null && d !== undefined && d <= 7) {
    const tone = d <= 3 ? 'red' : 'orange';
    const when = d < 0 ? `逾期${-d}天` : d === 0 ? '今天' : `${d}天后`;
    return `<span class="crm-pill tone-${tone} tabular" title="${esc(tip)}"><span class="crm-pill-t">${esc(when)} · ${esc(shortTitle)}</span></span>`;
  }
  if (d !== null && d !== undefined && d <= 15) {
    return `<span class="crm-pill tone-yellow tabular" title="${esc(tip)}"><span class="crm-pill-t">${d}天后 · ${esc(shortTitle)}</span></span>`;
  }
  return `<span class="crm-dl-muted tabular" title="${esc(tip)}">${esc(dl.date || '')}</span>`;
}

/** 我方地位微胶囊（Twenty Tag 风格：20px 高、4px 圆角、克制低饱和底色）。 */
function roleCell(p) {
  if (!p.role || p.role === 'unknown') return '<span class="crm-dash">—</span>';
  const r = String(p.role);
  const tone = /原告|申请人|上诉人|申请执行人|再审申请人/.test(r) ? 'plaintiff'
    : /被告|被申请人|被上诉人|被执行人/.test(r) ? 'defendant' : 'neutral';
  return `<span class="crm-role tone-${tone}" title="我方${esc(r)}">${esc(r)}</span>`;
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

function rowHtml(p, itemMode) {
  const menuOpen = state.menu === p.id;
  const lastSess = p.sessions?.[0];
  const lastAt = lastSess?.updated_at ? timeAgo(lastSess.updated_at) : '—';
  const stageTag = p.category === 'litigation' && p.stage && p.stage !== 'unknown'
    ? `<span class="crm-stage">${esc(p.stage)}</span>` : '';
  const hitItems = matchedItems(p, norm(state.query));
  const itemCount = p.items?.length ?? p.item_count ?? 0;
  const colSpan = itemMode ? 6 : 7;

  const mainRow = `
    <tr class="crm-row item ${p.status}${p.running ? ' is-running' : ''}${p.unread ? ' is-unread' : ''}${menuOpen ? ' menu-on' : ''}" data-id="${esc(p.id)}" data-act="focus-proj">
      <td class="crm-c-name sticky-col">
        <div class="crm-name-cell">
          ${statusDotHtml(p)}
          <span class="crm-name title" data-act="focus-proj" data-id="${esc(p.id)}" title="${esc(p.name)}">${esc(p.name)}</span>
          ${stageTag}
          ${p.status !== 'active' && !p.running && !p.unread ? `<span class="crm-st-tag">${esc(p.status_label)}</span>` : ''}
        </div>
      </td>
      <td class="crm-c-client" title="${esc(p.client || '')}">${p.client ? `<span class="crm-clip">${esc(p.client)}</span>` : '<span class="crm-dash">—</span>'}</td>
      ${itemMode
        ? `<td class="crm-c-items tabular"><span class="crm-cnt-pill">${itemCount}</span></td>
           <td class="crm-c-cause" title="${esc(p.cause || '')}">${p.cause ? `<span class="crm-clip">${esc(p.cause)}</span>` : '<span class="crm-dash">—</span>'}</td>`
        : `<td class="crm-c-role">${roleCell(p)}</td>
           <td class="crm-c-caseno" title="${esc(p.case_number || '')}">${p.case_number ? `<span class="crm-mono tabular">${esc(p.case_number)}</span>` : '<span class="crm-dash">—</span>'}</td>
           <td class="crm-c-cause" title="${esc(p.cause || '')}">${p.cause ? `<span class="crm-clip">${esc(p.cause)}</span>` : '<span class="crm-dash">—</span>'}</td>`}
      <td class="crm-c-dl">${deadlineCell(p)}</td>
      <td class="crm-c-sess tabular">
        <span class="${lastSess?.updated_at ? 'crm-time' : 'crm-dash'}">${esc(lastAt)}</span>
        <div class="crm-row-acts">
          <button class="crm-act-btn" data-act="dl-open" data-id="${esc(p.id)}" title="管理期限">期限</button>
          <button class="crm-act-btn crm-act-icon menu-wrap" data-act="menu" data-id="${esc(p.id)}" title="更多操作" aria-haspopup="menu" aria-expanded="${menuOpen}">${ICON.more}</button>
        </div>
      </td>
    </tr>`;

  if (!hitItems.length) return mainRow;
  return `${mainRow}<tr class="crm-hit-row"><td colspan="${colSpan}"><div class="crm-hit-items">
    <span class="crm-hit-label">命中事项</span>
    ${hitItems.slice(0, 5).map((it) => `<button class="crm-hit-chip" data-act="go-item" data-id="${esc(p.id)}" data-rel="${esc(it.rel)}">${esc(it.cat)} · ${esc(it.label)}</button>`).join('')}
  </div></td></tr>`;
}

const STATUS_RANK = (p) => (p.running ? 0 : p.unread ? 1 : ({ active: 2, paused: 3, closed: 4 })[p.status] ?? 5);

function sortProjects(list) {
  const { key: mode, dir } = sortState();
  const sign = dir === 'desc' ? -1 : 1;
  return list.slice().sort((a, b) => {
    const sr = STATUS_RANK(a) - STATUS_RANK(b);
    if (sr !== 0) return sr;
    let cmp = 0;
    if (mode === 'name') cmp = String(a.name || '').localeCompare(String(b.name || ''), 'zh');
    else if (mode === 'client') cmp = String(a.client || '').localeCompare(String(b.client || ''), 'zh');
    else if (mode === 'case_number') cmp = String(a.case_number || '').localeCompare(String(b.case_number || ''), 'zh');
    else if (mode === 'cause') cmp = String(a.cause || '').localeCompare(String(b.cause || ''), 'zh');
    else if (mode === 'items') cmp = (a.items?.length ?? a.item_count ?? 0) - (b.items?.length ?? b.item_count ?? 0);
    else if (mode === 'recent') {
      const ta = Number(a.sessions?.[0]?.updated_at) || 0;
      const tb = Number(b.sessions?.[0]?.updated_at) || 0;
      cmp = ta - tb;
    } else {
      // deadline（默认）：临近/逾期优先，未设期限排最后
      const da = nextDlOf(a)?.days_left ?? (a.preservation?.alert ? -999 : 9999);
      const db = nextDlOf(b)?.days_left ?? (b.preservation?.alert ? -999 : 9999);
      cmp = da - db;
    }
    if (cmp !== 0) return cmp * sign;
    const ta = Number(a.sessions?.[0]?.updated_at) || 0;
    const tb = Number(b.sessions?.[0]?.updated_at) || 0;
    return tb - ta || String(a.name || '').localeCompare(String(b.name || ''), 'zh');
  });
}

function thHtml(label, { cls = '', sortKey = '', sticky = false } = {}) {
  const { key, dir } = sortState();
  const active = sortKey && key === sortKey;
  const icon = active ? (dir === 'asc' ? ICON.sortAsc : ICON.sortDesc) : (sortKey ? ICON.sortNone : '');
  const classes = [cls, sticky && 'sticky-col', sortKey && 'is-sortable', active && 'is-sorted'].filter(Boolean).join(' ');
  return sortKey
    ? `<th class="${classes}" data-act="proj-sort-col" data-k="${sortKey}" title="点击按${label}排序"><span class="th-in"><span>${label}</span><span class="th-ico">${icon}</span></span></th>`
    : `<th class="${classes}"><span class="th-in"><span>${label}</span></span></th>`;
}

export function renderProjectList() {
  const el = $('plist');
  if (!el) return;
  const list = sortProjects(filtered());
  const cntEl = $('crm-count');
  if (cntEl) cntEl.textContent = `${list.length} 案`;
  if (!list.length) {
    setHtml(el, `<div class="crm-empty">${state.data?.projects?.length
      ? `没有匹配的案卷${state.query || quickFilter() !== 'all' ? ' · <button class="btn xs ghost" data-act="clear-search">重置筛选</button>' : ''}`
      : '还没有案卷，点击右上角「＋ 新建项目」开始建卷'}</div>`);
    return;
  }
  const itemMode = hasItems(state.cat);
  const colSpan = itemMode ? 6 : 7;
  const cats = state.cat === 'all' ? CAT_ORDER : [state.cat];
  const bodyRows = [];
  for (const k of cats) {
    const items = list.filter((p) => catKey(p.category) === k);
    if (!items.length) continue;
    if (state.cat === 'all') {
      bodyRows.push(`<tr class="crm-group-row"><td colspan="${colSpan}"><span class="cat-dot" style="background:var(--cat-${k})"></span><b>${CAT_LABEL[k]}</b><span class="crm-group-n tabular">${items.length}</span></td></tr>`);
    }
    bodyRows.push(items.map((p) => rowHtml(p, itemMode)).join(''));
  }

  const headCols = itemMode
    ? `${thHtml('案名 / 客户单位', { cls: 'col-name', sortKey: 'name', sticky: true })}
       ${thHtml('客户', { cls: 'col-client', sortKey: 'client' })}
       ${thHtml('事项数', { cls: 'col-items num', sortKey: 'items' })}
       ${thHtml('服务内容', { cls: 'col-cause', sortKey: 'cause' })}
       ${thHtml('临近期限', { cls: 'col-dl', sortKey: 'deadline' })}
       ${thHtml('最近会话', { cls: 'col-sess num', sortKey: 'recent' })}`
    : `${thHtml('案名', { cls: 'col-name', sortKey: 'name', sticky: true })}
       ${thHtml('客户', { cls: 'col-client', sortKey: 'client' })}
       ${thHtml('我方地位', { cls: 'col-role' })}
       ${thHtml('案号', { cls: 'col-caseno', sortKey: 'case_number' })}
       ${thHtml('案由', { cls: 'col-cause', sortKey: 'cause' })}
       ${thHtml('临近期限', { cls: 'col-dl', sortKey: 'deadline' })}
       ${thHtml('最近会话', { cls: 'col-sess num', sortKey: 'recent' })}`;

  setHtml(el, `
    <table class="crm-table${itemMode ? ' is-item-mode' : ''}">
      <thead><tr>${headCols}</tr></thead>
      <tbody>${bodyRows.join('')}</tbody>
    </table>`);
}

document.addEventListener('click', (ev) => {
  if (state.menu && !ev.target.closest('.menu-wrap') && !ev.target.closest('[data-act="menu"]')) {
    closeCtxMenu();
    renderProjectList();
  }
}, true);

document.addEventListener('keydown', (ev) => {
  if (ev.key === 'Escape' && state.menu) {
    closeCtxMenu();
    renderProjectList();
  }
}, true);

on({
  st: (el) => { closeCtxMenu(); state.status = el.dataset.v; renderProjectsTab(); },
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
      state.projSortDir = k === 'recent' || k === 'items' ? 'desc' : 'asc';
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
    state.projSortDir = el.value === 'recent' || el.value === 'items' ? 'desc' : 'asc';
    renderProjectList();
  },
});
