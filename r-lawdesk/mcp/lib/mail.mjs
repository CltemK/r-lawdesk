// 邮件读取：himalaya CLI（与每日简报同一个账号）+ 自带的 MIME 解析（Node 标准库，不另装依赖）。
//
// 只用 himalaya 的两个只读动作：列信封、取原始邮件（.eml 字节）。附件与正文由本模块自己从原始邮件里拆，
// 这样不依赖各版本 himalaya 的附件下载参数（1.x 与 3.x 差别很大）。读信不改已读标记（3.x 默认不改；1.x 加 --preview）。
// 发信不在这里——回信要用户两次确认，放在后续的回信功能里。
//
// himalaya 版本差异（2.x/3.x 同一套：3.x 按源码核对，2.2.1 真机实测通过；1.x 按旧版文档，未实测）：
//   2.x/3.x：himalaya --json [-a 账号] envelope list -m 文件夹 -s N   → {envelopes:[{id,messageId,inReplyTo,flags,subject,from:[{name,email}],date,hasAttachment}]}
//        himalaya [-a 账号] message read --raw -m 文件夹 <id>       → stdout 原始字节
//   1.x：himalaya -o json envelope list [-a 账号] -f 文件夹 -s N   → [{id,flags,subject,from:{name,addr},date,has_attachment}]
//        himalaya message export [-a 账号] -f 文件夹 --full -d <文件> <id>
//
// 本机前置服务（TLS 桥一类，2026-11-30 真机故障后加）：有的部署把 himalaya 的 imap/smtp 指到 127.0.0.1 回环端口，
// 前置服务没在跑时报 connect 127.0.0.1:<端口> 被拒——这种错重试也不会好，归类成人话（localRefusalPort/refusalHint）；
// 「测试连接」用 himalayaImapServer＋probeTcp 真探端口，探不通可按设置 mail.bridge_start 拉起一次（startBridge）。

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

import { findBin, run } from './ocr.mjs';

// ---------------------------------------------------------------- himalaya

let verCache = null;
/** himalaya 主版本号（缓存一次）；读不到当 3（最新版）。 */
export async function himalayaMajor(bin, runImpl = run) {
  if (verCache?.bin !== bin) {
    const r = await runImpl(bin, ['--version'], { timeout: 15000 });
    const m = /(\d+)\.\d+/.exec(`${r.stdout}\n${r.stderr}`);
    verCache = { bin, major: m ? Number(m[1]) : 3 };
  }
  return verCache.major;
}

/** 「测试连接」用：真跑一次 --version（不走缓存），看退出码和版本号。返回 {ok, version, error}。 */
export async function himalayaCheck(bin, runImpl = run) {
  let r;
  try { r = await runImpl(bin, ['--version'], { timeout: 15000 }); } catch (e) { return { ok: false, version: '', error: String(e?.message || e) }; }
  const m = /(\d+)\.(\d+)(?:\.(\d+))?/.exec(`${r?.stdout || ''}\n${r?.stderr || ''}`);
  if (r?.code !== 0 || !m) return { ok: false, version: '', error: `himalaya 装了但跑不起来（--version ${r?.code !== 0 ? `退出码 ${r?.code}` : '没输出版本号'}）${String(r?.stderr || '').trim().slice(0, 200)}` };
  verCache = { bin, major: Number(m[1]) };
  return { ok: true, version: m[0], error: '' };
}

export const himalayaBin = () => findBin('himalaya');

// IMAP 偶发断连（真机实测 2.2.1 首次调用「IMAP server closed the connection」，原样重跑即好）：只读动作失败时隔几秒再试一次；
// 连本机回环端口被拒（前置服务没在跑）、服务器明确拒登录（试错密码只会加重锁号）都不重试——再试不会好
export const retryDelay = { ms: 3000 };
const noRetryNow = (r) => localRefusalPort(r) !== null || isAuthRejected(r);
async function runRetry(runImpl, bin, args, opts, ok, noRetry) {
  let r = await runImpl(bin, args, opts);
  if (!ok(r) && !(noRetry && noRetry(r))) {
    await new Promise((res) => setTimeout(res, retryDelay.ms));
    r = await runImpl(bin, args, opts);
  }
  return r;
}

