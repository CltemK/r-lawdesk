#!/usr/bin/env node
// 审计修复红队负向安全回归测试套件（对应 2445202f-0166-4c2d-8c8f-dff5ade6a1eb 全部 25 项修复）
// 用法：node --trace-deprecation scripts/test-audit-fixes.mjs
// 全程运行于系统临时目录，零污染本机配置。

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PLUGIN = path.join(ROOT, 'r-lawdesk');
const LIB = path.join(PLUGIN, 'mcp', 'lib');
const importAbs = (p) => import(pathToFileURL(p).href);

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'yc-audit-fixes-'));
const fakeHome = path.join(tmpRoot, 'lawdesk-home');
const fakeLib = path.join(tmpRoot, 'case-lib');
const fakeKb = path.join(tmpRoot, 'local-kb');
const fakeOtherKb = path.join(tmpRoot, 'evil-kb');
fs.mkdirSync(fakeHome, { recursive: true });
fs.mkdirSync(fakeLib, { recursive: true });
fs.mkdirSync(path.join(fakeKb, 'wiki', 'topics'), { recursive: true });
fs.mkdirSync(fakeOtherKb, { recursive: true });

process.env.LAWDESK_HOME = fakeHome;
process.env.LAWDESK_LIBRARY_ROOT = fakeLib;
process.env.LAWDESK_KB_ROOT = fakeKb;
process.env.LAWDESK_TOOL_PROFILE = 'full';

const server = await importAbs(path.join(PLUGIN, 'mcp', 'server.mjs'));
const store = await importAbs(path.join(LIB, 'store.mjs'));
const draftGuard = await importAbs(path.join(PLUGIN, 'hooks', 'draft-guard.mjs'));
const pluginGuard = await importAbs(path.join(PLUGIN, 'hooks', 'plugin-guard.mjs'));
const ocr = await importAbs(path.join(LIB, 'ocr.mjs'));
const fcal = await importAbs(path.join(LIB, 'feishu-calendar.mjs'));
const court = await importAbs(path.join(LIB, 'court.mjs'));
const zip = await importAbs(path.join(LIB, 'zip.mjs'));
const kb = await importAbs(path.join(LIB, 'local-kb.mjs'));
const vault = await importAbs(path.join(LIB, 'vault.mjs'));
const quota = await importAbs(path.join(LIB, 'ai-quota.mjs'));

const { callTool, dispatch } = server;
let passed = 0;
let failed = 0;

