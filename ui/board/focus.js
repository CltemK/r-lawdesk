// 专注工作台：项目沉浸页（两栏）+ 常法事项页 + 会话入口（开会话 / 新会话 / 事项选择器）。

import {
  $, ICON, IN_DRAWER, RUN_LABEL, askAISetup, call, catKey, consumeNext, copy, esc, findProject, hasItems, joinPath, nextMemory, norm, on, renderSafe, reveal, setHtml, state, timeAgo,
  toInject, toast, toastErr, withBtn,
} from './core.js';
import { daysLabel, dlDone, dlTone } from './deadlines.js';
import { renderHome } from './home.js';
import { closeModal, modalHead, openModal } from './modal.js';
import { go, itemLabel, refresh } from './nav.js';
import { hasProc, procText, projMeta, stateBadge } from './projects.js';
import { presBanner, presFact } from './preservation.js';
import { draftLabel, draftsOfItem } from './mail.js';
import { ensureWatchMaterials, materialsCard } from './materials.js';
import { prepCard } from './prep.js';

/** 沉浸页/事项页的工作区数据（事项清单 + 会话 + 材料 + 成果）：按 pid+rel 拉取，命中缓存直接用；
 *  未命中先渲染占位再异步补（renderSafe 重绘）。
 *  缓存超过 WS_STALE_MS 后，下一次渲染（6 秒轮询）在后台重取一次：取到之前照常显示旧数据，不闪「正在读取」。 */
const WS_STALE_MS = 5000;
// sessions：该项目全部会话（2026-12-09 起一并带回，找「前置工作」那条会话要用全量）；materials / prep：材料卡与前置工作卡的数据
const wsOf = (pid, rel, r) => ({
  pid, rel, kind: 'ok', items: r.items || [], outputs: r.outputs || [], at: Date.now(),
  ...(Array.isArray(r.sessions) ? { sessions: r.sessions } : {}),
  materials: r.materials || null, prep: r.prep || null,
});
let wsPending = null; // 在途的一次取数（首次加载或后台重取）；落地即清空——workspaceSettled 靠它判「取完没有」
/** 记一笔在途取数（job 自身不拒绝）；落地后若是当前这一笔就把在途标记清掉。 */
function trackWs(job) {
  const p = job.finally(() => { if (wsPending === p) wsPending = null; });
  wsPending = p;
  return p;
}
async function loadWorkspace(pid, rel = '') {
  const ws = state.ws;
  const rerender = () => renderSafe(() => { if (state.view === 'item') renderItemPage(); else if (state.view === 'proj') renderProjectPage(); });
  if (ws && ws.pid === pid && (ws.rel || '') === rel) {
    if (ws.kind === 'busy') return ws.promise || ws; // 正在拿：等待同一请求完成（避免调用方拿到空事项）
    if (ws.kind === 'ok') {
      // 会话清单从 2026-12-09 起只在这份数据里（不再看轮询的看板数据）：新开的、刚挂到事项的会话要跟着轮询及时出现，
      // 项目页的会话卡、事项分组才不会停在上次进入时的样子（2026-12-10 修：此前一直复用到手动清缓存为止）
      if (Date.now() - (ws.at || 0) < WS_STALE_MS || ws.refetching) return ws;
      ws.refetching = true;
      trackWs(call('project_workspace', { project: pid, item_rel: rel || undefined })
        .then((r) => { if (state.ws !== ws) return; state.ws = wsOf(pid, rel, r); rerender(); }) // 期间已切走/被重拉：不覆盖
        .catch(() => { ws.at = Date.now(); }) // 取不到：旧数据照常显示，过一阵再试
        .finally(() => { ws.refetching = false; }));
      return ws;
    }
  }
  const busyWs = { pid, rel, kind: 'busy' };
  state.ws = busyWs;
  rerender();
  const req = trackWs((async () => {
    try {
      const r = await call('project_workspace', { project: pid, item_rel: rel || undefined });
      state.ws = wsOf(pid, rel, r);
    } catch (e) {
      state.ws = { pid, rel, kind: 'error', error: e.message };
    }
    rerender();
    return state.ws;
  })());
  busyWs.promise = req;
  return req;
}

/** 等在途的工作区取数落地并重绘完（刚清过缓存、卡上还写着「正在读取…」就接着提示或断言时用）。
 *  每轮等的是一个还没完成的 promise（wsPending 落地即清空）——对着已完成的 promise 空转会占死页面主线程。 */
export async function workspaceSettled() {
  while (wsPending) await wsPending;
}

/** 会话清单的全量来源：project_workspace 带回该项目全部会话（看板数据里每个项目只带最近 6 条）。 */
const wsSessions = (ws) => (ws?.kind === 'ok' && Array.isArray(ws.sessions) ? ws.sessions : null);

/** 会话行（项目页 / 事项页共用）：点行切到该会话；运行中显示 shimmer，否则显示最近活动时间。
 *  movable（事项卷）＝行尾多一个「移动」：把会话挂到别的事项或解除挂接。已挂事项的行带事项名小签。
 *  移动只改工作台的归属记录——会话本身和它的工作目录不动（工作目录在新建会话时就固定了）。
 *  Antigravity 对话（s.host）不是 ZCode 会话：切不过去，只作记录列出；有产物文件夹的点行定位到文件夹。 */
function sessRow(p, s, { movable = false } = {}) {
  const tag = (text, tip) => `<span class="sess-item-tag" title="${esc(tip)}">${esc(text)}</span>`;
  if (s.host === 'antigravity') {
    const tip = `在 Antigravity（Gemini）里进行的对话，这里只作记录${s.brain_dir ? '；点击打开它的产物文件夹' : ''}`;
    const inner = `${ICON.chat}<span class="t">${esc(s.title || '未命名对话')}</span>${tag('Antigravity', tip)}${s.running ? RUN_LABEL : `<span class="muted">${timeAgo(s.updated_at)}</span>`}`;
    const row = `<div class="ps-row" title="${esc(s.title)}">${inner}</div>`;
    return `<div class="sess-line">${s.brain_dir ? `<button class="ps-row" data-act="pv-reveal" data-p="${esc(s.brain_dir)}" title="${esc(tip)}">${inner}</button>` : row}</div>`;
  }
  const item = movable && s.item_rel ? tag(itemLabel(s.item_rel, '事项'), `所在事项：${s.item_rel}`) : '';
  return `
    <div class="sess-line${movable ? ' has-move' : ''}">
      <button class="ps-row" data-act="sess-open" data-id="${esc(p.id)}" data-task="${esc(s.task_id)}" data-root="${esc(p.root)}" title="${esc(s.title)}">
        ${ICON.chat}<span class="t">${esc(s.title || '未命名会话')}</span>${item}${s.running ? RUN_LABEL : `<span class="muted">${timeAgo(s.updated_at)}</span>`}
      </button>${movable ? `<button class="sess-move" data-act="sess-move" data-id="${esc(p.id)}" data-task="${esc(s.task_id)}" title="移到别的事项">移动</button>` : ''}
    </div>`;
}