const tail = (r) => (String(r.stderr || '').trim() || String(r.stdout || '').trim() || `退出码 ${r.code}`).split(/\r?\n/).slice(-3).join(' ').slice(0, 300);

/** 失败信息：本地前置服务没在跑、服务器明确拒登录两种给人话，其余照旧截尾巴。 */
function failMsg(r, verb) {
  const port = localRefusalPort(r);
  if (port) return refusalHint(port);
  if (isAuthRejected(r)) return authHint();
  return `himalaya ${verb}失败：${tail(r)}`;
}

/** 把两代 JSON 的信封统一成 {id, message_id, subject, from:{name,email}, date, has_attachment, seen}。 */
export function normEnvelope(e) {
  const f = Array.isArray(e.from) ? e.from[0] : e.from;
  const flags = (e.flags || []).map((x) => String(typeof x === 'string' ? x : x?.iana || x?.raw || '').replace(/^\\/, '').toLowerCase());
  return {
    id: String(e.id ?? ''),
    message_id: String(e.messageId || e.message_id || '').replace(/^<|>$/g, ''),
    subject: e.subject || '',
    from: { name: f?.name || '', email: String(f?.email || f?.addr || '').toLowerCase() },
    date: e.date || '',
    has_attachment: !!(e.hasAttachment ?? e.has_attachment),
    seen: flags.includes('seen'),
  };
}

/** 列最新 N 封的信封。返回 {ok, envelopes, error}。 */
export async function listEnvelopes({ bin = himalayaBin(), account = '', mailbox = 'INBOX', pageSize = 30 } = {}, runImpl = run) {
  if (!bin) return { ok: false, envelopes: [], error: '本机没有 himalaya（读邮件的命令行工具）' };
  const major = await himalayaMajor(bin, runImpl);
  const args = major >= 2
    ? ['--json', ...(account ? ['-a', account] : []), 'envelope', 'list', '-m', mailbox, '-s', String(pageSize)]
    : ['-o', 'json', 'envelope', 'list', ...(account ? ['-a', account] : []), '-f', mailbox, '-s', String(pageSize)];
  const r = await runRetry(runImpl, bin, args, { timeout: 90000 }, (x) => x.code === 0, noRetryNow);
  if (r.code !== 0) return { ok: false, envelopes: [], error: failMsg(r, '列邮件') };
  let j;
  try { j = JSON.parse(String(r.stdout).trim()); } catch { return { ok: false, envelopes: [], error: `himalaya 输出不是 JSON：${String(r.stdout).slice(0, 200)}` }; }
  const list = Array.isArray(j) ? j : Array.isArray(j?.envelopes) ? j.envelopes : [];
  return { ok: true, envelopes: list.map(normEnvelope).filter((e) => e.id), error: '' };
}

/** 取一封邮件的原始字节（不改已读标记）。返回 {ok, raw: Buffer, error}。 */
export async function readRaw(id, { bin = himalayaBin(), account = '', mailbox = 'INBOX' } = {}, runImpl = run) {
  if (!bin) return { ok: false, raw: null, error: '本机没有 himalaya' };
  const major = await himalayaMajor(bin, runImpl);
  if (major >= 2) {
    const r = await runRetry(runImpl, bin, [...(account ? ['-a', account] : []), 'message', 'read', '--raw', '-m', mailbox, String(id)], { timeout: 120000, binary: true }, (x) => x.code === 0 && x.stdout?.length, noRetryNow);
    if (r.code !== 0 || !r.stdout?.length) return { ok: false, raw: null, error: failMsg({ ...r, stdout: '' }, '读邮件') };
    return { ok: true, raw: r.stdout, error: '' };
  }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'yc-mail-'));
  try {
    const out = path.join(tmp, 'm.eml');
    const r = await runImpl(bin, ['message', 'export', ...(account ? ['-a', account] : []), '-f', mailbox, '--full', '-d', out, String(id)], { timeout: 120000 });
    if (!fs.existsSync(out)) return { ok: false, raw: null, error: `himalaya 导出邮件失败：${tail(r)}` };
    return { ok: true, raw: fs.readFileSync(out), error: '' };
  } finally {
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* */ }
  }
}

