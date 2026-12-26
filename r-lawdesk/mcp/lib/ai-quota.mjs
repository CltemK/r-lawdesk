// AI 订阅额度：查询各家 Coding Plan 的额度窗口 / 按量余额（首页「AI 额度」卡、会话统计条、ai_quota 工具共用）。
//
// 由 ai-quota-panel 雏形（Python 本地服务）移植：面板走 MCP 工具，服务端直接请求上游，不存在浏览器跨域问题，
// 也不再需要单独起一个本地服务。
//
// 账号与 Key 只存本机 <LAWDESK_HOME>/ai-quota.json，不进案件库、不回传面板（面板只拿到「已保存 + 尾号」）。
//
// 上游口径（2026-11-30 实测；参照 pigeon189/zcode-fox-widget 的 vendors.mjs / glm-plan-api.mjs）：
//   glm      GET https://open.bigmodel.cn/api/monitor/usage/quota/limit      Authorization: <key>（不带 Bearer）
//            data.limits[]：unit=3&number=5 → 5 小时窗口；unit=6&number=1 → 本周；percentage＝已用百分比；
//            老套餐形状是 item.TOKENS_LIMIT.{percentage,remaining,total}
//   kimi     GET https://api.kimi.com/coding/v1/usages                        Authorization: Bearer <key>
//            优先 usages.limit_5h / limit_7d（used_ratio 0–1、reset_time ISO）；否则回退旧形状
//            （usage/detail＝周窗口，limits[] 取 250–360 分钟那条＝5 小时窗口；数值可能是字符串）
//   deepseek GET https://api.deepseek.com/user/balance                       Authorization: Bearer <key>
//            balance_infos[0].total_balance（字符串金额）
//   minimax  GET https://api.minimaxi.com/v1/api/openplatform/coding_plan/remains  Authorization: Bearer <key>
//            model_remains[0].current_interval_remaining_percent / current_weekly_remaining_percent（剩余百分比）

import fs from 'node:fs';
import path from 'node:path';
import * as store from './store.mjs';
import { decryptSecretsBatch, encryptSecretsBatch } from './vault.mjs';

export const PROVIDERS = {
  glm: { label: 'GLM', name: '智谱 GLM Coding Plan', kind: 'plan', keyHint: '在 bigmodel.cn → API Keys 复制' },
  kimi: { label: 'Kimi', name: 'Kimi Coding', kind: 'plan', keyHint: 'sk-kimi- 开头的 Coding Key' },
  deepseek: { label: 'DeepSeek', name: 'DeepSeek 按量余额', kind: 'balance', keyHint: 'platform.deepseek.com → API keys' },
  minimax: { label: 'MiniMax', name: 'MiniMax Coding Plan', kind: 'plan', keyHint: 'platform.minimaxi.com → 接口密钥' },
};

const FETCH_TIMEOUT_MS = 10000;
const CACHE_TTL_MS = 10 * 60000; // 各家额度变化慢，10 分钟一查足够（用户 2026-11-30 定）

const FILE = () => path.join(store.HOME, 'ai-quota.json');

// ---------------------------------------------------------------- 配置

function rawAccounts() {
  const j = store.readJson(FILE(), null);
  const list = (Array.isArray(j?.accounts) ? j.accounts : [])
    .filter((a) => a && typeof a === 'object' && PROVIDERS[a.provider] && String(a.id || ''));
  const keys = decryptSecretsBatch(list.map((a) => String(a.key || '').trim()));
  return list.map((a, idx) => ({
    id: String(a.id || ''),
    label: String(a.label || '').slice(0, 40),
    provider: a.provider,
    key: String(keys[idx] || '').trim(),
    enabled: a.enabled !== false,
  }));
}

function writeAccounts(accounts) {
  fs.mkdirSync(store.HOME, { recursive: true });
  const encKeys = encryptSecretsBatch(accounts.map((a) => String(a.key || '').trim()));
  const protectedList = accounts.map((a, idx) => ({ ...a, key: encKeys[idx] || '' }));
  store.writeJsonAtomic(FILE(), { accounts: protectedList });
  try { fs.chmodSync(FILE(), 0o600); } catch { /* Windows 无权限位 */ }
  cache = { at: 0, payload: null };
}

/** Key 只回尾号：sk-…ab12。 */
function keyHint(key) {
  if (!key) return '';
  return key.length <= 8 ? '已保存' : `${key.slice(0, 3)}…${key.slice(-4)}`;
}

