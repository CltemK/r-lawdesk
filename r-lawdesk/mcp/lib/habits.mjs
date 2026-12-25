// r-lawdesk · WP-09 改稿差异学习闭环（Diff Learn）
// 纯 Node 24 标准库实现，零外部依赖。
// 对比初稿（draftText）与律师手工定稿（finalText），提炼 1–3 条可复用偏好候选；
// 经律师显式确认（habitConfirm）后写入 ~/.zcode/r-lawdesk/lawyer-habits.json，
// 并可通过 habitPromptBlock() 输出精简提示块注入 lawdesk-drafting / contract-review。

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export function defaultHabitsPath() {
  const home = process.env.LAWDESK_HOME || path.join(os.homedir(), '.zcode', 'r-lawdesk');
  return path.join(home, 'lawyer-habits.json');
}

function readHabitsStore(storePath) {
  const file = path.resolve(storePath || defaultHabitsPath());
  if (!fs.existsSync(file)) {
    return { file, data: { schema: 1, updatedAt: null, habits: [] } };
  }
  try {
    let raw = fs.readFileSync(file, 'utf8');
    if (raw.charCodeAt(0) === 0xfeff) raw = raw.slice(1);
    const parsed = JSON.parse(raw);
    if (!parsed || !Array.isArray(parsed.habits)) {
      return { file, data: { schema: 1, updatedAt: null, habits: [] } };
    }
    return { file, data: parsed };
  } catch {
    return { file, data: { schema: 1, updatedAt: null, habits: [] } };
  }
}

function writeHabitsStore(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  fs.renameSync(tmp, file);
}

// ------------------------------------------------------------------ 行级 LCS Diff

function diffLines(aLines, bLines) {
  const m = aLines.length;
  const n = bLines.length;
  // 控制超长文档内存：超过 800 行按首尾/分块截断比对
  const maxN = 800;
  const A = aLines.slice(0, maxN);
  const B = bLines.slice(0, maxN);
  const rows = A.length;
  const cols = B.length;
  const dp = Array.from({ length: rows + 1 }, () => new Uint16Array(cols + 1));

  for (let i = rows - 1; i >= 0; i--) {
    for (let j = cols - 1; j >= 0; j--) {
      if (A[i] === B[j]) dp[i][j] = dp[i + 1][j + 1] + 1;
      else dp[i][j] = dp[i + 1][j] >= dp[i][j + 1] ? dp[i + 1][j] : dp[i][j + 1];
    }
  }

  const ops = [];
  let i = 0;
  let j = 0;
  while (i < rows && j < cols) {
    if (A[i] === B[j]) {
      ops.push({ type: 'equal', a: A[i], b: B[j] });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      ops.push({ type: 'del', a: A[i] });
      i++;
    } else {
      ops.push({ type: 'add', b: B[j] });
      j++;
    }
  }
  while (i < rows) ops.push({ type: 'del', a: A[i++] });
  while (j < cols) ops.push({ type: 'add', b: B[j++] });
  return ops;
}

/** 将相邻的 del/add 归组为改写块（hunks）。 */
function groupHunks(ops) {
  const hunks = [];
  let cur = null;
  for (const op of ops) {
    if (op.type === 'equal') {
      if (cur) {
        hunks.push(cur);
        cur = null;
      }
      continue;
    }
    if (!cur) cur = { dels: [], adds: [] };
    if (op.type === 'del') cur.dels.push(op.a);
    else cur.adds.push(op.b);
  }
  if (cur) hunks.push(cur);
  return hunks;
}

/** 提取单对改写行中最小公共前后缀之外的替换片段 (from -> to)。 */
function extractInlineSubstitution(before, after) {
  if (!before || !after || before === after) return null;
  let prefix = 0;
  const minLen = Math.min(before.length, after.length);
  while (prefix < minLen && before[prefix] === after[prefix]) prefix++;
  let suffix = 0;
  while (
    suffix < minLen - prefix &&
    before[before.length - 1 - suffix] === after[after.length - 1 - suffix]
  ) {
    suffix++;
  }
  const from = before.slice(prefix, before.length - suffix).trim();
  const to = after.slice(prefix, after.length - suffix).trim();
  if (!from && !to) return null;
  return { from, to };
}

function makeProposalId(category, rule) {
  return `hab-${crypto.createHash('sha1').update(`${category}:${rule}`).digest('hex').slice(0, 10)}`;
}

// ------------------------------------------------------------------ 偏好提炼规则

const AI_FILLERS = [
  '值得注意的是',
  '需要指出的是',
  '综上所述',
  '总而言之',
  '不可否认',
  '显而易见',
  '在此基础上',
  '换言之',
  '由此可见',
  '此外，还需要强调的是',
];

