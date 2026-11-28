// 新版本检查（2026-11-26）：到 GitHub 查发布仓库的最新版本号，比当前版本新就在面板提示。
//
// - 发布仓库写在插件 package.json 的 lawdesk.updateRepo（"owner/name"）；为空＝不检查（私有自用版默认为空，
//   导出公开版时填公开库）。环境变量 LAWDESK_UPDATE_REPO 可临时覆盖（测试用；设为空串＝关闭）。
// - 先查 Releases 的 latest（带更新说明与发布页链接；草稿与预发布不算），没有 Release 再退到 Tags 里最大的版本号。
// - 只发一个不带任何身份或案件信息的 GET；结果缓存在 <HOME>/update.json：成功 12 小时内不再查，失败 1 小时后再试。
// - 面板取数（board_data）只读缓存、过期才在后台补查，不阻塞；网络不通时安静失败。
// - 用户可在设置「关于」里关掉（config.json 的 check_update=false）。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { HOME, readJson, writeJsonAtomic, getConfig } from './store.mjs';

const OK_TTL = 12 * 3600 * 1000;
const ERR_TTL = 3600 * 1000;
const TIMEOUT = 6000;
const CACHE_FILE = () => path.join(HOME, 'update.json');
// 自检用：把 GitHub API 换成本机假服务
const API = () => (process.env.LAWDESK_UPDATE_API || 'https://api.github.com').replace(/\/+$/, '');

let inflight = null;

export function updateRepo() {
  const env = process.env.LAWDESK_UPDATE_REPO;
  if (env !== undefined) return valid(env) ? env.trim() : '';
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'package.json'), 'utf8'));
    const r = pkg?.lawdesk?.updateRepo || '';
    return valid(r) ? r.trim() : '';
  } catch { return ''; }
}
const valid = (r) => /^[\w.-]+\/[\w.-]+$/.test(String(r || '').trim());

/** 'v1.2.10' → [1,2,10]；不是三段数字（含预发布后缀）返回 null。loose＝允许预发布后缀（只给「当前版本」用）。 */
export function parseVersion(v, { loose = false } = {}) {
  const m = (loose ? /^v?(\d+)\.(\d+)\.(\d+)(-[\w.]+)?$/ : /^v?(\d+)\.(\d+)\.(\d+)$/).exec(String(v || '').trim());
  return m ? m.slice(1, 4).map(Number) : null;
}
/** a（发布仓库的正式版）比 b（当前装的，可以是 1.2.0-dev.1 这类开发版）新？同号时开发版算旧（1.2.0 正式版 > 1.2.0-dev.1）。 */
export function newer(a, b) {
  const x = parseVersion(a); const y = parseVersion(b, { loose: true });
  if (!x || !y) return false;
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return /-/.test(String(b));
}

async function getJson(url) {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), TIMEOUT);
  try {
    const r = await fetch(url, { signal: ac.signal, headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'lawdesk-update-check' } });
    if (r.status === 404) return null;
    if (!r.ok) throw new Error(`GitHub 返回 ${r.status}${r.status === 403 ? '（访问频率受限，稍后再试）' : ''}`);
    return await r.json();
  } finally { clearTimeout(t); }
}

/** 查一次 GitHub（不读缓存）。返回 { latest, url, notes, published_at, source }，查不到版本时 latest 为 ''。 */
async function fetchLatest(repo) {
  const rel = await getJson(`${API()}/repos/${repo}/releases/latest`);
  if (rel && parseVersion(rel.tag_name)) {
    return {
      latest: rel.tag_name.replace(/^v/, ''), url: rel.html_url || `https://github.com/${repo}/releases`,
      name: rel.name || '', notes: String(rel.body || '').slice(0, 4000), published_at: rel.published_at || '', source: 'release',
    };
  }
  const tags = await getJson(`${API()}/repos/${repo}/tags?per_page=100`);
  let best = '';
  for (const t of Array.isArray(tags) ? tags : []) if (parseVersion(t.name) && (!best || newer(t.name, best))) best = t.name;
  return best
    ? { latest: best.replace(/^v/, ''), url: `https://github.com/${repo}/releases/tag/${best}`, name: '', notes: '', published_at: '', source: 'tag' }
    : { latest: '', url: `https://github.com/${repo}`, name: '', notes: '', published_at: '', source: 'none' };
}

