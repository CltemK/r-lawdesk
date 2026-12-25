// Wave 1 Track A 自动化测试套件：覆盖 WP-01/02/03/09/11 全部 5 个护栏与安全模块
// 用法：node scripts/test-guards.mjs（全临时目录运行，零污染，零外部依赖）

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LIB = path.join(ROOT, 'r-lawdesk', 'mcp', 'lib');
const importAbs = (p) => import(pathToFileURL(p).href);

const { checkContract, chineseAmountToNumber } = await importAbs(path.join(LIB, 'contract-check.mjs'));
const { runDeliveryCheck } = await importAbs(path.join(LIB, 'delivery-gate.mjs'));
const { desensitizePack, desensitizeScan, desensitizeRestore } = await importAbs(path.join(LIB, 'desensitize.mjs'));
const { habitDiffPropose, habitList, habitConfirm, habitPromptBlock } = await importAbs(path.join(LIB, 'habits.mjs'));
const {
  encryptSecret,
  decryptSecret,
  isEncryptedValue,
  maskSecret,
  protectObject,
  unprotectObject,
  migratePlaintextJson,
} = await importAbs(path.join(LIB, 'vault.mjs'));

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'yc-guards-test-'));

// ------------------------------------------------------------------ 极简 ZIP/DOCX 构造器（测试用）

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function buildZip(entries) {
  const localChunks = [];
  const centralChunks = [];
  let offset = 0;

  for (const { name, data } of entries) {
    const nameBuf = Buffer.from(name, 'utf8');
    const rawBuf = Buffer.isBuffer(data) ? data : Buffer.from(String(data), 'utf8');
    const compBuf = zlib.deflateRawSync(rawBuf);
    const crc = crc32(rawBuf);

    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(0x0800, 6); // UTF-8
    lh.writeUInt16LE(8, 8); // deflate
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(compBuf.length, 18);
    lh.writeUInt32LE(rawBuf.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    lh.writeUInt16LE(0, 28);
    localChunks.push(lh, nameBuf, compBuf);

    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(0x0800, 8);
    ch.writeUInt16LE(8, 10);
    ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(compBuf.length, 20);
    ch.writeUInt32LE(rawBuf.length, 24);
    ch.writeUInt16LE(nameBuf.length, 28);
    ch.writeUInt16LE(0, 30);
    ch.writeUInt16LE(0, 32);
    ch.writeUInt32LE(offset, 42);
    centralChunks.push(ch, nameBuf);

    offset += lh.length + nameBuf.length + compBuf.length;
  }

  const centralBuf = Buffer.concat(centralChunks);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);

  return Buffer.concat([...localChunks, centralBuf, eocd]);
}

