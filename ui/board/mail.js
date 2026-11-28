// 收件确认（2026-11-27 探索）：首页「接下来处理」里的邮件任务行 → 确认弹窗（归入已有项目 / 新建项目 / 忽略）。
// 分诊（是不是任务、客户、建议事项名）由 AI 写进 triage；这里只预填，用户点「确认归入」才调 inbox_accept。

import { $, CAT_LABEL, call, catKey, esc, findProject, fmtSize, hasItems, on, onChange, rememberNext, seg, state, timeAgo, toast, withBtn } from './core.js';
import { closeModal, modalHead, modalOpen, openModal } from './modal.js';
import { go, refresh } from './nav.js';
import { itemCatsOf } from './project-modals.js';

const TYPE_TO_CAT = { 合同审核: 'counsel', 出具意见: 'counsel', 咨询回复: 'counsel', 起草文书: 'counsel', 诉讼材料: 'litigation' };
// 首轮初稿默认勾选的任务类型（与 mcp/lib/draft.mjs DRAFT_TYPES 一致）
const DRAFT_TYPES = ['合同审核', '出具意见', '咨询回复', '起草文书'];
const TYPE_TO_ITEM = { 合同审核: '合同审核', 出具意见: '专项意见', 咨询回复: '日常咨询', 起草文书: '专项意见' };

const itemsOf = (id) => (state.data?.inbox?.items || []).find((m) => m.id === id);
const sender = (m) => m.from?.name || m.from?.email || '';

/** 首页「接下来处理」用：每封待确认邮件一行；首轮初稿跑完、待定稿回信的一行。 */
export function mailRecs() {
  const replies = (state.data?.inbox?.replies || []).map((m) => ({
    kind: 'reply', mail: m.id, score: 92, at: m.draft?.started_at || '', name: m.subject || '（无主题）',
    reason: `初稿已出 · ${m.accepted?.project_name || ''} · 待定稿回信`, action: '回信',
  }));
  return [...replies, ...(state.data?.inbox?.items || []).map((m) => ({
    kind: 'mail', mail: m.id, score: m.kind === 'court' ? 105 : 88, at: m.received_at || '',
    name: m.subject || '（无主题）',
    reason: m.kind === 'court'
      ? `法院送达 · ${m.court?.case_number || ''}${m.court?.project ? '' : ' · 留在诉讼中转站'}`
      : m.source === 'wechat'
        ? `微信·疑似 · ${m.chat} · ${sender(m)}：${m.excerpt || ''}`
        : `${sender(m)} · ${m.triage?.summary || (m.suggest ? `建议归入 ${m.suggest.project_name}` : m.excerpt || '')}`,
    action: m.kind === 'court' ? '查看' : '确认',
  }))];
}

// ---------------------------------------------------------------- 定稿回信（两步：预览 → 发送）

export async function openReplyModal(id) {
  let ctx;
  try { ctx = await call('reply_context', { id }); } catch (e) { return toast(e?.message || String(e), 5000); }
  state.replyForm = {
    id, ctx, stage: 'edit', preview: null,
    to: ctx.to.map((a) => a.email).join(', '), cc: ctx.cc.map((a) => a.email).join(', '), subject: ctx.subject, body: ctx.body,
    picked: new Set(ctx.files.filter((f) => f.final).slice(0, 3).map((f) => f.path)),
  };
  renderReplyModal();
}

