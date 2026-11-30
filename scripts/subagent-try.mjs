// 排查「首轮初稿会话里派发子代理报 Provider Registry 错误」（2026-11-28 真机首跑发现，沙箱没有 ZCode 命令行，复现不了）。
// 做法：用和首轮初稿完全相同的方式（headless.mjs 的 startHeadless）起几轮最小的无头会话，每轮只做一件事——
// 派发插件自带的 legal-research 子代理、让它回一句 ok，把成功与否和完整报错原文写进 result.txt。
// 每轮换一种环境变量组合，对照看是哪一项导致子代理起不来：
//   A  与首轮初稿相同（内置 provider 配置 + 个人 provider 配置副本 + 数据目录）
//   B  不传个人 provider 配置副本（ZCODE_PERSONAL_PROVIDER_CONFIG_FILE）
//   C  不传内置 provider 配置（ZCODE_BUILTIN_PROVIDER_CONFIG_FILE）
// 不带 LAWDESK_DRAFT，护栏不参与；测试目录在 <工作台数据目录>/subagent-test/ 下，不碰案件库。
// 用法：node scripts/subagent-try.mjs          只跑 A（约 1–3 分钟）
//       node scripts/subagent-try.mjs --all    A、B、C 三轮依次跑
// 跑完把整段输出发给开发者。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'r-lawdesk');
const lib = (f) => import(pathToFileURL(path.join(ROOT, 'mcp', 'lib', f)).href);
const { HOME, nowIso } = await lib('store.mjs');
const { startHeadless, pidAlive, findCli } = await lib('headless.mjs');

const cli = findCli();
if (cli.error) { console.log(cli.error); process.exit(1); }
console.log(`ZCode 命令行：${cli.cjs}`);

const VARIANTS = {
  A: { label: '与首轮初稿相同', omit: [] },
  B: { label: '不传个人 provider 配置副本', omit: ['ZCODE_PERSONAL_PROVIDER_CONFIG_FILE'] },
  C: { label: '不传内置 provider 配置', omit: ['ZCODE_BUILTIN_PROVIDER_CONFIG_FILE'] },
};
const run = process.argv.includes('--all') ? ['A', 'B', 'C'] : ['A'];
const PAT = /provider|registry|subagent|sub-agent|agent|error|错误|失败/i;

const prompt = [
  '这是律所工作台对无头会话派发子代理的自动排查（不是真实任务）。只做下面一件事，不要询问、不要做别的：',
  '1. 用你派发子代理的工具（Task / Agent / 子代理等，以你实际有的为准）派发 legal-research 子代理，任务是「只回复 ok 两个字母，不要检索」。',
  '2. 在当前目录写 result.txt：第一行写「成功」或「失败」；接着写你用的工具名和参数；失败的话把报错原文完整贴上（不要概括）；最后列出你能看到的可派发子代理名单。',
  '写完就结束。',
].join('\n');

for (const v of run) {
  const { label, omit } = VARIANTS[v];
  const dir = path.join(HOME, 'subagent-test', `${nowIso().replace(/[:.]/g, '-')}-${v}`);
  fs.mkdirSync(dir, { recursive: true });
  const logName = 'subagent-test.log';
  let offset = 0;
  try { offset = fs.statSync(path.join(HOME, logName)).size; } catch { /* */ }
  console.log(`\n===== ${v}：${label} =====`);
  const r = startHeadless({ prompt, cwd: dir, logName, omitEnv: omit }, { cli });
  if (!r.ok) { console.log(r.error); continue; }
  console.log(`pid ${r.pid}，目录 ${dir}，等待结束…`);
  const t0 = Date.now();
  while (pidAlive(r.pid) && Date.now() - t0 < 10 * 60000) {
    await new Promise((res) => setTimeout(res, 4000));
    process.stdout.write('.');
  }
  console.log(pidAlive(r.pid) ? '\n（10 分钟还没结束，先看已有输出）' : '');
  try { console.log(`result.txt：\n${fs.readFileSync(path.join(dir, 'result.txt'), 'utf8').trim()}`); } catch { console.log('（会话没写 result.txt）'); }
  let seg = '';
  try { seg = fs.readFileSync(r.log).subarray(offset).toString('utf8'); } catch { /* */ }
  const hits = seg.split(/\r?\n/).filter((l) => PAT.test(l)).map((l) => (l.length > 600 ? `${l.slice(0, 600)}…` : l));
  console.log(`日志里相关的行（${hits.length}）：`);
  console.log(hits.slice(-40).join('\n') || '（无）');
}
console.log(`\n完整日志：${path.join(HOME, 'subagent-test.log')}。把以上输出发给开发者即可。`);
