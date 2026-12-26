// 首页概览看板：对标 Plane / Linear 的分组任务工作台。
// 顶部指标带 + 嵌入晨报条 + 可折叠分组任务行（运行中 / 临近期限 / 待归集 / 待定稿 / 待开展）+ 右侧日程面板 + 底部精简额度条。

import {
  $, CAT_ICON, CAT_LABEL, CAT_ORDER, ICON, IN_DRAWER, RUN_LABEL, WEEK, animateIfChanged, catKey, cnDate, consumeNext, esc, findProject, nextMemory, on, parseYmd, prefs, setHtml,
  state, timeAgo, todayStr, toInject, toast, ymd,
} from './core.js';
import { allDeadlines, daysLabel, dlDone, dlTone, feishuSyncBadgeHtml, isScheduleDeadline } from './deadlines.js';
import { digestAfterRender, digestStripHtml } from './digest.js';
import { mailRecs, openDraftModal, openMailModal, openReplyModal } from './mail.js';
import { modalHead, openModal, setModalBody } from './modal.js';
import { go, itemLabel, render } from './nav.js';
import { openPrepRun, prepRecs } from './prep.js';
import { quotaCardHtml } from './quota.js';

/** 首页「临近」口径（设置 → 期限与提醒，默认 7 天）。 */
const soonDays = () => [3, 7, 15].includes(Number(prefs().soonDays)) ? Number(prefs().soonDays) : 7;

export function catStats(k) {
  const ps = (state.data?.projects || []).filter((p) => catKey(p.category) === k);
  const dls = ps.flatMap((p) => (p.deadlines || []).filter((d) => isScheduleDeadline(p.category, d)))
    .filter((d) => !dlDone(d) && d.days_left !== null && d.days_left <= soonDays());
  return {
    total: ps.length,
    active: ps.filter((p) => p.status === 'active').length,
    closed: ps.filter((p) => p.status === 'closed').length,
    running: ps.filter((p) => p.running).length,
    unread: ps.filter((p) => p.unread && !p.running).length,
    pending: state.data?.staging_pending?.[k] || 0,
    soon: dls.length,
  };
}

/** 正在处理：仅运行中与待查看；已完成且已查看的会话不占位。 */
function currentWork() {
  const rows = [];
  for (const p of (state.data?.projects || []).filter((x) => x.status !== 'closed')) {
    const unread = new Set(p.unread_sessions || []);
    let hasRunning = false;
    let hasUnread = false;
    for (const s of p.sessions || []) {
      const isUnread = unread.has(s.task_id);
      if (!s.running && !isUnread) continue;
      hasRunning ||= !!s.running;
      hasUnread ||= isUnread;
      rows.push({ p, session: s, running: !!s.running, unread: isUnread, updated: Number(s.updated_at) || 0 });
    }
    if (p.running && !hasRunning) rows.push({ p, session: null, running: true, unread: false, updated: 0 });
    else if (p.unread && !hasUnread) rows.push({ p, session: null, running: false, unread: true, updated: 0 });
  }
  return rows.sort((a, b) => Number(b.running) - Number(a.running) || Number(b.unread) - Number(a.unread) || b.updated - a.updated);
}

