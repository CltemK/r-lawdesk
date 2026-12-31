#!/usr/bin/env node
// r-lawdesk · 异构模型交叉复核单元测试（覆盖配置、Schema 归一化、只读防递归护栏、Runner 注册表与 delivery_check 硬闸门闭环）

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'lawdesk-cr-test-'));
const tmpHome = path.join(tmpRoot, 'home');
const tmpMatter = path.join(tmpRoot, 'case_demo');
fs.mkdirSync(tmpHome, { recursive: true });
fs.mkdirSync(tmpMatter, { recursive: true });
process.env.LAWDESK_HOME = tmpHome;

const {
  defaultCrossReviewConfig,
  mergeCrossReviewPatch,
  normalizeCrossReviewConfig,
  normalizeTier,
} = await import('../r-lawdesk/mcp/lib/cross-review/config.mjs');
const { normalizeReviewResult } = await import('../r-lawdesk/mcp/lib/cross-review/schema.mjs');
const {
  getRunner,
  listRunners,
  registerRunner,
  runCrossReview,
  recentCrossReviews,
} = await import('../r-lawdesk/mcp/lib/cross-review/index.mjs');
const { pickPreferredZCodeModel } = await import('../r-lawdesk/mcp/lib/cross-review/runners/zcode.mjs');
const { runDeliveryCheck } = await import('../r-lawdesk/mcp/lib/delivery-gate.mjs');
const { decide } = await import('../r-lawdesk/hooks/draft-guard.mjs');

let passed = 0;
async function test(name, fn) {
  await fn();
  passed++;
  console.log(`  ✓ ${name}`);
}