function detectNumberingStyle(lines) {
  const counts = {
    arabicDot: 0, // 1. / 2.
    cnArticle: 0, // 第一条 / 第二条
    cnEnum: 0, // 一、 / 二、
    cnParen: 0, // （一） / （二）
    asciiParen: 0, // (1) / (2)
  };
  for (const ln of lines) {
    const t = ln.trim();
    if (/^\d+\.\s*\S/.test(t)) counts.arabicDot++;
    else if (/^第[一二三四五六七八九十百]+条/.test(t)) counts.cnArticle++;
    else if (/^[一二三四五六七八九十]+、/.test(t)) counts.cnEnum++;
    else if (/^（[一二三四五六七八九十]+）/.test(t)) counts.cnParen++;
    else if (/^\(\d+\)/.test(t)) counts.asciiParen++;
  }
  return counts;
}

const STYLE_LABELS = {
  arabicDot: '阿拉伯数字点号（1. 2.）',
  cnArticle: '中文条款体（第一条、第二条）',
  cnEnum: '中文顿号体（一、二、）',
  cnParen: '全角括号中文序（（一）（二））',
  asciiParen: '半角括号数字序（(1)(2)）',
};

/**
 * 对比初稿与律师定稿，提炼 1–3 条可复用写作/改稿偏好候选。
 * @param {{ draftText: string, finalText: string, context?: string, maxProposals?: number }} options
 */
