// 分类页「项目」页签：搜索 + 状态筛选 + 项目卡列表（卡片展开看会话、「⋯」菜单）。

// ---------------------------------------------------------------- 分类页（项目 | 文件归集）

import {
  $, CAT_ICON, ICON, CAT_LABEL, CAT_ORDER, IN_DRAWER, RUN_LABEL, STATUS_LABEL, askAI, call, catKey, copy, esc, findProject, hasItems, norm,
  on, seg, setHtml, state, timeAgo, toast, toastErr,
} from './core.js';
import { catStats } from './home.js';
import { refresh } from './nav.js';
import './preservation.js'; // 注册 pres-* 动作（卡片行上的按钮）

export function catHead() {
  const s = catStats(state.cat);
  return `<div class="cat-head">
    ${seg([['projects', '项目', s.total], ['intake', '文件归集', s.pending]], state.catTab, 'cat-tab', 'fill cat-tabs')}
  </div>`;
}

export function renderProjectsTab() {
  // 经 setHtml 写（缓存契约见上）；内容没变时跳过重绘，#q 与其监听器原样保留
  const changed = setHtml($('view'), `
    ${catHead()}
    <div class="list-tools">
    <div class="search"><svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>
      <input id="q" placeholder="搜索 项目 / 案由 / 案号 / 对方当事人" value="${esc(state.query)}" /></div>
    <div class="toolbar">${seg([['open', '未结'], ['closed', '结案'], ['all', '全部']], state.status === 'active' ? 'open' : state.status, 'st', 'sm')}</div>
    </div>
    <div id="plist"></div>`);
  if (changed) {
    $('q').addEventListener('input', (e) => {
      state.query = e.target.value;
      renderProjectList();
    });
  }
  renderProjectList();
}

export function filtered() {
  const q = norm(state.query);
  return (state.data?.projects || []).filter((p) => {
    if (state.cat !== 'all' && p.category !== state.cat) return false;
    if (state.status === 'open' && p.status === 'closed' && !p.running && !p.unread) return false;
    if (state.status === 'active' && p.status !== 'active') return false;
    if (state.status === 'closed' && p.status !== 'closed') return false;
    if (q && ![p.name, p.client, p.cause, p.case_number, p.court, ...(p.opponents || [])].some((v) => norm(v).includes(q))) return false;
    return true;
  });
}

function urgency(d) {
  if (d === null || d === undefined) return '';
  return d <= 3 ? 'error' : d <= 7 ? 'warn' : '';
}

function deadlineText(dl) {
  if (!dl) return '';
  const d = dl.days_left;
  const when = d < 0 ? `逾期 ${-d} 天` : d === 0 ? '今天' : `${d} 天`;
  return `<span class="grade-${d < 0 ? 'overdue' : d <= 3 ? 'red' : d <= 7 ? 'orange' : d <= 15 ? 'yellow' : 'normal'}" title="${esc(dl.title)} ${esc(dl.date)}${dl.verified ? '' : '（待核对）'}">${esc(dl.title)} · ${when}</span>`;
}

function since(iso) {
  const ms = Date.now() - Date.parse(iso);
  if (!Number.isFinite(ms) || ms < 0) return '';
  const m = Math.floor(ms / 60000);
  return m < 1 ? '刚刚' : m < 60 ? `${m} 分钟` : `${Math.floor(m / 60)} 小时`;
}

/** 项目一句话信息：客户 · 我方地位 · 案由 · 案号（卡片与沉浸页共用）。 */
export function projMeta(p) {
  return [p.client, p.role && p.role !== 'unknown' && `我方${p.role}`, p.cause, p.case_number].filter(Boolean);
}

/** 项目状态徽标：运行中 / 待查看 / 在办·暂停·结案（卡片与沉浸页共用；runLabel 可换成带悬停说明的版本）。 */
export function stateBadge(p, runLabel = RUN_LABEL) {
  return p.running ? runLabel
    : p.unread ? '<span class="ok-label">待查看</span>'
      : `<span class="st ${p.status}">${esc(p.status_label)}</span>`;
}

/** 当前程序文案「诉讼 · 一审」（阶段 unknown 不显示；都没有时为空串）。 */
export function procText(p) {
  return [p.procedure_kind, p.stage !== 'unknown' ? p.stage : ''].filter(Boolean).join(' · ');
}

/** 历经阶段文案：推断出来的（存量案只登了当前阶段）加「推断」标记，提示去「程序」核对补录。 */
export function histText(p) {
  const h = p.procedure_history || [];
  if (!h.length) return '';
  return `历经 ${h.join(' → ')}${p.procedure_history_implied ? '（推断）' : ''}`;
}
/** 诉讼案要不要显示「程序」行：有程序类型、阶段或历经阶段任一。 */
export const hasProc = (p) => p.category === 'litigation' && !!(p.procedure_kind || (p.stage && p.stage !== 'unknown') || p.procedure_history?.length);

