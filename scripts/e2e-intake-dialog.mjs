#!/usr/bin/env node
// 归集去向弹窗 e2e（插件 0.4.11）：在 preview 演示环境（临时案件库，含常法单位+事项+建议命中文件）里
// 驱动真实面板 bundle，验证傻瓜式归集的完整链路：
//   ① 公共中转站（顾问）勾文件 → 「归集到…」弹窗：按单位分组的事项清单、预选建议事项、搜索过滤；
//   ② 「新建事项」→ 建事项并归集 → 文件真的落进 新事项/01_客户文件；
//   ③ 撤销批次 → 文件回到中转站；④ 诉讼类：弹窗按项目分组列目录，无「新建事项」；
//   ⑤ 0.4.50：零事项项目也出现在去向第一步（带「未建事项」徽标）+ 二级页空态引导新建 +
//     事项分节（近期优先、按类别）+ 列表高度固定 + 批次文件名可点直达（ib-go）。
// 用法：node scripts/e2e-intake-dialog.mjs [截图目录]
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const shots = process.argv[2] ? path.resolve(process.argv[2]) : '';
if (shots) fs.mkdirSync(shots, { recursive: true });

let chromium;
try { ({ chromium } = require('playwright')); } catch {
  const g = require('child_process').execSync('npm root -g').toString().trim();
  ({ chromium } = require(path.join(g, 'playwright')));
}

// 1) 起 preview（演示数据：常法单位「某某集团有限公司」+ 事项「租赁合同审查」+ 两份顾问待归文件）
const e2ePort = Number(process.env.E2E_PORT || 8399); // 并行跑多套 e2e 时各给一个端口
const preview = spawn(process.execPath, [path.join(root, 'scripts', 'preview.mjs')], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, PORT: String(e2ePort) } });
let buf = '';
preview.stdout.on('data', (d) => { buf += d; });
const t0 = Date.now();
while (!new RegExp(`127\\.0\\.0\\.1:${e2ePort}`).test(buf) && Date.now() - t0 < 20000) await new Promise((r) => setTimeout(r, 200));
if (!new RegExp(`127\\.0\\.0\\.1:${e2ePort}`).test(buf)) { preview.kill(); throw new Error('preview 没起来：' + buf.slice(0, 400)); }