export function habitDiffPropose({ draftText, finalText, context = '', maxProposals = 3 } = {}) {
  if (typeof draftText !== 'string' || typeof finalText !== 'string') {
    throw new Error('habitDiffPropose 需要传入字符串 draftText 和 finalText');
  }

  const draftLines = draftText.split(/\r?\n/).map((s) => s.trimEnd());
  const finalLines = finalText.split(/\r?\n/).map((s) => s.trimEnd());

  if (draftLines.join('\n').trim() === finalLines.join('\n').trim()) {
    return {
      changed: false,
      stats: { addedLines: 0, deletedLines: 0, hunks: 0 },
      proposals: [],
    };
  }

  const ops = diffLines(draftLines, finalLines);
  const hunks = groupHunks(ops);
  const addedLines = ops.filter((o) => o.type === 'add').length;
  const deletedLines = ops.filter((o) => o.type === 'del').length;

  const candidates = []; // { category, rule, rationale, beforeSample, afterSample, score, evidenceCount }

  // 1. 编号风格迁移检测（numbering）
  const dStyle = detectNumberingStyle(draftLines);
  const fStyle = detectNumberingStyle(finalLines);
  for (const fromKey of Object.keys(dStyle)) {
    for (const toKey of Object.keys(fStyle)) {
      if (fromKey === toKey) continue;
      if (dStyle[fromKey] >= 2 && fStyle[fromKey] === 0 && fStyle[toKey] >= 2 && dStyle[toKey] === 0) {
        candidates.push({
          category: 'numbering',
          rule: `优先使用${STYLE_LABELS[toKey]}，替代${STYLE_LABELS[fromKey]}`,
          rationale: `定稿将 ${dStyle[fromKey]} 处${STYLE_LABELS[fromKey]}统一改为了${STYLE_LABELS[toKey]}`,
          beforeSample: draftLines.find((l) => l.trim()) || '',
          afterSample: finalLines.find((l) => l.trim()) || '',
          score: 95,
          evidenceCount: fStyle[toKey],
        });
      }
    }
  }

  // 2. 高频用词/称谓替换检测（terminology）
  const subFreq = new Map(); // "from=>to" -> { from, to, count, beforeLine, afterLine }
  for (const h of hunks) {
    const pairs = Math.min(h.dels.length, h.adds.length);
    for (let k = 0; k < pairs; k++) {
      const sub = extractInlineSubstitution(h.dels[k], h.adds[k]);
      if (!sub || !sub.from || !sub.to) continue;
      if (sub.from.length <= 16 && sub.to.length <= 16) {
        const key = `${sub.from}=>${sub.to}`;
        const prev = subFreq.get(key) || {
          from: sub.from,
          to: sub.to,
          count: 0,
          beforeLine: h.dels[k].trim(),
          afterLine: h.adds[k].trim(),
        };
        prev.count++;
        subFreq.set(key, prev);
      }
    }
  }

  // 同时做全文级已知法律常见替换词扫描（即使同一行改了多处也能捕捉）
  const COMMON_PAIRS = [
    ['贵公司', '贵司'],
    ['本所', '我所'],
    ['应当', '应'],
    ['甲方', '委托人'],
    ['乙方', '受托人'],
    ['鉴于此', '据此'],
    ['进行协商', '协商'],
    ['进行支付', '支付'],
    ['进行审核', '审核'],
    ['予以确认', '确认'],
  ];
  for (const [from, to] of COMMON_PAIRS) {
    const dCount = (draftText.match(new RegExp(from, 'g')) || []).length;
    const fCount = (finalText.match(new RegExp(from, 'g')) || []).length;
    const dTo = (draftText.match(new RegExp(to, 'g')) || []).length;
    const fTo = (finalText.match(new RegExp(to, 'g')) || []).length;
    if (dCount >= 2 && fCount < dCount && fTo - dTo >= 2) {
      const key = `${from}=>${to}`;
      if (!subFreq.has(key)) {
        subFreq.set(key, {
          from,
          to,
          count: Math.min(dCount - fCount, fTo - dTo),
          beforeLine: `含「${from}」（初稿 ${dCount} 处）`,
          afterLine: `替换为「${to}」（定稿 ${fTo} 处）`,
        });
      }
    }
  }

  const sortedSubs = [...subFreq.values()].sort((a, b) => b.count - a.count);
  for (const s of sortedSubs.slice(0, 2)) {
    if (s.count >= 2 || (s.from.length >= 2 && s.to.length >= 2 && sortedSubs.length === 1)) {
      candidates.push({
        category: 'terminology',
        rule: `用词偏好：优先使用「${s.to}」替代「${s.from}」`,
        rationale: `定稿中出现 ${s.count} 处将「${s.from}」改写为「${s.to}」`,
        beforeSample: s.beforeLine.slice(0, 80),
        afterSample: s.afterLine.slice(0, 80),
        score: 70 + Math.min(25, s.count * 8),
        evidenceCount: s.count,
      });
    }
  }

  // 3. 去 AI 味套话 / 冗余修饰删除检测（style）
  const removedFillers = [];
  for (const f of AI_FILLERS) {
    if (draftText.includes(f) && !finalText.includes(f)) {
      removedFillers.push(f);
    }
  }
  if (removedFillers.length > 0) {
    candidates.push({
      category: 'style',
      rule: `避免使用过渡套话（如「${removedFillers.slice(0, 3).join('」「')}」），直接陈述判断与依据`,
      rationale: `定稿删除了初稿中的 ${removedFillers.length} 处套话表达`,
      beforeSample: removedFillers.slice(0, 3).join('、'),
      afterSample: '（已删除，直接陈述结论）',
      score: 88,
      evidenceCount: removedFillers.length,
    });
  }

  // 4. 篇幅精简偏好检测（style）
  const dLen = draftText.replace(/\s+/g, '').length;
  const fLen = finalText.replace(/\s+/g, '').length;
  if (dLen >= 60 && fLen > 0 && (dLen - fLen) / dLen >= 0.2) {
    const pct = Math.round(((dLen - fLen) / dLen) * 100);
    candidates.push({
      category: 'style',
      rule: '行文偏好精炼克制，删减铺垫与重复论证，控制篇幅',
      rationale: `定稿较初稿净精简约 ${pct}%（${dLen} 字 → ${fLen} 字）`,
      beforeSample: `初稿约 ${dLen} 字`,
      afterSample: `定稿约 ${fLen} 字`,
      score: 65,
      evidenceCount: deletedLines,
    });
  }

  // 5. 标点/加粗格式规范化检测（formatting）
  const dBold = (draftText.match(/\*\*[^*]+\*\*/g) || []).length;
  const fBold = (finalText.match(/\*\*[^*]+\*\*/g) || []).length;
  if (dBold >= 3 && fBold <= Math.floor(dBold / 3)) {
    candidates.push({
      category: 'formatting',
      rule: '正文减少不必要的 Markdown 加粗强调，保持书面平实排版',
      rationale: `定稿将加粗标记从 ${dBold} 处缩减至 ${fBold} 处`,
      beforeSample: `${dBold} 处 **加粗**`,
      afterSample: `${fBold} 处 **加粗**`,
      score: 76,
      evidenceCount: dBold - fBold,
    });
  }

  // 6. 整段/条款增删检测（clause）
  const pureAddedBlocks = hunks.filter((h) => h.dels.length === 0 && h.adds.some((l) => l.trim().length >= 8));
  if (pureAddedBlocks.length > 0) {
    const sample = pureAddedBlocks[0].adds.find((l) => l.trim().length >= 8).trim();
    const clauseTitle = /^(?:第[一二三四五六七八九十]+条|[一二三四五六七八九十]+、|\d+\.)\s*([^\s：:，。]{2,12})/.exec(sample);
    if (clauseTitle) {
      candidates.push({
        category: 'clause',
        rule: `同类文书建议保留/补充「${clauseTitle[1]}」条款`,
        rationale: `律师在定稿中手工补充了「${clauseTitle[1]}」相关内容`,
        beforeSample: '（初稿未包含）',
        afterSample: sample.slice(0, 80),
        score: 72,
        evidenceCount: pureAddedBlocks.length,
      });
    }
  }

  // 排序并截取 1–maxProposals 条
  candidates.sort((a, b) => b.score - a.score);
  const now = new Date().toISOString();
  const proposals = candidates.slice(0, Math.max(1, maxProposals)).map((c) => ({
    id: makeProposalId(c.category, c.rule),
    category: c.category,
    rule: c.rule,
    rationale: c.rationale,
    beforeSample: c.beforeSample,
    afterSample: c.afterSample,
    evidenceCount: c.evidenceCount,
    confidence: Math.min(0.99, Math.round((c.score / 100) * 100) / 100),
    context: String(context || '').trim(),
    status: 'proposed',
    createdAt: now,
  }));

  return {
    changed: true,
    stats: { addedLines, deletedLines, hunks: hunks.length },
    proposals,
  };
}

