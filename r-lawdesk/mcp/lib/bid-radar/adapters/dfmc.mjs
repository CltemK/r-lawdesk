// 东风汽车采购招投标交易平台（非招标采购）专用适配器。
// 目标页：https://etp.dfmc.com.cn/jyxx/004002/trade_info_newf.html
// 真实列表接口：POST /EpointWebBuilder/rest/secactionopen/getSecInfoListYzm（form-urlencoded JSON）

import { fetchWithTimeout, partitionItems } from './common.mjs';

export const DFMC_ORIGIN = 'https://etp.dfmc.com.cn';
export const DFMC_PAGE_URL = `${DFMC_ORIGIN}/jyxx/004002/trade_info_newf.html`;
export const DFMC_API_URL = `${DFMC_ORIGIN}/EpointWebBuilder/rest/secactionopen/getSecInfoListYzm`;
export const DFMC_SITE_GUID = '7eb5f7f1-9041-43ad-8e13-8fcb82ea831a';
export const DFMC_CATEGORY_NUM = '004002'; // 非招标采购

export const DEFAULT_LEGAL_KEYWORDS = ['法律', '律师', '诉讼', '顾问', '合规', '知识产权', '尽调'];

const JYLX_MAP = {
  X: '询比采购',
  B: '竞价采购',
  J: '谈判采购',
  D: '直接采购',
};

