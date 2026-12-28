// 期限：统一弹窗（诉讼按 13 项规则推算，也可切「自定义期限」自填类型；非诉讼自由填报）+ 期限的色阶 / 文案小工具。
// 条目存 _case_state.json，与 lawdesk-casebench 同库。

import { $, CAT_LABEL, CAT_ORDER, ICON, call, cnDate, esc, findProject, on, onChange, seg, state, toast, withBtn } from './core.js';
import { renderProjectPage } from './focus.js';
import { renderHome } from './home.js';
import { modalHead, modalOpen, openModal, setModalBody } from './modal.js';
import { refresh } from './nav.js';
import { renderProjectList } from './projects.js';

/** 与服务端 addPeriod 同规则：开始日不计入；按月/年计算的，到期月无对应日以月末日为最后一日。 */
function addPeriod(dateStr, n, unit) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateStr || ''));
  if (!m) return '';
  let [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (unit === '日') return new Date(Date.UTC(y, mo - 1, d) + n * 86400000).toISOString().slice(0, 10);
  const total = y * 12 + (mo - 1) + (unit === '年' ? n * 12 : n);
  y = Math.floor(total / 12);
  mo = (total % 12) + 1;
  const last = new Date(Date.UTC(y, mo, 0)).getUTCDate();
  return `${y}-${String(mo).padStart(2, '0')}-${String(Math.min(d, last)).padStart(2, '0')}`;
}

/** 是否进入我的日程（时间轴、完整日历、晨报期限提醒）：
 *  诉讼项目期限全部纳入；非诉讼项目（顾问/专项/其他）只纳入用户手动登记（source='manual'）或已核对条目，
 *  避免 AI 历史上自动写入顾问单位的合同核对日期塞满日程。 */
export const isScheduleDeadline = (cat, d) => cat === 'litigation' || d?.source === 'manual' || !!d?.verified;

export function allDeadlines() {
  return (state.data?.projects || []).flatMap((p) => (p.deadlines || [])
    .filter((d) => isScheduleDeadline(p.category, d))
    .map((d) => ({ ...d, pid: p.id, pname: p.name, cat: p.category, pstatus: p.status })));
}
export const dlDone = (d) => !!d.status && d.status !== 'open';
export function dlTone(d) {
  if (dlDone(d)) return 'done';
  const n = d.days_left;
  if (n === null || n === undefined) return 'normal';
  return n < 0 ? 'over' : n <= 3 ? 'red' : n <= 7 ? 'orange' : n <= 15 ? 'yellow' : 'normal';
}
export function daysLabel(d) {
  if (dlDone(d)) return '已办结';
  const n = d.days_left;
  return n === null || n === undefined ? '' : n < 0 ? `逾期 ${-n} 天` : n === 0 ? '今天' : n === 1 ? '明天' : `${n} 天后`;
}

export function feishuSyncBadgeHtml() {
  const st = state.feishuCal;
  const label = st?.syncing ? '同步中…'
    : st?.lastOk ? `飞书已同步`
      : st?.error ? '同步失败'
        : '同步飞书日历';
  const cls = st?.lastOk ? 'ok' : st?.error ? 'warn' : '';
  return `<button class="btn xs outline fcal-btn ${cls}" data-act="fcal-sync" title="通过本机 lark-cli 将案件期限单向同步到飞书日历（不修改未映射的个人日程）">${ICON.calendarSync}<span>${label}</span></button>`;
}

