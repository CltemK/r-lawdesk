// r-lawdesk · 异构模型交叉复核核心编排层
// 目标：L2/L3 正式成果交付前，由对向异构模型在独立只读上下文中执行 1 轮实质交叉复核，
// 并按文件真实 SHA-256 签发本地复核回执供 delivery_check 硬闸门核验。
// 零案件目录残留：任务包与 JSON Schema 均落系统 %TEMP% 且跑完即删；回执台账仅存 ~/.zcode/r-lawdesk/reviews/。

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { extractDocxContent } from '../contract-check.mjs';
import { HOME, UserError, getConfig, nowIso, readJson, withFileLock, writeJsonAtomic } from '../store.mjs';
import {
  defaultCrossReviewConfig,
  mergeCrossReviewPatch,
  normalizeCrossReviewConfig,
  normalizeExecutor,
  normalizeTier,
} from './config.mjs';
import { CROSS_REVIEW_SCHEMA, normalizeReviewResult } from './schema.mjs';
import { getRunner, listRunners, registerRunner } from './runners/registry.mjs';

export {
  registerRunner,
  getRunner,
  listRunners,
  defaultCrossReviewConfig,
  mergeCrossReviewPatch,
  normalizeCrossReviewConfig,
  normalizeExecutor,
  normalizeTier,
};

const MAX_LEDGER_ENTRIES = 200;
const MAX_INLINE_CHARS = 90000; // 单份文件内联上限，超出则提示复核端分段只读原件

function currentHome() {
  return process.env.LAWDESK_HOME || HOME;
}

export function reviewsLedgerFile() {
  return path.join(currentHome(), 'reviews', 'ledger.json');
}

const normFileKey = (p) => (process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p));

export function sha256File(filePath) {
  const buf = fs.readFileSync(filePath);
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function readDeliverableText(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.docx') {
    const parsed = extractDocxContent(filePath);
    const parts = [parsed.text || ''];
    if (Array.isArray(parsed.comments) && parsed.comments.length) {
      parts.push('\n【Word 批注清单】');
      for (const c of parsed.comments) {
        parts.push(`- [${c.author || '批注'}${c.date ? ` ${c.date}` : ''}] ${c.text || ''}`);
      }
    }
    return parts.join('\n').trim();
  }
  return fs.readFileSync(filePath, 'utf8');
}