/** 项目卡上的保全提示（紧凑一行；完整说明在项目页）。 */
function presLine(p) {
  const ps = p.preservation;
  const id = esc(p.id);
  if (ps?.alert) return `<div class="meta2 pres-line risk">已申请保全，未登记查封/冻结期限<button class="chip-btn" data-act="pres-dl" data-id="${id}">登记</button><button class="chip-btn" data-act="pres-ai" data-id="${id}">让 AI 读裁定</button></div>`;
  if (ps?.prompt) return `<div class="meta2 pres-line">是否已申请财产保全？<button class="chip-btn" data-act="pres-set" data-id="${id}" data-v="applied">已申请</button><button class="chip-btn" data-act="pres-set" data-id="${id}" data-v="not_applied">未申请</button></div>`;
  return '';
}

function card(p) {
  const open = state.open.has(p.id);
  const metaBits = projMeta(p);
  // 最近一次会话时间（0.4.24：判断哪个案子最近工作过——sessions 按 updated_at 倒序，取第一条）
  const lastSess = p.sessions?.[0];
  if (lastSess?.updated_at) metaBits.push(`会话 ${timeAgo(lastSess.updated_at)}`);
  const dot = p.running ? 'running' : p.unread ? 'ok' : urgency(p.next_deadline?.days_left);
  const right = stateBadge(p, `<span class="run-label" title="AI 正在处理（${since(p.running_since)}）"><span class="cds-shimmer-text">运行中</span></span>`);
  // 案件下的会话（=这个案件的「事项」形态）：chip 点击切换；抽屉里还能直接新开。
  //  运行中的 chip 行首带转圈点（0.4.24：会话状态在卡片上直接可见）
  const sessChips = (p.sessions || []).slice(0, 5).map((s) => {
    const t = s.title.length > 22 ? `${s.title.slice(0, 22)}…` : s.title;
    return `<button class="sess-chip" data-act="sess-open" data-id="${esc(p.id)}" data-task="${esc(s.task_id)}" data-root="${esc(p.root)}" title="${esc(s.title)}${s.running ? '（运行中）' : ''}">${s.running ? '<span class="status-dot" data-kind="running" style="flex:none"></span>' : ''}<span class="t">${esc(t)}</span></button>`;
  }).join('');
  const menuOpen = state.menu === p.id;
  const menu = menuOpen ? `<div class="menu" role="menu">
      ${Object.entries(STATUS_LABEL).filter(([k]) => k !== p.status).map(([k, l]) => `<button role="menuitem" data-act="set-status" data-id="${esc(p.id)}" data-v="${k}">设为${l}</button>`).join('')}
      ${p.running || p.unread ? `<button role="menuitem" data-act="clear-run" data-id="${esc(p.id)}" title="对话已结束却还显示「运行中」时，点这里清除">清除运行标记</button>` : ''}
      <hr/>
      <button role="menuitem" data-act="edit" data-id="${esc(p.id)}">编辑信息</button>
      <button role="menuitem" data-act="copy-path" data-id="${esc(p.id)}">复制路径</button>
      <hr/>
      <button role="menuitem" class="danger" data-act="del" data-id="${esc(p.id)}" title="整卷移入回收站（可恢复）">删除…</button>
    </div>` : '';
  // 期限紧迫度条：下一期限剩余天数 → 宽度（30 天满格衰减）与色阶（真实数据）
  const dlv = p.next_deadline?.days_left;
  const bar = dlv !== null && dlv !== undefined
    ? `<div class="atlas-bar tone-${dlv < 0 ? 'red' : dlv <= 3 ? 'red' : dlv <= 7 ? 'orange' : dlv <= 15 ? 'yellow' : 'normal'}"><i style="width:${dlv < 0 ? 100 : Math.round(Math.max(6, 100 - (Math.min(30, dlv) / 30) * 94))}%"></i></div>`
    : '<div class="atlas-bar tone-none"><i style="width:0"></i></div>'; // 无期限也占位：卡片结构一致、同排等高
  return `
  <div class="item ${p.status} ${p.running ? 'running' : ''} ${p.unread ? 'unread' : ''} ${open ? 'open' : ''} ${menuOpen ? 'menu-on' : ''}" style="--catc:var(--cat-${catKey(p.category)})" data-id="${esc(p.id)}">
    <div class="head" data-act="toggle" data-id="${esc(p.id)}" role="button" tabindex="0">
      <span class="m-ico" style="--tc:var(--cat-${catKey(p.category)})">${CAT_ICON[catKey(p.category)]}</span>
      <span class="status-dot" ${dot ? `data-kind="${dot}"` : ''}></span>
      <div class="body">
        <div class="title" title="${esc(p.name)}" data-act="focus-proj" data-id="${esc(p.id)}" style="cursor:pointer">${esc(p.name)}</div>
        ${metaBits.length ? `<div class="meta">${esc(metaBits.join(' · '))}</div>` : ''}
        ${p.next_deadline ? `<div class="meta2 dl-line">${deadlineText(p.next_deadline)}</div>` : '<div class="meta2 dl-line none">暂无待办期限</div>'}
        ${presLine(p)}
        ${open && hasProc(p) ? `<div class="meta2"><span class="muted">程序</span>${esc(procText(p) || '—')}${histText(p) ? `<span class="muted" title="历经阶段（括号内为该阶段我方地位）">${esc(histText(p))}</span>` : ''}</div>` : ''}
      </div>
      <div class="right">${right}<button class="btn xs outline" data-act="focus-proj" data-id="${esc(p.id)}">进入${ICON.chevron}</button><span class="caret" title="${open ? '收起' : '展开快捷操作'}">${ICON.chevron}</span></div>
    </div>
    <div class="actions">
      ${p.category === 'litigation' ? `<button class="btn xs outline" data-act="proc-open" data-id="${esc(p.id)}">程序</button>` : ''}
      <button class="btn xs outline" data-act="dl-open" data-id="${esc(p.id)}">期限${p.deadlines?.length ? `<span class="n">${p.deadlines.length}</span>` : ''}</button>
      ${hasItems(p.category) ? `<button class="btn xs ghost" data-act="item-new" data-id="${esc(p.id)}">新建事项</button>` : ''}
      <button class="btn xs ghost" data-act="ask" data-id="${esc(p.id)}">交给 AI</button>
      <span class="menu-wrap"><button class="icon-btn xs" data-act="menu" data-id="${esc(p.id)}" title="更多" aria-haspopup="menu" aria-expanded="${menuOpen}">⋯</button>${menu}</span>
    </div>
    ${bar}
    ${open && (sessChips || IN_DRAWER) ? `<div class="sub sess-row">${sessChips}${IN_DRAWER ? `<button class="sess-chip add" data-act="sess-new" data-id="${esc(p.id)}" data-root="${esc(p.root)}" title="在此案件下开新会话">＋ 新会话</button>` : ''}</div>` : ''}
  </div>`;
}

