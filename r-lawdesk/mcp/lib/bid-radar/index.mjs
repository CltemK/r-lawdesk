// 招投标雷达（WP-07）对外高层入口（精简双渠道：AlphaLawyer 法律招标 + 东风汽车非招标采购）。
// 提供 radarRefresh / radarList / radarRules / radarMark / radarToProject。

import fs from 'node:fs';
import path from 'node:path';

import { getConfig, nowIso, today, writeJsonAtomic } from '../store.mjs';
import { ADAPTERS, DEFAULT_SOURCES, fetchFromAdapters, getAdapter, listAdapters, registerAdapter } from './adapters/index.mjs';
import { extractWinnerInfo, matchAwards } from './awards.mjs';
import { filterNotices, parseBudget, scoreNotice } from './filter.mjs';
import { foldNotices, normalizeProjectCode, normalizeTitle, titleSimilarity } from './fold.mjs';
import { DEFAULT_DB_PATH, DEFAULT_LEGAL_KEYWORDS, DEFAULT_RULES, openBidRadarStore, VALID_BOOKMARK_STATUSES } from './store.mjs';

function sanitizeDirName(name) {
  return String(name || '未命名投标项目')
    .replace(/[\\/:*?"<>|\r\n\t]+/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60) || '未命名投标项目';
}

function formatBudgetDisplay(notice) {
  if (notice.budget_text) return notice.budget_text;
  if (typeof notice.budget === 'number' && Number.isFinite(notice.budget)) {
    return notice.budget >= 10000 ? `${(notice.budget / 10000).toFixed(2).replace(/\.00$/, '')} 万元` : `${notice.budget} 元`;
  }
  return '未披露';
}

/**
 * 拉取、过滤、折叠、落库并自动匹配中标/成交结果公告，同时持久化每个渠道的拉取诊断明细（杜绝暗箱过滤）。
 */
export async function radarRefresh({
  sources = DEFAULT_SOURCES,
  keywords,
  legalOnly = true,
  alphaRegion = '',
  endpoints = {},
  pageSize = 30,
  timeoutMs = 12000,
  fetchImpl,
  lawmcpDir = '',
  dbPath = DEFAULT_DB_PATH(),
  rules: rulesOverride = null,
  similarityThreshold = 0.72,
  keepUnmatched,
} = {}) {
  const store = openBidRadarStore(dbPath);
  try {
    const customKeywords = Array.isArray(keywords) && keywords.length
      ? [...new Set(keywords.map((k) => String(k || '').trim()).filter(Boolean))]
      : null;

    // 杜绝旧版 bid_rules 隐藏的 regions / min_budget / exclude_words 暗箱吞掉标讯：
    // 除非调用方显式传入 rulesOverride，否则仅按前端明文可见的 keywords 生成透明规则。
    const finalKeywords = customKeywords && customKeywords.length ? customKeywords : DEFAULT_LEGAL_KEYWORDS;
    const activeRules = rulesOverride || [{
      id: 'rule-legal-core',
      name: '核心法律服务标讯',
      enabled: true,
      keywords: finalKeywords,
      regions: [],
      min_budget: null,
      max_budget: null,
      exclude_words: [],
      sources: [],
      weight: 1.0,
    }];

    const fetched = await fetchFromAdapters({
      sources,
      keywords: finalKeywords,
      legalOnly,
      alphaRegion,
      endpoints,
      pageSize,
      timeoutMs,
      fetchImpl,
      lawmcpDir,
    });

    const effectiveKeepUnmatched = keepUnmatched !== undefined ? Boolean(keepUnmatched) : !legalOnly;
    const { kept, rejected } = filterNotices(fetched.notices, activeRules, { keepUnmatched: effectiveKeepUnmatched });
    const { notices: foldedNotices, groups } = foldNotices(kept, { similarityThreshold });

    store.upsertNotices(foldedNotices);

    const existingAll = store.listNotices({ primaryOnly: false, limit: 1000 }).notices;
    const awardMatchRes = matchAwards(fetched.awards, existingAll);

    for (const m of awardMatchRes.matched) {
      store.upsertAward(m.award);
    }
    for (const u of awardMatchRes.unmatched) {
      store.upsertAward(u);
    }

    const refreshedAt = nowIso();
    const keptBySource = new Map();
    for (const n of kept) {
      keptBySource.set(n.source, (keptBySource.get(n.source) || 0) + 1);
    }
    const rejectedBySource = new Map();
    const rejectReasonsBySource = new Map();
    for (const r of rejected) {
      rejectedBySource.set(r.source, (rejectedBySource.get(r.source) || 0) + 1);
      const reason = String(r.excluded_by || 'unmatched');
      if (!rejectReasonsBySource.has(r.source)) rejectReasonsBySource.set(r.source, {});
      const map = rejectReasonsBySource.get(r.source);
      map[reason] = (map[reason] || 0) + 1;
    }

    const enrichedStatuses = fetched.statuses.map((st) => {
      const hitCount = keptBySource.get(st.source) || 0;
      const rejectedCount = rejectedBySource.get(st.source) || 0;
      const rejectReasons = rejectReasonsBySource.get(st.source) || {};
      const run = {
        source: st.source,
        name: st.name,
        ok: st.ok,
        fetched_count: st.notices,
        hit_count: hitCount,
        rejected_count: rejectedCount,
        reject_reasons: rejectReasons,
        award_count: st.awards,
        query_desc: st.query_desc || '',
        error: st.error || '',
        fetched_at: refreshedAt,
      };
      store.upsertSourceRun(run);
      return {
        ...st,
        hit_count: hitCount,
        rejected_count: rejectedCount,
        reject_reasons: rejectReasons,
        fetched_at: refreshedAt,
      };
    });

    const summary = store.stats();
    return {
      ok: enrichedStatuses.some((s) => s.ok) || enrichedStatuses.length === 0,
      refreshed_at: refreshedAt,
      legal_only: Boolean(legalOnly),
      alpha_region: String(alphaRegion || ''),
      keywords: finalKeywords,
      fetched_notices: fetched.notices.length,
      kept_notices: kept.length,
      rejected_notices: rejected.length,
      folded_groups: groups.length,
      fetched_awards: fetched.awards.length,
      awards_matched: awardMatchRes.matched.length,
      sources_status: enrichedStatuses,
      source_runs: store.listSourceRuns(),
      stats: summary,
    };
  } finally {
    store.close();
  }
}

/**
 * 查询标讯列表、筛选项聚合与各渠道最近拉取诊断状态。
 */
export function radarList({
  status = '',
  source = '',
  sources = DEFAULT_SOURCES,
  region = '',
  procurementMethod = '',
  deadlineState = '',
  publishDays = 0,
  minScore = null,
  keyword = '',
  legalOnly = false,
  legalKeywords = [],
  primaryOnly = true,
  limit = 100,
  offset = 0,
  dbPath = DEFAULT_DB_PATH(),
} = {}) {
  const store = openBidRadarStore(dbPath);
  try {
    const res = store.listNotices({
      status,
      source,
      sources: source ? [] : sources,
      region,
      procurementMethod,
      deadlineState,
      publishDays,
      minScore,
      keyword,
      legalOnly,
      legalKeywords,
      primaryOnly,
      limit,
      offset,
    });
    const facets = store.listFilterFacets({ sources });
    return {
      notices: res.notices,
      total: res.total,
      unfiltered_total: facets.unfiltered_total,
      facets: {
        regions: facets.regions,
        procurement_methods: facets.procurement_methods,
      },
      source_runs: store.listSourceRuns(),
      stats: store.stats(),
    };
  } finally {
    store.close();
  }
}

/**
 * 管理过滤规则：action = 'list' | 'upsert' | 'delete' | 'reset_defaults'。
 */
export function radarRules({ action = 'list', rule = null, id = '', dbPath = DEFAULT_DB_PATH() } = {}) {
  const store = openBidRadarStore(dbPath);
  try {
    if (action === 'list') {
      return { ok: true, rules: store.ensureDefaultRules() };
    }
    if (action === 'upsert') {
      if (!rule || typeof rule !== 'object') throw new Error('缺少 rule 参数');
      const saved = store.upsertRule(rule);
      return { ok: true, rule: saved, rules: store.listRules() };
    }
    if (action === 'delete') {
      if (!id) throw new Error('缺少规则 id');
      const deleted = store.deleteRule(id);
      return { ok: deleted, deleted, rules: store.listRules() };
    }
    if (action === 'reset_defaults') {
      for (const r of DEFAULT_RULES) store.upsertRule(r);
      return { ok: true, rules: store.listRules() };
    }
    throw new Error(`不支持的规则操作：${action}`);
  } finally {
    store.close();
  }
}

/**
 * 更新标讯书签状态（new / saved / ignored / converted）。
 */
export function radarMark({ noticeId, status, note = '', projectDir = '', dbPath = DEFAULT_DB_PATH() } = {}) {
  if (!noticeId) throw new Error('缺少 noticeId');
  const store = openBidRadarStore(dbPath);
  try {
    const notice = store.getNotice(noticeId);
    if (!notice) throw new Error(`未找到标讯：${noticeId}`);
    const bookmark = store.setBookmark(noticeId, status, { note, projectDir });
    return { ok: true, notice_id: noticeId, bookmark };
  } finally {
    store.close();
  }
}

/**
 * 将一条标讯一键转为投标项目目录（按 yc-bidbench 规范建档并预填《00-标讯摘要.md》与 _bid_state.json）。
 */
export function radarToProject({
  noticeId,
  targetRoot = '',
  projectName = '',
  dbPath = DEFAULT_DB_PATH(),
} = {}) {
  if (!noticeId) throw new Error('缺少 noticeId');
  const store = openBidRadarStore(dbPath);
  try {
    const notice = store.getNotice(noticeId);
    if (!notice) throw new Error(`未找到标讯：${noticeId}`);

    const cfg = getConfig();
    const baseRoot = targetRoot || (cfg.workspace ? path.join(cfg.workspace, '02招投标与入库') : path.resolve('02招投标与入库'));
    const datePrefix = today().replace(/-/g, '');
    const folderName = sanitizeDirName(projectName || `${datePrefix}_${notice.title}`);
    const projectDir = path.join(baseRoot, folderName);

    const subdirs = [
      '01_招标文件',
      '02_资格与商务',
      '03_技术方案',
      '04_报价与提交',
      '90_转换件',
    ];
    for (const d of subdirs) {
      fs.mkdirSync(path.join(projectDir, d), { recursive: true });
    }

    const summaryMd = [
      `# 标讯摘要 · ${notice.title}`,
      '',
      `- 标讯 ID：\`${notice.id}\``,
      `- 采集来源：${notice.source}`,
      `- 采购方式：${notice.procurement_method || '未注明'}`,
      `- 项目编号：${notice.project_code || '未注明'}`,
      `- 采购人 / 招标人：${notice.purchaser || '未注明'}`,
      `- 预算金额：${formatBudgetDisplay(notice)}`,
      `- 公告日期：${notice.publish_date || '未注明'}`,
      `- 截止日期：${notice.deadline || '请核对招标文件原文'}`,
      `- 详情链接：${notice.url || '无'}`,
      `- 匹配关键词：${(notice.matched_keywords || []).join('、') || '—'}`,
      '',
      '## 公告概要',
      '',
      notice.summary || '（采集源未提供正文摘要，请打开详情链接下载采购文件并存入 `01_招标文件/`。）',
      '',
      '## 待办清单',
      '',
      '- [ ] 打开详情链接下载采购/招标文件并放入 `01_招标文件/`',
      '- [ ] 拆解资格条件、评分标准与废标红线',
      '- [ ] 确认报价、保证金与响应截止时间',
      '',
    ].join('\n');

    const summaryPath = path.join(projectDir, '00-标讯摘要.md');
    fs.writeFileSync(summaryPath, summaryMd, 'utf8');

    const bidState = {
      schema: 1,
      source: 'bid-radar',
      notice_id: notice.id,
      title: notice.title,
      procurement_method: notice.procurement_method || '',
      project_code: notice.project_code || '',
      purchaser: notice.purchaser || '',
      region: notice.region || '',
      budget: notice.budget,
      budget_text: formatBudgetDisplay(notice),
      publish_date: notice.publish_date || '',
      deadline: notice.deadline || '',
      url: notice.url || '',
      stage: 'intake',
      created_at: nowIso(),
    };
    const bidStatePath = path.join(projectDir, '_bid_state.json');
    writeJsonAtomic(bidStatePath, bidState);

    const matterPath = path.join(projectDir, 'matter.json');
    if (!fs.existsSync(matterPath)) {
      writeJsonAtomic(matterPath, {
        schema: 1,
        type: 'other',
        category: 'bid',
        name: folderName,
        client: notice.purchaser || '',
        status: 'active',
        created_at: nowIso(),
        bid_notice_id: notice.id,
      });
    }

    const bookmark = store.setBookmark(noticeId, 'converted', {
      note: `已转投标项目：${folderName}`,
      projectDir,
    });

    return {
      ok: true,
      notice_id: noticeId,
      project_dir: projectDir,
      summary_path: summaryPath,
      bid_state_path: bidStatePath,
      bookmark,
    };
  } finally {
    store.close();
  }
}

export {
  ADAPTERS,
  DEFAULT_DB_PATH,
  DEFAULT_LEGAL_KEYWORDS,
  DEFAULT_RULES,
  DEFAULT_SOURCES,
  VALID_BOOKMARK_STATUSES,
  extractWinnerInfo,
  fetchFromAdapters,
  filterNotices,
  foldNotices,
  getAdapter,
  listAdapters,
  matchAwards,
  normalizeProjectCode,
  normalizeTitle,
  openBidRadarStore,
  parseBudget,
  registerAdapter,
  scoreNotice,
  titleSimilarity,
};
