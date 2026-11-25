#!/usr/bin/env node
// 弹窗原位重绘探针（0.4.42）：新建项目弹窗里切分类（诉讼/顾问/专项/其他）不再整层重建——
// 重建会把遮罩淡入 + 卡片进场动画（模糊+位移+缩放）重放一遍，用户反馈「闪动晃动感」。
// 断言：① 切分类前后 .modal-overlay / .modal-card 是同一个 DOM 节点（原位换内容）；
//       ② 已填的客户名跨分类保留；③ 分类字段真实增减（诉讼独有 #f-role）；④ 焦点落回首个输入框。
// 用法：node scripts/probe-modal-swap.mjs [截图目录]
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

const e2ePort = Number(process.env.E2E_PORT || 8398);
const preview = spawn(process.execPath, [path.join(root, 'scripts', 'preview.mjs')], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, PORT: String(e2ePort) } });
let buf = '';
preview.stdout.on('data', (d) => { buf += d; });
const t0 = Date.now();
while (!new RegExp(`127\\.0\\.0\\.1:${e2ePort}`).test(buf) && Date.now() - t0 < 20000) await new Promise((r) => setTimeout(r, 200));
if (!new RegExp(`127\\.0\\.0\\.1:${e2ePort}`).test(buf)) { preview.kill(); throw new Error('preview 没起来：' + buf.slice(0, 400)); }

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
try { browser = await chromium.launch(); } catch {
  const exe = chromiumExecutable();
  if (!exe) throw new Error('找不到可用的 Chromium/Edge，先 npx playwright install chromium');
  browser = await chromium.launch({ executablePath: exe });
}
try {
  const page = await browser.newPage({ viewport: { width: 1180, height: 900 } });
  await page.goto(`http://127.0.0.1:${e2ePort}/`);
  const frame = page.frame({ url: /board\.html/ }) || (await (await page.waitForSelector('#panel')).contentFrame());
  await frame.waitForSelector('.rail-btn[data-cat="counsel"]', { timeout: 15000 }); // 首页看板数据就绪

  // 打开新建项目弹窗并打节点标记
  await frame.click('#btn-new');
  await frame.waitForSelector('.modal-card', { timeout: 5000 });
  await frame.evaluate(() => {
    document.querySelector('.modal-overlay').__probeOverlay = 'keep';
    document.querySelector('.modal-card').__probeCard = 'keep';
    const c = document.querySelector('#f-client');
    c.value = '某某探针科技有限公司';
    c.dispatchEvent(new Event('input', { bubbles: true })); // 走 readForm 进 state.form（与真实输入同路径）
  });

  const cats = ['counsel', 'special', 'other', 'litigation']; // 从诉讼出发绕一圈再回来
  for (const v of cats) {
    await frame.click(`.modal-card [data-act="f-cat"][data-v="${v}"]`);
    await frame.waitForSelector(`.modal-card [data-act="f-cat"][data-v="${v}"].on`, { timeout: 5000 });
    const keep = await frame.evaluate(() => ({
      overlay: document.querySelector('.modal-overlay')?.__probeOverlay || 'gone',
      card: document.querySelector('.modal-card')?.__probeCard || 'gone',
      client: document.querySelector('#f-client')?.value ?? null,
      roleExists: !!document.querySelector('#f-role'),
      focused: document.activeElement?.id || '',
    }));
    assert.equal(keep.overlay, 'keep', `切到 ${v}：遮罩节点被重建（动画会重放）`);
    assert.equal(keep.card, 'keep', `切到 ${v}：卡片节点被重建（进场动画重放+焦点丢失）`);
    assert.equal(keep.client, '某某探针科技有限公司', `切到 ${v}：已填客户名丢失`);
    assert.equal(keep.roleExists, v === 'litigation', `切到 ${v}：诉讼独有字段（我方地位）增减不对`);
    await frame.waitForFunction(() => document.activeElement?.id === 'f-client', null, { timeout: 2000 }); // rAF 里 focusFirst
  }
  assert.ok(await frame.$eval('.modal-card', (e) => getComputedStyle(e).maxWidth) === '720px', '卡宽保持 720');
  if (shots) await page.screenshot({ path: path.join(shots, 'modal-swap-litigation.png') });
  console.log('probe-modal-swap ok（四分类切换：遮罩/卡片节点原位、输入保留、字段增减与焦点正确）');
} finally {
  await browser.close();
  preview.kill();
}
