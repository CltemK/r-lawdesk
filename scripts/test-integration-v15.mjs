#!/usr/bin/env node
// r-lawdesk v1.5–v1.8 Wave 2 MCP 端到端集成测试
// 通过真实子进程 stdio JSON-RPC 2.0 驱动 r-lawdesk/mcp/server.mjs，
// 覆盖 tool_profile 分层、lawdesk_settings 新配置项、以及全部新注册工具的完整请求/响应协议。

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const SERVER = path.join(ROOT, 'r-lawdesk', 'mcp', 'server.mjs');

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'r-lawdesk-v15-int-'));
const fakeHome = path.join(tmpRoot, 'home');
const fakeLib = path.join(tmpRoot, 'library');
const fakeKb = path.join(tmpRoot, 'kb');
fs.mkdirSync(fakeHome, { recursive: true });
fs.mkdirSync(fakeLib, { recursive: true });
fs.mkdirSync(path.join(fakeKb, 'wiki', 'topics'), { recursive: true });
fs.mkdirSync(path.join(fakeKb, 'wiki', 'sources'), { recursive: true });
fs.mkdirSync(path.join(fakeKb, 'raw'), { recursive: true });
fs.writeFileSync(path.join(fakeKb, '.wiki-schema.md'), '# Wiki Schema\n', 'utf8');
fs.writeFileSync(path.join(fakeKb, 'index.md'), '# 索引\n', 'utf8');
fs.writeFileSync(path.join(fakeKb, 'log.md'), '# 日志\n', 'utf8');
fs.writeFileSync(
  path.join(fakeKb, 'wiki', 'topics', '违约金酌减规则.md'),
  '---\ntags: [合同纠纷, 违约金]\ncreated: 2026-12-01\nupdated: 2026-12-20\n---\n\n# 违约金酌减规则\n\n> 超过实际损失 30% 一般可认定为过高。\n\n参见 [[合同编通则解释]]。\n',
  'utf8',
);

const child = spawn(process.execPath, [SERVER], {
  env: {
    ...process.env,
    LAWDESK_HOME: fakeHome,
    LAWDESK_LIBRARY_ROOT: fakeLib,
    LAWDESK_KB_ROOT: fakeKb,
  },
  stdio: ['pipe', 'pipe', 'pipe'],
});

const pending = new Map();
let nextId = 1;
const rl = readline.createInterface({ input: child.stdout });
rl.on('line', (line) => {
  if (!line.trim()) return;
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  if (msg.id && pending.has(msg.id)) {
    const { resolve } = pending.get(msg.id);
    pending.delete(msg.id);
    resolve(msg);
  }
});

function rpc(method, params = {}) {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`RPC timeout: ${method}`));
    }, 15000);
    pending.set(id, {
      resolve: (msg) => { clearTimeout(timer); resolve(msg); },
    });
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

