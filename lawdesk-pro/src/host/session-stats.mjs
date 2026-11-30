// 会话统计（输入框下方统计条的数据源）：只读查询 ZCode 本地库 <数据目录>/.zcode/cli/db/db.sqlite。
//
// 口径参照 Angelholl/zcode-token-bar（MIT，cdp-bar.mjs 的 computeStats；其胶囊 UI 又参照 DeepSeek Harness StatsPills，MIT）：
//   · turn_usage：已结束轮次；进行中轮次的实时数据在 model_usage / tool_usage（ZCode 只在轮次结束时写 turn_usage）
//   · input_tokens 是完整 prompt 总量，cache_read / cache_creation 是它的子集——不能相加
//   · 上下文占用＝最近一次发出请求所在轮次里的最大单次 prompt（不能用 turn_usage.input_tokens，那是整轮累加）
//   · 输出速度＝输出 token ÷（请求用时 − 首 token 用时）
// 上下文上限按当前模型从 ZCode 的 provider 配置读（<数据目录>/.zcode/v2/provider_config.json / config.json），读不到按 1M。
// 只读打开、不写 ZCode 的库；没有 node:sqlite 或库不存在时返回 { available:false, reason }。
import fs from 'node:fs';
import path from 'node:path';
import { zcodeDataCandidates, zcodeDataEnvCandidates } from './zcode-index.mjs';

const DEFAULT_CTX_LIMIT = 1_000_000;

let driver;
async function loadDriver() {
  if (driver !== undefined) return driver;
  try { driver = (await import('node:sqlite')).DatabaseSync; } catch { driver = null; }
  return driver;
}

/** 库文件：环境变量显式给的优先；否则自动发现的候选里取最近修改的（ZCode 数据目录可能配在别处）。 */
let dbFileCache = { at: 0, file: '' };
export function statsDbFile() {
  if (process.env.LAWDESK_ZCODE_CLI_DB) return process.env.LAWDESK_ZCODE_CLI_DB;
  if (dbFileCache.file && Date.now() - dbFileCache.at < 30000) return dbFileCache.file;
  const pick = (dirs) => {
    let best = '';
    let bestAt = -1;
    for (const dir of dirs) {
      const f = path.join(dir, 'cli', 'db', 'db.sqlite');
      let at = -1;
      try { at = fs.statSync(f).mtimeMs; } catch { continue; }
      // WAL 模式下主库 mtime 可能久不变，-wal 才是最近写入
      try { at = Math.max(at, fs.statSync(`${f}-wal`).mtimeMs); } catch { /* 无 WAL */ }
      if (at > bestAt) { bestAt = at; best = f; }
    }
    return best;
  };
  const envDirs = zcodeDataEnvCandidates();
  const file = pick(envDirs) || pick(zcodeDataCandidates().slice(envDirs.length)) || path.join(zcodeDataCandidates()[0], 'cli', 'db', 'db.sqlite');
  dbFileCache = { at: Date.now(), file };
  return file;
}

// ---------------------------------------------------------------- 上下文上限（按当前模型）

const jsonCache = new Map();
function readJsonCached(p) {
  try {
    const st = fs.statSync(p);
    const hit = jsonCache.get(p);
    if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) return hit.data;
    const data = JSON.parse(fs.readFileSync(p, 'utf8'));
    jsonCache.set(p, { mtimeMs: st.mtimeMs, size: st.size, data });
    return data;
  } catch { return null; }
}

function contextIndex(dbFile) {
  const exact = new Map();
  const byModel = new Map();
  const byProvider = new Map();
  const note = (pid, limit) => { if (pid) { if (!byProvider.has(pid)) byProvider.set(pid, new Set()); byProvider.get(pid).add(limit); } };
  const homes = new Set([path.dirname(path.dirname(path.dirname(dbFile))), ...zcodeDataCandidates()]);
  for (const h of homes) {
    for (const name of ['provider_config.json', 'config.json']) {
      const j = readJsonCached(path.join(h, 'v2', name));
      if (!j || typeof j !== 'object') continue;
      // 新格式：config.modelConfigRules.{manualProviderModelRules, providerModelRules}[].config.properties.contextWindow
      const rules = j?.config?.modelConfigRules;
      if (rules && typeof rules === 'object') {
        for (const key of ['manualProviderModelRules', 'providerModelRules']) {
          for (const r of rules[key] || []) {
            const limit = Number(r?.config?.properties?.contextWindow);
            const mid = r?.modelId;
            if (!(limit > 0) || !mid) continue;
            const k = `${r.providerId || ''}\u0000${mid}`;
            if (key === 'manualProviderModelRules' || !exact.has(k)) exact.set(k, limit);
            if (!byModel.has(mid)) byModel.set(mid, limit);
            note(r.providerId, limit);
          }
        }
      }
      // 旧格式：provider.<id>.models.<modelId>.limit.context
      const providers = j?.provider || j?.config?.provider;
      if (providers && typeof providers === 'object') {
        for (const [pid, pv] of Object.entries(providers)) {
          for (const [mid, mv] of Object.entries(pv?.models || {})) {
            const limit = Number(mv?.limit?.context);
            if (!(limit > 0)) continue;
            const k = `${pid}\u0000${mid}`;
            if (!exact.has(k)) exact.set(k, limit);
            if (!byModel.has(mid)) byModel.set(mid, limit);
            note(pid, limit);
          }
        }
      }
    }
  }
  return { exact, byModel, byProvider };
}

