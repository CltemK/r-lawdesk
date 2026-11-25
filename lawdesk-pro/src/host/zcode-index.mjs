// 只读 ZCode 自己的任务索引库（<数据目录>/.zcode/v2/tasks-index.sqlite），拿「侧栏项目 → 文件夹」与各文件夹最近的会话。
//
// 为什么需要：ZCode 侧栏的项目行 section[data-project-id] 本身不带路径；只有展开后挂载的会话行
// （data-task-item-key="<路径>:<会话id>"）才看得出路径。项目折叠或还没有会话时，注入脚本就认不出它，
// 以前会误判为「没在 ZCode 打开过」而反复发 zcode://workspace/open 深链，ZCode 每次都弹「是否打开此文件夹」。
// 这里按 project_id 直接查 projects / project_roots 表（表结构参照 duanluan/zcode-pro taskIndex.mjs 的逆向结果）。
//
// 驱动：node:sqlite（ZCode 自带的 Node 24 运行时与 Node ≥22.13 内置）；没有时返回 available=false，注入端降级为按名称匹配。
// 只读打开，不写 ZCode 的库。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// 数据目录解析（2026-11-08 真机踩坑：ZCode 的真实数据目录配在它自己的 setting.json「dataBaseDir」里，
// 不走环境变量——注入器子进程拿不到，会误读 %USERPROFILE%\.zcode 的旧库，表现=会话列表全空、
// 点项目被当成「没打开过」。候选顺序：显式覆盖 → 环境变量 → setting.json dataBaseDir → 默认家目录；
// zcodeProjects 里再按「tasks 库谁新用谁」取最新兜底，双保险。）
function readDataBaseDirFromSetting() {
  try {
    const s = JSON.parse(fs.readFileSync(path.join(os.homedir(), '.zcode', 'v2', 'setting.json'), 'utf8'));
    const d = String(s?.dataBaseDir || '').trim();
    return d || null;
  } catch { return null; }
}
export function zcodeDataCandidates() {
  const out = [];
  const push = (dir) => { if (dir && !out.includes(dir)) out.push(path.resolve(dir)); };
  if (process.env.LAWDESK_ZCODE_DATA_DIR) push(process.env.LAWDESK_ZCODE_DATA_DIR); // 直接给到 .zcode 目录
  if ((process.env.ZCODE_DATA_BASE_DIR || '').trim()) push(path.join(process.env.ZCODE_DATA_BASE_DIR, '.zcode'));
  const fromSetting = readDataBaseDirFromSetting();
  if (fromSetting) push(path.join(fromSetting, '.zcode'));
  push(path.join(os.homedir(), '.zcode'));
  return out;
}
/** 环境变量显式给的目录（测试/自定义部署用）必须绝对优先；新鲜度只在自动发现的候选里比较。 */
export function zcodeDataEnvCandidates() {
  const out = [];
  const push = (dir) => { if (dir && !out.includes(dir)) out.push(path.resolve(dir)); };
  if (process.env.LAWDESK_ZCODE_DATA_DIR) push(process.env.LAWDESK_ZCODE_DATA_DIR);
  if ((process.env.ZCODE_DATA_BASE_DIR || '').trim()) push(path.join(process.env.ZCODE_DATA_BASE_DIR, '.zcode'));
  return out;
}
export function zcodeDataRoot() {
  return zcodeDataCandidates()[0];
}

let driver;
async function loadDriver() {
  if (driver !== undefined) return driver;
  try {
    const { DatabaseSync } = await import('node:sqlite');
    driver = DatabaseSync;
  } catch {
    driver = null;
  }
  return driver;
}

let cache = { at: 0, data: null };