/** 待办推荐信号：新建/归集/期限/收件/前置工作。 */
function recommendations(openDeadlines) {
  const d = state.data;
  const projects = (d.projects || []).filter((p) => p.status !== 'closed');
  const rows = [];
  const add = (x) => rows.push({ score: 0, at: '', ...x });
  for (const m of nextMemory()) {
    const p = projects.find((x) => x.id === m.pid);
    if (!p) continue;
    const reason = m.kind === 'create' ? '新建项目，待开始'
      : m.kind === 'item' ? '新建事项，待处理'
        : m.kind === 'court' ? `刚收到法院送达 ${m.count || 1} 份${m.dest ? `（${m.dest}）` : ''}，已自动归入`
          : `刚归集 ${m.count || 1} 件${m.dest ? `到 ${m.dest}` : ''}`;
    add({
      p, rel: m.rel || '', kind: 'memory', score: 100, at: m.at, reason,
      name: m.rel ? itemLabel(m.rel) : p.name, action: m.rel ? '进入事项' : '进入项目',
    });
  }
  for (const p of projects) {
    const nearest = openDeadlines.filter((x) => x.pid === p.id).sort((a, b) => (a.days_left ?? 999) - (b.days_left ?? 999))[0];
    if (nearest && nearest.days_left !== null && nearest.days_left <= soonDays()) {
      add({
        p, kind: 'deadline', score: nearest.days_left < 0 ? 115 : nearest.days_left <= 3 ? 90 : 80,
        reason: `${nearest.title} · ${nearest.date}`, daysLeft: nearest.days_left, name: p.name, action: '查看', at: nearest.date,
      });
    }
  }
  for (const p of projects) {
    const ps = p.preservation;
    if (ps?.alert) add({ p, kind: 'deadline', score: 110, daysLeft: -1, reason: '已申请保全，未登记查封/冻结期限', name: p.name, action: '去登记' });
    else if (ps?.prompt) add({ p, kind: 'memory', score: 60, reason: '是否已申请财产保全？待确认', name: p.name, action: '去确认' });
  }
  for (const [cat, n] of Object.entries(d.staging_pending || {})) {
    if (n) add({ cat, kind: 'intake', score: 85, reason: `${n} 件材料待归集`, name: `${CAT_LABEL[cat] || '其他'}文件归集`, action: '去归集' });
  }
  for (const m of mailRecs()) add({ ...m, cat: m.kind === 'court' || m.reason.startsWith('法院送达') ? 'litigation' : 'counsel' });
  for (const r of prepRecs()) add(r);
  rows.sort((a, b) => b.score - a.score || String(a.at).localeCompare(String(b.at)) || String(a.name).localeCompare(String(b.name), 'zh'));
  const seen = new Set();
  const out = [];
  for (const r of rows) {
    const key = r.kind === 'intake' ? `cat:${r.cat}` : r.kind === 'prep' ? `prep:${r.prep}` : ['mail', 'reply', 'draft', 'court'].includes(r.kind) ? `mail:${r.mail}` : `${r.p.id}|${r.rel || ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(r);
  }
  return out;
}

const pad2 = (n) => String(n).padStart(2, '0');
const dayOf = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return d; };
export const TL_STYLES = ['axis', 'strip', 'cluster'];

function mailChip(ib) {
  const a = ib?.auto;
  const hm = (iso) => { const t = Date.parse(iso); return t ? timeAgo(t) : ''; };
  const failed = a?.last_auto && !['ok', 'running', 'busy'].includes(a.last_auto.status);
  const tip = [
    '收取邮箱新邮件与飞书 12368 短信',
    !a ? '' : !a.minutes ? '自动收取：已关' : !a.baseline ? '自动收取：先手动点一次后开始' : `自动收取：每 ${a.minutes} 分钟`,
    a?.last_fetch_at ? `上次收取：${hm(a.last_fetch_at)}` : '',
    failed ? `上次自动收取失败：${a.last_auto.error || a.last_auto.status}` : '',
  ].filter(Boolean).join('\n');
  return `<button class="btn xs outline ${failed ? 'is-warn' : ''}" data-act="mail-fetch" title="${esc(tip)}">${ICON.mail}收取${ib?.open ? ` <span class="btn-cnt tabular">${ib.open}</span>` : ''}</button>`;
}

function tlSelDay(future) {
  const days = new Set(future.map((x) => x.days_left));
  if (days.has(state.tlDay)) return state.tlDay;
  return future[0]?.days_left ?? null;
}

/** 紧凑 7 日日程条（今天起未来 7 天，与「7日临近」同口径；点选某日即联动筛选下方排期，再点恢复全部）。 */
function stripHtml(open = []) {
  const sel = Number.isInteger(state.tlFilterDay) ? state.tlFilterDay : null;
  const by = new Map();
  for (const x of open) {
    if (x.days_left === null || x.days_left < 0 || x.days_left > 6) continue;
    if (!by.has(x.days_left)) by.set(x.days_left, []);
    by.get(x.days_left).push(x);
  }
  const first = dayOf(0);
  const last = dayOf(6);
  const rangeLabel = first.getMonth() === last.getMonth()
    ? `${first.getFullYear()}年${first.getMonth() + 1}月`
    : `${first.getFullYear()}年${first.getMonth() + 1}月 – ${last.getMonth() + 1}月`;
  const cells = Array.from({ length: 7 }, (_, i) => {
    const d = dayOf(i);
    const l = by.get(i) || [];
    const wk = d.getDay() === 0 || d.getDay() === 6;
    const cls = ['tls-c', l.length && `has t-${dlTone(l[0])}`, i === sel && 'sel', i === 0 && 'today', wk && 'wk'].filter(Boolean).join(' ');
    const tip = l.length ? `${d.getMonth() + 1}月${d.getDate()}日 周${WEEK[d.getDay()]}：${l.map((x) => x.title).join('；')}（点击筛选）` : `${d.getMonth() + 1}月${d.getDate()}日 周${WEEK[d.getDay()]} · 无期限`;
    return `<button class="${cls}" ${l.length ? `data-act="tl-filter" data-d="${i}"` : 'tabindex="-1"'} title="${esc(tip)}">
      <span class="tls-w">${WEEK[d.getDay()]}</span>
      <span class="tls-n tabular">${d.getDate()}</span>
      <span class="tls-m">${i === 0 && !l.length ? '<em class="tls-today-tag">今</em>' : `${l.slice(0, 3).map((x) => `<i class="t-${dlTone(x)}"></i>`).join('')}${l.length > 3 ? '<em>+</em>' : ''}`}</span>
    </button>`;
  }).join('');
  return `<div class="tls-meta"><span class="tls-month tabular">${rangeLabel}</span>${sel !== null ? '<button class="tls-reset" data-act="tl-filter-clear">显示全部</button>' : '<span class="tls-hint">未来 7 日</span>'}</div><div class="tls tls-7">${cells}</div>`;
}

function clusterHtml(future, nowPct, nowStr, axis) {
  const sel = tlSelDay(future);
  const xOf = (d) => ((d + 0.5) / 14) * 100;
  const by = new Map();
  for (const x of future) { if (!by.has(x.days_left)) by.set(x.days_left, []); by.get(x.days_left).push(x); }
  const pins = [...by].map(([d, l]) => `<button class="tlc t-${dlTone(l[0])}${d === sel ? ' sel' : ''}" style="left:${xOf(d).toFixed(2)}%" data-act="tl-day" data-d="${d}" title="${esc(l.map((x) => x.title).join('；'))}">${l.length}</button>`).join('');
  let label = '';
  if (sel !== null && by.has(sel)) {
    const l = by.get(sel);
    const x = xOf(sel);
    const text = `${l[0].title}${l.length > 1 ? ` 等 ${l.length} 项` : ''}`;
    const pos = x < 55 ? `left:calc(${x.toFixed(2)}% - 12px);max-width:calc(${(100 - x).toFixed(2)}% + 12px)` : `right:calc(${(100 - x).toFixed(2)}% - 12px);max-width:calc(${x.toFixed(2)}% + 12px)`;
    label = `<span class="tlc-stem t-${dlTone(l[0])}" style="left:${x.toFixed(2)}%"></span><button class="tl-ev tlc-label t-${dlTone(l[0])}" style="${pos}" data-act="dl-open" data-id="${esc(l[0].pid)}" data-dl="${esc(l[0].id)}" title="${esc(`${l[0].pname}：${l[0].title} · ${l[0].date}`)}">${esc(text)}</button>`;
  }
  return `<div class="tlx">
      <div class="tl-track tlc-track">${label}${pins}
        <div class="tl-now" style="left:${nowPct.toFixed(2)}%"><span class="tl-now-pill">${nowStr}</span></div>
      </div>
      <div class="tl-axis">${axis}</div>
    </div>`;
}

function axisHtml(future, nowPct, nowStr, axis) {
  const DAYS = 14;
  const MIN_W = 24;
  const GAP = 1.2;
  const MAX_LANES = 3;
  const xOf = (d) => ((d + 0.5) / DAYS) * 100;
  const lanes = [];
  for (const ev of future) {
    const x = xOf(ev.days_left);
    const left = Math.max(0, Math.min(x - 1, 100 - MIN_W));
    let lane = lanes.findIndex((l) => l[l.length - 1].left + MIN_W + GAP <= left);
    if (lane < 0 && lanes.length < MAX_LANES) { lane = lanes.length; lanes.push([]); }
    if (lane < 0) continue;
    lanes[lane].push({ x, left, ev });
  }
  const evs = [];
  lanes.forEach((l, li) => l.forEach((c, i) => {
    const room = (i + 1 < l.length ? l[i + 1].left - GAP : 100) - c.left;
    const x = c.ev;
    evs.push(`<button class="tl-ev t-${dlTone(x)}" style="left:${c.left.toFixed(2)}%;max-width:${room.toFixed(2)}%;top:${8 + li * 30}px" data-act="dl-open" data-id="${esc(x.pid)}" data-dl="${esc(x.id)}" title="${esc(`${x.pname}：${x.title} · ${x.date}`)}">${esc(x.title)}</button>`);
  }));
  const byDay = new Map();
  for (const x of future) if (!byDay.has(x.days_left)) byDay.set(x.days_left, x);
  const pins = [...byDay].map(([d, x]) => `<i class="tl-pin t-${dlTone(x)}" style="left:${xOf(d).toFixed(2)}%"></i>`).join('');
  return `<div class="tlx"><div class="tl-track" style="--tl-h:${18 + Math.max(lanes.length, 1) * 32}px">${evs.join('')}${pins}<div class="tl-now" style="left:${nowPct.toFixed(2)}%"><span class="tl-now-pill">${nowStr}</span></div></div><div class="tl-axis">${axis}</div></div>`;
}

function dayFootHtml(future) {
  const sel = tlSelDay(future);
  if (sel === null) return '<div class="tl-empty">14 天内暂无待办期限</div>';
  const l = future.filter((x) => x.days_left === sel);
  const [a, ...rest] = l;
  const d = dayOf(sel);
  const when = `${d.getMonth() + 1}月${d.getDate()}日 周${WEEK[d.getDay()]}`;
  return `<button class="tl-next" data-act="dl-open" data-id="${esc(a.pid)}" data-dl="${esc(a.id)}">
      <span class="tn-badge t-${dlTone(a)} tabular">${sel === 0 ? '今' : `${sel}<small>天</small>`}</span>
      <span class="tn-body"><b>${esc(a.title)}</b><i>${esc(when)} · ${esc(a.pname)}</i></span>
      <span class="tn-go">${ICON.chevron}</span></button>
    ${rest.length ? `<div class="tl-also">${rest.slice(0, 2).map((x) => `<button class="tl-also-c t-${dlTone(x)}" data-act="dl-open" data-id="${esc(x.pid)}" data-dl="${esc(x.id)}" title="${esc(`${x.pname}：${x.title}`)}">${esc(x.title)}</button>`).join('')}${rest.length > 2 ? `<button class="tl-also-c more" data-act="open-cal">+${rest.length - 2}</button>` : ''}</div>` : ''}`;
}

const RE_STATUTORY = /上诉期|保全|查封|冻结|举证|申请执行|管辖权异议|答辩期|再审/;
function fmtSchedDate(ds) {
  if (!ds) return '';
  const d = parseYmd(ds);
  return `${pad2(d.getMonth() + 1)}/${pad2(d.getDate())} 周${WEEK[d.getDay()]}`;
}

function upcomingAgendaHtml(open, filterDay = null) {
  const sorted = open.filter((x) => x.days_left !== null).sort((a, b) => a.days_left - b.days_left);
  const filtered = filterDay !== null ? sorted.filter((x) => x.days_left === filterDay) : sorted;
  const items = filtered.slice(0, 6);
  const headLabel = filterDay !== null
    ? `${fmtSchedDate(ymd(dayOf(filterDay)))} 排期`
    : '近期排期';
  if (!items.length) {
    return `<div class="sched-upcoming">
      <div class="sched-subhead"><span>${esc(headLabel)}</span><i class="tabular">0</i></div>
      <div class="tl-empty">${filterDay !== null ? '当日暂无待办期限' : '暂无待办期限'}</div>
    </div>`;
  }
  return `<div class="sched-upcoming">
    <div class="sched-subhead"><span>${esc(headLabel)}</span><i class="tabular">${filtered.length}</i></div>
    ${items.map((x) => {
      const tone = dlTone(x);
      const isStatutory = Boolean(x.rule && x.rule !== 'R08') || RE_STATUTORY.test(x.title || '');
      return `<button class="sched-row" data-act="dl-open" data-id="${esc(x.pid)}" data-dl="${esc(x.id)}" title="${esc(`${x.pname}：${x.title} · ${x.date}`)}">
        <i class="sched-bar t-${tone}"></i>
        <span class="sched-body">
          <span class="sched-top">
            <b class="sched-title">${esc(x.title)}</b>
            <span class="sched-days t-${tone} tabular">${esc(daysLabel(x))}</span>
          </span>
          <span class="sched-meta">
            <span class="sched-date tabular">${esc(fmtSchedDate(x.date))}</span>
            ${isStatutory ? '<span class="sched-tag">法定</span>' : ''}
            <span class="sched-case">${esc(x.pname)}</span>
          </span>
        </span>
      </button>`;
    }).join('')}
  </div>`;
}

function scheduleHtml(open, nowStr, hh, mm) {
  const future = open.filter((x) => x.days_left !== null && x.days_left >= 0 && x.days_left < 14)
    .sort((a, b) => a.days_left - b.days_left || String(a.title).localeCompare(String(b.title), 'zh'));
  const overdue = open.filter((x) => x.days_left !== null && x.days_left < 0).length;
  const nowPct = (((hh + mm / 60) / 24) / 14) * 100;
  const axis = Array.from({ length: 7 }, (_, i) => {
    const d = dayOf(i * 2);
    return `<span>${i === 0 ? '今天' : `${d.getMonth() + 1}/${d.getDate()}`}</span>`;
  }).join('');
  const style = TL_STYLES.includes(prefs().tlStyle) ? prefs().tlStyle : 'strip';
  // 若选中的筛选日不再有期限，自动复位
  if (Number.isInteger(state.tlFilterDay) && !open.some((x) => x.days_left === state.tlFilterDay)) {
    state.tlFilterDay = null;
  }
  const filterDay = style === 'strip' && Number.isInteger(state.tlFilterDay) ? state.tlFilterDay : null;
  const body = style === 'axis' ? axisHtml(future, nowPct, nowStr, axis)
    : style === 'cluster' ? clusterHtml(future, nowPct, nowStr, axis)
      : stripHtml(open);
  return `
    <section class="bx-sched tl-${style}">
      <div class="pl-panel-head">
        <div class="pl-panel-title"><span>期限与日程</span>${overdue ? `<span class="cnt red tabular">逾期 ${overdue}</span>` : ''}</div>
        <div class="bh-acts">${feishuSyncBadgeHtml()}<button class="btn xs ghost" data-act="open-cal">月历 ↗</button></div>
      </div>
      <div class="sched-strip-wrap">${body}</div>
      <div class="sched-body-wrap">
        ${style === 'strip' ? '' : dayFootHtml(future)}
        ${upcomingAgendaHtml(open, filterDay)}
      </div>
    </section>`;
}

/** 渲染单个 Plane/Linear 风格可折叠分组（超过 limit 条时收起，保持首屏紧凑一屏）。 */
function groupSectionHtml(key, title, icon, tone, items, renderRow, collapsedMap, limit = 3) {
  const collapsed = !!collapsedMap[key];
  const expandedAll = !!state.homeExpanded?.[key];
  const visible = expandedAll ? items : items.slice(0, limit);
  const rest = items.length - visible.length;
  return `
    <section class="pl-group${collapsed ? ' is-collapsed' : ''}" data-g="${key}">
      <button class="pl-group-head" data-act="home-fold" data-k="${key}" aria-expanded="${!collapsed}">
        <span class="pl-chev">${ICON.chevron}</span>
        <span class="pl-st-ico t-${tone}">${icon}</span>
        <span class="pl-group-title">${title}</span>
        <span class="pl-group-cnt tabular">${items.length}</span>
      </button>
      ${collapsed ? '' : (items.length
        ? `<div class="pl-group-body">${visible.map(renderRow).join('')}${rest > 0 ? `<button class="pl-group-more" data-act="home-more" data-k="${key}">展开其余 ${rest} 项</button>` : ''}</div>`
        : '<div class="pl-group-empty">暂无事项</div>')}
    </section>`;
}

export function renderHome() {
  const d = state.data;
  const t = todayStr();
  const now = new Date();
  const hh = now.getHours();
  const mm = now.getMinutes();
  const nowStr = `${pad2(hh)}:${pad2(mm)}`;
  const open = allDeadlines().filter((x) => !dlDone(x));
  const overdue = open.filter((x) => x.days_left < 0).length;
  const week = open.filter((x) => x.days_left >= 0 && x.days_left <= soonDays()).length;
  const todayN = open.filter((x) => x.date === t).length;
  const pendingBy = d.staging_pending || {};
  const pending = Object.values(pendingBy).reduce((a, b) => a + b, 0);
  const conflicts = (state.doctor?.counts || d.doctor?.counts)?.conflict;
  const current = currentWork();
  const recs = recommendations(open);
  const stats = Object.fromEntries(CAT_ORDER.map((k) => [k, catStats(k)]));
  const totalActive = CAT_ORDER.reduce((a, k) => a + stats[k].active, 0);
  const runningItems = current.filter((r) => r.running);
  const unreadItems = current.filter((r) => !r.running && r.unread);
  const topPendingCat = CAT_ORDER.slice().sort((a, b) => (pendingBy[b] || 0) - (pendingBy[a] || 0))[0];
  const topActiveCat = CAT_ORDER.slice().sort((a, b) => stats[b].active - stats[a].active)[0];

  const oc = state.doctor?.ocr || d.doctor?.ocr;
  const mu = state.doctor?.mineru || d.doctor?.mineru;
  const ocrReady = oc ? !!oc.ready : !!mu?.ready;
  let muHidden = false;
  try { muHidden = localStorage.getItem('lawdesk.hint.mineru') === '1'; } catch { /* */ }
  const muHint = (oc || mu) && !ocrReady && !muHidden ? `<span class="chip-hint"><button class="btn xs outline is-warn" data-act="open-ocr-setup" title="配置云端 PaddleOCR 或 MinerU 后即可识别扫描件与拍照件">${ICON.scan}扫描识别未就绪</button><button class="chip-x" data-act="hint-mineru-off" title="不再提示" aria-label="不再提示">×</button></span>` : '';

  const up = d.update;
  let upSkip = '';
  try { upSkip = localStorage.getItem('lawdesk.update.skip') || ''; } catch { /* */ }
  const upHint = up?.status === 'available' && upSkip !== up.latest ? `<span class="chip-hint"><button class="btn xs outline" data-act="update-howto" title="当前 ${esc(up.current)}">${ICON.upgrade}新版本 ${esc(up.latest)}</button><button class="chip-x" data-act="update-skip" data-v="${esc(up.latest)}" title="忽略此版本" aria-label="忽略此版本">×</button></span>` : '';

  // ── 顶部紧凑筛选胶囊条 + 单行晨报条（分项之和严格等于全部待办，无漏账）
  const deadlineRecs = recs.filter((r) => r.kind === 'deadline');
  const intakeRecs = recs.filter((r) => r.kind === 'intake');
  const reviewRecs = recs.filter((r) => ['mail', 'reply', 'draft'].includes(r.kind));
  const prepRunningRecs = recs.filter((r) => r.kind === 'prep' && !/^前置工作失败/.test(r.reason || ''));
  const otherRecs = recs.filter((r) => ['court', 'memory'].includes(r.kind) || (r.kind === 'prep' && /^前置工作失败/.test(r.reason || '')));
  const runningCombined = [
    ...runningItems.map((r) => ({ kind: '__sess', r })),
    ...prepRunningRecs.map((r) => ({ kind: '__rec', r })),
  ];
  const draftCombined = [
    ...unreadItems.map((r) => ({ kind: '__sess', r })),
    ...reviewRecs.map((r) => ({ kind: '__rec', r })),
  ];
  const needN = runningCombined.length + deadlineRecs.length + intakeRecs.length + draftCombined.length + otherRecs.length;
  const deadlineTone = (todayN || overdue) ? 'red' : 'orange';
  const urgentN = deadlineRecs.filter((r) => (r.daysLeft ?? 99) <= 0).length;

  const tabs = [
    { k: 'all', label: '全部待办', n: needN, dot: '' },
    ...(urgentN > 0 ? [{ k: 'urgent', label: overdue && !todayN ? '已逾期' : '逾期/今日', n: urgentN, dot: 'var(--danger-dot)' }] : []),
    { k: 'running', label: '运行中', n: runningCombined.length, dot: 'var(--purple-dot)' },
    { k: 'soon', label: `${soonDays()}日临近`, n: deadlineRecs.length, dot: 'var(--warn-dot)' },
    { k: 'intake', label: '待归集', n: intakeRecs.length, dot: 'var(--accent)' },
    { k: 'drafts', label: '待定稿', n: draftCombined.length, dot: 'var(--info-dot)' },
    ...(otherRecs.length ? [{ k: 'other', label: '待开展', n: otherRecs.length, dot: 'var(--idle-dot)' }] : []),
  ];
  const activeTab = tabs.some((tb) => tb.k === state.homeTab) ? state.homeTab : 'all';

  const brief = `
    <section class="hero bx-brief">
      <div class="pl-tabs">
        <div class="pl-tabs-l">
          ${tabs.map((tb) => `<button class="pl-tab${activeTab === tb.k ? ' active' : ''}${tb.k !== 'all' && tb.n === 0 ? ' is-zero' : ''}" data-act="home-tab" data-v="${tb.k}">
            ${tb.dot ? `<i class="pl-tab-dot" style="background:${tb.dot}"></i>` : ''}<span>${tb.label}</span>${tb.n > 0 || tb.k === 'all' ? `<span class="n tabular">${tb.n}</span>` : ''}
          </button>`).join('')}
        </div>
        <div class="pl-tabs-r">
          ${upHint}${muHint}
          <button class="pl-total-btn tabular" data-act="go-cat" data-cat="${topActiveCat || 'litigation'}" title="${esc(`${CAT_ORDER.filter((k) => stats[k].active).map((k) => `${CAT_LABEL[k]} ${stats[k].active}`).join(' · ')}（点击进入案卷表）`)}">在办 ${totalActive} 案</button>
          <button class="btn xs ghost" data-act="dl-new">${CAT_ICON.deadline}登记期限</button>
          ${mailChip(d.inbox)}
        </div>
      </div>
      ${digestStripHtml()}
    </section>`;

  // ── 可折叠分组议程行（去伪编号，改为：状态图标 + 分类微标 + 标题/说明 + 右侧胶囊与日期）
  const collapsed = state.homeCollapsed || {};
  const shortMd = (ds) => {
    const m = String(ds || '').match(/^\d{4}-(\d{2})-(\d{2})$/);
    return m ? `${Number(m[1])}/${Number(m[2])}` : '';
  };
  const catPill = (cat) => `<span class="pl-cat"><i style="background:var(--cat-${cat})"></i>${CAT_LABEL[cat] || '其他'}</span>`;

  const renderSessionRow = (r) => {
    const p = r.p;
    const s = r.session;
    const cat = catKey(p.category);
    const name = s?.title || p.name;
    const sub = s?.title && s.title !== p.name ? (s?.item_rel ? `${p.name} / ${itemLabel(s.item_rel)}` : p.name) : (p.case_number || '');
    const where = s?.item_rel ? `${p.name} / ${itemLabel(s.item_rel)}` : p.name;
    const metaText = r.running ? 'AI 处理中' : '待查看';
    const subTip = s?.running_subagents ? ` · 含 ${s.running_subagents} 个子智能体活跃` : '';
    const icon = r.running ? ICON.stRunning : ICON.stReview;
    const tone = r.running ? 'run' : 'ok';
    return `<button class="pl-row current-row" data-act="current-open" data-id="${esc(p.id)}" data-task="${esc(s?.task_id || '')}" title="${esc(where + subTip)}">
      <span class="pl-st-ico t-${tone}${r.running ? ' spin' : ''}">${icon}</span>
      ${catPill(cat)}
      <span class="pl-row-main">
        <span class="pl-row-title">${esc(name)}</span>
        ${sub ? `<span class="pl-row-sub">${esc(sub)}</span>` : ''}
      </span>
      <span class="pl-row-meta"><span class="pl-chip ${r.running ? 'blu' : 'grn'}">${metaText}</span><span class="pl-date tabular">${r.updated ? esc(timeAgo(r.updated)) : '刚刚'}</span></span>
      <span class="pl-row-act">${r.running ? '打开' : '查看'}</span>
    </button>`;
  };

  const KIND_TAG = { intake: '归集', deadline: '期限', mail: '邮件', court: '法院送达', reply: '回信', draft: '初稿', prep: '前置', memory: '待办' };
  const prepChip = (reason) => {
    if (/疑似卡住/.test(reason)) return { text: '前置疑似卡住', cls: 'amb' };
    if (/失败/.test(reason)) return { text: '前置工作失败', cls: 'red' };
    return { text: '前置工作进行中', cls: 'blu' };
  };
  const renderRecRow = (r) => {
    const p = r.p;
    const cat = catKey(r.cat || p?.category);
    const title = p ? `${p.name}${r.rel ? ` / ${itemLabel(r.rel)}` : ''}` : r.name;
    const isOver = r.kind === 'deadline' && (r.daysLeft ?? 99) < 0;
    const isToday = r.kind === 'deadline' && r.daysLeft === 0;
    const isPrepRun = r.kind === 'prep' && !/失败/.test(r.reason || '');
    const tone = r.kind === 'deadline' ? (isOver || isToday ? 'red' : 'orange')
      : isPrepRun ? 'run'
        : r.kind === 'prep' ? 'red'
          : r.kind === 'intake' ? 'idle'
            : r.kind === 'court' ? 'review'
              : ['mail', 'reply', 'draft'].includes(r.kind) ? 'review' : 'idle';
    const icon = r.kind === 'deadline' ? (isOver ? ICON.stAlert : ICON.stDeadline)
      : isPrepRun ? ICON.stRunning
        : r.kind === 'prep' ? ICON.stError
          : r.kind === 'intake' ? ICON.stPending
            : r.kind === 'court' ? ICON.stAlert
              : ['mail', 'reply', 'draft'].includes(r.kind) ? ICON.stReview : ICON.stPending;

    let sub = '';
    let chipsHtml = '';
    if (r.kind === 'deadline') {
      const when = r.daysLeft < 0 ? `逾期 ${-r.daysLeft}天` : r.daysLeft === 0 ? '今天' : `${r.daysLeft}天后`;
      const shortRsn = String(r.reason || '').split(' · ')[0];
      sub = shortRsn || p?.case_number || '';
      chipsHtml = `<span class="pl-chip ${isOver || isToday ? 'red' : 'amb'}">${esc(when)}</span><span class="pl-date tabular">${esc(shortMd(r.at))}</span>`;
    } else if (r.kind === 'intake') {
      const cntTxt = String(r.reason || '').replace(/材料待归集$/, '').trim();
      sub = '中转站有待归档文件';
      chipsHtml = `<span class="pl-chip amb">${esc(cntTxt ? `${cntTxt}待归集` : '待归集')}</span>`;
    } else if (['mail', 'reply', 'draft', 'court'].includes(r.kind)) {
      const cls = r.kind === 'court' ? 'blu' : r.kind === 'draft' ? 'grn' : 'amb';
      sub = r.reason;
      chipsHtml = `<span class="pl-chip ${cls}">${KIND_TAG[r.kind]}</span><span class="pl-date tabular">${esc(r.at ? shortMd(String(r.at).slice(0, 10)) || '今日' : '今日')}</span>`;
    } else if (r.kind === 'memory') {
      const tag = /保全/.test(r.reason) ? '待确认保全' : /事项/.test(r.reason) ? '新建事项' : /法院送达/.test(r.reason) ? '法院送达' : '新建项目';
      sub = /保全/.test(r.reason) ? (p?.case_number || '请确认是否已申请财产保全') : r.reason;
      chipsHtml = `<span class="pl-chip amb">${tag}</span>`;
    } else if (r.kind === 'prep') {
      const pc = prepChip(r.reason || '');
      sub = r.reason || '';
      chipsHtml = `<span class="pl-chip ${pc.cls}">${pc.text}</span>`;
    } else {
      sub = r.reason || '';
      chipsHtml = `<span class="pl-chip">${KIND_TAG[r.kind] || '待办'}</span>`;
    }

    return `<button class="pl-row rec-row${r.kind === 'deadline' ? ' is-urgent' : ''}" data-act="rec-open" data-id="${esc(p?.id || '')}" data-rel="${esc(r.rel || '')}" data-cat="${esc(r.cat || '')}" data-kind="${esc(r.kind)}" data-mail="${esc(r.mail || '')}" data-prep="${esc(r.prep || '')}" title="${esc(`${title} · ${r.reason}`)}">
      <span class="pl-st-ico t-${tone}${isPrepRun ? ' spin' : ''}">${icon}</span>
      ${catPill(cat)}
      <span class="pl-row-main">
        <span class="pl-row-title">${esc(r.name)}</span>
        ${sub && sub !== r.name ? `<span class="pl-row-sub">${esc(sub)}</span>` : ''}
      </span>
      <span class="pl-row-reason${r.kind === 'deadline' ? ` t-${isOver || isToday ? 'red' : 'orange'}` : ''}">${chipsHtml}</span>
      <span class="pl-row-act">${esc(r.action || '查看')}</span>
    </button>`;
  };

  const renderCombinedRow = (x) => (x.kind === '__sess' ? renderSessionRow(x.r) : renderRecRow(x.r));

  const showGroup = (g) => activeTab === 'all' || (activeTab === 'urgent' && g === 'deadlines') || (activeTab === 'soon' && g === 'deadlines') || (activeTab === g);
  const dlFiltered = activeTab === 'urgent' ? deadlineRecs.filter((r) => (r.daysLeft ?? 99) <= 0) : deadlineRecs;

  // 全部待办视图下自动隐藏 0 项空分组（消除大片「暂无事项」视觉噪声），仅在切到对应分项 Tab 或全空时给出简洁提示
  const groupDefs = [
    { g: 'running', title: '运行中', icon: ICON.stRunning, tone: 'run', items: runningCombined, render: renderCombinedRow, limit: activeTab === 'all' ? 3 : 20 },
    { g: 'deadlines', title: activeTab === 'urgent' ? '逾期与今日' : '临近期限', icon: ICON.stDeadline, tone: deadlineTone, items: dlFiltered, render: renderRecRow, limit: activeTab === 'all' ? 4 : 20 },
    { g: 'intake', title: '待归集文件', icon: ICON.stIntake, tone: 'clay', items: intakeRecs, render: renderRecRow, limit: activeTab === 'all' ? 3 : 20 },
    { g: 'drafts', title: '待定稿与收件', icon: ICON.stReview, tone: 'review', items: draftCombined, render: renderCombinedRow, limit: activeTab === 'all' ? 3 : 20 },
    { g: 'other', title: '待开展与前置', icon: ICON.stPending, tone: 'idle', items: otherRecs, render: renderRecRow, limit: activeTab === 'all' ? 3 : 20 },
  ];
  const emptyNames = [];
  const workSections = groupDefs.map((def) => {
    if (!showGroup(def.g)) return '';
    if (activeTab === 'all' && def.items.length === 0) {
      emptyNames.push(def.title);
      return '';
    }
    return groupSectionHtml(def.g, def.title, def.icon, def.tone, def.items, def.render, collapsed, def.limit);
  }).filter(Boolean).join('');

  const allDoneHtml = !workSections
    ? `<div class="bx-all-clear">${ICON.stDone}<span>当前无待办事项，各项已清零</span></div>`
    : (activeTab === 'all' && emptyNames.length
      ? `<div class="bx-empty-summary">已清零：${emptyNames.join(' · ')}</div>` : '');

  // 近期在办卷宗（位于 .bx-work 下方，自然填补首页待办较少时的下半屏空白，直达高频案卷）
  const activeProjects = (d.projects || [])
    .filter((p) => p.status === 'active')
    .sort((a, b) => String(b.updated_at || '').localeCompare(String(a.updated_at || '')) || String(a.name).localeCompare(String(b.name), 'zh'))
    .slice(0, 6);
  const recentHtml = activeTab === 'all' && activeProjects.length ? `
    <section class="bx-recent">
      <div class="pl-recent-head">
        <span class="pl-recent-title">近期活跃卷宗</span>
        <button class="pl-recent-all" data-act="go-cat" data-cat="${topActiveCat || 'litigation'}">全部 ${totalActive} 案 ›</button>
      </div>
      <div class="pl-recent-list">
        ${activeProjects.map((p) => {
          const cat = catKey(p.category);
          const stage = p.procedure_stage || p.court || p.client || '';
          const upd = p.updated_at ? shortMd(String(p.updated_at).slice(0, 10)) : '';
          return `<button class="pl-recent-row" data-act="focus-proj" data-id="${esc(p.id)}" title="${esc(`${p.name}${p.case_number ? ` · ${p.case_number}` : ''}`)}">
            ${catPill(cat)}
            <span class="pl-row-main">
              <span class="pl-row-title">${esc(p.name)}</span>
              ${stage ? `<span class="pl-row-sub">${esc(stage)}</span>` : ''}
            </span>
            ${p.next_deadline && !dlDone(p.next_deadline) ? `<span class="pl-chip">${esc(p.next_deadline.title.slice(0, 10))} · ${esc(shortMd(p.next_deadline.date))}</span>` : ''}
            ${upd ? `<span class="pl-date tabular">${esc(upd)}</span>` : ''}
          </button>`;
        }).join('')}
      </div>
    </section>` : '';

  setHtml($('view'), `
    <div class="bx">
      ${brief}
      <div class="bx-split">
        <div class="bx-main-col">
          <div class="bx-work recommendations">${workSections}${allDoneHtml}</div>
          ${recentHtml}
        </div>
        <div class="bx-side-col">
          ${scheduleHtml(open, nowStr, hh, mm)}
          ${quotaCardHtml()}
        </div>
      </div>
    </div>
    ${conflicts ? `<button class="doctor-warn" data-act="open-doctor">⚠ 检测到 ${conflicts} 个技能配置冲突</button>` : ''}`);
  if (calModalOpen()) renderCalModal();
  digestAfterRender();
  animateIfChanged('home', `${totalActive}|${pending}|${current.length}|${recs.length}|${activeTab}`);
}

// ---------------------------------------------------------------- 期限日历弹窗

function calModalOpen() { return !!document.querySelector('#modal-root .cal-modal'); }

function renderCalModal() {
  const html = `${modalHead('期限日历')}
    <div class="modal-body cal-modal">
      <section class="cal" id="cal">${calendarHtml()}</section>
      <section class="agenda" id="agenda">${agendaHtml()}</section>
    </div>`;
  if (calModalOpen()) {
    const card = document.querySelector('#modal-root .modal-card');
    if (card.__calHtml === html) return;
    card.__calHtml = html;
    setModalBody(html);
  } else {
    openModal(html, { width: 1080 });
    const card = document.querySelector('#modal-root .modal-card');
    if (card) card.__calHtml = html;
  }
}

function calendarHtml() {
  const t = todayStr();
  if (!state.calMonth) state.calMonth = t.slice(0, 7);
  const [y, m] = state.calMonth.split('-').map(Number);
  const first = new Date(y, m - 1, 1);
  const offset = (first.getDay() + 6) % 7;
  const days = new Date(y, m, 0).getDate();
  const weeks = Math.ceil((offset + days) / 7);
  const byDate = new Map();
  for (const x of allDeadlines()) {
    if (!byDate.has(x.date)) byDate.set(x.date, []);
    byDate.get(x.date).push(x);
  }
  for (const list of byDate.values()) list.sort((a, b) => Number(dlDone(a)) - Number(dlDone(b)));
  const cells = [];
  for (let i = 0; i < weeks * 7; i++) {
    const day = new Date(y, m - 1, 1 - offset + i);
    const ds = ymd(day);
    const items = byDate.get(ds) || [];
    const other = day.getMonth() !== m - 1;
    const wk = day.getDay() === 0 || day.getDay() === 6;
    const cls = ['cal-cell', other && 'other', wk && 'wkend', ds === t && 'today', ds === state.calDay && 'sel', items.some((x) => !dlDone(x)) && 'has'].filter(Boolean).join(' ');
    const tip = items.map((x) => `${x.pname}：${x.title}${dlDone(x) ? '（已办结）' : ''}`).join('\n');
    cells.push(`<button class="${cls}" data-act="cal-day" data-date="${ds}" ${tip ? `title="${esc(tip)}"` : ''}>
      <span class="cal-num tabular">${day.getDate()}</span>
      ${items.length ? `<span class="cal-items">${items.slice(0, 2).map((x) => `<span class="cal-chip t-${dlTone(x)}">${esc(x.title)}</span>`).join('')}${items.length > 2 ? `<span class="cal-more">+${items.length - 2}</span>` : ''}</span>
      <span class="cal-dots">${items.slice(0, 4).map((x) => `<i class="t-${dlTone(x)}"></i>`).join('')}</span>` : ''}
    </button>`);
  }
  return `
    <div class="cal-head">
      <div class="cal-nav">
        <button class="icon-btn xs" data-act="cal-prev" title="上个月">‹</button>
        <b class="cal-month tabular">${y} 年 ${m} 月</b>
        <button class="icon-btn xs" data-act="cal-next" title="下个月">›</button>
        ${state.calMonth !== t.slice(0, 7) || state.calDay !== t ? '<button class="btn xs ghost" data-act="cal-today">今天</button>' : ''}
      </div>
      <button class="btn xs primary" data-act="dl-new">＋ 登记期限</button>
    </div>
    <div class="cal-week">${['一', '二', '三', '四', '五', '六', '日'].map((w) => `<span class="cal-w">${w}</span>`).join('')}</div>
    <div class="cal-grid">${cells.join('')}</div>`;
}

function shiftMonth(delta) {
  const [y, m] = state.calMonth.split('-').map(Number);
  state.calMonth = ymd(new Date(y, m - 1 + delta, 1)).slice(0, 7);
  renderCalModal();
}

function agendaRow(x, showDate = true) {
  return `<div class="ag-row ${dlDone(x) ? 'done' : ''}">
    <button class="ag-main" data-act="dl-open" data-id="${esc(x.pid)}" data-dl="${esc(x.id)}" title="管理「${esc(x.pname)}」的期限">
      ${showDate ? `<span class="ag-date tabular"><b>${parseYmd(x.date).getDate()}</b><i>${parseYmd(x.date).getMonth() + 1}月</i></span>` : ''}
      <span class="ag-bar t-${dlTone(x)}"></span>
      <span class="ag-body">
        <span class="ag-title">${esc(x.title)}${x.verified ? '' : '<span class="badge warn-badge" title="日期未回原件核对">待核对</span>'}</span>
        <span class="ag-meta"><span class="cat-dot" style="background:var(--cat-${x.cat})"></span>${esc(x.pname)}</span>
      </span>
      <span class="ag-days t-${dlTone(x)} tabular">${daysLabel(x)}</span>
    </button>
    ${dlDone(x) ? '' : `<button class="btn xs outline ag-done" data-act="dl-quick-done" data-id="${esc(x.pid)}" data-dl="${esc(x.id)}" title="标记办结">办结</button>`}
  </div>`;
}

function agendaHtml() {
  const t = todayStr();
  const day = state.calDay || t;
  const all = allDeadlines();
  const dayList = all.filter((x) => x.date === day);
  const upcoming = all.filter((x) => !dlDone(x) && x.days_left !== null && x.days_left <= 30 && x.date !== day)
    .sort((a, b) => a.date.localeCompare(b.date)).slice(0, 12);
  return `
    <div class="card-title">${day === t ? '今天' : cnDate(day)}<span class="muted">${day === t ? cnDate(day) : ''}</span>
      <button class="btn xs outline" data-act="dl-new" data-date="${day}" title="在这一天登记期限">＋ 这天</button></div>
    ${dayList.length ? dayList.map((x) => agendaRow(x, false)).join('') : '<div class="ag-empty">这天没有期限</div>'}
    <div class="card-title ct-sub">近期</div>
    ${upcoming.length ? upcoming.map((x) => agendaRow(x)).join('') : '<div class="ag-empty">近 30 天没有待办期限</div>'}`;
}

function openProjectSession(p, taskId = '') {
  if (!IN_DRAWER) return go('proj', { pid: p.id });
  const zsess = (p.sessions || []).filter((s) => s.host !== 'antigravity');
  const unread = new Set(p.unread_sessions || []);
  const clicked = taskId ? zsess.find((s) => s.task_id === taskId) : null;
  if (taskId && !clicked) return go('proj', { pid: p.id });
  const target = clicked || zsess.find((s) => s.running) || zsess.find((s) => unread.has(s.task_id)) || zsess[0];
  if (!target) return go('proj', { pid: p.id });
  toInject({ type: 'lawdesk:open-session', root: p.root, task_id: target.task_id });
  toast('正在切换会话…', 1800);
}

on({
  'home-tab': (el) => { state.homeTab = el.dataset.v || 'all'; renderHome(); },
  'home-fold': (el) => {
    state.homeCollapsed = state.homeCollapsed || {};
    state.homeCollapsed[el.dataset.k] = !state.homeCollapsed[el.dataset.k];
    renderHome();
  },
  'home-more': (el) => {
    state.homeExpanded = state.homeExpanded || {};
    state.homeExpanded[el.dataset.k] = true;
    renderHome();
  },
  'tl-day': (el) => { state.tlDay = Number(el.dataset.d); renderHome(); },
  'tl-filter': (el) => {
    const d = Number(el.dataset.d);
    state.tlFilterDay = state.tlFilterDay === d ? null : d;
    renderHome();
  },
  'tl-filter-clear': () => { state.tlFilterDay = null; renderHome(); },
  'cal-prev': () => shiftMonth(-1),
  'cal-next': () => shiftMonth(1),
  'cal-today': () => { state.calDay = todayStr(); state.calMonth = state.calDay.slice(0, 7); renderCalModal(); },
  'cal-day': (el) => {
    state.calDay = el.dataset.date;
    if (el.dataset.date.slice(0, 7) !== state.calMonth) state.calMonth = el.dataset.date.slice(0, 7);
    renderCalModal();
  },
  'open-cal': () => { if (!state.calDay) state.calDay = todayStr(); state.calMonth = state.calDay.slice(0, 7); renderCalModal(); },
  'current-open': (el) => { const p = findProject(el.dataset.id); if (p) openProjectSession(p, el.dataset.task || ''); },
  'rec-open': (el) => {
    if (el.dataset.kind === 'intake') return go('cat', { cat: el.dataset.cat, tab: 'intake' });
    if (el.dataset.kind === 'mail' || el.dataset.kind === 'court') return openMailModal(el.dataset.mail);
    if (el.dataset.kind === 'reply') return openReplyModal(el.dataset.mail);
    if (el.dataset.kind === 'draft') return openDraftModal(el.dataset.mail);
    if (el.dataset.kind === 'prep') return openPrepRun(el.dataset.prep);
    const p = findProject(el.dataset.id);
    if (!p) return;
    const rel = el.dataset.rel || '';
    consumeNext(p.id, rel);
    go(rel ? 'item' : 'proj', { pid: p.id, rel });
  },
  'live-open': (el) => { const p = findProject(el.dataset.id); if (p) openProjectSession(p); },
  'new-project': () => document.getElementById('btn-new')?.click(),
  'update-howto': () => { state.settings = true; state.setTab = 'about'; render(); },
  'update-skip': (el) => {
    try { localStorage.setItem('lawdesk.update.skip', el.dataset.v); } catch { /* */ }
    toast(`不再提示 ${el.dataset.v}；更新的版本发布时会再提示`, 2600);
    renderHome();
  },
  'hint-mineru-off': () => {
    try { localStorage.setItem('lawdesk.hint.mineru', '1'); } catch { /* */ }
    toast('不再提示；随时可在 设置 → 文档识别 安装', 2600);
    renderHome();
  },
});
