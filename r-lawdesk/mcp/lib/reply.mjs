// 定稿回信（2026-11-27 探索）：两步确认——先预览（收件人、抄送、主题、正文、附件全部摆出来，发一个一次性令牌），
// 用户看过点「发送」才带着令牌发出。令牌 30 分钟有效、用一次就作废；预览之后附件被改过（大小或修改时间变了）就拒发，要求重新预览。
//
// 发信不走 himalaya 的 reply 子命令（各版本参数差别大），而是自己组一封标准回信（In-Reply-To/References 接上线程）交给 `himalaya message send`。
// 发出的回信原样存档到事项 02_律师工作/（.eml），收件条目记一笔。首轮初稿会话被护栏禁止调用本模块的工具。

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { presetOf } from './presets.mjs';
import { UserError, getConfig, nowIso, resolveItem, resolveProject, safeName } from './store.mjs';
import { himalayaStatus } from './digest.mjs';
import { buildReply, himalayaBin, sendRaw } from './mail.mjs';
import { readMeta, updateMeta } from './inbox.mjs';

const TOKEN_TTL_MS = 30 * 60000;
const MAX_TOTAL = 20 * 1024 * 1024; // 多数邮箱单封上限 20–50MB，按 20MB 保守
const ymd6 = (d = new Date()) => `${String(d.getFullYear()).slice(2)}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;

/** 发件账号：设置里的 mail.account，否则 himalaya 默认账号（与收件同一个）。 */
export function senderAccount() {
  const want = getConfig().mail.account;
  const accs = himalayaStatus().accounts || [];
  const a = (want && accs.find((x) => x.name === want)) || accs.find((x) => x.default) || (accs.length === 1 ? accs[0] : null);
  return a ? { name: a.name, email: String(a.email || '').toLowerCase() } : null;
}

function workDirOf(meta) {
  const acc = meta.accepted;
  if (!acc) throw new UserError('这封邮件还没归入项目，不能回信');
  if (acc.item_rel) {
    const item = resolveItem(acc.project_id, acc.item_rel);
    return { root: item.p.root, dir: path.join(item.dir, presetOf(item.p.category).item_structure?.dirs?.[1] || '02_律师工作') };
  }
  const p = resolveProject(acc.project_id);
  return { root: p.root, dir: acc.dest };
}

const isTaskBrief = (n) => n === '00_首轮任务书.md';
const isReplyDraft = (n) => /回信草稿.*\.(md|txt)$/.test(n);
const isSentArchive = (n) => /_已发回信_.*\.eml$/.test(n);

/** 回信素材：回信草稿正文（最新一份）+ 工作目录里可作附件的文件（新的在前，名字带「定稿」的预选）。 */
export function replyContext(id) {
  const meta = readMeta(id);
  if (!meta) throw new UserError(`收件条目不存在：${id}`);
  const { root, dir } = workDirOf(meta);
  let names = [];
  try { names = fs.readdirSync(dir).filter((n) => fs.statSync(path.join(dir, n)).isFile()); } catch { /* */ }
  const stat = (n) => fs.statSync(path.join(dir, n));
  const drafts = names.filter(isReplyDraft).sort((a, b) => stat(b).mtimeMs - stat(a).mtimeMs);
  const body = drafts[0] ? fs.readFileSync(path.join(dir, drafts[0]), 'utf8').replace(/^#[^\n]*\n+/, '').trim() : '';
  const files = names.filter((n) => !isTaskBrief(n) && !isReplyDraft(n) && !isSentArchive(n) && !n.startsWith('~$') && !n.startsWith('.'))
    .map((n) => ({ name: n, path: path.join(dir, n), size: stat(n).size, mtime: stat(n).mtimeMs, final: /定稿|终稿|final/i.test(n) }))
    .sort((a, b) => Number(b.final) - Number(a.final) || b.mtime - a.mtime);
  const me = senderAccount();
  const to = meta.from?.email ? [meta.from] : [];
  const cc = (meta.cc || []).filter((a) => a.email && a.email !== me?.email && !to.some((t) => t.email === a.email));
  return {
    id, source: meta.source || 'mail', chat: meta.chat || '', subject: /^(re|回复|答复)\s*[:：]/i.test(meta.subject || '') ? meta.subject : `Re: ${meta.subject || ''}`,
    to, cc, from: me, body, draft_file: drafts[0] ? path.join(dir, drafts[0]) : '', files, work_dir: dir, root,
    replies: meta.replies || [],
  };
}

function checkAttachment(root, p) {
  const abs = path.resolve(root, p);
  const r = path.resolve(root);
  const inside = process.platform === 'win32' ? abs.toLowerCase().startsWith(r.toLowerCase() + path.sep) : abs.startsWith(r + path.sep);
  if (!inside) throw new UserError(`附件只能是本项目里的文件：${p}`);
  if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) throw new UserError(`附件不存在：${p}`);
  return abs;
}

const parseList = (v) => (Array.isArray(v) ? v : String(v || '').split(/[,，;；\s]+/))
  .map((x) => (typeof x === 'string' ? { name: '', email: x.trim().toLowerCase() } : { name: x.name || '', email: String(x.email || '').toLowerCase() }))
  .filter((a) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(a.email));

/**
 * 预览：body（缺省用回信草稿）、attachments（项目内文件路径，缺省不带附件）、to/cc（缺省原发件人/原抄送）。
 * 返回完整预览与一次性 token；发送必须带这个 token。
 */
export function replyPreview(id, args = {}) {
  const ctx = replyContext(id);
  if (ctx.source === 'wechat') throw new UserError('微信消息不能代发：请复制回信草稿到微信里发送，发完用 inbox_dismiss action=done 办结');
  if (!ctx.from?.email) throw new UserError('找不到发件邮箱：himalaya 配置里没有默认账号，或设置 mail.account 指定的账号不存在');
  const body = String(args.body ?? ctx.body).trim();
  if (!body) throw new UserError('回信正文是空的（没有回信草稿，也没填正文）');
  const to = args.to !== undefined ? parseList(args.to) : ctx.to;
  if (!to.length) throw new UserError('没有收件人');
  const cc = args.cc !== undefined ? parseList(args.cc) : ctx.cc;
  const atts = (args.attachments || []).map((p) => {
    const abs = checkAttachment(ctx.root, p);
    const st = fs.statSync(abs);
    return { name: path.basename(abs), path: abs, size: st.size, mtime: st.mtimeMs };
  });
  const total = atts.reduce((a, b) => a + b.size, 0);
  if (total > MAX_TOTAL) throw new UserError(`附件合计 ${(total / 1048576).toFixed(1)}MB，超过 20MB，多数邮箱会退信；请压缩或分开发`);
  const subject = String(args.subject || ctx.subject).trim();
  const token = crypto.randomBytes(9).toString('hex');
  const pending = { token, created_at: nowIso(), from: ctx.from, to, cc, subject, body, attachments: atts };
  updateMeta(id, (m) => { m.reply_pending = pending; m.history.push({ at: nowIso(), action: 'reply_previewed' }); return m; });
  return { id, token, expires_in_min: TOKEN_TTL_MS / 60000, account: ctx.from, to, cc, subject, body, attachments: atts.map(({ name, size }) => ({ name, size })), total_size: total };
}

/** 发送：只认最近一次预览的 token；附件预览后改过就拒发。成功后存档 .eml、记一笔。 */
export async function replySend(id, { token } = {}, deps = {}) {
  const meta = readMeta(id);
  if (!meta) throw new UserError(`收件条目不存在：${id}`);
  const pend = meta.reply_pending;
  if (!pend || !token || pend.token !== token) throw new UserError('没有对应的回信预览（或预览已被新的预览替换）：先预览、确认无误后再发送');
  if (Date.now() - Date.parse(pend.created_at) > TOKEN_TTL_MS) throw new UserError('预览已超过 30 分钟，请重新预览后再发送');
  for (const a of pend.attachments) {
    let st;
    try { st = fs.statSync(a.path); } catch { throw new UserError(`附件已不在原处：${a.name}，请重新预览`); }
    if (st.size !== a.size || st.mtimeMs !== a.mtime) throw new UserError(`附件「${a.name}」在预览之后改过，请重新预览确认后再发`);
  }
  const { raw, message_id } = buildReply({
    from: pend.from, to: pend.to, cc: pend.cc, subject: pend.subject, inReplyTo: meta.message_id, references: meta.references || [],
    body: pend.body, attachments: pend.attachments.map((a) => ({ name: a.name, data: fs.readFileSync(a.path) })),
  });
  const r = await sendRaw(raw, { bin: deps.bin ?? himalayaBin(), account: getConfig().mail.account || '' }, deps.runImpl);
  if (!r.ok) {
    updateMeta(id, (m) => { m.history.push({ at: nowIso(), action: 'reply_failed', error: r.error }); return m; });
    throw new UserError(`${r.error}（没有发出，预览仍有效，可重试）`);
  }
  const { dir } = workDirOf(meta);
  let archive = '';
  try {
    fs.mkdirSync(dir, { recursive: true });
    archive = path.join(dir, `${ymd6()}_已发回信_${safeName(pend.subject.replace(/^re\s*:\s*/i, ''), 40) || '回信'}.eml`);
    for (let i = 2; fs.existsSync(archive); i++) archive = archive.replace(/(\(\d+\))?\.eml$/, `(${i}).eml`);
    fs.writeFileSync(archive, raw);
  } catch { archive = ''; }
  const sent = { at: nowIso(), message_id, to: pend.to, cc: pend.cc, subject: pend.subject, attachments: pend.attachments.map((a) => a.name), archive };
  updateMeta(id, (m) => {
    m.replies = [...(m.replies || []), sent];
    m.reply_pending = null;
    m.history.push({ at: nowIso(), action: 'replied', to: pend.to.map((a) => a.email) });
    return m;
  });
  return { id, ...sent };
}
