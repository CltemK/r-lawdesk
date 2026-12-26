// 收件确认（2026-11-27 探索）：首页「接下来处理」里的邮件任务行 → 确认弹窗（归入已有项目 / 新建项目 / 忽略）。
// 分诊（是不是任务、客户、建议事项名）由 AI 写进 triage；这里只预填，用户点「确认归入」才调 inbox_accept。

import { $, CAT_LABEL, ICON, IN_DRAWER, call, catKey, copy, esc, findProject, fmtSize, hasItems, on, onChange, rememberNext, seg, state, timeAgo, toInject, toast, withBtn } from './core.js';
import { openPreview } from './intake.js';
import { closeModal, modalHead, modalOpen, openModal, setModalBody } from './modal.js';
import { go, refresh } from './nav.js';
import { itemCatsOf } from './project-modals.js';
import { openCourtModal } from './court.js';

const TYPE_TO_CAT = { 合同审核: 'counsel', 出具意见: 'counsel', 咨询回复: 'counsel', 起草文书: 'counsel', 诉讼材料: 'litigation' };
// 首轮初稿默认勾选的任务类型（与 mcp/lib/draft.mjs DRAFT_TYPES 一致）
const DRAFT_TYPES = ['合同审核', '出具意见', '咨询回复', '起草文书'];
const TYPE_TO_ITEM = { 合同审核: '合同审核', 出具意见: '专项意见', 咨询回复: '日常咨询', 起草文书: '专项意见' };

const itemsOf = (id) => (state.data?.inbox?.items || []).find((m) => m.id === id);
const sender = (m) => m.from?.name || m.from?.email || '';

/** 首轮初稿状态一句话（与 mcp/lib/draft-state.mjs draftLabel 同口径）。 */
export function draftLabel(d) {
  if (!d || d.status === 'none') return '';
  if (d.status === 'running') return `首轮初稿运行中 · 已 ${d.minutes} 分钟`;
  if (d.status === 'stuck') return `首轮初稿疑似卡住 · 已跑 ${d.minutes} 分钟`;
  if (d.status === 'done') return '首轮初稿已出';
  return typeof d.outputs === 'number' ? (d.outputs ? `首轮初稿失败：写了 ${d.outputs} 个文件，没有回信草稿` : '首轮初稿失败：什么都没写出来')
    : d.outputs?.length ? `首轮初稿失败：写了 ${d.outputs.length} 个文件，但没有回信草稿` : '首轮初稿失败：会话结束了，什么都没写出来';
}

/** 事项页用：这个事项上还没结束（运行中/卡住/失败）的首轮初稿。 */
export function draftsOfItem(pid, rel) {
  return (state.data?.inbox?.drafts || []).filter((m) => m.accepted?.project_id === pid && (m.accepted?.item_rel || '') === (rel || ''));
}

/**
 * 每次刷新后比对：上一轮还在跑、这一轮出了初稿或失败了 → 首页弹一条提示。
 * 第一次加载只记状态不提示（打开看板时已经跑完的不算「刚跑完」）。
 */
export function noticeDrafts() {
  const ib = state.data?.inbox;
  if (!ib) return;
  const now = new Map();
  for (const m of ib.drafts || []) now.set(m.id, { st: m.draft?.status, m });
  for (const m of ib.replies || []) now.set(m.id, { st: 'done', m });
  const prev = state.draftSeen;
  state.draftSeen = new Map([...now].map(([id, v]) => [id, v.st]));
  if (!prev) return;
  for (const [id, { st, m }] of now) {
    const was = prev.get(id);
    if (was !== 'running' && was !== 'stuck') continue;
    if (st === 'done') toast(`首轮初稿已出：${m.subject || '（无主题）'}——在「接下来处理」里点「回信」定稿`, 6000);
    else if (st === 'failed') toast(`首轮初稿失败：${m.subject || '（无主题）'}——在「接下来处理」里看日志或重跑`, 6000);
  }
}

/** 首页「接下来处理」用：每封待确认邮件一行；首轮初稿跑完、待定稿回信的一行。 */
export function mailRecs() {
  const replies = (state.data?.inbox?.replies || []).map((m) => ({
    kind: 'reply', mail: m.id, score: 92, at: m.draft?.started_at || '', name: m.subject || '（无主题）',
    reason: `初稿已出 · ${m.accepted?.project_name || ''} · 待定稿回信`, action: '回信',
  }));
  // 首轮初稿还没结束的：失败、疑似卡住排在前面，运行中只是告知
  const drafts = (state.data?.inbox?.drafts || []).map((m) => {
    const st = m.draft?.status;
    return {
      kind: 'draft', mail: m.id, score: st === 'failed' ? 95 : st === 'stuck' ? 93 : 58, at: m.draft?.started_at || '', name: m.subject || '（无主题）',
      reason: `${draftLabel(m.draft)} · ${m.accepted?.project_name || ''}`, action: st === 'failed' ? '看日志' : '查看',
    };
  });
  return [...replies, ...drafts, ...(state.data?.inbox?.items || []).map((m) => {
    const isCourt = m.kind === 'court';
    const courtTitle = m.subject || [m.court?.court || '法院送达', m.court?.case_number].filter(Boolean).join(' · ');
    return {
      kind: isCourt ? 'court' : 'mail', mail: m.id, score: isCourt ? 105 : 88, at: m.received_at || '',
      name: isCourt ? courtTitle : (m.subject || '（无主题）'),
      reason: isCourt
        ? `法院送达 · ${m.court?.case_number || ''}${m.court?.project ? ` · 已归入「${m.court.project}」` : ' · 留在诉讼中转站，待归位'}`
        : m.source === 'wechat'
          ? `微信·疑似 · ${m.chat} · ${sender(m)}：${m.excerpt || ''}`
          : `${sender(m)} · ${m.triage?.summary || (m.suggest ? `建议归入 ${m.suggest.project_name}` : m.excerpt || '')}`,
      action: isCourt ? '去归位' : '确认',
    };
  })];
}