// ---------------------------------------------------------------- MIME 解析

const CHARSET_ALIAS = { gb2312: 'gb18030', gbk: 'gb18030', 'x-gbk': 'gb18030', cp936: 'gb18030', 'windows-936': 'gb18030', 'us-ascii': 'utf-8', ascii: 'utf-8' };

/** 按 charset 解码字节；不认识的字符集回落 UTF-8，UTF-8 不合法再试 GB18030（国内邮件常不声明字符集）。 */
export function decodeBytes(buf, charset = '') {
  const cs = CHARSET_ALIAS[String(charset).toLowerCase().trim()] || String(charset).toLowerCase().trim() || 'utf-8';
  try { return new TextDecoder(cs, { fatal: cs === 'utf-8' }).decode(buf); } catch { /* 下面回落 */ }
  try { return new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch { /* */ }
  try { return new TextDecoder('gb18030').decode(buf); } catch { return Buffer.from(buf).toString('latin1'); }
}

function qpBytes(s, header = false) {
  const str = header ? s.replace(/_/g, ' ') : s.replace(/=\r?\n/g, '');
  const out = [];
  for (let i = 0; i < str.length; i++) {
    const c = str[i];
    if (c === '=' && /^[0-9A-Fa-f]{2}$/.test(str.slice(i + 1, i + 3))) { out.push(parseInt(str.slice(i + 1, i + 3), 16)); i += 2; } else out.push(str.charCodeAt(i) & 0xff);
  }
  return Buffer.from(out);
}

/** RFC 2047 编码字（=?utf-8?B?…?= / =?gbk?Q?…?=），相邻编码字之间的空白去掉。 */
export function decodeWords(v) {
  const s = String(v || '').replace(/(=\?[^?]+\?[BbQq]\?[^?]*\?=)\s+(?==\?[^?]+\?[BbQq]\?)/g, '$1');
  return s.replace(/=\?([^?*]+)(?:\*[^?]*)?\?([BbQq])\?([^?]*)\?=/g, (_, cs, enc, data) => {
    const bytes = enc.toUpperCase() === 'B' ? Buffer.from(data, 'base64') : qpBytes(data, true);
    return decodeBytes(bytes, cs);
  });
}

/** 头部字节 → 文本：多数邮件头是 ASCII＋编码字；也有直接写 UTF-8/GBK 原始字节的。 */
function headerText(buf) {
  return decodeBytes(buf, '');
}

function parseHeaders(text) {
  const map = new Map();
  for (const line of text.replace(/\r?\n[ \t]+/g, ' ').split(/\r?\n/)) {
    const i = line.indexOf(':');
    if (i <= 0) continue;
    const k = line.slice(0, i).trim().toLowerCase();
    if (!map.has(k)) map.set(k, line.slice(i + 1).trim());
  }
  return map;
}

/** Content-Type / Content-Disposition 的值与参数；参数支持 RFC 2231（name*=utf-8''%E5…、name*0*= 续行）。 */
export function headerParams(v) {
  const s = String(v || '');
  const parts = [];
  let cur = '';
  let q = false;
  for (const ch of s) {
    if (ch === '"') q = !q;
    if (ch === ';' && !q) { parts.push(cur); cur = ''; } else cur += ch;
  }
  parts.push(cur);
  const value = parts.shift().trim().toLowerCase();
  const raw = {};
  for (const p of parts) {
    const i = p.indexOf('=');
    if (i < 0) continue;
    const k = p.slice(0, i).trim().toLowerCase();
    let val = p.slice(i + 1).trim();
    if (val.startsWith('"') && val.endsWith('"')) val = val.slice(1, -1).replace(/\\(.)/g, '$1');
    raw[k] = val;
  }
  const params = {};
  const ext = {};
  for (const [k, val] of Object.entries(raw)) {
    const m = /^([^*]+)\*(\d+)?(\*)?$/.exec(k);
    if (!m) { params[k] = decodeWords(val); continue; }
    (ext[m[1]] ||= []).push({ n: Number(m[2] || 0), enc: !!m[3] || (m[2] === undefined), val });
  }
  for (const [k, segs] of Object.entries(ext)) {
    segs.sort((a, b) => a.n - b.n);
    let charset = 'utf-8';
    const bytes = [];
    segs.forEach((g, idx) => {
      let v = g.val;
      if (g.enc && idx === 0) {
        const mm = /^([^']*)'[^']*'(.*)$/.exec(v);
        if (mm) { charset = mm[1] || charset; v = mm[2]; }
      }
      if (g.enc) bytes.push(...Buffer.from(v.replace(/%([0-9A-Fa-f]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16))), 'latin1'));
      else bytes.push(...Buffer.from(v, 'latin1'));
    });
    params[k] = decodeBytes(Buffer.from(bytes), charset);
  }
  return { value, params };
}

function splitHeadBody(buf) {
  const s = buf.toString('latin1');
  const m = /\r?\n\r?\n/.exec(s);
  if (!m) return { head: buf, body: Buffer.alloc(0) };
  return { head: buf.subarray(0, m.index), body: buf.subarray(m.index + m[0].length) };
}

function decodeBody(buf, cte) {
  const e = String(cte || '').toLowerCase().trim();
  if (e === 'base64') return Buffer.from(buf.toString('latin1').replace(/[^A-Za-z0-9+/=]/g, ''), 'base64');
  if (e === 'quoted-printable') return qpBytes(buf.toString('latin1'));
  return buf;
}

/** 地址列表「张三 <a@b.com>, b@c.com」→ [{name, email}]。 */
export function parseAddresses(v) {
  const s = decodeWords(v);
  const out = [];
  const re = /(?:"?([^"<,]*?)"?\s*<([^<>\s,]+@[^<>\s,]+)>|([^\s<>,;"]+@[^\s<>,;"]+))/g;
  for (let m; (m = re.exec(s));) {
    out.push({ name: (m[1] || '').trim(), email: String(m[2] || m[3] || '').toLowerCase() });
  }
  return out;
}

const ENT = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", ldquo: '“', rdquo: '”', lsquo: '‘', rsquo: '’', mdash: '—', hellip: '…', middot: '·' };
/** HTML 正文 → 纯文本（只给没有 text/plain 的邮件兜底）。 */
export function htmlToText(html) {
  return String(html || '')
    .replace(/<(script|style|head)[\s\S]*?<\/\1>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|tr|li|h\d|table|blockquote)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e) => (e[0] === '#' ? String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1))) : ENT[e.toLowerCase()] ?? m))
    .replace(/[ \t ]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function walkPart(buf, acc, depth = 0) {
  const { head, body } = splitHeadBody(buf);
  const h = parseHeaders(headerText(head));
  const ct = headerParams(h.get('content-type') || 'text/plain');
  const cd = headerParams(h.get('content-disposition') || '');
  const filename = (cd.params.filename || ct.params.name || '').trim();
  if (depth > 8) return;
  if (ct.value.startsWith('multipart/') && ct.params.boundary) {
    const b = `--${ct.params.boundary}`.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    let s = body.toString('latin1');
    const end = s.search(new RegExp(`(?:^|\\r?\\n)${b}--`)); // 结束分隔线之后是尾声，不是正文
    if (end >= 0) s = s.slice(0, end);
    const pieces = s.split(new RegExp(`(?:^|\\r?\\n)${b}[ \\t]*(?=\\r?\\n|$)`));
    for (const piece of pieces.slice(1)) {
      const p = piece.replace(/^\r?\n/, '');
      if (!p.trim()) continue;
      walkPart(Buffer.from(p, 'latin1'), acc, depth + 1);
    }
    return;
  }
  const data = decodeBody(body, h.get('content-transfer-encoding'));
  if (ct.value === 'message/rfc822' && cd.value !== 'attachment') {
    // 转发的整封邮件：正文接到后面，附件照收
    const inner = parseMail(data);
    acc.texts.push(`\n---------- 转发的邮件 ----------\n发件人：${inner.from.map((a) => a.name || a.email).join('、')}\n主题：${inner.subject}\n\n${inner.text}`);
    acc.attachments.push(...inner.attachments);
    return;
  }
  const isText = ct.value === 'text/plain' || ct.value === 'text/html';
  if (isText && cd.value !== 'attachment' && !filename) {
    const t = decodeBytes(data, ct.params.charset);
    if (ct.value === 'text/plain') acc.texts.push(t); else acc.htmls.push(t);
    return;
  }
  // 签名档里的内嵌小图（有 Content-ID、没声明为附件）不算附件
  if (cd.value !== 'attachment' && h.get('content-id') && ct.value.startsWith('image/') && !filename) return;
  if (cd.value === 'inline' && h.get('content-id') && ct.value.startsWith('image/') && data.length < 200 * 1024) return;
  acc.attachments.push({ filename: filename || `附件${acc.attachments.length + 1}${extOf(ct.value)}`, content_type: ct.value, data });
}

function extOf(type) {
  return { 'application/pdf': '.pdf', 'image/jpeg': '.jpg', 'image/png': '.png', 'application/zip': '.zip', 'text/plain': '.txt', 'message/rfc822': '.eml',
    'application/msword': '.doc', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document': '.docx' }[type] || '';
}

/** 原始邮件 → {message_id, in_reply_to, references[], subject, from[], to[], cc[], date, text, attachments[{filename, content_type, data}]}。 */
export function parseMail(raw) {
  const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(String(raw), 'utf8');
  const { head } = splitHeadBody(buf);
  const h = parseHeaders(headerText(head));
  const acc = { texts: [], htmls: [], attachments: [] };
  walkPart(buf, acc);
  const ids = (v) => (String(v || '').match(/<[^<>\s]+>/g) || []).map((x) => x.slice(1, -1));
  const text = (acc.texts.length ? acc.texts.join('\n') : acc.htmls.map(htmlToText).join('\n')).replace(/\r\n/g, '\n').trim();
  return {
    message_id: ids(h.get('message-id'))[0] || '',
    in_reply_to: ids(h.get('in-reply-to'))[0] || '',
    references: ids(h.get('references')),
    subject: decodeWords(h.get('subject') || '').trim(),
    from: parseAddresses(h.get('from') || ''),
    to: parseAddresses(h.get('to') || ''),
    cc: parseAddresses(h.get('cc') || ''),
    date: h.get('date') || '',
    text,
    attachments: acc.attachments.map((a) => ({ ...a, filename: decodeWords(a.filename) })),
  };
}

// ---------------------------------------------------------------- 组信与发送（回信）

/** RFC 2047 编码（非 ASCII 才编）：按字节切成不超过 45 字节一段，不切断多字节字符。 */
export function encodeWords(s) {
  const t = String(s || '');
  if (/^[\x20-\x7e]*$/.test(t)) return t;
  const words = [];
  let cur = '';
  for (const ch of t) {
    if (Buffer.byteLength(cur + ch) > 45) { words.push(cur); cur = ''; }
    cur += ch;
  }
  if (cur) words.push(cur);
  return words.map((w) => `=?UTF-8?B?${Buffer.from(w).toString('base64')}?=`).join(' ');
}

const addr = (a) => (a.name ? `${encodeWords(a.name)} <${a.email}>` : a.email);
const wrap76 = (b64) => b64.replace(/.{1,76}/g, '$&\r\n').trimEnd();
const rfc2231 = (name) => `filename*=UTF-8''${encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`;

/**
 * 组一封回信（RFC 5322 + MIME）：正文 UTF-8，附件 base64，In-Reply-To/References 接上原邮件线程。
 * 给了 html 时正文是 multipart/alternative（纯文本＋HTML）；inline（内嵌图片，如署名 logo，{cid, data, type, name}）
 * 与 HTML 一起包进 multipart/related；有附件时外层再套 multipart/mixed。
 */
export function buildReply({ from, to, cc = [], subject, inReplyTo = '', references = [], body, html = '', inline = [], attachments = [], date = new Date(), messageId }) {
  const domain = String(from?.email || 'localhost').split('@')[1] || 'localhost';
  const mid = messageId || `${Date.now().toString(36)}.${Math.random().toString(36).slice(2, 10)}@${domain}`;
  const bnd = (k) => `=_lawdesk_${k}_${Math.random().toString(36).slice(2, 12)}`;
  const refs = [...new Set([...references, inReplyTo].filter(Boolean))];
  const head = [
    `From: ${addr(from)}`,
    `To: ${to.map(addr).join(', ')}`,
    cc.length ? `Cc: ${cc.map(addr).join(', ')}` : '',
    `Subject: ${encodeWords(subject)}`,
    `Date: ${date.toUTCString().replace('GMT', '+0000')}`,
    `Message-ID: <${mid}>`,
    inReplyTo ? `In-Reply-To: <${inReplyTo}>` : '',
    refs.length ? `References: ${refs.map((r) => `<${r}>`).join(' ')}` : '',
    'MIME-Version: 1.0',
  ].filter(Boolean);
  const b64 = (x) => wrap76(Buffer.from(x).toString('base64'));
  const crlf = (t) => String(t || '').replace(/\r?\n/g, '\r\n');
  // 每个部件＝{ headers: [...], body: string }；multipart 递归拼
  const leaf = (type, data) => ({ headers: [`Content-Type: ${type}`, 'Content-Transfer-Encoding: base64'], body: b64(data) });
  const multi = (kind, parts) => {
    const b = bnd(kind);
    return { headers: [`Content-Type: multipart/${kind}; boundary="${b}"`], body: [...parts.flatMap((p) => [`--${b}`, ...p.headers, '', p.body]), `--${b}--`, ''].join('\r\n') };
  };
  let part = leaf('text/plain; charset=UTF-8', crlf(body));
  if (html) {
    part = multi('alternative', [part, leaf('text/html; charset=UTF-8', crlf(html))]);
    if (inline.length) {
      part = multi('related', [part, ...inline.map((im) => ({
        headers: [`Content-Type: ${im.type}; name="${encodeWords(im.name)}"`, 'Content-Transfer-Encoding: base64', `Content-ID: <${im.cid}>`, `Content-Disposition: inline; ${rfc2231(im.name)}`],
        body: b64(im.data),
      }))]);
    }
  }
  if (attachments.length) {
    part = multi('mixed', [part, ...attachments.map((a) => ({
      headers: [`Content-Type: application/octet-stream; name="${encodeWords(a.name)}"`, `Content-Disposition: attachment; ${rfc2231(a.name)}`, 'Content-Transfer-Encoding: base64'],
      body: b64(a.data),
    }))]);
  }
  return { raw: Buffer.from([...head, ...part.headers, '', part.body, ''].join('\r\n')), message_id: mid };
}

/** 用 himalaya 发一封原始邮件。3.x 传文件路径（源码确认）；1.x/2.x 走 stdin（旧版文档写法）。返回 {ok, error}。 */
export async function sendRaw(raw, { bin = himalayaBin(), account = '' } = {}, runImpl = run) {
  if (!bin) return { ok: false, error: '本机没有 himalaya' };
  const major = await himalayaMajor(bin, runImpl);
  const acc = account ? ['-a', account] : [];
  if (major >= 3) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'yc-send-'));
    try {
      const f = path.join(tmp, 'reply.eml');
      fs.writeFileSync(f, raw);
      const r = await runImpl(bin, [...acc, 'message', 'send', f], { timeout: 180000 });
      return r.code === 0 ? { ok: true, error: '' } : { ok: false, error: failMsg(r, '发信') };
    } finally {
      try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* */ }
    }
  }
  const args = major >= 2 ? [...acc, 'message', 'send'] : ['message', 'send', ...acc];
  const r = await runImpl(bin, args, { timeout: 180000, input: raw });
  return r.code === 0 ? { ok: true, error: '' } : { ok: false, error: failMsg(r, '发信') };
}