// 全局 playwright 想要的浏览器版本可能没下载：兜底用本机 ms-playwright 里已有的 chromium，再不行用 Edge（与 e2e-pro 同款）
function chromiumExecutable() {
  const base = path.join(os.homedir(), 'AppData', 'Local', 'ms-playwright');
  try {
    const cands = fs.readdirSync(base).filter((d) => /^chromium-\d+$/.test(d)).sort()
      .flatMap((d) => [path.join(base, d, 'chrome-win64', 'chrome.exe'), path.join(base, d, 'chrome-win', 'chrome.exe')]);
    for (const c of cands) if (fs.existsSync(c)) return c;
  } catch { /* */ }
  for (const c of ['C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe']) if (fs.existsSync(c)) return c;
  return undefined;
}
let browser;
let frame; // catch 里也要用（失败诊断）
try {
  browser = await chromium.launch();
} catch {
  const exe = chromiumExecutable();
  if (!exe) throw new Error('找不到可用的 Chromium/Edge，先 npx playwright install chromium');
  browser = await chromium.launch({ executablePath: exe });
}
try {
  const page = await browser.newPage({ viewport: { width: 1180, height: 900 } });
  await page.goto(`http://127.0.0.1:${e2ePort}/`);
  frame = page.frame({ url: /board\.html/ }) || (await (await page.waitForSelector('#panel')).contentFrame());
  // v0.5：看板首页 → 点「顾问」分类 → 分类页「文件归集」页签（归集挂在分类下）
  await frame.waitForSelector('.rail-btn[data-cat="counsel"]', { timeout: 15000 });
  await frame.click('.rail-btn[data-cat="counsel"]');
  await frame.waitForSelector('.cat-tabs button[data-v="intake"]', { timeout: 10000 });
  await frame.click('.cat-tabs button[data-v="intake"]');
  await frame.waitForSelector('#view .collect-bar [data-act="ic-collect"]', { timeout: 10000 });
  await frame.waitForFunction(() => document.querySelectorAll('#view .frow2.on').length >= 1, null, { timeout: 10000 });
  const picked = await frame.$$eval('#view .frow2.on', (e) => e.length);
  if (shots) await page.screenshot({ path: path.join(shots, 'intake-counsel.png') });

  // ⓪ 点文件名 → 预览弹窗（只读；预览环境无 helper 字节流，验证弹窗承载与「打开所在文件夹」入口）
  await frame.click('#view .fname[data-act="pv"]');
  await frame.waitForSelector('#modal-root .modal-card', { timeout: 5000 });
  assert.match(await frame.$eval('#modal-root .modal-head b', (e) => e.textContent), /\.\w+$/, '预览弹窗标题为文件名');
  assert.ok(await frame.$eval('#modal-root .modal-foot', (e) => /打开所在文件夹/.test(e.textContent)), '预览弹窗有「打开所在文件夹」');
  assert.ok(await frame.$eval('#modal-root .modal-foot', (e) => /只读预览/.test(e.textContent)), '预览弹窗标注只读');
  // pdf iframe 会吃掉键盘焦点（Esc 到不了面板文档）——用 ✕ 关（真机还有遮罩点击兜底）
  await frame.click('#modal-root .modal-head [data-act="modal-close"]');
  await frame.waitForFunction(() => !document.querySelector('#modal-root .modal-overlay'), null, { timeout: 3000 });

  // ① 弹窗：两步式（0.4.26 起对齐顾问台）——第一步单位行，点进第二步该单位事项行；
  //    两份文件建议不同（关键词 vs 事项）→ 不预选，人来点
  await frame.click('#view .collect-bar [data-act="ic-collect"]');
  await frame.waitForSelector('#modal-root .dest-list', { timeout: 5000 });
  const orgRows = await frame.$$eval('#modal-root .dest-row.org', (e) => e.map((x) => x.textContent.trim()));
  assert.ok(orgRows.some((r) => /某某集团/.test(r) && /事项/.test(r)), '第一步＝顾问单位行（带事项数）：' + orgRows.join(' | '));
  assert.equal((await frame.$$('#modal-root .dest-row.on')).length, 0, '建议不一致 → 不预选');
  // 第一步搜索过滤单位名
  await frame.fill('#cd-q', '不存在的事');
  await frame.waitForFunction(() => document.querySelectorAll('#modal-root .dest-row').length === 0, null, { timeout: 3000 });
  await frame.fill('#cd-q', '集团');
  await frame.waitForFunction(() => document.querySelectorAll('#modal-root .dest-row.org').length > 0, null, { timeout: 3000 });
  // 点单位 → 第二步：该单位事项行 + 返回
  await frame.click('#modal-root .dest-row.org');
  await frame.waitForSelector('#modal-root .dest-row[data-act="cd-row"]', { timeout: 3000 });
  const rows = await frame.$$eval('#modal-root .dest-row[data-act="cd-row"]', (e) => e.map((x) => x.textContent.trim()));
  assert.ok(rows.some((r) => /租赁合同审查/.test(r) && /合同审核/.test(r)), '第二步＝该单位事项行（名称+类别）：' + rows.join(' | '));
  assert.ok(await frame.$eval('#modal-root .modal-card', (e) => /重新选单位/.test(e.textContent)), '第二步有「重新选单位」');
  assert.ok(await frame.$eval('#modal-root .modal-card', (e) => /新建事项/.test(e.textContent)), '常法弹窗有「新建事项」');
  // 第二步搜索过滤事项名
  await frame.fill('#cd-q', '不存在的事');
  await frame.waitForFunction(() => document.querySelectorAll('#modal-root .dest-row[data-act="cd-row"]').length === 0, null, { timeout: 3000 });
  await frame.fill('#cd-q', '租赁');
  await frame.waitForFunction(() => document.querySelectorAll('#modal-root .dest-row[data-act="cd-row"]').length > 0, null, { timeout: 3000 });
  if (shots) await page.screenshot({ path: path.join(shots, 'intake-dialog.png') });
  await frame.click('#modal-root .modal-head [data-act="modal-close"]');
  await frame.waitForFunction(() => !document.querySelector('#modal-root .modal-overlay'), null, { timeout: 3000 });

  // ①′ 只勾「文件名含事项名」那份 → 建议唯一 → 预选该事项
  await frame.click('#view .chk:has(#ic-all) input'); // 取消全选清空勾选
  await frame.waitForFunction(() => document.querySelectorAll('#view .frow2.on').length === 0, null, { timeout: 3000 });
  await frame.click('#view .frow2:has-text("租赁合同审查") input[type=checkbox]');
  await frame.waitForFunction(() => document.querySelectorAll('#view .frow2.on').length === 1, null, { timeout: 3000 });
  await frame.click('#view .collect-bar [data-act="ic-collect"]');
  await frame.waitForSelector('#modal-root .dest-list', { timeout: 5000 });
  const pre = await frame.$eval('#modal-root .dest-row.on', (e) => e.textContent.trim()).catch(() => null);
  assert.match(pre || '', /租赁合同审查/, '建议唯一 → 预选该事项');
  await frame.click('#modal-root .modal-head [data-act="modal-close"]');
  await frame.waitForFunction(() => !document.querySelector('#modal-root .modal-overlay'), null, { timeout: 3000 });

  // ② 新建事项并归集：换成只勾「采购合同」那份（它的建议只是类目关键词，走新建事项才落到事项层）
  await frame.click('#view .frow2:has-text("租赁合同审查") input[type=checkbox]'); // 取消上一段勾的那份
  await frame.waitForFunction(() => document.querySelectorAll('#view .frow2.on').length === 0, null, { timeout: 3000 });
  await frame.click('#view .frow2:has-text("采购合同") input[type=checkbox]');
  await frame.waitForFunction(() => document.querySelectorAll('#view .frow2.on').length === 1, null, { timeout: 3000 });
  await frame.click('#view .collect-bar [data-act="ic-collect"]');
  await frame.waitForSelector('#modal-root .cd-seg', { timeout: 5000 });
  await frame.click('#modal-root [data-act="cd-seg"][data-v="new"]');
  await frame.fill('#cd-nm-name', '采购合同审查');
  await frame.click('#modal-root [data-act="cd-run"]');
  await frame.waitForFunction(() => !document.querySelector('#modal-root .modal-overlay'), null, { timeout: 10000 });
  await frame.waitForTimeout(800); // 等归集请求完成、中转站重扫（落位以磁盘核验为准）
  // 演示库在临时目录：从 preview 输出里抓路径去核对文件落位
  const tmpDir = (buf.match(/演示数据：(.+)/) || [])[1];
  if (tmpDir) {
    const itemDir = path.join(tmpDir, '律所案件库', '顾问', '某某集团_常法_2026', '01_合同审核');
    const names = fs.readdirSync(itemDir);
    const newItem = names.find((n) => /^\d{6}_采购合同审查$/.test(n));
    assert.ok(newItem, '新事项目录已建：' + names.join(','));
    const files = fs.readdirSync(path.join(itemDir, newItem, '01_客户文件'));
    assert.ok(files.some((f) => /采购合同（送审）/.test(f)), '文件进新事项 01_客户文件：' + files.join(','));
    assert.ok(await frame.$('#view .batch [data-act="ib-go"]'), '最近归集的文件名可点直达（ib-go）');
    // ③ 撤销 → 文件回中转站、新事项空目录被清理
    await frame.click('#view .batch [data-act="ic-undo"]').catch(() => {});
    await frame.waitForTimeout(800);
    assert.ok(!fs.existsSync(path.join(itemDir, newItem, '01_客户文件', files[0])), '撤销后文件回中转站');
  }

  // ③′ 回归（0.4.36）：勾选文件后文件树保持滚动位置，不跳回首行
  const counselStaging = tmpDir ? path.join(tmpDir, '律所案件库', '顾问', '12_顾问中转站') : '';
  if (counselStaging) {
    for (let i = 0; i < 30; i++) fs.writeFileSync(path.join(counselStaging, `滚动占位${String(i).padStart(2, '0')}.txt`), 'x');
    await frame.click('#view [data-act="ic-refresh"]');
    await frame.waitForFunction(() => document.querySelectorAll('#view .frow2.file').length >= 30, null, { timeout: 8000 });
    const topBefore = await frame.$eval('#view .ftree', (e) => { e.scrollTop = e.scrollHeight; return e.scrollTop; });
    assert.ok(topBefore > 0, '文件树可滚动');
    await frame.evaluate(() => { // 记录点击时真实滚动位置（playwright 自动滚动到目标行会改变强制置底的值）
      document.addEventListener('change', () => { window.__stChange = document.querySelector('.ftree')?.scrollTop; }, true);
    });
    await frame.click('#view .frow2.file:has-text("滚动占位29") input[type=checkbox]'); // 勾占位文件（重绘触发点）
    await frame.waitForFunction(() => document.querySelectorAll('#view .frow2.on').length >= 1, null, { timeout: 3000 });
    const stAtChange = await frame.evaluate(() => window.__stChange);
    const topAfter = await frame.$eval('#view .ftree', (e) => e.scrollTop);
    assert.ok(Math.abs(topAfter - stAtChange) <= 2, `勾选后滚动位置保持（点击时 ${stAtChange} → 重绘后 ${topAfter}）`);
  }

  // ③″ 回归（0.4.36）：在归集外新建事项后，「归集到…」弹窗立即可选新事项（打开前静默重扫去向）
  await frame.click('.cat-tabs button[data-v="projects"]');
  await frame.waitForSelector('.item:has([data-act="item-new"]) .head[data-act="toggle"]', { timeout: 5000 });
  await frame.click('.item:has([data-act="item-new"]) .head[data-act="toggle"]'); // 展开卡片快捷操作
  await frame.waitForSelector('.item.open [data-act="item-new"]', { timeout: 3000 });
  await frame.click('.item.open [data-act="item-new"]');
  await frame.waitForSelector('#item-name', { timeout: 3000 });
  await frame.fill('#item-name', '归集回归新事项');
  await frame.click('[data-act="item-create"]');
  await frame.waitForFunction(() => !document.querySelector('#modal-root .modal-overlay'), null, { timeout: 8000 });
  await frame.click('.cat-tabs button[data-v="intake"]');
  await frame.waitForSelector('#view .collect-bar [data-act="ic-collect"]', { timeout: 8000 });
  await frame.waitForFunction(() => document.querySelectorAll('#view .frow2.on').length >= 1, null, { timeout: 5000 });
  await frame.click('#view .collect-bar [data-act="ic-collect"]');
  await frame.waitForSelector('#modal-root .dest-list', { timeout: 8000 });
  if (await frame.$('#modal-root .dest-row.org:has-text("某某集团")')) await frame.click('#modal-root .dest-row.org:has-text("某某集团")'); // 有上次归集时弹窗直接进第二步
  await frame.waitForSelector('#modal-root .dest-row[data-act="cd-row"]', { timeout: 5000 });
  const rowsNew = await frame.$$eval('#modal-root .dest-row[data-act="cd-row"]', (e) => e.map((x) => x.textContent.trim()));
  assert.ok(rowsNew.some((r) => /归集回归新事项/.test(r)), '新建事项立即出现在去向列表：' + rowsNew.join(' | '));
  await frame.click('#modal-root .modal-head [data-act="modal-close"]');
  await frame.waitForFunction(() => !document.querySelector('#modal-root .modal-overlay'), null, { timeout: 3000 });

  // ③* 回归（0.4.50）：零事项项目也出现在去向第一步（此前被整行滤掉——「专项 3 个项目只显示 1 个」的根因），
  //   带「未建事项」徽标；二级页空态引导「去新建事项」并预选该项目。
  await frame.click('.cat-tabs button[data-v="projects"]');
  await frame.waitForSelector('#btn-new', { timeout: 5000 });
  await frame.waitForTimeout(2600); // 过 pokeIntake 2.5s 节流（创建回调还会静默重扫一次，测试等一拍）
  await frame.click('#btn-new');
  await frame.waitForSelector('#f-client', { timeout: 5000 });
  await frame.fill('#f-client', '零事项测试公司');
  await frame.fill('#f-name', '零事项回归');
  await frame.click('[data-act="create"]');
  await frame.waitForFunction(() => /已新建/.test(document.querySelector('#modal-root')?.textContent || ''), null, { timeout: 8000 });
  await frame.click('#modal-root .modal-head [data-act="modal-close"]');
  await frame.waitForFunction(() => !document.querySelector('#modal-root .modal-overlay'), null, { timeout: 3000 });
  await frame.click('.cat-tabs button[data-v="intake"]');
  await frame.waitForSelector('#view .collect-bar [data-act="ic-collect"]', { timeout: 8000 });
  await frame.waitForFunction(() => document.querySelectorAll('#view .frow2.on').length >= 1, null, { timeout: 5000 });
  await frame.click('#view .collect-bar [data-act="ic-collect"]');
  await frame.waitForSelector('#modal-root .dest-list', { timeout: 8000 });
  if (await frame.$('#modal-root .dest-row[data-act="cd-back-org"]')) await frame.click('#modal-root .dest-row[data-act="cd-back-org"]'); // 有上次归集时先回第一步
  await frame.waitForSelector('#modal-root .dest-row.org', { timeout: 5000 });
  const orgZero = await frame.$$eval('#modal-root .dest-row.org', (e) => e.map((x) => x.textContent.trim()));
  const zeroRow = orgZero.find((r) => /零事项回归/.test(r));
  assert.ok(zeroRow, `零事项项目出现在去向第一步：${orgZero.join(' | ')}`);
  assert.ok(/未建事项/.test(zeroRow || ''), '零事项项目带「未建事项」徽标：' + zeroRow);
  await frame.click('#modal-root .dest-row.org:has-text("零事项回归")');
  await frame.waitForSelector('#modal-root [data-act="cd-goto-new"]', { timeout: 3000 });
  if (shots) await page.screenshot({ path: path.join(shots, 'intake-zero-item.png') });
  await frame.click('#modal-root [data-act="cd-goto-new"]');
  await frame.waitForSelector('#modal-root #cd-nm-proj', { timeout: 3000 });
  const selZero = await frame.$eval('#cd-nm-proj', (e) => e.selectedOptions[0]?.textContent || '');
  assert.match(selZero, /零事项回归/, '空态引导跳「新建事项」并预选该项目：' + selZero);
  await frame.click('#modal-root .modal-head [data-act="modal-close"]');
  await frame.waitForFunction(() => !document.querySelector('#modal-root .modal-overlay'), null, { timeout: 3000 });

  // ③⁵ 0.4.45 专项弹窗：与常法同构——第一步项目行（带事项数）、第二步事项行（类别徽标）、既有/新建事项两段
  await frame.click('[data-act="go-back"]');
  await frame.waitForSelector('.rail-btn[data-cat="special"]', { timeout: 5000 });
  await frame.click('.rail-btn[data-cat="special"]');
  await frame.click('.cat-tabs button[data-v="intake"]');
  await frame.waitForSelector('#view .collect-bar [data-act="ic-collect"]', { timeout: 8000 });
  await frame.waitForFunction(() => document.querySelectorAll('#view .frow2.on').length >= 1, null, { timeout: 8000 });
  await frame.click('#view .chk:has(#ic-all) input'); // 建议命中的文件已预勾——先清空再单勾这份，保持与 ①′ 同一口径
  await frame.waitForFunction(() => document.querySelectorAll('#view .frow2.on').length === 0, null, { timeout: 3000 });
  await frame.click('#view .frow2.file:has-text("章程网核") input[type=checkbox]');
  await frame.waitForFunction(() => document.querySelectorAll('#view .frow2.on').length === 1, null, { timeout: 3000 });
  await frame.click('#view .collect-bar [data-act="ic-collect"]');
  await frame.waitForSelector('#modal-root .dest-list', { timeout: 5000 });
  // 单文件且建议唯一：弹窗按设计直接进第二步并预选（与顾问台同构）
  await frame.waitForSelector('#modal-root .dest-row[data-act="cd-row"]', { timeout: 3000 });
  const spRows = await frame.$$eval('#modal-root .dest-row[data-act="cd-row"]', (e) => e.map((x) => x.textContent.trim()));
  assert.ok(spRows.some((r) => /标的公司章程网核/.test(r) && /研究与分析/.test(r)), '第二步＝专项事项行（名称+类别徽标）：' + spRows.join(' | '));
  assert.ok(await frame.$eval('#modal-root .dest-group', (e) => /股权收购尽调/.test(e.textContent) && /事项 1/.test(e.textContent)), '项目分组带事项数');
  assert.ok(await frame.$eval('#modal-root .modal-card', (e) => /重新选项目/.test(e.textContent)), '专项第二步文案＝「重新选项目」');
  assert.ok(await frame.$eval('#modal-root .modal-card', (e) => /新建事项/.test(e.textContent)), '专项弹窗有「新建事项」');
  const preSp = await frame.$eval('#modal-root .dest-row.on', (e) => e.textContent.trim()).catch(() => null);
  assert.match(preSp || '', /标的公司章程网核/, '文件名含事项名 → 预选该事项');
  await frame.click('#modal-root .modal-head [data-act="modal-close"]');
  await frame.waitForFunction(() => !document.querySelector('#modal-root .modal-overlay'), null, { timeout: 3000 });

  // ④ 诉讼类弹窗：项目/目录逐级展开，上次归集优先定位但不自动选中
  await frame.click('[data-act="go-back"]');
  await frame.waitForSelector('.rail-btn[data-cat="litigation"]', { timeout: 5000 });
  await frame.click('.rail-btn[data-cat="litigation"]');
  await frame.click('.cat-tabs button[data-v="intake"]');
  await frame.waitForSelector('#view .collect-bar [data-act="ic-collect"]', { timeout: 8000 });
  await frame.waitForFunction(() => document.querySelectorAll('#view .frow2.on').length >= 1, null, { timeout: 8000 });

  // ③‴ 回归（0.4.37）：新建诉讼项目后，归集立即「联系」到它——
  //   ① 列表建议徽标自动指向新项目（创建成功回调静默重扫）② 弹窗第一步新项目置顶带「新建」③ 搜索可按案卷名命中
  const stagingJsonEarly = tmpDir ? path.join(tmpDir, '律所案件库', '诉讼', '12_诉讼中转站', '_staging.json') : '';
  if (stagingJsonEarly) {
    fs.writeFileSync(path.join(path.dirname(stagingJsonEarly), '某某新科技有限公司_证据清单.pdf'), 'n'); // 先放文件（此刻项目还没建）；含客户全名，建项目后 projectMatch 才认领
    await frame.click('#view [data-act="ic-refresh"]');
    await frame.waitForSelector('#view .frow2.file:has-text("某某新科技")', { timeout: 8000 });
    const rowBefore = await frame.$('#view .frow2.file:has-text("某某新科技")');
    assert.ok(rowBefore && !(await rowBefore.$('.badge.sug')), '项目未建时该文件没有建议徽标');
    await frame.waitForTimeout(2600); // 过 pokeIntake 2.5s 节流（真实使用不会两秒内建完项目，测试等一拍）
    await frame.click('#btn-new');
    await frame.waitForSelector('#f-client', { timeout: 5000 });
    await frame.fill('#f-client', '某某新科技有限公司');
    await frame.fill('#f-name', '证据清单纠纷');
    await frame.click('[data-act="create"]');
    await frame.waitForFunction(() => /已新建/.test(document.querySelector('#modal-root')?.textContent || ''), null, { timeout: 8000 });
    await frame.click('#modal-root .modal-head [data-act="modal-close"]');
    await frame.waitForFunction(() => !document.querySelector('#modal-root .modal-overlay'), null, { timeout: 3000 });
    await frame.waitForSelector('#view .frow2.file:has-text("某某新科技") .badge.sug', { timeout: 8000 }); // 创建即静默重扫，徽标出现
    await frame.click('#view .collect-bar [data-act="ic-collect"]');
    await frame.waitForSelector('#modal-root .dest-list', { timeout: 8000 });
    if (await frame.$('#modal-root .dest-row[data-act="cd-back-org"]')) await frame.click('#modal-root .dest-row[data-act="cd-back-org"]'); // 有上次归集时弹窗直接进第二步，先回项目列表
    await frame.waitForSelector('#modal-root .dest-row.org', { timeout: 5000 });
    const orgNew = await frame.$$eval('#modal-root .dest-row.org', (e) => e.map((x) => x.textContent.trim()));
    const idxNew = orgNew.findIndex((r) => /证据清单纠纷/.test(r));
    assert.ok(idxNew >= 0, `新项目出现在去向第一步：${orgNew.join(' | ')}`);
    assert.ok(idxNew <= 1, `新项目置顶可快速选中（第 ${idxNew + 1} 行）：${orgNew.join(' | ')}`);
    assert.ok(/新建/.test(orgNew[idxNew]), '新项目带「新建」徽章');
    await frame.fill('#cd-q', '某某新科技'); // 项目名不含客户名——只有按案卷名（folder）才能搜到
    await frame.waitForTimeout(250);
    const orgHit = await frame.$$eval('#modal-root .dest-row.org', (e) => e.map((x) => x.textContent.trim()));
    assert.ok(orgHit.some((r) => /证据清单纠纷/.test(r)), `按案卷名片段能搜到新项目：${orgHit.join(' | ')}`);
    await frame.fill('#cd-q', '');
    await frame.waitForTimeout(150);
    await frame.click('#modal-root .modal-head [data-act="modal-close"]');
    await frame.waitForFunction(() => !document.querySelector('#modal-root .modal-overlay'), null, { timeout: 3000 });

    // ③⁗ 回归（0.4.38）：第二步搜索跨项目回退——「上次归集」让弹窗直接开在第二步（目录列表）时，
    //   搜其他项目的名字要能自动切到项目级列表（真实反馈：在第二步搜「路基」被困在空态）
    await frame.click('#view .collect-bar [data-act="ic-collect"]');
    await frame.waitForSelector('#modal-root .dest-list', { timeout: 8000 });
    await frame.waitForSelector('#modal-root .dest-row[data-act="cd-back-org"]', { timeout: 5000 });
    await frame.fill('#cd-q', '某某新科技');
    await frame.waitForTimeout(250);
    const orgFallback = await frame.$$eval('#modal-root .dest-row.org', (e) => e.map((x) => x.textContent.trim()));
    assert.ok(orgFallback.some((r) => /证据清单纠纷/.test(r)), `第二步没命中时回退项目级列表：${orgFallback.join(' | ')}`);
    await frame.click('#modal-root .dest-row.org:has-text("证据清单纠纷")');
    await frame.waitForSelector('#modal-root .dest-row[data-act="cd-row"]', { timeout: 5000 });
    const dirRowsNew = await frame.$$eval('#modal-root .dest-row[data-act="cd-row"]', (e) => e.map((x) => x.textContent.trim()));
    assert.ok(dirRowsNew.some((r) => /01_委托材料/.test(r)), `点回退列表直接进入新项目目录：${dirRowsNew.join(' | ')}`);
    await frame.click('#modal-root .modal-head [data-act="modal-close"]');
    await frame.waitForFunction(() => !document.querySelector('#modal-root .modal-overlay'), null, { timeout: 3000 });
  }

  // 只勾无建议文件，排除文件名建议对「默认折叠」的干扰
  for (let i = 0; i < 2 && (await frame.$$eval('#view .frow2.on', (e) => e.length)) > 0; i++) await frame.click('#view .chk:has(#ic-all) input');
  await frame.click('#view .frow2.file:has-text("IMG_2031") input[type=checkbox]');
  await frame.click('#view .collect-bar [data-act="ic-collect"]');
  await frame.waitForSelector('#modal-root .dest-list', { timeout: 5000 });
  assert.ok(!(await frame.$('#modal-root .dest-row.on')), '上次去向只定位，不替用户选中');
  assert.equal(await frame.$$eval('#modal-root .dest-row.sub', (e) => e.length), 0, '项目内子目录默认折叠');
  assert.match(await frame.$eval('#modal-root .dest-list', (e) => e.textContent), /上次/, '优先展示上一次归集目录');
  await frame.click('#modal-root [data-act="cd-back-org"]');
  const orgRowsLit = await frame.$$eval('#modal-root .dest-row.org', (e) => e.map((x) => x.textContent.trim()));
  assert.ok(orgRowsLit.length >= 2, '第一步只列项目文件夹：' + orgRowsLit.join(' | '));
  assert.equal(await frame.$$eval('#modal-root .dest-row[data-act="cd-row"]', (e) => e.length), 0, '未点进项目前不展开任何目录');
  assert.ok(orgRowsLit.some((r) => /买卖合同/.test(r) && /上次归集/.test(r)), '上次归集项目置顶并标记');
  await frame.click('#modal-root .dest-row.org:has-text("买卖合同")');
  await frame.waitForSelector('#modal-root .dest-row[data-act="cd-row"]', { timeout: 3000 });
  const litRow = await frame.$$eval('#modal-root .dest-row[data-act="cd-row"]', (e) => e.map((x) => x.textContent.trim()));
  assert.ok(litRow.some((r) => /01_委托材料/.test(r)), '点进项目后列一级目录');
  assert.equal(await frame.$$eval('#modal-root .dest-row.sub', (e) => e.length), 0, '一级目录下的子目录仍默认折叠');
  await frame.click('#modal-root [data-act="cd-dir-toggle"][data-dir="07_法院文件"]');
  assert.ok(await frame.$$eval('#modal-root .dest-row.sub', (e) => e.length) > 0, '用户点箭头后才展开子目录');
  assert.ok(!(await frame.$eval('#modal-root .modal-card', (e) => /新建事项/.test(e.textContent))), '诉讼弹窗无新建事项');
  if (shots) await page.screenshot({ path: path.join(shots, 'intake-dialog-lit.png') });
  await frame.click('#modal-root .modal-head [data-act="modal-close"]');
  await frame.waitForFunction(() => !document.querySelector('#modal-root .modal-overlay'), null, { timeout: 3000 });

  // ⑤ 傻瓜式一键：「按建议归集」——猜到项目+有建议目录的文件直接归位（一个批次）
  await frame.waitForFunction(() => !document.querySelector('#modal-root .modal-overlay'), null, { timeout: 3000 });
  const stagingJson = tmpDir ? path.join(tmpDir, '律所案件库', '诉讼', '12_诉讼中转站', '_staging.json') : '';
  const lastBatch = () => { const st = JSON.parse(fs.readFileSync(stagingJson, 'utf8')); return st.batches[st.batches.length - 1]; };
  assert.ok((await frame.$$eval('#view .frow2 .badge.sug', (e) => e.map((x) => x.textContent))).every((t) => /^→ /.test(t)), '行内直接显示建议落点');
  await frame.click('#view .frow2.file:has-text("开庭传票") input[type=checkbox]'); // ④ 只勾了无建议图片，这里补回一份建议文件
  const autoBtn = await frame.$('#view .collect-bar [data-act="ic-auto"]');
  assert.ok(autoBtn, '有建议时出现「按建议归集」');
  const nAuto = Number(((await autoBtn.textContent()) || '').match(/\d+/)?.[0] || 0);
  await autoBtn.click();
  await frame.waitForFunction(() => /已按建议归集/.test(document.getElementById('toast')?.textContent || ''), null, { timeout: 10000 });
  if (tmpDir) {
    const b1 = lastBatch();
    assert.equal(b1.items.length, nAuto, '一次请求一个批次');
    for (const x of b1.items) assert.ok(fs.existsSync(path.join(x.project_root, x.dest, x.new_name)), `落位：${x.dest}/${x.new_name}`);
  }
  // ⑥ 没猜到项目的：勾上带建议的文件 →「归集到…」→ 点某项目的「按建议分目录」→ 每件各进各的建议目录
  await frame.waitForSelector('#view .collect-bar', { timeout: 8000 });
  await frame.waitForTimeout(300);
  for (let i = 0; i < 2 && (await frame.$$eval('#view .frow2.on', (e) => e.length)) > 0; i++) await frame.click('#view .chk:has(#ic-all) input');
  await frame.waitForFunction(() => document.querySelectorAll('#view .frow2.on').length === 0, null, { timeout: 3000 });
  // 没猜到项目的诉辩文书（起诉状/答辩状）：选定项目后按该案我方地位判边
  const pickNames = ['民事起诉状', '民事答辩状'];
  for (const n of pickNames) await frame.click(`#view .frow2.file:has-text("${n}") input[type=checkbox]`);
  const nSug = pickNames.length;
  await frame.click('#view .collect-bar [data-act="ic-collect"]');
  await frame.waitForSelector('#modal-root .dest-row.auto', { timeout: 5000 });
  await frame.click('#modal-root .dest-card:has(.dest-group:has-text("买卖合同")) .dest-row.auto');
  await frame.click('#modal-root [data-act="cd-run"]');
  await frame.waitForFunction(() => /已移动/.test(document.getElementById('toast')?.textContent || ''), null, { timeout: 10000 });
  if (tmpDir) {
    const b2 = lastBatch();
    assert.equal(b2.items.length, nSug);
    for (const x of b2.items) assert.ok(fs.existsSync(path.join(x.project_root, x.dest, x.new_name)), `落位：${x.dest}/${x.new_name}`);
    assert.ok(new Set(b2.items.map((x) => x.dest)).size >= 2, '各进各的建议目录：' + b2.items.map((x) => x.dest).join(' | '));
  }
  if (shots) await page.screenshot({ path: path.join(shots, 'intake-auto.png') });

  console.log('e2e-intake-dialog ok');
} catch (e) {
  console.error('FAIL', e?.stack || e?.message || e);
  try { console.error('toast:', await frame.evaluate(() => document.getElementById('toast')?.textContent || '')); } catch { /* */ }
  try { console.error('modal:', await frame.evaluate(() => (document.querySelector('#modal-root .modal-body')?.textContent || '').slice(0, 300))); } catch { /* */ }
  process.exitCode = 1;
} finally {
  await browser?.close().catch(() => {});
  preview.kill();
}
async function toastText(frame) {
  return (await frame.$eval('#toast', (e) => e.textContent).catch(() => '')) || '';
}