// ---------------------------------------------------------------- 首轮初稿状态（运行中 / 疑似卡住 / 失败：看日志、重跑）

export async function openDraftModal(id) {
  let d;
  try { d = await call('draft_status', { id }); } catch (e) { return toast(e?.message || String(e), 5000); }
  const m = (state.data?.inbox?.drafts || []).find((x) => x.id === id) || (state.data?.inbox?.replies || []).find((x) => x.id === id);
  if (d.status === 'done') return openReplyModal(id);
  const at = Date.parse(d.started_at);
  const ended = d.status === 'failed';
  openModal(`
    ${modalHead(`首轮初稿 · ${esc(m?.subject || '')}`)}
    <div class="modal-body">
      <div class="note"><b>${esc(draftLabel(d))}</b>${at ? ` · ${esc(timeAgo(at))}开始` : ''}${m?.accepted?.project_name ? ` · ${esc(m.accepted.project_name)}` : ''}</div>
      ${d.status === 'running' ? '<div class="note" style="margin-top:6px">后台会话在 ZCode 侧栏里，挂在这个事项下，点开能看到它在做什么。跑完（写出回信草稿）后这里会变成「待定稿回信」。</div>' : ''}
      ${d.status === 'stuck' ? `<div class="note" style="margin-top:6px">跑了 ${d.minutes} 分钟还没结束。工作台不会自动结束它：先到 ZCode 侧栏看这条会话是不是卡在某一步；确实卡住就在任务管理器里结束它，这里会变成「失败」，再点重跑。</div>` : ''}
      ${d.outputs?.length ? `<div class="note" style="margin-top:6px">已写出：${d.outputs.map(esc).join('、')}</div>` : ''}
      ${ended ? `<div style="margin-top:10px"><label>本轮日志（末尾）</label>
        <pre class="note" style="white-space:pre-wrap;word-break:break-all;margin-top:4px;max-height:260px;overflow:auto">${esc(d.log_tail || '（日志里没有这一轮的内容）')}</pre>
        <div class="note">完整日志：${esc(d.log || '')}</div></div>` : ''}
    </div>
    <div class="modal-foot">
      ${ended ? `<button class="btn primary" data-act="draft-rerun" data-id="${esc(id)}">重跑</button>` : ''}
      ${m?.accepted?.project_id ? `<button class="btn ${ended ? 'ghost' : 'primary'}" data-act="draft-session" data-id="${esc(m.accepted.project_id)}" data-rel="${esc(m.accepted.item_rel || '')}" data-at="${esc(d.started_at || '')}">打开会话</button>` : ''}
      ${m?.accepted?.project_id ? `<button class="btn ghost" data-act="draft-item" data-id="${esc(m.accepted.project_id)}" data-rel="${esc(m.accepted.item_rel || '')}">进入事项</button>` : ''}
      ${ended ? `<button class="btn ghost" data-act="draft-giveup" data-id="${esc(id)}" title="不跑了，也不回信">办结</button>` : ''}
      <button class="btn ghost" data-act="modal-close">关闭</button>
    </div>`, { width: 600 });
}

// ---------------------------------------------------------------- 定稿回信（两步：预览 → 发送）

/** 打开这个事项上的首轮初稿会话：优先首轮初稿开始之后建的那条，否则该事项最近的一条；不在抽屉里就进事项页。 */
function openDraftSession(pid, rel, startedAt) {
  const p = findProject(pid);
  if (!p) return toast('项目不在了');
  const t0 = Date.parse(startedAt) || 0;
  const ms = (v) => (v > 1e12 ? v : v * 1000); // 索引里的时间可能是秒
  const list = (p.sessions || []).filter((x) => (x.item_rel || '') === (rel || ''));
  const s = list.filter((x) => t0 && ms(x.created_at || 0) >= t0 - 120000).sort((a, b) => ms(a.created_at) - ms(b.created_at))[0]
    || list.sort((a, b) => ms(b.updated_at || 0) - ms(a.updated_at || 0))[0];
  if (!IN_DRAWER || !s) { closeModal(); toast(s ? '在律所工作台抽屉里才能直接切到会话，已进入事项页' : '还没找到这条会话（ZCode 可能还没落库），已进入事项页', 3500); return go(rel ? 'item' : 'proj', { pid, rel }); }
  toInject({ type: 'lawdesk:open-session', root: p.root, task_id: s.task_id });
  toast('正在切换到首轮初稿会话…', 1800);
}

export async function openReplyModal(id) {
  let ctx;
  try { ctx = await call('reply_context', { id }); } catch (e) { return toast(e?.message || String(e), 5000); }
  const pend = ctx.pending;
  state.replyForm = {
    id, ctx, stage: 'edit', preview: null, style: null,
    to: ctx.to.map((a) => a.email).join(', '), cc: ctx.cc.map((a) => a.email).join(', '), subject: ctx.subject,
    body: pend?.body || ctx.body, resumed: !!pend,
    sig: pend ? pend.signature : ctx.signature.set, quote: pend ? pend.quote : ctx.has_original,
    picked: new Set(pend ? pend.attachments.filter((x) => ctx.files.some((f) => f.path === x)) : defaultPicks(ctx.files)),
  };
  renderReplyModal();
}