function findMatterSummary(startDir) {
  if (!startDir) return null;
  let cur = path.resolve(startDir);
  for (let i = 0; i < 6; i++) {
    const mf = path.join(cur, 'matter.json');
    if (fs.existsSync(mf) && fs.statSync(mf).isFile()) {
      const m = readJson(mf, null);
      if (!m) return null;
      const eng = m.engagement || m.matter?.engagement || m;
      const opps = Array.isArray(eng.opponents || m.opponents)
        ? (eng.opponents || m.opponents).map((o) => (typeof o === 'string' ? o : o?.name || '')).filter(Boolean)
        : [];
      return {
        matterDir: cur,
        name: path.basename(cur),
        client: String(eng.client || m.client || '').trim(),
        role: String(eng.role || m.role || m.client_role || '').trim(),
        opponents: opps,
        cause: String(m.cause || m.matter?.cause || '').trim(),
        stage: String(m.procedure?.stage || m.stage || '').trim(),
      };
    }
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return null;
}

function buildReviewTaskMarkdown({ tier, executor, taskSummary, matter, filesData, referenceFiles, focusAreas }) {
  const lines = [
    `# 独立异构交叉复核任务包（${tier}）`,
    '',
    '## 你的角色与铁律',
    '- 你是独立复核律师（复核方），负责对另一套 AI 模型起草的正式法律成果做「对抗式质量把关」，专挑硬伤与盲点，绝不顺着原稿粉饰。',
    '- **严格只读**：严禁修改、新建、删除任何文件，严禁执行写盘命令，严禁调用发送/登录/交叉复核工具。',
    '- **输出格式**：最终只输出符合 JSON Schema 的单个 JSON 对象，不要输出任何额外寒暄或解释文字。',
    '',
    '## 本次任务背景',
    `- 任务档位：${tier}（${tier === 'L3' ? '重案/高规格交付，须深度审视法律论证、法条准确度、风险兜底与逻辑闭环' : '常规正式成果，重点核查立场、事实金额、明显法条硬伤与完整性'}）`,
    `- 执行起草端：${executor}`,
  ];
  if (taskSummary) lines.push(`- 任务目标/背景说明：${taskSummary}`);
  if (focusAreas && focusAreas.length) lines.push(`- 重点复核维度：${focusAreas.join('、')}`);

  if (matter) {
    lines.push(
      '',
      '## 案件基准信息（来自 matter.json，核对立场以此为准）',
      `- 案卷目录：${matter.name}`,
      `- 我方客户：${matter.client || '（未登记）'}`,
      `- 我方地位：${matter.role || '（未登记）'}`,
      `- 对方当事人：${matter.opponents.length ? matter.opponents.join('、') : '（未登记）'}`,
    );
    if (matter.cause) lines.push(`- 案由/事项：${matter.cause}`);
    if (matter.stage) lines.push(`- 当前阶段：${matter.stage}`);
  }

  lines.push(
    '',
    '## 必查核验清单（发现下列任一实质错误均列入 blocking_issues）',
    '1. **立场与主体**：我方角色、委托人、对方名称是否与 matter.json 及上下文一致，有无立场倒置或替对方说话。',
    '2. **事实、金额与计算**：文内金额加总、本息/违约金计算逻辑、日期/期间、份数/条款编号是否前后自洽。',
    '3. **法律依据与适用**：引用法条名称/条号是否存在明显错误、已废止旧法误引、与结论脱节或偷换概念。',
    '4. **诉请/条款完整性与风险盲点**：是否遗漏关键诉请、抗辩要点、时效/管辖/举证责任/违约兜底等重大风险。',
    '5. **对外交付净化**：是否残留 FACT-/ISS-/RA-/AA- 内部编号、【待填】/XXX 占位符、内部工具/系统名或明显 AI 套话。',
  );

  if (referenceFiles && referenceFiles.length) {
    lines.push('', '## 可供只读核对的参考底稿/原件路径');
    for (const rf of referenceFiles) lines.push(`- ${rf}`);
  }

  lines.push('', '## 待复核正式成果内容');
  for (const f of filesData) {
    lines.push('', `### 文件：${f.name}`, `- 路径：${f.path}`, `- SHA256：${f.sha256.slice(0, 12)}`);
    if (f.truncated) {
      lines.push(`- 注意：正文较长（原长 ${f.origLength} 字符），此处附前 ${f.content.length} 字符；如需查看余下部分可直接只读上述路径。`);
    }
    lines.push('````text', f.content, '````');
  }

  lines.push(
    '',
    '## 必须遵守的 JSON 输出结构',
    '```json',
    JSON.stringify({
      verdict: 'pass | pass_with_minor | revise_required',
      summary: '不超过200字总体结论',
      blocking_issues: [{ category: 'stance|law_citation|fact_or_math|logic_gap|omission|format_or_residue|other', location: '章节/段落', problem: '问题描述', suggestion: '修改建议' }],
      minor_suggestions: [{ location: '章节/段落', suggestion: '优化建议' }],
      verified_points: ['已核验通过的关键点'],
    }, null, 2),
    '```',
  );
  return lines.join('\n');
}

function readLedger() {
  const data = readJson(reviewsLedgerFile(), null);
  return Array.isArray(data?.entries) ? data.entries : [];
}

function appendLedgerEntry(entry) {
  const file = reviewsLedgerFile();
  withFileLock(file, () => {
    const cur = readJson(file, { schemaVersion: 1, entries: [] });
    const entries = Array.isArray(cur?.entries) ? cur.entries : [];
    entries.unshift(entry);
    writeJsonAtomic(file, { schemaVersion: 1, entries: entries.slice(0, MAX_LEDGER_ENTRIES) });
  });
}

/** 列出最近的交叉复核记录（供设置页/看板展示）。 */
export function recentCrossReviews(limit = 20) {
  return readLedger().slice(0, Math.max(1, Math.min(100, Number(limit) || 20)));
}

/** 探测全部已注册复核引擎（含本机可用模型清单）＋返回当前生效配置与最近记录。 */
export async function probeCrossReviewRunners({ refresh = false } = {}) {
  const runners = listRunners();
  const probed = await Promise.all(runners.map(async (r) => {
    try { return await r.probe({ refresh }); } catch (e) {
      return { id: r.id, label: r.label, status: r.status, installed: false, available: false, models: [], reason: String(e?.message || e) };
    }
  }));
  const cfg = normalizeCrossReviewConfig(getConfig().cross_review);
  return {
    checked_at: nowIso(),
    config: cfg,
    runners: probed,
    recent: recentCrossReviews(12),
  };
}

/** 测试某个引擎+模型的连通性（发一次极简只读 OK 测试）。 */
export async function pingCrossReviewRunner({ runner: runnerId, model = '', preferProvider = '', reasoning = 'high' } = {}) {
  const r = getRunner(runnerId);
  if (!r) throw new UserError(`未知的复核引擎：${runnerId}`);
  if (typeof r.ping !== 'function') throw new UserError(`引擎「${r.label}」未实现连通测试`);
  const res = await r.ping({ model, preferProvider, reasoning });
  return { runner: r.id, label: r.label, ...res };
}

/**
 * 执行一次 L2/L3 异构交叉复核，并签发本地复核回执。
 */
export async function runCrossReview({
  files = [],
  tier: rawTier = 'L2',
  executor: rawExecutor = '',
  hostIsAntigravity = false,
  matterDir = '',
  taskSummary = '',
  referenceFiles = [],
  focusAreas = [],
  runnerOverride = '',
  modelOverride = '',
  reasoningOverride = '',
  configOverride = null,
} = {}) {
  if (process.env.LAWDESK_CROSS_REVIEW === '1') {
    throw new UserError('防递归拦截：当前正处于交叉复核只读子会话内，禁止再次触发 cross_review');
  }

  const tier = normalizeTier(rawTier) || 'L2';
  if (tier === 'L1') {
    return {
      ok: true,
      skipped: true,
      tier: 'L1',
      message: 'L1 极速档无需执行异构交叉复核',
    };
  }

  const cfg = normalizeCrossReviewConfig(configOverride || getConfig().cross_review);
  const executor = normalizeExecutor(rawExecutor, hostIsAntigravity);
  const route = cfg.routes[executor] || cfg.routes.zcode;
  const runnerId = String(runnerOverride || route.runner || (executor === 'zcode' ? 'antigravity' : 'zcode')).trim().toLowerCase();

  if (runnerId === executor) {
    throw new UserError(`异构复核校验失败：执行端与复核引擎同为「${executor}」。请在「设置 → 交叉复核」中为 ${executor} 指定不同的对向引擎。`);
  }

  const runner = getRunner(runnerId);
  if (!runner) {
    throw new UserError(`未找到复核引擎「${runnerId}」，可用引擎：${listRunners().map((x) => x.id).join('、')}`);
  }
  if (runner.status === 'reserved') {
    return {
      ok: false,
      unavailable: true,
      errorCode: 'RUNNER_RESERVED',
      executor,
      runner: runner.id,
      error: `引擎「${runner.label}」目前处于预留接口状态，请在「设置 → 交叉复核」切换为 Antigravity CLI 或 ZCode CLI`,
    };
  }

  // 展平并读取待复核文件
  const resolvedFiles = [];
  for (const rawPath of Array.isArray(files) ? files : [files]) {
    if (!rawPath) continue;
    const abs = path.resolve(String(rawPath));
    if (!fs.existsSync(abs)) throw new UserError(`待复核文件不存在：${abs}`);
    const st = fs.statSync(abs);
    if (st.isDirectory()) {
      for (const ent of fs.readdirSync(abs, { withFileTypes: true })) {
        if (!ent.isFile()) continue;
        if (['.md', '.txt', '.docx', '.html', '.htm'].includes(path.extname(ent.name).toLowerCase())) {
          resolvedFiles.push(path.join(abs, ent.name));
        }
      }
    } else if (st.isFile()) {
      resolvedFiles.push(abs);
    }
  }
  if (!resolvedFiles.length) {
    throw new UserError('请至少提供 1 份待复核的正式成果文件（.docx / .md / .txt）');
  }

  const filesData = resolvedFiles.map((fp) => {
    const rawText = readDeliverableText(fp);
    const truncated = rawText.length > MAX_INLINE_CHARS;
    return {
      path: fp,
      name: path.basename(fp),
      sha256: sha256File(fp),
      origLength: rawText.length,
      truncated,
      content: truncated ? rawText.slice(0, MAX_INLINE_CHARS) : rawText,
    };
  });

  const matter = findMatterSummary(matterDir || path.dirname(resolvedFiles[0]));
  const chosenModel = String(
    modelOverride
    || (tier === 'L3' ? (route.model_l3 || route.model_l2) : (route.model_l2 || route.model_l3))
    || '',
  ).trim();
  const chosenReasoning = String(reasoningOverride || route.reasoning || '').trim();
  const timeoutSec = tier === 'L3' ? cfg.timeout_sec.L3 : cfg.timeout_sec.L2;

  // 在系统 %TEMP% 写入一次性任务包与 Schema，跑完立即清理（绝不污染案件目录）
  const stamp = `${process.pid}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
  const tmpDir = path.join(os.tmpdir(), `r-lawdesk-cr-${stamp}`);
  fs.mkdirSync(tmpDir, { recursive: true });
  const taskFile = path.join(tmpDir, 'review-task.md');
  const schemaFile = path.join(tmpDir, 'review-schema.json');

  const md = buildReviewTaskMarkdown({
    tier,
    executor,
    taskSummary: String(taskSummary || '').trim(),
    matter,
    filesData,
    referenceFiles: Array.isArray(referenceFiles) ? referenceFiles.map((p) => path.resolve(String(p))) : [],
    focusAreas: Array.isArray(focusAreas) ? focusAreas.map(String) : [],
  });
  fs.writeFileSync(taskFile, md, 'utf8');
  fs.writeFileSync(schemaFile, JSON.stringify(CROSS_REVIEW_SCHEMA, null, 2), 'utf8');

  let runRes;
  let usedFallback = false;
  try {
    runRes = await runner.run({
      promptFile: taskFile,
      schemaFile,
      cwd: matter?.matterDir || path.dirname(resolvedFiles[0]),
      matterDir: matter?.matterDir || path.dirname(resolvedFiles[0]),
      model: chosenModel,
      preferProvider: route.prefer_provider || (runner.id === 'zcode' ? 'kimi' : ''),
      reasoning: chosenReasoning,
      timeoutMs: timeoutSec * 1000,
    });

    // 若主模型失败且配置了备用模型，且非鉴权缺失，自动尝试 1 次备用模型
    if (!runRes.ok && route.fallback_model && route.fallback_model !== chosenModel && runRes.errorCode !== 'RUNNER_NOT_INSTALLED' && runRes.errorCode !== 'CROSS_REVIEW_AUTH_REQUIRED') {
      usedFallback = true;
      runRes = await runner.run({
        promptFile: taskFile,
        schemaFile,
        cwd: matter?.matterDir || path.dirname(resolvedFiles[0]),
        matterDir: matter?.matterDir || path.dirname(resolvedFiles[0]),
        model: route.fallback_model,
        preferProvider: route.prefer_provider || '',
        reasoning: chosenReasoning,
        timeoutMs: timeoutSec * 1000,
      });
    }
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* ignore */ }
  }

  if (!runRes.ok) {
    return {
      ok: false,
      unavailable: true,
      errorCode: runRes.errorCode || 'CROSS_REVIEW_UNAVAILABLE',
      executor,
      runner: runner.id,
      runner_label: runner.label,
      model: runRes.model || chosenModel || 'auto',
      duration_ms: runRes.durationMs || 0,
      used_fallback: usedFallback,
      error: runRes.error || '对向复核引擎调用失败',
      hint: '请检查对向 CLI 登录状态/额度，或在「设置 → 交叉复核」切换备用模型；如经律师明确同意跳过，调用 delivery_check 时请传入 skipCrossReviewReason 说明原因。',
    };
  }

  const normalized = normalizeReviewResult(runRes.raw);
  if (!normalized) {
    return {
      ok: false,
      unavailable: false,
      errorCode: 'CROSS_REVIEW_PARSE_FAILED',
      executor,
      runner: runner.id,
      runner_label: runner.label,
      model: runRes.model || chosenModel,
      duration_ms: runRes.durationMs || 0,
      error: '对向复核引擎返回的内容未能解析为标准 JSON 复核报告',
      raw_excerpt: String(runRes.raw || '').slice(0, 600),
    };
  }

  const reviewId = `CR-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
  const entry = {
    review_id: reviewId,
    at: nowIso(),
    tier,
    executor,
    reviewer_runner: runner.id,
    reviewer_label: runner.label,
    reviewer_model: runRes.model || chosenModel || 'auto',
    reasoning: runRes.reasoning || chosenReasoning || '',
    used_fallback: usedFallback,
    duration_ms: runRes.durationMs || 0,
    matter_name: matter?.name || '',
    verdict: normalized.verdict,
    summary: normalized.summary,
    blocking_count: normalized.blocking_issues.length,
    minor_count: normalized.minor_suggestions.length,
    blocking_issues: normalized.blocking_issues,
    minor_suggestions: normalized.minor_suggestions,
    verified_points: normalized.verified_points,
    files: filesData.map((f) => ({ path: f.path, key: normFileKey(f.path), name: f.name, sha256: f.sha256 })),
  };
  appendLedgerEntry(entry);

  return {
    ok: true,
    passed: normalized.verdict !== 'revise_required',
    review_id: reviewId,
    tier,
    executor,
    reviewer: {
      runner: runner.id,
      label: runner.label,
      model: entry.reviewer_model,
      reasoning: entry.reasoning,
      used_fallback: usedFallback,
      duration_ms: entry.duration_ms,
    },
    files: entry.files.map(({ path: p, name, sha256 }) => ({ path: p, name, sha256 })),
    ...normalized,
  };
}

/**
 * 供 delivery_check 调用的交叉复核闸门核验：
 * 核对 L2/L3 交付文件的当前 SHA-256 是否已通过异构复核。
 */
export function verifyCrossReviewGate({
  files = [],
  tier: rawTier = '',
  executor: rawExecutor = '',
  hostIsAntigravity = false,
  skipReason = '',
  configOverride = null,
} = {}) {
  const tier = normalizeTier(rawTier);
  const cfg = normalizeCrossReviewConfig(configOverride || getConfig().cross_review);
  const issues = [];
  const receipts = [];

  if (!tier || tier === 'L1' || !cfg.enabled || cfg.gate_mode === 'off' || !cfg.tiers.includes(tier)) {
    return { active: false, tier: tier || '', gate_mode: cfg.gate_mode, issues, receipts };
  }
  if (!files.length) {
    return { active: false, tier, gate_mode: cfg.gate_mode, issues, receipts };
  }

  const executor = normalizeExecutor(rawExecutor, hostIsAntigravity);
  const severity = cfg.gate_mode === 'hard' ? 'error' : 'warning';
  const cleanSkip = String(skipReason || '').trim();

  if (cleanSkip) {
    issues.push({
      code: 'CROSS_REVIEW_SKIPPED_EXPLICIT',
      category: 'cross_review_gate',
      severity: 'warning',
      file: files.map((f) => path.basename(f)).join('、'),
      location: '交叉复核闸门',
      message: `已显式跳过 ${tier} 异构交叉复核（理由：${cleanSkip.slice(0, 120)}）`,
      suggestion: '请在随文交付说明中向律师标注本次未做对向模型复核',
    });
    return { active: true, skipped: true, skip_reason: cleanSkip, tier, gate_mode: cfg.gate_mode, issues, receipts };
  }

  const entries = readLedger();
  const route = cfg.routes[executor] || cfg.routes.zcode;
  const targetRunner = route.runner || (executor === 'zcode' ? 'antigravity' : 'zcode');

  for (const fp of files) {
    if (!fs.existsSync(fp) || !fs.statSync(fp).isFile()) continue;
    const label = path.basename(fp);
    const key = normFileKey(fp);
    const currentHash = sha256File(fp);

    // 1. 优先匹配同一路径且哈希一致的最新复核回执（按时间降序，ledger 顶部最新）
    const exactMatch = entries.find((e) =>
      Array.isArray(e.files) && e.files.some((f) => (f.key || normFileKey(f.path)) === key && f.sha256 === currentHash),
    );
    // 也允许改名移动后按内容哈希匹配（仅作精确匹配）
    const hashMatch = exactMatch || entries.find((e) =>
      Array.isArray(e.files) && e.files.some((f) => f.sha256 === currentHash),
    );

    if (!hashMatch) {
      // 检查是否曾经复核过该路径，但文件后来被改动过
      const stale = entries.find((e) =>
        Array.isArray(e.files) && e.files.some((f) => (f.key || normFileKey(f.path)) === key),
      );
      if (stale) {
        issues.push({
          code: 'CROSS_REVIEW_STALE',
          category: 'cross_review_gate',
          severity,
          file: label,
          location: fp,
          message: `文件「${label}」在上次交叉复核（${stale.review_id}，${stale.reviewer_label}/${stale.reviewer_model}）后已发生修改，当前内容尚未复验`,
          suggestion: `请再次调用 cross_review(files=["${fp}"], tier="${tier}") 复验最新定稿；如确需跳过请传 skipCrossReviewReason`,
        });
      } else {
        issues.push({
          code: 'CROSS_REVIEW_MISSING',
          category: 'cross_review_gate',
          severity,
          file: label,
          location: fp,
          message: `${tier} 正式成果「${label}」尚未经过对向模型交叉复核（当前执行端：${executor}，目标复核引擎：${targetRunner}）`,
          suggestion: `交付前请先调用 cross_review(files=["${fp}"], tier="${tier}") 由对向引擎复核；若对向不可用且经律师确认，可传 skipCrossReviewReason 跳过`,
        });
      }
      continue;
    }

    // 2. 校验确属异构对向复核（防止同端自审）
    if (hashMatch.reviewer_runner === executor) {
      issues.push({
        code: 'CROSS_REVIEW_SAME_HOST',
        category: 'cross_review_gate',
        severity,
        file: label,
        location: fp,
        message: `文件「${label}」的复核记录（${hashMatch.review_id}）来自同端引擎「${executor}」，不符合异构交叉复核要求`,
        suggestion: `请调用 cross_review 由对向引擎（${targetRunner}）重新复核`,
      });
      continue;
    }

    // 3. 校验复核结论是否通过
    if (hashMatch.verdict === 'revise_required' || (hashMatch.blocking_count || 0) > 0) {
      issues.push({
        code: 'CROSS_REVIEW_BLOCKED',
        category: 'cross_review_gate',
        severity,
        file: label,
        location: fp,
        message: `文件「${label}」的交叉复核（${hashMatch.review_id}，${hashMatch.reviewer_label}/${hashMatch.reviewer_model}）尚有 ${hashMatch.blocking_count || 1} 项阻断问题未解决`,
        suggestion: '请按阻断问题逐项修改文书后重新调用 cross_review 复验通过',
      });
      continue;
    }

    receipts.push({
      file: label,
      path: fp,
      sha256: currentHash.slice(0, 12),
      review_id: hashMatch.review_id,
      at: hashMatch.at,
      reviewer_runner: hashMatch.reviewer_runner,
      reviewer_label: hashMatch.reviewer_label,
      reviewer_model: hashMatch.reviewer_model,
      verdict: hashMatch.verdict,
    });
  }

  return { active: true, skipped: false, tier, gate_mode: cfg.gate_mode, executor, issues, receipts };
}