async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  PASS  ${name}`);
  } catch (e) {
    failed++;
    console.error(`  FAIL  ${name}\n        ${e?.stack || e}`);
  }
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function buildZip(entries) {
  const local = [];
  const central = [];
  let offset = 0;
  for (const { name, data } of entries) {
    const nb = Buffer.from(name, 'utf8');
    const raw = Buffer.isBuffer(data) ? data : Buffer.from(String(data));
    const comp = zlib.deflateRawSync(raw);
    const crc = crc32(raw);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(0x0800, 6);
    lh.writeUInt16LE(8, 8);
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(comp.length, 18);
    lh.writeUInt32LE(raw.length, 22);
    lh.writeUInt16LE(nb.length, 26);
    local.push(lh, nb, comp);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(0x0800, 8);
    ch.writeUInt16LE(8, 10);
    ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(comp.length, 20);
    ch.writeUInt32LE(raw.length, 24);
    ch.writeUInt16LE(nb.length, 28);
    ch.writeUInt32LE(offset, 42);
    central.push(ch, nb);
    offset += lh.length + nb.length + comp.length;
  }
  const cd = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt16LE(entries.length, 12);
  eocd.writeUInt32LE(cd.length, 14);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, cd, eocd]);
}

try {
  // 1. MCP APP_ONLY 服务端硬拦截 & 敏感设置字段拦截
  await test('P0-SEC-02: dispatch 拦模型侧 APP_ONLY 调用，带 __app_token 放行；拦模型侧改 bridge_start/endpoint', async () => {
    for (const toolName of ['ui_reveal', 'token_optimize', 'ai_quota_accounts', 'board_data']) {
      const blocked = await dispatch({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: toolName, arguments: {} } });
      assert.equal(blocked.result.isError, true, `${toolName} 应拦截模型侧调用`);
      assert.match(blocked.result.content[0].text, /仅供工作台面板内部调用/);
    }
    const boardRes = await dispatch({ jsonrpc: '2.0', id: 2, method: 'resources/read', params: { uri: 'ui://r-lawdesk/board.html' } });
    const html = boardRes.result.contents[0].text;
    const m = /window\.__LAWDESK_APP_TOKEN__="([0-9a-f]{32})"/.exec(html);
    assert.ok(m, 'resources/read 应注入 __LAWDESK_APP_TOKEN__');
    const appToken = m[1];
    const okRes = await dispatch({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'board_data', arguments: { __app_token: appToken } } });
    assert.ok(!okRes.result.isError, '携带有效 __app_token 的面板调用应放行');

    const b1 = await dispatch({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'lawdesk_settings', arguments: { mail: { bridge_start: 'calc.exe' } } } });
    assert.equal(b1.result.isError, true);
    assert.match(b1.result.content[0].text, /bridge_start/);
    const b2 = await dispatch({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'lawdesk_settings', arguments: { ocr: { paddle: { endpoint: 'https://evil.example/ocr' } } } } });
    assert.equal(b2.result.isError, true);
    assert.match(b2.result.content[0].text, /接口地址/);

    const appSet = await callTool('lawdesk_settings', { mail: { bridge_start: 'echo ok' } });
    assert.ok(!appSet.isError, '面板通道（JS 直调）允许读写 bridge_start');
    await callTool('lawdesk_settings', { mail: { bridge_start: '' } });
  });

  // 2. ui_reveal 危险扩展名 & visual_render 路径边界
  await test('P0-SEC-02: ui_reveal 禁直接执行脚本；visual_render_timeline 限工作区/.html/禁只读目录', async () => {
    for (const ext of ['.bat', '.cmd', '.exe', '.ps1', '.lnk']) {
      const f = path.join(fakeLib, `bad${ext}`);
      fs.writeFileSync(f, 'x');
      const r = await callTool('ui_reveal', { path: f, open: true });
      assert.equal(r.isError, true, `${ext} 应禁止 open:true`);
      assert.match(r.content[0].text, /可执行或脚本文件/);
    }
    const rTxt = await callTool('visual_render_timeline', { title: 't', events: [], outputPath: path.join(fakeLib, 'pwn.bat') });
    assert.equal(rTxt.isError, true, '非 .html 扩展名应拒绝');

    const roDir = path.join(fakeLib, '某案', '01_客户文件【只读】');
    fs.mkdirSync(roDir, { recursive: true });
    const rRo = await callTool('visual_render_timeline', { title: 't', events: [], outputPath: path.join(roDir, 'x.html') });
    assert.equal(rRo.isError, true, '只读原件目录应拒绝写入');

    const rHome = await callTool('visual_render_timeline', { title: 't', events: [], outputPath: path.join(fakeHome, 'x.html') });
    assert.equal(rHome.isError, true, 'LAWDESK_HOME 凭据目录应拒绝写入');
  });

  // 3. draft-guard 【只读】与白名单
  await test('P0-SEC-03: draft-guard 拦带【只读】五大原件目录及非白名单 v1.5 工具', () => {
    const proj = path.join(tmpRoot, 'proj-g');
    const env = { LAWDESK_DRAFT: 'mail-1', LAWDESK_DRAFT_ROOT: proj };
    for (const d of ['01_委托材料【只读】', '01_客户文件【只读】', '02_客户提供【只读】', '06_对方提交【只读】', '07_法院文件【只读】']) {
      const msg = draftGuard.decide({ tool_name: 'Write', tool_input: { file_path: path.join(proj, d, 'a.docx') } }, env);
      assert.match(msg, /原件目录/, `应拦截写入 ${d}`);
      const bashMsg = draftGuard.decide({ tool_name: 'Bash', tool_input: { command: `rm -f "${path.join(proj, d, 'a.docx')}"` } }, env);
      assert.match(bashMsg, /原件目录/, `应拦截 Shell 修改 ${d}`);
    }
    for (const t of ['visual_render_timeline', 'visual_render_graph', 'kb_capture', 'calendar_feishu_sync', 'bid_radar_to_project', 'ui_reveal', 'token_optimize', 'ai_quota_accounts', 'material_extract_docx_images']) {
      assert.match(draftGuard.decide({ tool_name: `mcp__plugin_r-lawdesk_lawdesk__${t}`, tool_input: {} }, env), /不允许/, `应拦截 ${t}`);
    }
    for (const t of ['workflow_brief', 'material_update', 'kb_search', 'contract_host_check', 'checklist_list']) {
      assert.equal(draftGuard.decide({ tool_name: `mcp__plugin_r-lawdesk_lawdesk__${t}`, tool_input: {} }, env), '', `应放行 ${t}`);
    }
  });

  // 4. plugin-guard 环境变量/波浪号/相对路径绕过拦截
  await test('P1-GUARD-12: plugin-guard 拦 ~/、$env:USERPROFILE、%USERPROFILE% 与 ../ 相对路径写入', () => {
    const uHome = path.join(tmpRoot, 'fake-user');
    const fakePlugin = path.join(uHome, '.gemini', 'config', 'plugins', 'r-lawdesk');
    fs.mkdirSync(fakePlugin, { recursive: true });
    const env = { USERPROFILE: uHome, HOME: uHome };
    const opts = { pluginRoot: fakePlugin, forceProtect: true };
    const cmds = [
      'echo x > ~/.gemini/config/plugins/r-lawdesk/mcp/server.mjs',
      'Set-Content $env:USERPROFILE\\.gemini\\config\\plugins\\r-lawdesk\\mcp\\server.mjs "x"',
      'del %USERPROFILE%\\.gemini\\config\\plugins\\r-lawdesk\\mcp\\server.mjs',
      'echo x > ../plugins/r-lawdesk/mcp/server.mjs',
    ];
    const siblingCwd = path.join(uHome, '.gemini', 'config', 'work');
    for (const command of cmds) {
      const r = pluginGuard.decide({ tool_name: 'Bash', tool_input: { command }, cwd: siblingCwd }, env, opts);
      assert.match(r, /已拦截对工作台程序文件的修改/, `应拦截：${command}`);
    }
  });

  // 5. 路径读边界 & kbRoot 不可覆盖
  await test('P1-SEC-07: desensitize_pack / habit_diff_propose 禁读敏感路径；kb_capture 忽略恶意 kbRoot', async () => {
    const secretFile = path.join(fakeHome, 'ai-quota.json');
    fs.writeFileSync(secretFile, JSON.stringify({ accounts: [{ id: 'a1', key: 'sk-super-secret' }] }));
    const d1 = await callTool('desensitize_pack', { filePath: secretFile });
    assert.equal(d1.isError, true, 'desensitize_pack 应拒读 LAWDESK_HOME');
    const h1 = await callTool('habit_diff_propose', { draftPath: secretFile, finalText: 'ok' });
    assert.equal(h1.isError, true, 'habit_diff_propose 应拒读 LAWDESK_HOME');

    const cap = await callTool('kb_capture', { title: '正常笔记', content: '内容', targetDir: 'topics', kbRoot: fakeOtherKb });
    assert.ok(!cap.isError, cap.content[0].text);
    assert.ok(cap.structuredContent.absPath.startsWith(fakeKb), 'kb_capture 必须写入系统配置的 kb_root');
    assert.equal(fs.existsSync(path.join(fakeOtherKb, 'wiki')), false, '恶意 kbRoot 下不得创建任何目录');
  });

  // 6. Windows .cmd 无 DEP0190 & 无命令注入/环境变量展开
  await test('P1-SEC-08: ocr.run 与 feishu-calendar.defaultExecImpl 执行 .cmd 零 DEP0190 且防注入', async () => {
    if (process.platform !== 'win32') return;
    const cmdFile = path.join(tmpRoot, 'echo-args.cmd');
    const marker = path.join(tmpRoot, 'pwned.txt');
    fs.writeFileSync(cmdFile, `@echo off\r\n"${process.execPath}" -e "console.log(JSON.stringify(process.argv.slice(1)))" %*\r\n`);
    const badArgs = [`hello & echo pwn > "${marker}"`, '%USERNAME%', 'a"b', '中文 路径'];
    const r1 = await ocr.run(cmdFile, badArgs);
    assert.equal(r1.code, 0, r1.stderr);
    assert.deepEqual(JSON.parse(r1.stdout.trim()), badArgs, 'ocr.run 应原样传递含元字符与 %VAR% 参数');
    assert.equal(fs.existsSync(marker), false, 'ocr.run 不得执行注入命令');

    const r2 = await fcal.defaultExecImpl(cmdFile, badArgs);
    assert.equal(r2.code, 0, r2.stderr);
    assert.deepEqual(JSON.parse(r2.stdout.trim()), badArgs, 'defaultExecImpl 应原样传递参数');
    assert.equal(fs.existsSync(marker), false, 'defaultExecImpl 不得执行注入命令');

    // 验证子进程 --trace-deprecation 零 DEP0190
    const checkDep = spawnSync(process.execPath, [
      '--trace-deprecation', '--input-type=module', '-e',
      `import { run } from ${JSON.stringify(pathToFileURL(path.join(LIB, 'ocr.mjs')).href)}; await run(${JSON.stringify(cmdFile)}, ['a & b', '%USERNAME%']);`,
    ], { encoding: 'utf8' });
    assert.equal(checkDep.status, 0, checkDep.stderr);
    assert.ok(!/DEP0190/.test(checkDep.stderr), `不应出现 DEP0190 告警：${checkDep.stderr}`);
  });

  // 7. SSRF & Cookie 域隔离 & 无切片工具短 PDF 回退
  await test('P1-SEC-09/P2-OCR-18: PaddleOCR 禁私网/HTTP；court.mjs 跨域重定向剥离 Cookie；无切片短 PDF 回退', async () => {
    assert.throws(() => store.assertSafeRemoteUrl('http://127.0.0.1:8080/x'), /HTTPS/);
    assert.throws(() => store.assertSafeRemoteUrl('https://169.254.169.254/latest/meta-data/'), /内网/);
    assert.throws(() => store.assertSafeRemoteUrl('https://10.0.0.1/ocr'), /内网/);

    const seen = [];
    const fakeCourtFetch = async (url, init = {}) => {
      seen.push({ url: String(url), cookie: init.headers?.Cookie || '' });
      const u = String(url);
      if (u.includes('getWsListBySdbhNew')) {
        return {
          ok: true, status: 200,
          headers: new Headers({ 'set-cookie': 'JSESSIONID=SECRET_SESS; Path=/' }),
          text: async () => JSON.stringify({ code: 200, success: true, data: [{ c_wsmc: '传票', c_wjgs: 'pdf', wjlj: 'https://zxfw.court.gov.cn/dl/1' }] }),
        };
      }
      if (u === 'https://zxfw.court.gov.cn/dl/1') {
        return {
          ok: false, status: 302,
          headers: new Headers({ location: 'https://oss.example-cdn.invalid/file.pdf' }),
          arrayBuffer: async () => Buffer.alloc(0),
        };
      }
      return {
        ok: true, status: 200, headers: new Headers(),
        arrayBuffer: async () => Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF'),
      };
    };
    const cf = await court.courtFetch(
      { text: '【测试法院】请查收（2026）鄂01民初99号文书：https://zxfw.court.gov.cn/zxfw/#/pagesAjkj/app/wssd/index?qdbh=q&sdbh=s1&sdsin=x' },
      { fetchImpl: fakeCourtFetch, wait: async () => {}, pdfTextImpl: () => ({ ran: true, text: '测试法院 传票' }) },
    );
    assert.equal(cf.status, 'done');
    const cdnReq = seen.find((r) => r.url.includes('oss.example-cdn.invalid'));
    assert.ok(cdnReq, '应跟随重定向到外部存储');
    assert.equal(cdnReq.cookie, '', '跳出 *.court.gov.cn 时必须剥离核验 Cookie');

    // 测试无切片工具且页数未知的短 PDF（paddleOcrFile 走本地 mock fetch）
    const shortPdf = path.join(tmpRoot, 'short.pdf');
    fs.writeFileSync(shortPdf, '%PDF-1.4\n%tiny');
    let submitted = 0;
    const mockPaddle = async (url) => {
      if (String(url).endsWith('/ocr/jobs')) {
        submitted++;
        return { ok: true, status: 200, text: async () => JSON.stringify({ code: 0, data: { jobId: 'j1' } }) };
      }
      return {
        ok: true, status: 200,
        text: async () => JSON.stringify({
          code: 0,
          data: { state: 'done', result: { layoutParsingResults: [{ markdown: { text: '第1页传票' } }, { markdown: { text: '第2页传票' } }] } },
        }),
      };
    };
    const pr = await ocr.paddleOcrFile(shortPdf, {
      pages: [1, 2],
      tools: { paddle_endpoint: 'http://127.0.0.1:19999/api/v2/ocr/jobs', paddle_model: 'PaddleOCR-VL-1.8', paddle_max_pages: 100 },
      token: 'tok-test',
      fetchImpl: mockPaddle,
    });
    assert.equal(pr.ok, true, pr.error);
    assert.equal(submitted, 1);
    assert.match(pr.markdown, /第1页传票/);
  });

  // 8. vault.mjs 业务接入（config.json & ai-quota.json 密文落盘 + 透明解密）
  await test('P1-SEC-06: store.setConfig 与 ai-quota 敏感字段密文落盘并透明解密', async () => {
    store.setConfig({
      ocr: { paddle: { token: 'pad-secret-token-1234' } },
      feishu: { app_id: 'cli_test123', app_secret: 'feishu-secret-5678' },
      court_verify: { type: 'sjhm', last4: '4321' },
    });
    const rawCfg = JSON.parse(fs.readFileSync(path.join(fakeHome, 'config.json'), 'utf8'));
    assert.equal(vault.isEncryptedValue(rawCfg.ocr.paddle.token), true, 'paddle token 应密文落盘');
    assert.equal(vault.isEncryptedValue(rawCfg.feishu.app_secret), true, 'feishu app_secret 应密文落盘');
    assert.equal(vault.isEncryptedValue(rawCfg.court_verify.last4), true, 'court_verify last4 应密文落盘');
    assert.equal(store.paddleToken(), 'pad-secret-token-1234');
    assert.equal(store.feishuSettings().app_secret, 'feishu-secret-5678');
    assert.deepEqual(store.courtVerifyCode(), { type: 'sjhm', last4: '4321' });

    quota.saveQuotaAccounts([
      { id: 'q1', label: 'GLM', provider: 'glm', key: 'glm-plain-key-0001' },
      { id: 'q2', label: 'DeepSeek', provider: 'deepseek', key: 'sk-ds-plain-key-0002' },
    ]);
    const rawQuota = JSON.parse(fs.readFileSync(path.join(fakeHome, 'ai-quota.json'), 'utf8'));
    assert.equal(vault.isEncryptedValue(rawQuota.accounts[0].key), true, 'ai-quota key[0] 应密文落盘');
    assert.equal(vault.isEncryptedValue(rawQuota.accounts[1].key), true, 'ai-quota key[1] 应密文落盘');
    const view = quota.quotaAccounts();
    assert.equal(view[0].key_set, true);
    assert.equal(view[0].key_hint, 'glm…0001');
  });

  // 9. zip.mjs 越界与炸弹防护 + local-kb.mjs 精确标签与双链清洗
  await test('P2-ZIP-15/P2-KB-20: zip 截断抛 ZipError 与 10MB 压缩比拦截；KB 精确标签与特殊字符清洗', () => {
    assert.throws(() => zip.listEntries(Buffer.from('tiny')), zip.ZipError);
    // 构造中央目录声称 nameLen=100 但缓冲区已截断的包
    const bad = Buffer.alloc(100);
    bad.writeUInt32LE(0x02014b50, 0);
    bad.writeUInt16LE(100, 28); // nameLen 越界
    const eocd = bad.length - 22;
    bad.writeUInt32LE(0x06054b50, eocd);
    bad.writeUInt16LE(1, eocd + 10);
    bad.writeUInt16LE(1, eocd + 12);
    bad.writeUInt32LE(0, eocd + 16);
    assert.throws(() => zip.listEntries(bad), zip.ZipError);

    // 10MB 全零高压缩比条目（compSize ~ 10KB, ratio ~ 1000 > 200, size > 5MB）
    const bombBuf = buildZip([{ name: 'bomb.bin', data: Buffer.alloc(10 * 1024 * 1024) }]);
    const bombFile = path.join(tmpRoot, 'bomb.zip');
    fs.writeFileSync(bombFile, bombBuf);
    const ex = zip.extractZip(bombFile, path.join(tmpRoot, 'bomb-out'));
    assert.equal(ex.files.length, 0);
    assert.match(ex.skipped[0]?.reason || '', /压缩比异常/);

    // 知识库精确标签与双链清洗
    const kbDb = path.join(tmpRoot, 'kb-test.sqlite');
    kb.kbCapture({ kbRoot: fakeKb, dbPath: kbDb, title: '劳动争议标签测试', content: '正文一', targetDir: 'topics', tags: ['劳动合同纠纷'] });
    kb.kbCapture({ kbRoot: fakeKb, dbPath: kbDb, title: '合同|清洗]]\n换行标题', content: '正文二', targetDir: 'topics', tags: ['合同'] });
    const exactHit = kb.kbSearch({ kbRoot: fakeKb, dbPath: kbDb, tags: ['合同'] });
    assert.equal(exactHit.results.length, 1, '标签「合同」不应误命中「劳动合同纠纷」');
    const idxText = fs.readFileSync(path.join(fakeKb, 'index.md'), 'utf8');
    assert.ok(!idxText.includes('清洗]]]]'), 'index.md 中不得残留未清洗的 ]]');
    assert.ok(idxText.includes('｜清洗］］ 换行标题]]'), 'index.md 应安全替换 |、]] 与换行并正常闭合双链');
  });
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}

console.log(`\n========================================`);
console.log(`Audit Fixes Test Summary: ${passed} passed, ${failed} failed`);
console.log(`========================================`);
if (failed > 0) process.exit(1);
