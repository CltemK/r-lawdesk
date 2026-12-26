// 招投标雷达 SQLite 存储层（基于 Node 24 内置 node:sqlite，零外部依赖）。
// 默认库路径：~/.zcode/r-lawdesk/bid-radar.sqlite（可通过参数或 LAWDESK_HOME 覆盖）。

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { HOME, nowIso } from '../store.mjs';

export const DEFAULT_DB_PATH = () => path.join(HOME, 'bid-radar.sqlite');

export const VALID_BOOKMARK_STATUSES = new Set(['new', 'saved', 'ignored', 'converted']);

export const DEFAULT_LEGAL_KEYWORDS = ['法律', '律师', '诉讼', '顾问', '合规', '知识产权', '尽调'];

export const DEFAULT_RULES = [
  {
    id: 'rule-legal-core',
    name: '核心法律服务标讯',
    enabled: 1,
    keywords: [...DEFAULT_LEGAL_KEYWORDS],
    regions: [],
    min_budget: null,
    max_budget: null,
    exclude_words: [],
    sources: [],
    weight: 1.0,
  },
];

function safeJsonParse(raw, fallback) {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function makeId(prefix, seed) {
  const hash = crypto.createHash('sha1').update(String(seed)).digest('hex').slice(0, 12);
  return `${prefix}-${hash}`;
}

function initSchema(db) {
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 3000;
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS bid_notices (
      id TEXT PRIMARY KEY,
      source TEXT NOT NULL,
      source_id TEXT NOT NULL,
      title TEXT NOT NULL,
      normalized_title TEXT DEFAULT '',
      project_code TEXT DEFAULT '',
      purchaser TEXT DEFAULT '',
      region TEXT DEFAULT '',
      procurement_method TEXT DEFAULT '',
      notice_type TEXT DEFAULT '',
      budget REAL,
      budget_text TEXT DEFAULT '',
      publish_date TEXT DEFAULT '',
      deadline TEXT DEFAULT '',
      url TEXT DEFAULT '',
      summary TEXT DEFAULT '',
      raw_json TEXT DEFAULT '{}',
      score REAL DEFAULT 0,
      matched_keywords TEXT DEFAULT '[]',
      fold_group_id TEXT DEFAULT '',
      is_primary INTEGER DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(source, source_id)
    );

    CREATE INDEX IF NOT EXISTS idx_bid_notices_code ON bid_notices(project_code);
    CREATE INDEX IF NOT EXISTS idx_bid_notices_fold ON bid_notices(fold_group_id);
    CREATE INDEX IF NOT EXISTS idx_bid_notices_pub ON bid_notices(publish_date DESC);

    CREATE TABLE IF NOT EXISTS bid_awards (
      id TEXT PRIMARY KEY,
      source TEXT NOT NULL,
      source_id TEXT NOT NULL,
      title TEXT NOT NULL,
      project_code TEXT DEFAULT '',
      purchaser TEXT DEFAULT '',
      winner TEXT DEFAULT '',
      win_amount REAL,
      win_amount_text TEXT DEFAULT '',
      award_date TEXT DEFAULT '',
      url TEXT DEFAULT '',
      matched_notice_id TEXT DEFAULT '',
      match_confidence REAL DEFAULT 0,
      match_reason TEXT DEFAULT '',
      raw_json TEXT DEFAULT '{}',
      created_at TEXT NOT NULL,
      UNIQUE(source, source_id)
    );

    CREATE INDEX IF NOT EXISTS idx_bid_awards_notice ON bid_awards(matched_notice_id);

    CREATE TABLE IF NOT EXISTS bid_rules (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      enabled INTEGER DEFAULT 1,
      keywords TEXT DEFAULT '[]',
      regions TEXT DEFAULT '[]',
      min_budget REAL,
      max_budget REAL,
      exclude_words TEXT DEFAULT '[]',
      sources TEXT DEFAULT '[]',
      weight REAL DEFAULT 1.0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS bid_bookmarks (
      notice_id TEXT PRIMARY KEY,
      status TEXT NOT NULL DEFAULT 'new' CHECK(status IN ('new', 'saved', 'ignored', 'converted')),
      note TEXT DEFAULT '',
      project_dir TEXT DEFAULT '',
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS bid_source_runs (
      source TEXT PRIMARY KEY,
      name TEXT DEFAULT '',
      ok INTEGER DEFAULT 0,
      fetched_count INTEGER DEFAULT 0,
      hit_count INTEGER DEFAULT 0,
      rejected_count INTEGER DEFAULT 0,
      reject_reasons TEXT DEFAULT '{}',
      award_count INTEGER DEFAULT 0,
      query_desc TEXT DEFAULT '',
      error TEXT DEFAULT '',
      fetched_at TEXT DEFAULT ''
    );
  `);

  // 兼容旧版数据库：补齐新增列
  const cols = new Set(db.prepare('PRAGMA table_info(bid_notices)').all().map((c) => c.name));
  if (!cols.has('procurement_method')) db.exec("ALTER TABLE bid_notices ADD COLUMN procurement_method TEXT DEFAULT ''");
  if (!cols.has('notice_type')) db.exec("ALTER TABLE bid_notices ADD COLUMN notice_type TEXT DEFAULT ''");

  const runCols = new Set(db.prepare('PRAGMA table_info(bid_source_runs)').all().map((c) => c.name));
  if (!runCols.has('rejected_count')) db.exec('ALTER TABLE bid_source_runs ADD COLUMN rejected_count INTEGER DEFAULT 0');
  if (!runCols.has('reject_reasons')) db.exec("ALTER TABLE bid_source_runs ADD COLUMN reject_reasons TEXT DEFAULT '{}'");
  if (!runCols.has('query_desc')) db.exec("ALTER TABLE bid_source_runs ADD COLUMN query_desc TEXT DEFAULT ''");
}

function hydrateNotice(row) {
  if (!row) return null;
  return {
    id: row.id,
    source: row.source,
    source_id: row.source_id,
    title: row.title,
    normalized_title: row.normalized_title || '',
    project_code: row.project_code || '',
    purchaser: row.purchaser || '',
    region: row.region || '',
    procurement_method: row.procurement_method || '',
    notice_type: row.notice_type || '',
    budget: row.budget ?? null,
    budget_text: row.budget_text || '',
    publish_date: row.publish_date || '',
    deadline: row.deadline || '',
    url: row.url || '',
    summary: row.summary || '',
    score: row.score ?? 0,
    matched_keywords: safeJsonParse(row.matched_keywords, []),
    fold_group_id: row.fold_group_id || '',
    is_primary: Boolean(row.is_primary),
    status: row.bookmark_status || 'new',
    note: row.bookmark_note || '',
    project_dir: row.bookmark_project_dir || '',
    folded_count: row.folded_count ?? 0,
    award_count: row.award_count ?? 0,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function hydrateAward(row) {
  if (!row) return null;
  return {
    id: row.id,
    source: row.source,
    source_id: row.source_id,
    title: row.title,
    project_code: row.project_code || '',
    purchaser: row.purchaser || '',
    winner: row.winner || '',
    win_amount: row.win_amount ?? null,
    win_amount_text: row.win_amount_text || '',
    award_date: row.award_date || '',
    url: row.url || '',
    matched_notice_id: row.matched_notice_id || '',
    match_confidence: row.match_confidence ?? 0,
    match_reason: row.match_reason || '',
    created_at: row.created_at,
  };
}

function hydrateRule(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    enabled: Boolean(row.enabled),
    keywords: safeJsonParse(row.keywords, []),
    regions: safeJsonParse(row.regions, []),
    min_budget: row.min_budget ?? null,
    max_budget: row.max_budget ?? null,
    exclude_words: safeJsonParse(row.exclude_words, []),
    sources: safeJsonParse(row.sources, []),
    weight: row.weight ?? 1.0,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

/**
 * 打开招投标雷达 SQLite 存储。
 * @param {string} [dbPath] 自定义数据库路径（测试可传 ':memory:' 或临时路径）
 */
export function openBidRadarStore(dbPath = DEFAULT_DB_PATH()) {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }
  const db = new DatabaseSync(dbPath);
  initSchema(db);

  const stmtUpsertNotice = db.prepare(`
    INSERT INTO bid_notices (
      id, source, source_id, title, normalized_title, project_code, purchaser,
      region, procurement_method, notice_type, budget, budget_text, publish_date, deadline, url, summary, raw_json,
      score, matched_keywords, fold_group_id, is_primary, created_at, updated_at
    ) VALUES (
      ?, ?, ?, ?, ?, ?, ?,
      ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
      ?, ?, ?, ?, ?, ?
    )
    ON CONFLICT(source, source_id) DO UPDATE SET
      title = excluded.title,
      normalized_title = excluded.normalized_title,
      project_code = CASE WHEN excluded.project_code != '' THEN excluded.project_code ELSE bid_notices.project_code END,
      purchaser = CASE WHEN excluded.purchaser != '' THEN excluded.purchaser ELSE bid_notices.purchaser END,
      region = CASE WHEN excluded.region != '' THEN excluded.region ELSE bid_notices.region END,
      procurement_method = CASE WHEN excluded.procurement_method != '' THEN excluded.procurement_method ELSE bid_notices.procurement_method END,
      notice_type = CASE WHEN excluded.notice_type != '' THEN excluded.notice_type ELSE bid_notices.notice_type END,
      budget = COALESCE(excluded.budget, bid_notices.budget),
      budget_text = CASE WHEN excluded.budget_text != '' THEN excluded.budget_text ELSE bid_notices.budget_text END,
      publish_date = CASE WHEN excluded.publish_date != '' THEN excluded.publish_date ELSE bid_notices.publish_date END,
      deadline = CASE WHEN excluded.deadline != '' THEN excluded.deadline ELSE bid_notices.deadline END,
      url = CASE WHEN excluded.url != '' THEN excluded.url ELSE bid_notices.url END,
      summary = CASE WHEN excluded.summary != '' THEN excluded.summary ELSE bid_notices.summary END,
      raw_json = excluded.raw_json,
      score = excluded.score,
      matched_keywords = excluded.matched_keywords,
      fold_group_id = excluded.fold_group_id,
      is_primary = excluded.is_primary,
      updated_at = excluded.updated_at
  `);

  const stmtFindNoticeBySource = db.prepare('SELECT id FROM bid_notices WHERE source = ? AND source_id = ?');

  const stmtUpsertAward = db.prepare(`
    INSERT INTO bid_awards (
      id, source, source_id, title, project_code, purchaser, winner,
      win_amount, win_amount_text, award_date, url, matched_notice_id,
      match_confidence, match_reason, raw_json, created_at
    ) VALUES (
      ?, ?, ?, ?, ?, ?, ?,
      ?, ?, ?, ?, ?,
      ?, ?, ?, ?
    )
    ON CONFLICT(source, source_id) DO UPDATE SET
      title = excluded.title,
      project_code = CASE WHEN excluded.project_code != '' THEN excluded.project_code ELSE bid_awards.project_code END,
      purchaser = CASE WHEN excluded.purchaser != '' THEN excluded.purchaser ELSE bid_awards.purchaser END,
      winner = CASE WHEN excluded.winner != '' THEN excluded.winner ELSE bid_awards.winner END,
      win_amount = COALESCE(excluded.win_amount, bid_awards.win_amount),
      win_amount_text = CASE WHEN excluded.win_amount_text != '' THEN excluded.win_amount_text ELSE bid_awards.win_amount_text END,
      award_date = CASE WHEN excluded.award_date != '' THEN excluded.award_date ELSE bid_awards.award_date END,
      url = CASE WHEN excluded.url != '' THEN excluded.url ELSE bid_awards.url END,
      matched_notice_id = CASE WHEN excluded.matched_notice_id != '' THEN excluded.matched_notice_id ELSE bid_awards.matched_notice_id END,
      match_confidence = CASE WHEN excluded.match_confidence > bid_awards.match_confidence THEN excluded.match_confidence ELSE bid_awards.match_confidence END,
      match_reason = CASE WHEN excluded.match_reason != '' THEN excluded.match_reason ELSE bid_awards.match_reason END,
      raw_json = excluded.raw_json
  `);

  const stmtFindAwardBySource = db.prepare('SELECT id FROM bid_awards WHERE source = ? AND source_id = ?');

  const stmtUpsertRule = db.prepare(`
    INSERT INTO bid_rules (
      id, name, enabled, keywords, regions, min_budget, max_budget,
      exclude_words, sources, weight, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      name = excluded.name,
      enabled = excluded.enabled,
      keywords = excluded.keywords,
      regions = excluded.regions,
      min_budget = excluded.min_budget,
      max_budget = excluded.max_budget,
      exclude_words = excluded.exclude_words,
      sources = excluded.sources,
      weight = excluded.weight,
      updated_at = excluded.updated_at
  `);

  const stmtUpsertBookmark = db.prepare(`
    INSERT INTO bid_bookmarks (notice_id, status, note, project_dir, updated_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(notice_id) DO UPDATE SET
      status = excluded.status,
      note = CASE WHEN excluded.note != '' THEN excluded.note ELSE bid_bookmarks.note END,
      project_dir = CASE WHEN excluded.project_dir != '' THEN excluded.project_dir ELSE bid_bookmarks.project_dir END,
      updated_at = excluded.updated_at
  `);

  const stmtUpsertSourceRun = db.prepare(`
    INSERT INTO bid_source_runs (source, name, ok, fetched_count, hit_count, rejected_count, reject_reasons, award_count, query_desc, error, fetched_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(source) DO UPDATE SET
      name = excluded.name,
      ok = excluded.ok,
      fetched_count = excluded.fetched_count,
      hit_count = excluded.hit_count,
      rejected_count = excluded.rejected_count,
      reject_reasons = excluded.reject_reasons,
      award_count = excluded.award_count,
      query_desc = excluded.query_desc,
      error = excluded.error,
      fetched_at = excluded.fetched_at
  `);

  function upsertNotice(n) {
    const now = nowIso();
    const source = String(n.source || 'custom');
    const sourceId = String(n.source_id || n.url || n.title || crypto.randomUUID());
    const existing = stmtFindNoticeBySource.get(source, sourceId);
    const id = existing?.id || n.id || makeId('bn', `${source}:${sourceId}`);
    stmtUpsertNotice.run(
      id,
      source,
      sourceId,
      String(n.title || '').trim(),
      String(n.normalized_title || ''),
      String(n.project_code || ''),
      String(n.purchaser || ''),
      String(n.region || ''),
      String(n.procurement_method || ''),
      String(n.notice_type || ''),
      typeof n.budget === 'number' && Number.isFinite(n.budget) ? n.budget : null,
      String(n.budget_text || ''),
      String(n.publish_date || ''),
      String(n.deadline || ''),
      String(n.url || ''),
      String(n.summary || ''),
      JSON.stringify(n.raw ?? {}),
      Number.isFinite(Number(n.score)) ? Number(n.score) : 0,
      JSON.stringify(Array.isArray(n.matched_keywords) ? n.matched_keywords : []),
      String(n.fold_group_id || id),
      n.is_primary === false || n.is_primary === 0 ? 0 : 1,
      n.created_at || now,
      now,
    );
    return id;
  }

  function upsertNotices(list) {
    const ids = [];
    for (const n of list || []) ids.push(upsertNotice(n));
    return ids;
  }

  function getNotice(id) {
    const row = db.prepare(`
      SELECT n.*,
        COALESCE(b.status, 'new') AS bookmark_status,
        COALESCE(b.note, '') AS bookmark_note,
        COALESCE(b.project_dir, '') AS bookmark_project_dir,
        (SELECT COUNT(*) FROM bid_notices d WHERE d.fold_group_id = n.fold_group_id AND d.id != n.id) AS folded_count,
        (SELECT COUNT(*) FROM bid_awards a WHERE a.matched_notice_id = n.id) AS award_count
      FROM bid_notices n
      LEFT JOIN bid_bookmarks b ON b.notice_id = n.id
      WHERE n.id = ?
    `).get(id);
    if (!row) return null;
    const notice = hydrateNotice(row);
    notice.awards = db.prepare('SELECT * FROM bid_awards WHERE matched_notice_id = ? ORDER BY award_date DESC').all(id).map(hydrateAward);
    notice.duplicates = db.prepare('SELECT id, source, title, url, publish_date FROM bid_notices WHERE fold_group_id = ? AND id != ?').all(notice.fold_group_id, id);
    return notice;
  }

  function listNotices({
    status = '',
    source = '',
    sources = [],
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
  } = {}) {
    const where = [];
    const params = [];
    if (primaryOnly) where.push('n.is_primary = 1');
    if (status) {
      where.push("COALESCE(b.status, 'new') = ?");
      params.push(status);
    }
    if (source) {
      where.push('n.source = ?');
      params.push(source);
    } else if (Array.isArray(sources) && sources.length) {
      const ph = sources.map(() => '?').join(', ');
      where.push(`n.source IN (${ph})`);
      params.push(...sources);
    }
    if (region) {
      where.push('(n.region LIKE ? OR n.title LIKE ? OR n.purchaser LIKE ?)');
      params.push(`%${region}%`, `%${region}%`, `%${region}%`);
    }
    if (procurementMethod) {
      where.push('n.procurement_method = ?');
      params.push(procurementMethod);
    }
    if (deadlineState) {
      const now = new Date();
      const pad = (x) => String(x).padStart(2, '0');
      const fmtDate = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
      const todayStr = fmtDate(now);
      const plus7 = new Date(now.getTime() + 7 * 86400000);
      const plus7Str = fmtDate(plus7);
      if (deadlineState === 'active') {
        where.push("(n.deadline = '' OR substr(n.deadline, 1, 10) >= ?)");
        params.push(todayStr);
      } else if (deadlineState === 'soon7') {
        where.push("(n.deadline != '' AND substr(n.deadline, 1, 10) >= ? AND substr(n.deadline, 1, 10) <= ?)");
        params.push(todayStr, plus7Str);
      } else if (deadlineState === 'expired') {
        where.push("(n.deadline != '' AND substr(n.deadline, 1, 10) < ?)");
        params.push(todayStr);
      }
    }
    const pDays = Number(publishDays) || 0;
    if (pDays > 0) {
      const since = new Date(Date.now() - pDays * 86400000);
      const pad = (x) => String(x).padStart(2, '0');
      const sinceStr = `${since.getFullYear()}-${pad(since.getMonth() + 1)}-${pad(since.getDate())}`;
      where.push("substr(n.publish_date, 1, 10) >= ?");
      params.push(sinceStr);
    }
    if (minScore !== null && minScore !== undefined && Number.isFinite(Number(minScore))) {
      where.push('n.score >= ?');
      params.push(Number(minScore));
    }
    if (legalOnly) {
      const kws = Array.isArray(legalKeywords) ? legalKeywords.map((k) => String(k || '').trim()).filter(Boolean) : [];
      if (kws.length) {
        const kwConds = kws.map(() => '(n.title LIKE ? OR n.summary LIKE ? OR n.purchaser LIKE ?)');
        where.push(`(${kwConds.join(' OR ')})`);
        for (const k of kws) {
          const pat = `%${k}%`;
          params.push(pat, pat, pat);
        }
      } else {
        where.push("(n.score > 0 OR (n.matched_keywords != '[]' AND n.matched_keywords != ''))");
      }
    }
    if (keyword) {
      where.push('(n.title LIKE ? OR n.summary LIKE ? OR n.purchaser LIKE ? OR n.project_code LIKE ? OR n.procurement_method LIKE ? OR n.region LIKE ?)');
      const pat = `%${keyword}%`;
      params.push(pat, pat, pat, pat, pat, pat);
    }
    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const totalRow = db.prepare(`
      SELECT COUNT(*) AS cnt
      FROM bid_notices n
      LEFT JOIN bid_bookmarks b ON b.notice_id = n.id
      ${whereSql}
    `).get(...params);

    const rows = db.prepare(`
      SELECT n.*,
        COALESCE(b.status, 'new') AS bookmark_status,
        COALESCE(b.note, '') AS bookmark_note,
        COALESCE(b.project_dir, '') AS bookmark_project_dir,
        (SELECT COUNT(*) FROM bid_notices d WHERE d.fold_group_id = n.fold_group_id AND d.id != n.id) AS folded_count,
        (SELECT COUNT(*) FROM bid_awards a WHERE a.matched_notice_id = n.id) AS award_count
      FROM bid_notices n
      LEFT JOIN bid_bookmarks b ON b.notice_id = n.id
      ${whereSql}
      ORDER BY n.publish_date DESC, n.score DESC, n.created_at DESC
      LIMIT ? OFFSET ?
    `).all(...params, Math.max(1, Number(limit) || 100), Math.max(0, Number(offset) || 0));

    return {
      notices: rows.map(hydrateNotice),
      total: Number(totalRow?.cnt || 0),
    };
  }

  function listFilterFacets({ sources = [] } = {}) {
    const where = ['is_primary = 1'];
    const params = [];
    if (Array.isArray(sources) && sources.length) {
      where.push(`source IN (${sources.map(() => '?').join(', ')})`);
      params.push(...sources);
    }
    const whereSql = `WHERE ${where.join(' AND ')}`;
    const unfilteredTotal = Number(db.prepare(`SELECT COUNT(*) AS cnt FROM bid_notices ${whereSql}`).get(...params)?.cnt || 0);
    const methods = db.prepare(`
      SELECT procurement_method AS v, COUNT(*) AS c
      FROM bid_notices ${whereSql} AND procurement_method != ''
      GROUP BY procurement_method ORDER BY c DESC LIMIT 30
    `).all(...params).map((r) => ({ value: r.v, count: Number(r.c || 0) }));
    const rawRegions = db.prepare(`
      SELECT region AS v FROM bid_notices ${whereSql} AND region != ''
    `).all(...params);
    const provCounts = new Map();
    for (const r of rawRegions) {
      const prov = String(r.v || '').split(/[·\-\s]/)[0].trim();
      if (!prov) continue;
      provCounts.set(prov, (provCounts.get(prov) || 0) + 1);
    }
    const regions = [...provCounts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 35)
      .map(([value, count]) => ({ value, count }));
    return { unfiltered_total: unfilteredTotal, regions, procurement_methods: methods };
  }

  function upsertAward(a) {
    const now = nowIso();
    const source = String(a.source || 'custom');
    const sourceId = String(a.source_id || a.url || a.title || crypto.randomUUID());
    const existing = stmtFindAwardBySource.get(source, sourceId);
    const id = existing?.id || a.id || makeId('ba', `${source}:${sourceId}`);
    stmtUpsertAward.run(
      id,
      source,
      sourceId,
      String(a.title || '').trim(),
      String(a.project_code || ''),
      String(a.purchaser || ''),
      String(a.winner || ''),
      typeof a.win_amount === 'number' && Number.isFinite(a.win_amount) ? a.win_amount : null,
      String(a.win_amount_text || ''),
      String(a.award_date || ''),
      String(a.url || ''),
      String(a.matched_notice_id || ''),
      Number.isFinite(Number(a.match_confidence)) ? Number(a.match_confidence) : 0,
      String(a.match_reason || ''),
      JSON.stringify(a.raw ?? {}),
      a.created_at || now,
    );
    return id;
  }

  function linkAward(awardId, noticeId, confidence, reason = '') {
    db.prepare(`
      UPDATE bid_awards
      SET matched_notice_id = ?, match_confidence = ?, match_reason = ?
      WHERE id = ?
    `).run(String(noticeId || ''), Number(confidence) || 0, String(reason || ''), String(awardId));
  }

  function listAwards({ noticeId = '', limit = 50 } = {}) {
    if (noticeId) {
      return db.prepare('SELECT * FROM bid_awards WHERE matched_notice_id = ? ORDER BY award_date DESC LIMIT ?')
        .all(noticeId, Number(limit) || 50)
        .map(hydrateAward);
    }
    return db.prepare('SELECT * FROM bid_awards ORDER BY award_date DESC, created_at DESC LIMIT ?')
      .all(Number(limit) || 50)
      .map(hydrateAward);
  }

  function listRules({ enabledOnly = false } = {}) {
    const sql = enabledOnly
      ? 'SELECT * FROM bid_rules WHERE enabled = 1 ORDER BY created_at ASC'
      : 'SELECT * FROM bid_rules ORDER BY created_at ASC';
    return db.prepare(sql).all().map(hydrateRule);
  }

  function upsertRule(rule) {
    const now = nowIso();
    const id = rule.id || makeId('rule', `${rule.name || 'rule'}-${Date.now()}-${Math.random()}`);
    stmtUpsertRule.run(
      id,
      String(rule.name || '未命名规则').trim(),
      rule.enabled === false || rule.enabled === 0 ? 0 : 1,
      JSON.stringify(Array.isArray(rule.keywords) ? rule.keywords : []),
      JSON.stringify(Array.isArray(rule.regions) ? rule.regions : []),
      typeof rule.min_budget === 'number' && Number.isFinite(rule.min_budget) ? rule.min_budget : null,
      typeof rule.max_budget === 'number' && Number.isFinite(rule.max_budget) ? rule.max_budget : null,
      JSON.stringify(Array.isArray(rule.exclude_words) ? rule.exclude_words : []),
      JSON.stringify(Array.isArray(rule.sources) ? rule.sources : []),
      Number.isFinite(Number(rule.weight)) ? Number(rule.weight) : 1.0,
      rule.created_at || now,
      now,
    );
    return hydrateRule(db.prepare('SELECT * FROM bid_rules WHERE id = ?').get(id));
  }

  function deleteRule(id) {
    const res = db.prepare('DELETE FROM bid_rules WHERE id = ?').run(String(id));
    return res.changes > 0;
  }

  function ensureDefaultRules() {
    const existing = listRules();
    if (existing.length) return existing;
    return DEFAULT_RULES.map((r) => upsertRule(r));
  }

  function setBookmark(noticeId, status, { note = '', projectDir = '' } = {}) {
    if (!VALID_BOOKMARK_STATUSES.has(status)) {
      throw new Error(`无效的标讯状态：${status}（仅支持 new / saved / ignored / converted）`);
    }
    const now = nowIso();
    stmtUpsertBookmark.run(String(noticeId), status, String(note || ''), String(projectDir || ''), now);
    return getBookmark(noticeId);
  }

  function getBookmark(noticeId) {
    const row = db.prepare('SELECT * FROM bid_bookmarks WHERE notice_id = ?').get(String(noticeId));
    return row || { notice_id: String(noticeId), status: 'new', note: '', project_dir: '', updated_at: '' };
  }

  function stats() {
    const total = Number(db.prepare('SELECT COUNT(*) AS c FROM bid_notices WHERE is_primary = 1').get()?.c || 0);
    const allNotices = Number(db.prepare('SELECT COUNT(*) AS c FROM bid_notices').get()?.c || 0);
    const awards = Number(db.prepare('SELECT COUNT(*) AS c FROM bid_awards').get()?.c || 0);
    const matchedAwards = Number(db.prepare("SELECT COUNT(*) AS c FROM bid_awards WHERE matched_notice_id != ''").get()?.c || 0);
    const byStatusRows = db.prepare(`
      SELECT COALESCE(b.status, 'new') AS status, COUNT(*) AS c
      FROM bid_notices n
      LEFT JOIN bid_bookmarks b ON b.notice_id = n.id
      WHERE n.is_primary = 1
      GROUP BY COALESCE(b.status, 'new')
    `).all();
    const by_status = { new: 0, saved: 0, ignored: 0, converted: 0 };
    for (const r of byStatusRows) by_status[r.status] = Number(r.c || 0);
    return { total, all_notices: allNotices, folded_duplicates: allNotices - total, awards, matched_awards: matchedAwards, by_status };
  }

  function upsertSourceRun(run) {
    stmtUpsertSourceRun.run(
      String(run.source || ''),
      String(run.name || ''),
      run.ok ? 1 : 0,
      Number(run.fetched_count ?? run.notices ?? 0) || 0,
      Number(run.hit_count ?? run.notices ?? 0) || 0,
      Number(run.rejected_count ?? 0) || 0,
      JSON.stringify(run.reject_reasons || {}),
      Number(run.award_count ?? run.awards ?? 0) || 0,
      String(run.query_desc || ''),
      String(run.error || ''),
      String(run.fetched_at || nowIso()),
    );
  }

  function listSourceRuns() {
    return db.prepare('SELECT * FROM bid_source_runs ORDER BY source ASC').all().map((r) => ({
      source: r.source,
      name: r.name || r.source,
      ok: Boolean(r.ok),
      fetched_count: Number(r.fetched_count || 0),
      hit_count: Number(r.hit_count || 0),
      rejected_count: Number(r.rejected_count || 0),
      reject_reasons: safeJsonParse(r.reject_reasons, {}),
      award_count: Number(r.award_count || 0),
      query_desc: r.query_desc || '',
      error: r.error || '',
      fetched_at: r.fetched_at || '',
    }));
  }

  return {
    dbPath,
    upsertNotice,
    upsertNotices,
    getNotice,
    listNotices,
    listFilterFacets,
    upsertAward,
    linkAward,
    listAwards,
    listRules,
    upsertRule,
    deleteRule,
    ensureDefaultRules,
    setBookmark,
    getBookmark,
    upsertSourceRun,
    listSourceRuns,
    stats,
    close: () => db.close(),
  };
}