/** { available, projects: [{ id, name, roots: [path], latest: {task_id, title, updated_at} | null }], reason? } */
export async function zcodeProjects({ maxAgeMs = 2500 } = {}) {
  if (cache.data && Date.now() - cache.at < maxAgeMs) return cache.data;
  let data;
  const DatabaseSync = await loadDriver();
  // 显式环境变量优先；否则自动发现的候选（setting.json dataBaseDir / 家目录）里挑 tasks 库最新的
  let file = '';
  if (DatabaseSync) {
    const groups = [zcodeDataEnvCandidates(), zcodeDataCandidates().slice(zcodeDataEnvCandidates().length)];
    for (const group of groups) {
      let bestAt = -1;
      for (const dir of group) {
        const f = path.join(dir, 'v2', 'tasks-index.sqlite');
        if (!fs.existsSync(f)) continue;
        let at = -1;
        let probe;
        try {
          probe = new DatabaseSync(f, { readOnly: true });
          at = Number(probe.prepare('SELECT MAX(updated_at) m FROM tasks').get()?.m) || 0;
        } catch { at = -1; }
        try { probe?.close(); } catch { /* */ }
        if (at > bestAt) { bestAt = at; file = f; }
      }
      if (file) break; // 显式组里有库就不再看自动发现的
    }
  }
  if (!file) file = path.join(zcodeDataRoot(), 'v2', 'tasks-index.sqlite');
  if (!fs.existsSync(file)) data = { available: false, reason: `找不到 ${file}`, projects: [] };
  else if (!DatabaseSync) data = { available: false, reason: '运行时没有 node:sqlite', projects: [] };
  else {
    let db;
    try {
      db = new DatabaseSync(file, { readOnly: true });
      try { db.exec('PRAGMA busy_timeout = 2000'); } catch { /* */ }
      const norm = (p) => {
        // 只对 Windows 盘符路径小写化（与插件版 zcode-sessions 一致）：Linux/macOS 大小写敏感，
        // 无差别 toLowerCase 会把两个不同目录并成一个（2026-11-10 审计 R8）
        let s = String(p || '').replace(/[\\/]+/g, '/').replace(/\/+$/, '');
        if (/^\/?[a-z]:/i.test(s)) s = s.toLowerCase();
        return s;
      };
      // 各工作区的会话（任务）：点项目时直接进最近那条对话；案件行展开可见最近几条、可切换/新建
      const sessionsByRoot = new Map();
      const rawByNorm = new Map();
      // 空壳任务（无标题/updated_at=0 的占位行）靠 title/updated_at 过滤；不看 task_status——
      // 运行中会话的 task_status 仍是 NULL，按状态过滤会吞掉已命名的活动会话（2026-11-10 审计 A8）
      for (const t of db.prepare("SELECT task_id, workspace_path, updated_at, title FROM tasks WHERE deleted = 0 AND archived = 0 AND updated_at > 0 AND title != '' ORDER BY updated_at DESC LIMIT 5000").all()) {
        const k = norm(t.workspace_path);
        if (!rawByNorm.has(k)) rawByNorm.set(k, String(t.workspace_path || ''));
        const list = sessionsByRoot.get(k) || [];
        if (list.length < 8) list.push({ task_id: String(t.task_id), title: String(t.title || ''), updated_at: Number(t.updated_at) || 0 });
        sessionsByRoot.set(k, list);
      }
      const latestByRoot = new Map([...sessionsByRoot.entries()].map(([k, l]) => [k, l[0] ?? null]));
      let rows = null;
      try {
        rows = db.prepare(`SELECT p.project_id AS pid, p.name AS name, r.root_path AS root, r.is_primary AS prim
          FROM projects p JOIN project_roots r ON r.project_id = p.project_id
          WHERE p.deleted = 0 AND (p.host_id = 'local' OR p.host_id IS NULL)`).all();
      } catch {
        rows = null; // 此版 ZCode（0.17.x）没有 projects/project_roots 表
      }
      if (rows) {
        const byId = new Map();
        for (const r of rows) {
          const id = String(r.pid || '');
          if (!byId.has(id)) byId.set(id, { id, name: String(r.name || ''), roots: [], latest: null });
          const pr = byId.get(id);
          if (Number(r.prim) === 1) pr.roots.unshift(String(r.root || '')); else pr.roots.push(String(r.root || ''));
        }
        for (const pr of byId.values()) {
          for (const root of pr.roots) {
            const k = norm(root);
            const l = latestByRoot.get(k);
            if (l && (!pr.latest || l.updated_at > pr.latest.updated_at)) pr.latest = l;
            if (!pr.sessions) pr.sessions = [];
            pr.sessions.push(...(sessionsByRoot.get(k) || []));
          }
          if (pr.sessions) {
            // 多根去重后按时间倒序，最多 8 条
            const seen = new Set();
            pr.sessions = pr.sessions.filter((s) => (seen.has(s.task_id) ? false : seen.add(s.task_id)))
              .sort((a, b) => b.updated_at - a.updated_at).slice(0, 8);
          } else pr.sessions = [];
        }
        data = { available: true, projects: [...byId.values()] };
      } else {
        // 兜底索引：按 tasks.workspace_path 一路建（id 留空，注入端按 roots 匹配；
        // 0 会话的文件夹不在 tasks 里 → 视为「索引没见过」，注入端仍可按侧栏名称找到并切过去）
        const projects = [...latestByRoot.entries()].map(([k, latest]) => ({ id: '', name: '', roots: [rawByNorm.get(k) || k], latest, sessions: sessionsByRoot.get(k) || [] }));
        data = { available: true, projects, note: '此版 ZCode 无 projects 表，按 tasks.workspace_path 建索引' };
      }
    } catch (e) {
      data = { available: false, reason: `读取失败：${String(e?.message || e).slice(0, 120)}`, projects: [] };
    } finally {
      try { db?.close(); } catch { /* */ }
    }
  }
  cache = { at: Date.now(), data };
  return data;
}
