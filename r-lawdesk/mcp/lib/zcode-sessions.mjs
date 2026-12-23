// 只读 ZCode 的任务索引库（<数据目录>/.zcode/v2/tasks-index.sqlite），取每个案件（工作区）最近的会话，
// 并进 board_data 供面板展示（「案件=项目，案件下多会话」——面板项目卡里的会话区）。
// 与 lawdesk-pro/src/host/zcode-index.mjs 同源逻辑的插件自包含版（插件缓存安装时只带 r-lawdesk/，不能跨包引用）。
// 只读打开，不写 ZCode 的库；读不到（无 node:sqlite / 无库）时安静降级为空。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// 数据目录解析（2026-11-08 真机踩坑：ZCode 的真实数据目录配在它自己的 setting.json「dataBaseDir」里，
// 不走环境变量——插件宿主进程拿不到环境变量时会误读 %USERPROFILE%\.zcode 的旧库，会话全空。
// 候选：显式覆盖 → 环境变量 → setting.json dataBaseDir → 家目录；取 tasks 库最新的那个。）
function readDataBaseDirFromSetting() {
  try {
    const s = JSON.parse(fs.readFileSync(path.join(os.homedir(), '.zcode', 'v2', 'setting.json'), 'utf8'));
    const d = String(s?.dataBaseDir || '').trim();
    return d || null;
  } catch { return null; }
}
function dataCandidates() {
  const out = [];
  const push = (dir) => { if (dir && !out.includes(dir)) out.push(path.resolve(dir)); };
  if (process.env.LAWDESK_ZCODE_DATA_DIR) push(process.env.LAWDESK_ZCODE_DATA_DIR);
  if ((process.env.ZCODE_DATA_BASE_DIR || '').trim()) push(path.join(process.env.ZCODE_DATA_BASE_DIR, '.zcode'));
  const fromSetting = readDataBaseDirFromSetting();
  if (fromSetting) push(path.join(fromSetting, '.zcode'));
  push(path.join(os.homedir(), '.zcode'));
  return out;
}
/** 环境变量显式给的目录（测试/自定义部署）绝对优先；新鲜度只在自动发现的候选（setting.json/家目录）里比较。 */
function freshestTasksDb() {
  if (!DatabaseSync) return path.join(dataCandidates()[0], 'v2', 'tasks-index.sqlite');
  const envCount = (process.env.LAWDESK_ZCODE_DATA_DIR ? 1 : 0) + ((process.env.ZCODE_DATA_BASE_DIR || '').trim() ? 1 : 0);
  const groups = [dataCandidates().slice(0, Math.max(envCount, 0)), dataCandidates().slice(Math.max(envCount, 0))];
  for (const group of groups) {
    let best = '';
    let bestAt = -1;
    for (const dir of group) {
      const f = path.join(dir, 'v2', 'tasks-index.sqlite');
      if (!fs.existsSync(f)) continue;
      let db;
      try {
        db = new DatabaseSync(f, { readOnly: true });
        const at = Number(db.prepare('SELECT MAX(updated_at) m FROM tasks').get()?.m) || 0;
        if (at > bestAt) { bestAt = at; best = f; }
      } catch { /* 跳过坏库 */ }
      try { db?.close(); } catch { /* */ }
    }
    if (best) return best; // 显式组里有库就不再看自动发现的
  }
  return path.join(dataCandidates()[0], 'v2', 'tasks-index.sqlite');
}

const norm = (p) => {
  let s = String(p || '').replace(/[\\/]+/g, '/').replace(/\/+$/, '');
  if (/^\/?[a-z]:/i.test(s)) s = s.toLowerCase();
  return s;
};

// 驱动在模块加载时备好，接口保持同步（boardData 是同步函数）
let DatabaseSync = null;
try { DatabaseSync = (await import('node:sqlite')).DatabaseSync; } catch { /* 运行时无 node:sqlite */ }

let cache = { at: 0, out: null };

/** @returns {{ available: boolean, byRoot: Map<string, {task_id,title,updated_at,created_at}[]>, byRootFull: Map, byTask: Map, reason?: string }}
 *  byRoot＝每个工作区最近 6 条（看板/项目卡用）；byRootFull＝每个工作区全部（项目页会话清单、移动会话用，上限 200）；
 *  byTask＝按会话 id 反查（session_link 校验会话属于哪个工作区）。
 *  created_at＝ZCode 记的会话创建时间（毫秒）；索引给不出时为 0——归属意图只按创建时间配对，给不出就不自动挂。 */
