// 招投标雷达采集器公共工具：超时保护、离线降级、HTML/XML 轻量解析、标讯/中标自动分流。

import { parseBudget } from '../filter.mjs';

const AWARD_TITLE_RE = /(?:(?:中标|成交|候选人).{0,6}(?:公告|公示|结果)|入围(?:结果|名单|单位).{0,4}(?:公告|公示)|入围公示|结果(?:公告|公示))/;

export function isAwardAnnouncement(item) {
  if (item?.type === 'award' || item?.isAward === true) return true;
  return AWARD_TITLE_RE.test(String(item?.title || ''));
}

export function decodeHtmlEntities(str) {
  return String(str || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function extractProjectCode(text) {
  const s = String(text || '');
  const m = /(?:项目编号|招标编号|采购编号|编号)[：:\s]*([A-Za-z0-9][A-Za-z0-9\-_/]{4,32})/.exec(s);
  return m ? m[1].trim() : '';
}

export function normalizeRawItem(source, raw, index = 0) {
  const title = decodeHtmlEntities(raw.title || raw.name || raw.projectName || '');
  const summary = decodeHtmlEntities(raw.summary || raw.description || raw.content || '');
  const budgetText = String(raw.budget_text || raw.budgetText || (typeof raw.budget === 'string' ? raw.budget : '') || '').trim();
  const budget = typeof raw.budget === 'number' ? raw.budget : parseBudget(budgetText || summary);
  const projectCode = String(raw.project_code || raw.projectCode || raw.code || extractProjectCode(`${title} ${summary}`) || '').trim();
  const url = String(raw.url || raw.link || raw.href || '').trim();
  const sourceId = String(raw.source_id || raw.id || raw.guid || url || `${source}-${index}-${title.slice(0, 24)}`);

  const base = {
    source,
    source_id: sourceId,
    title,
    project_code: projectCode,
    purchaser: String(raw.purchaser || raw.buyer || raw.orgName || '').trim(),
    region: String(raw.region || raw.province || raw.area || '').trim(),
    procurement_method: String(raw.procurement_method || raw.procurementMethod || raw.zbfs || '').trim(),
    notice_type: String(raw.notice_type || raw.noticeType || raw.categoryname || '').trim(),
    budget,
    budget_text: budgetText,
    publish_date: String(raw.publish_date || raw.publishDate || raw.pubDate || raw.date || '').trim(),
    deadline: String(raw.deadline || raw.bidDeadline || raw.endDate || '').trim(),
    url,
    summary,
    raw,
  };

  if (isAwardAnnouncement(raw) || isAwardAnnouncement(base)) {
    const winAmountText = String(raw.win_amount_text || raw.winAmountText || budgetText || '').trim();
    return {
      kind: 'award',
      item: {
        source,
        source_id: sourceId,
        title,
        project_code: projectCode,
        purchaser: base.purchaser,
        winner: String(raw.winner || raw.winSupplier || '').trim(),
        win_amount: typeof raw.win_amount === 'number' ? raw.win_amount : parseBudget(winAmountText),
        win_amount_text: winAmountText,
        award_date: String(raw.award_date || raw.awardDate || base.publish_date || '').trim(),
        url,
        summary,
        raw,
      },
    };
  }
  return { kind: 'notice', item: base };
}

/**
 * 带超时与离线兜底的 fetch 包装，永远返回结构化结果而不抛未捕获异常。
 */
export async function fetchWithTimeout(url, { timeoutMs = 10000, headers = {}, method = 'GET', body, fetchImpl = globalThis.fetch } = {}) {
  if (typeof fetchImpl !== 'function') {
    return { ok: false, status: 0, text: '', error: 'fetch 不可用' };
  }
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(new Error(`请求超时（${timeoutMs}ms）`)), Math.max(100, Number(timeoutMs) || 10000));
  try {
    const res = await fetchImpl(url, {
      method,
      headers: {
        'user-agent': 'r-lawdesk-bid-radar/1.0',
        accept: 'application/json, application/xml, text/xml, text/html;q=0.9, */*;q=0.8',
        ...headers,
      },
      body,
      signal: ac.signal,
    });
    const text = await res.text();
    if (!res.ok) {
      return { ok: false, status: res.status, text, error: `HTTP ${res.status}` };
    }
    return { ok: true, status: res.status, text, contentType: res.headers?.get?.('content-type') || '' };
  } catch (err) {
    const msg = err?.name === 'AbortError' ? `请求超时（${timeoutMs}ms）` : String(err?.message || err);
    return { ok: false, status: 0, text: '', error: msg };
  } finally {
    clearTimeout(timer);
  }
}

/** 轻量解析 RSS 2.0 (<item>) 与 Atom (<entry>) XML。 */
export function parseRssOrAtom(xml) {
  const s = String(xml || '');
  const items = [];
  const tagValue = (block, tag) => {
    const m = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`, 'i').exec(block);
    return m ? decodeHtmlEntities(m[1]) : '';
  };
  const atomLink = (block) => {
    const m = /<link[^>]*href=["']([^"']+)["'][^>]*>/i.exec(block);
    return m ? m[1].trim() : tagValue(block, 'link');
  };

  const rssMatches = [...s.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi)];
  for (const m of rssMatches) {
    const b = m[1];
    items.push({
      title: tagValue(b, 'title'),
      url: tagValue(b, 'link'),
      source_id: tagValue(b, 'guid') || tagValue(b, 'link'),
      publish_date: tagValue(b, 'pubDate') || tagValue(b, 'dc:date'),
      summary: tagValue(b, 'description') || tagValue(b, 'content:encoded'),
      region: tagValue(b, 'region') || tagValue(b, 'category'),
      purchaser: tagValue(b, 'author') || tagValue(b, 'purchaser'),
    });
  }
  if (items.length) return items;

  const atomMatches = [...s.matchAll(/<entry\b[^>]*>([\s\S]*?)<\/entry>/gi)];
  for (const m of atomMatches) {
    const b = m[1];
    items.push({
      title: tagValue(b, 'title'),
      url: atomLink(b),
      source_id: tagValue(b, 'id') || atomLink(b),
      publish_date: tagValue(b, 'updated') || tagValue(b, 'published'),
      summary: tagValue(b, 'summary') || tagValue(b, 'content'),
    });
  }
  return items;
}

/** 从 JSON 响应体中提取列表数组（兼容多种常见字段命名）。 */
export function extractJsonList(text) {
  try {
    const parsed = JSON.parse(text);
    if (Array.isArray(parsed)) return parsed;
    for (const key of ['items', 'list', 'data', 'rows', 'records', 'result']) {
      if (Array.isArray(parsed?.[key])) return parsed[key];
      if (Array.isArray(parsed?.data?.[key])) return parsed.data[key];
    }
    return null;
  } catch {
    return null;
  }
}

/** 轻量解析标讯列表 HTML 中的 <a> 链接（用于站点返回静态列表页的兜底解析）。 */
export function parseHtmlLinks(html, baseUrl = '') {
  const items = [];
  const re = /<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = re.exec(String(html || ''))) !== null) {
    const title = decodeHtmlEntities(m[2]);
    if (title.length < 6) continue;
    let url = m[1].trim();
    if (baseUrl && url && !/^https?:\/\//i.test(url)) {
      try { url = new URL(url, baseUrl).toString(); } catch { /* 保持原样 */ }
    }
    items.push({ title, url });
  }
  return items;
}

export function partitionItems(source, rawList) {
  const notices = [];
  const awards = [];
  for (let i = 0; i < (rawList || []).length; i++) {
    const { kind, item } = normalizeRawItem(source, rawList[i], i);
    if (!item.title) continue;
    if (kind === 'award') awards.push(item);
    else notices.push(item);
  }
  return { notices, awards };
}