// ---------------------------------------------------------------- 本地前置服务（TLS 桥一类）

/** 连接被拒的特征（Windows 10061 / 类 Unix 61 / 常见措辞）与回环主机名。 */
const REFUSED = /os error (?:10061|61)\b|connection refused|积极拒绝|连接被拒/i;
const LOOPBACK = /^(?:127\.0\.0\.1|\[::1\]|::1|localhost)$/i;

/** himalaya 报「连本机端口被拒」时返回端口号（本地前置服务没在跑，重试没用）；其他错误返回 null。 */
export function localRefusalPort(r) {
  const s = `${r?.stderr || ''}\n${r?.stdout || ''}`;
  const m = /connect\s+(127\.0\.0\.1|\[::1\]|::1|localhost):(\d+)/i.exec(s);
  return m && REFUSED.test(s) ? Number(m[2]) : null;
}

/** 「本地桥没跑」的人话与处理办法（不写死任何机器的桥路径——桥是各部署自己的东西）。 */
export function refusalHint(port) {
  return `本地邮件桥没在运行（himalaya 连 127.0.0.1:${port} 被拒绝）：himalaya 没坏，是它指向的本机转发服务（桥）没起来，收发走不通。怎么办——`
    + `① 立即恢复：按 Win+R，输入 shell:startup 回车打开「启动」文件夹，双击里面桥的启动脚本（.vbs/.bat）跑一遍；`
    + `② 一劳永逸：把桥的启动命令填进 设置 → 收件 的「本地桥启动命令」框并保存，以后测试发现没跑会自动拉起（不知道命令是什么，让 AI 从启动脚本里帮你找）。`;
}