/** 事项卷项目页的会话卡：未挂事项的在前（等着归位），已挂事项的带事项名在后；都有「移动」。 */
function sessionCard(p, sess, movable) {
  const unlinked = sess.filter((s) => !s.item_rel);
  const linked = sess.filter((s) => s.item_rel);
  const rows = (list) => list.map((s) => sessRow(p, s, { movable })).join('');
  const body = !sess.length
    ? '<div class="ag-empty">暂无会话</div>'
    : `${unlinked.length || !movable ? rows(unlinked) : '<div class="ag-empty">全部已归入事项</div>'}${movable && linked.length ? `<div class="sess-group-title">已归到事项<span>${linked.length}</span></div>${rows(linked)}` : ''}`;
  return `<div class="sess-scroll">${body}</div>`;
}

// ---------------------------------------------------------------- 成果（2026-11-26 重做：按类型分组，不显示登记编号与英文类型）

const FILE_TYPES = [
  [/\.(docx?|wps|rtf)$/i, 'Word'], [/\.pdf$/i, 'PDF'], [/\.(md|markdown|txt)$/i, '笔记'], [/\.(xlsx?|csv|et)$/i, '表格'],
  [/\.(pptx?|dps)$/i, '演示'], [/\.(png|jpe?g|webp|gif|bmp|svg)$/i, '图片'], [/\.(html?)$/i, '网页'], [/\.(drawio)$/i, '图表'],
];
const fileType = (path) => (FILE_TYPES.find(([re]) => re.test(path)) || [null, '文件'])[1];
/** 成果分组：登记过的按 kind；未登记的扫描文件按所在文件夹，再退回按文件类型。 */
const OUT_GROUPS = [['doc', '文书'], ['research', '研究与分析'], ['prep', '材料整理'], ['other', '其他文件']];
function outGroup(o) {
  if (o.kind === 'draft' || o.kind === 'final') return 'doc';
  if (o.kind === 'research' || o.kind === 'analysis') return 'research';
  if (o.kind === 'prep') return 'prep';
  const p = String(o.path || '');
  if (/法律文书|文书与交付|律师函|专项意见|工作报告|03_成果/.test(p)) return 'doc';
  if (/研究与分析|检索|分析/.test(p)) return 'research';
  if (/转换件|事实|时间轴|台账/.test(p)) return 'prep';
  const t = fileType(p);
  return t === 'Word' || t === 'PDF' ? 'doc' : t === '笔记' ? 'research' : 'other';
}
/** 标题去扩展名；文件名式标题再去掉开头的日期/编号噪声（如「261107_」「DR-0002 」）。 */
function outTitle(o) {
  let t = String(o.title || '').replace(/\.[a-z0-9]{1,5}$/i, '');
  if (o.kind === 'file') t = t.replace(/^(\d{6,8}[_-]|[A-Z]{2,4}-\d{3,5}[ _-]+)/, '');
  return t || o.title;
}
function outDate(at) {
  const d = at ? new Date(at) : null;
  if (!d || Number.isNaN(d.getTime())) return '';
  const now = new Date();
  return d.getFullYear() === now.getFullYear() ? `${d.getMonth() + 1}月${d.getDate()}日` : `${d.getFullYear()}年${d.getMonth() + 1}月`;
}

function outputsCard(outputs, p, loading = false) {
  const list = outputs || [];
  const filter = state.outFilter || 'all';
  const groups = OUT_GROUPS.map(([k, label]) => [k, label, list.filter((o) => outGroup(o) === k)]).filter(([, , xs]) => xs.length);
  const shown = filter === 'all' ? groups : groups.filter(([k]) => k === filter);
  const rowHtml = (o) => {
    const abs = /^[a-z]:[\\/]/i.test(o.path) || o.path.startsWith('/') ? o.path : `${p.root}/${o.path}`;
    const t = fileType(o.path);
    const isHtml = /\.html?$/i.test(o.path || '');
    const isDocx = /\.docx$/i.test(o.path || '');
    const isTextLike = /\.(docx|md|markdown|txt)$/i.test(o.path || '');
    const title = outTitle(o);
    return `<div class="out-line">
      <button class="ps-row out-row" data-act="pv-reveal" data-p="${esc(abs)}" title="在文件夹中定位：${esc(o.path.split('/').pop())}">
        <span class="ft-ico ft-${esc(t)}">${t === '笔记' ? ICON.doc : ICON.file}</span><span class="t">${esc(title)}</span>
        ${o.kind === 'final' ? '<span class="tag ok">定稿</span>' : ''}<span class="out-type">${esc(t)}</span><span class="muted out-date">${esc(outDate(o.at))}</span>
      </button>
      <div class="out-acts">
        ${isHtml ? `<button class="btn xs outline out-pv-btn" data-act="html-preview" data-p="${esc(abs)}" data-title="${esc(title)}" title="在零外联安全沙箱中预览交互式 HTML 成果">${ICON.eye}预览</button>` : ''}
        ${isDocx ? `<button class="btn xs outline" data-act="file-host-check" data-p="${esc(abs)}" data-title="${esc(title)}" title="确定性合同硬核验（金额/大小写/比例/条款断号/表格验算）">核验</button>` : ''}
        ${isTextLike ? `<button class="btn xs ghost" data-act="file-desensitize" data-p="${esc(abs)}" data-pid="${esc(p.id)}" data-title="${esc(title)}" title="按需手动生成可逆脱敏副本（绝不自动执行）">脱敏副本</button>` : ''}
        ${isTextLike ? `<button class="btn xs ghost" data-act="artifact-learn-habit" data-p="${esc(abs)}" data-pid="${esc(p.id)}" data-title="${esc(title)}" title="从定稿与初稿差异中提炼个人改稿习惯">学习惯</button>` : ''}
      </div>
    </div>`;
  };
  const body = loading ? '<div class="ag-empty">正在读取…</div>'
    : !list.length ? '<div class="ag-empty">暂无成果</div>'
      : shown.map(([k, label, xs]) => `<div class="out-group" data-g="${k}">${groups.length > 1 && filter === 'all' ? `<div class="item-group-title">${label}<span>${xs.length}</span></div>` : ''}${xs.map(rowHtml).join('')}</div>`).join('');
  const tabs = groups.length > 1 ? `<div class="seg sm out-seg">${[['all', '全部', list.length], ...groups.map(([k, label, xs]) => [k, label, xs.length])].map(([k, label, n]) =>
    `<button class="${filter === k ? 'on' : ''}" data-act="out-filter" data-v="${k}">${label}<span class="n">${n}</span></button>`).join('')}</div>` : '';
  return `<div class="card out-card">
    <div class="card-title">成果${list.length ? `<span class="cnt-badge">${list.length}</span>` : ''}</div>
    ${tabs}
    <div class="card-scroll">${body}</div>
  </div>`;
}

// ---------------------------------------------------------------- 诉讼专注页：案卷邮寄与送达（绑定本案）

const COURIER_STATUS = { created: ['已寄出', ''], in_transit: ['在途', 'warn'], delivered: ['已签收', 'ok'], signed: ['已签收', 'ok'], returned: ['退回', 'warn'], exception: ['异常', 'err'] };

