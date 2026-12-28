// 法院送达弹窗（2026-11-28 下一期 B）：首页「接下来处理」里的法院送达行。
// 已归入项目的只看结果；留在诉讼中转站的（案号没对上 / 对上多个）给两条路：
//   据此新建诉讼项目（court_prefill 预填 → 用户核对 → court_place create）；
//   归入已有项目（项目选择器，新案号记进该项目 → 下次同案号自动对上）。
// 归位后可撤销（court_place undo：文书退回中转站）。

import { $, PROC_STAGES, call, esc, findProject, on, onChange, rememberNext, roleOptionsHtml, splitNames, state, toast, withBtn } from './core.js';
import { fcalNote } from './deadlines.js';
import { closeModal, modalHead, openModal } from './modal.js';
import { go, refresh } from './nav.js';

const STAGES = PROC_STAGES['诉讼'];
// 案号程序代字 → 阶段（与 mcp/lib/court.mjs stageOfCaseNo 同规则）：项目没登过阶段时按它自己的案号认
const stageOfCaseNo = (c) => {
  const code = String(c || '').replace(/[()（）\s]/g, '').replace(/^\d{4}/, '').replace(/\d+号.*$/, '').replace(/^[一-龥]?\d+/, '');
  return /执/.test(code) ? '执行' : /终/.test(code) ? '二审' : /再|申|监/.test(code) ? '再审' : /初/.test(code) ? '一审' : '';
};
const litProjects = () => (state.data?.projects || []).filter((p) => p.category === 'litigation' && p.status !== 'closed');

export function openCourtModal(m) {
  state.courtForm = { id: m.id, m, mode: m.court?.match === 'multiple' ? 'exist' : 'view', pre: null, loading: false, result: null };
  if (state.courtForm.mode === 'exist') return startMode('exist');
  renderCourtModal();
}

async function startMode(mode, { ocr = false } = {}) {
  const f = state.courtForm;
  f.mode = mode;
  f.loading = true;
  renderCourtModal();
  try {
    const pre = await call('court_prefill', { id: f.id, ocr });
    if (state.courtForm !== f) return;
    const keep = f.v || {};
    f.pre = pre;
    const s = pre.suggest;
    // 再次读取（MinerU 识别后）只补用户还空着的格子，不覆盖已改过的
    const pick = (k, v) => (keep[k] ? keep[k] : v);
    f.v = {
      name: pick('name', s.name), client: pick('client', s.client), role: pick('role', s.role), opponents: pick('opponents', (s.opponents || []).join('、')),
      cause: pick('cause', s.cause), court: pick('court', s.court), case_number: pick('case_number', s.case_number), stage: pick('stage', s.stage),
      hdate: pick('hdate', pre.hearing?.date || ''), htime: pick('htime', pre.hearing?.time || ''), hplace: pick('hplace', pre.hearing?.place || ''),
      pid: keep.pid || (pre.matches.length === 1 ? pre.matches[0].id : ''), advance: keep.advance,
    };
  } catch (e) {
    toast(e?.message || String(e), 5000);
    f.mode = 'view';
  }
  f.loading = false;
  renderCourtModal();
}

function grab() {
  const f = state.courtForm;
  if (!f?.v) return;
  for (const k of ['name', 'client', 'role', 'opponents', 'cause', 'court', 'case_number', 'stage', 'hdate', 'htime', 'hplace', 'pid']) {
    const el = $(`cf-${k}`);
    if (el) f.v[k] = el.value;
  }
  const adv = $('cf-advance');
  if (adv) f.v.advance = adv.checked;
}

function docsLine(pre) {
  if (!pre?.files?.length) return '';
  return `<div class="note">中转站「${esc(pre.folder)}」：${pre.files.map((x) => esc(x.type || x.name)).join('、')}</div>`;
}