/**
 * 确认或拒绝一条习惯偏好，写入本地 lawyer-habits.json。
 * 支持传入 proposal 对象或已存 id。
 */
export function habitConfirm({ id, proposal, action = 'confirm', storePath } = {}) {
  const { file, data } = readHabitsStore(storePath);
  const now = new Date().toISOString();

  if (action === 'reject' || action === 'remove') {
    const targetId = id || proposal?.id;
    const before = data.habits.length;
    data.habits = data.habits.filter((h) => h.id !== targetId);
    data.updatedAt = now;
    writeHabitsStore(file, data);
    return {
      ok: true,
      action,
      removed: before - data.habits.length,
      storePath: file,
    };
  }

  // confirm
  let existing = id ? data.habits.find((h) => h.id === id) : null;
  if (!existing && proposal?.rule) {
    existing = data.habits.find((h) => h.rule === proposal.rule || h.id === proposal.id);
  }

  if (existing) {
    existing.status = 'confirmed';
    existing.confirmedCount = (existing.confirmedCount || 1) + 1;
    existing.updatedAt = now;
    if (proposal?.context && !existing.contexts?.includes(proposal.context)) {
      existing.contexts = [...(existing.contexts || []), proposal.context];
    }
  } else {
    if (!proposal || !proposal.rule) {
      throw new Error('habitConfirm 确认新偏好时需提供 proposal（至少包含 rule）');
    }
    const category = String(proposal.category || 'style');
    const newHabit = {
      id: proposal.id || makeProposalId(category, proposal.rule),
      category,
      rule: String(proposal.rule).trim(),
      rationale: String(proposal.rationale || '').trim(),
      beforeSample: String(proposal.beforeSample || '').trim(),
      afterSample: String(proposal.afterSample || '').trim(),
      contexts: proposal.context ? [String(proposal.context).trim()] : [],
      status: 'confirmed',
      confirmedCount: 1,
      createdAt: proposal.createdAt || now,
      updatedAt: now,
    };
    data.habits.push(newHabit);
    existing = newHabit;
  }

  data.updatedAt = now;
  writeHabitsStore(file, data);

  return {
    ok: true,
    action: 'confirm',
    habit: existing,
    total: data.habits.length,
    storePath: file,
  };
}

/**
 * 列出已保存的律师写作/改稿习惯。
 */
export function habitList({ storePath, category, status = 'confirmed' } = {}) {
  const { file, data } = readHabitsStore(storePath);
  let list = data.habits;
  if (status && status !== 'all') {
    list = list.filter((h) => h.status === status);
  }
  if (category) {
    list = list.filter((h) => h.category === category);
  }
  return {
    storePath: file,
    total: list.length,
    habits: list,
  };
}

/**
 * 生成可注入 workflow_brief / 起草指令的精简个人偏好提示块。
 */
export function habitPromptBlock({ storePath, category, maxItems = 12 } = {}) {
  const { habits } = habitList({ storePath, category, status: 'confirmed' });
  if (!habits.length) return '';

  const sorted = [...habits]
    .sort((a, b) => (b.confirmedCount || 1) - (a.confirmedCount || 1))
    .slice(0, maxItems);

  const lines = ['## 律师个人写作与改稿偏好（已确认）'];
  for (let i = 0; i < sorted.length; i++) {
    const h = sorted[i];
    lines.push(`${i + 1}. [${h.category}] ${h.rule}`);
  }
  return lines.join('\n');
}
