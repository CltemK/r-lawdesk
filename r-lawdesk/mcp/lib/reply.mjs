// 定稿回信（2026-11-27 探索）：两步确认——先预览（收件人、抄送、主题、正文、附件全部摆出来，发一个一次性令牌），
// 用户看过点「发送」才带着令牌发出。令牌 30 分钟有效、用一次就作废；预览之后附件被改过（大小或修改时间变了）就拒发，要求重新预览。
//
// 发信不走 himalaya 的 reply 子命令（各版本参数差别大），而是自己组一封标准回信（In-Reply-To/References 接上线程）交给 `himalaya message send`。
// 发出的回信原样存档到事项 02_律师工作/（.eml），收件条目记一笔。首轮初稿会话被护栏禁止调用本模块的工具。
//
// 2026-11-28 真机反馈后：
// - 回信是 HTML＋纯文本两份（mail-format.mjs）：正文排版、署名块（可带律所 logo，内嵌图片随信发出）、引用原邮件；
//   署名不再拼进正文文本框，弹窗里单独勾选，预览看到的就是对方收到的样子。
// - 正文开头没称呼的补「您好：」。
// - 律师改过的工作成果：附件清单标出「AI 初稿·未改」「改过」「定稿」，预选定稿＞改过的；Word 还开着（有 ~$ 锁文件）的提示先保存关闭。
//   预览之后再改附件仍按原规则拒发；弹窗里改过的正文在预览时记下，关掉再开接着用。
// - 去 AI 味自查：跑 lawdesk-drafting 的 style_guard.py（本机 Python，不联网）。

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { presetOf } from './presets.mjs';
import { UserError, getConfig, nowIso, resolveItem, resolveProject, safeName } from './store.mjs';
import { himalayaStatus } from './digest.mjs';
import { buildReply, himalayaBin, sendRaw } from './mail.mjs';
import { inboxDir, readMeta, updateMeta } from './inbox.mjs';
import { draftView, isReplyDraft } from './draft-state.mjs';
import { LOGO_TYPES, composeReply, ensureGreeting, originalText, signatureHtml, signatureOf } from './mail-format.mjs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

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
const dataUrl = (part) => (part ? `data:${part.type};base64,${part.data.toString('base64')}` : '');
const logoOf = (sig) => {
  if (!sig?.logo) return null;
  const type = LOGO_TYPES[path.extname(sig.logo).toLowerCase()];
  try { return type ? { data: fs.readFileSync(sig.logo), type, name: `logo${path.extname(sig.logo).toLowerCase()}` } : null; } catch { return null; }
};

/** 设置页「回信署名」预览用：署名 HTML（logo 用 data: 地址）。 */
export function signaturePreview(cfg = getConfig()) {
  const sig = signatureOf(cfg);
  return { set: !!sig, html: sig ? signatureHtml(sig, dataUrl(logoOf(sig))) : '' };
}