/** 预选附件：定稿 ＞ 律师改过/新加的；AI 初稿未改的不预选（发给客户前应过一遍）。 */
function defaultPicks(files) {
  const finals = files.filter((f) => f.final);
  if (finals.length) return finals.slice(0, 3).map((f) => f.path);
  return files.filter((f) => f.edited && !/\.(md|txt|eml|log|json)$/i.test(f.name)).slice(0, 3).map((f) => f.path);
}

/** 重新读取工作目录（律师刚在 Word 里改完、另存了定稿），正文与勾选保留。 */
async function reloadReplyFiles() {
  const f = state.replyForm;
  grabReply();
  const ctx = await call('reply_context', { id: f.id });
  const had = new Set(f.ctx.files.map((x) => x.path));
  for (const x of ctx.files) if (!had.has(x.path) && (x.final || x.edited)) f.picked.add(x.path); // 新出现的定稿/改过的自动勾上
  for (const p of [...f.picked]) if (!ctx.files.some((x) => x.path === p)) f.picked.delete(p);
  f.ctx = { ...ctx, body: f.ctx.body };
  renderReplyModal();
}

const fileTags = (x) => [
  x.final ? '<span class="tag ok">定稿</span>' : '',
  x.edited ? '<span class="tag">改过</span>' : '',
  x.ai ? '<span class="tag warn" title="首轮初稿会话写的，之后没人改过">AI 初稿·未改</span>' : '',
  x.open ? '<span class="tag warn" title="有 Word 锁文件：可能还开着，没保存的修改不会发出去">Word 开着</span>' : '',
].join('');
const PREVIEWABLE = /\.(pdf|png|jpe?g|gif|webp|bmp|txt|md|csv)$/i;

function styleBlock(st) {
  if (!st) return '';
  if (st.busy) return '<div class="note" style="margin-top:6px">正在检查…</div>';
  if (st.error) return `<div class="err-text" style="margin-top:6px">${esc(st.error)}</div>`;
  if (st.clean) return `<div class="note" style="margin-top:6px">去 AI 味自查：没有命中${st.note ? `（${esc(st.note)}）` : ''}</div>`;
  return `<div class="note" style="margin-top:6px;padding:8px 10px;border-radius:8px;background:var(--warn-bg)"><b>去 AI 味自查</b>${st.note ? `（${esc(st.note)}）` : ''}：
    ${st.flags.map((x) => `<div>· ${esc(x.name)}${x.samples.length ? `：${x.samples.map(esc).join(' / ')}` : ''}</div>`).join('')}
    ${st.fails.map((x) => `<div>· ${esc(x.item)}：${esc(x.actual)}（基准 ${esc(x.baseline)}）</div>`).join('')}</div>`;
}

