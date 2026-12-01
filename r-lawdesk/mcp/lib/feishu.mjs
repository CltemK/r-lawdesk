// 飞书 12368 短信渠道：读专门接收短信的飞书群，把法院送达短信交给法院管线。
//
// 凭证不复制：读短信转发机器人在用的 feishu_bot.json（app_id/app_secret/group_12368），路径存工作台设置 feishu.config_path。
// 只读不写：只调「换取凭证」和「获取会话历史消息」两个接口，不向飞书发任何消息、不改已读状态。
// 识别规则（2026-12-01 放宽）：内容含人民法院在线服务官网（zxfw.court.gov.cn）即认法院短信，不再要求「来源：12368」模板头——
// 转发机器人换模板、从别的渠道转发也不漏；短信正文/接收时间模板头在时照旧摘取，没有就整条当正文。

import fs from 'node:fs';

import { feishuSettings } from './store.mjs';

const API = 'https://open.feishu.cn/open-apis';

let tokenCache = null;

/** 读凭证文件（不校验内容，缺键由 resolve 报）。 */
export function readBotConfig(configPath) {
  return JSON.parse(fs.readFileSync(configPath, 'utf8'));
}

/**
 * 设置 → 有效凭证。两种来源，直接凭证优先：
 *   direct：设置里直接填的 feishu.app_id / app_secret（推荐，用户从开放平台复制粘贴）
 *   file：feishu.config_path 指向转发机器人在用的 feishu_bot.json（兼容既有部署）
 * 返回 {ok, off?, appId, appSecret, chatId, source: 'direct'|'file', error}。needChat=false 时（检测群列表用）不要求已填群 id。
 * off=true：停用，或凭证一项都没填——当作「不用飞书」，收取时静默跳过、设置页不算未就绪（不用飞书的人不该每次收取都看到报错）。
 */
export function resolveFeishu(settings, { readImpl = readBotConfig, needChat = true } = {}) {
  const f = settings?.feishu || settings || {}; // 两种形态都收：完整设置对象，或 feishuSettings() 那层本身
  if (f.enabled === false) return { ok: false, off: true, error: '已停用' };
  const appId = String(f.app_id || '').trim();
  const appSecret = String(f.app_secret || '').trim();
  const chatId = String(f.chat_id || '').trim();
  if (!appId && !appSecret && !f.config_path) return { ok: false, off: true, error: '未配置（不用飞书收短信可以不填）' };
  if (!f.config_path && !(appId && appSecret)) return { ok: false, error: appId ? '填了 App ID，还没填 App Secret' : '填了 App Secret，还没填 App ID' };
  if (appId && appSecret) {
    if (!/^cli_[a-z0-9]+$/i.test(appId)) return { ok: false, error: `App ID 看着不对（${appId}）：应是 cli_ 开头，在开放平台「凭证与基础信息」页复制` };
    if (!chatId && needChat) return { ok: false, error: '还没填群 id：点「检测群」自动填，或把群设置里看到的 oc_ 开头 id 粘进来' };
    return { ok: true, appId, appSecret, chatId, source: 'direct' };
  }
  if (f.config_path) {
    let bot;
    try { bot = readImpl(f.config_path); } catch (e) { return { ok: false, error: `凭证文件读不了（${f.config_path}）：${e.message}` }; }
    if (!bot?.app_id || !bot?.app_secret) return { ok: false, error: `凭证文件缺 app_id/app_secret（${f.config_path}）` };
    const cid = chatId || String(bot.group_12368 || '').trim();
    if (!cid && needChat) return { ok: false, error: '没配群 id（feishu.chat_id 或凭证文件里的 group_12368）' };
    return { ok: true, appId: bot.app_id, appSecret: bot.app_secret, chatId: cid, source: 'file' };
  }
  return { ok: false, error: '还没配凭证：在设置 → 收件里填 App ID 和 App Secret（飞书开放平台 → 凭证与基础信息页复制）' };
}

/** 机器人所在的群列表（群 id 检测用，不需要先填群 id）：[{chat_id, name}]。 */
export async function feishuChats(settings, { fetchImpl = globalThis.fetch } = {}) {
  const r = resolveFeishu(settings || feishuSettings(), { needChat: false });
  if (!r.ok) return { ok: false, chats: [], error: r.error };
  try {
    const token = await feishuToken(r, fetchImpl);
    const res = await fetchImpl(`${API}/im/v1/chats?page_size=20`, { headers: { Authorization: `Bearer ${token}` } });
    const j = await res.json();
    if (j.code !== 0) return { ok: false, chats: [], error: `拉群列表失败：code ${j.code} ${j.msg || ''}` };
    const chats = (j.data?.items || []).map((c) => ({ chat_id: c.chat_id, name: c.name || '' }));
    return { ok: true, chats, error: '' };
  } catch (e) {
    return { ok: false, chats: [], error: String(e?.message || e) };
  }
}