function view(current, repo, cache, enabled) {
  const base = { current, repo, enabled, checking: !!inflight };
  if (!repo) return { ...base, status: 'off-build' };
  if (!enabled) return { ...base, status: 'off' };
  if (!cache || cache.repo !== repo) return { ...base, status: 'unknown' };
  const info = { checked_at: cache.checked_at, error: cache.error || '', latest: cache.latest || '', url: cache.url || '', name: cache.name || '', notes: cache.notes || '', published_at: cache.published_at || '', source: cache.source || '' };
  if (cache.error && !cache.latest) return { ...base, ...info, status: 'error' };
  return { ...base, ...info, status: cache.latest && newer(cache.latest, current) ? 'available' : 'latest' };
}

function stale(cache, repo) {
  if (!cache || cache.repo !== repo || !cache.checked_at) return true;
  const age = Date.now() - Date.parse(cache.checked_at);
  return !(age >= 0 && age < (cache.error ? ERR_TTL : OK_TTL));
}

/** 立即查一次并写缓存（并发调用合并成一次）。失败时保留上次查到的版本，只记错误。 */
export function refreshUpdate(current) {
  const repo = updateRepo();
  if (!repo) return Promise.resolve(view(current, repo, null, true));
  if (!inflight) {
    inflight = (async () => {
      const prev = readJson(CACHE_FILE(), null);
      let next;
      try {
        next = { repo, checked_at: new Date().toISOString(), ...(await fetchLatest(repo)) };
      } catch (e) {
        const msg = e?.name === 'AbortError' ? '连接 GitHub 超时' : String(e?.message || e);
        next = { ...(prev?.repo === repo ? prev : {}), repo, checked_at: new Date().toISOString(), error: msg };
      }
      try { fs.mkdirSync(HOME, { recursive: true }); writeJsonAtomic(CACHE_FILE(), next); } catch { /* 写不了缓存不影响结果 */ }
      return next;
    })().finally(() => { inflight = null; });
  }
  return inflight.then(() => updateState(current, { background: false }));
}

/** 面板用：同步读缓存；过期且允许检查时在后台补查（下次取数即可看到）。 */
export function updateState(current, { background = true } = {}) {
  const repo = updateRepo();
  const enabled = getConfig().check_update !== false;
  const cache = readJson(CACHE_FILE(), null);
  if (background && repo && enabled && !inflight && stale(cache, repo)) refreshUpdate(current).catch(() => {});
  return view(current, repo, cache, enabled);
}

/** 给 AI 看的一句话。 */
export function updateText(u) {
  switch (u.status) {
    case 'off-build': return `当前版本 ${u.current}。本版本未配置发布仓库，不检查更新。`;
    case 'off': return `当前版本 ${u.current}。已在设置里关闭新版本检查。`;
    case 'unknown': return `当前版本 ${u.current}。尚未查到发布仓库 ${u.repo} 的版本信息。`;
    case 'error': return `当前版本 ${u.current}。检查更新失败：${u.error}（发布仓库 ${u.repo}）。`;
    case 'available': return `有新版本 ${u.latest}（当前 ${u.current}）。更新说明与下载：${u.url}\n升级方法：把新版放到原安装目录（git pull，或下载新版压缩包解压覆盖），重跑安装脚本 install.ps1 / install.sh，然后完全退出 ZCode 再打开。${u.notes ? `\n\n更新说明：\n${u.notes.slice(0, 1500)}` : ''}`;
    default: return `当前版本 ${u.current} 已是最新（发布仓库 ${u.repo}，检查于 ${u.checked_at}）。`;
  }
}
