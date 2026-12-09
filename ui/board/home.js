// 首页看板：正在处理（仅运行/未读）+ 接下来处理（新建/归集/期限），其余为分类与期限日历。

import {
  $, CAT_ICON, ICON, CAT_LABEL, CAT_ORDER, IN_DRAWER, RUN_LABEL, WEEK, animateIfChanged, catKey, cnDate, consumeNext, esc, findProject, mxNum, nextMemory, on, parseYmd, prefs, setHtml,
  state, timeAgo, todayStr, toInject, toast, ymd,
} from './core.js';
import { allDeadlines, daysLabel, dlDone, dlTone } from './deadlines.js';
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
  const dls = ps.flatMap((p) => p.deadlines || []).filter((d) => !dlDone(d) && d.days_left !== null && d.days_left <= soonDays());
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

/** 正在处理：只保留运行中与待查看；已完成且已查看的会话不占位。 */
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
    // 钩子运行标记对应的会话可能已不在最近索引：项目级信号仍须保留，点击后落到可定位的最近会话。
    if (p.running && !hasRunning) rows.push({ p, session: null, running: true, unread: false, updated: 0 });
    else if (p.unread && !hasUnread) rows.push({ p, session: null, running: false, unread: true, updated: 0 });
  }
  return rows.sort((a, b) => Number(b.running) - Number(a.running) || Number(b.unread) - Number(a.unread) || b.updated - a.updated);
}

