// 分区物理点击：全屏专注态下，抽屉内 4 个位置（顶带x2/中部x2）哪里的 OS 级点击被吞
import { execSync, spawn } from 'node:child_process';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require('playwright')); }
catch {
  const g = execSync('npm root -g', { encoding: 'utf8' }).trim();
  ({ chromium } = require(path.join(g, 'playwright')));
}

const browser = await chromium.connectOverCDP('http://127.0.0.1:9339');
const page = browser.contexts()[0].pages()[0];

let board = page.frames().find((f) => f.url().includes('board.html'));
if (!board) {
  await page.click('#lawdesk-block .lw-head');
  for (let i = 0; i < 10 && !board; i++) { await page.waitForTimeout(1000); board = page.frames().find((f) => f.url().includes('board.html')); }
}
await board.waitForSelector('#crumb', { timeout: 10000 });
if (!(await board.locator('.proj-name').count())) {
  if (await board.locator('.hero').count()) {
    await board.locator('.rail-btn[data-cat="counsel"]').click();
    await board.waitForSelector('.item .title[data-act="focus-proj"]', { timeout: 8000 });
  }
  if (await board.locator('.item .title').count()) {
    await board.locator('.item', { hasText: '珞基' }).first().locator('.title[data-act="focus-proj"]').click();
    await board.waitForSelector('.proj-name', { timeout: 8000 });
  }
}
await page.waitForTimeout(1200);
await board.evaluate(`(() => { window.__hits = []; document.addEventListener('pointerdown', (e) => window.__hits.push('pd:'+Math.round(e.clientX)+','+Math.round(e.clientY)), true); document.addEventListener('click', (e) => window.__hits.push('ck:'+Math.round(e.clientX)+','+Math.round(e.clientY)), true); })()`);
await page.evaluate(`(() => { window.__hitsH = []; document.addEventListener('pointerdown', (e) => window.__hitsH.push('pd:'+Math.round(e.clientX)+','+Math.round(e.clientY)), true); })()`);

const st = await page.evaluate(() => { const d = document.querySelector('#lawdesk-drawer'); return { open: d.classList.contains('open'), full: d.dataset.lwFull }; });
console.log('抽屉:', JSON.stringify(st), '| 页:', await board.evaluate(() => document.querySelector('.proj-name')?.textContent?.trim().slice(0, 16)));

const geo = await page.evaluate(() => ({ sx: window.screenX, sy: window.screenY, dpr: window.devicePixelRatio || 1, ow: outerWidth, iw: innerWidth, oh: outerHeight, ih: innerHeight }));

const physClick = async (cssX, cssY, label) => {
  const px = Math.round((geo.sx + cssX) * geo.dpr), py = Math.round((geo.sy + cssY) * geo.dpr);
  const p = spawn('powershell', ['-NoProfile', '-Command', `
Add-Type @'
using System;
using System.Runtime.InteropServices;
public class M {
  [DllImport(\"user32.dll\")] public static extern bool SetCursorPos(int x, int y);
  [DllImport(\"user32.dll\")] public static extern void mouse_event(uint f, uint dx, uint dy, uint data, UIntPtr extra);
}
'@
[M]::SetCursorPos(${px}, ${py}) | Out-Null
Start-Sleep -Milliseconds 350
[M]::mouse_event(2, 0, 0, 0, [UIntPtr]::Zero)
Start-Sleep -Milliseconds 50
[M]::mouse_event(4, 0, 0, 0, [UIntPtr]::Zero)
`]);
  await new Promise((r) => { p.stdout.on('data', () => {}); p.on('close', r); setTimeout(r, 1500); });
  await page.waitForTimeout(400);
  const hits = await board.evaluate(() => (window.__hits || []).splice(0));
  const hitsH = await page.evaluate(() => (window.__hitsH || []).splice(0));
  console.log(`${label} CSS(${cssX},${cssY}) → 屏幕(${px},${py}) | 面板命中:${JSON.stringify(hits)} 宿主命中:${JSON.stringify(hitsH)}`);
};

// 四个探测点（都在全屏抽屉内）：
await physClick(199, 26, 'A 顶带·面包屑');    // 面包屑按钮区（顶部，ZCode 侧栏拖拽带上方）
await physClick(700, 26, 'B 顶带·中部');      // 顶部中间（ZCode toolbar 拖拽带上方）
await physClick(200, 500, 'C 中部·左');       // 面板中部（原侧栏区域）
await physClick(700, 500, 'D 中部·右');       // 面板中部（原对话区）

const after = await board.evaluate(() => ({ crumb: (document.querySelector('#crumb')?.textContent || '').trim().slice(0, 30), items: document.querySelectorAll('.item .title').length }));
console.log('末态:', JSON.stringify(after));
await browser.close({ sendClose: false });
