// 本机试跑飞书 12368 渠道（不经 ZCode）：读你本机的工作台设置与短信转发机器人的 feishu_bot.json。
// 用法：
//   node scripts/feishu-try.mjs --dry    只看：凭证能不能读、群 id 是哪个、最近 24 小时消息里认出了哪些 12368 短信，不处理
//   node scripts/feishu-try.mjs          真处理：认出的 12368 短信走 court_fetch（下载到中转站，唯一命中项目即归位），条目进收件箱
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'r-lawdesk');
const lib = (f) => import(pathToFileURL(path.join(ROOT, 'mcp', 'lib', f)).href);
const feishu = await lib('feishu.mjs');
const { getConfig } = await lib('store.mjs');

const f = getConfig().feishu; // 脱敏视图，只用来显示；真正取凭证由 feishu.mjs 自己读库内原始视图
console.log(`凭证：${f.app_id && f.app_secret_set ? `设置里的 App ID ${f.app_id}` : f.config_path ? `凭证文件 ${f.config_path}` : '（未配置——在设置 → 收件里填 App ID 和 App Secret）'}；群 id：${f.chat_id || '（未填；文件模式用 group_12368）'}；启用：${f.enabled}`);
const r = await feishu.feishuFetch({ minutes: 1440 }); // 不传 cfg：getConfig() 不带 Secret
console.log(`拉取：${r.status}${r.errors.length ? `（${r.errors.join('；')}）` : ''}`);
console.log(`消息 ${r.items.length} 条，其中认出 12368 短信 ${r.items.filter((x) => x.court).length} 条：`);
for (const it of r.items) {
  const tag = it.court ? '【12368】' : '  忽略 ';
  console.log(`${tag} ${new Date(it.create_time || 0).toISOString().slice(5, 16)} ${it.message_id.slice(0, 18)}…`);
  if (it.court) console.log(`        正文 ${it.court.body.length} 字：${it.court.body.replace(/\s+/g, ' ').slice(0, 120)}`);
}
if (process.argv.includes('--dry')) process.exit(0);
if (r.status !== 'ok') process.exit(1);
const { feishuInbox } = await lib('inbox.mjs');
const { courtFetch } = await lib('court.mjs');
const ir = await feishuInbox({ seenSet: new Set(), courtImpl: courtFetch });
console.log(`\n处理：${ir.status}；认出 ${ir.added.length} 条进收件箱，忽略 ${ir.ignored} 条${ir.errors.length ? `；错误：${ir.errors.join('；')}` : ''}`);
for (const a of ir.added) console.log(`  ${a.id} ${a.status}：${JSON.stringify(a.court)}`);
