// WP-05：本地 Obsidian LLM Wiki 知识库原位挂载与增量索引引擎。
//
// 默认挂载目录：D:\LawDeskKB\012_知识库（可通过配置/环境变量/参数覆盖）。
// 严格遵守 .wiki-schema.md 协议：
//   - raw/ 严格只读，任何写操作禁止触碰 raw/
//   - wiki/{entities,topics,sources,comparisons,synthesis} 读写 + YAML frontmatter + [[wikilinks]]
//   - 捕获沉淀同步追加 index.md 与 log.md
//   - 增量 SQLite FTS5 索引落盘 ~/.zcode/r-lawdesk/kb-index.sqlite（使用 Node 24 内置 node:sqlite）
//   - 零外部 npm 依赖。

import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import {
  getConfig,
  HOME,
  nowIso,
  safeName,
  today,
} from './store.mjs';

export const DEFAULT_KB_ROOT = 'D:\\LawDeskKB\\012_知识库';
export const DEFAULT_DB_PATH = () => path.join(HOME, 'kb-index.sqlite');
export const WIKI_CATEGORIES = ['entities', 'topics', 'sources', 'comparisons', 'synthesis'];
const LEGACY_ARCHIVED_DIRS = new Set(['民法', '诉讼法类', '公司法类', '知识产权法类', '其他办案工具类']);

// ---------------------------------------------------------------- 路径与配置

export function resolveKbRoot(kbRoot) {
  if (kbRoot) return path.resolve(String(kbRoot));
  if (process.env.LAWDESK_KB_ROOT) return path.resolve(process.env.LAWDESK_KB_ROOT);
  try {
    const cfg = getConfig();
    if (cfg?.kb_root) return path.resolve(cfg.kb_root);
  } catch { /* ignore */ }
  return path.resolve(DEFAULT_KB_ROOT);
}

function normRel(p) {
  return String(p || '').replace(/\\/g, '/').replace(/^\/+/, '');
}

/** 安全解析知识库内部路径，防止路径穿越。 */
function safeInside(root, rel) {
  const full = path.resolve(root, rel);
  const base = path.resolve(root);
  const fullLow = process.platform === 'win32' ? full.toLowerCase() : full;
  const baseLow = process.platform === 'win32' ? base.toLowerCase() : base;
  if (fullLow !== baseLow && !fullLow.startsWith(baseLow + path.sep)) {
    throw new Error(`路径越界：${rel}`);
  }
  return full;
}

// ---------------------------------------------------------------- Markdown / Frontmatter / Wikilinks 解析

/** 轻量 YAML frontmatter 解析器（零依赖，覆盖 .wiki-schema.md 全部字段）。 */
export function parseFrontmatter(content) {
  const text = String(content || '').replace(/^\uFEFF/, '');
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
  if (!m) return { meta: {}, body: text };

  const yamlBlock = m[1];
  const body = m[2];
  const meta = {};
  let currentKey = null;

  const parseScalar = (v) => {
    const s = v.trim();
    if (!s) return '';
    if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
      return s.slice(1, -1);
    }
    if (s === 'true') return true;
    if (s === 'false') return false;
    if (/^-?\d+(\.\d+)?$/.test(s)) return Number(s);
    return s;
  };

  const parseInlineArray = (s) => {
    const inner = s.slice(1, -1).trim();
    if (!inner) return [];
    const items = [];
    let buf = '';
    let quote = null;
    for (let i = 0; i < inner.length; i++) {
      const ch = inner[i];
      if (quote) {
        if (ch === quote) quote = null;
        else buf += ch;
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === ',') {
        if (buf.trim()) items.push(parseScalar(buf));
        buf = '';
      } else {
        buf += ch;
      }
    }
    if (buf.trim()) items.push(parseScalar(buf));
    return items;
  };

  for (const rawLine of yamlBlock.split(/\r?\n/)) {
    const line = rawLine.trimEnd();
    if (!line.trim() || line.trim().startsWith('#')) continue;
    const listMatch = /^\s*-\s+(.*)$/.exec(line);
    if (listMatch && currentKey) {
      if (!Array.isArray(meta[currentKey])) meta[currentKey] = [];
      meta[currentKey].push(parseScalar(listMatch[1]));
      continue;
    }
    const kv = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(line);
    if (!kv) continue;
    const key = kv[1];
    const val = kv[2].trim();
    currentKey = key;
    if (!val) {
      meta[key] = [];
    } else if (val.startsWith('[') && val.endsWith(']')) {
      meta[key] = parseInlineArray(val);
    } else {
      meta[key] = parseScalar(val);
    }
  }
  return { meta, body };
}