async function feishuToken({ appId, appSecret }, fetchImpl, { fresh = false } = {}) {
  // 缓存按 App ID + Secret 认：换了 Secret 不会继续用旧凭证；fresh＝「测试连接」时真换一次
  if (!fresh && tokenCache?.appId === appId && tokenCache.appSecret === appSecret && tokenCache.until > Date.now()) return tokenCache.token;
  const r = await fetchImpl(`${API}/auth/v3/tenant_access_token/internal`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    body: JSON.stringify({ app_id: appId, app_secret: appSecret }),
  });
  const j = await r.json();
  if (j.code !== 0 || !j.tenant_access_token) throw new Error(`飞书凭证换取失败：code ${j.code} ${j.msg || ''}`);
  tokenCache = { appId, appSecret, token: j.tenant_access_token, until: Date.now() + Math.min(j.expire || 7200, 1800) * 1000 - 60000 };
  return tokenCache.token;
}

/** 富文本（post）里抔回纯文本；其他类型（图片等）返回 ''。 */
export function messageText(item) {
  if (item.deleted) return '';
  let c;
  try { c = JSON.parse(item.body?.content || '{}'); } catch { return ''; }
  if (item.msg_type === 'text') return String(c.text || '');
  if (item.msg_type === 'post') {
    const post = c.post || {};
    const walk = (nodes) => (Array.isArray(nodes) ? nodes.flatMap((n) => (Array.isArray(n) ? walk(n) : n?.type === 'text' ? [String(n.text || '')] : n?.type === 'a' ? [String(n.href || '')] : walk(n?.content || []))) : []);
    return Object.values(post).map((p) => walk(p?.content || []).join('')).join('\n').trim();
  }
  return '';
}

const ZXFW_HOST = 'zxfw.court.gov.cn'; // 与 court.mjs 的 ZXFW_HOST 保持一致

/** 法院短信：内容含人民法院在线服务官网（zxfw.court.gov.cn）即认；→ {body, received}，其他消息返回 null。 */
export function courtSmsOf(text) {
  const t = String(text || '');
  if (!t.toLowerCase().includes(ZXFW_HOST)) return null;
  const m = /短信正文[：:]?\s*([\s\S]*?)(?:\n\s*接收时间[：:]|$)/.exec(t);
  const body = (m?.[1] || t).trim();
  const received = /接收时间[：:]\s*([0-9\-: ]{8,20})/.exec(t)?.[1]?.trim() || '';
  return { body, received };
}

/**
 * 拉群内最近窗口的消息，识别法院送达短信（含 zxfw 官网链接即认，见 courtSmsOf）。
 * 返回 {status:'ok'|'off'|'failed', items:[{message_id, create_time, text, court:{body,received}|null}], errors}。
 * fetchImpl 可注入（自检用假飞书）。
 */
export async function feishuFetch({ settings, cfg, minutes = 1440, now = Date.now(), fetchImpl = globalThis.fetch } = {}) {
  const errors = [];
  const r = resolveFeishu(settings || cfg || feishuSettings());
  if (r.off) return { status: 'off', items: [], errors: [] };
  if (!r.ok) return { status: 'failed', items: [], errors: [r.error] };
  if (typeof fetchImpl !== 'function') return { status: 'failed', items: [], errors: ['当前 Node 没有 fetch（需 18 及以上）'] };
  const token = await feishuToken(r, fetchImpl).catch((e) => { errors.push(String(e?.message || e)); return null; });
  if (!token) return { status: 'failed', items: [], errors };
  // 接口的 start_time/end_time 是秒级；返回的 create_time 是毫秒
  const until = Math.ceil(now / 1000) + 60;
  const since = Math.floor((now - minutes * 60000) / 1000);
  const items = [];
  let pageToken = '';
  for (let page = 0; page < 10; page++) {
    const qs = new URLSearchParams({
      container_id_type: 'chat', container_id: r.chatId,
      start_time: String(since), end_time: String(until),
      page_size: '50', sort_by: 'CreateTime', ...(pageToken ? { page_token: pageToken } : {}),
    });
    let j;
    try {
      const res = await fetchImpl(`${API}/im/v1/messages?${qs}`, { headers: { Authorization: `Bearer ${token}` } });
      j = await res.json();
    } catch (e) { errors.push(`飞书群消息拉取失败：${String(e?.message || e)}`); return { status: 'failed', items, errors }; }
    if (j.code !== 0) { errors.push(`飞书群消息拉取失败：code ${j.code} ${j.msg || ''}`); return { status: 'failed', items, errors }; }
    for (const it of j.data?.items || []) {
      const text = messageText(it);
      if (!text) continue;
      items.push({ message_id: it.message_id, create_time: Number(it.create_time) || 0, chat_id: it.chat_id || r.chatId, text, court: courtSmsOf(text) });
    }
    if (!j.data?.has_more || !j.data?.page_token) break;
    pageToken = j.data.page_token;
  }
  return { status: 'ok', items, errors };
}

/** 渠道自检：配置能否解析，并真连一次换凭证（不走缓存）。返回 {ok, off?, chatId?, source?, error?}。fetchImpl 可注入。 */
export async function feishuTest(settings, { fetchImpl = globalThis.fetch } = {}) {
  const r = resolveFeishu(settings || feishuSettings());
  if (!r.ok) return { ok: false, off: !!r.off, error: r.error };
  try {
    await feishuToken(r, fetchImpl, { fresh: true });
    return { ok: true, chatId: r.chatId, source: r.source };
  } catch (e) {
    return { ok: false, error: String(e?.message || e) };
  }
}