/** 飞书日历同步（支持 dryRun 预演）：调 calendar_feishu_sync；条目写不进飞书时服务端按失败返回，这里把计数和失败明细一并提示。 */
export async function triggerFeishuCalendarSync(btn, { dryRun = false } = {}) {
  state.feishuCal = { ...(state.feishuCal || {}), syncing: true, error: '' };
  return withBtn(btn, async () => {
    try {
      const r = await call('calendar_feishu_sync', { dryRun });
      if ((r.failed ?? 0) > 0) throw new Error(`${r.failed} 项未写入飞书`);
      const n = (k) => r[k] ?? 0;
      const detail = [
        `新增 ${n('created')} 条`, `更新 ${n('updated')} 条`,
        n('closed') ? `办结标记 ${n('closed')} 条` : '',
        n('deleted') ? `删除 ${n('deleted')} 条` : '',
        n('revoked') ? `撤销误同步 ${n('revoked')} 条` : '',
        `跳过 ${n('skipped')} 条`,
      ].filter(Boolean).join('、');
      state.feishuCal = { syncing: false, lastOk: true, at: Date.now(), summary: { created: n('created'), updated: n('updated'), closed: n('closed'), skipped: n('skipped') } };
      toast(dryRun
        ? `预演结果：${detail}（未写入飞书）`
        : `飞书日历已同步：${detail}`, 4200);
    } catch (e) {
      const msg = e?.message || String(e);
      state.feishuCal = { syncing: false, lastOk: false, error: msg };
      toast(/Unknown tool|tool .*not found|工具.*(?:未找到|不存在)/i.test(msg)
        ? '飞书日历同步工具（calendar_feishu_sync）待 Wave 2 接线启用，可在 设置 → 期限与提醒 预配日历 ID'
        : `飞书日历同步失败：${msg}`, 8000);
    }
    if (state.view === 'home' && !state.settings) renderHome();
    else if (modalOpen() && state.dl) redrawDlModal();
  });
}

function deadlineRules() { return state.data?.deadline_rules?.rules || []; }
function ruleById(id) { return deadlineRules().find((r) => r.id === id) || null; }
function shortPeriod(s) { s = String(s || ''); return s.length > 16 ? `${s.slice(0, 16)}…` : s; }
function dateLabelOf(r) { return !r ? '日期' : r.auto_by_asset ? '查封/冻结实施之日（看裁定或协助执行回执）' : r.auto ? `起算日（${r.start_from || '送达/收到之日'}）` : '截止日（按文书载明）'; }
/** 当前规则的自动推算口径：R06 按财产类型取期限，其余取 auto。 */
function autoOf(r, asset) { return r?.auto_by_asset ? r.auto_by_asset[asset] || null : r?.auto || null; }

/** 打开期限弹窗：pid 可空（看板「登记期限」时先选项目）；date 预填登记日期（日历点选的那天）。 */
export function openDeadlines(pid = '', { date = '', focus = '', rule = '' } = {}) {
  const p = pid ? findProject(pid) : null;
  state.dl = { pid: p ? p.id : '', list: p?.deadlines || [], edit: null, rule: rule || state.dl?.rule || 'R01', asset: state.dl?.asset || '银行存款', mode: rule ? 'rule' : state.dl?.mode || 'rule', date, focus, armed: '' };
  openModal(renderDlModal(), { width: 620 });
  syncDlForm();
}

// 诉讼「自定义期限」的常见类型（法院指定的举证期限、自行安排的取证节点等不在 13 项法定期间里）；可直接改写
const LIT_CUSTOM_TYPES = ['收集证据', '提交证据', '补充证据', '申请调查取证', '申请证人出庭', '申请鉴定', '提交鉴定材料', '提交答辩状', '提交代理词', '缴纳诉讼费', '补正材料', '庭前会议', '和解谈判截止'];
/** 期限类型候选：用户以前自己登记过的（去掉「（补充说明）」尾巴，新的在前）+ 常见类型。 */
function customTypes(p) {
  const mine = (state.data?.projects || []).filter((x) => x.category === p.category).flatMap((x) => x.deadlines || [])
    .filter((d) => !d.rule && d.title).map((d) => d.title.replace(/（[^（）]*）$/, '').trim()).filter((t) => t.length <= 14).reverse(); // 长句是一次性事项，不当类型推荐
  return [...new Set([...mine, ...(p.category === 'litigation' ? LIT_CUSTOM_TYPES : [])])].filter(Boolean).slice(0, 40);
}
/** 自由登记表单（非诉讼项目；诉讼项目的「自定义期限」）：类型/标题自己填，截止日直接填或按「起算日＋天数」推算。 */
function freeFormHtml(p, s) {
  const lit = p.category === 'litigation';
  return `
        <div class="dl-grid">
          <div><label>${lit ? '期限类型' : '期限标题'}<span class="req">*</span></label><input id="dl-free-title" list="dl-type-list" autocomplete="off" placeholder="${lit ? '如：收集证据（可下拉选或自填）' : '如：尽调报告提交 / 租赁合同反馈截止'}" />
            <datalist id="dl-type-list">${customTypes(p).map((t) => `<option value="${esc(t)}"></option>`).join('')}</datalist></div>
          <div><label id="dl-date-label">截止日</label><input type="date" id="dl-date" data-act="dl-date" value="${esc(s.date || '')}" /></div>
        </div>
        <div class="dl-grid">
          <div><label>按天数推算（可空）</label><div class="dl-days"><input type="date" id="dl-from" data-act="dl-days" title="起算日（如通知书送达日）" /><span>＋</span><input type="number" id="dl-days" data-act="dl-days" min="1" max="3650" placeholder="天数" /><span>日</span></div></div>
          <div><label>补充说明（可空）</label><input id="dl-note" placeholder="${lit ? '如：法院通知 15 日内 / 对某某公司' : '如：某某项目 / 对接人张总'}" /></div>
        </div>
        <div class="dl-calc" id="dl-calc"></div>
        <div class="dl-line"><span class="note" id="dl-basis"></span><button class="btn primary" data-act="dl-rule-add" style="margin-left:auto">登记</button></div>`;
}