function contextLimit(dbFile, { providerId = '', modelId = '' }) {
  const env = Number(process.env.LAWDESK_CONTEXT_LIMIT) || 0;
  if (env > 0) return { limit: env, source: 'env' };
  const { exact, byModel, byProvider } = contextIndex(dbFile);
  const hit = providerId && modelId ? exact.get(`${providerId}\u0000${modelId}`) : 0;
  if (hit) return { limit: hit, source: 'provider' };
  const pl = providerId ? byProvider.get(providerId) : null;
  if (pl && pl.size === 1) return { limit: [...pl][0], source: 'provider' };
  if (modelId && byModel.get(modelId)) return { limit: byModel.get(modelId), source: 'model' };
  return { limit: DEFAULT_CTX_LIMIT, source: 'default' };
}

function currentModel(db, sid) {
  try {
    const row = db.prepare("SELECT data FROM session_entry WHERE session_id = ? AND type = 'runtime/model_selection' ORDER BY time_created DESC, rowid DESC LIMIT 1").get(sid);
    if (row?.data) {
      const j = JSON.parse(row.data);
      const s = j?.modelSelection || j;
      if (s?.modelId) return { providerId: String(s.providerId || ''), modelId: String(s.modelId) };
    }
  } catch { /* 旧版无此表/字段 */ }
  try {
    const m = db.prepare('SELECT provider_id, model_id FROM model_usage WHERE session_id = ? ORDER BY started_at DESC, rowid DESC LIMIT 1').get(sid);
    if (m?.model_id) return { providerId: String(m.provider_id || ''), modelId: String(m.model_id) };
  } catch { /* */ }
  return { providerId: '', modelId: '' };
}

const pct = (part, total) => {
  if (!total || total <= 0) return null;
  const p = (part / total) * 100;
  return p >= 99.95 && p < 100 ? Math.round(p * 10) / 10 : Math.round(p);
};

// ---------------------------------------------------------------- 统计

let cache = { key: '', at: 0, data: null };

/**
 * 统计一个会话。sessionId 来自页面（DOM 上的 data-session-id / 侧栏选中行）；不给时取最近更新的会话并标 guessed。
 * 结果在 1 秒内复用（多窗口同时轮询时只查一次库）。
 */
export async function sessionStats(sessionId = '') {
  const sid0 = String(sessionId || '').trim();
  if (cache.data && cache.key === sid0 && Date.now() - cache.at < 1000) return cache.data;
  const DatabaseSync = await loadDriver();
  const file = statsDbFile();
  let data;
  if (!DatabaseSync) data = { available: false, reason: '运行时没有 node:sqlite（需 Node 22.13+，「ZCode 律所版」快捷方式默认用 ZCode 自带的 Node 24）' };
  else if (!fs.existsSync(file)) data = { available: false, reason: `找不到 ZCode 会话库 ${file}` };
  else {
    let db;
    try {
      db = new DatabaseSync(file, { readOnly: true });
      try { db.exec('PRAGMA busy_timeout = 1500'); } catch { /* */ }
      let session = sid0 ? db.prepare('SELECT id, title FROM session WHERE id = ? AND time_deleted IS NULL').get(sid0) : null;
      let guessed = false;
      if (!session && !sid0) {
        session = db.prepare('SELECT id, title FROM session WHERE time_deleted IS NULL ORDER BY time_updated DESC LIMIT 1').get();
        guessed = true;
      }
      if (!session) data = { available: true, empty: true, sessionId: sid0 };
      else data = { available: true, guessed, ...computeOne(db, file, String(session.id), String(session.title || '')) };
    } catch (e) {
      data = { available: false, reason: `读取失败：${String(e?.message || e).slice(0, 140)}` };
    } finally {
      try { db?.close(); } catch { /* */ }
    }
  }
  cache = { key: sid0, at: Date.now(), data };
  return data;
}