try {
  console.log('=== r-lawdesk v1.5–v1.8 MCP Integration Test ===');

  await test('initialize & tools/list under minimal / standard / full profiles', async () => {
    const init = await rpc('initialize', { protocolVersion: '2024-11-05', clientInfo: { name: 'test-client', version: '1.0' } });
    assert.equal(init.result.serverInfo.name, 'r-lawdesk');

    // minimal 档必须保持精简（不包含新工具）
    await call('lawdesk_settings', { tool_profile: 'minimal' });
    const minList = (await rpc('tools/list')).result.tools.map((t) => t.name);
    assert.ok(!minList.includes('contract_host_check'), 'minimal should hide write tools');
    assert.ok(!minList.includes('desensitize_pack'), 'minimal should hide maintenance tools');

    // standard 档暴露核心 write 工具（contract_host_check / kb_search 等），隐藏 maintenance（desensitize / bid_radar 等）
    await call('lawdesk_settings', { tool_profile: 'standard' });
    const stdList = (await rpc('tools/list')).result.tools.map((t) => t.name);
    assert.ok(stdList.includes('contract_host_check'), 'standard should expose contract_host_check');
    assert.ok(stdList.includes('kb_search'), 'standard should expose kb_search');
    assert.ok(!stdList.includes('desensitize_pack'), 'standard should keep desensitize_pack hidden by default');

    // full 档暴露全部工具
    await call('lawdesk_settings', { tool_profile: 'full' });
    const fullList = (await rpc('tools/list')).result.tools.map((t) => t.name);
    for (const expected of [
      'contract_host_check', 'delivery_check', 'desensitize_pack', 'desensitize_scan', 'desensitize_restore',
      'calendar_feishu_sync', 'calendar_feishu_status', 'kb_status', 'kb_index', 'kb_search', 'kb_read', 'kb_capture',
      'visual_render_timeline', 'visual_render_graph', 'visual_read_html',
      'bid_radar_list', 'bid_radar_rules', 'bid_radar_mark', 'bid_radar_to_project',
      'habit_diff_propose', 'habit_list', 'habit_confirm',
      'courier_track_list', 'courier_track_add', 'courier_track_update',
      'checklist_list', 'checklist_get',
    ]) {
      assert.ok(fullList.includes(expected), `full profile missing ${expected}`);
    }
  });

  await test('lawdesk_settings supports feishu_calendar, kb_root, bid_radar', async () => {
    const r = await call('lawdesk_settings', {
      feishu_calendar: { enabled: true, calendar_id: 'primary', on_close: 'mark', auto_sync: false },
      kb_root: fakeKb,
      bid_radar: { enabled: true, sources: ['dfmc', 'alphalawyer'], legal_only: true, keywords: ['法律', '律师', '诉讼'] },
    });
    assert.ok(!r.isError);
    assert.equal(r.structuredContent.feishu_calendar.enabled, true);
    assert.equal(r.structuredContent.feishu_calendar.on_close, 'mark');
    assert.equal(r.structuredContent.kb_root, fakeKb);
    assert.deepEqual(r.structuredContent.bid_radar.sources, ['dfmc', 'alphalawyer']);
    assert.equal(r.structuredContent.bid_radar.legal_only, true);
    assert.deepEqual(r.structuredContent.bid_radar.keywords, ['法律', '律师', '诉讼']);
  });

  await test('WP-01 contract_host_check detects RMB case + ratio + clause gap', async () => {
    const r = await call('contract_host_check', {
      text: '第一条 合同总价款为人民币 100,000 元（大写：壹拾伍万元整）。\n第二条 付款比例：首期 40%，尾款 65%。\n第四条 违约责任。',
    });
    assert.ok(!r.isError);
    assert.equal(r.structuredContent.ok, false);
    assert.ok(r.structuredContent.issues.length >= 3);
  });

  await test('WP-02 delivery_check catches residue and missing file', async () => {
    const r = await call('delivery_check', {
      files: [path.join(fakeLib, 'nonexistent.docx')],
      text: '根据 FACT-001 及 【待填】 所示，由 r-lawdesk 生成。',
    });
    assert.ok(!r.isError);
    assert.equal(r.structuredContent.passed, false);
    assert.ok(r.structuredContent.issues.some((i) => i.category === 'fake_delivery'));
    assert.ok(r.structuredContent.issues.some((i) => i.category === 'internal_residue'));
  });

  await test('WP-03 desensitize_pack/scan/restore strictly opt-in round-trip', async () => {
    const dsDir = path.join(fakeHome, 'desensitize');
    assert.equal(fs.existsSync(dsDir), false, 'desensitize dir must NOT exist before explicit invocation');

    const pack = await call('desensitize_pack', {
      text: '湖北恒通科技有限公司（案号：（2026）鄂01民初8888号）与张三签订协议。',
      vaultId: 'int-test-1',
    });
    assert.ok(!pack.isError);
    assert.ok(pack.structuredContent.masked.includes('[主体1]'));
    assert.ok(pack.structuredContent.count >= 2);

    const scan = await call('desensitize_scan', {
      text: `${pack.structuredContent.masked} 另注：恒通科技未付款。`,
      vaultId: 'int-test-1',
    });
    assert.ok(!scan.isError);
    assert.equal(scan.structuredContent.clean, false);

    const restore = await call('desensitize_restore', {
      text: pack.structuredContent.masked,
      vaultId: 'int-test-1',
    });
    assert.ok(!restore.isError);
    assert.ok(restore.structuredContent.restored.includes('湖北恒通科技有限公司'));
    assert.ok(restore.structuredContent.restored.includes('（2026）鄂01民初8888号'));
  });

  await test('WP-04 calendar_feishu_sync dryRun=true & calendar_feishu_status', async () => {
    const st = await call('calendar_feishu_status', { checkCli: false });
    assert.ok(!st.isError);
    assert.equal(st.structuredContent.mappedCount, 0);

    const sync = await call('calendar_feishu_sync', { dryRun: true });
    assert.ok(!sync.isError);
    assert.equal(sync.structuredContent.dryRun, true);
    assert.equal(typeof sync.structuredContent.created, 'number');
  });

  await test('WP-05 kb_status / kb_index / kb_search / kb_read / kb_capture', async () => {
    const idx = await call('kb_index', {});
    assert.ok(!idx.isError);
    assert.equal(idx.structuredContent.indexed, 1);

    const search = await call('kb_search', { query: '违约金', tag: '合同纠纷' });
    assert.ok(!search.isError);
    assert.equal(search.structuredContent.results.length, 1);
    assert.ok(search.structuredContent.results[0].path.endsWith('.md'));

    const rd = await call('kb_read', { path: search.structuredContent.results[0].path });
    assert.ok(!rd.isError);
    assert.ok(rd.structuredContent.page.content.includes('30%'));
    assert.ok(rd.structuredContent.page.outlinks.includes('合同编通则解释'));

    const cap = await call('kb_capture', {
      title: '担保追偿权时效',
      category: 'topics',
      content: '担保人承担担保责任后享有追偿权。',
      tags: ['担保', '时效'],
    });
    assert.ok(!cap.isError);
    assert.equal(cap.structuredContent.indexUpdated, true);
    assert.equal(cap.structuredContent.logUpdated, true);
  });

  await test('WP-06 visual_render_timeline / visual_render_graph / visual_read_html', async () => {
    const outHtml = path.join(fakeLib, 'timeline.html');
    const tl = await call('visual_render_timeline', {
      title: '测试案件时间轴',
      events: [{ date: '2026-01-10', title: '签订合同', party: '原告', stage: '签约', disputed: false }],
      outputPath: outHtml,
    });
    assert.ok(!tl.isError);
    assert.equal(tl.structuredContent.audit.pass, true);
    assert.ok(fs.existsSync(outHtml));

    // visual_read_html 为 APP_ONLY：模型侧无 __app_token 应被拦截，携带面板令牌则正常放行
    const blockedRd = await call('visual_read_html', { path: outHtml });
    assert.equal(blockedRd.isError, true, '无 __app_token 调用 APP_ONLY 工具 visual_read_html 应被拦截');
    const boardRes = await rpc('resources/read', { uri: 'ui://r-lawdesk/board.html' });
    const tokMatch = /window\.__LAWDESK_APP_TOKEN__="([0-9a-f]{32})"/.exec(boardRes.result.contents[0].text);
    assert.ok(tokMatch, 'resources/read 应注入 __LAWDESK_APP_TOKEN__');
    const rd = await call('visual_read_html', { path: outHtml, __app_token: tokMatch[1] });
    assert.ok(!rd.isError, rd.content[0]?.text);
    assert.equal(rd.structuredContent.audit.pass, true);
    assert.ok(rd.structuredContent.html.includes('测试案件时间轴'));

    const gr = await call('visual_render_graph', {
      title: '测试关系图',
      nodes: [{ id: 'A', label: '原告', type: 'party' }, { id: 'B', label: '被告', type: 'party' }],
      edges: [{ from: 'A', to: 'B', label: '买卖合同' }],
    });
    assert.ok(!gr.isError);
    assert.equal(gr.structuredContent.audit.pass, true);
  });

  await test('WP-07 bid_radar_rules & bid_radar_list', async () => {
    const rSave = await call('bid_radar_rules', {
      keywords: ['常年法律顾问', '诉讼代理'],
      regions: ['湖北'],
      minBudget: 200000,
      excludeWords: ['物业'],
    });
    assert.ok(!rSave.isError);
    assert.ok(rSave.structuredContent.rules.length >= 1);

    const list = await call('bid_radar_list', {});
    assert.ok(!list.isError);
    assert.ok(Array.isArray(list.structuredContent.notices));
    assert.ok(Array.isArray(list.structuredContent.rules.keywords));
  });

  await test('WP-09 habit_diff_propose / habit_confirm / habit_list', async () => {
    const prop = await call('habit_diff_propose', {
      draftText: '值得注意的是，贵公司应当按约支付。需要指出的是，贵公司不得违约。',
      finalText: '贵司应按约支付。贵司不得违约。',
    });
    assert.ok(!prop.isError);
    assert.ok(prop.structuredContent.proposals.length >= 1);
    assert.ok(prop.structuredContent.proposals[0].reason, 'UI expects reason field');

    const conf = await call('habit_confirm', { proposal: prop.structuredContent.proposals[0] });
    assert.ok(!conf.isError);
    assert.equal(conf.structuredContent.total, 1);

    const list = await call('habit_list', {});
    assert.ok(!list.isError);
    assert.equal(list.structuredContent.habits.length, 1);
    assert.ok(list.structuredContent.promptBlock.includes('律师个人写作与改稿偏好'));
  });

  await test('WP-10 courier_track_add/list/update & checklist_list/get', async () => {
    const add = await call('courier_track_add', {
      carrier: '顺丰',
      trackingNo: 'SF1234567890123',
      stage: '立案邮寄',
      note: '寄往武汉中院',
    });
    assert.ok(!add.isError);
    const id = add.structuredContent.record.id;

    const upd = await call('courier_track_update', { id, status: 'delivered', signedBy: '立案庭收发室' });
    assert.ok(!upd.isError);
    assert.equal(upd.structuredContent.record.status, 'delivered');

    const list = await call('courier_track_list', {});
    assert.ok(!list.isError);
    assert.equal(list.structuredContent.items.length, 1);
    assert.equal(list.structuredContent.items[0].trackingNo, 'SF1234567890123');

    const cls = await call('checklist_list', {});
    assert.ok(!cls.isError);
    assert.equal(cls.structuredContent.checklists.length, 5);

    const cl = await call('checklist_get', { id: '民间借贷纠纷' });
    assert.ok(!cl.isError);
    assert.ok(cl.structuredContent.checklist.sections.length >= 4);
  });

  console.log(`\nIntegration Test Summary: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exitCode = 1;
} finally {
  child.stdin.end();
  child.kill();
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}