export function zcodeSessions({ maxAgeMs = 2500 } = {}) {
  if (cache.out && Date.now() - cache.at < maxAgeMs) return cache.out;
  const file = freshestTasksDb();
  const byRoot = new Map();
  const byRootFull = new Map();
  const byTask = new Map();
  let out = { available: false, byRoot, byRootFull, byTask, reason: '' };
  if (!fs.existsSync(file)) out = { ...out, reason: 'tasks-index.sqlite 不存在' };
  else if (!DatabaseSync) out = { ...out, reason: '运行时无 node:sqlite' };
  else {
    let db;
    try {
      db = new DatabaseSync(file, { readOnly: true });
      try { db.exec('PRAGMA busy_timeout = 2000'); } catch { /* */ }
      let hasCreatedAt = true;
      try { hasCreatedAt = db.prepare('PRAGMA table_info(tasks)').all().some((c) => c.name === 'created_at'); } catch { hasCreatedAt = true; }
      // 空壳任务（无标题/updated_at=0 的占位行）靠 title/updated_at 过滤；
      // 不再看 task_status——运行中的会话 task_status 仍是 NULL，按状态过滤会把「已命名、
      // 有时间的活动会话」一并吞掉，表现为任务结束前一直不可见（2026-11-10 审计 A8）。
      const where = "WHERE deleted = 0 AND archived = 0 AND updated_at > 0 AND title != '' ORDER BY updated_at DESC LIMIT 5000";
      // 很旧的 ZCode 没有 created_at 列：退化成不带创建时间（创建时间记 0，归属意图不按时间猜）
      const rows = db.prepare(`SELECT task_id, workspace_path, updated_at, ${hasCreatedAt ? 'created_at' : '0 AS created_at'}, title FROM tasks ${where}`).all();
      for (const t of rows) {
        const k = norm(t.workspace_path);
        if (!k) continue;
        const rec = { task_id: String(t.task_id), title: String(t.title || ''), updated_at: Number(t.updated_at) || 0, created_at: Number(t.created_at) || 0 };
        const full = byRootFull.get(k) || [];
        if (full.length < 200) full.push(rec);
        byRootFull.set(k, full);
        const list = byRoot.get(k) || [];
        if (list.length < 6) list.push(rec);
        byRoot.set(k, list);
        if (!byTask.has(rec.task_id)) byTask.set(rec.task_id, { ...rec, root: t.workspace_path });
      }
      out = { available: true, byRoot, byRootFull, byTask };
    } catch (e) {
      out = { ...out, reason: String(e?.message || e).slice(0, 120) };
    } finally {
      try { db?.close(); } catch { /* */ }
    }
  }
  cache = { at: Date.now(), out };
  return out;
}

export function normRoot(root) { return norm(root); }

let textsCache = new Map(); // 工作区 → { at, out }

/** 清除首条消息缓存（测试用）。 */
export function clearZcodeTextsCache() { textsCache = new Map(); }

/** 某工作区各会话的首条消息全文（任务库 searchable_text：首条用户消息 + 首轮回答），task_id → 全文。
 *  只给「会话动了哪个事项」对账用（store.reconcileSessionFootprints）：事项页「＋新会话」会把事项目录预填进首条消息。
 *  每个工作区 30 秒读一次（按工作区取，不随全库会话数增长）。读不到时为空 Map。 */
export function zcodeSessionTexts(root, { maxAgeMs = 30000 } = {}) {
  const key = norm(root);
  const hit = textsCache.get(key);
  if (hit && Date.now() - hit.at < maxAgeMs) return hit.out;
  const out = new Map();
  if (key && DatabaseSync) {
    const file = freshestTasksDb();
    let db = null;
    try {
      db = new DatabaseSync(file, { readOnly: true });
      try { db.exec('PRAGMA busy_timeout = 2000'); } catch { /* */ }
      const rows = db.prepare('SELECT task_id, searchable_text FROM tasks WHERE workspace_path = ? COLLATE NOCASE AND deleted = 0 AND archived = 0 AND updated_at > 0').all(String(root));
      for (const r of rows) if (r.searchable_text) out.set(String(r.task_id), String(r.searchable_text));
    } catch { /* 旧版库没有 searchable_text 列等：安静降级 */ } finally {
      try { db?.close(); } catch { /* */ }
    }
  }
  textsCache.set(key, { at: Date.now(), out });
  return out;
}

