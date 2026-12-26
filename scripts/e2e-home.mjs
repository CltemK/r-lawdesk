#!/usr/bin/env node
// 看板首页 e2e（插件 0.4.14）：在 preview 演示环境里驱动真实面板 bundle，验证
//   ① 首页看板：抬头统计、四个分类入口、期限日历 + 议程；
//   ② 点分类进分类页（面包屑 + 项目 | 文件归集 两个页签），文件归集挂在分类下，「‹ 看板」返回；
//   ③ 期限只按 13 项规则登记：看板「登记期限」→ 选项目 → 规则 + 起算日 → 推算届满日 → 登记（落盘 _case_state.json）；
//      无自动算法的规则（R08 开庭日）标签变「截止日」；
//   ④ 期限管理：改日期 + 标记核验、办结、两步删除；提示条在弹窗之上（z-index）；
//   ⑤ 日历：点日切议程、翻月/回今天；议程「办结」一键。
// 用法：node scripts/e2e-home.mjs [截图目录]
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

const e2ePort = Number(process.env.E2E_PORT || 8399); // 并行跑多套 e2e 时各给一个端口
const preview = spawn(process.execPath, [path.join(root, 'scripts', 'preview.mjs')], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, PORT: String(e2ePort) } });
let buf = '';
preview.stdout.on('data', (d) => { buf += d; });
const t0 = Date.now();
while (!new RegExp(`127\\.0\\.0\\.1:${e2ePort}`).test(buf) && Date.now() - t0 < 20000) await new Promise((r) => setTimeout(r, 200));
if (!new RegExp(`127\\.0\\.0\\.1:${e2ePort}`).test(buf)) { preview.kill(); throw new Error('preview 没起来：' + buf.slice(0, 400)); }
const tmpDir = (buf.match(/演示数据：(.+)/) || [])[1];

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
try {
  browser = await chromium.launch();
} catch {
  const exe = chromiumExecutable();
  if (!exe) throw new Error('找不到可用的 Chromium/Edge，先 npx playwright install chromium');
  browser = await chromium.launch({ executablePath: exe });
}
try {
  const page = await browser.newPage({ viewport: { width: 1180, height: 1300 } });
  const errs = [];
  page.on('pageerror', (e) => errs.push(e.message));
  await page.goto(`http://127.0.0.1:${e2ePort}/`);
  const f = page.frame({ url: /board\.html/ }) || (await (await page.waitForSelector('#panel')).contentFrame());
  await f.waitForSelector('.hero', { timeout: 15000 });

  // ① 首页（Atlas v2 精简：四分类入口在左侧图标栏，月历与议程收进「期限日历」弹窗，昨日简报并入晨报卡）
  assert.equal(await f.$$eval('.rail-btn[data-cat]', (e) => e.length), 4, '图标栏四个分类入口');
  assert.deepEqual(await f.$$eval('.rail-btn[data-cat]', (e) => e.map((x) => x.getAttribute('aria-label'))), ['诉讼', '顾问', '专项', '其他']);
  assert.equal((await f.$$('.tile')).length, 0, '首页不再重复四分类块');
  assert.ok(!(await f.$('.cal-grid')), '月历不常驻首页');
  await f.click('[data-act="open-cal"]');
  await f.waitForSelector('.cal-modal .cal-grid');
  assert.ok(await f.$('.cal-grid .cal-cell.today'), '日历标出今天');
  assert.ok((await f.$$eval('.cal-chip', (e) => e.length)) >= 1, '日历上有期限');
  assert.ok(await f.$('.cal-modal #agenda'), '议程与月历同在弹窗');
  await f.click('#modal-root .modal-head [data-act="modal-close"]');
  await f.waitForFunction(() => !document.querySelector('#modal-root .modal-overlay'), null, { timeout: 3000 });
  // 宽屏（真实抽屉宽）一屏放得下：把 preview 的 440px 容器临时拉宽再量，量完还原
  await page.evaluate(() => { document.getElementById('wrap').style.width = '1180px'; });
  await f.waitForFunction(() => matchMedia('(min-width: 1080px)').matches, null, { timeout: 3000 });
  await f.waitForTimeout(400);
  const bxBottom = await f.evaluate(() => Math.max(...['.bx-sched', '.bx-work'].map((s) => document.querySelector(s)?.getBoundingClientRect().bottom || 0)));
  assert.ok(bxBottom && bxBottom < 860, `宽屏首页一屏内（主拼图底边 ${Math.round(bxBottom || 0)}px < 860px）`);
  // ①′ 昨日简报（并入晨报卡）：caption 解析为最急+要点清单，状态=今日已出
  await f.waitForSelector('#digest .dg-list', { timeout: 5000 });
  assert.ok(await f.$('.bx-brief #digest'), '简报条位于晨报卡内');
  assert.match(await f.textContent('#digest .dg-urgent'), /举证期限/, '最急条来自夹具 caption 解析');
  assert.match(await f.textContent('#digest .dg-list li'), /租赁合同审查交付/, '要点清单首条');
  assert.ok((await f.$$eval('#digest .dg-list li', (e) => e.length)) >= 3, '要点清单多条');
  assert.ok(await f.$('#digest .dg-status.ok'), '今日已出状态（行内点标）');
  await f.click('#digest [data-act="dg-full"]');
  await f.waitForSelector('.dg-fulltext');
  assert.match(await f.textContent('.dg-fulltext'), /演示全文/, '全文弹窗');
  await f.click('#modal-root .modal-head [data-act="modal-close"]');
  await f.waitForFunction(() => !document.querySelector('#modal-root .modal-overlay'), null, { timeout: 3000 });
  await page.evaluate(() => { document.getElementById('wrap').style.width = ''; });
  assert.ok(!(await f.$('#tabs')), '不再有「项目 | 文件归集」顶层页签');
  if (shots) await page.screenshot({ path: path.join(shots, 'home.png'), fullPage: true });

  // ② 分类页
  await f.click('.rail-btn[data-cat="litigation"]');
  await f.waitForSelector('.cat-tabs');
  assert.match(await f.textContent('#crumb'), /看板[\s\S]*诉讼/, '面包屑');
  assert.ok((await f.$$eval('.item', (e) => e.length)) >= 1, '诉讼项目列表');
  assert.ok((await f.$$eval('.item', (e) => e.map((x) => x.dataset.id))).length === (await f.$$eval('.item', (e) => e.length)));
  // ②‴ setHtml 缓存脱节回归（0.4.20 修复；此前 RED：分类项目页直写 #view 绕过缓存，直接返回
  //     命中旧首页缓存被跳过、面板卡在分类页——用户「点标题→点项目→点返回看板无法返回」的路径）
  await f.click('#crumb [data-act="go-back"]');
  await f.waitForSelector('.hero', { timeout: 3000 });
  await f.click('.rail-btn[data-cat="litigation"]');
  await f.waitForSelector('.cat-tabs');
  await f.click('.cat-tabs button[data-v="intake"]');
  await f.waitForSelector('#view .frow2', { timeout: 10000 });
  if (shots) await page.screenshot({ path: path.join(shots, 'cat-intake.png') });
  // ②″ 轮询重绘不再换掉「‹ 看板」按钮节点（v0.4.19 diff 渲染；旧实现 6 秒一换，点击撞上重绘瞬间就静默失灵）
  await f.evaluate(() => { window.__crumbBtn = document.querySelector('.crumb-back'); });
  await f.waitForTimeout(6600); // 等一轮 6 秒轮询刷新过去
  assert.ok(await f.evaluate(() => document.querySelector('.crumb-back') === window.__crumbBtn), '轮询后返回看板按钮节点未变');
  await f.click('[data-act="go-back"]');
  await f.waitForSelector('.hero');

  // ②′ 弹窗防误关（v0.4.19）：遮罩点击 / Esc 都不收，只有 ✕ / 取消 / 关闭 才收
  await f.click('#btn-new');
  await f.waitForSelector('#f-name');
  // 「当前程序阶段」为 select（0.4.48：datalist 改 select——Chromium 156 的 datalist 指示器在 UA shadow DOM 里藏不掉黑三角）
  assert.equal(await f.$eval('#f-stage', (e) => e.tagName), 'SELECT', '当前程序阶段为下拉框（黑三角根除）');
  assert.equal(await f.$$eval('#modal-root input[list]', (e) => e.length), 0, '弹窗内不再有 datalist 建议框');
  await f.click('.modal-overlay', { position: { x: 6, y: 6 } }); // 遮罩空白处
  await f.waitForTimeout(200);
  assert.ok(await f.$('#f-name'), '点遮罩空白处不关新建项目弹窗');
  await page.keyboard.press('Escape');
  await f.waitForTimeout(200);
  assert.ok(await f.$('#f-name'), 'Esc 不关新建项目弹窗');
  await f.fill('#f-name', '会被丢弃的草稿');
  await f.click('#modal-root .modal-head [data-act="modal-close"]');
  await f.waitForFunction(() => !document.querySelector('#modal-root .modal-overlay'), null, { timeout: 3000 });
  assert.ok(!(await f.$('#f-name')), '点 ✕ 正常关闭');

  // ③ 登记期限（诉讼按 13 项规则；未选项目先提示）
  await f.click('[data-act="open-cal"]');
  await f.waitForSelector('.cal-modal');
  await f.click('.cal-head [data-act="dl-new"]');
  await f.waitForSelector('#dl-proj');
  assert.ok(!(await f.$('#dl-rule')), '未选项目不出规则下拉（先提示选项目）');
  assert.match(await f.textContent('#modal-root'), /先在上面选一个项目/, '未选项目显示引导文案');
  const pid = await f.$eval('#dl-proj optgroup[label="诉讼"] option', (o) => o.value);
  await f.selectOption('#dl-proj', pid);
  assert.equal(await f.$$eval('#dl-rule option', (e) => e.length), 13, '13 项期限规则');
  assert.ok(!(await f.$('#dl-title')), '没有「手动登记」表单');
  await f.selectOption('#dl-rule', 'R01');
  await f.fill('#dl-date', '2026-03-10');
  await f.dispatchEvent('#dl-date', 'change');
  assert.match(await f.textContent('#dl-calc'), /2026-03-25/, 'R01 15 日推算（开始日不计入）');
  await f.fill('#dl-note', 'e2e');
  await f.click('[data-act="dl-rule-add"]');
  await f.waitForFunction(() => /已登记/.test(document.getElementById('toast')?.textContent || ''), null, { timeout: 8000 });
  const z = await f.evaluate(() => [Number(getComputedStyle(document.getElementById('toast')).zIndex), Number(getComputedStyle(document.getElementById('modal-root')).zIndex)]);
  assert.ok(z[0] > z[1], `提示条在弹窗之上：toast ${z[0]} > modal ${z[1]}`);
  await f.waitForSelector('.dl-list .dlrow:has-text("e2e")');
  if (tmpDir) {
    // 落盘核验：某个诉讼案卷的 _case_state.json 里有这条（DL 编号、规则 R01、未核验）
    const litDir = path.join(tmpDir, '律所案件库', '诉讼');
    const hit = fs.readdirSync(litDir).map((n) => path.join(litDir, n, '_case_state.json')).filter((p) => fs.existsSync(p))
      .flatMap((p) => JSON.parse(fs.readFileSync(p, 'utf8')).deadlines || []).find((d) => /e2e/.test(d.title));
    assert.ok(hit && /^DL-\d{4}$/.test(hit.deadline_id) && hit.rule === 'R01' && hit.date === '2026-03-25' && hit.verified === false, '落盘：' + JSON.stringify(hit));
  }
  await f.selectOption('#dl-rule', 'R08');
  assert.match(await f.textContent('#dl-date-label'), /截止日/, '无自动算法的规则填截止日');

  // ④ 改 / 办结 / 删除
  await f.click('.dl-list .dlrow:has-text("e2e") [data-act="dl-edit"]');
  await f.fill('#dl-edit-date', '2026-03-31');
  await f.check('#dl-edit-ver');
  await f.click('[data-act="dl-edit-save"]');
  await f.waitForFunction(() => /2026-03-31/.test(document.querySelector('.dl-list .dlrow.focus, .dl-list')?.textContent || ''), null, { timeout: 5000 });
  assert.match(await f.$eval('.dl-list .dlrow:has-text("e2e")', (e) => e.textContent), /已核对/);
  await f.click('.dl-list .dlrow:has-text("e2e") [data-act="dl-toggle"]');
  await f.waitForSelector('.dl-list .dlrow.done:has-text("e2e")', { timeout: 5000 });
  await f.click('.dl-list .dlrow:has-text("e2e") [data-act="dl-del"]');
  assert.match(await f.textContent('.dl-list .dlrow:has-text("e2e") [data-act="dl-del"]'), /确认删除/, '两步删除');
  await f.click('.dl-list .dlrow:has-text("e2e") [data-act="dl-del"]');
  await f.waitForFunction(() => !document.querySelector('.dl-list')?.textContent.includes('e2e'), null, { timeout: 5000 });
  await f.click('#modal-root .modal-head [data-act="modal-close"]');
  await f.waitForFunction(() => !document.querySelector('#modal-root .modal-overlay'), null, { timeout: 3000 });

  // ③′ 顾问单位：不套诉讼 13 项规则——标题 + 截止日自由登记，落盘后删除（净零）
  await f.click('[data-act="open-cal"]');
  await f.waitForSelector('.cal-modal');
  await f.click('.cal-head [data-act="dl-new"]');
  await f.waitForSelector('#dl-proj');
  const couPid = await f.$eval('#dl-proj optgroup[label="顾问"] option', (o) => o.value);
  await f.selectOption('#dl-proj', couPid);
  await f.waitForSelector('#dl-free-title');
  assert.ok(!(await f.$('#dl-rule')), '顾问项目不出 13 项规则下拉');
  assert.match(await f.textContent('#dl-date-label'), /截止日/, '顾问项目日期=截止日');
  await f.fill('#dl-free-title', '顾问e2e合同反馈');
  await f.fill('#dl-date', '2026-03-20');
  await f.click('[data-act="dl-rule-add"]');
  await f.waitForFunction(() => /已登记.*顾问e2e/.test(document.getElementById('toast')?.textContent || ''), null, { timeout: 8000 });
  await f.waitForSelector('.dl-list .dlrow:has-text("顾问e2e")');
  if (tmpDir) {
    const couDir = path.join(tmpDir, '律所案件库', '顾问');
    const hit = fs.readdirSync(couDir).map((n) => path.join(couDir, n, '_case_state.json')).filter((p) => fs.existsSync(p))
      .flatMap((p) => JSON.parse(fs.readFileSync(p, 'utf8')).deadlines || []).find((d) => /顾问e2e/.test(d.title));
    assert.ok(hit && hit.date === '2026-03-20' && !hit.rule, '顾问自由登记落盘（无规则字段）：' + JSON.stringify(hit));
  }
  await f.click('.dl-list .dlrow:has-text("顾问e2e") [data-act="dl-del"]');
  await f.click('.dl-list .dlrow:has-text("顾问e2e") [data-act="dl-del"]');
  await f.waitForFunction(() => !(document.querySelector('.dl-list')?.textContent || '').includes('顾问e2e'), null, { timeout: 5000 });
  await f.click('#modal-root .modal-head [data-act="modal-close"]');
  await f.waitForFunction(() => !document.querySelector('#modal-root .modal-overlay'), null, { timeout: 3000 });

  // ③″ 专项/其他同顾问：自由填报（13 项规则只属于诉讼）
  await f.click('[data-act="open-cal"]');
  await f.waitForSelector('.cal-modal');
  await f.click('.cal-head [data-act="dl-new"]');
  await f.waitForSelector('#dl-proj');
  const spPid = await f.$eval('#dl-proj optgroup[label="专项"] option', (o) => o.value);
  await f.selectOption('#dl-proj', spPid);
  await f.waitForSelector('#dl-free-title');
  assert.ok(!(await f.$('#dl-rule')), '专项项目也不出 13 项规则下拉');
  await f.click('#modal-root .modal-head [data-act="modal-close"]');
  await f.waitForFunction(() => !document.querySelector('#modal-root .modal-overlay'), null, { timeout: 3000 });

  // ⑤ 日历 + 议程（期限日历弹窗）
  await f.click('[data-act="open-cal"]');
  await f.waitForSelector('.cal-modal');
  const anyDay = await f.$eval('.cal-cell.has', (e) => e.dataset.date);
  await f.click(`.cal-cell[data-date="${anyDay}"]`);
  assert.ok((await f.$$eval('#agenda .ag-row', (e) => e.length)) >= 1, '议程列出所选日的期限');
  await f.click('[data-act="cal-next"]');
  await f.click('[data-act="cal-today"]');
  const nOpen = await f.$$eval('#agenda [data-act="dl-quick-done"]', (e) => e.length);
  if (nOpen) {
    await f.click('#agenda [data-act="dl-quick-done"]');
    await f.waitForFunction(() => /已办结/.test(document.getElementById('toast')?.textContent || ''), null, { timeout: 8000 });
  }
  await f.click('#modal-root .modal-head [data-act="modal-close"]');
  await f.waitForFunction(() => !document.querySelector('#modal-root .modal-overlay'), null, { timeout: 3000 });
  // ⑥ 「接下来处理」：新建前置工作后，首页直接给出新项目入口，点击即到项目页
  await f.click('#btn-new');
  await f.waitForSelector('#f-name');
  await f.fill('#f-client', '推荐机制测试公司');
  await f.fill('#f-name', '推荐入口回归项目');
  await f.click('[data-act="create"]');
  await f.waitForFunction(() => /已新建/.test(document.querySelector('#modal-root .modal-head')?.textContent || ''), null, { timeout: 10000 });
  await f.click('#modal-root .modal-head [data-act="modal-close"]');
  await f.waitForSelector('.bx-work .pl-row.rec-row:has-text("推荐入口回归项目")', { timeout: 10000 });
  assert.match(await f.$eval('.bx-work .pl-row.rec-row:has-text("推荐入口回归项目")', (e) => e.textContent), /新建项目/, '推荐说明来自新建操作');
  await f.click('.bx-work .pl-row.rec-row:has-text("推荐入口回归项目")');
  await f.waitForSelector('.proj-name', { timeout: 8000 });
  assert.match(await f.$eval('.proj-name', (e) => e.textContent), /推荐入口回归项目/, '推荐行一键进入项目');

  // ⑥′ 编辑与新建同一张字段表（2026-11-26 用户报：两边可编辑信息不一致、改简称后大标题不变）
  const labelsOf = () => f.$$eval('#modal-root .form > div > label', (ls) => ls.map((l) => l.firstChild.textContent.trim()));
  await f.click('[data-act="edit"]');
  await f.waitForSelector('#e-name');
  const editLabels = await labelsOf();
  await f.click('#modal-root [data-act="modal-close"]');
  await f.waitForFunction(() => !document.querySelector('#modal-root .modal-overlay'), null, { timeout: 3000 });
  await f.click('#btn-new');
  await f.waitForSelector('#f-name');
  const createLabels = await labelsOf();
  await f.click('#modal-root .modal-head [data-act="modal-close"]');
  await f.waitForFunction(() => !document.querySelector('#modal-root .modal-overlay'), null, { timeout: 3000 });
  const core = (xs) => xs.filter((x) => !/^(年度|案卷文件夹)/.test(x));
  assert.deepEqual(core(editLabels), core(createLabels), `编辑与新建字段一致：${editLabels} vs ${createLabels}`);
  await f.click('[data-act="edit"]');
  await f.waitForSelector('#e-name');
  await f.fill('#e-name', '推荐入口回归项目（改名）');
  await f.click('[data-act="edit-save"]');
  await f.waitForFunction(() => /改名/.test(document.querySelector('#crumb .ct-main')?.textContent || ''), null, { timeout: 8000 });
  assert.match(await f.$eval('#toast', (e) => e.textContent), /名称 → 推荐入口回归项目（改名）/, '保存提示说清改了什么');

  // ⑦ 长列表分组折叠 + 展开后外层主栏内滚：宽屏下默认仅展示 3 条不挤占日程与额度条，展开后可滚动查看全部 20 条
  await page.evaluate(() => { document.getElementById('wrap').style.width = '1180px'; });
  await f.waitForFunction(() => matchMedia('(min-width: 1080px)').matches, null, { timeout: 3000 });
  await f.click('#crumb [data-act="go-back"]');
  await f.waitForSelector('.hero');
  await f.evaluate((pid) => {
    const at = new Date().toISOString();
    const rows = Array.from({ length: 20 }, (_, i) => ({ pid, rel: `03_日常咨询/2611${String(i).padStart(2, '0')}_待处理事项${i}`, kind: 'item', at }));
    localStorage.setItem('lawdesk.next.v1', JSON.stringify(rows));
  }, couPid);
  await f.waitForSelector('.pl-group[data-g="other"] [data-act="home-more"]', { timeout: 12000 });
  assert.equal(await f.$$eval('.pl-group[data-g="other"] .rec-row', (e) => e.length), 3, '默认折叠仅显示 3 条');
  await f.click('.pl-group[data-g="other"] [data-act="home-more"]');
  await f.waitForFunction(() => document.querySelectorAll('.pl-group[data-g="other"] .rec-row').length >= 20, null, { timeout: 8000 });
  const scrollSel = '.bx-main-col';
  const scroll = await f.$eval(scrollSel, (e) => ({ height: e.clientHeight, content: e.scrollHeight, winH: window.innerHeight, overflow: getComputedStyle(e).overflowY }));
  assert.ok(scroll.content > scroll.height && scroll.height < scroll.winH, `分组主栏限高内滚（填满内嵌白板）：${JSON.stringify(scroll)}`);
  assert.equal(scroll.overflow, 'auto', '分组主栏启用内部滚动');
  await f.locator(scrollSel).hover();
  await page.mouse.wheel(0, 300);
  await f.waitForTimeout(300);
  assert.ok(await f.$eval(scrollSel, (e) => e.scrollTop) > 0, '长列表滚轮可滑动');
  // select 已去原生黑三角：appearance:none + 自绘 chevron（亮暗主题各一色）；首页无 select，挂临时探针读计算样式
  const selInfo = await f.evaluate(() => {
    const el = document.createElement('select');
    const ipt = document.createElement('input');
    document.body.append(el, ipt);
    const cs = getComputedStyle(el);
    const out = { appearance: cs.appearance, img: cs.backgroundImage, pad: cs.paddingRight, h: el.clientHeight, ih: ipt.clientHeight };
    el.remove(); ipt.remove();
    return out;
  });
  assert.equal(selInfo.appearance, 'none', 'select 关闭系统原生箭头');
  assert.match(selInfo.img, /svg/, 'select 用自绘线描箭头');
  assert.equal(selInfo.pad, '30px', 'select 右侧为箭头留位');
  assert.equal(selInfo.h, selInfo.ih, `select 与 input 同高（${selInfo.h} vs ${selInfo.ih}）`);

  // ⑥ 新视图切换（知识库 / 招投标雷达）、案卷表键盘回车、HTML 预览弹窗 XSS 转义与弹窗焦点归还
  const kbBtn = await f.$('[data-act="go-kb"]');
  if (kbBtn) {
    await kbBtn.click();
    await f.waitForSelector('.kb-page', { timeout: 6000 });
  }
  const radarBtn = await f.$('[data-act="go-radar"]');
  if (radarBtn) {
    await radarBtn.click();
    await f.waitForSelector('.radar-page', { timeout: 6000 });
  }
  // 案卷表首列案名支持键盘 Enter 进入项目页
  await f.click('.rail-btn[data-cat="litigation"]');
  await f.waitForSelector('.crm-name[tabindex="0"]', { timeout: 6000 });
  await f.focus('.crm-name[tabindex="0"]');
  await page.keyboard.press('Enter');
  await f.waitForSelector('#pk-courier, .hero', { timeout: 6000 });
  // XSS 转义验证：注入带 <img onerror> 的 data-title 触发 html-preview 弹窗
  await f.evaluate(() => {
    window.__xss = undefined;
    const btn = document.createElement('button');
    btn.dataset.act = 'html-preview';
    btn.dataset.p = 'C:\\nonexistent\\xss.html';
    btn.dataset.title = '<img src=x onerror="window.__xss=1">恶意标题';
    btn.id = 'test-xss-btn';
    document.body.appendChild(btn);
    btn.focus();
    btn.click();
  });
  await f.waitForSelector('#modal-root .modal-head b', { timeout: 6000 });
  const headHtml = await f.$eval('#modal-root .modal-head b', (el) => el.innerHTML);
  const xssVal = await f.evaluate(() => window.__xss);
  assert.equal(xssVal, undefined, 'HTML 预览弹窗标题不得执行 XSS 脚本');
  assert.ok(headHtml.includes('&lt;img'), `HTML 预览标题应转义为纯文本：${headHtml}`);
  await f.click('#modal-root .modal-head [data-act="modal-close"]');
  await f.waitForFunction(() => !document.querySelector('#modal-root .modal-overlay'), null, { timeout: 3000 });
  const focusedId = await f.evaluate(() => document.activeElement?.id || '');
  assert.equal(focusedId, 'test-xss-btn', '弹窗关闭后焦点应归还触发元素');
  await f.evaluate(() => document.getElementById('test-xss-btn')?.remove());

  assert.deepEqual(errs, [], '无页面错误');
  console.log('e2e-home ok');
} catch (e) {
  console.error('FAIL', e?.message || e);
  process.exitCode = 1;
} finally {
  await browser.close().catch(() => {});
  preview.kill();
}