/** 服务器明确拒绝登录的特征（密码/授权码不对、账号被拒）：重试无意义，还可能触发锁号。 */
const AUTH_REJECTED = /auth\w*\s*(?:failed|error)|(?:password|登录|认证)\s*(?:error|错误|失败)|(?:invalid|wrong|incorrect)\s*(?:credentials|password)/i;

/** 服务器明确拒了登录吗（真机 2026-12-01：IMAP AUTHENTICATE PLAIN failed: NO password error）。 */
export function isAuthRejected(r) {
  return AUTH_REJECTED.test(`${r?.stderr || ''}\n${r?.stdout || ''}`);
}

/** 「服务器拒登录」的人话与处理办法（配置文件用 himalaya 的标准位置描述，不写死账号）。 */
export function authHint() {
  return `邮箱服务器拒绝了登录：密码或授权码不对（也可能错得多了被临时锁）。怎么办——`
    + `① 先别再点收取，越试越可能被锁；`
    + `② 用浏览器登录邮箱网页版核对密码：登不进＝密码变了或过期了，拿到新密码后用记事本打开 himalaya 配置文件（%APPDATA%\\himalaya\\config.toml），把 imap、smtp 两处 password.raw = "…" 引号里的旧密码换成新密码；`
    + `③ 网页版登得进＝密码本身没错，多半是服务器要求客户端授权码或对邮件客户端加了限制：到网页版邮箱设置里找「客户端授权码 / IMAP / POP3」相关开关，或问邮箱管理员。`;
}