try {
  console.log('=== 交叉复核专项单元测试 ===');

  await test('默认配置与局部补丁合并符合约定（默认硬阻断 + Neon Medium/High + Kimi High）', () => {
    const def = defaultCrossReviewConfig();
    assert.equal(def.enabled, true);
    assert.equal(def.gate_mode, 'hard');
    assert.deepEqual(def.tiers, ['L2', 'L3']);
    assert.equal(def.routes.zcode.runner, 'antigravity');
    assert.equal(def.routes.zcode.model_l2, 'gemini-4-neon-medium');
    assert.equal(def.routes.zcode.model_l3, 'gemini-4-neon-high');
    assert.equal(def.routes.antigravity.runner, 'zcode');
    assert.equal(def.routes.antigravity.prefer_provider, 'kimi');
    assert.equal(def.routes.antigravity.reasoning, 'high');

    const merged = mergeCrossReviewPatch(def, {
      gate_mode: 'soft',
      routes: { antigravity: { model_l2: 'kimi/k3.1-pro', reasoning: 'max' } },
    });
    assert.equal(merged.gate_mode, 'soft');
    assert.equal(merged.routes.antigravity.model_l2, 'kimi/k3.1-pro');
    assert.equal(merged.routes.antigravity.reasoning, 'max');
    assert.equal(merged.routes.zcode.model_l3, 'gemini-4-neon-high');
    assert.equal(normalizeTier('standard'), 'L2');
    assert.equal(normalizeTier('heavy'), 'L3');
    assert.equal(normalizeCrossReviewConfig({ gate_mode: 'invalid' }).gate_mode, 'hard');
  });

  await test('ZCode 首选模型匹配策略优先挑选 Kimi 强推理模型（非 flash）', () => {
    const picked = pickPreferredZCodeModel([
      { id: 'd/deepseek-flash', providerName: 'deepseek', modelId: 'deepseek-flash' },
      { id: 'k/k3.2-flash', providerName: 'kimi', modelId: 'k3.2-flash' },
      { id: 'k/k3.1-pro', providerName: 'kimi', modelId: 'k3.1-pro' },
    ], 'kimi');
    assert.equal(picked?.id, 'k/k3.1-pro');
  });

  await test('Schema 归一化兼容多种 CLI 输出包裹并强制 verdict 与 blocking_issues 一致', () => {
    const wrapped = JSON.stringify({
      response: '```json\n{"verdict":"pass","summary":"发现立场错误","blocking_issues":[{"category":"stance","location":"第1段","problem":"把被告写成了原告","suggestion":"改为被告"}],"minor_suggestions":[],"verified_points":[]}\n```',
    });
    const norm = normalizeReviewResult(wrapped);
    assert.ok(norm);
    assert.equal(norm.verdict, 'revise_required');
    assert.equal(norm.blocking_issues.length, 1);

    const ndjson = [
      JSON.stringify({ type: 'status', text: 'thinking' }),
      JSON.stringify({ type: 'result', text: JSON.stringify({ verdict: 'pass_with_minor', summary: '基本通过', blocking_issues: [], minor_suggestions: [{ location: '落款', suggestion: '补日期' }], verified_points: ['立场一致'] }) }),
    ].join('\n');
    const norm2 = normalizeReviewResult(ndjson);
    assert.equal(norm2?.verdict, 'pass_with_minor');
    assert.equal(norm2?.minor_suggestions.length, 1);
  });

  await test('PreToolUse 护栏在 LAWDESK_CROSS_REVIEW=1 下绝对只读且禁止递归', () => {
    const env = { LAWDESK_CROSS_REVIEW: '1', LAWDESK_DRAFT_ROOT: tmpMatter };
    assert.notEqual(decide({ tool_name: 'Write', tool_input: { file_path: path.join(tmpMatter, 'a.md') } }, env), '');
    assert.notEqual(decide({ tool_name: 'Edit', tool_input: { file_path: path.join(tmpMatter, 'a.md') } }, env), '');
    assert.notEqual(decide({ tool_name: 'Bash', tool_input: { command: 'echo hi > out.txt' } }, env), '');
    assert.notEqual(decide({ tool_name: 'mcp__r-lawdesk__cross_review', tool_input: {} }, env), '');
    assert.notEqual(decide({ tool_name: 'mcp__r-lawdesk__delivery_check', tool_input: {} }, env), '');
    assert.equal(decide({ tool_name: 'Read', tool_input: { file_path: path.join(tmpMatter, 'a.md') } }, env), '');
    assert.equal(decide({ tool_name: 'mcp__r-lawdesk__project_info', tool_input: {} }, env), '');
  });

  await test('Runner 注册表内置 antigravity / zcode / codex（预留），并支持热插拔自定义引擎', async () => {
    const ids = listRunners().map((r) => r.id);
    assert.ok(ids.includes('antigravity'));
    assert.ok(ids.includes('zcode'));
    assert.ok(ids.includes('codex'));
    assert.equal(getRunner('codex')?.status, 'reserved');
    const codexProbe = await getRunner('codex').probe();
    assert.equal(codexProbe.status, 'reserved');
    assert.equal(codexProbe.available, false);
  });

  // 准备模拟案件与交付文件
  fs.writeFileSync(path.join(tmpMatter, 'matter.json'), JSON.stringify({
    engagement: { client: '甲公司', role: '被告', opponents: ['乙公司'] },
    cause: '买卖合同纠纷',
  }, null, 2));
  const docPath = path.join(tmpMatter, '答辩状_定稿.md');
  fs.writeFileSync(docPath, '受被告甲公司委托，就原告乙公司诉称货款纠纷提出答辩意见，请求驳回原告全部诉讼请求。', 'utf8');

  // 注册可控 mock 复核引擎，验证完整双向路由 + 回执 + 闸门闭环
  let mockMode = 'revise';
  registerRunner({
    id: 'mock_peer',
    label: 'Mock Peer CLI',
    status: 'implemented',
    async probe() { return { id: 'mock_peer', label: 'Mock Peer CLI', status: 'implemented', installed: true, available: true, models: [{ id: 'mock-high', label: 'Mock High' }] }; },
    async run({ promptFile, model }) {
      assert.ok(fs.existsSync(promptFile), '任务包应在运行期间存在');
      const taskText = fs.readFileSync(promptFile, 'utf8');
      assert.ok(taskText.includes('甲公司') && taskText.includes('被告'), '任务包应含 matter.json 立场信息');
      if (mockMode === 'revise') {
        return {
          ok: true,
          model: model || 'mock-high',
          durationMs: 120,
          raw: JSON.stringify({
            verdict: 'revise_required',
            summary: '缺少诉讼时效抗辩',
            blocking_issues: [{ category: 'omission', location: '抗辩理由', problem: '未分析时效', suggestion: '补充时效抗辩' }],
            minor_suggestions: [],
            verified_points: ['立场一致'],
          }),
        };
      }
      return {
        ok: true,
        model: model || 'mock-high',
        durationMs: 95,
        raw: JSON.stringify({
          verdict: 'pass',
          summary: '立场准确，抗辩逻辑完整，可交付',
          blocking_issues: [],
          minor_suggestions: [],
          verified_points: ['立场一致', '无内部编号残留'],
        }),
      };
    },
  });

  await test('L1 跳过复核，L2 未复核触发硬阻断，显式跳过理由可放行并留警告', () => {
    const l1 = runDeliveryCheck({ files: [docPath], matterDir: tmpMatter, tier: 'L1', executor: 'zcode' });
    assert.equal(l1.passed, true);
    assert.equal(l1.crossReview.active, false);

    const l2Miss = runDeliveryCheck({ files: [docPath], matterDir: tmpMatter, tier: 'L2', executor: 'zcode' });
    assert.equal(l2Miss.passed, false);
    assert.ok(l2Miss.issues.some((i) => i.code === 'CROSS_REVIEW_MISSING' && i.severity === 'error'));

    const l2Skip = runDeliveryCheck({
      files: [docPath],
      matterDir: tmpMatter,
      tier: 'L2',
      executor: 'zcode',
      skipCrossReviewReason: '对向配额耗尽，经律师确认跳过',
    });
    assert.equal(l2Skip.passed, true);
    assert.ok(l2Skip.issues.some((i) => i.code === 'CROSS_REVIEW_SKIPPED_EXPLICIT' && i.severity === 'warning'));

    const l2Soft = runDeliveryCheck({
      files: [docPath],
      matterDir: tmpMatter,
      tier: 'L2',
      executor: 'zcode',
      crossReviewConfig: { gate_mode: 'soft' },
    });
    assert.equal(l2Soft.passed, true);
    assert.ok(l2Soft.issues.some((i) => i.code === 'CROSS_REVIEW_MISSING' && i.severity === 'warning'));
  });

  await test('交叉复核全闭环：有阻断拦截 → 改稿重审通过 → 改后未重审报 STALE 拦截 → 防递归拒绝', async () => {
    // 1. 首次复核返回 revise_required
    mockMode = 'revise';
    const r1 = await runCrossReview({
      files: [docPath],
      tier: 'L2',
      executor: 'zcode',
      matterDir: tmpMatter,
      runnerOverride: 'mock_peer',
      modelOverride: 'mock-high',
    });
    assert.equal(r1.ok, true);
    assert.equal(r1.verdict, 'revise_required');

    const g1 = runDeliveryCheck({ files: [docPath], matterDir: tmpMatter, tier: 'L2', executor: 'zcode' });
    assert.equal(g1.passed, false);
    assert.ok(g1.issues.some((i) => i.code === 'CROSS_REVIEW_BLOCKED'));

    // 2. 改稿后复核通过
    fs.appendFileSync(docPath, '\n补充：原告主张已超过三年诉讼时效。', 'utf8');
    mockMode = 'pass';
    const r2 = await runCrossReview({
      files: [docPath],
      tier: 'L2',
      executor: 'zcode',
      matterDir: tmpMatter,
      runnerOverride: 'mock_peer',
      modelOverride: 'mock-high',
    });
    assert.equal(r2.ok, true);
    assert.equal(r2.verdict, 'pass');
    assert.ok(recentCrossReviews(5).length >= 2);

    const g2 = runDeliveryCheck({ files: [docPath], matterDir: tmpMatter, tier: 'L2', executor: 'zcode' });
    assert.equal(g2.passed, true);
    assert.equal(g2.crossReview.receipts.length, 1);

    // 3. 复核通过后再次改稿 → 哈希不一致触发 CROSS_REVIEW_STALE 拦截
    fs.appendFileSync(docPath, '\n未经复核的追加段落。', 'utf8');
    const g3 = runDeliveryCheck({ files: [docPath], matterDir: tmpMatter, tier: 'L2', executor: 'zcode' });
    assert.equal(g3.passed, false);
    assert.ok(g3.issues.some((i) => i.code === 'CROSS_REVIEW_STALE'));

    // 4. 防递归拦截
    process.env.LAWDESK_CROSS_REVIEW = '1';
    try {
      await assert.rejects(() => runCrossReview({ files: [docPath], tier: 'L2', executor: 'zcode', runnerOverride: 'mock_peer' }), /防递归拦截/);
    } finally {
      delete process.env.LAWDESK_CROSS_REVIEW;
    }

    // 5. 确认案件目录无任何临时文件残留
    const filesInMatter = fs.readdirSync(tmpMatter).sort();
    assert.deepEqual(filesInMatter, ['matter.json', '答辩状_定稿.md']);
  });

  console.log(`\n全部 ${passed} 项交叉复核单元测试通过！`);
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}