function originalOf(id) {
  try {
    return originalText(fs.readFileSync(path.join(inboxDir(), id, 'body.md'), 'utf8'));
  } catch { return ''; }
}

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
  const wx = meta.source === 'wechat';
  const draftBody = drafts[0] ? fs.readFileSync(path.join(dir, drafts[0]), 'utf8').replace(/^#[^\n]*\n+/, '').trim() : '';
  const body = wx ? draftBody : ensureGreeting(draftBody);
  // AI 写完的时刻≈回信草稿的修改时间（任务书要求最后写它）；之后才动过的文件＝律师改过或新加的
  const dv = draftView(meta);
  const aiStart = Date.parse(meta.draft?.started_at) || 0;
  let aiDone = 0;
  try { if (dv.status === 'done' && dv.reply_draft) aiDone = fs.statSync(path.join(dv.out_dir, dv.reply_draft)).mtimeMs; } catch { /* */ }
  const locks = names.filter((n) => n.startsWith('~$')).map((n) => n.slice(2));
  const files = names.filter((n) => !isTaskBrief(n) && !isReplyDraft(n) && !isSentArchive(n) && !n.startsWith('~$') && !n.startsWith('.'))
    .map((n) => {
      const mt = stat(n).mtimeMs;
      const final = /定稿|终稿|final/i.test(n);
      const edited = !!aiDone && mt > aiDone + 60000;
      const ai = !!aiStart && !edited && mt >= aiStart - 1000 && (!aiDone || mt <= aiDone + 60000);
      // Word 的锁文件是「~$」＋原名（长名去掉前两个字）
      const open = locks.some((l) => l && (n === l || (n.length > l.length && n.endsWith(l) && n.length - l.length <= 2)));
      return { name: n, path: path.join(dir, n), size: stat(n).size, mtime: mt, final, edited, ai, open };
    })
    .sort((a, b) => Number(b.final) - Number(a.final) || Number(b.edited) - Number(a.edited) || b.mtime - a.mtime);
  const sig = wx ? null : signatureOf(getConfig());
  const pend = meta.reply_pending;
  const me = senderAccount();
  const to = meta.from?.email ? [meta.from] : [];
  const cc = (meta.cc || []).filter((a) => a.email && a.email !== me?.email && !to.some((t) => t.email === a.email));
  return {
    id, source: meta.source || 'mail', chat: meta.chat || '', subject: /^(re|回复|答复)\s*[:：]/i.test(meta.subject || '') ? meta.subject : `Re: ${meta.subject || ''}`,
    to, cc, from: me, body, draft_file: drafts[0] ? path.join(dir, drafts[0]) : '', files, work_dir: dir, root,
    signature: { set: !!sig, html: sig ? signatureHtml(sig, dataUrl(logoOf(sig))) : '' },
    has_original: !wx && !!originalOf(id),
    // 上次预览没发出去：弹窗里改过的正文与勾选接着用
    pending: pend && !wx ? { body: pend.body, at: pend.created_at, signature: pend.signature !== false, quote: pend.quote !== false, attachments: pend.attachments.map((a) => a.path) } : null,
    draft: dv.status === 'none' ? null : { status: dv.status, project_id: meta.accepted?.project_id, item_rel: meta.accepted?.item_rel || '', started_at: meta.draft?.started_at },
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
  const useSig = args.signature !== false;
  const useQuote = args.quote !== false;
  const sig = useSig ? signatureOf(getConfig()) : null;
  const quote = useQuote ? { meta: readMeta(id), text: originalOf(id) } : null;
  const view = composeReply({ body, sig, quote, logoSrc: dataUrl(logoOf(sig)) });
  const pending = { token, created_at: nowIso(), from: ctx.from, to, cc, subject, body, signature: useSig, quote: useQuote, attachments: atts };
  updateMeta(id, (m) => { m.reply_pending = pending; m.history.push({ at: nowIso(), action: 'reply_previewed' }); return m; });
  return { id, token, expires_in_min: TOKEN_TTL_MS / 60000, account: ctx.from, to, cc, subject, body, text: view.text, html: view.html, signature: !!sig, quote: !!quote?.text, attachments: atts.map(({ name, size }) => ({ name, size })), total_size: total };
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
  const sig = pend.signature === false ? null : signatureOf(getConfig());
  const logo = logoOf(sig);
  const quote = pend.quote === false ? null : { meta, text: originalOf(id) };
  const cid = logo ? `logo.${crypto.randomBytes(6).toString('hex')}@lawdesk` : '';
  const view = composeReply({ body: pend.body, sig, quote, logoSrc: cid ? `cid:${cid}` : '' });
  const { raw, message_id } = buildReply({
    from: pend.from, to: pend.to, cc: pend.cc, subject: pend.subject, inReplyTo: meta.message_id, references: meta.references || [],
    body: view.text, html: view.html, inline: logo ? [{ cid, ...logo }] : [],
    attachments: pend.attachments.map((a) => ({ name: a.name, data: fs.readFileSync(a.path) })),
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

// ---------------------------------------------------------------- 去 AI 味自查（lawdesk-drafting 的 style_guard.py，本机 Python，不联网）

const GUARD = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'skills', 'lawdesk-drafting', 'scripts', 'style_guard.py');
let pyCache;
function findPython(runImpl) {
  if (pyCache !== undefined && !runImpl) return pyCache;
  const cands = process.platform === 'win32' ? [['python'], ['py', '-3'], ['python3']] : [['python3'], ['python']];
  const run = runImpl || ((c, a) => spawnSync(c, a, { encoding: 'utf8', timeout: 8000, windowsHide: true }));
  const hit = cands.find(([c, ...a]) => { try { return run(c, [...a, '--version']).status === 0; } catch { return false; } }) || null;
  if (!runImpl) pyCache = hit;
  return hit;
}

/**
 * 对回信正文跑 style_guard（T1 对外沟通，profile client）。
 * 返回 {ok, band, score, flags:[{name, samples}], fails:[{item, actual, baseline, advice}], note}；没有 Python 返回 {ok:false, error}。
 */
export function styleCheck(text, { runImpl } = {}) {
  const body = String(text || '').trim();
  if (!body) throw new UserError('正文是空的');
  if (!fs.existsSync(GUARD)) return { ok: false, error: '找不到 lawdesk-drafting 技能里的 style_guard.py' };
  const py = findPython(runImpl);
  if (!py) return { ok: false, error: '本机没找到 Python（python / py / python3），去 AI 味自查用不了' };
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'yc-style-'));
  try {
    const f = path.join(tmp, 'reply.md');
    fs.writeFileSync(f, body, 'utf8');
    const run = runImpl || ((c, a) => spawnSync(c, a, { encoding: 'utf8', timeout: 30000, windowsHide: true, env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' } }));
    const r = run(py[0], [...py.slice(1), GUARD, f, '--profile', 'client', '--json']);
    let j;
    try { j = JSON.parse(String(r.stdout || '')); } catch { return { ok: false, error: `style_guard 没给出结果：${String(r.stderr || r.stdout || '').trim().slice(-300)}` }; }
    const flags = Object.entries(j.patterns || {}).map(([key, v]) => ({ key, name: String(v.label || key).replace(/[（(].*$/, ''), count: v.count || 0, samples: (v.samples || []).slice(0, 3).map((x) => String(x).replace(/^【[^】]*】/, '')) }));
    const fails = (j._dna?.checks || []).filter((c) => c.kind === 'hard' && c.pass === false).map(({ item, actual, baseline, advice }) => ({ item, actual, baseline, advice }));
    const m = j.metrics || {};
    return { ok: true, band: m.ai_tell_band || '', score: m.ai_tell_score ?? null, note: m.reason || '', flags, fails, clean: !flags.length && !fails.length };
  } finally {
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* */ }
  }
}
