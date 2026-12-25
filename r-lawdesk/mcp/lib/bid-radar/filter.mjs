// 招投标雷达：规则过滤与评分（关键词、地域、预算区间、排除词）。

/**
 * 解析中文预算金额文本为人民币元（number | null）。
 * 支持："50万元"、"120.5万"、"380,000元"、"2.5亿元"、纯数字。
 */
export function parseBudget(value) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'number') return Number.isFinite(value) && value >= 0 ? value : null;
  const text = String(value).replace(/[,，\s￥¥]/g, '');
  const m = /(\d+(?:\.\d+)?)(亿|万|千)?(?:元|人民币)?/.exec(text);
  if (!m) return null;
  const num = Number(m[1]);
  if (!Number.isFinite(num)) return null;
  const unit = m[2] || '';
  if (unit === '亿') return Math.round(num * 1e8);
  if (unit === '万') return Math.round(num * 1e4);
  if (unit === '千') return Math.round(num * 1e3);
  return Math.round(num);
}

/**
 * 针对单条规则给标讯打分。
 */
function evaluateSingleRule(notice, rule) {
  const title = String(notice.title || '');
  const summary = String(notice.summary || '');
  const purchaser = String(notice.purchaser || '');
  const region = String(notice.region || '');
  const fullText = `${title} ${summary} ${purchaser} ${region}`;

  // 1. 来源过滤
  const sources = Array.isArray(rule.sources) ? rule.sources.filter(Boolean) : [];
  if (sources.length && !sources.includes(notice.source)) {
    return { matched: false, score: 0, matchedKeywords: [], excludedBy: 'source_mismatch', reason: '来源不在规则范围内' };
  }

  // 2. 排除词（命中任一即剔除）
  const excludeWords = Array.isArray(rule.exclude_words) ? rule.exclude_words.filter(Boolean) : [];
  for (const word of excludeWords) {
    if (fullText.includes(word)) {
      return { matched: false, score: 0, matchedKeywords: [], excludedBy: word, reason: `命中排除词「${word}」` };
    }
  }

  // 3. 地域匹配
  const regions = Array.isArray(rule.regions) ? rule.regions.filter(Boolean) : [];
  let regionBonus = 0;
  if (regions.length) {
    const regionHaystack = `${region} ${title} ${purchaser}`;
    const hitRegion = regions.find((r) => r === '全国' || regionHaystack.includes(r));
    if (!hitRegion) {
      return { matched: false, score: 0, matchedKeywords: [], excludedBy: 'region_mismatch', reason: '地域不匹配' };
    }
    regionBonus = hitRegion === '全国' ? 2 : 10;
  }

  // 4. 预算门槛
  const budget = notice.budget ?? parseBudget(notice.budget_text);
  const minBudget = rule.min_budget !== null && rule.min_budget !== undefined ? Number(rule.min_budget) : null;
  const maxBudget = rule.max_budget !== null && rule.max_budget !== undefined ? Number(rule.max_budget) : null;
  if (budget !== null) {
    if (minBudget !== null && Number.isFinite(minBudget) && budget < minBudget) {
      return { matched: false, score: 0, matchedKeywords: [], excludedBy: 'below_min_budget', reason: `预算低于门槛（${budget} < ${minBudget}）` };
    }
    if (maxBudget !== null && Number.isFinite(maxBudget) && budget > maxBudget) {
      return { matched: false, score: 0, matchedKeywords: [], excludedBy: 'above_max_budget', reason: `预算高于上限（${budget} > ${maxBudget}）` };
    }
  }

  // 5. 关键词打分（标题命中权重大于正文）
  const keywords = Array.isArray(rule.keywords) ? rule.keywords.filter(Boolean) : [];
  const matchedKeywords = [];
  let rawScore = 0;
  if (keywords.length) {
    for (const kw of keywords) {
      const inTitle = title.includes(kw);
      const inBody = !inTitle && (summary.includes(kw) || purchaser.includes(kw));
      if (inTitle) {
        matchedKeywords.push(kw);
        rawScore += 30;
      } else if (inBody) {
        matchedKeywords.push(kw);
        rawScore += 15;
      }
    }
    if (!matchedKeywords.length) {
      return { matched: false, score: 0, matchedKeywords: [], excludedBy: 'no_keyword', reason: '未命中任何关键词' };
    }
  } else {
    rawScore = 20; // 规则未限制关键词时给基础分
  }

  // 附加分：地域、预算完整度、截止日期、项目编号
  rawScore += regionBonus;
  if (budget !== null && budget > 0) {
    rawScore += budget >= 500_000 ? 12 : budget >= 100_000 ? 8 : 4;
  }
  if (notice.deadline) rawScore += 5;
  if (notice.project_code) rawScore += 3;

  const weight = Number.isFinite(Number(rule.weight)) && Number(rule.weight) > 0 ? Number(rule.weight) : 1.0;
  const score = Math.min(100, Math.round(rawScore * weight * 10) / 10);

  return {
    matched: true,
    score,
    matchedKeywords,
    excludedBy: null,
    reason: `命中规则「${rule.name || rule.id}」（${matchedKeywords.join('、') || '全量'}）`,
  };
}

/**
 * 综合全部启用规则为标讯评分。
 */
export function scoreNotice(notice, rules = []) {
  const activeRules = (rules || []).filter((r) => r && r.enabled !== false && r.enabled !== 0);
  if (!activeRules.length) {
    return {
      matched: true,
      score: 50,
      matchedKeywords: [],
      matchedRules: [],
      excludedBy: null,
      reasons: ['未配置过滤规则，默认保留'],
    };
  }

  let bestScore = 0;
  const matchedKeywords = new Set();
  const matchedRules = [];
  const reasons = [];
  let firstExclude = null;

  for (const rule of activeRules) {
    const res = evaluateSingleRule(notice, rule);
    if (res.matched) {
      if (res.score > bestScore) bestScore = res.score;
      for (const kw of res.matchedKeywords) matchedKeywords.add(kw);
      matchedRules.push(rule.id || rule.name);
      reasons.push(res.reason);
    } else if (!firstExclude) {
      firstExclude = res.excludedBy;
    }
  }

  return {
    matched: matchedRules.length > 0,
    score: bestScore,
    matchedKeywords: [...matchedKeywords],
    matchedRules,
    excludedBy: matchedRules.length > 0 ? null : firstExclude,
    reasons,
  };
}

/**
 * 批量过滤并附加 score / matched_keywords / budget 字段。
 */
export function filterNotices(notices, rules = [], { minScore = 0, keepUnmatched = false } = {}) {
  const kept = [];
  const rejected = [];
  for (const raw of notices || []) {
    const budget = raw.budget ?? parseBudget(raw.budget_text);
    const enriched = { ...raw, budget };
    const evalRes = scoreNotice(enriched, rules);
    const item = {
      ...enriched,
      score: evalRes.score,
      matched_keywords: evalRes.matchedKeywords,
      matched_rules: evalRes.matchedRules,
      excluded_by: evalRes.excludedBy,
    };
    if ((evalRes.matched && evalRes.score >= minScore) || keepUnmatched) {
      kept.push(item);
    } else {
      rejected.push(item);
    }
  }
  kept.sort((a, b) => (b.score - a.score) || String(b.publish_date || '').localeCompare(String(a.publish_date || '')));
  return { kept, rejected };
}
