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

/** ZCode 任务索引库路径（取最新的那个；无头会话要与桌面端用同一数据目录）。 */
export const tasksDbFile = () => freshestTasksDb();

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