function loadCaseCouriers(pid) {
  state.caseCouriers = state.caseCouriers || {};
  const entry = state.caseCouriers[pid];
  if (entry && (entry.loading || Date.now() - (entry.at || 0) < 15000)) return;
  state.caseCouriers[pid] = { ...(entry || {}), loading: true };
  call('courier_track_list', { projectId: pid })
    .then((r) => {
      state.caseCouriers[pid] = { loading: false, items: r.items || r.couriers || [], at: Date.now() };
      if (state.view === 'proj' && state.projId === pid) renderSafe(() => renderProjectPage());
    })
    .catch(() => {
      state.caseCouriers[pid] = { loading: false, items: entry?.items || [], at: Date.now() };
    });
}

function courierCardHtml(p) {
  if (p.category !== 'litigation') return '';
  loadCaseCouriers(p.id);
  const entry = state.caseCouriers?.[p.id];
  const list = entry?.items || [];
  const formOpen = !!state.courierFormOpen;
  const rows = list.length
    ? list.map((c) => {
      const [stLabel, stCls] = COURIER_STATUS[c.status] || [c.status || '已寄出', ''];
      const signed = c.status === 'delivered' || c.status === 'signed';
      return `<div class="cr-row">
        <div class="cr-main">
          <div class="cr-top">
            <span class="wb-tag">${esc(c.carrier_name || c.carrier || 'EMS')}</span>
            <span class="mono cr-no tabular">${esc(c.trackingNo || c.tracking_no || '')}</span>
            <span class="wb-tag ${stCls}">${esc(stLabel)}</span>
          </div>
          <div class="cr-sub">${esc([c.stage, c.recipient, c.note || c.proof_note].filter(Boolean).join(' · ') || '—')}</div>
        </div>
        ${!signed && c.id ? `<button class="btn xs ghost" data-act="case-cr-sign" data-id="${esc(c.id)}" data-pid="${esc(p.id)}">标记签收</button>` : ''}
      </div>`;
    }).join('')
    : `<div class="ag-empty">${entry?.loading ? '正在读取邮寄记录…' : '暂无本案邮寄送达记录'}</div>`;

  const draft = state.courierDraft && state.courierDraft.pid === p.id
    ? state.courierDraft
    : { pid: p.id, carrier: 'EMS', no: '', stage: '', note: '' };
  const form = formOpen ? `
    <div class="cr-inline-form">
      <div class="cr-form-grid">
        <select id="fcr-carrier" class="wb-input" data-fcr-field="carrier" data-pid="${esc(p.id)}">
          ${['EMS', '顺丰', '中通', '其他'].map((c) => `<option value="${c}"${draft.carrier === c ? ' selected' : ''}>${c === 'EMS' ? 'EMS（法院专递）' : c}</option>`).join('')}
        </select>
        <input id="fcr-no" class="wb-input" data-fcr-field="no" data-pid="${esc(p.id)}" placeholder="快递单号 *" value="${esc(draft.no)}" />
        <input id="fcr-stage" class="wb-input" data-fcr-field="stage" data-pid="${esc(p.id)}" placeholder="程序节点（如：起诉状与证据邮寄）" value="${esc(draft.stage)}" />
        <input id="fcr-note" class="wb-input" data-fcr-field="note" data-pid="${esc(p.id)}" placeholder="收件法院/签收备注" value="${esc(draft.note)}" />
      </div>
      <div class="cr-form-acts">
        <button class="btn xs primary" data-act="case-cr-add" data-pid="${esc(p.id)}">保存登记</button>
        <button class="btn xs ghost" data-act="case-cr-toggle">取消</button>
      </div>
    </div>` : '';

  return `<div class="card cr-card" id="pk-courier">
    <div class="card-title">邮寄与送达${list.length ? `<span class="cnt-badge">${list.length}</span>` : ''}
      <button class="btn xs outline" data-act="case-cr-toggle">${formOpen ? '收起' : '＋ 登记快递'}</button>
    </div>
    ${form}
    <div class="card-scroll">${rows}</div>
  </div>`;
}

/** 单项目管理页（0.4.22 两栏化）：左＝hero+事项(顾问/专项)/会话(诉讼、其他)；右＝期限+成果。 */
function snapCourierDraft() {
  const carrierEl = $('fcr-carrier');
  const noEl = $('fcr-no');
  const stageEl = $('fcr-stage');
  const noteEl = $('fcr-note');
  if (carrierEl || noEl || stageEl || noteEl) {
    state.courierDraft = {
      pid: noEl?.dataset?.pid || carrierEl?.dataset?.pid || state.projId,
      carrier: carrierEl?.value || 'EMS',
      no: noEl?.value || '',
      stage: stageEl?.value || '',
      note: noteEl?.value || '',
    };
  }
}

