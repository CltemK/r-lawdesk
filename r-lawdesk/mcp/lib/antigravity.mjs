// Antigravity（Gemini）对话索引：只读 ~/.gemini/antigravity/conversation_summaries.db。
// 事项里的活常有相当一部分在 Antigravity 里做（案件日志记得到），工作台原先只列 ZCode 会话，
// 这些事项看起来「没有会话」（2026-12-17 用户报：桥隧「零星物资采购议案」事项里看不到会话记录——那两轮全是 Antigravity 做的）。
// 对话归属不靠工作区（Antigravity 常开在上级目录，如「顾问」分类夹），靠正文里出现的项目 / 事项目录名。
// 只读打开；库不在、表不齐、运行时无 node:sqlite 时安静降级为「不可用」。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const agDir = () => process.env.LAWDESK_ANTIGRAVITY_DIR || path.join(os.homedir(), '.gemini', 'antigravity');
const DB_FILE = 'conversation_summaries.db';

// 驱动在模块加载时备好（与 zcode-sessions.mjs 同法）
let DatabaseSync = null;
try { DatabaseSync = (await import('node:sqlite')).DatabaseSync; } catch { /* 运行时无 node:sqlite */ }

const slashes = (s) => String(s || '').replace(/\\/g, '/');

/** 「2026-12-10 02:44:07.0140358+00:00」→ 毫秒；认不出返回 0。 */
function toMs(v) {
  if (typeof v === 'number' && Number.isFinite(v)) return v > 1e12 ? v : v * 1000;
  const s = String(v || '').trim();
  if (!s) return 0;
  // 纳秒级小数 Date.parse 不认：截到毫秒
  const t = Date.parse(s.replace(' ', 'T').replace(/(\.\d{3})\d+/, '$1'));
  return Number.isFinite(t) ? t : 0;
}

/** workspace_uris：JSON 数组，元素是百分号编码的 file:///d%3A/… → 还原成本机路径（正斜杠）。 */
function decodeWorkspaces(raw) {
  let arr;
  try { arr = JSON.parse(raw); } catch { return []; }
  if (!Array.isArray(arr)) return [];
  const out = [];
  for (const u of arr) {
    if (typeof u !== 'string' || !u) continue;
    let p = '';
    try { p = decodeURIComponent(u.replace(/^file:\/\/\/?/i, '')); } catch { continue; }
    if (p && !out.includes(p)) out.push(slashes(p));
  }
  return out;
}

// 事项目录名（YYMMDD_名称）：正文里出现哪个事项的目录名，这条对话就动过哪个事项
const ITEM_TOKEN = /\d{6}_[^/\\\s"'<>|:*?，。；、（）()《》【】]+/g;

let cache = { at: 0, out: null };

/** 清除缓存（测试用）。 */
export function clearAntigravityCache() { cache = { at: 0, out: null }; }

/**
 * 全部 Antigravity 主对话（子代理对话不算），最近更新在前。
 * @returns {{ available: boolean, reason?: string, list: Array<{ task_id: string, host: 'antigravity', title: string, preview: string,
 *   updated_at: number, steps: number, workspaces: string[], item_names: Set<string>, text: string }> }}
 */
export function antigravityConversations({ maxAgeMs = 30000 } = {}) {
  if (cache.out && Date.now() - cache.at < maxAgeMs) return cache.out;
  let out = { available: false, reason: '', list: [] };
  const file = path.join(agDir(), DB_FILE);
  if (!fs.existsSync(file)) out = { ...out, reason: 'Antigravity 对话索引不存在' };
  else if (!DatabaseSync) out = { ...out, reason: '运行时无 node:sqlite' };
  else {
    let db = null;
    try {
      db = new DatabaseSync(file, { readOnly: true });
      try { db.exec('PRAGMA busy_timeout = 1500'); } catch { /* */ }
      // 全文表（conversations_fts）只有对话的前若干步，够认出动了哪个事项；没有它就只认标题与预览
      const hasFts = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'conversations_fts'").get() !== undefined;
      const sql = `SELECT s.conversation_id, s.title, s.preview, s.step_count, s.last_modified_time, s.workspace_uris, s.parent_conversation_id${hasFts ? `,
          (SELECT group_concat(coalesce(f.user_body, '') || char(10) || coalesce(f.agent_body, ''), char(10)) FROM conversations_fts f WHERE f.conversation_id = s.conversation_id) AS body` : ", '' AS body"}
        FROM conversation_summaries s`;
      const list = [];
      for (const r of db.prepare(sql).all()) {
        if (r.parent_conversation_id) continue; // 子代理对话不单列
        const title = String(r.title || '').trim();
        const updated = toMs(r.last_modified_time);
        if (!title || !updated) continue;
        const text = slashes(`${title}\n${r.preview || ''}\n${r.body || ''}`);
        list.push({
          task_id: String(r.conversation_id),
          host: 'antigravity',
          title,
          preview: String(r.preview || ''),
          updated_at: updated,
          steps: Number(r.step_count) || 0,
          workspaces: decodeWorkspaces(r.workspace_uris),
          item_names: new Set([...text.matchAll(ITEM_TOKEN)].map((m) => m[0])),
          text,
        });
      }
      list.sort((a, b) => b.updated_at - a.updated_at);
      out = { available: true, list };
    } catch (e) {
      out = { ...out, reason: String(e?.message || e).slice(0, 120) };
    } finally {
      try { db?.close(); } catch { /* */ }
    }
  }
  cache = { at: Date.now(), out };
  return out;
}

/** 这条对话的产物文件夹（brain/<对话 id>），没有则返回空串。 */
export function antigravityBrainDir(conversationId) {
  const d = path.join(agDir(), 'brain', String(conversationId || ''));
  try { return fs.statSync(d).isDirectory() ? d : ''; } catch { return ''; }
}

const lower = (s) => slashes(s).replace(/\/+$/, '').toLowerCase();

/**
 * 这条对话归不归这个项目、归哪个事项。
 *  项目：工作区是项目根、它的上级或下级，且正文里出现了项目目录名（Antigravity 常开在「顾问」这类上级目录）；
 *        工作区与项目无关的（如默认工作区的日报）即便正文提到项目路径也不算。
 *  事项：正文里出现的事项目录名，与该事项现存目录对上的；对上多个就不归（留在项目级）。
 */
export function antigravityAttribution(conv, projectRoot, itemRels) {
  const root = lower(projectRoot);
  if (!root || !conv) return { project: false, item_rel: '' };
  const ws = (conv.workspaces || []).map(lower).filter(Boolean);
  const related = ws.some((w) => w === root || w.startsWith(`${root}/`) || root.startsWith(`${w}/`));
  if (!related) return { project: false, item_rel: '' };
  const name = path.basename(slashes(projectRoot).replace(/\/+$/, ''));
  if (!conv.text?.includes(name)) return { project: false, item_rel: '' };
  const hits = new Set();
  for (const rel of itemRels || []) {
    const folder = slashes(rel).split('/')[1];
    if (folder && conv.item_names?.has(folder)) hits.add(rel);
  }
  return { project: true, item_rel: hits.size === 1 ? [...hits][0] : '' };
}