function readNote(pre) {
  const r = pre?.read;
  if (!r) return '';
  const parts = [];
  if (r.unread.length) {
    parts.push(`<div class="note">读不出文字：${r.unread.map(esc).join('、')}（法院的 PDF 常没有文字层）。当事人、案由、开庭时间请对照文书填写，或
      <button class="btn ghost sm" data-act="cf-ocr">用 OCR 识别后补全</button></div>`);
  }
  if (r.needs_auth) parts.push('<div class="note">当前已配置云端 OCR，但尚未开启「允许上传云端」：到 设置 → 文档识别 打开开关后再点识别。</div>');
  for (const e of r.errors) parts.push(`<div class="err-text">${esc(e)}</div>`);
  return parts.join('');
}

function hearingFields(v, pre) {
  return `
    <div><label>开庭日期</label><input id="cf-hdate" type="date" value="${esc(v.hdate)}" /></div>
    <div><label>开庭时间</label><input id="cf-htime" type="time" value="${esc(v.htime)}" /></div>
    <div class="full"><label>开庭地点</label><input id="cf-hplace" value="${esc(v.hplace)}" placeholder="如：第三法庭" /></div>
    <div class="full note">${v.hdate ? `将登记为期限「开庭」（未核验）${pre?.hearing?.ocr ? '；开庭时间是 OCR 识别的，务必对照传票原件' : ''}` : '填了开庭日期才会登记期限；没有传票可留空'}</div>`;
}

const stageOpts = (v) => `<option value="" ${!v ? 'selected' : ''}>（未定）</option>${STAGES.map((s) => `<option ${s === v ? 'selected' : ''}>${esc(s)}</option>`).join('')}`;

function newBody(f) {
  const v = f.v;
  return `
    ${docsLine(f.pre)}
    ${readNote(f.pre)}
    <div class="form" style="margin-top:8px">
      <div class="full"><label>客户 / 委托人<span class="req">*</span></label><input id="cf-client" value="${esc(v.client)}" placeholder="如：某某科技有限公司" /></div>
      <div class="full"><label>事项简称<span class="req">*</span></label><input id="cf-name" value="${esc(v.name)}" placeholder="如：某某诉某某买卖合同纠纷" /></div>
      <div><label>我方地位</label><select id="cf-role">${roleOptionsHtml(v.role)}</select></div>
      <div><label>当前程序阶段</label><select id="cf-stage">${stageOpts(v.stage)}</select></div>
      <div class="full"><label>对方当事人</label><input id="cf-opponents" value="${esc(v.opponents)}" placeholder="多个用顿号隔开" /></div>
      <div><label>案由</label><input id="cf-cause" value="${esc(v.cause)}" placeholder="如：买卖合同纠纷" /></div>
      <div><label>法院</label><input id="cf-court" value="${esc(v.court)}" /></div>
      <div class="full"><label>案号</label><input id="cf-case_number" value="${esc(v.case_number)}" /></div>
      ${hearingFields(v, f.pre)}
    </div>
    <div class="note" style="margin-top:8px">以上从短信和文书里读出，请逐项核对。建好后这批文书移进项目的法院文件目录（对方的起诉状等进「对方提交」），可以撤销。</div>`;
}