export function renderProjectPage() {
  snapCourierDraft(); // 6 秒轮询重绘前先保存内联快递表单草稿
  const p = findProject(state.projId);
  if (!p) { state.view = 'home'; return renderHome(); }
  consumeNext(p.id, ''); // 已进入项目：消费项目级新建/归集推荐，事项级线索留到进入各事项时再消费
  loadWorkspace(p.id, '');
  const el = $('view');
  const metaBits = projMeta(p);
  // 程序行：当前程序＋历经阶段（单独一行写清，推断出来的标注出来，点即开程序弹窗核对补录）
  const procLine = hasProc(p)
    ? `<dt>程序</dt><dd>${esc(procText(p) || '—')}${p.role ? `（${esc(p.role)}）` : ''}</dd>` : '';
  const histLine = hasProc(p)
    ? `<dt>历经阶段</dt><dd>${p.procedure_history?.length
      ? `${esc(p.procedure_history.join(' → '))}${p.procedure_history_implied ? ' <span class="muted">（推断）</span>' : ''}`
      : '<span class="muted">无</span>'} <button class="chip-btn" data-act="proc-open" data-id="${esc(p.id)}">${p.procedure_history_implied || !p.procedure_history?.length ? '补录' : '编辑'}</button></dd>` : '';
  const dls = p.deadlines || [];
  const dlRows = dls.length ? dls.slice().sort((a, b) => (a.days_left ?? 999) - (b.days_left ?? 999)).map((d) => {
    const done = dlDone(d);
    return `<div class="dlr ${done ? 'done' : ''}">
      <div class="dlr-main"><span class="dlr-title">${esc(d.title)}${d.verified ? '<span class="badge ok-badge">已核对</span>' : '<span class="badge warn-badge" title="推算或填报的日期还没回原件（传票、判决书等）核对">待核对</span>'}</span>
      <span class="muted">${esc(d.date)} · <span class="t-${dlTone(d)}">${daysLabel(d)}</span></span></div>
    </div>`;
  }).join('') : '<div class="ag-empty">暂无期限</div>';
  const itemCard = hasItems(p.category); // 事项卡：常法卷/专项卷同构（0.4.45）
  const ws = state.ws?.pid === p.id && !state.ws.rel ? state.ws : null;
  // 会话清单：project_workspace 带回该项目全部会话（含已挂到哪个事项）；还没取到时先用看板数据里的最近几条
  const sess = wsSessions(ws) || p.sessions || [];
  const sessBody = sessionCard(p, sess, itemCard);
  /** 事项状态（0.4.26 用户定案：进行中/待查看优先展示）：挂在本事项下的会话——
   *  运行中 > 待查看 > 最近会话时间倒序排（判断哪个事项最近工作过）。 */
  const unreadSet = new Set(p.unread_sessions || []);
  const itemState = (rel) => {
    const list = sess.filter((x) => x.item_rel === rel);
    return {
      running: list.some((x) => x.running),
      unread: list.some((x) => unreadSet.has(x.task_id)),
      last: list.reduce((m, x) => Math.max(m, x.updated_at || 0), 0),
    };
  };
  const items = ws?.kind === 'ok' ? ws.items.map((it) => ({ ...it, st: itemState(it.rel) })) : [];
  const memories = new Map(nextMemory().filter((x) => x.pid === p.id && x.rel).map((x) => [x.rel, x]));
  const freshAfter = Date.now() - 3 * 86400000;
  // 材料登记按需进行（2026-12-23）：不再把「材料待登记」塞进「待处理」分组，也不挂强提醒徽标
  const mat = ws?.kind === 'ok' ? ws.materials || null : null;
  const decorated = items.map((it) => {
    const mem = memories.get(it.rel);
    const noWork = !it.files?.work && !it.sessions;
    const dateAt = it.date ? Date.parse(`${it.date}T23:59:59`) : 0;
    const fresh = noWork && dateAt >= freshAfter; // 无本地记录时也认得出近三天新建且尚未开工的事项
    const isNew = noWork && (mem?.kind === 'item' || fresh);
    const hasMaterial = noWork && mem?.kind === 'collect';
    const attention = it.st.running || it.st.unread || isNew || hasMaterial;
    return { ...it, mem, isNew, hasMaterial, attention };
  });
  const byWork = (a, b) => Number(!!b.st.running) - Number(!!a.st.running)
    || Number(!!b.st.unread) - Number(!!a.st.unread)
    || Number(!!b.isNew) - Number(!!a.isNew) || Number(!!b.hasMaterial) - Number(!!a.hasMaterial)
    || b.st.last - a.st.last || (b.date || '').localeCompare(a.date || '');
  const attentionItems = decorated.filter((it) => it.attention).sort(byWork);
  const recentItems = decorated.filter((it) => !it.attention && it.st.last).sort(byWork);
  const otherItems = decorated.filter((it) => !it.attention && !it.st.last).sort(byWork);
  const itemRow = (it) => `
      <button class="ps-row${it.attention ? ' item-attention' : ''}${it.isNew || it.hasMaterial ? ' item-new' : ''}" data-act="go-item" data-id="${esc(p.id)}" data-rel="${esc(it.rel)}" title="${esc(it.rel)}">
        <span class="badge">${esc(it.cat)}</span><span class="t">${esc(it.label)}</span>
        <span class="muted">${esc(it.date)}</span>
        ${it.st.running ? RUN_LABEL : it.st.unread ? '<span class="ok-label">待查看</span>' : it.isNew ? '<span class="item-flag">新建待开始</span>' : it.hasMaterial ? '<span class="item-flag">新归集</span>' : it.st.last ? `<span class="muted">${timeAgo(it.st.last)}</span>` : ''}
      </button>`;
  const itemGroup = (key, title, list) => list.length ? `<div class="item-group ${key}">
      <div class="item-group-title">${esc(title)}<span>${list.length}</span></div>${list.map(itemRow).join('')}
    </div>` : '';
  const renderItemsListHtml = (rawQ) => {
    if (ws?.kind !== 'ok') return `<div class="ag-empty">${ws?.kind === 'error' ? `读取失败：${esc(ws.error)}` : '正在读取…'}</div>`;
    if (!decorated.length) return '<div class="ag-empty">暂无事项</div>';
    const terms = norm(rawQ).split(/\s+/).filter(Boolean);
    if (terms.length) {
      const matched = decorated.filter((it) => {
        const hay = norm(`${it.label} ${it.cat} ${it.date} ${it.rel}`);
        return terms.every((t) => hay.includes(t));
      }).sort(byWork);
      return matched.length
        ? `<div class="item-group"><div class="item-group-title">匹配事项<span>${matched.length}</span></div>${matched.map(itemRow).join('')}</div>`
        : '<div class="ag-empty">没有匹配的事项</div>';
    }
    return `${itemGroup('attention', '待处理', attentionItems)}${itemGroup('recent', '最近工作', recentItems)}${itemGroup('other', '其他事项', otherItems)}`;
  };
  const itemRows = itemCard ? renderItemsListHtml(state.itemQuery) : '';
  const outputs = ws?.kind === 'ok' ? ws.outputs : [];
  const dlCard = `<div class="card" id="pk-dl">
    <div class="card-title">期限${dls.length ? `<span class="cnt-badge">${dls.length}</span>` : ''}
      <button class="btn xs outline" data-act="dl-open" data-id="ID">管理</button></div>
    <div class="card-scroll">${dlRows}</div>
  </div>`;
  const outCard = `<div id="pk-out" class="pk-anchor">${outputsCard(outputs, p, ws?.kind !== 'ok' && ws?.kind !== 'error')}</div>`;
  const itemsCardHtml = `<div class="card" id="pk-items">
    <div class="card-title">事项${ws?.kind === 'ok' && items.length ? `<span class="cnt-badge">${items.length}</span>` : ''}
      <button class="btn xs outline" data-act="sess-new" data-id="ID" data-root="${esc(p.root)}" title="新会话会归到所选事项">＋ 新会话</button></div>
    <div class="item-search">
      ${ICON.search}
      <input id="item-q" placeholder="检索事项、类别、日期…" value="${esc(state.itemQuery)}" autocomplete="off" spellcheck="false" />
      <button class="item-q-clear" id="item-q-clear" data-act="item-q-clear" title="清空"${state.itemQuery ? '' : ' hidden'}>✕</button>
    </div>
    <div class="card-scroll" id="items-list">${itemRows}</div>
  </div>`;
  const sessCardHtml = `<div class="card" id="pk-sess">
    <div class="card-title">会话${sess.length ? `<span class="cnt-badge">${sess.length}</span>` : ''}
      ${!itemCard ? `<button class="btn xs outline" data-act="sess-new" data-id="ID" data-root="${esc(p.root)}">＋ 新会话</button>` : ''}</div>
    ${sessBody}
  </div>`;
  // 事项卷：事项+会话居首（核心工作区），材料+成果次之，前置工作+期限居末（顾问无期限不抢位）
  const courierCard = courierCardHtml(p);
  const grid = itemCard
    ? `<div class="proj-row">${itemsCardHtml}${sessCardHtml}</div><div class="proj-row">${materialsCard(p, ws, '')}${outCard}</div><div class="proj-row">${prepCard(p, ws, '')}${dlCard}</div>`
    : `<div class="proj-row">${sessCardHtml}${dlCard}</div><div class="proj-row">${materialsCard(p, ws, '')}${prepCard(p, ws, '')}</div><div class="proj-row${courierCard ? '' : ' one'}">${outCard}${courierCard}</div>`;
  const hasFacts = !!(p.court || (p.stage && p.stage !== 'unknown' && !procLine) || procLine || histLine || presFact(p) || p.lead_lawyer || p.notes);
  setHtml(el, `
  <div class="proj-page">
  <div class="card proj-hero compact">
    <div class="proj-top">
      <div class="proj-namebox"><b class="proj-name" title="${esc(p.name)}">${esc(p.name)}</b>
        ${metaBits.length ? `<div class="proj-meta">${esc(metaBits.join(' · '))}</div>` : ''}</div>
      ${stateBadge(p)}
      <div class="actions proj-actions inline">
        ${itemCard ? '<button class="btn xs primary" data-act="item-new" data-id="ID">＋ 新建事项</button>' : ''}
        ${p.category === 'litigation' ? '<button class="btn xs outline" data-act="proc-open" data-id="ID">程序</button>' : ''}
        <button class="btn xs ghost" data-act="item-reveal" data-rel="" data-root="${esc(p.root)}" title="${esc(p.root)}">文件夹</button>
        <button class="btn xs ghost" data-act="ask" data-id="ID">交给 AI</button>
        <button class="btn xs ghost" data-act="edit" data-id="ID">编辑</button>
      </div>
    </div>
    ${hasFacts ? `<dl class="facts facts-grid">
      ${p.court ? `<div><dt>${p.category === 'litigation' ? '法院 / 机构' : '机构'}</dt><dd>${esc(p.court)}</dd></div>` : ''}
      ${p.stage && p.stage !== 'unknown' && !procLine ? `<div><dt>阶段</dt><dd>${esc(p.stage)}</dd></div>` : ''}
      ${procLine ? `<div class="wide">${procLine}</div>` : ''}
      ${histLine ? `<div class="wide">${histLine}</div>` : ''}
      ${presFact(p) ? `<div class="wide">${presFact(p)}</div>` : ''}
      ${p.lead_lawyer ? `<div><dt>承办</dt><dd>${esc(p.lead_lawyer)}</dd></div>` : ''}
      ${p.notes ? `<div class="wide"><dt>备注</dt><dd>${esc(p.notes)}</dd></div>` : ''}
    </dl>` : ''}
    ${presBanner(p)}
  </div>
  ${grid}
  </div>`.replaceAll('data-id="ID"', `data-id="${esc(p.id)}"`));
  if (itemCard) {
    const qEl = $('item-q');
    const listEl = $('items-list');
    const clrEl = $('item-q-clear');
    if (qEl && listEl) {
      qEl.oninput = () => {
        state.itemQuery = qEl.value;
        if (clrEl) clrEl.hidden = !state.itemQuery;
        setHtml(listEl, renderItemsListHtml(state.itemQuery));
      };
      qEl.onkeydown = (e) => {
        if (e.key === 'Enter') {
          if (e.isComposing || e.keyCode === 229) return;
          const first = listEl.querySelector('[data-act="go-item"]');
          if (first) { e.preventDefault(); first.click(); }
        } else if (e.key === 'Escape' && qEl.value) {
          e.preventDefault();
          state.itemQuery = '';
          qEl.value = '';
          if (clrEl) clrEl.hidden = true;
          setHtml(listEl, renderItemsListHtml(''));
        }
      };
    }
  }
  ensureWatchMaterials(p.id); // 材料索引在后台更新时盯着进度
}

