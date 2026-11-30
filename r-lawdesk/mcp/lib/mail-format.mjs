// 回信排版（2026-11-28 真机反馈后）：一封回信＝正文 ＋ 署名（可带律所 logo）＋ 引用的原邮件，同时出纯文本与 HTML 两份。
//
// - 正文按「简单 Markdown」理解：空行分段，`- ` 开头成无序列表，`1. ` 开头成有序列表，**加粗**，# 标题降为加粗段；
//   纯文本那份去掉这些记号，客户在不显示 HTML 的客户端里看到的也是干净的段落。
// - 署名来自设置 → 收件 → 回信署名：姓名、职务、律所、电话、邮箱、地址、补充行、logo（存在本机 HOME 下的一张图）。
//   发信时 logo 作为内嵌图片（cid）随信发出；面板预览用 data: 地址显示。
// - 引用原邮件：「在 某时，某人 写道：」＋原文（最多 3000 字），和常见邮箱的回复格式一致。
// 样式全部写成行内 style（邮箱客户端会丢掉 <style>），只用表格和 div，不引外部资源。

import fs from 'node:fs';
import path from 'node:path';

const FONT = "-apple-system,BlinkMacSystemFont,'PingFang SC','Hiragino Sans GB','Microsoft YaHei','Segoe UI',Arial,sans-serif";
const INK = '#1f2328';
const MUTED = '#57606a';
const LINE = '#d0d7de';
const QUOTE_MAX = 3000;
export const LOGO_TYPES = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif' };

const escHtml = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const inline = (s) => escHtml(s).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
const stripInline = (s) => String(s).replace(/\*\*(.+?)\*\*/g, '$1');

const UL = /^\s*[-*•]\s+/;
const OL = /^\s*\d+[.、)]\s+/;

function blocks(body) {
  return String(body || '').replace(/\r\n?/g, '\n').trim().split(/\n\s*\n/).map((b) => b.split('\n').map((l) => l.trimEnd())).filter((b) => b.some((l) => l.trim()));
}