function renderReplyModal() {
  const f = state.replyForm;
  const c = f.ctx;
  if (c.source === 'wechat') {
    // 微信不能代发：只给回复草稿 + 复制，发完点「已回复，办结」
    openModal(`
      ${modalHead(`微信回复 · ${esc(c.chat)}`)}
      <div class="modal-body">
        <div class="form"><div class="full"><label>回复草稿${c.draft_file ? '（来自首轮初稿，可直接改）' : ''}</label><textarea id="rp-body" rows="9">${esc(f.body)}</textarea></div></div>
        <div class="note" style="margin-top:8px">微信不能由工作台代发：复制后到微信「${esc(c.chat)}」里粘贴发送；要发的文件在事项工作目录${c.files.length ? `（${c.files.slice(0, 3).map((x) => esc(x.name)).join('、')}）` : ''}。</div>
      </div>
      <div class="modal-foot">
        <button class="btn primary" data-act="rp-copy">复制回复</button>
        <button class="btn ghost" data-act="rp-done">已回复，办结</button>
        <button class="btn ghost" data-act="modal-close">取消</button>
      </div>`, { width: 600 });
    return;
  }
  if (f.stage === 'preview') {
    const p = f.preview;
    openModal(`
      ${modalHead(`确认发送 · ${esc(p.subject)}`)}
      <div class="modal-body">
        <div class="note">发件：${esc(p.account.email)}</div>
        <div class="note">收件：${esc(p.to.map((a) => a.email).join('、'))}</div>
        <div class="note">抄送：${p.cc.length ? esc(p.cc.map((a) => a.email).join('、')) : '无'}</div>
        <div class="note">附件：${p.attachments.length ? p.attachments.map((a) => `${esc(a.name)}（${fmtSize(a.size)}）`).join('、') : '无'}</div>
        <pre class="note" style="white-space:pre-wrap;margin-top:10px;max-height:260px;overflow:auto">${esc(p.body)}</pre>
        <div class="note" style="margin-top:8px">点「发送」立即发出，发出后无法撤回；回信会存档到事项工作目录。</div>
      </div>
      <div class="modal-foot">
        <button class="btn primary" data-act="rp-send">发送</button>
        <button class="btn ghost" data-act="rp-back">返回修改</button>
        <button class="btn ghost" data-act="modal-close">取消</button>
      </div>`, { width: 620 });
    return;
  }
  openModal(`
    ${modalHead(`定稿回信 · ${esc(c.subject)}`)}
    <div class="modal-body">
      <div class="note">发件：${c.from?.email ? esc(c.from.email) : '<span class="err-text">找不到发件邮箱（himalaya 没有默认账号）</span>'}${c.replies.length ? ` · 已回过 ${c.replies.length} 次` : ''}</div>
      <div class="form">
        <div><label>收件人<span class="req">*</span></label><input id="rp-to" value="${esc(f.to)}" /></div>
        <div><label>抄送</label><input id="rp-cc" value="${esc(f.cc)}" placeholder="多个用逗号隔开" /></div>
        <div class="full"><label>主题</label><input id="rp-subject" value="${esc(f.subject)}" /></div>
        <div class="full"><label>正文<span class="req">*</span>${c.draft_file ? '（来自回信草稿，可直接改）' : ''}</label><textarea id="rp-body" rows="10">${esc(f.body)}</textarea></div>
      </div>
      <div style="margin-top:10px"><label>附件（勾选定稿文件）</label>
        ${c.files.length ? c.files.map((x) => `<label class="chk" style="display:flex;margin:4px 0"><input type="checkbox" data-act="rp-file" data-path="${esc(x.path)}" ${f.picked.has(x.path) ? 'checked' : ''} />${esc(x.name)}<span class="note" style="margin-left:6px">${fmtSize(x.size)}${x.final ? ' · 定稿' : ''}</span></label>`).join('')
    : '<div class="note">工作目录里还没有文件</div>'}
      </div>
    </div>
    <div class="modal-foot">
      <button class="btn primary" data-act="rp-preview">预览</button>
      <button class="btn ghost" data-act="rp-done" title="这封邮件不需要回信">不回信，办结</button>
      <button class="btn ghost" data-act="modal-close">取消</button>
    </div>`, { width: 620 });
}

function grabReply() {
  const f = state.replyForm;
  if (!f || f.stage !== 'edit') return;
  f.to = $('rp-to')?.value ?? f.to;
  f.cc = $('rp-cc')?.value ?? f.cc;
  f.subject = $('rp-subject')?.value ?? f.subject;
  f.body = $('rp-body')?.value ?? f.body;
}
const emails = (s) => String(s || '').split(/[,，;；\s]+/).map((x) => x.trim()).filter(Boolean);

function initForm(m) {
  const t = m.triage || {};
  const sug = m.suggest && findProject(m.suggest.project_id) ? m.suggest : null;
  const cat = TYPE_TO_CAT[t.task_type] || 'counsel';
  return {
    id: m.id,
    mode: sug ? 'exist' : 'new',
    pid: sug?.project_id || '',
    itemRel: sug?.item_rel || '',
    items: null, // 选中项目的事项清单（project_workspace 拉取）
    newItemCat: t.item_category || TYPE_TO_ITEM[t.task_type] || '',
    newItemName: t.item_name || '',
    cat,
    client: t.client || '',
    pname: t.item_name || '',
    draft: m.source !== 'wechat' && DRAFT_TYPES.includes(t.task_type), // 微信疑似默认不开工（误报多，用户勾了才跑）
  };
}