/** 看板「接下来处理」：只放新建/归集/期限等待办信号；会话动态统一归「正在处理」。 */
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
      : `刚归集 ${m.count || 1} 件${m.dest ? `到 ${m.dest}` : ''}`;
    add({ p, rel: m.rel || '', kind: 'memory', score: 100, at: m.at, reason,
      name: m.rel ? itemLabel(m.rel) : p.name, action: m.rel ? '进入事项' : '进入项目' });
  }
  for (const p of projects) {
    const nearest = openDeadlines.filter((x) => x.pid === p.id).sort((a, b) => (a.days_left ?? 999) - (b.days_left ?? 999))[0];
    if (nearest && nearest.days_left !== null && nearest.days_left <= soonDays()) {
      add({ p, kind: 'deadline', score: nearest.days_left < 0 ? 115 : nearest.days_left <= 3 ? 90 : 80,
        reason: `${nearest.title} · ${nearest.date}`, name: p.name, action: '查看项目', at: nearest.date });
    }
  }
  // 财产保全（2026-11-25）：已申请却没登记查封/冻结期限＝强提醒置顶；请求方未确认是否申请＝一般提醒
  for (const p of projects) {
    const ps = p.preservation;
    if (ps?.alert) add({ p, kind: 'deadline', score: 110, reason: '已申请保全，未登记查封/冻结期限', name: p.name, action: '去登记' });
    else if (ps?.prompt) add({ p, kind: 'memory', score: 60, reason: '我方为请求方：是否已申请财产保全？', name: p.name, action: '去确认' });
  }
  for (const [cat, n] of Object.entries(d.staging_pending || {})) {
    if (n) add({ cat, kind: 'intake', score: 85, reason: `${n} 件材料待归集`, name: `${CAT_LABEL[cat] || '其他'}文件归集`, action: '去归集' });
  }
  // 收件待确认（2026-11-27）：邮件任务、没能自动归位的法院送达
  for (const m of mailRecs()) add({ ...m, cat: m.reason.startsWith('法院送达') ? 'litigation' : 'counsel' });
  // 前置工作（2026-12-09）：跑着的、卡住的、失败的
  for (const r of prepRecs()) add(r);
  rows.sort((a, b) => b.score - a.score || String(b.at).localeCompare(String(a.at)) || String(a.name).localeCompare(String(b.name), 'zh'));
  const seen = new Set();
  const out = [];
  for (const r of rows) {
    const key = r.kind === 'intake' ? `cat:${r.cat}` : r.kind === 'prep' ? `prep:${r.prep}` : ['mail', 'reply', 'draft'].includes(r.kind) ? `mail:${r.mail}` : `${r.p.id}|${r.rel || ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(r);
  }
  return out;
}

const pad2 = (n) => String(n).padStart(2, '0');

/** 晨报卡「收取」：带待确认数；悬停看自动收取状态；自动收取上次失败时标黄。 */
function mailChip(ib) {
  const a = ib?.auto;
  const hm = (iso) => { const t = Date.parse(iso); return t ? timeAgo(t) : ''; };
  const failed = a?.last_auto && !['ok', 'running', 'busy'].includes(a.last_auto.status);
  const tip = [
    '收取邮箱新邮件与飞书 12368 短信（法院送达自动处理，其他邮件等你确认）',
    !a ? '' : !a.minutes ? '自动收取：已关' : !a.baseline ? '自动收取：先手动点一次「收取」后开始' : `自动收取：ZCode 开着时每 ${a.minutes} 分钟`,
    a?.last_fetch_at ? `上次收取：${hm(a.last_fetch_at)}` : '',
    failed ? `上次自动收取失败：${a.last_auto.error || a.last_auto.status}` : '',
  ].filter(Boolean).join('\n');
  const log = a?.last_fetch_at ? `<button class="chip" data-act="mail-fetch-log" title="上一次收取（含自动收取）读到了哪些邮件和短信：新到、跳过、群里其他消息、问题，逐条核对">${ICON.list}收取明细</button>` : '';
  return `<button class="chip ${failed ? 'warn' : ''}" data-act="mail-fetch" title="${esc(tip)}">${ICON.mail}收取${ib?.open ? ` ${ib.open}` : ''}</button>${log}`;
}

/** 刻度尺：n 根细刻度，heights[i]（0–1）给出数据峰值；每 step 根一根长刻度做分段。 */
function ruler(n, step, peak = () => 0, tip = '') {
  let html = '';
  for (let i = 0; i < n; i++) {
    const v = peak(i);
    const cls = v > 0 ? 'hi' : i % step === 0 ? 'maj' : '';
    const h = v > 0 ? 10 + Math.round(v * 14) : i % step === 0 ? 10 : 5;
    html += `<i class="${cls}" style="--i:${i};height:${h}px"></i>`;
  }
  return `<div class="as-ruler" title="${esc(tip)}">${html}</div>`;
}

/** 期限时间轴（未来 14 天）：事件条按天定位、贪心分道（最多 3 道），黑色「现在」竖线。
 *  排布（2026-11-30 修文字重叠）：每条至少占 MIN_W 宽，靠右放不下就整体左移（真实日期由轴上的小圆点标出）；
 *  同一道里每条的最大宽度＝到下一条起点为止，文字超出省略——条与条之间、条与卡片右缘之间都不会重叠。 */
function scheduleHtml(open, nowStr, hh, mm) {
  const DAYS = 14;
  const MIN_W = 24; // 每条至少占轨道宽度的百分比（窄卡约 110px，够放 6~7 个字）
  const GAP = 1.2; // 同一道相邻两条的间隙（%）
  const MAX_LANES = 3;
  const future = open.filter((x) => x.days_left !== null && x.days_left >= 0 && x.days_left < DAYS)
    .sort((a, b) => a.days_left - b.days_left || String(a.title).localeCompare(String(b.title), 'zh'));
  const overdue = open.filter((x) => x.days_left !== null && x.days_left < 0).length;
  // 当天中午为事件锚点：避免与当天 0 点出发的「现在」线贴在一起
  const xOf = (d) => ((d + 0.5) / DAYS) * 100;
  const lanes = []; // 每道：[{ x, left, ev }]
  let hidden = 0;
  for (const ev of future) {
    const x = xOf(ev.days_left);
    const left = Math.max(0, Math.min(x - 1, 100 - MIN_W));
    let lane = lanes.findIndex((l) => { const last = l[l.length - 1]; return last.left + MIN_W + GAP <= left; });
    if (lane < 0 && lanes.length < MAX_LANES) { lane = lanes.length; lanes.push([]); }
    if (lane < 0) { hidden++; continue; }
    lanes[lane].push({ x, left, ev });
  }
  const evs = [];
  const pins = [];
  let k = 0;
  lanes.forEach((l, li) => l.forEach((c, i) => {
    const room = (i + 1 < l.length ? l[i + 1].left - GAP : 100) - c.left;
    const x = c.ev;
    evs.push(`<button class="tl-ev t-${dlTone(x)}" style="left:${c.left.toFixed(2)}%;max-width:${room.toFixed(2)}%;top:${8 + li * 32}px;--k:${k++}" data-act="dl-open" data-id="${esc(x.pid)}" data-dl="${esc(x.id)}" title="${esc(`${x.pname}：${x.title} · ${x.date}`)}">${esc(x.title)}</button>`);
  }));
  // 轴上的日期圆点：每个有期限的日子一枚（同日多项只画一枚，取最紧的颜色）
  const byDay = new Map();
  for (const x of future) if (!byDay.has(x.days_left)) byDay.set(x.days_left, x);
  for (const [d, x] of byDay) pins.push(`<i class="tl-pin t-${dlTone(x)}" style="left:${xOf(d).toFixed(2)}%"></i>`);
  const nowPct = (((hh + mm / 60) / 24) / DAYS) * 100;
  const axis = Array.from({ length: DAYS / 2 }, (_, i) => {
    const d = new Date();
    d.setDate(d.getDate() + i * 2);
    return `<span>${i === 0 ? '今天' : `${d.getMonth() + 1}/${d.getDate()}`}</span>`;
  }).join('');
  const next = future[0];
  const nextHtml = next ? `<button class="tl-next" data-act="dl-open" data-id="${esc(next.pid)}" data-dl="${esc(next.id)}">
      <span class="tn-badge t-${dlTone(next)}">${next.days_left === 0 ? '今天' : `${next.days_left}<small>天</small>`}</span>
      <span class="tn-body"><b>下一项：${esc(next.title)}</b><i>${esc(next.pname)} · ${esc(next.date)}${next.verified ? '' : ' · 待核对'}</i></span>
      <span class="tn-go">${ICON.arrow}</span></button>`
    : '<div class="tl-next quiet"><span class="tn-badge idle">—</span><span class="tn-body"><b>未来 14 天没有期限</b><i></i></span></div>';
  const style = TL_STYLES.includes(prefs().tlStyle) ? prefs().tlStyle : 'strip'; // 默认日历条（用户 2026-11-30 定）
  const head = (sub) => `<div class="bx-head"><div><div class="bh-t">期限时间轴</div>
        <div class="bh-s">未来 14 天 · ${future.length} 项${overdue ? ` · <span class="t-red">逾期 ${overdue}</span>` : ''}${sub}</div></div>
        <button class="pill" data-act="open-cal">${CAT_ICON.deadline}完整日历</button></div>`;
  if (style !== 'axis') {
    const body = style === 'strip' ? stripHtml(future) : clusterHtml(future, nowPct, nowStr, axis);
    return `<section class="card bx-sched tl-${style}">${head('')}${body}${dayFootHtml(future)}</section>`;
  }
  return `
    <section class="card bx-sched">
      ${head(hidden ? ` · 另有 ${hidden} 项见日历` : '')}
      <div class="tlx">
        <div class="tl-track" style="--tl-h:${20 + Math.max(lanes.length, 1) * 34}px">${evs.join('')}${pins.join('')}
          <div class="tl-now" style="left:${nowPct.toFixed(2)}%"><span class="tl-now-pill">现在 ${nowStr}</span></div>
        </div>
        <div class="tl-axis">${axis}</div>
      </div>
      ${nextHtml}
    </section>`;
}

// ---------------------------------------------------------------- 期限时间轴 · 另两种视图（2026-11-30，设置 → 期限与提醒 切换）
// 两种都「一天只占一个位置」：事项再多也只是那一天的计数变大，不会在轴上互相挤压；选中某天，底部列出当天的期限。

export const TL_STYLES = ['axis', 'strip', 'cluster'];

/** 当前选中的日子：用户点过且那天仍有期限就沿用，否则落到最近一项。 */
function tlSelDay(future) {
  const days = new Set(future.map((x) => x.days_left));
  if (days.has(state.tlDay)) return state.tlDay;
  return future[0]?.days_left ?? null;
}
const dayOf = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return d; };

/** 日历条：14 个日格，日格里按项画细刻度（最紧的在上），有期限的日格铺对应紧急度的底色。 */
function stripHtml(future) {
  const sel = tlSelDay(future);
  const by = new Map();
  for (const x of future) { if (!by.has(x.days_left)) by.set(x.days_left, []); by.get(x.days_left).push(x); }
  const cells = Array.from({ length: 14 }, (_, i) => {
    const d = dayOf(i);
    const l = by.get(i) || [];
    const wk = d.getDay() === 0 || d.getDay() === 6;
    const cls = ['tls-c', l.length && `has t-${dlTone(l[0])}`, i === sel && 'sel', i === 0 && 'today', wk && 'wk', d.getDay() === 1 && i && 'mon'].filter(Boolean).join(' ');
    const tip = l.length ? `${d.getMonth() + 1}/${d.getDate()}：${l.map((x) => x.title).join('；')}` : `${d.getMonth() + 1}/${d.getDate()} 没有期限`;
    return `<button class="${cls}" ${l.length ? `data-act="tl-day" data-d="${i}"` : 'tabindex="-1"'} title="${esc(tip)}" style="--k:${i}">
      <span class="tls-w">${i === 0 ? '今' : WEEK[d.getDay()]}</span><span class="tls-n">${d.getDate()}</span>
      <span class="tls-m">${l.slice(0, 3).map((x) => `<i class="t-${dlTone(x)}"></i>`).join('')}${l.length > 3 ? `<em>+${l.length - 3}</em>` : ''}</span>
    </button>`;
  }).join('');
  return `<div class="tls">${cells}</div>`;
}

/** 聚合轴：保留横轴与「现在」线；每个有期限的日子在轴上立一枚计数圆点，只给选中的那天挂标签。 */
function clusterHtml(future, nowPct, nowStr, axis) {
  const sel = tlSelDay(future);
  const xOf = (d) => ((d + 0.5) / 14) * 100;
  const by = new Map();
  for (const x of future) { if (!by.has(x.days_left)) by.set(x.days_left, []); by.get(x.days_left).push(x); }
  const pins = [...by].map(([d, l], k) => `<button class="tlc t-${dlTone(l[0])}${d === sel ? ' sel' : ''}" style="left:${xOf(d).toFixed(2)}%;--k:${k}" data-act="tl-day" data-d="${d}" title="${esc(l.map((x) => x.title).join('；'))}" aria-label="${esc(`${l[0].date} ${l.length} 项`)}">${l.length}</button>`).join('');
  let label = '';
  if (sel !== null && by.has(sel)) {
    const l = by.get(sel);
    const x = xOf(sel);
    const text = `${l[0].title}${l.length > 1 ? ` 等 ${l.length} 项` : ''}`;
    // 左半边向右展开、右半边向左展开，标签永远在卡片内
    const pos = x < 55 ? `left:calc(${x.toFixed(2)}% - 12px);max-width:calc(${(100 - x).toFixed(2)}% + 12px)` : `right:calc(${(100 - x).toFixed(2)}% - 12px);max-width:calc(${x.toFixed(2)}% + 12px)`;
    label = `<span class="tlc-stem t-${dlTone(l[0])}" style="left:${x.toFixed(2)}%"></span><button class="tl-ev tlc-label t-${dlTone(l[0])}" style="${pos}" data-act="dl-open" data-id="${esc(l[0].pid)}" data-dl="${esc(l[0].id)}" title="${esc(`${l[0].pname}：${l[0].title} · ${l[0].date}`)}">${esc(text)}</button>`;
  }
  return `<div class="tlx">
      <div class="tl-track tlc-track">${label}${pins}
        <div class="tl-now" style="left:${nowPct.toFixed(2)}%"><span class="tl-now-pill">现在 ${nowStr}</span></div>
      </div>
      <div class="tl-axis">${axis}</div>
    </div>`;
}

/** 两种新视图共用的底部：选中那天的第一项用「下一项」同款大行，同日其余项收成一排小胶囊。 */
function dayFootHtml(future) {
  const sel = tlSelDay(future);
  if (sel === null) return '<div class="tl-next quiet"><span class="tn-badge idle">—</span><span class="tn-body"><b>未来 14 天没有期限</b><i></i></span></div>';
  const l = future.filter((x) => x.days_left === sel);
  const [a, ...rest] = l;
  const d = dayOf(sel);
  const when = `${d.getMonth() + 1}月${d.getDate()}日 星期${WEEK[d.getDay()]}`;
  return `<button class="tl-next" data-act="dl-open" data-id="${esc(a.pid)}" data-dl="${esc(a.id)}">
      <span class="tn-badge t-${dlTone(a)}">${sel === 0 ? '今天' : `${sel}<small>天</small>`}</span>
      <span class="tn-body"><b>${sel === future[0].days_left ? '下一项：' : ''}${esc(a.title)}</b><i>${esc(when)} · ${esc(a.pname)}${a.verified ? '' : ' · 待核对'}</i></span>
      <span class="tn-go">${ICON.arrow}</span></button>
    ${rest.length ? `<div class="tl-also"><span class="tl-also-k">同日还有</span>${rest.slice(0, 3).map((x) => `<button class="tl-also-c t-${dlTone(x)}" data-act="dl-open" data-id="${esc(x.pid)}" data-dl="${esc(x.id)}" title="${esc(`${x.pname}：${x.title}`)}">${esc(x.title)}</button>`).join('')}${rest.length > 3 ? `<button class="tl-also-c more" data-act="open-cal">+${rest.length - 3}</button>` : ''}</div>` : ''}`;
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
  const conflicts = (state.doctor?.counts || d.doctor?.counts)?.conflict; // 面板里刚重查过的优先于 board_data 带回的
  const current = currentWork();
  const recs = recommendations(open);
  const stats = Object.fromEntries(CAT_ORDER.map((k) => [k, catStats(k)]));
  const totalActive = CAT_ORDER.reduce((a, k) => a + stats[k].active, 0);
  const runningN = current.filter((r) => r.running).length;
  const unreadN = current.filter((r) => !r.running && r.unread).length;
  const topPendingCat = CAT_ORDER.slice().sort((a, b) => (pendingBy[b] || 0) - (pendingBy[a] || 0))[0];
  const topActiveCat = CAT_ORDER.slice().sort((a, b) => stats[b].active - stats[a].active)[0];

  // 文档识别未就绪（2026-11-26）：没装 MinerU 时 AI 读不了扫描件——晨报卡底部放一枚提示胶囊（不另占一行，
  // 首页保持一屏），点进 设置 → 文档识别；× 不再提示
  const mu = state.doctor?.mineru || d.doctor?.mineru;
  let muHidden = false;
  try { muHidden = localStorage.getItem('lawdesk.hint.mineru') === '1'; } catch { /* */ }
  const muHint = mu && !mu.ready && !muHidden ? `<span class="chip-hint"><button class="chip warn" data-act="open-ocr-setup" title="装上 MinerU 后，AI 才能读懂扫描件、拍照件和图片里的文字">${ICON.scan}扫描件识别未安装</button><button class="chip-x" data-act="hint-mineru-off" title="不再提示（可在 设置 → 文档识别 安装）" aria-label="不再提示">×</button></span>` : '';

  // 新版本（2026-11-26）：服务端查 GitHub 发布仓库，比当前新才出现；点开 设置 → 关于（更新说明与升级方法），
  // × 只忽略这一个版本号，再出更新的版本会重新提示
  const up = d.update;
  let upSkip = '';
  try { upSkip = localStorage.getItem('lawdesk.update.skip') || ''; } catch { /* */ }
  const upHint = up?.status === 'available' && upSkip !== up.latest ? `<span class="chip-hint"><button class="chip" data-act="update-howto" title="当前 ${esc(up.current)}，点开看更新说明与升级方法">${ICON.upgrade}新版本 ${esc(up.latest)}</button><button class="chip-x" data-act="update-skip" data-v="${esc(up.latest)}" title="忽略此版本（可在 设置 → 关于 查看）" aria-label="忽略此版本">×</button></span>` : '';

  // ── 晨报：一句无标点的大字结论 + 一排数字指标（大字号不放标点：全角标点占满一格却只画在角上，
  //    字号一大就成了句中空洞；细节拆成「数字 + 标签」，用竖线分隔代替逗号）。全部来自本地数据，不调用大模型
  const needN = recs.length + unreadN;
  const headline = needN ? `今天有 <b>${needN}</b> 件事等你处理`
    : runningN ? `<b>${runningN}</b> 个会话正在推进`
      : '今天很清静';
  const facts = [];
  if (todayN) facts.push({ n: todayN, label: '项期限今天届满', tone: 'red', act: 'data-act="open-cal"' });
  else if (overdue) facts.push({ n: overdue, label: '项期限逾期未结', tone: 'red', act: 'data-act="open-cal"' });
  if (week && !todayN) facts.push({ n: week, label: `项期限 ${soonDays()} 天内`, tone: 'orange', act: 'data-act="open-cal"' });
  if (pending) facts.push({ n: pending, label: '件材料待归集', tone: 'clay', act: `data-act="go-cat" data-cat="${topPendingCat}" data-tab="intake"` });
  if (runningN) facts.push({ n: runningN, label: '个会话运行中', tone: 'run' });
  if (unreadN) facts.push({ n: unreadN, label: '个会话待查看', tone: 'ok' });
  facts.push({ n: totalActive, label: '个在办项目', sub: CAT_ORDER.filter((k) => stats[k].active).map((k) => `<span>${CAT_LABEL[k]} ${stats[k].active}</span>`).join(''),
    act: `data-act="go-cat" data-cat="${topActiveCat}"` });
  const factsHtml = facts.map((f) => `<${f.act ? 'button' : 'div'} class="bf ${f.tone ? `t-${f.tone}` : ''}" ${f.act || ''}>
      <b>${f.n}</b><span class="bf-l">${f.label}</span>${f.sub ? `<span class="bf-sub">${f.sub}</span>` : ''}</${f.act ? 'button' : 'div'}>`).join('');
  const brief = `
    <section class="card hero bx-brief">
      <div class="br-top">
        <span class="av">${ICON.spark}</span>
        <div class="br-who"><b>工作台晨报</b><span>${cnDate(t, false)} 星期${WEEK[now.getDay()]} · ${nowStr} 更新</span></div>
      </div>
      <h2 class="br-head">${headline}</h2>
      <div class="br-facts">${factsHtml}</div>
      ${digestStripHtml()}
      <div class="br-foot">
        <div class="br-chips">
          ${upHint}${muHint}
          ${pending ? `<button class="chip" data-act="go-cat" data-cat="${topPendingCat}" data-tab="intake">${CAT_ICON.intake}去归集 ${pending} 件</button>` : ''}
          <button class="chip" data-act="dl-new">${CAT_ICON.deadline}登记期限</button>
          ${mailChip(d.inbox)}
        </div>
        <button class="br-link" data-act="go-cat" data-cat="${topActiveCat}">查看全部项目 ${ICON.arrow}</button>
      </div>
    </section>`;

  // ── 接下来处理（首行为焦点行：黑主药丸）
  const KIND_ICON = { intake: CAT_ICON.intake, deadline: CAT_ICON.deadline, mail: ICON.mail, reply: ICON.mail, draft: ICON.mail, prep: ICON.spark };
  const recHtml = `
    <section class="live recommendations bw-col">
      <div class="card-title bx-head"><div><div class="bh-t">接下来处理${recs.length ? `<span class="cnt">${recs.length}</span>` : ''}</div>
        <div class="bh-s">收件、新建、归集与期限</div></div></div>
      ${recs.length ? `<div class="live-scroll">${recs.map((r) => {
        const p = r.p;
        const cat = r.cat || catKey(p.category);
        const title = p ? `${p.name}${r.rel ? ` / ${itemLabel(r.rel)}` : ''}` : r.name;
        return `<button class="live-row rec-row" data-act="rec-open" data-id="${esc(p?.id || '')}" data-rel="${esc(r.rel || '')}" data-cat="${esc(r.cat || '')}" data-kind="${esc(r.kind)}" data-mail="${esc(r.mail || '')}" data-prep="${esc(r.prep || '')}" title="${esc(title)}">
        <span class="m-ico sm" style="--tc:var(--cat-${cat})">${KIND_ICON[r.kind] || CAT_ICON[cat] || CAT_ICON.other}</span>
        <span class="live-name">${esc(r.name)}</span>
        <span class="rec-reason" title="${esc(r.reason)}">${esc(r.reason)}</span>
        <span class="rec-go">${esc(r.action)}</span>
      </button>`;
      }).join('')}</div>` : `<div class="bx-empty">${ICON.check}<span>暂无待办</span></div>`}
    </section>`;

  // ── 点阵统计卡：在办合计 / 待归集；刻度尺＝未来 14 天期限分布 / 四分类待归集分布（真实数据）
  const dlBars = Array.from({ length: 14 }, (_, i) => open.filter((x) => x.days_left === i).length);
  const dlMax = Math.max(1, ...dlBars);
  const n14 = dlBars.reduce((a, b) => a + b, 0);
  const pMax = Math.max(1, ...CAT_ORDER.map((k) => pendingBy[k] || 0));
  const stat1 = `
    <section class="atlas-stat green bx-s1" data-act="go-cat" data-cat="${topActiveCat}" role="button" tabindex="0" title="进入${CAT_LABEL[topActiveCat]}">
      <div class="as-top"><span class="as-label">在办项目</span><span class="as-go">${ICON.upRight}</span></div>
      <div class="mx-num">${mxNum(totalActive)}</div>
      <div class="as-mid"><span class="as-pill">${runningN ? `${runningN} 运行中` : '稳定推进'}</span><span class="as-note">14 天内 ${n14} 项期限</span></div>
      ${ruler(56, 4, (i) => (i % 4 === 1 || i % 4 === 2 ? dlBars[Math.floor(i / 4)] / dlMax : 0), '未来 14 天，每天的期限')}
    </section>`;
  const stat2 = `
    <section class="atlas-stat clay bx-s2" data-act="go-cat" data-cat="${topPendingCat}" data-tab="intake" role="button" tabindex="0" title="去${CAT_LABEL[topPendingCat]}中转站归集">
      <div class="as-top"><span class="as-label">材料待归集</span><span class="as-go">${ICON.upRight}</span></div>
      <div class="mx-num">${mxNum(pending)}</div>
      <div class="as-mid"><span class="as-pill">${pending ? '今天清空' : '已清空'}</span><span class="as-note">${CAT_ORDER.filter((k) => pendingBy[k]).length} 个中转站有材料</span></div>
      ${ruler(56, 14, (i) => { const k = CAT_ORDER[Math.floor(i / 14)]; const n = pendingBy[k] || 0; return n && i % 14 >= 5 && i % 14 <= 8 ? n / pMax : 0; }, '四个中转站的待归集材料')}
    </section>`;

  // ── 正在处理（Today's priorities 式：状态环 + 两行正文 + 状态药丸 + 打开）
  const curHtml = `
    <section class="live current-work bw-col">
      <div class="card-title bx-head"><div><div class="bh-t">正在处理${runningN + unreadN ? `<span class="cnt run">${runningN + unreadN}</span>` : ''}</div>
        <div class="bh-s">${runningN} 运行中 · ${unreadN} 待查看</div></div></div>
      ${current.length ? `<div class="live-scroll">${current.map((r) => {
        const p = r.p;
        const s = r.session;
        const cat = catKey(p.category);
        const name = s?.title || p.name;
        const where = s?.item_rel ? `${p.name} / ${itemLabel(s.item_rel)}` : p.name;
        const reason = `${where}${r.updated ? ` · ${timeAgo(r.updated)}` : ''}`;
        const subTip = s?.running_subagents ? ` · 含 ${s.running_subagents} 个子智能体活跃` : '';
        return `<button class="live-row current-row" data-act="current-open" data-id="${esc(p.id)}" data-task="${esc(s?.task_id || '')}" title="${esc(where + subTip)}">
        <span class="cw-ring ${r.running ? 'run' : r.unread ? 'ok' : ''}">${r.unread && !r.running ? ICON.check : ''}</span>
        <span class="cw-body"><span class="live-name">${esc(name)}</span><span class="rec-reason">${esc(reason)}</span></span>
        <span class="cat-tag" style="--tc:var(--cat-${cat})">${esc(CAT_LABEL[cat] || '其他')}</span>
        ${r.running ? `<span class="st st-run" title="${esc(s?.running_subagents ? `含 ${s.running_subagents} 个子智能体活跃` : '运行中')}">${RUN_LABEL}</span>` : r.unread ? '<span class="st st-review ok-label">待查看</span>' : '<span class="st">继续</span>'}
        <span class="rec-go">打开</span>
      </button>`;
      }).join('')}</div>` : `<div class="bx-empty">${ICON.check}<span>没有运行中或待查看的会话</span></div>`}
    </section>`;

  setHtml($('view'), `
    <div class="bx">${brief}${stat1}${stat2}${scheduleHtml(open, nowStr, hh, mm)}
      <section class="card bx-work">${curHtml}${recHtml}</section>${quotaCardHtml()}</div>
    ${conflicts ? `<button class="doctor-warn" data-act="open-doctor">⚠ 有 ${conflicts} 个技能设置可能让文件放错位置，点此查看</button>` : ''}`);
  if (calModalOpen()) renderCalModal(); // 期限日历弹窗开着时跟随数据刷新（内容未变不重绘）
  digestAfterRender(); // 简报卡限高检测：内容超出就挂底部渐隐（dg-clipped）
  // 动效钩子：入场 stagger + 点阵点亮 + 刻度生长（sig=首页关键计数，未变不重播，轮询静默）
  animateIfChanged('home', `${totalActive}|${pending}|${current.length}|${recs.length}`);
}


// ---------------------------------------------------------------- 期限日历弹窗（首页精简：月历与议程不再常驻首页）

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
  const offset = (first.getDay() + 6) % 7; // 周一起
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
      <span class="cal-num">${day.getDate()}</span>
      ${items.length ? `<span class="cal-items">${items.slice(0, 2).map((x) => `<span class="cal-chip t-${dlTone(x)}">${esc(x.title)}</span>`).join('')}${items.length > 2 ? `<span class="cal-more">+${items.length - 2}</span>` : ''}</span>
      <span class="cal-dots">${items.slice(0, 4).map((x) => `<i class="t-${dlTone(x)}"></i>`).join('')}</span>` : ''}
    </button>`);
  }
  return `
    <div class="cal-head">
      <div class="card-title" style="margin:0">期限日历</div>
      <div class="cal-nav">
        <button class="icon-btn xs" data-act="cal-prev" title="上个月">‹</button>
        <b class="cal-month">${y} 年 ${m} 月</b>
        <button class="icon-btn xs" data-act="cal-next" title="下个月">›</button>
        ${state.calMonth !== t.slice(0, 7) || state.calDay !== t ? '<button class="btn xs ghost" data-act="cal-today">今天</button>' : ''}
      </div>
      <button class="btn xs primary" data-act="dl-new" >＋ 登记期限</button>
    </div>
    <div class="cal-week">${['一', '二', '三', '四', '五', '六', '日'].map((w) => `<span class="cal-w">${w}</span>`).join('')}</div>
    <div class="cal-grid">${cells.join('')}</div>
    <div class="cal-legend"><span><i class="t-over"></i>逾期 / 3 日内</span><span><i class="t-orange"></i>7 日内</span><span><i class="t-yellow"></i>15 日内</span><span><i class="t-normal"></i>更远</span><span><i class="t-done"></i>已办结</span></div>`;
}