/** 正文 → HTML 片段（段落、列表、加粗）。 */
export function bodyHtml(body) {
  return blocks(body).map((lines) => {
    if (lines.every((l) => UL.test(l))) return `<ul style="margin:0 0 14px;padding-left:22px">${lines.map((l) => `<li style="margin:2px 0">${inline(l.replace(UL, ''))}</li>`).join('')}</ul>`;
    if (lines.every((l) => OL.test(l))) return `<ol style="margin:0 0 14px;padding-left:22px">${lines.map((l) => `<li style="margin:2px 0">${inline(l.replace(OL, ''))}</li>`).join('')}</ol>`;
    if (lines.length === 1 && /^#{1,6}\s+/.test(lines[0])) return `<p style="margin:0 0 10px;font-weight:600">${inline(lines[0].replace(/^#+\s+/, ''))}</p>`;
    return `<p style="margin:0 0 14px">${lines.map(inline).join('<br>')}</p>`;
  }).join('\n');
}

/** 正文 → 纯文本（去掉 Markdown 记号，列表保留成「· 」与序号）。 */
export function bodyText(body) {
  return blocks(body).map((lines) => lines.map((l) => {
    if (/^#{1,6}\s+/.test(l)) return stripInline(l.replace(/^#+\s+/, ''));
    if (UL.test(l)) return `· ${stripInline(l.replace(UL, ''))}`;
    return stripInline(l);
  }).join('\n')).join('\n\n');
}

/** 设置里的署名 → 规整后的各项（姓名缺省＝默认承办律师）；全空返回 null。 */
export function signatureOf(cfg) {
  const s = cfg?.mail?.signature || {};
  const t = (v) => String(v || '').trim();
  const sig = {
    name: t(s.name) || t(cfg?.default_lawyer), title: t(s.title), firm: t(s.firm), phone: t(s.phone), email: t(s.email), address: t(s.address),
    extra: String(s.extra || '').split(/\r?\n/).map((x) => x.trim()).filter(Boolean).slice(0, 5),
    logo: t(s.logo) && fs.existsSync(t(s.logo)) ? t(s.logo) : '',
  };
  return sig.name || sig.firm || sig.phone || sig.email || sig.address || sig.extra.length || sig.logo ? sig : null;
}

/** 署名纯文本（以「-- 」分隔行开头，邮箱客户端据此识别签名块）。 */
export function signatureText(sig) {
  if (!sig) return '';
  const contact = [sig.phone && `电话：${sig.phone}`, sig.email && `邮箱：${sig.email}`].filter(Boolean).join('　');
  return ['-- ', [sig.name, sig.title].filter(Boolean).join(' '), sig.firm, contact, sig.address && `地址：${sig.address}`, ...sig.extra].filter(Boolean).join('\n');
}

/** 署名 HTML：左 logo、右文字；logoSrc＝cid:… 或 data:…（面板预览）。 */
export function signatureHtml(sig, logoSrc = '') {
  if (!sig) return '';
  const small = `font-size:12.5px;color:${MUTED};line-height:1.6`;
  const contact = [sig.phone && `电话 ${escHtml(sig.phone)}`, sig.email && `<a href="mailto:${escHtml(sig.email)}" style="color:${MUTED};text-decoration:none">${escHtml(sig.email)}</a>`].filter(Boolean).join('&nbsp;&nbsp;·&nbsp;&nbsp;');
  const text = [
    sig.name || sig.title ? `<div style="font-size:14px;font-weight:600;color:${INK};line-height:1.6">${escHtml(sig.name)}${sig.title ? `<span style="font-weight:400;color:${MUTED};margin-left:6px">${escHtml(sig.title)}</span>` : ''}</div>` : '',
    sig.firm ? `<div style="font-size:13px;color:${INK};line-height:1.6">${escHtml(sig.firm)}</div>` : '',
    contact ? `<div style="${small}">${contact}</div>` : '',
    sig.address ? `<div style="${small}">${escHtml(sig.address)}</div>` : '',
    ...sig.extra.map((x) => `<div style="${small}">${escHtml(x)}</div>`),
  ].filter(Boolean).join('');
  const logo = logoSrc ? `<td style="padding:0 16px 0 0;vertical-align:middle"><img src="${escHtml(logoSrc)}" alt="${escHtml(sig.firm || 'logo')}" style="display:block;max-height:52px;max-width:160px;border:0"></td>` : '';
  return `<table cellpadding="0" cellspacing="0" border="0" style="margin-top:28px;border-collapse:collapse"><tr>${logo}<td style="vertical-align:middle;${logo ? `border-left:2px solid ${LINE};padding-left:16px` : `border-top:1px solid ${LINE};padding-top:12px`}">${text}</td></tr></table>`;
}

/** logo 图片：{data, type, name}；没有或读不到返回 null。 */
export function logoPart(sig) {
  if (!sig?.logo) return null;
  const type = LOGO_TYPES[path.extname(sig.logo).toLowerCase()];
  if (!type) return null;
  try { return { data: fs.readFileSync(sig.logo), type, name: `logo${path.extname(sig.logo).toLowerCase()}` }; } catch { return null; }
}

/** 原邮件正文：收件箱 body.md 去掉工作台加的头部（--- 之前）。 */
export function originalText(bodyMd) {
  const s = String(bodyMd || '');
  const i = s.indexOf('\n---\n');
  const t = (i >= 0 ? s.slice(i + 5) : s).trim();
  return t.length > QUOTE_MAX ? `${t.slice(0, QUOTE_MAX)}\n……` : t;
}

const fmtWhen = (d) => {
  const t = Date.parse(d);
  if (!t) return '';
  const x = new Date(t);
  const p = (n) => String(n).padStart(2, '0');
  return `${x.getFullYear()}年${x.getMonth() + 1}月${x.getDate()}日 ${p(x.getHours())}:${p(x.getMinutes())}`;
};

/** 引用头：「在 2026年11月28日 16:20，王经理 <wang@x> 写道：」 */
export function quoteHead(meta) {
  const who = meta?.from ? (meta.from.name ? `${meta.from.name} <${meta.from.email}>` : meta.from.email) : '';
  const when = fmtWhen(meta?.date || meta?.received_at);
  return `在 ${when ? `${when}，` : ''}${who || '对方'} 写道：`;
}

/**
 * 组整封回信的两份内容。
 *   body：用户定稿的正文；sig：signatureOf() 的结果或 null；quote：{meta, text} 或 null；logoSrc：署名里 logo 的地址。
 */
export function composeReply({ body, sig = null, quote = null, logoSrc = '' }) {
  const text = [
    bodyText(body),
    sig ? signatureText(sig) : '',
    quote?.text ? `${quoteHead(quote.meta)}\n${quote.text.split('\n').map((l) => `> ${l}`).join('\n')}` : '',
  ].filter(Boolean).join('\n\n');
  const q = quote?.text
    ? `<div style="margin-top:28px;font-size:12.5px;color:${MUTED}">${escHtml(quoteHead(quote.meta))}</div>
<blockquote style="margin:6px 0 0;padding:2px 0 2px 12px;border-left:3px solid ${LINE};color:${MUTED};font-size:13px;line-height:1.7">${escHtml(quote.text).replace(/\n/g, '<br>')}</blockquote>`
    : '';
  const html = `<!doctype html><html><head><meta charset="utf-8"></head><body style="margin:0;padding:0">
<div style="font-family:${FONT};font-size:14px;line-height:1.8;color:${INK};max-width:680px;padding:4px 2px">
${bodyHtml(body)}
${sig ? signatureHtml(sig, logoSrc) : ''}
${q}
</div></body></html>`;
  return { text, html };
}

/** 回信正文开头没有称呼的，补「您好：」（用户 2026-11-28 定：不知道怎么称呼就直接写「您好」）。 */
export function ensureGreeting(body) {
  const b = String(body || '').trim();
  if (!b) return b;
  const first = b.split('\n')[0];
  if (/(您好|你好|尊敬的|^Dear\b|^Hi\b|^Hello\b)/i.test(first)) return b;
  return `您好：\n\n${b}`;
}