function existBody(f) {
  const v = f.v;
  const pre = f.pre;
  const hits = new Set(pre.matches.map((x) => x.id));
  const list = litProjects().sort((a, b) => hits.has(b.id) - hits.has(a.id));
  const p = findProject(v.pid);
  let rec = '';
  if (p && pre.case_number) {
    const same = (a) => String(a || '').replace(/[()（）\s]/g, '') === pre.case_number.replace(/[()（）\s]/g, '');
    if (same(p.case_number) || (p.procedure_history_detail || []).some((h) => same(h.case_number))) rec = '<div class="note">这个案号已经在该项目里。</div>';
    else if (!p.case_number) rec = `<div class="note">该项目还没有案号：${esc(pre.case_number)} 会设为当前案号。</div>`;
    else if (pre.stage && pre.stage !== (p.procedure_stage || stageOfCaseNo(p.case_number))) {
      const adv = v.advance ?? true;
      rec = `<label class="chk" style="display:flex;margin-top:6px"><input type="checkbox" id="cf-advance" data-act="cf-advance" ${adv ? 'checked' : ''} />推进到「${esc(pre.stage)}」，案号改为 ${esc(pre.case_number)}（原阶段 ${esc(p.procedure_stage || stageOfCaseNo(p.case_number) || '—')} · ${esc(p.case_number)} 进历经阶段）</label>
        <div class="note">${adv ? '推进后我方地位请在项目「程序」里按新阶段改（如被告 → 上诉人）。' : `不推进：${esc(pre.case_number)} 只记进历经阶段，下次同案号短信照样能对上。`}</div>`;
    } else rec = `<div class="note">${esc(pre.case_number)} 会记进该项目的历经阶段，下次同案号短信就能自动对上。</div>`;
  }
  return `
    ${docsLine(pre)}
    ${pre.matches.length > 1 ? `<div class="note">案号对上了 ${pre.matches.length} 个项目：${pre.matches.map((x) => esc(x.name)).join('、')}，请选一个。</div>` : ''}
    <div class="form" style="margin-top:8px">
      <div class="full"><label>诉讼项目<span class="req">*</span></label><select id="cf-pid" data-act="cf-pid">
        <option value="" ${!v.pid ? 'selected' : ''}>（选择项目）</option>
        ${list.map((x) => `<option value="${esc(x.id)}" ${x.id === v.pid ? 'selected' : ''}>${hits.has(x.id) ? '★ ' : ''}${esc(x.name)}${x.case_number ? ` · ${esc(x.case_number)}` : ''}</option>`).join('')}
      </select></div>
      ${hearingFields(v, pre)}
    </div>
    ${rec}
    <div class="note" style="margin-top:8px">常见情形：同一案件进了二审或执行，换了新案号。归入后这批文书移进该项目的法院文件目录，可以撤销。</div>`;
}

function resultBody(r) {
  return `
    <div class="note">已${r.created_project ? '新建诉讼项目并' : ''}归入「${esc(r.project.name)}」：${r.moved} 份文书${r.recorded_text ? `；案号${esc(r.recorded_text)}` : ''}。</div>
    <div class="fm-list" style="margin-top:6px">${r.items.map((it) => `<div class="fm-row"><div class="fm-main"><b>${esc(it.name)}</b><span>${esc(it.placed)}</span></div></div>`).join('')}</div>
    ${r.deadline ? `<div class="note" style="margin-top:6px">已登记期限：${esc(r.deadline.date)} ${esc(r.deadline.title)}（未核验，请对照传票原件）</div>` : ''}
    ${(r.notes || []).map((n) => `<div class="note">${esc(n)}</div>`).join('')}
    ${r.feishu_sync?.note ? `<div class="note" style="margin-top:6px">${esc(r.feishu_sync.note)}</div>` : ''}
    ${(r.errors || []).map((e) => `<div class="err-text">${esc(e.rel)}：${esc(e.error)}</div>`).join('')}`;
}

function renderCourtModal() {
  const f = state.courtForm;
  if (!f) return;
  const m = f.m;
  const c = m.court || {};
  const title = `法院送达 · ${esc(c.case_number || m.subject || '')}`;
  if (f.result) {
    openModal(`${modalHead(title)}<div class="modal-body">${resultBody(f.result)}</div>
      <div class="modal-foot">
        <button class="btn primary" data-act="cf-open">打开项目</button>
        <button class="btn ghost" data-act="cf-undo">撤销</button>
        <button class="btn ghost" data-act="modal-close">完成</button>
      </div>`, { width: 600 });
    return;
  }
  if (f.loading) {
    openModal(`${modalHead(title)}<div class="modal-body"><div class="note">正在读送达文书…</div></div>`, { width: 600 });
    return;
  }
  if (f.mode === 'new' || f.mode === 'exist') {
    openModal(`${modalHead(`${f.mode === 'new' ? '据此新建诉讼项目' : '归入已有项目'} · ${esc(c.case_number || '')}`)}
      <div class="modal-body">${f.mode === 'new' ? newBody(f) : existBody(f)}</div>
      <div class="modal-foot">
        <button class="btn primary" data-act="cf-submit">${f.mode === 'new' ? '新建项目并归集' : '归入并归集'}</button>
        <button class="btn ghost" data-act="cf-switch">${f.mode === 'new' ? '改为归入已有项目' : '改为新建项目'}</button>
        <button class="btn ghost" data-act="cf-back">返回</button>
      </div>`, { width: 600 });
    return;
  }
  const left = !c.project;
  openModal(`
    ${modalHead(title)}
    <div class="modal-body">
      <div class="note">${esc(c.court || '')} ${esc(c.case_number || '')}：${c.documents || 0} 份文书${c.project ? `，已归入「${esc(c.project)}」` : c.match === 'multiple' ? '，案号对上了多个诉讼项目，文件留在诉讼中转站' : '，案号没有对上任何诉讼项目，文件留在诉讼中转站'}。</div>
      ${c.deadline ? `<div class="note">已登记期限：${esc(c.deadline)}（未核验，请对照传票原件）</div>` : ''}
      ${c.error ? `<div class="err-text">${esc(c.error)}</div>` : ''}
      ${(c.notes || []).filter((n) => !/^案件库里没有案号|^案号对上了多个项目/.test(n)).map((n) => `<div class="note">${esc(n)}</div>`).join('')}
    </div>
    <div class="modal-foot">
      ${left && c.documents ? `<button class="btn primary" data-act="cf-new">据此新建诉讼项目</button>
      <button class="btn ghost" data-act="cf-exist">归入已有项目</button>
      <button class="btn ghost" data-act="cf-intake">去诉讼中转站</button>` : ''}
      <button class="btn ${left && c.documents ? 'ghost' : 'primary'}" data-act="mail-ignore" data-id="${esc(m.id)}">知道了</button>
    </div>`, { width: 600 });
}