async function loadItems(f) {
  const p = findProject(f.pid);
  f.items = null;
  if (!p || !hasItems(p.category)) return;
  try { f.items = (await call('project_workspace', { project: p.id })).items || []; } catch { f.items = []; }
}

export async function openMailModal(id) {
  const m = itemsOf(id);
  if (!m) return toast('这封邮件已经处理过了');
  if (m.kind === 'court') return openCourtModal(m);
  state.mailForm = initForm(m);
  await loadItems(state.mailForm);
  renderMailModal();
}

function openCourtModal(m) {
  const c = m.court || {};
  openModal(`
    ${modalHead(`法院送达 · ${esc(c.case_number || m.subject)}`)}
    <div class="modal-body">
      <div class="note">${esc(c.court || '')} ${esc(c.case_number || '')}：${c.documents || 0} 份文书${c.project ? `，已归入「${esc(c.project)}」` : '，案号没有对上唯一的诉讼项目，文件留在诉讼中转站'}。</div>
      ${c.deadline ? `<div class="note">已登记期限：${esc(c.deadline)}（未核验，请对照传票原件）</div>` : ''}
      ${c.error ? `<div class="err-text">${esc(c.error)}</div>` : ''}
      ${(c.notes || []).map((n) => `<div class="note">${esc(n)}</div>`).join('')}
    </div>
    <div class="modal-foot">
      ${c.project ? '' : '<button class="btn primary" data-act="mail-court-intake">去诉讼中转站归集</button>'}
      <button class="btn ${c.project ? 'primary' : 'ghost'}" data-act="mail-ignore" data-id="${esc(m.id)}">知道了</button>
    </div>`, { width: 560 });
}

function projectOptions(f) {
  const list = (state.data?.projects || []).filter((p) => p.status !== 'closed');
  return `<option value="" ${!f.pid ? 'selected' : ''}>（选择项目）</option>${list.map((p) =>
    `<option value="${esc(p.id)}" ${p.id === f.pid ? 'selected' : ''}>${esc(CAT_LABEL[catKey(p.category)] || '')} · ${esc(p.name)}${p.client && !p.name.includes(p.client) ? `（${esc(p.client)}）` : ''}</option>`).join('')}`;
}