/** 这些会话用 Write / Edit 写过的文件路径（正斜杠、小写）→ Map<sid, Set<path>>。
 *  「会话动了哪个事项」的第二证据：项目级开的会话、事项是代理在会话里才建的，首条消息里没有「工作目录」行，
 *  但文件都写进了那个事项目录。只认 ZCode 运行库 tool 部分的入参；库读不到、会话没写过都是空集。 */
export function zcodeSessionWrites(sessionIds) {
  const out = new Map();
  const sids = [...new Set((Array.isArray(sessionIds) ? sessionIds : []).map((x) => String(x || '')).filter(Boolean))];
  if (!sids.length || !DatabaseSync) return out;
  for (const sid of sids) out.set(sid, new Set());
  const marks = sids.map(() => '?').join(',');
  for (const cliRoot of cliStorageRoots()) {
    const dbFile = path.join(cliRoot, 'db', 'db.sqlite');
    if (!fs.existsSync(dbFile)) continue;
    let db = null;
    try {
      db = new DatabaseSync(dbFile, { readOnly: true });
      try { db.exec('PRAGMA busy_timeout = 1000'); } catch { /* */ }
      for (const r of db.prepare(`SELECT session_id, data FROM part WHERE session_id IN (${marks}) AND json_extract(data, '$.type') = 'tool'
        AND json_extract(data, '$.tool') IN ('Write', 'Edit', 'MultiEdit', 'NotebookEdit')`).all(...sids)) {
        const set = out.get(String(r.session_id));
        if (!set) continue;
        let input;
        try { input = JSON.parse(r.data)?.state?.input; } catch { continue; }
        const p = input?.file_path || input?.notebook_edit_path;
        if (typeof p === 'string' && p) set.add(norm(p));
      }
    } catch { /* 只读失败安静降级 */ } finally {
      try { db?.close(); } catch { /* */ }
    }
  }
  return out;
}

/** ZCode 任务索引库路径（取最新的那个；无头会话要与桌面端用同一数据目录）。 */
export const tasksDbFile = () => freshestTasksDb();

// ---------------------------------------------------------------- 子智能体 / 后台任务活跃态探测
// ZCode（zai-org/ZCode）只有主回合的 UserPromptSubmit / Stop 钩子，没有 SubagentStart / SubagentStop；
// 且桌面端侧栏转圈图标只认主会话 phase === 'running'，不认 hasBackgroundWork。
// 因此当主智能体派出后台子智能体并结束当前轮次后，工作台必须直接读取 ZCode 自身的运行时落盘：
//   1. <cliStorageRoot>/agents/<parentSessionId>/<agentId>/metadata.json（runner.ts writeAgentMetadataFile）
//   2. <cliStorageRoot>/db/db.sqlite：
//      · session (task_type='subagent_child') 交叉核验终态与更新时间（防进程崩溃遗留僵尸 running）
//      · workflow_run (status IN ('pending','running')) 捕获活跃动态工作流
//      · model_usage 无对应 turn_usage 的未结算回合（捕获子代理回传唤醒主会话后的续跑轮次）

const DEFAULT_SUBAGENT_STALE_MS = 20 * 60 * 1000;
const DEFAULT_OPEN_TURN_STALE_MS = 15 * 60 * 1000;
const TERMINAL_META_STATUS = new Set(['completed', 'failed', 'cancelled', 'killed', 'stopped', 'lost']);

// 进程登记（session_runtime_presence）：承载过某条会话的进程（session_id, owner_id, process_id）。行不随进程退出而删，
// 2026-12-17 实测所有「回合没结算」的会话登记过的进程全都不在了，在跑的会话一定有存活进程的登记。

/** signal 0 只探测不发送；只有 ESRCH 才算进程不存在（EPERM/EACCES＝在，只是无权发信号）。 */
function pidAlive(pid) {
  const n = Number(pid);
  if (!Number.isInteger(n) || n <= 0) return null;
  try { process.kill(n, 0); return true; } catch (e) { return e?.code !== 'ESRCH'; }
}

/** 承载这些会话的进程还在不在 → Map<sid, boolean>（true＝登记过的进程全都不在了，false＝还有活着的）。
 *  没登记过、没这张表、查不了的会话不出现（＝不知道）。 */