function buildMinimalDocx(filePath, paragraphs = [], tables = []) {
  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const pXml = paragraphs
    .map((p) => `<w:p><w:r><w:t>${esc(p)}</w:t></w:r></w:p>`)
    .join('');
  const tblXml = tables
    .map(
      (rows) =>
        `<w:tbl>${rows
          .map(
            (row) =>
              `<w:tr>${row
                .map((cell) => `<w:tc><w:p><w:r><w:t>${esc(cell)}</w:t></w:r></w:p></w:tc>`)
                .join('')}</w:tr>`,
          )
          .join('')}</w:tbl>`,
    )
    .join('');
  const docXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>${pXml}${tblXml}</w:body>
</w:document>`;
  const buf = buildZip([{ name: 'word/document.xml', data: docXml }]);
  fs.writeFileSync(filePath, buf);
}

// ------------------------------------------------------------------ 测试运行器

let passed = 0;
let failed = 0;

function test(name, fn) {
  try {
    fn();
    passed++;
    console.log(`  [PASS] ${name}`);
  } catch (err) {
    failed++;
    console.error(`  [FAIL] ${name}`);
    console.error(`         ${err.stack || err.message}`);
  }
}

try {
  // ====================================================================
  // 1. WP-01: contract-check.mjs
  // ====================================================================
  console.log('\n[1/5] WP-01 contract-check.mjs');

  test('chineseAmountToNumber 准确解析复杂大写金额', () => {
    assert.equal(chineseAmountToNumber('人民币壹拾万元整').value, 100000);
    assert.equal(chineseAmountToNumber('壹亿贰仟叁佰肆拾伍万陆仟柒佰捌拾玖元伍角陆分').value, 123456789.56);
    assert.equal(chineseAmountToNumber('伍拾万零叁佰元整').value, 500300);
    assert.equal(chineseAmountToNumber('叁佰伍拾元零伍分').value, 350.05);
    assert.equal(chineseAmountToNumber('拾万元整').value, 100000);
  });

  test('合规合同零报错（含外部法条引用与违约金税率不误报）', () => {
    const cleanContract = `
技术开发合同

第一条 合同标的
本合同服务范围详见附件一和附件二。

第二条 合同价款与支付
本合同总金额为人民币 100,000.00 元（大写：人民币壹拾万元整）。
具体分期支付如下：
1. 第一期：合同签订后 5 日内支付 30%，即 30,000.00 元；
2. 第二期：验收合格后 10 日内支付 60%，即 60,000.00 元；
3. 第三期：质保期满后支付 10%，即 10,000.00 元。

第三条 违约责任
逾期付款的，违约金按每日 0.05% 计算；适用增值税税率 6%。依据《民法典》第584条及本合同第二条承担责任。

| 项目 | 单价 | 数量 | 金额 |
| --- | --- | --- | --- |
| 模块A | 20000 | 2 | 40000 |
| 模块B | 30000 | 2 | 60000 |
| 合计 | | | 100000 |

附件清单：
附件一：技术需求说明书
附件二：验收标准
`;
    const res = checkContract({ text: cleanContract });
    assert.equal(res.ok, true, `预期无错误，实际: ${JSON.stringify(res.issues)}`);
    assert.equal(res.summary.errorCount, 0);
  });

  // 10 类故意错误样本（验收标准：检出率 100%）
  test('错误样本 #1：人民币大小写不符（小写在左）', () => {
    const res = checkContract({ text: '第一条 价款\n合同价款为人民币 100,000.00 元（大写：人民币壹拾伍万元整）。' });
    assert.equal(res.ok, false);
    assert.ok(res.issues.some((i) => i.code === 'RMB_CASE_MISMATCH'));
  });

  test('错误样本 #2：人民币大小写不符（大写在左）', () => {
    const res = checkContract({ text: '第一条 价款\n大写：人民币贰拾万元整（小写：¥180,000.00元）。' });
    assert.equal(res.ok, false);
    assert.ok(res.issues.some((i) => i.code === 'RMB_CASE_MISMATCH'));
  });

  test('错误样本 #3：分期付款金额汇总与合同总额不符', () => {
    const text = `
第一条 价款
合同总金额为 100万元。
其中：
1. 第一期支付 40万元；
2. 第二期支付 40万元；
3. 第三期支付 25万元。
`;
    const res = checkContract({ text });
    assert.equal(res.ok, false);
    assert.ok(res.issues.some((i) => i.code === 'AMOUNT_SUM_MISMATCH'));
  });

  test('错误样本 #4：单段内联「其中：」分项之和与总额不符', () => {
    const text = '第一条 费用\n本协议服务费总计 50,000元，其中：基础咨询费 30,000元，差旅补贴 15,000元。';
    const res = checkContract({ text });
    assert.equal(res.ok, false);
    assert.ok(res.issues.some((i) => i.code === 'AMOUNT_SUM_MISMATCH'));
  });

  test('错误样本 #5：股权/付款比例加总为 105%（!= 100%）', () => {
    const text = `
第一条 股权结构
甲方持股比例为 60%，乙方持股比例为 45%。
`;
    const res = checkContract({ text });
    assert.equal(res.ok, false);
    assert.ok(res.issues.some((i) => i.code === 'RATIO_SUM_MISMATCH' && i.actual === 105));
  });

  test('错误样本 #6：条款编号断号（缺第三条）', () => {
    const text = `
第一条 总则
第二条 标的
第四条 违约责任
`;
    const res = checkContract({ text });
    assert.equal(res.ok, false);
    assert.ok(res.issues.some((i) => i.code === 'CLAUSE_NUMBER_GAP'));
  });

  test('错误样本 #7：条款编号重复（两个第二条）', () => {
    const text = `
第一条 总则
第二条 价款
第二条 交付
第三条 违约责任
`;
    const res = checkContract({ text });
    assert.equal(res.ok, false);
    assert.ok(res.issues.some((i) => i.code === 'CLAUSE_NUMBER_DUPLICATE'));
  });

  test('错误样本 #8：交叉引用断链（引用不存在的第九条）', () => {
    const text = `
第一条 总则
第二条 标的
第三条 违约责任
如乙方违约，依照本合同第九条承担赔偿责任。
`;
    const res = checkContract({ text });
    assert.equal(res.ok, false);
    assert.ok(res.issues.some((i) => i.code === 'CROSS_REF_BROKEN'));
  });

  test('错误样本 #9：正文提及附件三但附件清单缺失', () => {
    const text = `
第一条 标的
产品清单见附件一，保密协议见附件三。

附件清单：
附件一：产品清单
附件二：付款账户信息
`;
    const res = checkContract({ text });
    assert.equal(res.ok, false);
    assert.ok(res.issues.some((i) => i.code === 'ATTACHMENT_MISSING' && i.expected === '附件3'));
    assert.ok(res.issues.some((i) => i.code === 'ATTACHMENT_UNREFERENCED'));
  });

  test('错误样本 #10：表格行内单价×数量错误 + 小计/合计验算错误', () => {
    const text = `
| 名称 | 单价 | 数量 | 金额 |
| --- | --- | --- | --- |
| 服务器 | 10000 | 3 | 32000 |
| 交换机 | 5000 | 2 | 10000 |
| 小计 | | | 45000 |
| 合计 | | | 50000 |
`;
    const res = checkContract({ text });
    assert.equal(res.ok, false);
    assert.ok(res.issues.some((i) => i.code === 'TABLE_ROW_CALC_MISMATCH'));
    assert.ok(res.issues.some((i) => i.code === 'TABLE_SUBTOTAL_MISMATCH'));
    assert.ok(res.issues.some((i) => i.code === 'TABLE_TOTAL_MISMATCH'));
  });

  test('支持真实 .docx 内存解包与表格/大小写核验', () => {
    const docxPath = path.join(tmpRoot, 'sample-contract.docx');
    buildMinimalDocx(
      docxPath,
      [
        '第一条 价款',
        '本合同总金额为人民币 80,000.00 元（大写：人民币玖万元整）。',
        '第三条 争议解决',
      ],
      [
        [
          ['品名', '单价', '数量', '金额'],
          ['设备A', '20000', '2', '40000'],
          ['设备B', '15000', '2', '30000'],
          ['合计', '', '', '80000'],
        ],
      ],
    );
    const res = checkContract({ filePath: docxPath });
    assert.equal(res.ok, false);
    assert.ok(res.issues.some((i) => i.code === 'RMB_CASE_MISMATCH'));
    assert.ok(res.issues.some((i) => i.code === 'CLAUSE_NUMBER_GAP'));
    assert.ok(res.issues.some((i) => i.code === 'TABLE_TOTAL_MISMATCH'));
  });

  // ====================================================================
  // 2. WP-02: delivery-gate.mjs
  // ====================================================================
  console.log('\n[2/5] WP-02 delivery-gate.mjs');

  const matterDir = path.join(tmpRoot, 'case-alpha');
  fs.mkdirSync(path.join(matterDir, '05_法律文书'), { recursive: true });
  fs.writeFileSync(
    path.join(matterDir, 'matter.json'),
    JSON.stringify(
      {
        matter: { id: 'M-2026-001', title: '甲贸易诉湖北恒通买卖合同纠纷', type: 'litigation' },
        engagement: {
          client: '湖北恒通科技有限公司',
          role: '被告',
          opponents: ['甲乙丙贸易有限公司'],
        },
      },
      null,
      2,
    ),
    'utf8',
  );

  test('防假交付拦截：文件不存在 / 0字节 / 缺少声称写入片段', () => {
    const emptyFile = path.join(matterDir, '05_法律文书', 'empty.md');
    fs.writeFileSync(emptyFile, '', 'utf8');
    const partialFile = path.join(matterDir, '05_法律文书', 'partial.md');
    fs.writeFileSync(partialFile, '答辩状正文内容。', 'utf8');

    const res = runDeliveryCheck({
      files: [path.join(matterDir, '05_法律文书', 'ghost.docx'), emptyFile, partialFile],
      expectedSnippets: { [partialFile]: ['请求驳回原告全部诉请'] },
      matterDir,
    });
    assert.equal(res.ok, false);
    assert.equal(res.blocked, true);
    assert.ok(res.issues.some((i) => i.code === 'FAKE_DELIVERY_MISSING'));
    assert.ok(res.issues.some((i) => i.code === 'FAKE_DELIVERY_EMPTY'));
    assert.ok(res.issues.some((i) => i.code === 'FAKE_DELIVERY_SNIPPET_MISSING'));
  });

  test('内部标记残留扫描：检出 FACT-/ISS-/RA-/AA-、占位符、内部工具名', () => {
    const dirtyFile = path.join(matterDir, '05_法律文书', 'dirty.md');
    fs.writeFileSync(
      dirtyFile,
      [
        '民事答辩状',
        '根据 FACT-012 与 ISS-03 核验，参考 RA-01 和 AA-02 意见。',
        '违约金金额为 【待填】 元，详见 XXX 附件。',
        '本文书由 r-lawdesk 与 bench.py 生成。',
      ].join('\n'),
      'utf8',
    );
    const res = runDeliveryCheck({ files: [dirtyFile], matterDir });
    assert.equal(res.ok, false);
    const codes = new Set(res.issues.map((i) => i.code));
    assert.ok(codes.has('INTERNAL_ID_RESIDUE'));
    assert.ok(codes.has('PLACEHOLDER_RESIDUE'));
    assert.ok(codes.has('TOOL_NAME_RESIDUE'));
  });

  test('立场一致性闸门：被告案误写代表原告 / 将对方写成委托人', () => {
    const wrongStanceFile = path.join(matterDir, '05_法律文书', 'wrong-stance.md');
    fs.writeFileSync(
      wrongStanceFile,
      [
        '代理词',
        '委托人：甲乙丙贸易有限公司',
        '本律师作为原告的委托诉讼代理人，恳请贵院依法支持原告的全部诉讼请求。',
      ].join('\n'),
      'utf8',
    );
    const res = runDeliveryCheck({ files: [wrongStanceFile], matterDir });
    assert.equal(res.ok, false);
    assert.ok(res.issues.some((i) => i.code === 'STANCE_ROLE_CONFLICT'));
    assert.ok(res.issues.some((i) => i.code === 'STANCE_PARTY_CONFLICT'));
  });

  test('合规交付文件全闸门通过', () => {
    const goodFile = path.join(matterDir, '05_法律文书', '民事答辩状_定稿.md');
    fs.writeFileSync(
      goodFile,
      [
        '民事答辩状',
        '答辩人：湖北恒通科技有限公司',
        '本律师接受被告湖北恒通科技有限公司委托，依法提出如下答辩意见：',
        '请求贵院依法驳回原告甲乙丙贸易有限公司的全部诉讼请求。',
      ].join('\n'),
      'utf8',
    );
    const res = runDeliveryCheck({
      files: [goodFile],
      expectedSnippets: { [goodFile]: ['依法驳回原告甲乙丙贸易有限公司的全部诉讼请求'] },
      matterDir,
    });
    assert.equal(res.ok, true, `预期通过，实际: ${JSON.stringify(res.issues)}`);
    assert.equal(res.blocked, false);
  });

  // ====================================================================
  // 3. WP-03: desensitize.mjs（严格按需调用）
  // ====================================================================
  console.log('\n[3/5] WP-03 desensitize.mjs');

  const vaultDir = path.join(tmpRoot, 'desensitize-vault');

  test('严格按需触发：未显式调用前不创建任何映射目录', () => {
    assert.equal(fs.existsSync(vaultDir), false);
  });

  test('可逆脱敏往返无损 + 同 vaultId 稳定占位符复用', () => {
    const original = [
      '原告：湖北恒通供应链管理有限公司（统一社会信用代码：91420100MA4K12345X）',
      '法定代表人：张三丰，联系电话：13800138000，身份证号：420102198506123456',
      '案号：（2026）鄂01民初1234号，联系邮箱：legal@hengtong.cn。',
    ].join('\n');

    const pack = desensitizePack({
      text: original,
      entities: [
        { value: '湖北恒通供应链管理有限公司', type: 'org', placeholder: '[甲方A]', aliases: ['恒通公司'] },
      ],
      vaultId: 'case-001',
      vaultDir,
    });

    assert.ok(fs.existsSync(pack.vaultPath));
    assert.ok(pack.maskedText.includes('[甲方A]'));
    assert.ok(!pack.maskedText.includes('湖北恒通供应链管理有限公司'));
    assert.ok(!pack.maskedText.includes('13800138000'));
    assert.ok(!pack.maskedText.includes('420102198506123456'));
    assert.ok(!pack.maskedText.includes('（2026）鄂01民初1234号'));
    assert.equal(pack.residualScan.clean, true);

    // 模拟外部模型返回分析结果，再一键还原
    const restored = desensitizeRestore({
      text: pack.maskedText,
      vaultId: 'case-001',
      vaultDir,
    });
    assert.equal(restored.restoredText, original);
    assert.equal(restored.unresolvedPlaceholders.length, 0);

    // 二次打包复用同一 vaultId，占位符完全稳定
    const pack2 = desensitizePack({
      text: '湖北恒通供应链管理有限公司已提交证据。',
      vaultId: 'case-001',
      vaultDir,
    });
    assert.equal(pack2.maskedText, '[甲方A]已提交证据。');
  });

  test('残留二次扫描能揪出简称/变体漏脱敏与未替换敏感号', () => {
    const leakyOut = '经核查，[甲方A]（以下简称恒通供应链）在 1234号 案件中未通知联系人 13912345678。';
    const scan = desensitizeScan({ text: leakyOut, vaultId: 'case-001', vaultDir });
    assert.equal(scan.clean, false);
    assert.ok(scan.leaks.some((l) => l.kind === 'variant_leak' && l.matched.includes('恒通')));
    assert.ok(scan.leaks.some((l) => l.kind === 'variant_leak' && l.matched === '1234号'));
    assert.ok(scan.leaks.some((l) => l.kind === 'pattern_leak' && l.matched === '13912345678'));
  });

  // ====================================================================
  // 4. WP-09: habits.mjs
  // ====================================================================
  console.log('\n[4/5] WP-09 habits.mjs');

  const habitsStore = path.join(tmpRoot, 'lawyer-habits.json');

  test('habitDiffPropose 精准提炼编号风格、用词替换与去套话偏好', () => {
    const draft = [
      '1. 关于违约责任，值得注意的是，贵公司应当及时发函催告。',
      '2. 综上所述，贵公司需要保留全部交付凭证。',
      '3. 关于争议解决，贵公司可选择仲裁方式。',
    ].join('\n');
    const final = [
      '一、关于违约责任，贵司应及时发函催告。',
      '二、贵司需保留全部交付凭证。',
      '三、关于争议解决，贵司可选择仲裁方式。',
    ].join('\n');

    const res = habitDiffPropose({ draftText: draft, finalText: final, context: '常法意见书' });
    assert.equal(res.changed, true);
    assert.ok(res.proposals.length >= 2 && res.proposals.length <= 3);
    const cats = new Set(res.proposals.map((p) => p.category));
    assert.ok(cats.has('numbering'), '应检出编号风格偏好');
    assert.ok(cats.has('style') || cats.has('terminology'), '应检出套话删减或用词替换偏好');

    // 确认落盘 + 列表 + Prompt 块注入
    for (const p of res.proposals) {
      const c = habitConfirm({ proposal: p, storePath: habitsStore });
      assert.equal(c.ok, true);
    }
    // 重复确认应累加 confirmedCount 而非重复写入
    const cAgain = habitConfirm({ proposal: res.proposals[0], storePath: habitsStore });
    assert.equal(cAgain.habit.confirmedCount, 2);

    const listed = habitList({ storePath: habitsStore });
    assert.equal(listed.total, res.proposals.length);

    const block = habitPromptBlock({ storePath: habitsStore });
    assert.ok(block.includes('律师个人写作与改稿偏好'));
    assert.ok(block.includes(res.proposals[0].rule));

    // 删除一条习惯
    const removed = habitConfirm({ id: res.proposals[0].id, action: 'reject', storePath: habitsStore });
    assert.equal(removed.removed, 1);
    assert.equal(habitList({ storePath: habitsStore }).total, res.proposals.length - 1);
  });

  // ====================================================================
  // 5. WP-11: vault.mjs
  // ====================================================================
  console.log('\n[5/5] WP-11 vault.mjs');

  const fallbackKey = path.join(tmpRoot, '.vault.key');

  test('AES-256-GCM 降级后端加密/解密往返 + 幂等 + 脱敏展示', () => {
    const secret = 'sk-live-测试凭据-9876543210';
    const enc = encryptSecret(secret, { backend: 'fallback', keyPath: fallbackKey });
    assert.equal(isEncryptedValue(enc), true);
    assert.ok(enc.startsWith('enc:aes256gcm:v1:'));
    assert.notEqual(enc, secret);
    // 幂等加密
    assert.equal(encryptSecret(enc, { backend: 'fallback', keyPath: fallbackKey }), enc);
    // 解密还原
    assert.equal(decryptSecret(enc, { keyPath: fallbackKey }), secret);
    // 脱敏尾号
    const masked = maskSecret(enc, { keyPath: fallbackKey });
    assert.equal(masked, 'sk****3210');
  });

  if (process.platform === 'win32') {
    test('Windows DPAPI 原生加密/解密往返（含中文与特殊符号）', () => {
      const secret = 'cli_a1b2c3d4_中文密钥_$!@#';
      const enc = encryptSecret(secret, { backend: 'dpapi' });
      assert.equal(isEncryptedValue(enc), true);
      assert.ok(enc.startsWith('enc:dpapi:v1:'));
      assert.equal(decryptSecret(enc), secret);
    });
  }

  test('旧版明文 JSON 向后兼容 + 无感原地迁移', () => {
    // 直接透传明文
    assert.equal(decryptSecret('legacy-plain-token'), 'legacy-plain-token');

    const cfgPath = path.join(tmpRoot, 'ai-quota.json');
    fs.writeFileSync(
      cfgPath,
      JSON.stringify(
        {
          provider: 'deepseek',
          api_key: 'sk-old-plaintext-123456',
          feishu: { app_id: 'cli_001', app_secret: 'sec-feishu-9999' },
          court_phone_last4: '8866',
        },
        null,
        2,
      ),
      'utf8',
    );

    const sensitive = ['api_key', 'feishu.app_secret', 'court_phone_last4'];
    const mig1 = migratePlaintextJson(cfgPath, sensitive, { backend: 'fallback', keyPath: fallbackKey });
    assert.equal(mig1.migrated, true);
    assert.equal(mig1.fieldsMigrated.length, 3);

    const onDisk = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    assert.equal(isEncryptedValue(onDisk.api_key), true);
    assert.equal(isEncryptedValue(onDisk.feishu.app_secret), true);
    assert.equal(isEncryptedValue(onDisk.court_phone_last4), true);
    assert.equal(onDisk.provider, 'deepseek');

    const restored = unprotectObject(onDisk, { keyPath: fallbackKey });
    assert.equal(restored.api_key, 'sk-old-plaintext-123456');
    assert.equal(restored.feishu.app_secret, 'sec-feishu-9999');
    assert.equal(restored.court_phone_last4, '8866');

    // 二次迁移幂等
    const mig2 = migratePlaintextJson(cfgPath, sensitive, { backend: 'fallback', keyPath: fallbackKey });
    assert.equal(mig2.migrated, false);

    // protectObject 不改原对象
    const rawObj = { token: 'abc123456', note: 'public' };
    const protObj = protectObject(rawObj, ['token'], { backend: 'fallback', keyPath: fallbackKey });
    assert.equal(rawObj.token, 'abc123456');
    assert.equal(isEncryptedValue(protObj.token), true);
    assert.equal(protObj.note, 'public');
  });
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}

console.log(`\n========================================`);
console.log(`Guardrails Test Summary: ${passed} passed, ${failed} failed`);
console.log(`========================================`);
if (failed > 0) process.exit(1);