const RANK = (p) => (p.running ? 0 : p.unread ? 1 : ({ active: 2, paused: 3, closed: 4 })[p.status] ?? 5);

export function renderProjectList() {
  const el = $('plist');
  if (!el) return;
  const list = filtered().slice().sort((a, b) => RANK(a) - RANK(b));
  if (!list.length) {
    setHtml(el, `<div class="empty">${state.data?.projects?.length
      ? `没有匹配的项目${state.query ? ' · <button class="btn xs ghost" data-act="clear-search">清空搜索</button>' : ''}`
      : '还没有项目，去「新建项目」建一个吧'}</div>`);
    return;
  }
  // 四类并列：诉讼 / 顾问 / 专项 / 其他；单类筛选时不再分区
  const cats = state.cat === 'all' ? CAT_ORDER : [state.cat];
  const html = [];
  for (const k of cats) {
    const items = list.filter((p) => catKey(p.category) === k);
    if (!items.length) continue; // 空分类不占位（分类计数在上方筛选胶囊里）
    if (state.cat === 'all') {
      const run = items.filter((p) => p.running).length;
      const unread = items.filter((p) => p.unread).length;
      html.push(`<div class="section"><span class="cat-dot" style="background:var(--cat-${k})"></span><span class="section-name">${CAT_LABEL[k]}</span>
        <span class="section-stat">${run ? `<span class="status-dot" data-kind="running"></span>${run}` : ''}${unread ? `<span class="status-dot" data-kind="ok"></span>${unread}` : ''}</span>
        <span class="section-n">${items.length}</span></div>`);
    }
    html.push(items.map(card).join(''));
  }
  setHtml(el, html.join(''));
}

on({
  st: (el) => { state.status = el.dataset.v; renderProjectsTab(); },
  toggle: (el) => {
    const id = el.dataset.id;
    if (state.open.has(id)) state.open.delete(id); else state.open.add(id);
    renderProjectList();
  },
  menu: (el) => { state.menu = state.menu === el.dataset.id ? null : el.dataset.id; renderProjectList(); },
  'set-status': async (el) => {
    state.menu = null;
    try {
      const r = await call('project_update', { project: el.dataset.id, status: el.dataset.v });
      toast(`已改为「${r.project.status_label}」`);
      await refresh({ force: true });
    } catch (e) { toastErr(e); renderProjectList(); }
  },
  'clear-search': () => { state.query = ''; const q = $('q'); if (q) q.value = ''; renderProjectList(); },
  ask: (el) => {
    const p = findProject(el.dataset.id) || state.created?.project;
    if (!p) return;
    askAI(`接下来处理项目「${p.name}」（${p.category_label}·${p.status_label}，id=${p.id}，目录：${p.root}）。请先用 project_info 了解现状，然后问我要做什么。`);
  },
  'copy-path': (el) => { state.menu = null; renderProjectList(); const p = findProject(el.dataset.id); if (p) copy(p.root, '已复制项目路径'); },
  'copy-text': (el) => copy(el.dataset.text),
  'clear-run': async (el) => {
    state.menu = null;
    try { await call('running_clear', { project: el.dataset.id }); await refresh(); } catch (e) { toastErr(e); }
  },
});
