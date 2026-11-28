// 本机试跑法院送达（不经 ZCode）：读你本机的工作台配置与案件库。
// 用法：
//   node scripts/court-try.mjs --dry [--last4 1234] "短信全文"   只解析、匹配项目、取文书清单，不下载不归集
//   node scripts/court-try.mjs [--last4 1234] "短信全文"         真处理：下载到诉讼中转站，唯一命中则归入项目
//   node scripts/court-try.mjs --ocr "某份.pdf"                  只试 MinerU 识别：列出本机 mineru / mineru-open-api 与云端授权，识别前两页，显示读到的开庭时间
// --last4 只用于本次核验，不保存；长期默认值请在 ZCode 里让 AI 调 lawdesk_settings 设置 court_verify。
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'r-lawdesk');
const { courtFetch } = await import(pathToFileURL(path.join(ROOT, 'mcp', 'lib', 'court.mjs')).href);

const argv = process.argv.slice(2);
if (argv[0] === '--ocr') {
  const { ocrTools, ocrPdf } = await import(pathToFileURL(path.join(ROOT, 'mcp', 'lib', 'ocr.mjs')).href);
  const { pdfText, hearingOf } = await import(pathToFileURL(path.join(ROOT, 'mcp', 'lib', 'court.mjs')).href);
  const file = argv.slice(1).join(' ').trim();
  const t = await ocrTools();
  console.log('MinerU：', JSON.stringify(t, null, 2));
  const pt = pdfText(file);
  console.log(`pdftotext：${pt.ran ? `读出 ${pt.text.replace(/\s+/g, '').length} 个字` : '没跑起来'}`);
  const started = Date.now();
  const o = await ocrPdf(file, { pages: 2 });
  console.log(`OCR：${o.engine || '失败'}（${((Date.now() - started) / 1000).toFixed(1)} 秒）${o.error ? ` ${o.error}` : ''}`);
  if (o.text) console.log(`--- 前 400 字 ---\n${o.text.slice(0, 400)}\n---`);
  console.log('开庭时间：', JSON.stringify(hearingOf(o.text || pt.text)));
  process.exit(0);
}
const flag = (k) => { const i = argv.indexOf(k); if (i < 0) return false; argv.splice(i, 1); return true; };
const opt = (k) => { const i = argv.indexOf(k); if (i < 0) return undefined; const v = argv[i + 1]; argv.splice(i, 2); return v; };
const dry = flag('--dry');
const force = flag('--force');
const last4 = opt('--last4');
const text = argv.join(' ').trim();
if (!text) {
  console.error('用法：node scripts/court-try.mjs [--dry] [--last4 1234] [--force] "短信全文"');
  process.exit(2);
}
const r = await courtFetch({ text, dry_run: dry, force, ...(last4 ? { verify_last4: last4 } : {}) });
console.log(JSON.stringify(r, null, 2));