const DFMC_SPECIAL_RE = /[[\]*"#%><!.`$;:?^()+\\/']/g;

function sanitizeKeyword(kw) {
  return String(kw || '').replace(DFMC_SPECIAL_RE, '').trim();
}

export function buildDfmcDetailUrl(infourl) {
  const raw = String(infourl || '').trim();
  if (!raw) return DFMC_PAGE_URL;
  if (/^https?:\/\//i.test(raw)) return raw;
  try {
    return new URL(raw, DFMC_ORIGIN).toString();
  } catch {
    return `${DFMC_ORIGIN}${raw.startsWith('/') ? '' : '/'}${raw}`;
  }
}

export function mapDfmcRecord(raw) {
  const title = String(raw?.title || raw?.customtitle || '').trim();
  const publishDate = String(raw?.infodate || '').trim() || String(raw?.pubinwebdate || raw?.startdate || '').slice(0, 10);
  const deadline = String(raw?.bmjzsj || '').trim();
  const procurementMethod = String(raw?.zbfs || '').trim() || JYLX_MAP[String(raw?.jylx || '').trim()] || '';
  const noticeType = String(raw?.categoryname || '').trim();
  const categorynum = String(raw?.categorynum || '').trim();
  const purchaser = String(raw?.jianshedanwei || '').trim();
  const projectCode = String(raw?.zbbh || '').trim();
  const url = buildDfmcDetailUrl(raw?.infourl);
  const sourceId = String(raw?.infoid || raw?.rowguid || raw?.infourl || title);

  const isAward = categorynum === '004002003' || categorynum === '004002004';
  const summaryParts = [
    noticeType,
    procurementMethod,
    purchaser ? `采购人：${purchaser}` : '',
    projectCode ? `编号：${projectCode}` : '',
  ].filter(Boolean);

  return {
    source_id: sourceId,
    title,
    publish_date: publishDate,
    deadline,
    procurement_method: procurementMethod,
    notice_type: noticeType,
    purchaser,
    project_code: projectCode,
    region: '',
    url,
    summary: summaryParts.join(' · '),
    type: isAward ? 'award' : 'notice',
    pub_sort_key: String(raw?.pubinwebdate || raw?.startdate || publishDate || ''),
    raw,
  };
}

async function queryDfmcPage({
  endpoint,
  categoryNum,
  content,
  pageIndex = 0,
  pageSize = 30,
  timeoutMs = 12000,
  fetchImpl,
}) {
  const form = new URLSearchParams({
    siteGuid: DFMC_SITE_GUID,
    categoryNum,
    content,
    pageindex: String(pageIndex),
    pagesize: String(pageSize),
    YZM: '',
    ImgGuid: '',
    startdate: '',
    enddate: '',
    projecttype: '',
    bmzt: '',
    jylx: '',
    clientHost: 'etp.dfmc.com.cn',
  });

  const res = await fetchWithTimeout(endpoint, {
    method: 'POST',
    timeoutMs,
    fetchImpl,
    headers: {
      'content-type': 'application/x-www-form-urlencoded; charset=UTF-8',
      'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
      referer: DFMC_PAGE_URL,
      origin: DFMC_ORIGIN,
      'x-requested-with': 'XMLHttpRequest',
      accept: 'application/json, text/javascript, */*; q=0.01',
    },
    body: form.toString(),
  });

  if (!res.ok) {
    return { ok: false, items: [], count: 0, error: res.error || `HTTP ${res.status}` };
  }

  let parsed;
  try {
    parsed = JSON.parse(res.text);
  } catch {
    return { ok: false, items: [], count: 0, error: '东风平台返回非 JSON 响应' };
  }

  const infodata = parsed?.custom?.infodata;
  if (!Array.isArray(infodata)) {
    const msg = parsed?.status?.text || parsed?.custom?.message || '东风平台接口返回缺少 infodata 列表';
    return { ok: false, items: [], count: 0, error: String(msg) };
  }

  const count = Number(parsed?.custom?.count ?? infodata.length) || infodata.length;
  return { ok: true, items: infodata, count, error: '' };
}

export const dfmcAdapter = {
  id: 'dfmc',
  name: '东风汽车非招标采购',
  pageUrl: DFMC_PAGE_URL,
  defaultEndpoint: DFMC_API_URL,

  async fetch({
    keywords = DEFAULT_LEGAL_KEYWORDS,
    legalOnly = true,
    categoryNum = DFMC_CATEGORY_NUM,
    pageSize = 30,
    timeoutMs = 12000,
    fetchImpl,
    endpoint = '',
  } = {}) {
    const apiUrl = endpoint || DFMC_API_URL;
    const dedup = new Map();
    const errors = [];
    let okRequests = 0;
    let totalRemote = 0;
    let queryDesc = '';

    if (legalOnly) {
      const kwList = [...new Set((Array.isArray(keywords) && keywords.length ? keywords : DEFAULT_LEGAL_KEYWORDS)
        .map(sanitizeKeyword)
        .filter(Boolean))].slice(0, 12);
      const effectiveKws = kwList.length ? kwList : DEFAULT_LEGAL_KEYWORDS;
      const perKwSize = Math.min(50, Math.max(15, Number(pageSize) || 30));
      queryDesc = `非招标采购(${categoryNum}) · 关键词检索：${effectiveKws.join('/')}`;

      const results = await Promise.all(effectiveKws.map((kw) =>
        queryDfmcPage({
          endpoint: apiUrl,
          categoryNum,
          content: kw,
          pageIndex: 0,
          pageSize: perKwSize,
          timeoutMs,
          fetchImpl,
        })));

      for (const r of results) {
        if (!r.ok) {
          errors.push(r.error);
          continue;
        }
        okRequests++;
        totalRemote += r.count;
        for (const raw of r.items) {
          const mapped = mapDfmcRecord(raw);
          if (!mapped.title) continue;
          if (!dedup.has(mapped.source_id)) dedup.set(mapped.source_id, mapped);
        }
      }
    } else {
      const allSize = Math.min(100, Math.max(50, Number(pageSize) || 50));
      queryDesc = `非招标采购(${categoryNum}) · 最新全量前 ${allSize} 条`;
      const r = await queryDfmcPage({
        endpoint: apiUrl,
        categoryNum,
        content: '',
        pageIndex: 0,
        pageSize: allSize,
        timeoutMs,
        fetchImpl,
      });
      if (!r.ok) {
        errors.push(r.error);
      } else {
        okRequests++;
        totalRemote = r.count;
        for (const raw of r.items) {
          const mapped = mapDfmcRecord(raw);
          if (!mapped.title) continue;
          if (!dedup.has(mapped.source_id)) dedup.set(mapped.source_id, mapped);
        }
      }
    }

    if (okRequests === 0) {
      return {
        source: 'dfmc',
        name: this.name,
        ok: false,
        notices: [],
        awards: [],
        total_remote: 0,
        query_desc: queryDesc,
        error: errors[0] || '拉取东风汽车非招标采购失败',
      };
    }

    const merged = [...dedup.values()].sort((a, b) =>
      String(b.pub_sort_key || b.publish_date || '').localeCompare(String(a.pub_sort_key || a.publish_date || '')));
    const { notices, awards } = partitionItems('dfmc', merged);

    return {
      source: 'dfmc',
      name: this.name,
      ok: true,
      notices,
      awards,
      total_remote: totalRemote,
      query_desc: queryDesc,
      error: errors.length ? `部分关键词请求失败（${errors[0]}）` : '',
    };
  },
};