function deadSessions(db, sids) {
  const out = new Map();
  if (!sids.length) return out;
  let rows;
  try {
    rows = db.prepare(`SELECT session_id, process_id FROM session_runtime_presence WHERE session_id IN (${sids.map(() => '?').join(',')})`).all(...sids);
  } catch { return out; /* 旧版 ZCode 没有进程登记表 */ }
  const anyAlive = new Map();
  for (const r of rows) {
    const alive = pidAlive(r.process_id);
    if (alive === null) continue;
    const sid = String(r.session_id);
    anyAlive.set(sid, (anyAlive.get(sid) || false) || alive);
  }
  for (const [sid, alive] of anyAlive) out.set(sid, !alive);
  return out;
}

function subagentStaleMs() {
  const n = Number(process.env.LAWDESK_SUBAGENT_STALE_MS);
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_SUBAGENT_STALE_MS;
}

function cliStorageRoots() {
  const out = [];
  const push = (dir) => {
    if (!dir) return;
    const r = path.resolve(dir);
    if (!out.includes(r)) out.push(r);
  };
  if (process.env.LAWDESK_ZCODE_CLI_DIR) {
    push(process.env.LAWDESK_ZCODE_CLI_DIR);
    return out;
  }
  const envCount = (process.env.LAWDESK_ZCODE_DATA_DIR ? 1 : 0) + ((process.env.ZCODE_DATA_BASE_DIR || '').trim() ? 1 : 0);
  const cands = dataCandidates();
  // 显式指定的目录优先；但那下面只有目录没有运行库时不能就此收手，继续往后找带运行库的目录
  // （桌面端把数据目录指到 D:\AIWORKSPACE 后，ZCODE_DATA_BASE_DIR 下只剩 cli/plugins，
  //   运行库仍在家目录 .zcode/cli/db；2026-12-10 起这里只认前者，子智能体 / 未结算回合探测一直静默读空）。
  const groups = [cands.slice(0, envCount), cands.slice(envCount)];
  const noDb = [];
  for (const g of groups) {
    for (const d of g) {
      const cli = path.basename(d).toLowerCase() === 'cli' ? d : path.join(d, 'cli');
      if (!fs.existsSync(cli)) continue;
      (fs.existsSync(path.join(cli, 'db', 'db.sqlite')) ? out : noDb).push(path.resolve(cli));
    }
    if (out.length) break;
  }
  for (const r of noDb) push(r);
  return out;
}

function safeMtimeMs(p) {
  if (!p) return 0;
  try { return fs.statSync(p).mtimeMs || 0; } catch { return 0; }
}

function toMs(v) {
  if (typeof v === 'number' && Number.isFinite(v)) return v > 1e12 ? v : v * 1000;
  if (typeof v === 'string' && v) {
    const num = Number(v);
    if (Number.isFinite(num) && num > 0) return num > 1e12 ? num : num * 1000;
    const t = Date.parse(v);
    if (Number.isFinite(t)) return t;
  }
  return 0;
}

let activeCache = { at: 0, out: null };

/** 清除活跃态缓存（测试用）。 */
export function clearZcodeActiveCache() { activeCache = { at: 0, out: null }; }

/**
 * 探测当前仍有智能体（含子智能体 / 动态工作流 / 未结算续跑回合）活跃的 ZCode 会话。
 * 只读访问，异常安静降级为空 Map。
 * @param {{ maxAgeMs?: number, unreadBySid?: Record<string, { at?: string }>, dismissedBySid?: Record<string, { at?: string }> }} [opts]
 * @returns {Map<string, { session_id: string, cwd: string, at: string, subagents: number, kind: string }>}
 */
export function zcodeActiveAgents({ maxAgeMs = 2000, unreadBySid = null, dismissedBySid = null } = {}) {
  const now = Date.now();
  // 若带了 unreadBySid（用于开回合时序过滤），缓存基础快照再做轻量过滤
  let snap = activeCache.out && now - activeCache.at < maxAgeMs ? activeCache.out : null;
  if (!snap) {
    snap = scanZcodeActiveSnapshot(now);
    activeCache = { at: now, out: snap };
  }
  const out = new Map();
  for (const [sid, rec] of snap.agents) {
    out.set(sid, { ...rec });
  }
  for (const [sid, turn] of snap.openTurns) {
    if (out.has(sid)) continue;
    // 若 Stop 钩子在本回合 startedAt 之后已记录完结，则不把旧未结算请求误判为运行中
    const unAt = unreadBySid?.[sid]?.at ? Date.parse(unreadBySid[sid].at) : 0;
    if (unAt && unAt >= turn.startedMs) continue;
    // 用户在面板点过「清除运行标记」：之后没有新动静的回合不再回弹；又有新的模型请求照常显示
    // （turn.startedMs 取的是该会话未结算请求里最近一次的开始时间）
    const dismissedAt = dismissedBySid?.[sid]?.at ? Date.parse(dismissedBySid[sid].at) : 0;
    if (dismissedAt && dismissedAt >= turn.startedMs) continue;
    out.set(sid, { session_id: sid, cwd: turn.cwd, at: new Date(turn.startedMs).toISOString(), subagents: 0, kind: 'turn' });
  }
  return out;
}