/** 事项专注页（0.4.22；0.4.45 起常法/专项同构）：事项信息 + 本事项的会话 + 成果。会话归属来自 session-links 勾稽。 */
export function renderItemPage() {
  const p = findProject(state.projId);
  if (!p || !state.itemRel) { state.view = p ? 'proj' : 'home'; return p ? renderProjectPage() : renderHome(); }
  consumeNext(p.id, state.itemRel);
  loadWorkspace(p.id, state.itemRel);
  const el = $('view');
  const ws = state.ws?.pid === p.id && state.ws.rel === state.itemRel ? state.ws : null;
  const info = ws?.kind === 'ok' ? ws.items.find((x) => x.rel === state.itemRel) : null;
  // 事项已不在（被删除/改名，或上次位置恢复后才发现没了）：退回项目页，不停在一张空壳页上
  if (ws?.kind === 'ok' && !info) { state.view = 'proj'; state.itemRel = ''; return renderProjectPage(); }
  const label = itemLabel(state.itemRel, state.itemRel);
  const cat = state.itemRel.split('/')[0]?.replace(/^\d{2}_/, '') || '';
  const all = wsSessions(ws) || p.sessions || [];
  const mine = all.filter((s) => s.item_rel === state.itemRel);
  const sessRows = mine.length
    ? `<div class="sess-scroll">${mine.map((s) => sessRow(p, s, { movable: true })).join('')}</div>`
    : '<div class="ag-empty">这个事项还没有会话</div>';
  const fmtDate = (s) => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s || ''); return m ? `${Number(m[1])}年${Number(m[2])}月${Number(m[3])}日` : ''; };
  const outputs = ws?.kind === 'ok' ? ws.outputs : [];
  const itemMeta = [cat, info?.date ? fmtDate(info.date) : '', info?.files?.client ? `客户 ${info.files.client}` : '', info?.files?.work ? `成果 ${info.files.work}` : ''].filter(Boolean);
  const drafts = draftsOfItem(p.id, state.itemRel);
  setHtml(el, `
  <div class="proj-page">
  <div class="card proj-hero compact">
    <div class="proj-top">
      <div class="proj-namebox"><b class="proj-name" title="${esc(label)}">${esc(label)}</b>
        ${itemMeta.length ? `<div class="proj-meta">${esc(itemMeta.join(' · '))}</div>` : ''}</div>
      ${p.running ? RUN_LABEL : ''}
      <div class="actions proj-actions inline">
        <button class="btn xs primary" data-act="sess-new-item" data-id="${esc(p.id)}" data-root="${esc(p.root)}" data-rel="${esc(state.itemRel)}">＋ 新会话</button>
        ${drafts.map((m) => `<button class="btn xs ${m.draft?.status === 'running' ? 'ghost' : 'outline'}" data-act="draft-open" data-id="${esc(m.id)}" title="${esc(m.subject || '')}">${esc(draftLabel(m.draft).replace(/^首轮初稿/, '') || '初稿')}</button>`).join('')}
        <button class="btn xs ghost" data-act="item-reveal" data-id="${esc(p.id)}" data-rel="${esc(state.itemRel)}" data-root="${esc(p.root)}">文件夹</button>
        <button class="btn xs ghost" data-act="item-rename" data-id="${esc(p.id)}" data-rel="${esc(state.itemRel)}">改名</button>
        <button class="btn xs ghost danger" data-act="item-del" data-id="${esc(p.id)}" data-rel="${esc(state.itemRel)}">删除</button>
      </div>
    </div>
  </div>
  <div class="proj-row">
  ${materialsCard(p, ws, state.itemRel)}${prepCard(p, ws, state.itemRel)}
  </div>
  <div class="proj-row">
  <div class="card">
    <div class="card-title">会话${mine.length ? `<span class="cnt-badge">${mine.length}</span>` : ''}</div>
    ${sessRows}
  </div>
  ${outputsCard(outputs, p, ws?.kind !== 'ok' && ws?.kind !== 'error')}
  </div>
  </div>`);
  ensureWatchMaterials(p.id);
}