on({
  'cf-new': () => startMode('new'),
  'cf-exist': () => startMode('exist'),
  'cf-switch': () => { grab(); startMode(state.courtForm.mode === 'new' ? 'exist' : 'new'); },
  'cf-back': () => { const f = state.courtForm; f.mode = 'view'; f.v = null; renderCourtModal(); },
  'cf-ocr': (el) => withBtn(el, async () => { grab(); await startMode(state.courtForm.mode, { ocr: true }); }),
  'cf-intake': () => { closeModal(); go('cat', { cat: 'litigation', tab: 'intake' }); },
  'cf-open': () => { const r = state.courtForm?.result; closeModal(); state.courtForm = null; if (r) go('proj', { pid: r.project.id }); },
  'cf-submit': (el) => withBtn(el, async () => {
    grab();
    const f = state.courtForm;
    const v = f.v;
    const hearing = v.hdate ? { date: v.hdate, time: v.htime || '', place: v.hplace || '' } : undefined;
    let args;
    if (f.mode === 'new') {
      if (!v.client.trim()) throw new Error('请填客户 / 委托人');
      if (!v.name.trim()) throw new Error('请填事项简称');
      args = { id: f.id, hearing, create: { name: v.name.trim(), client: v.client.trim(), role: v.role || '', opponents: splitNames(v.opponents), cause: v.cause.trim(), court: v.court.trim(), case_number: v.case_number.trim(), stage: v.stage || '' } };
    } else {
      if (!v.pid) throw new Error('请选择诉讼项目');
      args = { id: f.id, hearing, project: v.pid, advance: !!$('cf-advance') && v.advance !== false };
    }
    f.result = await call('court_place', args);
    if (f.result?.project?.id) {
      rememberNext({ pid: f.result.project.id, kind: f.result.created_project ? 'create' : 'court', count: f.result.moved || 1, dest: v.case_number || '' });
    }
    renderCourtModal();
    refresh({ quiet: true, force: true });
  }),
  'cf-undo': (el) => withBtn(el, async () => {
    const f = state.courtForm;
    const r = await call('court_place', { id: f.id, undo: true });
    state.courtForm = null;
    closeModal();
    toast(`已撤销：${r.restored} 份文书退回诉讼中转站${r.created_project ? `；新建的项目「${r.project_name}」保留，不需要请自行删除` : ''}${fcalNote(r)}`, r.feishu_sync ? 6500 : 5000);
    refresh({ quiet: true, force: true });
  }, { keepOnOk: true }),
});

onChange({
  'cf-pid': () => { grab(); state.courtForm.v.advance = undefined; renderCourtModal(); },
  'cf-advance': () => { grab(); renderCourtModal(); },
});