function scanZcodeActiveSnapshot(now) {
  const agents = new Map();
  const openTurns = new Map();
  const staleMs = subagentStaleMs();
  const cutoff = now - staleMs;
  const turnCutoff = now - Math.min(staleMs, DEFAULT_OPEN_TURN_STALE_MS);

  const upsertAgent = (sid, cwd, atMs, incSub, kind) => {
    if (!sid) return;
    const prev = agents.get(sid);
    const iso = new Date(atMs || now).toISOString();
    if (!prev) {
      agents.set(sid, { session_id: sid, cwd: String(cwd || ''), at: iso, subagents: incSub ? 1 : 0, kind });
    } else {
      if (!prev.cwd && cwd) prev.cwd = String(cwd);
      if (incSub) prev.subagents += 1;
      if (iso > prev.at) prev.at = iso;
    }
  };

  for (const cliRoot of cliStorageRoots()) {
    // 1. 若有 cli/db/db.sqlite，先批量读出近期子代理终态、活跃工作流与未结算回合（一次只读连接完成）
    const childDbInfo = new Map(); // childSessionId -> { parent_id, directory, last_outcome, time_updated, lastActivityMs }
    const dbFile = path.join(cliRoot, 'db', 'db.sqlite');
    if (DatabaseSync && fs.existsSync(dbFile)) {
      let db;
      try {
        db = new DatabaseSync(dbFile, { readOnly: true });
        try { db.exec('PRAGMA busy_timeout = 1000'); } catch { /* */ }
        // 近期子代理会话（放宽到 6 小时用于交叉核验终态，避免旧僵尸误报）
        const childCutoff = now - Math.max(staleMs * 6, 6 * 3600 * 1000);
        const childRows = db.prepare(
          "SELECT id, parent_id, directory, last_outcome, time_updated FROM session WHERE task_type = 'subagent_child' AND time_deleted IS NULL ORDER BY time_updated DESC LIMIT 300",
        ).all();
        for (const r of childRows) {
          const tu = toMs(r.time_updated);
          if (tu && tu < childCutoff) break;
          childDbInfo.set(String(r.id), {
            parent_id: String(r.parent_id || ''),
            directory: String(r.directory || ''),
            last_outcome: r.last_outcome ? String(r.last_outcome) : null,
            time_updated: tu,
            lastActivityMs: tu,
          });
        }
        // 近期子代理的 model_usage 活跃时间戳（兼容毫秒/秒/ISO 字符串）
        try {
          const muRows = db.prepare(
            "SELECT session_id, started_at FROM model_usage ORDER BY rowid DESC LIMIT 200",
          ).all();
          for (const r of muRows) {
            const ms = toMs(r.started_at);
            if (!ms || ms < cutoff) continue;
            const info = childDbInfo.get(String(r.session_id));
            if (info) info.lastActivityMs = Math.max(info.lastActivityMs, ms);
          }
        } catch { /* 旧版无 model_usage 表 */ }
        // 活跃动态工作流（workflow_run）
        try {
          const wfRows = db.prepare(
            "SELECT parent_session_id, cwd, time_updated FROM workflow_run WHERE status IN ('pending', 'running') ORDER BY time_updated DESC LIMIT 50",
          ).all();
          for (const r of wfRows) {
            const tu = toMs(r.time_updated);
            if (r.parent_session_id && tu >= cutoff) upsertAgent(String(r.parent_session_id), r.cwd, tu, false, 'workflow');
          }
        } catch { /* 旧版无 workflow_run 表 */ }
        // 未结算的主会话回合（捕获子代理回传自动唤醒主会话、未经过 UserPromptSubmit 的续跑轮次）
        try {
          const openRows = db.prepare(`
            SELECT m.session_id, s.directory, m.started_at
            FROM model_usage m
            JOIN session s ON s.id = m.session_id
            WHERE s.task_type = 'interactive' AND s.time_deleted IS NULL
              AND NOT EXISTS (SELECT 1 FROM turn_usage t WHERE t.session_id = m.session_id AND t.turn_id = m.turn_id)
            ORDER BY m.rowid DESC LIMIT 50
          `).all();
          for (const r of openRows) {
            const startedMs = toMs(r.started_at);
            if (startedMs < turnCutoff) continue;
            const sid = String(r.session_id);
            const prev = openTurns.get(sid);
            if (!prev || startedMs > prev.startedMs) {
              openTurns.set(sid, { cwd: String(r.directory || ''), startedMs });
            }
          }
        } catch { /* 旧版无 model_usage / turn_usage 表 */ }
        // 承载进程已不在的会话（被杀 / 崩溃残留）：台账永远停在「未结算」，不能据此判运行中
        for (const [sid, dead] of deadSessions(db, [...openTurns.keys()])) if (dead) openTurns.delete(sid);
      } catch { /* 只读失败安静降级 */ } finally {
        try { db?.close(); } catch { /* */ }
      }
    }

    // 2. 扫描 <cliRoot>/agents/<parentSessionId>/<agentId>/metadata.json
    const terminalChildren = new Set();
    const seenChildren = new Set();
    const agentsDir = path.join(cliRoot, 'agents');
    let parentDirs = [];
    try { parentDirs = fs.readdirSync(agentsDir, { withFileTypes: true }).filter((e) => e.isDirectory()); } catch { parentDirs = []; }
    for (const pd of parentDirs) {
      const pPath = path.join(agentsDir, pd.name);
      let agentDirs = [];
      try { agentDirs = fs.readdirSync(pPath, { withFileTypes: true }).filter((e) => e.isDirectory()); } catch { continue; }
      for (const ad of agentDirs) {
        const aPath = path.join(pPath, ad.name);
        const metaFile = path.join(aPath, 'metadata.json');
        const metaMtime = safeMtimeMs(metaFile);
        if (!metaMtime) continue;
        // 超过防僵尸窗口的旧元数据先看输出文件是否还在刷，若全静默则无需解析 JSON
        const outMtime = Math.max(safeMtimeMs(path.join(aPath, 'output.txt')), safeMtimeMs(path.join(aPath, 'task.output')));
        let meta;
        try {
          if (Math.max(metaMtime, outMtime) < cutoff && !childDbInfo.size) continue;
          meta = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
        } catch { continue; }
        const childId = String(meta?.childSessionId || '');
        const parentId = String(meta?.parentSessionId || pd.name || '');
        const status = String(meta?.status || '').toLowerCase();
        if (childId) seenChildren.add(childId);
        // 终态记录绝对优先（即便 db.sqlite 的 last_outcome 仍是 null，如磁盘 I/O 错误）
        if (status !== 'running' || TERMINAL_META_STATUS.has(status) || meta?.completedAt) {
          if (childId) terminalChildren.add(childId);
          continue;
        }
        const metaAt = Math.max(toMs(meta.updatedAt), toMs(meta.createdAt), metaMtime);
        const dbChild = childId ? childDbInfo.get(childId) : null;
        // 若 db.sqlite 在 metadata 之后记下了终态（completed/error/interrupted），不误报运行中
        if (dbChild?.last_outcome && dbChild.time_updated > metaAt + 2000) {
          if (childId) terminalChildren.add(childId);
          continue;
        }
        const freshAt = Math.max(
          metaAt,
          outMtime,
          safeMtimeMs(meta.outputFile),
          safeMtimeMs(meta.taskOutputFile),
          dbChild?.lastActivityMs || 0,
        );
        if (now - freshAt > staleMs) continue; // 僵尸残留（进程崩溃未落终态）
        const cwd = meta.workspaceRoot || meta.cwd || dbChild?.directory || '';
        upsertAgent(parentId, cwd, freshAt, true, 'subagent');
      }
    }

    // 3. 兜底：db.sqlite 中刚启动、尚未写 metadata.json（或输出目录在其他位置）的近期活跃子代理
    for (const [childId, info] of childDbInfo) {
      if (seenChildren.has(childId) || terminalChildren.has(childId)) continue;
      if (info.last_outcome !== null || !info.parent_id) continue;
      if (now - info.lastActivityMs > staleMs) continue;
      upsertAgent(info.parent_id, info.directory, info.lastActivityMs, true, 'subagent');
    }
    // 子代理与父会话同进程：父会话的进程已不在，metadata 停在 running 也是崩溃残留
    if (agents.size) {
      let db = null;
      try {
        db = new DatabaseSync(dbFile, { readOnly: true });
        for (const [sid, dead] of deadSessions(db, [...agents.keys()])) if (dead) agents.delete(sid);
      } catch { /* */ } finally { try { db?.close(); } catch { /* */ } }
    }
  }

  return { agents, openTurns };
}