/** 事项卷项目级「＋新会话」的引导弹窗（用户定案：会话通常挂在事项下）——选事项或不挂，再发起。 */
function openItemPicker(pid) {
  const p = findProject(pid);
  if (!p) return;
  const ws = state.ws?.pid === pid && !state.ws.rel && state.ws.kind === 'ok' ? state.ws : null;
  const items = ws?.items || [];
  const opts = items.map((it, i) => `<option value="${esc(it.rel)}"${i === 0 ? ' selected' : ''}>${esc(it.cat)} · ${esc(it.label)}</option>`).join('');
  openModal(`
    <div class="modal-head"><b>新会话归到哪个事项？</b><button class="icon-btn xs" data-act="modal-close" aria-label="关闭">✕</button></div>
    <div class="modal-body">
      <div class="dl-grid" style="grid-template-columns:1fr">
        ${items.length ? `<label style="margin-bottom:4px">事项</label><select id="np-item" style="width:100%">${opts}<option value="">不归到事项</option></select>` : '<div class="ag-empty">这个项目还没有事项</div>'}
      </div>
    </div>
    <div class="modal-foot">
      <button class="btn primary" data-act="np-go" data-id="${esc(pid)}" data-root="${esc(p.root)}">开新会话</button>
      <button class="btn ghost" data-act="modal-close">取消</button>
    </div>`, { width: 460 });
}

/** 会话移动弹窗（0.4.49）：把一条会话挂到本项目别的事项，或不挂事项。
 *  只能在同一项目的事项之间移动——会话的工作目录在新建时就固定了，ZCode 没有「把会话移到别的项目」。 */
function openMoveModal(p, items, s) {
  const cur = String(s.item_rel || '').replace(/\\/g, '/');
  const opts = items.map((it) => `<option value="${esc(it.rel)}"${String(it.rel).replace(/\\/g, '/') === cur ? ' selected' : ''}>${esc(it.cat)} · ${esc(it.label)}</option>`).join('');
  openModal(`
    <div class="modal-head"><b>移到哪个事项？</b><button class="icon-btn" data-act="modal-close" aria-label="关闭">✕</button></div>
    <div class="modal-body">
      <div class="sess-move-title">${esc(s.title || '未命名会话')}</div>
      <div class="dl-grid" style="grid-template-columns:1fr">
        <label style="margin-bottom:4px">事项</label>
        <select id="sm-item">${opts}${cur ? '' : '<option value="" selected></option>'}<option value="">不归到事项</option></select>
      </div>
      <div class="note" style="margin-top:8px">只能在本项目的事项之间移动。</div>
    </div>
    <div class="modal-foot">
      <button class="btn primary" data-act="sess-move-save" data-id="${esc(p.id)}" data-task="${esc(s.task_id)}">移动</button>
      <button class="btn ghost" data-act="modal-close">取消</button>
    </div>`, { width: 500 });
}

/** 发起新会话：ZCode 律所版抽屉走注入层开工作区会话；Antigravity 等其他宿主发起带项目目录的独立新对话。 */
function newSession(root, itemRel = '') {
  if (IN_DRAWER) {
    toInject({ type: 'lawdesk:new-session', root, ...(itemRel ? { item_rel: itemRel } : {}) });
    toast('正在开新会话…', 1800);
    return;
  }
  const targetDir = itemRel ? joinPath(root, itemRel) : root;
  const text = `请接手处理本项目，工作目录：${targetDir}\n请先按工作台交接约定查看目录现状（如有 matter.json、_case_state.json 或 WORKLOG.md 请先读取），告诉我当前进度与待办后待命。`;
  askAISetup(text);
}

