// 归集 UI 自查（v0.4.10 批量单一去向 + 分类配色）：起 preview → playwright 走关键交互并截图断言。
// 交互模型：勾选（行点/全选/目录整夹/折叠）→ 底部「归集到」操作条（建议预填，手选后不打扰）→ 移动归集。
// 用法：node tools/verify-intake-ui.mjs [截图目录]（默认 zcode-plugin/.shots-intake）
import { spawn, execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const shots = process.argv[2] || path.join(root, '.shots-intake');
fs.rmSync(shots, { recursive: true, force: true });
fs.mkdirSync(shots, { recursive: true });
const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require('playwright')); }
catch {
  const g = execSync('npm root -g', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  ({ chromium } = require(path.join(g, 'playwright')));
}

const port = Number(process.env.PORT || 8391);
const preview = spawn(process.execPath, [path.join(root, 'scripts', 'preview.mjs')], {
  env: { ...process.env, PORT: String(port) }, stdio: ['ignore', 'pipe', 'inherit'],
});
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
for (let i = 0; i < 100; i++) {
  if (preview.stdout.read()?.includes?.('预览：')) break;
  await wait(200);
  if (i === 99) { preview.kill(); throw new Error('preview 启动超时'); }
}

let browser;
try { browser = await chromium.launch(); }
catch {
  for (const channel of ['msedge', 'chrome']) { try { browser = await chromium.launch({ channel }); break; } catch { } }
  if (!browser) throw new Error('无可用浏览器：npx playwright install chromium 或安装 Edge/Chrome');
}
let failures = 0;
const ok = (name, cond) => { console.log(`${cond ? '✓' : '✗'} ${name}`); if (!cond) failures++; };

async function openPanel(theme) {
  const page = await browser.newPage({ viewport: { width: 1180, height: 1000 } });
  await page.goto(`http://127.0.0.1:${port}/${theme === 'dark' ? '?theme=dark' : ''}`);
  let frame;
  for (let i = 0; i < 60; i++) { frame = page.frames().find((x) => x.url().includes('board.html')); if (frame) break; await wait(200); }
  if (!frame) throw new Error('board frame 未出现');
  await frame.locator('.seg').first().waitFor({ timeout: 20000 });
  await frame.locator('.item').first().waitFor({ timeout: 20000 }); // 等 main() 完成（首屏项目卡）
  await frame.locator('button[data-tab="intake"]').click();
  await frame.locator('.ftree').waitFor({ timeout: 20000 });
  await wait(300);
  return { page, frame };
}
const shot = async (frame, n) => frame.locator('#view').screenshot({ path: path.join(shots, `${n}.png`) });

try {
  // ---------- 亮色主流程（诉讼） ----------
  const { page, frame } = await openPanel('light');
  const rows = frame.locator('.frow2');
  ok('条目全部展开（1 目录 + 4 文件 + 目录内 2 文件）', await rows.count() === 7);
  ok('树导线渲染（子层条目含 .tl）', (await frame.locator('.frow2 .tl').count()) === 2);
  ok('功能区 tab：文件归集选中为陶土底', await frame.locator('#tabs button[data-tab="intake"]').evaluate((el) => getComputedStyle(el).backgroundColor === 'rgb(198, 97, 63)'));
  ok('功能区 tab：待归集总数徽标（琥珀）', (await frame.locator('#tabs button[data-tab="intake"] .n').count()) === 1);
  const dotColors = await frame.locator('.seg.cats > button[data-v]').evaluateAll((els) =>
    els.map((el) => getComputedStyle(el, '::before').backgroundColor));
  ok('四类分类色点四色互异', new Set(dotColors).size === 4 && dotColors.every(Boolean));
  await shot(frame, '01-light-default');

  // 默认勾选传票 → 操作条自动预填（项目 + 去向），按钮就绪
  ok('默认勾选：猜到项目的传票 1 个', await frame.locator('.frow2.on').count() === 1);
  const tproj = frame.locator('select[data-act="ic-tproj"]');
  const tdest = frame.locator('select[data-act="ic-tdest"]');
  ok('操作条项目已预填', !!(await tproj.inputValue()));
  ok('操作条去向已预填（07_法院文件/程序性文件）', (await tdest.inputValue()) === '07_法院文件/程序性文件');
  const collectBtn = frame.locator('button[data-act="ic-collect"]');
  ok('归集按钮就绪并显示件数（1）', (await collectBtn.isEnabled()) && (await collectBtn.textContent()).includes('（1）'));

  // 点行勾选 IMG → 件数 2（选中文件的建议项目仍唯一 → 预填保持）
  await frame.locator('.frow2', { hasText: 'IMG_2031.jpg' }).locator('.fname').click();
  await wait(200);
  ok('点行勾选后件数 2', (await collectBtn.textContent()).includes('（2）'));
  await shot(frame, '02-light-collectbar');

  // 全选：顶层全勾、目录子项置灰随文件夹、真实计数 5
  await frame.locator('#ic-all').check();
  await wait(300);
  ok('全选后目录子项置灰（随文件夹）', await frame.locator('.frow2.dim').count() === 2);
  ok('已选计数 = 目录覆盖后的真实条目数 5', (await frame.locator('.ft-head b').first().textContent()) === '5');
  await shot(frame, '03-light-selectall');

  // 取消全选 → 按钮Disabled；勾目录 → 整夹 1 项；折叠 → 7→5
  await frame.locator('#ic-all').uncheck();
  await wait(200);
  ok('清空后归集按钮禁用', !(await collectBtn.isEnabled()));
  await frame.locator('.frow2.dir').first().locator('.fname').click();
  await wait(200);
  ok('勾目录后 picked = 1（整夹）', (await frame.locator('.ft-head b').first().textContent()) === '1');
  ok('全选框呈半选态', await frame.locator('#ic-all').evaluate((el) => el.indeterminate));
  await frame.locator('.chev:not(.off)').first().click();
  await wait(200);
  ok('折叠后条目从 7 行变 5 行', await rows.count() === 5);
  await shot(frame, '04-light-collapsed');
  await page.close();

  // ---------- 项目页：分类色条 ----------
  const pp = await browser.newPage({ viewport: { width: 1180, height: 1000 } });
  await pp.goto(`http://127.0.0.1:${port}/`);
  let pframe;
  for (let i = 0; i < 60; i++) { pframe = pp.frames().find((x) => x.url().includes('board.html')); if (pframe) break; await wait(200); }
  await pframe.locator('.item').first().waitFor({ timeout: 20000 });
  ok('项目卡带分类色条（--catc）', (await pframe.locator('.item[style*="--catc"]').count()) >= 5);
  await pframe.locator('#plist').screenshot({ path: path.join(shots, '05-projects-catbar.png') });
  await pp.close();

  // ---------- 暗色 ----------
  const dark = await openPanel('dark');
  await shot(dark.frame, '06-dark-default');
  ok('暗色主题渲染无异常', (await dark.frame.locator('.frow2').count()) === 7);
  await dark.page.close();

  // ---------- 常法：归集到事项 ----------
  const cp = await browser.newPage({ viewport: { width: 1180, height: 1000 } });
  await cp.goto(`http://127.0.0.1:${port}/`);
  let cframe;
  for (let i = 0; i < 60; i++) { cframe = cp.frames().find((x) => x.url().includes('board.html')); if (cframe) break; await wait(200); }
  await cframe.locator('.seg').first().waitFor({ timeout: 20000 });
  await cframe.locator('button[data-tab="intake"]').click();
  await cframe.locator('button[data-act="ic-cat"][data-v="counsel"]').click();
  await cframe.locator('.ftree').waitFor({ timeout: 20000 });
  await wait(400);
  ok('常法中转站 2 个文件', (await cframe.locator('.frow2').count()) === 2);
  const cdest = cframe.locator('select[data-act="ic-tdest"]');
  const cproj = cframe.locator('select[data-act="ic-tproj"]');
  ok('项目已预填（两文件同属一个常法卷）', !!(await cproj.inputValue()));
  ok('建议去向不一致时留空（类目级 vs 事项级）', (await cdest.inputValue()) === '');
  ok('去向下拉按事项 optgroup 分组', (await cframe.locator('select[data-act="ic-tdest"] optgroup').count()) >= 1);
  // 取消「采购合同」勾选 → 只剩补充协议，建议唯一 → 预填直落到事项的 01_客户文件
  await cframe.locator('.frow2', { hasText: '采购合同' }).locator('.fname').click();
  await wait(200);
  const dv = await cdest.inputValue();
  ok(`建议唯一时预填到事项（${dv}）`, /^01_合同审核\/\d{6}_租赁合同审查\/01_客户文件$/.test(dv));
  await shot(cframe, '07-counsel-matter');
  await cp.close();
} finally {
  await browser.close();
  preview.kill();
}
console.log(failures ? `\n${failures} 项断言失败；截图在 ${shots}` : `\n全部通过；截图在 ${shots}`);
process.exit(failures ? 1 : 0);
