// 本机试跑邮件收件（不经 ZCode）：读你本机的工作台配置与 himalaya 账号。
// 用法：
//   node scripts/mail-try.mjs --dry      只看：himalaya 版本、最新几封的信封、把最新一封解析一遍（主题/发件人/附件名/正文开头），什么都不保存
//   node scripts/mail-try.mjs            真收：新邮件进工作台收件箱（法院送达短信会真的去下载归集），打印结果
// 两种都不改邮件的已读标记、不发信。
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'r-lawdesk');
const lib = (f) => import(pathToFileURL(path.join(ROOT, 'mcp', 'lib', f)).href);
const mail = await lib('mail.mjs');
const { getConfig } = await lib('store.mjs');

const cfg = getConfig().mail;
const bin = mail.himalayaBin();
console.log(`himalaya：${bin || '没找到'}；账号：${cfg.account || '（默认账号）'}；文件夹：${cfg.mailbox}`);
if (!bin) process.exit(1);
console.log(`版本：${await mail.himalayaMajor(bin)}.x`);

if (process.argv.includes('--dry')) {
  const ls = await mail.listEnvelopes({ bin, account: cfg.account, mailbox: cfg.mailbox, pageSize: 5 });
  if (!ls.ok) { console.log(ls.error); process.exit(1); }
  for (const e of ls.envelopes) console.log(`  [${e.id}] ${e.date}  ${e.from.name || e.from.email}：${e.subject}${e.has_attachment ? ' 📎' : ''}${e.seen ? '' : ' （未读）'}`);
  const top = ls.envelopes[0];
  if (top) {
    const r = await mail.readRaw(top.id, { bin, account: cfg.account, mailbox: cfg.mailbox });
    if (!r.ok) { console.log(r.error); process.exit(1); }
    const m = mail.parseMail(r.raw);
    console.log(`\n最新一封解析：\n  主题：${m.subject}\n  发件人：${m.from.map((a) => `${a.name} <${a.email}>`).join('，')}\n  附件：${m.attachments.map((a) => `${a.filename}（${a.data.length} 字节）`).join('，') || '无'}\n  正文开头：${m.text.slice(0, 200).replace(/\s+/g, ' ')}`);
    const after = await mail.listEnvelopes({ bin, account: cfg.account, mailbox: cfg.mailbox, pageSize: 5 });
    const again = after.envelopes.find((e) => e.id === top.id);
    console.log(`  读完后已读标记：${top.seen ? '本来就已读' : again?.seen ? '⚠ 被标成已读了（请告诉开发者）' : '没变（仍未读）'}`);
  }
  process.exit(0);
}

const { mailFetch } = await lib('inbox.mjs');
const r = await mailFetch({});
console.log(JSON.stringify({ ...r, added: r.added.map((m) => ({ id: m.id, kind: m.kind, status: m.status, subject: m.subject, from: m.from?.email, attachments: m.attachments, suggest: m.suggest?.project_name || '' })) }, null, 2));