// ---------------------------------------------------------------- 回合台账（运行中标记对账用，见 store.reconcileRunning）
// model_usage＝每次模型请求；turn_usage＝回合结算时才写的一行（completed / error / cancelled）。
// 正常跑完、被用户中断、出错都会结算；进程被杀、应用崩溃的回合永远没有这一行。

/** 回合开始时间允许比标记早一点：钩子先于回合启动写入，但回合的 started_at 可能取用户提交那一刻。 */
const TURN_START_SLACK_MS = 5000;
const MAIN_TURN_SOURCES = new Set(['main_turn', 'session_title']);
let ledgerCache = { sig: '', at: 0, out: null };

/**
 * 查 ZCode 台账：每条会话自 sinceMs 之后有没有开新回合、结算了没有、最近一次动静、承载进程还在不在。
 * 只读；缺表缺列一律当「不知道」，不影响旧版 ZCode。
 * @param {{ sid: string, sinceMs: number }[]} entries
 * @returns {Map<string, { found: boolean, deleted: boolean, settled: boolean, open: boolean, lastActivityMs: number, dead: boolean|null }>}
 *  settled＝sinceMs 之后有已结算的回合；open＝sinceMs 之后有没结算的回合；
 *  dead＝登记过的承载进程全都不在了（false＝还有活着的，null＝没登记过 / 查不了）。
 */