/** 提取正文里的 [[target]] 或 [[target|alias]] 双链。 */
export function extractWikilinks(text) {
  const out = [];
  const seen = new Set();
  const re = /\[\[([^[\]|#]+?)(?:#[^[\]|]+)?(?:\|([^[\]]+))?\]\]/g;
  let m;
  while ((m = re.exec(String(text || ''))) !== null) {
    const target = m[1].trim();
    const alias = (m[2] || '').trim();
    if (!target) continue;
    const key = `${target}|${alias}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ target, alias });
  }
  return out;
}

/** 提取标题（首个 H1）与首段摘要（首条 > 引用块或首个非空段落）。 */
function extractTitleAndSummary(body, fallbackTitle) {
  const lines = String(body || '').split(/\r?\n/);
  let title = '';
  let summary = '';
  for (const line of lines) {
    const t = line.trim();
    if (!t) continue;
    if (!title && /^#\s+/.test(t)) {
      title = t.replace(/^#\s+/, '').trim();
      continue;
    }
    if (!summary && t.startsWith('>') && !t.startsWith('> [!')) {
      summary = t.replace(/^>\s*/, '').trim();
      break;
    }
  }
  if (!summary) {
    for (const line of lines) {
      const t = line.trim();
      if (!t || t.startsWith('#') || t.startsWith('>') || t.startsWith('|') || t.startsWith('---')) continue;
      summary = t.slice(0, 180);
      break;
    }
  }
  return { title: title || fallbackTitle, summary };
}

/** 从 .wiki-schema.md 解析别名词表（A = B = C）。 */
function parseAliasTable(kbRoot) {
  const schemaPath = path.join(kbRoot, '.wiki-schema.md');
  if (!fs.existsSync(schemaPath)) return [];
  let text = '';
  try { text = fs.readFileSync(schemaPath, 'utf8'); } catch { return []; }
  const sec = /##\s*别名词表[\s\S]*?```[^\n]*\r?\n([\s\S]*?)```/.exec(text);
  if (!sec) return [];
  const groups = [];
  for (const line of sec[1].split(/\r?\n/)) {
    const parts = line.split('=').map((x) => x.trim()).filter(Boolean);
    if (parts.length >= 2) groups.push(parts);
  }
  return groups;
}

function expandAliases(term, aliasGroups) {
  const low = term.toLowerCase();
  const out = new Set([term]);
  for (const g of aliasGroups) {
    if (g.some((x) => x.toLowerCase() === low)) {
      for (const x of g) out.add(x);
    }
  }
  return [...out];
}

// ---------------------------------------------------------------- 文件扫描

/** 扫描 wiki/ 下所有正式 Markdown 页面（绝不扫描 raw/；跳过旧版存档索引）。 */
function scanWikiFiles(kbRoot) {
  const wikiDir = path.join(kbRoot, 'wiki');
  if (!fs.existsSync(wikiDir)) return [];
  const files = [];

  const walk = (dir, depth) => {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (e.name.startsWith('.')) continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        // 跳过旧版存档分类目录中的旧索引（.wiki-schema.md 明确不作为事实来源）
        if (depth === 0 && LEGACY_ARCHIVED_DIRS.has(e.name)) continue;
        walk(full, depth + 1);
      } else if (e.isFile() && e.name.toLowerCase().endsWith('.md')) {
        if (depth === 0 && e.name.toLowerCase() === 'index.md') continue;
        const rel = normRel(path.relative(kbRoot, full));
        const parts = rel.split('/');
        const category = parts.length >= 3 ? parts[1] : 'root';
        const st = fs.statSync(full);
        files.push({
          relPath: rel,
          absPath: full,
          category,
          mtimeMs: Math.trunc(st.mtimeMs),
          size: st.size,
        });
      }
    }
  };
  walk(wikiDir, 0);
  return files;
}

// ---------------------------------------------------------------- SQLite FTS5 数据库

function openDb(dbPath) {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 3000;
    PRAGMA synchronous = NORMAL;
    CREATE TABLE IF NOT EXISTS meta (
      key TEXT PRIMARY KEY,
      value TEXT
    );
    CREATE TABLE IF NOT EXISTS pages (
      rel_path TEXT PRIMARY KEY,
      category TEXT NOT NULL,
      title TEXT NOT NULL,
      summary TEXT NOT NULL DEFAULT '',
      tags_json TEXT NOT NULL DEFAULT '[]',
      tags_text TEXT NOT NULL DEFAULT '',
      created TEXT NOT NULL DEFAULT '',
      updated TEXT NOT NULL DEFAULT '',
      sources_json TEXT NOT NULL DEFAULT '[]',
      wikilinks_json TEXT NOT NULL DEFAULT '[]',
      body TEXT NOT NULL DEFAULT '',
      mtime_ms INTEGER NOT NULL,
      size INTEGER NOT NULL,
      indexed_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_pages_category ON pages(category);
    CREATE INDEX IF NOT EXISTS idx_pages_title ON pages(title);
    CREATE TABLE IF NOT EXISTS links (
      from_path TEXT NOT NULL,
      to_target TEXT NOT NULL,
      alias TEXT NOT NULL DEFAULT ''
    );
    CREATE INDEX IF NOT EXISTS idx_links_from ON links(from_path);
    CREATE INDEX IF NOT EXISTS idx_links_to ON links(to_target);
    CREATE VIRTUAL TABLE IF NOT EXISTS pages_fts USING fts5(
      rel_path UNINDEXED,
      title,
      tags_text,
      summary,
      body,
      tokenize='trigram'
    );
  `);
  return db;
}

function upsertPage(db, fileInfo, rawContent) {
  const { meta, body } = parseFrontmatter(rawContent);
  const fallbackTitle = path.basename(fileInfo.relPath, '.md');
  const { title, summary } = extractTitleAndSummary(body, fallbackTitle);
  const tags = Array.isArray(meta.tags)
    ? meta.tags.map((x) => String(x).trim()).filter(Boolean)
    : (meta.tags ? [String(meta.tags).trim()] : []);
  const sources = Array.isArray(meta.sources)
    ? meta.sources.map((x) => String(x).trim()).filter(Boolean)
    : (meta.sources ? [String(meta.sources).trim()] : []);
  const wikilinks = extractWikilinks(body);
  const created = String(meta.created || '');
  const updated = String(meta.updated || created || '');
  const tagsText = tags.join(' ');
  const now = nowIso();

  db.prepare(`
    INSERT INTO pages (
      rel_path, category, title, summary, tags_json, tags_text,
      created, updated, sources_json, wikilinks_json, body, mtime_ms, size, indexed_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(rel_path) DO UPDATE SET
      category=excluded.category,
      title=excluded.title,
      summary=excluded.summary,
      tags_json=excluded.tags_json,
      tags_text=excluded.tags_text,
      created=excluded.created,
      updated=excluded.updated,
      sources_json=excluded.sources_json,
      wikilinks_json=excluded.wikilinks_json,
      body=excluded.body,
      mtime_ms=excluded.mtime_ms,
      size=excluded.size,
      indexed_at=excluded.indexed_at
  `).run(
    fileInfo.relPath,
    fileInfo.category,
    title,
    summary,
    JSON.stringify(tags),
    tagsText,
    created,
    updated,
    JSON.stringify(sources),
    JSON.stringify(wikilinks),
    body,
    fileInfo.mtimeMs,
    fileInfo.size,
    now,
  );

  db.prepare('DELETE FROM pages_fts WHERE rel_path = ?').run(fileInfo.relPath);
  db.prepare('INSERT INTO pages_fts (rel_path, title, tags_text, summary, body) VALUES (?, ?, ?, ?, ?)').run(
    fileInfo.relPath,
    title,
    tagsText,
    summary,
    body,
  );

  db.prepare('DELETE FROM links WHERE from_path = ?').run(fileInfo.relPath);
  const insLink = db.prepare('INSERT INTO links (from_path, to_target, alias) VALUES (?, ?, ?)');
  for (const lk of wikilinks) {
    insLink.run(fileInfo.relPath, lk.target, lk.alias || '');
  }
}

function deletePage(db, relPath) {
  db.prepare('DELETE FROM pages WHERE rel_path = ?').run(relPath);
  db.prepare('DELETE FROM pages_fts WHERE rel_path = ?').run(relPath);
  db.prepare('DELETE FROM links WHERE from_path = ?').run(relPath);
}

// ---------------------------------------------------------------- 对外导出

/**
 * 检查本地知识库挂载状态与索引健康度（严格只读）。
 */
export function kbStatus(options = {}) {
  const kbRoot = resolveKbRoot(options.kbRoot);
  const dbPath = options.dbPath || DEFAULT_DB_PATH();
  const exists = fs.existsSync(kbRoot);
  const schemaPath = path.join(kbRoot, '.wiki-schema.md');
  const indexMd = path.join(kbRoot, 'index.md');
  const logMd = path.join(kbRoot, 'log.md');
  const wikiDir = path.join(kbRoot, 'wiki');
  const rawDir = path.join(kbRoot, 'raw');

  const files = exists ? scanWikiFiles(kbRoot) : [];
  const byCategory = {};
  for (const c of WIKI_CATEGORIES) byCategory[c] = 0;
  for (const f of files) {
    byCategory[f.category] = (byCategory[f.category] || 0) + 1;
  }

  let indexedCount = 0;
  let lastIndexedAt = '';
  const dbExists = fs.existsSync(dbPath);
  if (dbExists) {
    let db;
    try {
      db = openDb(dbPath);
      indexedCount = Number(db.prepare('SELECT COUNT(*) AS c FROM pages').get()?.c || 0);
      lastIndexedAt = String(db.prepare("SELECT value FROM meta WHERE key = 'last_indexed_at'").get()?.value || '');
    } catch { /* ignore */ } finally {
      if (db) db.close();
    }
  }

  return {
    ok: exists && fs.existsSync(wikiDir),
    kbRoot,
    exists,
    hasSchema: fs.existsSync(schemaPath),
    hasIndexMd: fs.existsSync(indexMd),
    hasLogMd: fs.existsSync(logMd),
    hasRawDir: fs.existsSync(rawDir),
    wikiPageCount: files.length,
    byCategory,
    dbPath,
    dbExists,
    indexedCount,
    lastIndexedAt,
  };
}

/**
 * 构建或增量刷新本地知识库 SQLite FTS5 索引（按 mtime + size 增量跳过未改动文件）。
 */
export function kbIndex(options = {}) {
  const t0 = Date.now();
  const kbRoot = resolveKbRoot(options.kbRoot);
  const dbPath = options.dbPath || DEFAULT_DB_PATH();
  const force = options.force === true;

  if (!fs.existsSync(path.join(kbRoot, 'wiki'))) {
    return {
      ok: false,
      kbRoot,
      dbPath,
      error: `知识库 wiki/ 目录不存在：${kbRoot}`,
      total: 0,
      added: 0,
      updated: 0,
      removed: 0,
      skipped: 0,
      durationMs: Date.now() - t0,
    };
  }

  const files = scanWikiFiles(kbRoot);
  const db = openDb(dbPath);
  let added = 0;
  let updated = 0;
  let removed = 0;
  let skipped = 0;

  try {
    const existingRows = db.prepare('SELECT rel_path, mtime_ms, size FROM pages').all();
    const existingMap = new Map(existingRows.map((r) => [r.rel_path, { mtimeMs: Number(r.mtime_ms), size: Number(r.size) }]));
    const diskSet = new Set(files.map((f) => f.relPath));

    db.exec('BEGIN');
    try {
      for (const f of files) {
        const prev = existingMap.get(f.relPath);
        if (!force && prev && prev.mtimeMs === f.mtimeMs && prev.size === f.size) {
          skipped++;
          continue;
        }
        const content = fs.readFileSync(f.absPath, 'utf8');
        upsertPage(db, f, content);
        if (prev) updated++;
        else added++;
      }

      for (const rel of existingMap.keys()) {
        if (!diskSet.has(rel)) {
          deletePage(db, rel);
          removed++;
        }
      }

      const now = nowIso();
      db.prepare("INSERT INTO meta (key, value) VALUES ('last_indexed_at', ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(now);
      db.prepare("INSERT INTO meta (key, value) VALUES ('kb_root', ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(kbRoot);
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  } finally {
    db.close();
  }

  return {
    ok: true,
    kbRoot,
    dbPath,
    total: files.length,
    added,
    updated,
    removed,
    skipped,
    durationMs: Date.now() - t0,
  };
}

/** 从正文中提取包含查询词的紧凑片段。 */
function buildSnippet(body, summary, terms, maxChars = 220) {
  const clean = String(body || '').replace(/\r?\n+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!clean) return String(summary || '').slice(0, maxChars);
  const low = clean.toLowerCase();
  let hit = -1;
  for (const t of terms) {
    const idx = low.indexOf(t.toLowerCase());
    if (idx >= 0 && (hit < 0 || idx < hit)) hit = idx;
  }
  if (hit < 0) return (summary || clean).slice(0, maxChars);
  const start = Math.max(0, hit - 60);
  const end = Math.min(clean.length, start + maxChars);
  return `${start > 0 ? '…' : ''}${clean.slice(start, end)}${end < clean.length ? '…' : ''}`;
}

function escapeFtsPhrase(s) {
  return `"${String(s || '').replace(/"/g, '""')}"`;
}

/**
 * 检索知识库，返回带标签与双链的紧凑结果（严格控制序列化体积 ≤ maxBytes，默认 8192 字节）。
 */
export function kbSearch(options = {}) {
  const kbRoot = resolveKbRoot(options.kbRoot);
  const dbPath = options.dbPath || DEFAULT_DB_PATH();
  const query = String(options.query || '').trim();
  const category = options.category ? String(options.category).trim() : '';
  const filterTags = Array.isArray(options.tags)
    ? options.tags.map((t) => String(t).trim()).filter(Boolean)
    : (options.tags ? [String(options.tags).trim()].filter(Boolean) : []);
  const limit = Math.max(1, Math.min(50, Number(options.limit) || 10));
  const maxBytes = Math.max(1024, Number(options.maxBytes) || 8192);
  const autoIndex = options.autoIndex !== false;

  if (!fs.existsSync(dbPath)) {
    if (!autoIndex) return { ok: false, error: '索引尚未建立，请先调用 kbIndex', results: [], totalMatched: 0, byteSize: 0 };
    const idx = kbIndex({ kbRoot, dbPath });
    if (!idx.ok) return { ok: false, error: idx.error, results: [], totalMatched: 0, byteSize: 0 };
  }

  const aliasGroups = parseAliasTable(kbRoot);
  const rawTerms = query ? query.split(/\s+/).filter(Boolean) : [];
  const expandedGroups = rawTerms.map((t) => expandAliases(t, aliasGroups));
  const flatTerms = [...new Set(expandedGroups.flat())];

  const db = openDb(dbPath);
  let rows = [];
  try {
    const whereClauses = [];
    const params = [];

    if (category) {
      whereClauses.push('p.category = ?');
      params.push(category);
    }
    for (const tg of filterTags) {
      whereClauses.push('EXISTS (SELECT 1 FROM json_each(p.tags_json) WHERE json_each.value = ?)');
      params.push(tg);
    }

    // 区分 ≥3 字符（走 FTS5 trigram）与 1-2 字符（走 LIKE）
    const ftsGroups = expandedGroups.filter((g) => g.some((t) => t.length >= 3));
    const shortGroups = expandedGroups.filter((g) => g.every((t) => t.length < 3));

    if (ftsGroups.length > 0) {
      const ftsExpr = ftsGroups
        .map((g) => {
          const valid = g.filter((t) => t.length >= 3).map(escapeFtsPhrase);
          return valid.length > 1 ? `(${valid.join(' OR ')})` : valid[0];
        })
        .join(' AND ');

      for (const g of shortGroups) {
        const sub = g.map(() => '(p.title LIKE ? OR p.summary LIKE ? OR p.tags_text LIKE ? OR p.body LIKE ?)').join(' OR ');
        whereClauses.push(`(${sub})`);
        for (const t of g) params.push(`%${t}%`, `%${t}%`, `%${t}%`, `%${t}%`);
      }

      const whereSql = whereClauses.length ? `AND ${whereClauses.join(' AND ')}` : '';
      const sql = `
        SELECT p.rel_path, p.category, p.title, p.summary, p.tags_json, p.wikilinks_json, p.updated, p.body,
               bm25(pages_fts, 10.0, 5.0, 3.0, 1.0) AS rank
        FROM pages_fts
        JOIN pages p ON p.rel_path = pages_fts.rel_path
        WHERE pages_fts MATCH ?
        ${whereSql}
        ORDER BY rank ASC, p.updated DESC
        LIMIT ?
      `;
      rows = db.prepare(sql).all(ftsExpr, ...params, limit * 2);
    } else {
      for (const g of shortGroups) {
        const sub = g.map(() => '(p.title LIKE ? OR p.summary LIKE ? OR p.tags_text LIKE ? OR p.body LIKE ?)').join(' OR ');
        whereClauses.push(`(${sub})`);
        for (const t of g) params.push(`%${t}%`, `%${t}%`, `%${t}%`, `%${t}%`);
      }
      const whereSql = whereClauses.length ? `WHERE ${whereClauses.join(' AND ')}` : '';
      const sql = `
        SELECT p.rel_path, p.category, p.title, p.summary, p.tags_json, p.wikilinks_json, p.updated, p.body,
               0 AS rank
        FROM pages p
        ${whereSql}
        ORDER BY p.updated DESC, p.title ASC
        LIMIT ?
      `;
      rows = db.prepare(sql).all(...params, limit * 2);
    }
  } finally {
    db.close();
  }

  // 组装精简结果并严格裁剪至 <= maxBytes（默认 8 KB）
  const results = [];
  let truncated = false;
  const baseOverhead = Buffer.byteLength(JSON.stringify({ ok: true, query, totalMatched: rows.length, truncated: false, results: [] }), 'utf8');
  let usedBytes = baseOverhead + 64;

  for (const r of rows) {
    if (results.length >= limit) break;
    const tags = JSON.parse(r.tags_json || '[]');
    const links = JSON.parse(r.wikilinks_json || '[]').map((x) => x.target).slice(0, 8);
    const item = {
      relPath: r.rel_path,
      category: r.category,
      title: r.title,
      tags,
      wikilinks: links,
      updated: r.updated,
      snippet: buildSnippet(r.body, r.summary, flatTerms, 180),
    };
    const itemBytes = Buffer.byteLength(JSON.stringify(item), 'utf8') + 2;
    if (usedBytes + itemBytes > maxBytes) {
      truncated = true;
      break;
    }
    usedBytes += itemBytes;
    results.push(item);
  }

  const out = {
    ok: true,
    query,
    totalMatched: rows.length,
    truncated,
    results,
  };
  out.byteSize = Buffer.byteLength(JSON.stringify(out), 'utf8');
  return out;
}

/**
 * 读取指定知识页内容 + 一跳出链（outlinks）与一跳入链（backlinks）。
 */
export function kbRead(options = {}) {
  const kbRoot = resolveKbRoot(options.kbRoot);
  const dbPath = options.dbPath || DEFAULT_DB_PATH();
  const target = String(options.target || '').trim();
  const maxChars = Math.max(500, Number(options.maxChars) || 16_000);

  if (!target) return { ok: false, error: '请指定要读取的页面路径或名称（target）' };

  // 先尝试按相对路径直接定位
  let relPath = '';
  const cleaned = normRel(target);
  if (cleaned.startsWith('raw/')) {
    return { ok: false, error: 'raw/ 为原始素材只读区，请通过 wiki/ 登记页或摘要页查阅' };
  }

  const tryPaths = [
    cleaned,
    cleaned.endsWith('.md') ? cleaned : `${cleaned}.md`,
    ...WIKI_CATEGORIES.map((c) => `wiki/${c}/${cleaned.endsWith('.md') ? cleaned : `${cleaned}.md`}`),
  ];

  for (const p of tryPaths) {
    try {
      const abs = safeInside(kbRoot, p);
      if (fs.existsSync(abs) && fs.statSync(abs).isFile()) {
        relPath = normRel(path.relative(kbRoot, abs));
        break;
      }
    } catch { /* ignore */ }
  }

  let db;
  let dbRow = null;
  let outlinks = [];
  let backlinks = [];

  try {
    if (fs.existsSync(dbPath)) {
      db = openDb(dbPath);
      if (!relPath) {
        dbRow = db.prepare('SELECT rel_path FROM pages WHERE title = ? OR rel_path = ? LIMIT 1').get(target, cleaned);
        if (!dbRow) {
          dbRow = db.prepare('SELECT rel_path FROM pages WHERE rel_path LIKE ? OR title LIKE ? LIMIT 1').get(`%/${cleaned}.md`, `%${target}%`);
        }
        if (dbRow) relPath = dbRow.rel_path;
      }
    }

    if (!relPath) {
      return { ok: false, error: `找不到知识页：${target}` };
    }

    const absPath = safeInside(kbRoot, relPath);
    const rawContent = fs.readFileSync(absPath, 'utf8');
    const { meta, body } = parseFrontmatter(rawContent);
    const fallbackTitle = path.basename(relPath, '.md');
    const { title, summary } = extractTitleAndSummary(body, fallbackTitle);
    const rawLinks = extractWikilinks(body);

    // 解析 1-hop outlinks & backlinks
    if (db) {
      const resolveStmt = db.prepare('SELECT rel_path, title FROM pages WHERE rel_path = ? OR rel_path = ? OR title = ? OR rel_path LIKE ? LIMIT 1');
      outlinks = rawLinks.map((lk) => {
        const t = normRel(lk.target);
        const tMd = t.endsWith('.md') ? t : `${t}.md`;
        const hit = resolveStmt.get(t, tMd, lk.target, `%/${tMd}`);
        return {
          target: lk.target,
          alias: lk.alias || '',
          resolvedPath: hit ? hit.rel_path : null,
          resolvedTitle: hit ? hit.title : null,
        };
      });

      const baseNoExt = path.basename(relPath, '.md');
      const blRows = db.prepare(`
        SELECT DISTINCT l.from_path, p.title, p.category
        FROM links l
        JOIN pages p ON p.rel_path = l.from_path
        WHERE l.to_target = ? OR l.to_target = ? OR l.to_target = ? OR l.to_target = ?
        LIMIT 50
      `).all(relPath, relPath.replace(/\.md$/, ''), baseNoExt, title);
      backlinks = blRows.map((b) => ({ relPath: b.from_path, title: b.title, category: b.category }));
    } else {
      outlinks = rawLinks.map((lk) => ({ target: lk.target, alias: lk.alias || '', resolvedPath: null, resolvedTitle: null }));
    }

    const truncated = body.length > maxChars;
    return {
      ok: true,
      relPath,
      absPath,
      title,
      summary,
      meta,
      content: truncated ? `${body.slice(0, maxChars)}\n\n…（已截断，全文共 ${body.length} 字）` : body,
      truncated,
      outlinks,
      backlinks,
    };
  } finally {
    if (db) db.close();
  }
}

/**
 * 办案沉淀入库：按 .wiki-schema.md 规范写入 wiki/sources/ 或 wiki/topics/（等合法 wiki 子目录），
 * 自动追加 index.md 与 log.md，并增量刷新索引。严格禁止触碰 raw/。
 */
export function kbCapture(options = {}) {
  const kbRoot = resolveKbRoot(options.kbRoot);
  const dbPath = options.dbPath || DEFAULT_DB_PATH();
  const title = String(options.title || '').trim();
  const content = String(options.content || '').trim();
  const summary = String(options.summary || '').trim() || content.split(/\r?\n/).find((l) => l.trim())?.slice(0, 120) || title;
  const targetDir = String(options.targetDir || 'sources').trim();
  const date = String(options.date || today()).slice(0, 10);
  const tags = Array.isArray(options.tags) ? options.tags.map((t) => String(t).trim()).filter(Boolean) : [];
  const sources = Array.isArray(options.sources) ? options.sources.map((s) => String(s).trim()).filter(Boolean) : [];
  const related = Array.isArray(options.related) ? options.related.map((r) => String(r).trim()).filter(Boolean) : [];
  const overwrite = options.overwrite === true;

  if (!title) throw new Error('标题（title）不能为空');
  if (!content) throw new Error('正文内容（content）不能为空');
  if (targetDir.toLowerCase().includes('raw') || !WIKI_CATEGORIES.includes(targetDir)) {
    throw new Error(`targetDir 只能是 ${WIKI_CATEGORIES.join(' / ')}（严禁写入 raw/），收到：${targetDir}`);
  }

  const cleanTitle = safeName(title, 80);
  if (!cleanTitle) throw new Error('标题清洗后为空');

  const fileName = targetDir === 'sources' ? `${date}-${cleanTitle}.md` : `${cleanTitle}.md`;
  const relPath = normRel(path.join('wiki', targetDir, fileName));
  if (relPath.startsWith('raw/')) throw new Error('禁止写入 raw/ 目录');

  const absPath = safeInside(kbRoot, relPath);
  if (fs.existsSync(absPath) && !overwrite) {
    throw new Error(`目标页面已存在：${relPath}（如需覆盖请传 overwrite: true）`);
  }

  // 生成符合 .wiki-schema.md 的 Markdown（清洗标题/摘要/双链中的换行、| 与 ]]，防止破坏 Obsidian 双链格式）
  const cleanInline = (s) => String(s || '').replace(/[\r\n]+/g, ' ').replace(/\]\]/g, '］］').replace(/\|/g, '｜').trim();
  const safeHead = cleanInline(title);
  const safeSummary = cleanInline(summary);
  const fmLines = [
    '---',
    `tags: [${tags.map((t) => JSON.stringify(t)).join(', ')}]`,
    `created: ${date}`,
    `updated: ${date}`,
    `sources: [${sources.map((s) => JSON.stringify(s)).join(', ')}]`,
    '---',
    '',
    `# ${safeHead}`,
    '',
    `> ${safeSummary}`,
    '',
    content,
  ];
  if (related.length > 0) {
    fmLines.push('', '## 相关页面', '');
    for (const r of related) {
      const cleanedRel = cleanInline(r.replace(/^\[\[|\]\]$/g, ''));
      if (cleanedRel) fmLines.push(`- [[${cleanedRel}]]`);
    }
  }
  fmLines.push('');
  const mdText = fmLines.join('\n');

  fs.mkdirSync(path.dirname(absPath), { recursive: true });
  fs.writeFileSync(absPath, mdText, 'utf8');

  // 追加 index.md
  let indexUpdated = false;
  const indexPath = path.join(kbRoot, 'index.md');
  const indexLine = `- [[${relPath}|${safeHead}]] — ${safeSummary.slice(0, 80)}（${date}）`;
  if (fs.existsSync(indexPath)) {
    let idxContent = fs.readFileSync(indexPath, 'utf8');
    if (!idxContent.includes(relPath)) {
      if (!idxContent.includes('## 工作台沉淀')) {
        idxContent = `${idxContent.trimEnd()}\n\n---\n\n## 工作台沉淀\n\n${indexLine}\n`;
      } else {
        idxContent = `${idxContent.trimEnd()}\n${indexLine}\n`;
      }
      fs.writeFileSync(indexPath, idxContent, 'utf8');
      indexUpdated = true;
    }
  } else {
    fs.writeFileSync(indexPath, `# 知识库索引\n\n> 最后更新：${date}\n\n## 工作台沉淀\n\n${indexLine}\n`, 'utf8');
    indexUpdated = true;
  }

  // 追加 log.md
  let logUpdated = false;
  const logPath = path.join(kbRoot, 'log.md');
  const logEntry = [
    '',
    `## ${date} — 沉淀入库：${safeHead}`,
    '',
    `- **操作**：通过 r-lawdesk 沉淀写入 \`${relPath}\``,
    tags.length ? `- **标签**：${tags.map(cleanInline).join('、')}` : '',
    `- **摘要**：${safeSummary.slice(0, 120)}`,
    `- **状态**：完成`,
    '',
  ].filter((x, i, a) => !(x === '' && a[i - 1] === '')).join('\n');

  if (fs.existsSync(logPath)) {
    const prev = fs.readFileSync(logPath, 'utf8').trimEnd();
    fs.writeFileSync(logPath, `${prev}\n${logEntry}`, 'utf8');
  } else {
    fs.writeFileSync(logPath, `# 操作日志\n\n> 记录知识库的所有变更历史\n\n---${logEntry}`, 'utf8');
  }
  logUpdated = true;

  // 增量刷新单页索引
  const db = openDb(dbPath);
  try {
    const st = fs.statSync(absPath);
    upsertPage(db, {
      relPath,
      absPath,
      category: targetDir,
      mtimeMs: Math.trunc(st.mtimeMs),
      size: st.size,
    }, mdText);
    db.prepare("INSERT INTO meta (key, value) VALUES ('last_indexed_at', ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(nowIso());
  } finally {
    db.close();
  }

  return {
    ok: true,
    relPath,
    absPath,
    indexUpdated,
    logUpdated,
  };
}