const IMAP_PORTS = { imap: 143, imaps: 993 };

/** himalaya 配置文件路径（与每日简报同一套候选）；file 参数可注入（自检用）。 */
export function himalayaConfigPath(file = '') {
  if (file) return file;
  const home = os.homedir();
  for (const p of [process.env.HIMALAYA_CONFIG, process.env.APPDATA && path.join(process.env.APPDATA, 'himalaya', 'config.toml'),
    path.join(process.env.XDG_CONFIG_HOME || path.join(home, '.config'), 'himalaya', 'config.toml'), path.join(home, '.himalayarc')].filter(Boolean)) {
    try { if (fs.statSync(p).isFile()) return p; } catch { /* 下一个 */ }
  }
  return '';
}

/**
 * 从 himalaya 配置读账号的 imap.server（account 空＝default=true 的账号，没有再取第一个）。
 * 轻量行扫描：只认 [accounts.<名>] 表头与 imap.server、default 两个键，不读密码。
 * 返回 {account, server, host, port, loopback}；配置读不到／没写 imap.server／URL 形状不认识都返回 null。
 */
export function himalayaImapServer(account = '', file = '') {
  let txt = '';
  try { txt = fs.readFileSync(himalayaConfigPath(file), 'utf8'); } catch { return null; }
  const secs = new Map();
  let cur = '';
  for (const raw of txt.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const h = /^\[\s*accounts\.(.+?)\s*\]$/.exec(line);
    if (h) {
      cur = h[1].trim().replace(/^["']|["']$/g, '');
      if (cur && !secs.has(cur)) secs.set(cur, { default: false, imap: '' });
    }
    const sec = cur && secs.get(cur);
    if (!sec) continue;
    if (/^default\s*=\s*true\b/.test(line)) sec.default = true;
    const m = /^imap\.server\s*=\s*["']([^"']+)["']/.exec(line);
    if (m && !sec.imap) sec.imap = m[1];
  }
  const names = [...secs.keys()];
  const name = secs.has(account) ? account : names.find((n) => secs.get(n).default) || names[0];
  const sec = name ? secs.get(name) : null;
  if (!sec?.imap) return null;
  const u = /^(imaps?):\/\/(?:[^/@]+@)?([^/:]+)(?::(\d+))?/i.exec(sec.imap);
  if (!u) return null;
  const host = u[2].toLowerCase();
  return { account: name, server: sec.imap, host, port: Number(u[3]) || IMAP_PORTS[u[1].toLowerCase()], loopback: LOOPBACK.test(host) };
}

/** TCP 探活：timeout 内能建连＝true（连上立即断开，不发任何数据）；超时/被拒＝false。 */
export function probeTcp(host, port, timeout = 3000) {
  return new Promise((resolve) => {
    let done = false;
    const sock = new net.Socket();
    const fin = (ok) => { if (!done) { done = true; sock.destroy(); resolve(ok); } };
    sock.setTimeout(timeout);
    sock.once('connect', () => fin(true));
    sock.once('timeout', () => fin(false));
    sock.once('error', () => fin(false));
    try { sock.connect(Number(port), host); } catch { fin(false); }
  });
}

/** 按设置的命令行把本地前置服务拉起一次：后台起、不等就绪、不循环重试，起没起来由调用方重探端口判断。 */
export function startBridge(cmd, spawnImpl = spawn) {
  const c = String(cmd || '').trim();
  if (!c) return { ok: false, error: '没有配置本地桥启动命令' };
  try {
    const child = spawnImpl(c, { shell: true, detached: true, stdio: 'ignore', windowsHide: true });
    child.on?.('error', () => { /* 起不来由重新探测如实报 */ });
    child.unref?.();
    return { ok: true, error: '' };
  } catch (e) { return { ok: false, error: String(e?.message || e) }; }
}