function computeOne(db, file, sid, title) {
  const done = db.prepare(`SELECT COUNT(*) AS n, SUM(tool_call_count) AS steps,
      SUM(input_tokens) AS input, SUM(output_tokens) AS output,
      SUM(cache_read_input_tokens) AS cacheRead, SUM(cache_creation_input_tokens) AS cacheWrite,
      AVG(CASE WHEN time_to_first_token_ms > 0 THEN time_to_first_token_ms END) AS ttftAvg,
      SUM(CASE WHEN time_to_first_token_ms > 0 THEN 1 ELSE 0 END) AS ttftSteps
    FROM turn_usage WHERE session_id = ?`).get(sid);
  const live = db.prepare(`SELECT COUNT(DISTINCT turn_id) AS turns,
      SUM(input_tokens) AS input, SUM(output_tokens) AS output,
      SUM(cache_read_input_tokens) AS cacheRead, SUM(cache_creation_input_tokens) AS cacheWrite,
      SUM(CASE WHEN time_to_first_token_ms > 0 THEN time_to_first_token_ms ELSE 0 END) AS ttft,
      SUM(CASE WHEN time_to_first_token_ms > 0 THEN 1 ELSE 0 END) AS ttftSteps
    FROM model_usage WHERE session_id = ? AND turn_id NOT IN (SELECT turn_id FROM turn_usage WHERE session_id = ?)`).get(sid, sid);
  const liveSteps = db.prepare(`SELECT COUNT(*) AS n FROM tool_usage
    WHERE session_id = ? AND turn_id NOT IN (SELECT turn_id FROM turn_usage WHERE session_id = ?)`).get(sid, sid)?.n || 0;

  const input = (done.input || 0) + (live.input || 0);
  const output = (done.output || 0) + (live.output || 0);
  const cacheRead = (done.cacheRead || 0) + (live.cacheRead || 0);
  const cacheWrite = (done.cacheWrite || 0) + (live.cacheWrite || 0);

  const models = db.prepare(`SELECT model_id, COUNT(*) AS reqs, SUM(output_tokens) AS output,
      SUM(duration_ms) AS dur, SUM(CASE WHEN time_to_first_token_ms > 0 THEN time_to_first_token_ms ELSE 0 END) AS ttft
    FROM model_usage WHERE session_id = ? AND output_tokens > 0 GROUP BY model_id ORDER BY output DESC`).all(sid);
  let out = 0;
  let decodeMs = 0;
  for (const m of models) { out += m.output || 0; const d = (m.dur || 0) - (m.ttft || 0); decodeMs += d > 0 ? d : 0; }
  const speed = decodeMs > 0 && out > 0 ? Math.max(1, Math.round(out / (decodeMs / 1000))) : null;
  const llmMs = models.reduce((a, m) => a + (m.dur || 0), 0);
  const toolMs = db.prepare('SELECT SUM(duration_ms) AS d FROM tool_usage WHERE session_id = ?').get(sid)?.d || 0;
  const ttftSteps = (done.ttftSteps || 0) + (live.ttftSteps || 0);
  const ttftMs = ttftSteps > 0 ? ((done.ttftAvg || 0) * (done.ttftSteps || 0) + (live.ttft || 0)) / ttftSteps : 0;

  // 最近一次请求：给「当前速度」与是否正在生成
  const last = db.prepare(`SELECT turn_id, output_tokens AS output, duration_ms AS dur, time_to_first_token_ms AS ttft, started_at
    FROM model_usage WHERE session_id = ? ORDER BY started_at DESC, rowid DESC LIMIT 1`).get(sid);
  let lastSpeed = null;
  if (last && last.output > 0) {
    const d = (last.dur || 0) - (last.ttft > 0 ? last.ttft : 0);
    if (d > 0) lastSpeed = Math.max(1, Math.round(last.output / (d / 1000)));
  }
  // 进行中＝最近一次请求所在轮次还没写 turn_usage，且请求开始不超过 15 分钟
  // （中途被打断的轮次可能永远不写 turn_usage，不加时间窗会一直显示「生成中」）
  let activeTurn = false;
  if (last?.turn_id) {
    const t = Number(last.started_at) || Date.parse(last.started_at) || 0;
    const startedMs = t > 1e12 ? t : t * 1000;
    const finished = db.prepare('SELECT 1 FROM turn_usage WHERE session_id = ? AND turn_id = ? LIMIT 1').get(sid, last.turn_id);
    activeTurn = !finished && startedMs > 0 && Date.now() - startedMs < 15 * 60000;
  }

  let ctxTokens = 0;
  const lastPrompted = db.prepare('SELECT turn_id FROM model_usage WHERE session_id = ? AND input_tokens > 0 ORDER BY started_at DESC, rowid DESC LIMIT 1').get(sid);
  if (lastPrompted) ctxTokens = db.prepare('SELECT MAX(input_tokens) AS p FROM model_usage WHERE session_id = ? AND turn_id = ?').get(sid, lastPrompted.turn_id)?.p || 0;
  const model = currentModel(db, sid);
  const ctx = contextLimit(file, model);

  return {
    sessionId: sid, title,
    turns: (done.n || 0) + (live.turns || 0), steps: (done.steps || 0) + liveSteps,
    speed, lastSpeed, activeTurn, llmMs, toolMs, ttftMs, ttftSteps,
    totalTokens: input + output, inputTokens: input, uncachedInputTokens: Math.max(0, input - cacheRead - cacheWrite),
    cacheReadTokens: cacheRead, cacheWriteTokens: cacheWrite, outputTokens: output, cacheHit: pct(cacheRead, input),
    ctxTokens, ctxLimit: ctx.limit, ctxLimitSource: ctx.source, ctxPct: ctxTokens > 0 ? Math.min(100, pct(ctxTokens, ctx.limit)) : 0,
    providerId: model.providerId, modelId: model.modelId,
    models: models.map((m) => ({ id: m.model_id, reqs: m.reqs, output: m.output || 0 })),
    updatedAt: Date.now(),
  };
}