function itemFields(category, f) {
  const cats = itemCatsOf(category);
  const cat = cats.includes(f.newItemCat) ? f.newItemCat : cats[0] || '';
  return `
    <div><label>事项类别</label><select id="mf-icat" data-act="mf-icat">${cats.map((c) => `<option ${c === cat ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select></div>
    <div><label>事项名<span class="req">*</span></label><input id="mf-iname" value="${esc(f.newItemName)}" placeholder="如：采购合同审核" /></div>`;
}

function renderMailModal() {
  const f = state.mailForm;
  const m = itemsOf(f.id);
  if (!m) { closeModal(); return; }
  const t = m.triage;
  const p = findProject(f.pid);
  let target = '';
  if (f.mode === 'exist') {
    const itemSel = p && hasItems(p.category) ? `
      <div><label>事项</label><select id="mf-item" data-act="mf-item">
        <option value="" ${!f.itemRel ? 'selected' : ''}>＋ 新建事项</option>
        ${(f.items || []).map((it) => `<option value="${esc(it.rel)}" ${it.rel === f.itemRel ? 'selected' : ''}>${esc(it.cat || '')} · ${esc(it.label || it.name || it.rel)}</option>`).join('')}
      </select></div>
      ${f.itemRel ? '' : itemFields(p.category, f)}` : '';
    target = `
      <div><label>项目<span class="req">*</span></label><select id="mf-pid" data-act="mf-pid">${projectOptions(f)}</select></div>
      ${m.suggest && m.suggest.project_id === f.pid ? `<div class="note" style="grid-column:1/-1">建议依据：${esc(m.suggest.reason)}</div>` : ''}
      ${itemSel}`;
  } else {
    const cats = ['litigation', 'counsel', 'special', 'other'];
    target = `
      <div><label>项目类型</label><select id="mf-cat" data-act="mf-cat">${cats.map((c) => `<option value="${c}" ${c === f.cat ? 'selected' : ''}>${CAT_LABEL[c]}</option>`).join('')}</select></div>
      <div><label>客户${f.cat === 'counsel' ? '<span class="req">*</span>' : ''}</label><input id="mf-client" value="${esc(f.client)}" placeholder="客户全称" /></div>
      ${f.cat === 'counsel' ? '' : `<div><label>项目名称<span class="req">*</span></label><input id="mf-pname" value="${esc(f.pname)}" /></div>`}
      ${hasItems(f.cat) ? itemFields(f.cat, f) : ''}`;
  }
  openModal(`
    ${modalHead(`${m.source === 'wechat' ? '微信确认' : '收件确认'} · ${esc(m.subject || '（无主题）')}`)}
    <div class="modal-body">
      ${m.source === 'wechat' ? `<div class="note"><b>微信·疑似</b>：${esc(m.chat)}${m.signals?.watched ? '（关注会话）' : ''}</div><blockquote class="note" style="margin:6px 0;padding-left:10px;border-left:3px solid var(--line, #ddd)">${esc(m.excerpt || '')}</blockquote>` : ''}
      <div class="note">${esc(sender(m))}${m.from?.email && m.from?.name ? ` &lt;${esc(m.from.email)}&gt;` : ''} · ${esc(timeAgo(Date.parse(m.received_at)))}${m.attachments.length ? ` · 附件 ${m.attachments.map(esc).join('、')}` : ' · 无附件'}</div>
      ${t?.summary ? `<div class="note"><b>AI 概括</b>：${esc(t.summary)}${t.due ? `（期限 ${esc(t.due)}）` : ''}</div>` : `<div class="note">${esc(m.excerpt || '')}</div>`}
      <div style="margin:12px 0 8px">${seg([['exist', '归入已有项目'], ['new', '新建项目']], f.mode, 'mf-mode')}</div>
      <div class="form">${target}</div>
      ${(f.mode === 'exist' ? p && hasItems(p.category) : hasItems(f.cat)) ? (state.data?.config?.draft_guard_ok
    ? `<label class="chk" style="margin-top:10px"><input type="checkbox" id="mf-draft" ${f.draft ? 'checked' : ''} />确认后开始首轮初稿（后台运行：写初稿和回信草稿，可联网检索，不发信）</label>`
    : '<div class="note" style="margin-top:10px">首轮初稿：安全护栏还没在本机验证，暂不能自动开工（在仓库目录运行 node scripts/draft-try.mjs 验证）。</div>') : ''}
      <div class="note" style="margin-top:8px">正文存为 .md、附件移进客户文件目录；归错了可以撤销。</div>
    </div>
    <div class="modal-foot">
      <button class="btn primary" data-act="mail-accept">确认归入</button>
      <button class="btn ghost" data-act="mail-ignore" data-id="${esc(m.id)}">忽略这封</button>
      <button class="btn ghost" data-act="modal-close">取消</button>
    </div>`, { width: 600 });
}

/** 弹窗里正在填的文本框先收进表单，再重绘（切换下拉时不丢输入）。 */
function grab() {
  const f = state.mailForm;
  if (!f) return;
  if ($('mf-iname')) f.newItemName = $('mf-iname').value;
  if ($('mf-icat')) f.newItemCat = $('mf-icat').value;
  if ($('mf-client')) f.client = $('mf-client').value;
  if ($('mf-pname')) f.pname = $('mf-pname').value;
  if ($('mf-draft')) f.draft = $('mf-draft').checked;
}

onChange({
  'rp-file': (el) => { const f = state.replyForm; if (el.checked) f.picked.add(el.dataset.path); else f.picked.delete(el.dataset.path); },
  'mf-pid': async (el) => { grab(); state.mailForm.pid = el.value; state.mailForm.itemRel = ''; await loadItems(state.mailForm); renderMailModal(); },
  'mf-item': (el) => { grab(); state.mailForm.itemRel = el.value; renderMailModal(); },
  'mf-cat': (el) => { grab(); state.mailForm.cat = el.value; renderMailModal(); },
  'mf-icat': (el) => { state.mailForm.newItemCat = el.value; },
});

on({
  'mf-mode': (el) => { grab(); state.mailForm.mode = el.dataset.v; renderMailModal(); },
  'mail-accept': (el) => {
    grab();
    const f = state.mailForm;
    const args = { id: f.id };
    let category;
    if (f.mode === 'exist') {
      const p = findProject(f.pid);
      if (!p) return toast('请选择项目');
      args.project = p.id;
      category = p.category;
    } else {
      if (f.cat === 'counsel' && !f.client.trim()) return toast('顾问项目要填客户');
      if (f.cat !== 'counsel' && !f.pname.trim()) return toast('请填写项目名称');
      args.create = { category: f.cat, client: f.client.trim(), ...(f.cat === 'counsel' ? {} : { name: f.pname.trim() }) };
      category = f.cat;
    }
    if (hasItems(category)) {
      if (f.mode === 'exist' && f.itemRel) args.item_rel = f.itemRel;
      else {
        if (!f.newItemName.trim()) return toast('请填写事项名');
        args.item = { category: f.newItemCat || itemCatsOf(category)[0], name: f.newItemName.trim() };
      }
    }
    return withBtn(el, async () => {
      const r = await call('inbox_accept', args);
      const a = r.accepted;
      let drafted = '';
      if (f.draft && a.item_rel && $('mf-draft')) {
        try { await call('draft_start', { id: f.id }); drafted = '；首轮初稿已在后台开始，写完会出现在「正在处理」'; } catch (e) { drafted = `；首轮初稿没能开始：${e?.message || e}`; }
      }
      rememberNext({ pid: a.project_id, rel: a.item_rel || '', kind: a.created_project ? 'create' : a.item_rel ? 'item' : 'open' });
      state.ws = null;
      state.mailForm = null;
      closeModal();
      toast(`已归入「${a.project_name}」：${a.files.length} 个文件${drafted}`, drafted ? 6000 : 3500);
      refresh({ quiet: true, force: true });
    }, { keepOnOk: true });
  },
  'mail-ignore': (el) => withBtn(el, async () => {
    await call('inbox_dismiss', { id: el.dataset.id, action: 'ignore' });
    state.mailForm = null;
    closeModal();
    toast('已从待处理里拿掉（可在对话里让 AI 恢复）', 2600);
    refresh({ quiet: true, force: true });
  }, { keepOnOk: true }),
  'rp-preview': (el) => {
    grabReply();
    const f = state.replyForm;
    if (!emails(f.to).length) return toast('请填写收件人');
    if (!f.body.trim()) return toast('正文是空的');
    return withBtn(el, async () => {
      f.preview = await call('reply_preview', { id: f.id, to: emails(f.to), cc: emails(f.cc), subject: f.subject, body: f.body, attachments: [...f.picked] });
      f.stage = 'preview';
      renderReplyModal();
    });
  },
  'rp-copy': async () => {
    const t = $('rp-body')?.value || '';
    try { await navigator.clipboard.writeText(t); toast('已复制，去微信里粘贴发送', 2600); } catch {
      $('rp-body')?.select(); toast('浏览器不让直接写剪贴板：已全选，请按 Ctrl+C 复制', 3500);
    }
  },
  'rp-back': () => { state.replyForm.stage = 'edit'; renderReplyModal(); },
  'rp-send': (el) => withBtn(el, async () => {
    const f = state.replyForm;
    const r = await call('reply_send', { id: f.id, token: f.preview.token });
    state.replyForm = null;
    closeModal();
    toast(`已发出回信给 ${r.to.map((a) => a.email).join('、')}`, 4000);
    refresh({ quiet: true, force: true });
  }, { keepOnOk: true }),
  'rp-done': (el) => withBtn(el, async () => {
    await call('inbox_dismiss', { id: state.replyForm.id, action: 'done' });
    state.replyForm = null;
    closeModal();
    toast('已办结，不回信', 2600);
    refresh({ quiet: true, force: true });
  }, { keepOnOk: true }),
  'mail-court-intake': () => { closeModal(); go('cat', { cat: 'litigation', tab: 'intake' }); },
  'mail-fetch': (el) => withBtn(el, () => runFetchModal()),
});

// ---------------------------------------------------------------- 收取弹窗（进度条 + 收到了什么）

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function fetchRow(m) {
  const court = m.kind === 'court';
  const who = m.source === 'feishu' ? '飞书 12368' : (m.from?.name || m.from?.email || '');
  const where = court ? (m.court?.project ? `已归入「${m.court.project}」` : m.court?.status === 'no_link' ? '没认出送达链接' : '留在诉讼中转站') : '';
  return `<div class="fm-row">
    <span class="tag ${court ? 'warn' : ''}">${court ? '法院送达' : '邮件'}</span>
    <div class="fm-main"><b>${esc(m.subject || m.excerpt || '（无主题）')}</b><span>${esc(who)}${m.court?.case_number ? ` · ${esc(m.court.case_number)}` : ''}${where ? ` · ${esc(where)}` : ''}</span></div>
  </div>`;
}

function renderFetchModal() {
  const st = state.fetchModal || {};
  // 只认这次收取的进度：服务端还没开始写（读到的是上一次收完的 running:false）时当作准备中，不闪上次的计数
  const p = st.prog?.running ? st.prog : { stage: 'starting' };
  const mail = p.mail || {};
  const fs = p.feishu || {};
  const done = !st.running;
  const total = (mail.total || 0) + (fs.total || 0);
  const pct = done ? 100 : total ? Math.round(((mail.done || 0) + (fs.done || 0)) * 100 / total) : 0;
  const stageText = done ? '收取完成'
    : p.stage === 'mail_list' ? '正在连接邮箱…'
      : p.stage === 'mail_read' ? `正在读邮件 ${mail.done || 0}/${mail.total || 0}${p.current ? `：${p.current}` : ''}`
        : p.stage === 'feishu' ? `正在处理飞书 12368 短信 ${fs.done || 0}/${fs.total || 0}`
          : '正在准备…';
  const r = st.res;
  let body;
  if (!done) {
    body = `<div class="fm-bar"><i style="width:${pct}%"></i></div><div class="note" style="margin-top:10px">${esc(stageText)}</div>`;
  } else if (r?.status === 'busy') {
    body = '<div class="note">另一次收取还在进行，等它跑完再点。</div>';
  } else {
    const mails = (r?.added || []).filter((m) => m.source !== 'feishu');
    const fss = (r?.added || []).filter((m) => m.source === 'feishu');
    const errs = r?.errors || []; // 服务端已把飞书的错误并进 errors，这里不再拼第二遍
    body = `
      <div class="fm-bar"><i style="width:100%"></i></div>
      <div class="note" style="margin-top:10px">${mails.length + fss.length ? `新到 ${mails.length + fss.length} 条` : '没有新的'}${r?.skipped ? `（跳过已收过的 ${r.skipped} 封）` : ''}${r?.feishu?.ignored ? `，飞书群忽略 ${r.feishu.ignored} 条普通消息` : ''}${mails.some((m) => m.kind !== 'court') ? '。普通邮件等 AI 分诊后会预填去向' : ''}。</div>
      ${(mails.length || fss.length) ? `<div class="fm-list">${[...mails, ...fss].map(fetchRow).join('')}</div>` : ''}
      ${errs.length ? `<div class="err-text" style="margin-top:8px">${errs.map(esc).join('<br>')}</div>` : ''}`;
  }
  openModal(`
    ${modalHead('收取 · 邮箱与飞书')}
    <div class="modal-body">${body}</div>
    <div class="modal-foot">${done ? '<button class="btn primary" data-act="modal-close">完成</button>' : ''}</div>`, { width: 560 });
}

async function runFetchModal() {
  state.fetchModal = { running: true, prog: { stage: 'starting' }, res: null };
  renderFetchModal();
  const job = call('mail_fetch', {})
    .then((r) => { if (state.fetchModal) state.fetchModal.res = r; })
    .catch((e) => { if (state.fetchModal) state.fetchModal.res = { status: 'error', errors: [e?.message || String(e)] }; });
  while (state.fetchModal && !state.fetchModal.res) {
    await sleep(600);
    if (!modalOpen()) { state.fetchModal = null; return job; } // 弹窗被关掉就不再轮询，收取继续在后台跑完
    try {
      state.fetchModal.prog = await call('inbox_progress', {});
      renderFetchModal();
    } catch { /* 进度暂时读不到，继续等 */ }
  }
  if (!state.fetchModal) return job;
  state.fetchModal.running = false;
  renderFetchModal();
  refresh({ quiet: true, force: true });
  return job;
}