/** 日历翻月：delta=-1 上个月 / +1 下个月。 */
function shiftMonth(delta) {
  const [y, m] = state.calMonth.split('-').map(Number);
  state.calMonth = ymd(new Date(y, m - 1 + delta, 1)).slice(0, 7);
  renderCalModal();
}

function agendaRow(x, showDate = true) {
  return `<div class="ag-row ${dlDone(x) ? 'done' : ''}">
    <button class="ag-main" data-act="dl-open" data-id="${esc(x.pid)}" data-dl="${esc(x.id)}" title="管理「${esc(x.pname)}」的期限">
      ${showDate ? `<span class="ag-date"><b>${parseYmd(x.date).getDate()}</b><i>${parseYmd(x.date).getMonth() + 1}月</i></span>` : ''}
      <span class="ag-bar t-${dlTone(x)}"></span>
      <span class="ag-body">
        <span class="ag-title">${esc(x.title)}${x.verified ? '' : '<span class="badge warn-badge" title="日期未回原件核对">待核对</span>'}</span>
        <span class="ag-meta"><span class="cat-dot" style="background:var(--cat-${x.cat})"></span>${esc(x.pname)}</span>
      </span>
      <span class="ag-days t-${dlTone(x)}">${daysLabel(x)}</span>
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
  const sess = p.sessions || [];
  const unread = new Set(p.unread_sessions || []);
  const target = (taskId && sess.find((s) => s.task_id === taskId)) || sess.find((s) => s.running) || sess.find((s) => unread.has(s.task_id)) || sess[0];
  if (!target) return go('proj', { pid: p.id });
  toInject({ type: 'lawdesk:open-session', root: p.root, task_id: target.task_id });
  toast('正在切换会话…', 1800);
}

on({
  'tl-day': (el) => { state.tlDay = Number(el.dataset.d); renderHome(); },
  'cal-prev': () => shiftMonth(-1),
  'cal-next': () => shiftMonth(1),
  'cal-today': () => { state.calDay = todayStr(); state.calMonth = state.calDay.slice(0, 7); renderCalModal(); },
  'cal-day': (el) => {
    state.calDay = el.dataset.date;
    if (el.dataset.date.slice(0, 7) !== state.calMonth) state.calMonth = el.dataset.date.slice(0, 7);
    renderCalModal();
  },
  'open-cal': () => { if (!state.calDay) state.calDay = todayStr(); state.calMonth = state.calDay.slice(0, 7); renderCalModal(); },
  // 正在处理：精确打开当前行对应的会话；接下来处理：进入项目/事项或归集页。
  'current-open': (el) => { const p = findProject(el.dataset.id); if (p) openProjectSession(p, el.dataset.task || ''); },
  'rec-open': (el) => {
    if (el.dataset.kind === 'intake') return go('cat', { cat: el.dataset.cat, tab: 'intake' });
    if (el.dataset.kind === 'mail') return openMailModal(el.dataset.mail);
    if (el.dataset.kind === 'reply') return openReplyModal(el.dataset.mail);
    if (el.dataset.kind === 'draft') return openDraftModal(el.dataset.mail);
    if (el.dataset.kind === 'prep') return openPrepRun(el.dataset.prep);
    const p = findProject(el.dataset.id);
    if (!p) return;
    const rel = el.dataset.rel || '';
    consumeNext(p.id, rel);
    go(rel ? 'item' : 'proj', { pid: p.id, rel });
  },
  // 兼容旧入口；会话目标统一为：正在跑 → 未读 → 最新。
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