function renderDlModal() {
  const s = state.dl;
  const p = s.pid ? findProject(s.pid) : null;
  const projects = (state.data?.projects || []).filter((x) => x.status !== 'closed' || x.id === s.pid);
  const projOpts = '<option value="">选择项目…</option>' + CAT_ORDER.map((k) => {
    const ps = projects.filter((x) => x.category === k);
    return ps.length ? `<optgroup label="${CAT_LABEL[k]}">${ps.map((x) => `<option value="${esc(x.id)}" ${x.id === s.pid ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</optgroup>` : '';
  }).join('');
  const list = (s.list || []).slice().sort((a, b) => Number(dlDone(a)) - Number(dlDone(b)) || a.date.localeCompare(b.date));
  const rows = list.map((d) => {
    if (s.edit === d.id) {
      return `<div class="dlrow editing">
        <span class="ag-bar t-${dlTone(d)}"></span>
        <div class="dl-main"><div class="dl-title">${esc(d.title)}</div>
          <div class="dl-line"><input type="date" id="dl-edit-date" value="${esc(d.date)}" />
          <label class="chk"><input type="checkbox" id="dl-edit-ver" ${d.verified ? 'checked' : ''} />已回原件核对</label></div></div>
        <div class="dl-ops"><button class="btn xs primary" data-act="dl-edit-save" data-dl="${esc(d.id)}">保存</button><button class="btn xs ghost" data-act="dl-edit-cancel">取消</button></div>
      </div>`;
    }
    return `<div class="dlrow ${dlDone(d) ? 'done' : ''} ${s.focus === d.id ? 'focus' : ''}">
      <span class="ag-bar t-${dlTone(d)}"></span>
      <div class="dl-main">
        <div class="dl-title" title="${esc(d.basis || d.title)}">${esc(d.title)}${d.verified ? '<span class="badge ok-badge">已核对</span>' : '<span class="badge warn-badge" title="日期未回原件核对">待核对</span>'}</div>
        <div class="muted">${esc(d.date)} · <span class="t-${dlTone(d)}">${daysLabel(d)}</span></div>
      </div>
      <div class="dl-ops">
        <button class="btn xs ghost" data-act="dl-toggle" data-dl="${esc(d.id)}" data-st="${dlDone(d) ? 'open' : 'closed'}">${dlDone(d) ? '重开' : '办结'}</button>
        <button class="btn xs ghost" data-act="dl-edit" data-dl="${esc(d.id)}" title="改日期 / 标记已核对">修改</button>
        <button class="btn xs ghost danger" data-act="dl-del" data-dl="${esc(d.id)}">${s.armed === d.id ? '确认删除' : '删除'}</button>
      </div>
    </div>`;
  }).join('');
  const r = ruleById(s.rule);
  return `
    ${modalHead(`期限${p ? ` · ${esc(p.name)}` : ''}`)}
    <div class="modal-body">
      <div class="dl-proj"><label>项目</label><select id="dl-proj" data-act="dl-proj">${projOpts}</select></div>
      ${p ? (rows ? `<div class="dl-list">${rows}</div>` : '<div class="ag-empty" style="margin:6px 0 10px">这个项目还没有登记期限</div>') : ''}
      <div class="dl-reg">
        ${!p ? `<div class="dl-form-title">登记期限</div><div class="ag-empty" style="margin:4px 0 2px">先在上面选一个项目</div>` : `
        <div class="dl-form-title">登记期限</div>
        ${p.category === 'litigation' ? `<div class="dl-mode">${seg([['rule', '法定期限（13 项规则）'], ['custom', '自定义期限']], s.mode, 'dl-mode')}</div>` : ''}
        ${p.category !== 'litigation' || s.mode === 'custom' ? freeFormHtml(p, s) : `
        <select id="dl-rule" data-act="dl-rule">${deadlineRules().map((x) => `<option value="${esc(x.id)}" ${x.id === s.rule ? 'selected' : ''}>${esc(`${x.name}（${shortPeriod(x.period)}）`)}</option>`).join('')}</select>
        <div class="dl-grid" id="dl-asset-row" ${r?.auto_by_asset ? '' : 'hidden'}>
          <div><label>财产类型（决定期限长短）</label><select id="dl-asset" data-act="dl-asset">${Object.entries(r?.auto_by_asset || ruleById('R06')?.auto_by_asset || {}).map(([k, v]) => `<option value="${esc(k)}" ${k === s.asset ? 'selected' : ''}>${esc(`${v.label}（${v.n}${v.unit}）`)}</option>`).join('')}</select></div>
          <div class="note" style="align-self:end">一份裁定涉及多类财产的，每类各登记一条</div>
        </div>
        <div class="dl-grid">
          <div><label id="dl-date-label">${esc(dateLabelOf(r))}</label><input type="date" id="dl-date" data-act="dl-date" value="${esc(s.date || '')}" /></div>
          <div><label>补充说明（可空）</label><input id="dl-note" placeholder="如：二审 / 对某某公司" /></div>
        </div>
        <div class="dl-calc" id="dl-calc"></div>
        <div class="dl-line"><span class="note" id="dl-basis"></span><button class="btn primary" data-act="dl-rule-add" style="margin-left:auto">登记</button></div>`}
      </div>`}
    </div>
    <div class="modal-foot">
      ${feishuSyncBadgeHtml()}
      <button class="btn xs ghost" data-act="fcal-dry" title="仅预览将新增/更新的日程，不实际写入飞书">预演同步</button>
      <button class="btn ghost" data-act="modal-close" style="margin-left:auto">关闭</button>
    </div>`;
}

/** 当前登记区是自由填报（非诉讼项目，或诉讼项目切到「自定义期限」）。 */
function isFree() {
  const p = findProject(state.dl?.pid);
  return !!p && (p.category !== 'litigation' || state.dl.mode === 'custom');
}

/** 规则 / 日期变动：只改标签与推算结果，不重绘（保住输入）。自由填报无规则可同步。 */
function syncDlForm() {
  if (isFree()) { // 顾问/专项/其他、诉讼「自定义期限」：自由填报，只按「起算日＋天数」帮着算截止日
    const lab = $('dl-date-label');
    if (lab) lab.textContent = '截止日';
    const calc = $('dl-calc');
    const from = $('dl-from')?.value || '';
    const n = Math.floor(Number($('dl-days')?.value || 0));
    const due = from && n > 0 && n <= 3650 ? addPeriod(from, n, '日') : '';
    if (due && $('dl-date')) $('dl-date').value = due;
    if (calc) calc.innerHTML = due ? `截止日 <b>${due}</b>（${esc(cnDate(due))}）<span class="muted"> · 起算日不计入，未顺延节假日，已填入截止日</span>` : '';
    return;
  }
  const r = ruleById($('dl-rule')?.value || '');
  if (state.dl && r) state.dl.rule = r.id;
  const assetRow = $('dl-asset-row');
  if (assetRow) assetRow.hidden = !r?.auto_by_asset;
  if (state.dl && $('dl-asset')?.value) state.dl.asset = $('dl-asset').value;
  const lab = $('dl-date-label');
  if (lab) lab.textContent = dateLabelOf(r);
  const ev = $('dl-date')?.value || '';
  const calc = $('dl-calc');
  const auto = autoOf(r, state.dl?.asset);
  if (calc) {
    if (!r) calc.replaceChildren();
    else if (auto) {
      const due = ev ? addPeriod(ev, auto.n, auto.unit) : '';
      const tail = r.auto_by_asset ? '届满前须向法院申请续行（提前天数按受理法院要求，建议 30 日以上）' : '开始日不计入，未顺延节假日';
      calc.innerHTML = due ? `届满日 <b>${due}</b>（${esc(cnDate(due))}）<span class="muted"> · ${auto.n}${auto.unit}，${tail}</span>` : `<span class="muted">填起算日后自动推算届满日（${auto.n}${auto.unit}）</span>`;
    } else calc.innerHTML = `<span class="muted">无法自动推算：${esc(r.period)}</span>`;
  }
  const basis = $('dl-basis');
  if (basis) basis.textContent = r?.basis ? `依据：${r.basis}` : '';
}

/** 期限弹窗整体重绘：规则/日期由 state.dl 带回，「补充说明」是未登记的草稿，手工保住。 */
function redrawDlModal({ keepNote = true } = {}) {
  const note = keepNote ? $('dl-note')?.value || '' : '';
  setModalBody(renderDlModal());
  if ($('dl-note')) $('dl-note').value = note;
  syncDlForm();
}

/** 期限写入后：同步弹窗、看板数据（不等轮询）。 */
function afterDlWrite(pid, deadlines) {
  const p = findProject(pid);
  if (p) {
    p.deadlines = deadlines;
    const open = deadlines.filter((d) => !dlDone(d) && d.days_left !== null).sort((a, b) => a.days_left - b.days_left);
    p.next_deadline = open[0] || null;
  }
  if (state.dl?.pid === pid) {
    state.dl.list = deadlines;
    state.dl.edit = null;
    state.dl.armed = '';
    if (modalOpen()) {
      state.dl.date = $('dl-date')?.value || '';
      if ($('dl-rule')?.value) state.dl.rule = $('dl-rule').value;
      redrawDlModal();
    }
  }
  if (state.view === 'home' && !state.settings) renderHome();
  else if (state.view === 'proj') renderProjectPage();
  else if (state.view === 'cat' && state.catTab === 'projects') renderProjectList();
  refresh({ quiet: true, force: true });
}

async function registerDeadline(btn) {
  const s = state.dl;
  if (!s?.pid) return toast('先选项目');
  const date = $('dl-date')?.value || '';
  const note = ($('dl-note')?.value || '').trim();
  const withNote = (title) => (note ? `${title}（${note}）` : title);
  let args;
  let tail = '';
  let ms = 4200;
  if (isFree()) {
    // 非诉讼项目（顾问/专项/其他）、诉讼「自定义期限」：不套 13 项规则——类型/标题 + 截止日自由登记
    const lit = findProject(s.pid)?.category === 'litigation';
    const title = ($('dl-free-title')?.value || '').trim();
    if (!title) return toast(lit ? '请填期限类型，如：收集证据' : '请填期限标题');
    if (!date) return toast('请填截止日');
    args = { project: s.pid, title: withNote(title), date, source: 'manual' };
  } else {
    const r = ruleById($('dl-rule')?.value || '');
    if (!r) return toast('先选期限规则');
    const auto = autoOf(r, s.asset);
    if (!date) return toast(r.auto_by_asset ? '请填查封/冻结实施之日' : auto ? '请填起算日（如判决书送达日）' : '请填文书载明的截止日');
    const assetLabel = r.auto_by_asset ? `保全到期·${auto.label}（届满前办续行）` : '';
    args = { project: s.pid, rule: r.id, title: withNote(assetLabel || r.name), ...(auto ? { event_date: date } : { date }), ...(r.auto_by_asset ? { asset: s.asset } : {}), source: 'manual' };
    if (auto) tail = '（未顺延节假日，请回原件核对）';
    ms = 4500;
  }
  await withBtn(btn, async () => {
    const res = await call('deadline_save', args);
    s.date = '';
    for (const id of ['dl-date', 'dl-free-title', 'dl-note', 'dl-from', 'dl-days']) if ($(id)) $(id).value = '';
    toast(`已登记：${res.saved.title} ${res.saved.date}${tail}${fcalNote(res)}`, res.feishu_sync ? Math.max(ms, 6000) : ms);
    afterDlWrite(s.pid, res.deadlines);
  });
}

/** 自动同步飞书日历的结果（服务端未启用或未执行时为空串），附在期限/法院送达归位等操作提示后面；有结果时提示停久一点。 */
export const fcalNote = (r) => (r?.feishu_sync?.note ? `；${r.feishu_sync.note}` : '');

/** 改一条期限（改日期/核验、办结/重开、删除共用）：成功后提示并同步弹窗与看板。 */
function saveDeadline(btn, pid, patch, okMsg) {
  return withBtn(btn, async () => {
    const r = await call(patch.remove ? 'deadline_remove' : 'deadline_save', { project: pid, id: patch.id, ...patch.fields });
    toast(`${okMsg}${fcalNote(r)}`, r?.feishu_sync ? 6000 : undefined);
    afterDlWrite(pid, r.deadlines);
  }, { keepOnOk: true });
}

on({
  'dl-open': (el) => openDeadlines(el.dataset.id, { focus: el.dataset.dl || '' }),
  'dl-new': (el) => openDeadlines('', { date: el.dataset.date || '' }),
  'dl-rule-add': (el) => registerDeadline(el),
  'dl-mode': (el) => { if (!state.dl || state.dl.mode === el.dataset.v) return; state.dl.date = $('dl-date')?.value || ''; state.dl.mode = el.dataset.v; redrawDlModal(); },
  'dl-edit': (el) => { state.dl.edit = el.dataset.dl; state.dl.armed = ''; redrawDlModal(); },
  'dl-edit-cancel': () => { state.dl.edit = null; redrawDlModal({ keepNote: false }); },
  'dl-edit-save': (el) => {
    const date = $('dl-edit-date')?.value;
    if (!date) return toast('日期不能为空');
    return saveDeadline(el, state.dl.pid, { id: el.dataset.dl, fields: { date, verified: $('dl-edit-ver')?.checked === true } }, '已保存');
  },
  'dl-toggle': (el) => saveDeadline(el, state.dl.pid, { id: el.dataset.dl, fields: { status: el.dataset.st } }, el.dataset.st === 'closed' ? '已办结' : '已重开'),
  'dl-del': (el) => {
    // 两步确认：第一次点变「确认删除」，3 秒内再点才删（不另开弹窗，免得盖掉期限弹窗）
    if (state.dl.armed !== el.dataset.dl) {
      state.dl.armed = el.dataset.dl;
      el.textContent = '确认删除';
      clearTimeout(state.dl.armTimer);
      state.dl.armTimer = setTimeout(() => { if (state.dl?.armed === el.dataset.dl) { state.dl.armed = ''; el.textContent = '删除'; } }, 3000);
      return undefined;
    }
    return saveDeadline(el, state.dl.pid, { id: el.dataset.dl, remove: true }, '已删除');
  },
  'dl-quick-done': (el) => saveDeadline(el, el.dataset.id, { id: el.dataset.dl, fields: { status: 'closed' } }, '已办结'),
  'fcal-sync': (el) => triggerFeishuCalendarSync(el, { dryRun: false }),
  'fcal-dry': (el) => triggerFeishuCalendarSync(el, { dryRun: true }),
});

onChange({
  // 规则 / 日期变动：只同步标签与推算结果，不重绘
  'dl-rule': () => syncDlForm(),
  'dl-date': () => syncDlForm(),
  'dl-asset': () => syncDlForm(),
  'dl-days': () => syncDlForm(),
  'dl-proj': (el) => {
    const p = findProject(el.value);
    state.dl = { ...state.dl, pid: p ? p.id : '', list: p?.deadlines || [], edit: null, armed: '', focus: '', date: $('dl-date')?.value || '' };
    redrawDlModal();
  },
});