export function zcodeTurnLedger(entries, { maxAgeMs = 2000 } = {}) {
  const sig = entries.map((e) => `${e.sid}@${e.sinceMs}`).join('|');
  if (ledgerCache.out && ledgerCache.sig === sig && Date.now() - ledgerCache.at < maxAgeMs) return ledgerCache.out;
  const out = new Map();
  for (const e of entries) out.set(e.sid, { found: false, deleted: false, settled: false, open: false, lastActivityMs: 0, dead: null });
  const sids = [...new Set(entries.map((e) => String(e.sid || '')))].filter(Boolean);
  const sinceMin = Math.min(...entries.map((e) => Number(e.sinceMs) || 0)) - TURN_START_SLACK_MS;
  if (sids.length && DatabaseSync && Number.isFinite(sinceMin)) {
    const marks = sids.map(() => '?').join(',');
    const turns = new Map(); // sid → Map<turn_id, { start, settled }>
    const turnOf = (sid, id) => {
      let bySid = turns.get(sid);
      if (!bySid) turns.set(sid, bySid = new Map());
      let t = bySid.get(id);
      if (!t) bySid.set(id, t = { start: null, settled: false });
      return t;
    };
    for (const cliRoot of cliStorageRoots()) {
      const dbFile = path.join(cliRoot, 'db', 'db.sqlite');
      if (!fs.existsSync(dbFile)) continue;
      let db = null;
      try {
        db = new DatabaseSync(dbFile, { readOnly: true });
        try { db.exec('PRAGMA busy_timeout = 1000'); } catch { /* */ }
        const colsCache = new Map();
        const cols = (t) => {
          if (!colsCache.has(t)) {
            try { colsCache.set(t, db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name)); } catch { colsCache.set(t, []); }
          }
          return colsCache.get(t);
        };
        const pick = (t, names) => names.filter((n) => cols(t).includes(n)).map((n) => `, ${n}`).join('');
        for (const [sid, dead] of deadSessions(db, sids)) { const st = out.get(sid); if (st) st.dead = dead; }
        if (cols('session').length) {
          for (const r of db.prepare(`SELECT id${pick('session', ['time_updated', 'time_deleted'])} FROM session WHERE id IN (${marks})`).all(...sids)) {
            const st = out.get(String(r.id));
            if (!st) continue;
            st.found = true;
            if (r.time_deleted != null) st.deleted = true;
            st.lastActivityMs = Math.max(st.lastActivityMs, toMs(r.time_updated));
          }
        }
        if (cols('turn_usage').length) {
          for (const r of db.prepare(`SELECT session_id, turn_id${pick('turn_usage', ['started_at', 'completed_at', 'status'])} FROM turn_usage WHERE session_id IN (${marks})`).all(...sids)) {
            const st = out.get(String(r.session_id));
            if (!st) continue;
            st.found = true;
            const t = turnOf(String(r.session_id), String(r.turn_id));
            t.settled = String(r.status || '').toLowerCase() !== 'running';
            if (toMs(r.started_at)) t.start = toMs(r.started_at);
            st.lastActivityMs = Math.max(st.lastActivityMs, toMs(r.started_at), toMs(r.completed_at));
          }
        }
        for (const table of ['model_usage', 'tool_usage']) {
          if (!cols(table).length) continue;
          for (const r of db.prepare(`SELECT session_id, turn_id, started_at${pick(table, ['completed_at', 'query_source'])} FROM ${table} WHERE session_id IN (${marks}) AND started_at >= ?`).all(...sids, sinceMin)) {
            const st = out.get(String(r.session_id));
            if (!st) continue;
            st.found = true;
            const started = toMs(r.started_at);
            st.lastActivityMs = Math.max(st.lastActivityMs, started, toMs(r.completed_at));
            // 标题生成、上下文压缩等旁路请求不单独算回合
            if (table === 'tool_usage' || !r.turn_id || (r.query_source != null && !MAIN_TURN_SOURCES.has(String(r.query_source)))) continue;
            const t = turnOf(String(r.session_id), String(r.turn_id));
            if (!t.start || started < t.start) t.start = started;
          }
        }
      } catch { /* 只读失败安静降级 */ } finally {
        try { db?.close(); } catch { /* */ }
      }
    }
    for (const e of entries) {
      const st = out.get(e.sid);
      for (const t of (turns.get(e.sid)?.values() || [])) {
        if (t.start == null || t.start < e.sinceMs - TURN_START_SLACK_MS) continue;
        if (t.settled) st.settled = true; else st.open = true;
      }
    }
  }
  ledgerCache = { sig, at: Date.now(), out };
  return out;
}

