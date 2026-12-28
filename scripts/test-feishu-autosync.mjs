#!/usr/bin/env node
// 飞书日历自动增量同步（期限保存/删除后）的协议级回归测试：
// 真实子进程 stdio 驱动 r-lawdesk/mcp/server.mjs；隔离临时 HOME/案件库，并把 lark-cli 从本进程拿走
// （PATH 清空 + APPDATA 指向空目录）——全程不联网、不碰飞书、不读写真实账本，
// 只验证「保存一定成功、同步结果如实附带、未开启不执行」。

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SERVER = path.join(ROOT, 'r-lawdesk', 'mcp', 'server.mjs');

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'r-lawdesk-feishu-autosync-'));
const fakeHome = path.join(tmpRoot, 'home');
const fakeLib = path.join(tmpRoot, 'library');
const fakeKb = path.join(tmpRoot, 'kb');
const fakeRoaming = path.join(tmpRoot, 'roaming');
for (const d of [fakeHome, fakeLib, fakeKb, path.join(fakeKb, 'wiki'), fakeRoaming]) fs.mkdirSync(d, { recursive: true });

const child = spawn(process.execPath, [SERVER], {
  env: {
    ...process.env,
    LAWDESK_HOME: fakeHome,
    LAWDESK_LIBRARY_ROOT: fakeLib,
    LAWDESK_KB_ROOT: fakeKb,
    APPDATA: fakeRoaming,
    PATH: `${process.env.SystemRoot}\\System32;${process.env.SystemRoot}`,
  },
  stdio: ['pipe', 'pipe', 'pipe'],
});
let stderr = '';
child.stderr.on('data', (d) => { stderr += d; });

const pending = new Map();
let nextId = 1;
readline.createInterface({ input: child.stdout }).on('line', (line) => {
  if (!line.trim()) return;
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  const p = pending.get(msg.id);
  if (p) { pending.delete(msg.id); p(msg); }
});

function rpc(method, params = {}) {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`RPC timeout: ${method}\n${stderr.slice(-800)}`)); }, 60_000);
    pending.set(id, (msg) => { clearTimeout(timer); resolve(msg); });
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
  });
}

async function call(name, args = {}) {
  const res = await rpc('tools/call', { name, arguments: args });
  assert.ok(!res.error, `RPC error on ${name}: ${JSON.stringify(res.error)}`);
  return res.result;
}

let passed = 0;
let failed = 0;
async function test(label, fn) {
  try {
    await fn();
    passed++;
    console.log(`  [PASS] ${label}`);
  } catch (e) {
    failed++;
    console.error(`  [FAIL] ${label}\n    ${e?.stack || e}`);
  }
}

const PROJECT = '自动同步验证案';
const LEDGER = path.join(fakeHome, 'feishu-calendar-sync.json');

try {
  console.log('=== Feishu Calendar Auto-Sync (after deadline save/remove) Integration Test ===');

  await test('initialize', async () => {
    const init = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'feishu-autosync-test', version: '1.0' } });
    assert.equal(init.result.serverInfo.name, 'r-lawdesk');
    await call('project_create', { name: PROJECT, category: 'litigation', client: '测试客户' });
  });

  await test('auto_sync 关闭：保存期限不触发同步、不产生账本', async () => {
    await call('lawdesk_settings', { feishu_calendar: { enabled: true, calendar_id: 'primary', on_close: 'mark', auto_sync: false } });
    const r = await call('deadline_save', { project: PROJECT, title: '开庭日', date: '2027-02-01' });
    assert.ok(!r.isError, r.content?.[0]?.text);
    assert.equal(r.structuredContent.feishu_sync, undefined);
    assert.equal(fs.existsSync(LEDGER), false);
  });

  await test('auto_sync 开启、lark-cli 不可用：保存仍成功，同步失败如实附带且不写成错误结果', async () => {
    await call('lawdesk_settings', { feishu_calendar: { auto_sync: true } });
    const r = await call('deadline_save', { project: PROJECT, id: 'DL-0001', date: '2027-02-02' });
    assert.ok(!r.isError, '同步失败不能让期限保存变成失败');
    assert.equal(r.structuredContent.saved.date, '2027-02-02');
    const sync = r.structuredContent.feishu_sync;
    assert.equal(sync.attempted, true);
    assert.equal(sync.ok, false);
    assert.equal(sync.errors.length, 1);
    assert.ok(sync.errors[0].includes('创建飞书日程失败'), sync.errors[0]);
    assert.ok(sync.note.startsWith('飞书日历自动同步未完成'), sync.note);
    assert.ok(r.content[0].text.includes(sync.note), '回复文本应带同步结果');
    assert.equal(fs.existsSync(`${LEDGER}.sync-lock`), false, '同步结束后锁目录应已清理');
  });

  await test('同步总开关关闭时 auto_sync 不生效', async () => {
    await call('lawdesk_settings', { feishu_calendar: { enabled: false } });
    const r = await call('deadline_save', { project: PROJECT, id: 'DL-0001', date: '2027-02-03' });
    assert.ok(!r.isError);
    assert.equal(r.structuredContent.feishu_sync, undefined);
  });

  await test('删除期限同样附带自动同步结果', async () => {
    await call('lawdesk_settings', { feishu_calendar: { enabled: true } });
    const r = await call('deadline_remove', { project: PROJECT, id: 'DL-0001' });
    assert.ok(!r.isError, r.content?.[0]?.text);
    assert.equal(r.structuredContent.deadlines.length, 0);
    assert.equal(r.structuredContent.feishu_sync.attempted, true);
  });

  console.log(`\nIntegration Test Summary: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exitCode = 1;
} finally {
  child.stdin.end();
  child.kill();
  await new Promise((r) => setTimeout(r, 200));
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}