const srcdoc = (html) => esc(html).replace(/\n/g, '&#10;');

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
        <div class="note">发件：${esc(p.account.email)}　收件：${esc(p.to.map((a) => a.email).join('、'))}　抄送：${p.cc.length ? esc(p.cc.map((a) => a.email).join('、')) : '无'}</div>
        <div class="note">附件：${p.attachments.length ? p.attachments.map((a) => `${esc(a.name)}（${fmtSize(a.size)}）`).join('、') : '无'}</div>
        <div class="note" style="margin:10px 0 4px">对方收到的样子：</div>
        <iframe class="rp-mail" sandbox="" srcdoc="${srcdoc(p.html)}" style="width:100%;height:400px;border:1px solid var(--border-subtle);border-radius:8px;background:var(--bg-canvas)"></iframe>
        <div class="note" style="margin-top:8px">点「发送」立即发出，发出后无法撤回；回信会存档到事项工作目录。不显示网页格式的邮箱看到的是同样内容的纯文本版。</div>
      </div>
      <div class="modal-foot">
        <button class="btn primary" data-act="rp-send">发送</button>
        <button class="btn ghost" data-act="rp-back">返回修改</button>
        <button class="btn ghost" data-act="modal-close">取消</button>
      </div>`, { width: 720 });
    return;
  }
  const pickedAi = c.files.filter((x) => f.picked.has(x.path) && x.ai).map((x) => x.name);
  const pickedOpen = c.files.filter((x) => f.picked.has(x.path) && x.open).map((x) => x.name);
  openModal(`
    ${modalHead(`定稿回信 · ${esc(c.subject)}`)}
    <div class="modal-body">
      <div class="note" style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
        <span>发件：${c.from?.email ? esc(c.from.email) : '<span class="err-text">找不到发件邮箱（himalaya 没有默认账号）</span>'}${c.replies.length ? ` · 已回过 ${c.replies.length} 次` : ''}</span>
        ${c.draft ? `<button class="btn xs outline" data-act="rp-session" title="切到写初稿的那条 ZCode 会话，看它查了什么、怎么想的">打开首轮初稿会话</button>
        <button class="btn xs ghost" data-act="rp-item">进入事项</button>` : ''}
      </div>
      ${f.resumed ? '<div class="note">接着上次预览过、没发出去的内容；附件和正文都可以再改。</div>' : ''}
      <div class="form">
        <div><label>收件人<span class="req">*</span></label><input id="rp-to" value="${esc(f.to)}" /></div>
        <div><label>抄送</label><input id="rp-cc" value="${esc(f.cc)}" placeholder="多个用逗号隔开" /></div>
        <div class="full"><label>主题</label><input id="rp-subject" value="${esc(f.subject)}" /></div>
        <div class="full"><label>正文<span class="req">*</span>${c.draft_file ? '（来自回信草稿，可直接改）' : ''}</label><textarea id="rp-body" rows="11">${esc(f.body)}</textarea>
          <div style="display:flex;gap:8px;align-items:center;margin-top:4px"><button class="btn xs outline" data-act="rp-style">去 AI 味自查</button><span class="note">空行分段；「- 」开头成列表；发出时自动排版</span></div>
          ${styleBlock(f.style)}</div>
      </div>
      <div style="margin-top:10px;display:flex;gap:16px;flex-wrap:wrap">
        ${c.signature.set ? `<label class="chk" style="margin-left:0"><input type="checkbox" id="rp-sig" data-act="rp-toggle" ${f.sig ? 'checked' : ''} />末尾带署名</label>` : '<span class="note">还没设回信署名（可带律所 logo）：设置 → 收件 → 回信署名</span>'}
        ${c.has_original ? `<label class="chk" style="margin-left:0"><input type="checkbox" id="rp-quote" data-act="rp-toggle" ${f.quote ? 'checked' : ''} />引用原邮件</label>` : ''}
      </div>
      ${c.signature.set && f.sig ? `<iframe sandbox="" srcdoc="${srcdoc(`<body style="margin:0;font-family:sans-serif">${c.signature.html.replace('margin-top:28px', 'margin-top:4px')}</body>`)}" style="width:100%;height:112px;border:0;margin-top:2px"></iframe>` : ''}
      <div style="margin-top:10px"><div style="display:flex;align-items:center;gap:8px"><label style="margin:0">附件</label>
        <button class="btn xs ghost" data-act="rp-reload" title="在 Word 里改完、另存了定稿后点这里">重新读取文件</button></div>
        ${c.files.length ? c.files.map((x) => `<div class="rp-file" style="display:flex;align-items:center;gap:6px;margin:4px 0">
          <label class="chk" style="display:flex;align-items:center;gap:6px;flex:1;min-width:0;margin-left:0"><input type="checkbox" data-act="rp-file" data-path="${esc(x.path)}" ${f.picked.has(x.path) ? 'checked' : ''} />
            <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${esc(x.name)}">${esc(x.name)}</span>${fileTags(x)}
            <span class="note" style="margin-left:auto;white-space:nowrap">${fmtSize(x.size)} · ${esc(timeAgo(x.mtime))}</span></label>
          ${PREVIEWABLE.test(x.name) ? `<button class="btn xs ghost" data-act="rp-pv" data-path="${esc(x.path)}">预览</button>` : ''}
          <button class="btn xs ghost" data-act="pv-open" data-p="${esc(x.path)}" title="用 Word 等默认程序打开">打开</button>
        </div>`).join('')
    : '<div class="note">工作目录里还没有文件</div>'}
        ${pickedAi.length ? `<div class="note" style="margin-top:4px">勾选的「${pickedAi.map(esc).join('、')}」是 AI 初稿，之后没人改过，确认可以直接发给客户？</div>` : ''}
        ${pickedOpen.length ? `<div class="err-text" style="margin-top:4px">「${pickedOpen.map(esc).join('、')}」还在 Word 里开着：先保存并关闭，再点「重新读取文件」</div>` : ''}
        ${!c.files.some((x) => x.final) && c.files.some((x) => x.ai) ? '<div class="note" style="margin-top:4px">改定稿的办法：点「打开」在 Word 里改，另存为名字带「定稿」的文件（如「…_定稿.docx」），回来点「重新读取文件」，会自动勾上。</div>' : ''}
      </div>
    </div>
    <div class="modal-foot">
      <button class="btn primary" data-act="rp-preview">预览</button>
      <button class="btn ghost" data-act="rp-done" title="这封邮件不需要回信">不回信，办结</button>
      <button class="btn ghost" data-act="modal-close">取消</button>
    </div>`, { width: 680 });
}

function grabReply() {
  const f = state.replyForm;
  if (!f || f.stage !== 'edit') return;
  if ($('rp-sig')) f.sig = $('rp-sig').checked;
  if ($('rp-quote')) f.quote = $('rp-quote').checked;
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
    // 微信疑似默认不开工（误报多，用户勾了才跑）；同一线程的后续来信只追加到原事项，默认不再跑一轮
    thread: !!(sug && sug.via === 'thread' && sug.item_rel),
    draft: m.source !== 'wechat' && !(sug && sug.via === 'thread') && DRAFT_TYPES.includes(t.task_type),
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
      ${m.suggest && m.suggest.project_id === f.pid ? `<div class="note" style="grid-column:1/-1">建议依据：${esc(m.suggest.reason)}${f.thread && f.itemRel === m.suggest.item_rel ? '。这是后续来信：正文和附件追加到原事项，不新建事项' : ''}</div>` : ''}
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
      ${m.source === 'wechat' ? `<div class="note"><b>微信·疑似</b>：${esc(m.chat)}${m.signals?.watched ? '（关注会话）' : ''}</div><blockquote class="note" style="margin:6px 0;padding-left:10px;border-left:3px solid var(--border-subtle)">${esc(m.excerpt || '')}</blockquote>` : ''}
      <div class="note">${esc(sender(m))}${m.from?.email && m.from?.name ? ` &lt;${esc(m.from.email)}&gt;` : ''} · ${esc(timeAgo(Date.parse(m.received_at)))}${m.attachments.length ? ` · 附件 ${m.attachments.map(esc).join('、')}` : ' · 无附件'}</div>
      ${t?.summary ? `<div class="note"><b>AI 概括</b>：${esc(t.summary)}${t.due ? `（期限 ${esc(t.due)}）` : ''}</div>` : `<div class="note">${esc(m.excerpt || '')}</div>`}
      <div style="margin:12px 0 8px">${seg([['exist', '归入已有项目'], ['new', '新建项目']], f.mode, 'mf-mode')}</div>
      <div class="form">${target}</div>
      ${(f.mode === 'exist' ? p && hasItems(p.category) : hasItems(f.cat)) ? (state.data?.config?.draft_guard_ok
    ? `<label class="chk" style="margin-top:10px"><input type="checkbox" id="mf-draft" ${f.draft ? 'checked' : ''} />${f.thread && f.mode === 'exist' && f.itemRel === m.suggest?.item_rel ? '确认后再跑一轮首轮初稿（后续来信默认不跑；客户补了材料、要重新出稿时再勾）' : '确认后开始首轮初稿（后台运行：写初稿和回信草稿，可联网检索，不发信）'}</label>`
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
  'rp-toggle': () => { grabReply(); renderReplyModal(); },
  'rp-file': (el) => { grabReply(); const f = state.replyForm; if (el.checked) f.picked.add(el.dataset.path); else f.picked.delete(el.dataset.path); renderReplyModal(); },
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
      f.preview = await call('reply_preview', { id: f.id, to: emails(f.to), cc: emails(f.cc), subject: f.subject, body: f.body, attachments: [...f.picked], signature: !!f.sig && f.ctx.signature.set, quote: !!f.quote && f.ctx.has_original });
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
  'rp-reopen': () => { if (state.replyForm) renderReplyModal(); },
  'rp-pv': (el) => { grabReply(); openPreview(el.dataset.path, { back: { act: 'rp-reopen', label: '返回回信' } }); },
  'rp-reload': (el) => withBtn(el, () => reloadReplyFiles()),
  'rp-session': () => { grabReply(); const d = state.replyForm.ctx.draft; openDraftSession(d.project_id, d.item_rel, d.started_at); },
  'rp-item': () => { const d = state.replyForm.ctx.draft; closeModal(); go(d.item_rel ? 'item' : 'proj', { pid: d.project_id, rel: d.item_rel }); },
  'rp-style': (el) => {
    grabReply();
    const f = state.replyForm;
    if (!f.body.trim()) return toast('正文是空的');
    return withBtn(el, async () => {
      try { f.style = await call('reply_style_check', { text: f.body }); } catch (e) { f.style = { error: e?.message || String(e) }; }
      if (f.style && f.style.ok === false) f.style = { error: f.style.error };
      renderReplyModal();
    });
  },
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
  'draft-open': (el) => openDraftModal(el.dataset.id),
  'draft-session': (el) => openDraftSession(el.dataset.id, el.dataset.rel, el.dataset.at),
  'draft-rerun': (el) => withBtn(el, async () => {
    await call('draft_start', { id: el.dataset.id, force: true });
    closeModal();
    toast('已重新开始首轮初稿，写完会出现在「接下来处理」', 4000);
    refresh({ quiet: true, force: true });
  }, { keepOnOk: true }),
  'draft-item': (el) => { closeModal(); go(el.dataset.rel ? 'item' : 'proj', { pid: el.dataset.id, rel: el.dataset.rel }); },
  'draft-giveup': (el) => withBtn(el, async () => {
    await call('inbox_dismiss', { id: el.dataset.id, action: 'done' });
    closeModal();
    toast('已办结（不再跑，也不回信）', 2600);
    refresh({ quiet: true, force: true });
  }, { keepOnOk: true }),
  'mail-fetch': (el) => withBtn(el, () => runFetchModal()),
});

// ---------------------------------------------------------------- 收取弹窗（进度 + 两个渠道各读到了什么 + 逐条明细）
// 2026-12-01 用户反馈：原先只有一根进度条、收完一张简表，看不出收了哪些、漏没漏，只能去「接下来处理」里找。
// 现在：渠道卡（邮箱列出几封 / 新收 / 已收过 / 窗口外；飞书群看了几条 / 法院短信 / 普通消息）＋分类标签＋逐条摘要（点开看附件、
// 归位结果、预填去向依据）＋「问题」页；明细边收边出。收完的明细留在进度文件里，首页「收取明细」随时翻出上次（含自动收取）核对。

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const COURT_ST = {
  done: '文书已下载', partial: '部分文书下载成功', download_failed: '文书下载失败', dry_run: '仅预览', duplicate: '这条送达以前处理过',
  no_link: '没认出送达链接', needs_verify: '需要核验码', verify_rejected: '身份核验未通过', list_failed: '未取到文书清单', error: '处理出错',
};
const TYPE_TAG = { court: ['法院送达', 'warn'], mail: ['邮件', ''], seen: ['已收过', ''], old: ['窗口外', ''], ignored: ['群消息', ''], error: ['问题', 'warn'] };
const TABS = [
  ['new', '新到', (e) => e.type === 'court' || e.type === 'mail'],
  ['court', '法院送达', (e) => e.type === 'court'],
  ['mail', '普通邮件', (e) => e.type === 'mail'],
  ['skip', '跳过', (e) => e.type === 'seen' || e.type === 'old'],
  ['ignored', '群里其他消息', (e) => e.type === 'ignored'],
  ['error', '问题', (e) => e.type === 'error'],
];
const whoOf = (e) => (e.ch === 'feishu' ? '飞书 12368 群' : e.from?.name || e.from?.email || '');
const hmOf = (iso) => {
  const t = Date.parse(iso || '');
  if (!t) return '';
  const d = new Date(t);
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
};
/** 法院送达一句话结果：归到哪了 / 为什么留在中转站。 */
function courtWhere(c) {
  if (!c) return '';
  if (c.status === 'duplicate') {
    return c.project ? `以前已自动归入「${c.project}」（不重复下载）` : '以前已下载过，文件在诉讼中转站（不重复下载）';
  }
  if (c.project) return `已自动归入「${c.project}」（不留在中转站）`;
  if (c.status === 'no_link') return '没认出送达链接，待你查看';
  if (c.match === 'multiple') return `案号对上 ${c.candidates?.length || '多'} 个项目，留在诉讼中转站待选`;
  if (c.status === 'error' || c.error) return '处理出错，留待你查看';
  return '案号没对上项目，留在诉讼中转站';
}
/** 明细行的副标题。 */
function subOf(e) {
  const bits = [whoOf(e), hmOf(e.date)];
  if (e.type === 'court') bits.push(e.court?.case_number || '', courtWhere(e.court));
  if (e.type === 'mail') {
    if (e.attachments?.length) bits.push(`附件 ${e.attachments.length} 个`);
    bits.push(e.suggest ? `预填去向「${e.suggest.project_name}」` : '待 AI 分诊');
  }
  if (e.type === 'seen') bits.push('以前收过，这次不重复建条目');
  if (e.type === 'old') bits.push('早于本次回看窗口');
  return bits.filter(Boolean).join(' · ');
}
const titleOf = (e) => (e.type === 'error' && !e.subject ? (e.ch === 'feishu' ? '飞书渠道' : '邮箱渠道') : e.subject || e.excerpt || '（无主题）');

function detailOf(e) {
  const kv = (k, v) => (v ? `<dt>${k}</dt><dd>${v}</dd>` : '');
  const c = e.court;
  const rows = [
    kv('摘要', esc(e.excerpt || '')),
    e.type === 'error' ? kv('原因', `<span class="err-text">${esc(e.error || '')}</span>`) : '',
    e.attachments?.length ? kv('附件', e.attachments.map((a) => `${esc(a.name)}${a.size ? ` <span class="muted">${esc(fmtSize(a.size))}</span>` : ''}`).join('<br>')) : '',
    c ? kv('法院', esc(c.court || '（未识别）')) + kv('案号', esc(c.case_number || '（未识别）')) + kv('处理', esc(`${COURT_ST[c.status] || c.status || ''}${c.documents ? `，文书 ${c.documents} 份` : ''}`))
      + kv('去向', esc(courtWhere(c))) + kv('期限', c.deadline ? `${esc(c.deadline)} <span class="muted">（自动登记，未核验）</span>` : '')
      + kv('候选', (c.candidates || []).map((x) => esc(x.name)).join('、')) + kv('说明', [...(c.notes || []), c.error || ''].filter(Boolean).map(esc).join('<br>')) : '',
    e.suggest ? kv('预填去向', `${esc(e.suggest.project_name)}<br><span class="muted">依据：${esc(e.suggest.reason || '')}</span>`) : '',
  ].join('');
  return rows ? `<dl class="fm-kv" data-act="fm-noop">${rows}</dl>` : '';
}

function logRow(e, k, st) {
  const [tag, cls] = TYPE_TAG[e.type] || ['', ''];
  const isDupCourt = e.type === 'court' && e.court?.status === 'duplicate';
  const tagCls = isDupCourt ? '' : e.type === 'court' && e.court?.project ? 'ok' : cls;
  const tagText = isDupCourt ? '此前已收' : e.type === 'court' && e.court?.project ? '已归位' : tag;
  const open = st.expanded.has(k);
  const detail = detailOf(e);
  // 收完后，还在待处理的新条目给个入口直接去确认/查看（与「接下来处理」同一个弹窗）
  const act = !st.running && e.id && e.status === 'new' && (e.type === 'court' || e.type === 'mail')
    ? `<button class="btn xs ghost" data-act="fm-open" data-id="${esc(e.id)}">${e.type === 'court' ? '查看' : '确认'}</button>` : '';
  return `<div class="fm-row ${open ? 'open' : ''} ${detail ? 'has-more' : ''}" ${detail ? `data-act="fm-toggle" data-k="${k}"` : ''}>
    <span class="tag ${tagCls}">${tagText}</span>
    <div class="fm-main">
      <b>${esc(titleOf(e))}</b>
      <span>${esc(e.type === 'error' ? e.error || '' : subOf(e))}</span>
      ${open ? detail : ''}
    </div>
    ${act}${detail ? `<i class="fm-chev">${ICON.chevron}</i>` : ''}
  </div>`;
}

const CH_ST = {
  pending: ['等待', 'idle'], connecting: ['连接中', 'working'], fetching: ['读取中', 'working'], reading: ['读取中', 'working'],
  ok: ['完成', 'done'], failed: ['失败', 'review'], no_tool: ['未安装 himalaya', 'review'], off: ['未启用', 'idle'], error: ['失败', 'review'],
};
const num = (n, label, warn = false) => `<div class="fm-num ${warn && n ? 'warn' : ''}"><b>${n || 0}</b><span>${label}</span></div>`;

function channelCards(p) {
  const m = p.mail || {};
  const f = p.feishu || {};
  const pill = (s) => { const [t, c] = CH_ST[s] || [s || '—', 'idle']; return `<span class="fm-pill ${c}">${esc(t)}</span>`; };
  const mailSub = m.status === 'no_tool' ? '本机没装读邮件的工具，这次没收邮箱'
    : [m.account || '默认账号', m.mailbox || 'INBOX', m.since ? `只看 ${hmOf(m.since)} 之后${m.first_run ? '（首次）' : ''}` : ''].filter(Boolean).join(' · ');
  const fsSub = f.status === 'off' ? '没配飞书群，跳过' : f.minutes ? `回看最近 ${f.minutes >= 1440 && f.minutes % 1440 < 60 ? `${Math.round(f.minutes / 1440)} 天` : `${Math.round(f.minutes / 60)} 小时`}` : '';
  return `<div class="fm-chs">
    <div class="fm-ch"><div class="fm-ch-h">${ICON.mail}<b>邮箱</b>${pill(m.status)}</div><div class="fm-ch-s">${esc(mailSub)}</div>
      <div class="fm-nums">${num(m.listed, '列出')}${num(m.added, '新收')}${num(m.court, '其中法院')}${num(m.seen, '已收过')}${num(m.old, '窗口外')}${num(m.failed, '读取失败', true)}</div></div>
    <div class="fm-ch"><div class="fm-ch-h">${ICON.chat}<b>飞书 12368 群</b>${pill(f.status)}</div><div class="fm-ch-s">${esc(fsSub)}</div>
      <div class="fm-nums">${num(f.scanned, '群消息')}${num(f.total, '法院短信')}${num(f.added ?? Math.max(0, (f.done || 0) - (f.dup || 0)), '新处理')}${num(f.dup, '已处理过')}${num(f.ignored, '其他消息')}</div></div>
  </div>`;
}

/** 收完的一句话结论：新到几条、各是什么、去哪儿了。 */
function summaryLine(log) {
  const court = log.filter((e) => e.type === 'court');
  const mails = log.filter((e) => e.type === 'mail');
  const dupCourt = court.filter((e) => e.court?.status === 'duplicate').length;
  const filed = court.filter((e) => e.court?.status !== 'duplicate' && e.court?.project).length;
  const pendingCourt = court.filter((e) => e.status === 'new').length;
  const atts = mails.reduce((a, e) => a + (e.attachments?.length || 0), 0);
  if (!court.length && !mails.length) return '这次没有新到的邮件或法院短信。';
  const parts = [];
  if (court.length) {
    const sub = [
      filed ? `已自动归入项目 ${filed}` : '',
      dupCourt ? `此前已处理 ${dupCourt}` : '',
      pendingCourt ? `留中转站待处理 ${pendingCourt}` : '',
    ].filter(Boolean).join('、');
    parts.push(`法院送达 ${court.length} 条${sub ? `（${sub}）` : ''}`);
  }
  if (mails.length) parts.push(`普通邮件 ${mails.length} 封${atts ? `（附件 ${atts} 个）` : ''}`);
  const todo = pendingCourt + mails.length;
  return `新到 ${court.length + mails.length} 条：${parts.join('，')}。${todo ? `待处理的 ${todo} 条已同步到首页待办，也可在下面直接点开。` : ''}`;
}

function renderFetchModal() {
  const st = state.fetchModal;
  if (!st) return;
  // 只认这次收取的进度：服务端还没开始写（读到的是上一次收完的 running:false）时当作准备中，不闪上次的计数
  const p = st.view || st.prog?.running || !st.running ? st.prog || {} : { stage: 'starting' };
  const mail = p.mail || {};
  const fs = p.feishu || {};
  const done = !st.running;
  const res = p.result || {};
  const busy = st.res?.status === 'busy';
  const log = [...(p.log || [])];
  // 服务端错误清单里有、明细里没记的（例如注入的渠道）补成问题行，不让任何一条错误被吞
  for (const er of [...(res.errors || []), ...(st.res?.status === 'error' ? st.res.errors || [] : [])]) {
    if (!log.some((e) => e.type === 'error' && (e.error === er || er.endsWith(e.error || '\u0000')))) log.push({ ch: '', type: 'error', error: er });
  }
  const total = (mail.total || 0) + (fs.total || 0);
  const pct = done ? 100 : total ? Math.min(99, Math.round(((mail.done || 0) + (fs.done || 0)) * 100 / total)) : 4;
  const stageText = p.stage === 'mail_list' || p.stage === 'starting' || !p.stage ? '正在连接邮箱…'
    : p.stage === 'mail_read' ? `正在读邮件 ${mail.done || 0}/${mail.total || 0}${p.current ? `：${p.current}` : ''}`
      : p.stage === 'feishu' ? (fs.status === 'fetching' ? '正在读取飞书 12368 群…' : `正在处理飞书法院短信 ${fs.done || 0}/${fs.total || 0}`)
        : '正在准备…';
  const counts = Object.fromEntries(TABS.map(([k, , f]) => [k, log.filter(f).length]));
  if (!st.tabTouched) st.tab = done && !counts.new && counts.error ? 'error' : 'new';
  const tab = TABS.find((t) => t[0] === st.tab) || TABS[0];
  const list = log.map((e, k) => [e, k]).filter(([e]) => tab[2](e)).reverse(); // 新的在上
  const emptyText = { new: done ? '没有新到的。核对漏没漏可看「跳过」与「群里其他消息」。' : '还没有新到的，读到就会出现在这里…', court: '没有法院送达。', mail: '没有普通邮件。', skip: '没有跳过的。', ignored: '飞书群里没有其他消息。', error: '没有问题。' }[tab[0]];
  const startedAt = Date.parse(p.started_at || '');
  const finishedAt = Date.parse(p.finished_at || '');
  const secs = startedAt && finishedAt ? Math.max(1, Math.round((finishedAt - startedAt) / 1000)) : 0;
  let head;
  if (busy) head = '<div class="note">另一次收取（可能是自动收取）还在进行，等它跑完再点；也可以点首页「收取明细」看它的进度。</div>';
  else if (!done) head = `<div class="fm-bar"><i style="width:${pct}%"></i></div><div class="fm-stage"><span class="fm-spin"></span>${esc(stageText)}</div>`;
  else {
    head = `<div class="fm-done ${counts.error ? 'warn' : ''}"><b>${esc(summaryLine(log))}</b>
      <span>${[res.auto ? '自动收取' : st.view ? '手动收取' : '', finishedAt ? `${hmOf(p.finished_at)} 收完` : '', secs ? `用时 ${secs} 秒` : '', counts.error ? `${counts.error} 个问题，见「问题」` : ''].filter(Boolean).join(' · ')}</span></div>`;
  }
  const body = busy ? head : `${head}
    ${channelCards(p)}
    <div class="fm-tabs">${seg(TABS.map(([k, label]) => [k, label, counts[k]]), tab[0], 'fm-tab')}</div>
    <div class="fm-list" id="fm-list">${list.length ? list.map(([e, k]) => logRow(e, k, st)).join('') : `<div class="fm-empty">${esc(emptyText)}</div>`}</div>`;
  const html = `
    ${modalHead(st.view ? `收取明细${p.finished_at ? ` · ${esc(hmOf(p.finished_at))}` : ''}` : '收取 · 邮箱与飞书')}
    <div class="modal-body fm-body">${body}</div>
    <div class="modal-foot">${done && !busy ? `<button class="btn ghost" data-act="fm-copy">${ICON.copy}复制清单</button><button class="btn primary" data-act="modal-close">完成</button>` : '<button class="btn ghost" data-act="modal-close" title="收取在后台继续，稍后可在「收取明细」里看">后台继续</button>'}</div>`;
  // 轮询重绘：保住列表滚动位置；已开着的弹窗走原位换内容（不抢焦点、不重放进场动画）
  const top = $('fm-list')?.scrollTop || 0;
  if (modalOpen() && $('modal-root').querySelector('.fm-body')) setModalBody(html, { width: 720 });
  else openModal(html, { width: 720 });
  const l = $('fm-list');
  if (l) l.scrollTop = top;
}

/** 复制清单：按类分组的纯文本，贴进备忘或发给同事核对。 */
function fetchListText(p) {
  const log = p.log || [];
  const out = [`收取明细 ${hmOf(p.finished_at || p.started_at)}`, summaryLine(log)];
  for (const [k, label, f] of TABS) {
    if (k === 'new') continue;
    const xs = log.filter(f);
    if (!xs.length) continue;
    out.push('', `【${label}】${xs.length}`);
    for (const e of xs) out.push(`- ${titleOf(e)}${e.type === 'error' ? `：${e.error}` : ` | ${subOf(e)}`}`);
  }
  return out.join('\n');
}

async function pollFetch() {
  while (state.fetchModal?.running) {
    await sleep(600);
    const st = state.fetchModal;
    if (!st || !modalOpen() || !$('modal-root').querySelector('.fm-body')) { state.fetchModal = null; return; } // 弹窗关了就不再轮询，收取在后台跑完
    try {
      const prog = await call('inbox_progress', {});
      if (state.fetchModal !== st) return;
      st.prog = prog;
      if (st.view && !prog.running) st.running = false; // 旁观的那次（自动收取）跑完了
    } catch { /* 进度暂时读不到，继续等 */ }
    if (!st.res) renderFetchModal(); // 自己发起的那次：结果回来后由 runFetchModal 收尾重绘
  }
}

async function runFetchModal() {
  const st = { running: true, prog: { stage: 'starting' }, res: null, tab: 'new', tabTouched: false, expanded: new Set() };
  state.fetchModal = st;
  renderFetchModal();
  st.job = call('mail_fetch', {})
    .then((r) => { st.res = r; })
    .catch((e) => { st.res = { status: 'error', errors: [e?.message || String(e)] }; });
  pollFetch();
  await st.job;
  if (state.fetchModal !== st) { refresh({ quiet: true, force: true }); return; }
  try { st.prog = await call('inbox_progress', {}); } catch { /* 用最后一次轮询到的 */ }
  // 新自动归入项目的法院送达：记入「待开展与前置」，首页一眼能看到并直达项目
  for (const e of st.prog?.log || []) {
    if (e.type === 'court' && e.court?.status !== 'duplicate' && e.court?.project_id) {
      rememberNext({ pid: e.court.project_id, kind: 'court', count: e.court.documents || 1, dest: e.court.case_number || '' });
    }
  }
  st.running = false;
  renderFetchModal();
  refresh({ quiet: true, force: true });
}

/** 首页「收取明细」：翻出上一次收取（手动或自动）的明细；那次还在跑就跟着看进度。 */
async function openFetchLog() {
  let prog;
  try { prog = await call('inbox_progress', {}); } catch (e) { return toast(e?.message || String(e), 5000); }
  if (!prog?.log && !prog?.running) return toast('还没有收取明细：点一次「收取」后这里会留下最近一次的明细');
  const st = { view: true, running: !!prog.running, prog, res: null, tab: 'new', tabTouched: false, expanded: new Set() };
  state.fetchModal = st;
  renderFetchModal();
  if (st.running) {
    await pollFetch();
    if (state.fetchModal === st) { renderFetchModal(); refresh({ quiet: true, force: true }); }
  }
}

on({
  'fm-tab': (el) => { const st = state.fetchModal; if (!st) return; st.tab = el.dataset.v; st.tabTouched = true; renderFetchModal(); if ($('fm-list')) $('fm-list').scrollTop = 0; },
  'fm-toggle': (el) => {
    const st = state.fetchModal;
    if (!st) return;
    const k = Number(el.dataset.k);
    if (st.expanded.has(k)) st.expanded.delete(k); else st.expanded.add(k);
    renderFetchModal();
  },
  'fm-open': async (el) => {
    const id = el.dataset.id;
    if (!itemsOf(id)) await refresh({ quiet: true, force: true }); // 收完的刷新可能还没回来
    state.fetchModal = null;
    openMailModal(id);
  },
  'fm-copy': () => { if (state.fetchModal) copy(fetchListText(state.fetchModal.prog || {}), '已复制收取清单'); },
  'mail-fetch-log': () => openFetchLog(),
  'fm-noop': () => {}, // 点明细里的字（选中复制）不收起这一行
});