/** 清除台账与活跃态缓存（测试用）。 */
export function clearZcodeLedgerCache() { ledgerCache = { sig: '', at: 0, out: null }; activeCache = { at: 0, out: null }; }

/** 未结算回合的静默窗口（超过即不再当作运行中）；运行中标记对账用同一个窗口。 */
export const OPEN_TURN_STALE_MS = DEFAULT_OPEN_TURN_STALE_MS;

/** ZCode「自动化」里标题含 keyword 的最新一条任务（只读；简报依赖自检用）。
 *  @returns {{ available: boolean, found?: {title, enabled, workspace_path, last_run?: {at, outcome}}, reason?: string }} */
export function findAutomation(keyword) {
  const file = freshestTasksDb();
  if (!fs.existsSync(file)) return { available: false, reason: 'tasks-index.sqlite 不存在' };
  if (!DatabaseSync) return { available: false, reason: '运行时无 node:sqlite' };
  let db;
  try {
    db = new DatabaseSync(file, { readOnly: true });
    try { db.exec('PRAGMA busy_timeout = 2000'); } catch { /* */ }
    const cols = new Set(db.prepare('PRAGMA table_info(automations)').all().map((c) => c.name));
    if (!cols.size) return { available: false, reason: '这个版本的 ZCode 没有自动化表' };
    const pick = (c, alias) => (cols.has(c) ? c : `NULL AS ${alias || c}`);
    const row = db.prepare(`SELECT automation_id, title, ${pick('enabled')}, ${pick('workspace_path')} FROM automations WHERE title LIKE ? ORDER BY ${cols.has('updated_at') ? 'updated_at' : 'rowid'} DESC LIMIT 1`).get(`%${keyword}%`);
    if (!row) return { available: true };
    let last = null;
    try {
      const r = db.prepare('SELECT scheduled_at, outcome FROM automation_runs WHERE automation_id=? ORDER BY scheduled_at DESC LIMIT 1').get(row.automation_id);
      if (r) last = { at: Number(r.scheduled_at) || 0, outcome: String(r.outcome || '') };
    } catch { /* 没有运行记录表 */ }
    return { available: true, found: { title: String(row.title || ''), enabled: row.enabled == null ? null : !!row.enabled, workspace_path: String(row.workspace_path || ''), last_run: last } };
  } catch (e) {
    return { available: false, reason: String(e?.message || e).slice(0, 120) };
  } finally {
    try { db?.close(); } catch { /* */ }
  }
}