const newId = (provider) => `${provider}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;

/** 面板可见的账号清单（不含 Key 明文）。 */
export function quotaAccounts() {
  return rawAccounts().map(({ key, ...a }) => ({ ...a, key_set: !!key, key_hint: keyHint(key) }));
}

/**
 * 保存账号清单（整表替换，顺序即首页顺序）。每项：{ id?, label, provider, enabled, key?, clear_key? }
 * key 非空＝换新 Key；clear_key=true＝清掉；都没有＝保留原 Key（面板从不拿到明文，回存时不带 key）。
 */
export function saveQuotaAccounts(list) {
  if (!Array.isArray(list)) throw new store.UserError('accounts 必须是数组');
  if (list.length > 20) throw new store.UserError('账号最多 20 个');
  return store.withFileLock(FILE(), () => {
    const old = new Map(rawAccounts().map((a) => [a.id, a]));
    const seen = new Set();
    const out = [];
    for (const a of list) {
      if (!a || !PROVIDERS[a.provider]) throw new store.UserError(`不支持的服务商：${a?.provider}（可选 ${Object.keys(PROVIDERS).join(' / ')}）`);
      let id = String(a.id || '').trim();
      if (!id || seen.has(id)) id = newId(a.provider);
      seen.add(id);
      const prev = old.get(id);
      const key = a.clear_key ? '' : cleanKey(a.key) || (prev && prev.provider === a.provider ? prev.key : '');
      if (/\s/.test(key)) throw new store.UserError('Key 里不能有空格或换行，请重新复制');
      out.push({
        id,
        label: String(a.label || '').trim().slice(0, 40) || PROVIDERS[a.provider].label,
        provider: a.provider,
        key,
        enabled: a.enabled !== false,
      });
    }
    writeAccounts(out);
    return quotaAccounts();
  });
}

/**
 * 从 ai-quota-panel 雏形的 config.json 导入账号（只认四家服务商且带 Key 的；同 Key 不重复导入）。
 * 返回 { added, skipped, accounts }。
 */
export function importQuotaAccounts(file) {
  const p = String(file || '').trim().replace(/^"|"$/g, '');
  if (!p) throw new store.UserError('请填 config.json 的路径');
  if (path.basename(p).toLowerCase() !== 'config.json') throw new store.UserError('只能导入雏形的 config.json');
  let j;
  try { j = JSON.parse(fs.readFileSync(p, 'utf8')); } catch (e) { throw new store.UserError(`读不了 ${p}：${e.code === 'ENOENT' ? '文件不存在' : e.message}`); }
  const cur = rawAccounts();
  const keys = new Set(cur.map((a) => a.key).filter(Boolean));
  let added = 0;
  let skipped = 0;
  for (const a of Array.isArray(j?.accounts) ? j.accounts : []) {
    const key = cleanKey(a?.key);
    if (!PROVIDERS[a?.provider] || !key || keys.has(key)) { skipped++; continue; }
    keys.add(key);
    cur.push({ id: newId(a.provider), label: String(a.label || PROVIDERS[a.provider].label).slice(0, 40), provider: a.provider, key, enabled: a.enabled !== false });
    added++;
  }
  if (added) writeAccounts(cur);
  return { added, skipped, accounts: quotaAccounts() };
}

// ---------------------------------------------------------------- 解析（纯函数，selftest 直接喂样例）

/** 数值宽容转换：Kimi 实测数值是字符串（"40"）。 */
function num(v) {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))) return Number(v);
  return null;
}
const first = (o, keys) => { for (const k of keys) { const v = num(o?.[k]); if (v !== null) return v; } return null; };
const round1 = (x) => Math.round(x * 10) / 10;
const clampPct = (x) => Math.max(0, Math.min(100, x));

/** 重置时间统一成毫秒时间戳：GLM 给毫秒/秒数字，Kimi 给 ISO 字符串。 */
export function toMs(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = num(v);
  if (n !== null) return n > 1e12 ? n : n > 1e9 ? n * 1000 : null;
  const t = Date.parse(String(v));
  return Number.isFinite(t) ? t : null;
}

function windowLabel(unit, number) {
  if (unit === 3 && number) return `${number} 小时`;
  if (unit === 6 && number === 1) return '本周';
  if (unit === 6 && number) return `${number} 周`;
  if (unit === 5 && number === 1) return '本月';
  return `窗口 ${unit}×${number}`;
}

export function parseGlm(data) {
  const d = data?.data;
  if (!d || typeof d !== 'object') return null;
  const windows = [];
  for (const item of Array.isArray(d.limits) ? d.limits : []) {
    if (!item || typeof item !== 'object') continue;
    if (item.percentage === undefined || item.percentage === null) {
      const n = item.TOKENS_LIMIT;
      if (n && num(n.percentage) !== null) {
        windows.push({ label: String(item.name || '套餐').trim() || '套餐', percentUsed: clampPct(num(n.percentage)),
          remaining: num(n.remaining), total: num(n.total ?? n.limit), resetAt: toMs(n.nextResetTime ?? item.nextResetTime) });
      }
      continue;
    }
    if (num(item.percentage) === null) continue;
    // TIME_LIMIT＝联网搜索/读网页等 MCP 工具的调用次数（按月），是附属额度：照列，但不当作「最紧窗口」
    const aux = item.type === 'TIME_LIMIT';
    windows.push({ label: aux ? `工具·${windowLabel(item.unit, item.number)}` : windowLabel(item.unit, item.number),
      percentUsed: clampPct(num(item.percentage)), remaining: num(item.remaining), total: num(item.usage),
      resetAt: toMs(item.nextResetTime), ...(aux ? { aux: true } : {}) });
  }
  if (!windows.length) return null;
  return { plan: d.level ? String(d.level) : '', windows };
}

export function parseKimi(data) {
  if (!data || typeof data !== 'object') return null;
  const windows = [];
  const u = data.usages;
  if (u && typeof u === 'object') {
    for (const [field, label] of [['limit_5h', '5 小时'], ['limit_7d', '本周']]) {
      const row = u[field];
      const ratio = row && typeof row === 'object' ? num(row.used_ratio) : null;
      if (ratio === null) continue;
      windows.push({ label, percentUsed: clampPct(round1(ratio * 100)), resetAt: toMs(row.reset_time) });
    }
  }
  if (!windows.length) {
    const meter = (d, label) => {
      if (!d || typeof d !== 'object') return null;
      const used = first(d, ['used', 'usage', 'consumed']);
      const limit = first(d, ['limit', 'total', 'quota']);
      let remaining = first(d, ['remaining', 'left', 'remain']);
      if (remaining === null && used !== null && limit !== null) remaining = limit - used;
      if (remaining === null || !limit) return null;
      const reset = ['resetTime', 'reset_time', 'resetAt', 'nextResetTime'].map((k) => d[k]).find((v) => typeof v === 'string' && v);
      return { label, percentUsed: clampPct(round1(((limit - remaining) / limit) * 100)), remaining, total: limit, resetAt: toMs(reset) };
    };
    const five = (Array.isArray(data.limits) ? data.limits : []).find((row) => {
      const win = row?.window;
      const dur = num(win?.duration);
      if (dur === null) return false;
      const unit = String(win.timeUnit || win.unit || 'minute').toUpperCase();
      const mins = unit.includes('HOUR') ? dur * 60 : unit.includes('DAY') ? dur * 1440 : unit.includes('SECOND') ? dur / 60 : dur;
      return mins >= 250 && mins <= 360;
    });
    const m5 = five ? meter(five.detail || five, '5 小时') : null;
    if (m5) windows.push(m5);
    const weekly = meter(data.usage || data.detail, '本周');
    if (weekly) windows.push(weekly);
  }
  return windows.length ? { windows } : null;
}

export function parseDeepseek(data) {
  const info = Array.isArray(data?.balance_infos) ? data.balance_infos.find((x) => x && typeof x === 'object') : null;
  const total = num(info?.total_balance);
  if (total === null) return null;
  return { balance: { amount: total, currency: info.currency || 'CNY', granted: num(info.granted_balance), toppedUp: num(info.topped_up_balance) },
    available: data.is_available !== false };
}

export function parseMinimax(data) {
  const rows = data?.model_remains ?? data?.data?.model_remains;
  const r = Array.isArray(rows) ? rows.find((x) => x && typeof x === 'object') : null;
  if (!r) return null;
  const windows = [];
  for (const [field, label] of [['current_interval_remaining_percent', '5 小时'], ['current_weekly_remaining_percent', '本周']]) {
    const v = num(r[field]);
    if (v !== null) windows.push({ label, percentUsed: clampPct(round1(100 - v)) });
  }
  return windows.length ? { windows } : null;
}

// 每家可有多个候选地址，按顺序试：前一个 401/403/404 再试下一个（Key 属于哪套账号体系，用户自己往往说不清）。
//   kimi：Kimi 会员开的 Kimi Code Key（sk-kimi-）走 api.kimi.com；Moonshot 开放平台开的 Coding Plan 走 api.moonshot.cn。
//         两处都不认时，若 Key 不是 sk-kimi- 开头，多半是开放平台的按量 Key——退回查开放平台余额（国内 / 国际）。
//   glm：国内 bigmodel.cn 之外，再试国际站 api.z.ai（同一套接口）。
const bearer = (k) => `Bearer ${k}`;
const UPSTREAM = {
  glm: [
    { url: 'https://open.bigmodel.cn/api/monitor/usage/quota/limit', auth: (k) => k, parse: parseGlm },
    { url: 'https://api.z.ai/api/monitor/usage/quota/limit', auth: (k) => k, parse: parseGlm },
  ],
  kimi: [
    { url: 'https://api.kimi.com/coding/v1/usages', auth: bearer, parse: parseKimi },
    { url: 'https://api.moonshot.cn/coding/v1/usages', auth: bearer, parse: parseKimi },
    { url: 'https://api.moonshot.cn/v1/users/me/balance', auth: bearer, parse: (d) => parseMoonshotBalance(d, 'CNY'), when: (k) => !k.startsWith('sk-kimi-') },
    { url: 'https://api.moonshot.ai/v1/users/me/balance', auth: bearer, parse: (d) => parseMoonshotBalance(d, 'USD'), when: (k) => !k.startsWith('sk-kimi-') },
  ],
  deepseek: [{ url: 'https://api.deepseek.com/user/balance', auth: bearer, parse: parseDeepseek }],
  minimax: [{ url: 'https://api.minimaxi.com/v1/api/openplatform/coding_plan/remains', auth: bearer, parse: parseMinimax }],
};

/** Moonshot 开放平台余额：{ code:0, data:{ available_balance, voucher_balance, cash_balance } }。 */
export function parseMoonshotBalance(data, currency = 'CNY') {
  const d = data?.data;
  const amount = num(d?.available_balance);
  if (amount === null) return null;
  return { balance: { amount, currency, granted: num(d.voucher_balance), toppedUp: num(d.cash_balance) }, available: amount > 0, note: '开放平台余额（这把 Key 不是 Kimi Code 订阅 Key）' };
}

/** 粘贴时常带进来的杂质：引号、「Bearer 」前缀、零宽字符与全角空格。 */
export function cleanKey(raw) {
  return String(raw || '')
    .replace(/[​-‍﻿ 　]/g, '')
    .trim()
    .replace(/^["'“”‘’]+|["'“”‘’]+$/g, '')
    .replace(/^bearer\s+/i, '')
    .trim();
}

/** 上游报错里的可读信息（Kimi/Moonshot：error.message；GLM：msg；其他：message）。 */
async function upstreamMessage(r) {
  try {
    const t = await r.text();
    try {
      const j = JSON.parse(t);
      return String(j?.error?.message || j?.msg || j?.message || j?.base_resp?.status_msg || '').slice(0, 80);
    } catch { return t.replace(/\s+/g, ' ').slice(0, 80); }
  } catch { return ''; }
}

const hostOf = (u) => new URL(u).host;

// ---------------------------------------------------------------- 查询

/** 查一个账号；任何失败都不抛，回 { ok:false, error }。fetchImpl 供自检注入。 */
export async function queryAccount(acc, fetchImpl = globalThis.fetch) {
  const key = cleanKey(acc.key);
  if (!key) return { ok: false, error: '未填 Key' };
  const ups = (UPSTREAM[acc.provider] || []).filter((u) => !u.when || u.when(key));
  if (!ups.length) return { ok: false, error: `不支持的服务商 ${acc.provider}` };
  if (typeof fetchImpl !== 'function') return { ok: false, error: '运行时没有 fetch（Node 需 18 以上）' };
  const denied = []; // 各地址的鉴权失败，全部失败时一起报出来
  let lastErr = '';
  for (const up of ups) {
    try {
      const r = await fetchImpl(up.url, {
        headers: { Authorization: up.auth(key), Accept: 'application/json', 'Content-Type': 'application/json', 'User-Agent': 'r-lawdesk-quota/1.0' },
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
      if (r.status === 401 || r.status === 403 || r.status === 404) {
        const m = await upstreamMessage(r);
        denied.push(`${hostOf(up.url)} ${r.status}${m ? ` ${m}` : ''}`);
        continue;
      }
      if (!r.ok) { lastErr = `${hostOf(up.url)} 返回 HTTP ${r.status}`; continue; }
      const data = await r.json();
      // GLM 鉴权失败时 HTTP 仍是 200，靠 success/code 判断
      if (acc.provider === 'glm' && data && (data.success === false || (data.code !== undefined && ![0, 200].includes(data.code)))) {
        denied.push(`${hostOf(up.url)} ${String(data.msg || data.code || '鉴权失败').slice(0, 60)}`);
        continue;
      }
      const parsed = up.parse(data);
      if (parsed) return { ok: true, ...parsed, endpoint: hostOf(up.url) };
      lastErr = acc.provider === 'deepseek' ? '解析不出余额' : '解析不出额度窗口（可能没订阅 Coding Plan）';
    } catch (e) {
      lastErr = e?.name === 'TimeoutError' || e?.name === 'AbortError' ? '请求超时' : String(e?.cause?.code || e?.message || e).slice(0, 100);
    }
  }
  if (lastErr) return { ok: false, error: lastErr };
  const hint = acc.provider === 'kimi' && !key.startsWith('sk-kimi-')
    ? '；Kimi Code 订阅的 Key 以 sk-kimi- 开头，在 kimi.com 会员页 Kimi Code 处生成'
    : acc.provider === 'kimi' ? '；确认 Kimi Code 订阅仍有效，或在会员页重新生成 Key' : '';
  return { ok: false, error: `Key 无效或已过期（${denied.join('；')}）${hint}` };
}

let cache = { at: 0, payload: null };
let inflight = null;

/** 汇总全部启用账号。maxAgeMs 内复用缓存（默认 10 分钟）；force 跳过缓存；并发调用合并成一次。 */
export async function quotaAll({ force = false, maxAgeMs = CACHE_TTL_MS, fetchImpl } = {}) {
  if (!force && cache.payload && Date.now() - cache.at < maxAgeMs) return cache.payload;
  if (inflight) return inflight;
  inflight = (async () => {
    const accounts = rawAccounts().filter((a) => a.enabled);
    const results = await Promise.all(accounts.map(async (a) => ({
      id: a.id, label: a.label, provider: a.provider, provider_label: PROVIDERS[a.provider].label,
      ...(await queryAccount(a, fetchImpl)),
    })));
    const payload = { accounts: results, configured: rawAccounts().length, fetched_at: Date.now() };
    cache = { at: Date.now(), payload };
    return payload;
  })();
  try { return await inflight; } finally { inflight = null; }
}

/** 只读缓存（不发请求）；会话统计条用，避免每次轮询都打上游。 */
export const quotaCached = () => cache.payload;

/** 账号最紧的一格：套餐取「剩余最少」的窗口，余额类取金额。 */
export function tightest(acc) {
  if (!acc?.ok) return null;
  if (acc.balance) return { kind: 'balance', amount: acc.balance.amount, currency: acc.balance.currency };
  const main = (acc.windows || []).filter((w) => !w.aux);
  const w = (main.length ? main : acc.windows || []).slice().sort((a, b) => b.percentUsed - a.percentUsed)[0];
  return w ? { kind: 'plan', label: w.label, left: round1(100 - w.percentUsed), resetAt: w.resetAt ?? null } : null;
}

/** ZCode 模型 → 服务商（会话统计条按当前模型挑对应账号）。 */
export function providerOfModel(providerId = '', modelId = '') {
  const s = `${providerId} ${modelId}`.toLowerCase();
  if (/glm|zhipu|bigmodel|z-?ai\b/.test(s)) return 'glm';
  if (/kimi|moonshot/.test(s)) return 'kimi';
  if (/deepseek/.test(s)) return 'deepseek';
  if (/minimax|abab/.test(s)) return 'minimax';
  return '';
}

const money = (b) => `${b.currency === 'USD' ? '$' : '¥'}${b.amount.toFixed(2)}`;
function resetText(ms) {
  if (!ms) return '';
  const left = ms - Date.now();
  if (left <= 0) return '即将重置';
  const h = Math.floor(left / 3600000);
  const m = Math.round((left % 3600000) / 60000);
  return h >= 48 ? `${Math.round(h / 24)} 天后重置` : h ? `${h} 小时 ${m} 分后重置` : `${m} 分钟后重置`;
}

/** 给对话里的 AI 看的一段文字。 */
export function quotaText(p) {
  if (!p.configured) return '还没有配置任何 AI 订阅账号。请在工作台 设置 → AI 额度 里添加（GLM / Kimi / DeepSeek / MiniMax），Key 只存本机。';
  if (!p.accounts.length) return '配置的账号都已停用。';
  return p.accounts.map((a) => {
    const head = `${a.label}（${PROVIDERS[a.provider]?.name || a.provider}）`;
    if (!a.ok) return `${head}：查询失败——${a.error}`;
    if (a.balance) return `${head}：余额 ${money(a.balance)}${a.available === false ? '（余额不足，已不可用）' : ''}`;
    return `${head}：${a.windows.map((w) => `${w.label}已用 ${w.percentUsed}%、剩 ${round1(100 - w.percentUsed)}%${w.resetAt ? `（${resetText(w.resetAt)}）` : ''}`).join('；')}`;
  }).join('\n');
}
