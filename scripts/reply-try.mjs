// 本机试发回信（不经 ZCode）：验证本机 himalaya 的发信写法（2.x 走 stdin、3.x 传 .eml 路径）。
// 用法：
//   node scripts/reply-try.mjs           只组信不发：显示发件账号、himalaya 版本、将要执行的命令，把测试邮件存成 .eml 供查看
//   node scripts/reply-try.mjs --send    真发一封测试邮件——**只发给你自己的邮箱**（发件人＝收件人），带一个小附件，主题「律所工作台回信测试」
// 发完到邮箱里看：收到没有、中文主题与附件名是否正常、已发送文件夹里有没有留底（没有的话回信只在事项目录存档）。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'r-lawdesk');
const lib = (f) => import(pathToFileURL(path.join(ROOT, 'mcp', 'lib', f)).href);
const mail = await lib('mail.mjs');
const { senderAccount } = await lib('reply.mjs');
const { getConfig } = await lib('store.mjs');

const bin = mail.himalayaBin();
const me = senderAccount();
console.log(`himalaya：${bin || '没找到'}`);
console.log(`发件账号：${me ? `${me.name}（${me.email}）` : '找不到（himalaya 配置里没有默认账号）'}`);
if (!bin || !me?.email) process.exit(1);
const major = await mail.himalayaMajor(bin);
const account = getConfig().mail.account || '';
console.log(`版本：${major}.x → 发信写法：${major >= 3 ? `himalaya ${account ? `-a ${account} ` : ''}message send <文件.eml>` : `himalaya ${account ? `-a ${account} ` : ''}message send（原始邮件经 stdin）`}`);

const { raw } = mail.buildReply({
  from: { name: '律所工作台', email: me.email }, to: [{ name: '', email: me.email }],
  subject: '律所工作台回信测试（可删除）',
  body: `这是律所工作台「定稿回信」的发信测试，发件人与收件人都是你自己。\n发送时间：${new Date().toLocaleString('zh-CN')}\n收到即说明发信通路正常；请顺便看看附件名「测试附件（定稿）.txt」是否显示正常。`,
  attachments: [{ name: '测试附件（定稿）.txt', data: Buffer.from('附件内容：测试。\n') }],
});
const file = path.join(os.tmpdir(), 'lawdesk-reply-test.eml');
fs.writeFileSync(file, raw);
console.log(`测试邮件已组好：${file}（${raw.length} 字节）`);

if (!process.argv.includes('--send')) {
  console.log('\n没有发送。确认无误后加 --send 真发（只发给你自己）。');
  process.exit(0);
}
const r = await mail.sendRaw(raw, { bin, account });
console.log(r.ok ? `\n已发出 → ${me.email}。去邮箱查收，并看「已发送」里有没有留底。` : `\n发送失败：${r.error}`);
process.exit(r.ok ? 0 : 1);
