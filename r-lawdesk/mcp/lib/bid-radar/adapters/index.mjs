// 招投标雷达采集适配器注册表（精简版：仅保留 AlphaLawyer 法律招标 与 东风汽车非招标采购）。

import { alphalawyerAdapter } from './alphalawyer.mjs';
import { DEFAULT_LEGAL_KEYWORDS, dfmcAdapter } from './dfmc.mjs';

const registry = new Map([
  [dfmcAdapter.id, dfmcAdapter],
  [alphalawyerAdapter.id, alphalawyerAdapter],
]);

export const ADAPTERS = registry;
export const DEFAULT_SOURCES = ['dfmc', 'alphalawyer'];

export function getAdapter(id) {
  return registry.get(String(id || '')) || null;
}

export function listAdapters() {
  return [...registry.values()].map((a) => ({
    id: a.id,
    name: a.name,
    pageUrl: a.pageUrl || '',
    defaultEndpoint: a.defaultEndpoint || '',
  }));
}

export function registerAdapter(adapter) {
  if (!adapter || !adapter.id || typeof adapter.fetch !== 'function') {
    throw new Error('无效的适配器：必须包含 id 与 fetch()');
  }
  registry.set(adapter.id, adapter);
}

/**
 * 并行从指定适配器列表拉取原始标讯与中标公告（单源失败不影响其他源）。
 */
export async function fetchFromAdapters({
  sources = DEFAULT_SOURCES,
  keywords = DEFAULT_LEGAL_KEYWORDS,
  legalOnly = true,
  alphaRegion = '',
  endpoints = {},
  pageSize = 30,
  timeoutMs = 12000,
  fetchImpl,
  lawmcpDir = '',
} = {}) {
  const selectedIds = [...new Set((sources || []).filter(Boolean))];

  const tasks = selectedIds.map(async (id) => {
    const adapter = getAdapter(id);
    if (!adapter) {
      return { source: id, name: id, ok: false, notices: [], awards: [], query_desc: '', error: `未知采集源：${id}` };
    }
    try {
      return await adapter.fetch({
        keywords,
        legalOnly,
        alphaRegion,
        pageSize,
        timeoutMs,
        fetchImpl,
        lawmcpDir,
        endpoint: endpoints[id] || '',
      });
    } catch (err) {
      return { source: id, name: adapter.name, ok: false, notices: [], awards: [], query_desc: '', error: String(err?.message || err) };
    }
  });

  const results = await Promise.all(tasks);
  const notices = [];
  const awards = [];
  const statuses = [];

  for (const r of results) {
    notices.push(...(r.notices || []));
    awards.push(...(r.awards || []));
    statuses.push({
      source: r.source,
      name: r.name,
      ok: Boolean(r.ok),
      notices: (r.notices || []).length,
      awards: (r.awards || []).length,
      total_remote: r.total_remote ?? (r.notices || []).length,
      query_desc: r.query_desc || '',
      error: r.error || '',
    });
  }

  return { notices, awards, statuses };
}