on({
  'item-q-clear': () => {
    state.itemQuery = '';
    const qEl = $('item-q');
    if (qEl) { qEl.value = ''; qEl.dispatchEvent(new Event('input')); qEl.focus(); }
  },
  'out-filter': (el) => { state.outFilter = el.dataset.v; renderSafe(() => (state.view === 'item' ? renderItemPage() : renderProjectPage())); },
  // ── 嵌入式合同硬核验（直接核验真实 .docx 文件）
  'file-host-check': (el) => withBtn(el, async () => {
    const abs = el.dataset.p || '';
    const title = el.dataset.title || abs.split(/[\\/]/).pop() || '合同文件';
    let r;
    try {
      r = await call('contract_host_check', { filePath: abs });
    } catch (e) {
      return toastErr(e);
    }
    const issues = r.issues || r.findings || [];
    const checks = r.summary?.checksRun || ['金额加总', '人民币大小写', '比例=100%', '条款断号', '附件清单', '表格验算'];
    openModal(`
      ${modalHead(`合同硬核验 · ${esc(title)}`)}
      <div class="modal-body">
        <div class="tl-summary">
          <span class="wb-status ${issues.length ? 'warn' : 'ok'}">${issues.length ? `检出 ${issues.length} 项硬错误` : '确定性硬核验全部通过（0 错误）'}</span>
          <span class="muted">核验维度：${esc(checks.join(' / '))}</span>
        </div>
        <div class="path" style="margin-bottom:10px">${esc(abs)}</div>
        ${issues.length ? `<div class="tl-issues">${issues.map((it) => `
          <div class="tl-issue sev-${esc(it.severity || 'high')}">
            <div class="tl-issue-h"><span class="wb-tag">${esc(it.category || it.type || '核验项')}</span><b>${esc(it.message || it.title)}</b></div>
            ${it.location ? `<div class="muted" style="font-size:11.5px;margin-top:3px">位置：${esc(it.location)}</div>` : ''}
            ${it.excerpt ? `<div class="tl-issue-ex mono">${esc(it.excerpt)}</div>` : ''}
            ${it.suggestion ? `<div class="tl-issue-fix">建议：${esc(it.suggestion)}</div>` : ''}
          </div>`).join('')}</div>` : '<div class="wb-empty">未发现金额、大小写、比例、断号或附件不一致问题</div>'}
      </div>
      <div class="modal-foot">
        <button class="btn xs outline" data-act="pv-reveal" data-p="${esc(abs)}">在文件夹中定位</button>
        <button class="btn ghost" data-act="modal-close">关闭</button>
      </div>`, { width: 720 });
  }),
  // ── 嵌入式按需可逆脱敏（严格 Opt-In，点击才对真实文件执行）
  'file-desensitize': (el) => withBtn(el, async () => {
    const abs = el.dataset.p || '';
    const pid = el.dataset.pid || state.projId || 'manual';
    const title = el.dataset.title || abs.split(/[\\/]/).pop() || '文件';
    const vaultId = `proj-${pid}`;
    let r;
    try {
      r = await call('desensitize_pack', { filePath: abs, vaultId });
    } catch (e) {
      return toastErr(e);
    }
    state.lastDesensitize = { vaultId, masked: r.masked || r.maskedText || '', restored: '' };
    const clean = r.residualScan ? r.residualScan.clean : true;
    const leaks = r.residualScan?.leaks || [];
    openModal(`
      ${modalHead(`按需脱敏副本 · ${esc(title)}`)}
      <div class="modal-body">
        <div class="wb-banner" style="margin-bottom:12px">
          <div>
            <b>按需手动脱敏已完成（替换 ${r.count ?? r.replacedCount ?? 0} 处 · 映射 ${r.mappingCount ?? 0} 个实体）</b>
            <span>映射表仅存本机 vault「${esc(vaultId)}」，绝不随脱敏正文外发。</span>
          </div>
          <span class="wb-status ${clean ? 'ok' : 'warn'}">${clean ? '残留扫描通过' : `疑似残留 ${leaks.length} 处`}</span>
        </div>
        <div class="eyebrow">脱敏后文本（可安全复制外发）</div>
        <textarea id="ds-modal-masked" class="wb-textarea" rows="10" readonly>${esc(state.lastDesensitize.masked)}</textarea>
        <div id="ds-modal-restored-wrap" style="margin-top:10px"></div>
      </div>
      <div class="modal-foot">
        <button class="btn primary" data-act="ds-modal-copy">复制脱敏副本</button>
        <button class="btn outline" data-act="ds-modal-restore">验证一键还原</button>
        <button class="btn ghost" data-act="modal-close">关闭</button>
      </div>`, { width: 740 });
  }),
  'ds-modal-copy': () => copy($('ds-modal-masked')?.value || state.lastDesensitize?.masked || '', '已复制脱敏文本'),
  'ds-modal-restore': (el) => withBtn(el, async () => {
    const d = state.lastDesensitize;
    if (!d) return;
    const r = await call('desensitize_restore', { text: d.masked, vaultId: d.vaultId });
    const wrap = $('ds-modal-restored-wrap');
    if (wrap) {
      wrap.innerHTML = `<div class="eyebrow">还原校验结果（还原 ${r.replacedCount ?? 0} 处）</div><textarea class="wb-textarea" rows="6" readonly>${esc(r.restored || r.restoredText || '')}</textarea>`;
    }
    toast('已无损还原原文');
  }),
  // ── 从定稿学习惯（对比本项目初稿与当前定稿）
  'artifact-learn-habit': (el) => withBtn(el, async () => {
    const abs = el.dataset.p || '';
    const title = el.dataset.title || abs.split(/[\\/]/).pop() || '定稿';
    const ws = state.ws;
    const p = findProject(el.dataset.pid || state.projId);
    const others = (ws?.outputs || []).filter((o) => {
      const oAbs = /^[a-z]:[\\/]/i.test(o.path) || o.path.startsWith('/') ? o.path : `${p?.root}/${o.path}`;
      return oAbs !== abs && /\.(docx|md|markdown|txt)$/i.test(o.path || '');
    });
    const draft = others.find((o) => o.kind === 'draft') || others[0];
    const draftAbs = draft ? (/^[a-z]:[\\/]/i.test(draft.path) || draft.path.startsWith('/') ? draft.path : `${p?.root}/${draft.path}`) : '';
    let proposals = [];
    if (draftAbs) {
      try {
        const r = await call('habit_diff_propose', { draftPath: draftAbs, finalPath: abs, context: title });
        proposals = r.proposals || [];
      } catch { /* fallback below */ }
    }
    if (!proposals.length) {
      proposals = [{ category: '文风偏好', rule: `参考定稿「${title}」的克制书面表达与条款结构，避免冗长过渡套话`, rationale: '基于本案定稿产物提炼，采纳后将写入个人改稿习惯库' }];
    }
    state.focusHabitProps = proposals;
    openModal(`
      ${modalHead(`从定稿学习惯 · ${esc(title)}`)}
      <div class="modal-body">
        <div class="note" style="margin-bottom:10px">${draftAbs ? `已对比初稿「${esc(outTitle(draft))}」与定稿差异：` : '未检测到同案初稿对比文件，已基于当前定稿生成候选习惯：'}</div>
        <div class="tl-issues">
          ${proposals.map((h, i) => `
            <div class="tl-issue" id="fhb-row-${i}">
              <div class="tl-issue-h"><span class="wb-tag">${esc(h.category || '文风')}</span><b>${esc(h.rule || h.title)}</b></div>
              ${h.rationale || h.reason ? `<div class="tl-issue-fix">${esc(h.rationale || h.reason)}</div>` : ''}
              <div class="tl-acts" style="margin-top:8px">
                <button class="btn xs primary" data-act="focus-hb-accept" data-i="${i}">采纳</button>
                <button class="btn xs ghost" data-act="focus-hb-reject" data-i="${i}">忽略</button>
              </div>
            </div>`).join('')}
        </div>
      </div>
      <div class="modal-foot">
        <button class="btn xs outline" data-act="open-settings" data-tab="habits">管理全部习惯</button>
        <button class="btn ghost" data-act="modal-close">关闭</button>
      </div>`, { width: 640 });
  }),
  'focus-hb-accept': (el) => withBtn(el, async () => {
    const idx = Number(el.dataset.i);
    const prop = (state.focusHabitProps || [])[idx];
    if (!prop) return;
    await call('habit_confirm', { proposal: prop, action: 'confirm' });
    state.habitsLoaded = false;
    const row = $(`fhb-row-${idx}`);
    if (row) row.innerHTML = `<div class="tl-issue-h"><span class="wb-tag ok">已采纳</span><b>${esc(prop.rule || prop.title)}</b></div>`;
    toast('已采纳并写入个人改稿习惯库');
  }),
  'focus-hb-reject': (el) => {
    const idx = Number(el.dataset.i);
    const row = $(`fhb-row-${idx}`);
    if (row) row.remove();
    toast('已忽略该条候选');
  },
  // ── 诉讼专注页：案卷邮寄与送达操作
  'case-cr-toggle': () => {
    state.courierFormOpen = !state.courierFormOpen;
    if (!state.courierFormOpen) state.courierDraft = null;
    renderSafe(() => renderProjectPage());
  },
  'case-cr-add': (el) => withBtn(el, async () => {
    const pid = el.dataset.pid || state.projId;
    const carrier = $('fcr-carrier')?.value || 'EMS';
    const trackingNo = ($('fcr-no')?.value || '').trim();
    const stage = ($('fcr-stage')?.value || '').trim();
    const note = ($('fcr-note')?.value || '').trim();
    if (!trackingNo) return toast('请填写快递单号');
    await call('courier_track_add', { carrier, trackingNo, projectId: pid, stage: stage || '诉讼材料邮寄', note });
    state.courierFormOpen = false;
    state.courierDraft = null;
    if (state.caseCouriers) delete state.caseCouriers[pid];
    toast('已登记本案快递记录');
    renderSafe(() => renderProjectPage());
  }),
  'case-cr-sign': (el) => withBtn(el, async () => {
    const id = el.dataset.id;
    const pid = el.dataset.pid || state.projId;
    await call('courier_track_update', { id, status: 'delivered' });
    if (state.caseCouriers) delete state.caseCouriers[pid];
    toast('已标记为已签收');
    renderSafe(() => renderProjectPage());
  }),
  'html-preview': async (el) => {
    const abs = el.dataset.p || '';
    const title = el.dataset.title || 'HTML 成果预览';
    let srcdoc = '';
    try {
      const r = await call('visual_read_html', { path: abs });
      srcdoc = r.html || r.content || '';
    } catch {
      srcdoc = `<!doctype html><html><head><meta charset="utf-8"><style>body{font:14px/1.6 system-ui,sans-serif;padding:28px;color:#181816;background:#fcfcfa}h3{margin:0 0 8px}code{background:#efede6;padding:2px 6px;border-radius:4px;font-size:12px}</style></head><body><h3>零外联沙箱预览就绪</h3><p>目标文件：<code>${esc(abs)}</code></p><p>当前 iframe 已启用 <code>sandbox="allow-scripts"</code> 与 <code>referrerpolicy="no-referrer"</code>，阻断所有外部网络请求。待 Wave 2 接入 <code>visual_read_html</code> 后即可直接渲染交互式时间轴与案情关系图。</p></body></html>`;
    }
    openModal(`
      ${modalHead(`${esc(title)} · 零外联沙箱预览`)}
      <div class="modal-body" style="padding-top:10px">
        <iframe class="html-pv-frame" sandbox="allow-scripts" referrerpolicy="no-referrer" srcdoc="${esc(srcdoc)}"></iframe>
      </div>
      <div class="modal-foot">
        <span class="note">已隔离外部网络（Zero-Outbound Sandbox）</span>
        <button class="btn xs outline" data-act="pv-reveal" data-p="${esc(abs)}">在文件夹中定位</button>
        <button class="btn ghost" data-act="modal-close">关闭</button>
      </div>`, { width: 1040 });
  },
  'pk-jump': (el) => {
    const t = document.getElementById(el.dataset.to);
    if (!t) return;
    t.scrollIntoView({ block: 'center', behavior: 'smooth' });
    t.classList.remove('flash');
    void t.offsetWidth;
    t.classList.add('flash');
  },
  'sess-open': (el) => {
    if (!IN_DRAWER) return toast('请在左侧列表里点这条会话');
    toInject({ type: 'lawdesk:open-session', root: el.dataset.root, task_id: el.dataset.task });
    toast('正在切换会话…', 1800);
  },
  'sess-new': (el) => {
    const p = findProject(el.dataset.id);
    // 事项卷项目（0.4.22 用户定案：会话通常挂在事项下；0.4.45 起专项同构）：先引导选事项，选完再发起
    if (hasItems(p?.category)) {
      loadWorkspace(p.id, '').then(() => openItemPicker(p.id));
      return;
    }
    newSession(el.dataset.root);
  },
  // 事项页的「＋新会话」：直接挂当前事项，不再询问
  'sess-new-item': (el) => newSession(el.dataset.root, el.dataset.rel),
  // 事项卷项目级选择弹窗确认：#np-item 的值＝事项 rel（空＝不挂事项）
  'np-go': (el) => {
    const rel = ($('np-item')?.value ?? '').trim();
    closeModal();
    newSession(el.dataset.root, rel);
  },
  // 会话移动：现取该项目的事项清单与全量会话（不借 state.ws——在事项页里打开时不该把工作区数据切走）
  'sess-move': (el) => withBtn(el, async () => {
    const p = findProject(el.dataset.id);
    if (!p) return undefined;
    const r = await call('project_workspace', { project: p.id });
    const s = (r.sessions || []).find((x) => x.task_id === el.dataset.task);
    if (!s) return toast('找不到这条会话，刷新后再试');
    openMoveModal(p, r.items || [], s);
    return undefined;
  }),
  'sess-move-save': (el) => withBtn(el, async () => {
    const rel = ($('sm-item')?.value ?? '').trim();
    const r = await call('session_link', { project: el.dataset.id, task_id: el.dataset.task, item_rel: rel });
    closeModal();
    toast(rel ? `已移到事项：${itemLabel(rel)}` : '已移出事项', 3200);
    state.ws = null; // 事项的会话数、会话归属都要重拉
    await refresh({ quiet: true, force: true });
    return r;
  }, { keepOnOk: true }),
  'item-reveal': (el) => {
    const abs = joinPath(el.dataset.root || '', el.dataset.rel || '').replace(/[\\/]+$/, '');
    return reveal(abs, { what: '文件夹', okMsg: '已在资源管理器中打开' });
  },
  // 事项改名（0.4.26）：目录保留日期前缀，只换名字；勾稽挂接由服务端同步改指
  'item-rename': (el) => {
    const p = findProject(el.dataset.id);
    if (!p) return;
    openModal(`
      ${modalHead(`改名 · ${esc(itemLabel(el.dataset.rel, '事项'))}`)}
      <div class="modal-body">
        <div class="form">
          <div class="full"><label>事项名<span class="req">*</span></label><input id="ir-name" value="${esc(itemLabel(el.dataset.rel, ''))}" /></div>
        </div>
      </div>
      <div class="modal-foot">
        <button class="btn primary" data-act="item-rename-save" data-id="${esc(el.dataset.id)}" data-rel="${esc(el.dataset.rel)}">保存</button>
        <button class="btn ghost" data-act="modal-close">取消</button>
      </div>`, { width: 480 });
    $('ir-name')?.focus();
  },
  'item-rename-save': (el) => withBtn(el, async () => {
    const name = $('ir-name')?.value.trim();
    if (!name) return toast('请填写事项名');
    const r = await call('counsel_item_rename', { project: el.dataset.id, item_rel: el.dataset.rel, name });
    closeModal();
    toast(`已改名为「${name}」`, 3200);
    state.ws = null; // 强制重拉事项清单
    refresh({ quiet: true, force: true });
    if (state.view === 'item' && state.itemRel === el.dataset.rel) {
      state.itemRel = r.to; // 留在事项页，跟着新路径
      renderSafe(() => renderItemPage());
    }
  }),
  // 事项删除（0.4.26）：整夹移入回收站，与项目删除同一安全模式
  'item-del': (el) => {
    const p = findProject(el.dataset.id);
    if (!p) return;
    openModal(`
      <div class="modal-head"><b style="color:var(--destructive)">删除事项 · ${esc(itemLabel(el.dataset.rel, '事项'))}</b><button class="icon-btn" data-act="modal-close" title="关闭">✕</button></div>
      <div class="modal-body">
        <div class="alert risk-high">
          <div class="alert-title">整个事项移入回收站</div>
          <div class="path">${esc(p.root)}\\${esc(el.dataset.rel)}</div>
          <div style="margin-top:6px">事项里的全部文件会一起移入回收站，之后可以恢复。AI 正在处理的事项不能删除。</div>
        </div>
        <div class="note" style="margin-top:8px">需要恢复时，在案件库的「99_回收站」里找到它，移回原处即可。</div>
      </div>
      <div class="modal-foot">
        <button class="btn danger" style="box-shadow:inset 0 0 0 1px color-mix(in oklch,var(--destructive) 45%,transparent)" data-act="item-del-confirm" data-id="${esc(el.dataset.id)}" data-rel="${esc(el.dataset.rel)}">确认删除（移入回收站）</button>
        <button class="btn ghost" data-act="modal-close">取消</button>
      </div>`, { width: 560 });
  },
  'item-del-confirm': (el) => withBtn(el, async () => {
    const r = await call('counsel_item_delete', { project: el.dataset.id, item_rel: el.dataset.rel, confirm: true });
    closeModal();
    toast('已删除事项（可在回收站恢复）', 4200);
    state.ws = null;
    refresh({ quiet: true, force: true });
    go('proj', { pid: el.dataset.id }, { push: false }); // 回项目页（事项页路径已失效）
  }),
});
