// AlphaLawyer「客户 → 法律招标」采集适配器。
// 复用本机 D:\lawmcp\config\alphalawyer.json 的 endpoints.searchLegalBids 配置
// 与 D:\lawmcp\data\alpha-session.json 登录态（支持 401 自动 refreshToken 续期）。
// 仅供招投标雷达后台拉取使用，不向 AI 对话暴露额外 MCP 检索工具。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { extractJsonList, fetchWithTimeout, partitionItems } from './common.mjs';

export const ALPHALAWYER_ORIGIN = 'https://alphalawyer.cn';
export const ALPHALAWYER_PAGE_URL = `${ALPHALAWYER_ORIGIN}/alpha-tool/#/app/bid-list`;
export const ALPHALAWYER_DETAIL_TEMPLATE = `${ALPHALAWYER_ORIGIN}/alpha-tool/#/app/bid-detail/{id}`;
export const DEFAULT_LAWMCP_DIR = 'D:\\lawmcp';

const MISSING_ENDPOINT_ERROR =
  '本机 AlphaLawyer 配置（D:\\lawmcp\\config\\alphalawyer.json）缺少 endpoints.searchLegalBids 端点配置，暂无法拉取法律招标。';
const AUTH_EXPIRED_ERROR =
  'AlphaLawyer 未登录或登录态已失效，请双击运行 D:\\lawmcp\\登录面板.cmd 重新授权后再一键刷新。';

const AWARD_TYPES = new Set(['成交', '中标', '中选']);

const PROVINCE_FULL = {
  北京: '北京市', 天津: '天津市', 上海: '上海市', 重庆: '重庆市',
  河北: '河北省', 山西: '山西省', 辽宁: '辽宁省', 吉林: '吉林省', 黑龙江: '黑龙江省',
  江苏: '江苏省', 浙江: '浙江省', 安徽: '安徽省', 福建: '福建省', 江西: '江西省',
  山东: '山东省', 河南: '河南省', 湖北: '湖北省', 湖南: '湖南省', 广东: '广东省',
  海南: '海南省', 四川: '四川省', 贵州: '贵州省', 云南: '云南省', 陕西: '陕西省',
  甘肃: '甘肃省', 青海: '青海省', 台湾: '台湾省',
  内蒙古: '内蒙古自治区', 广西: '广西壮族自治区', 西藏: '西藏自治区', 宁夏: '宁夏回族自治区', 新疆: '新疆维吾尔自治区',
};

export function normalizeAlphaProvince(region) {
  const s = String(region || '').trim();
  if (!s || s === '全国' || s === '不限') return '';
  return PROVINCE_FULL[s] || s;
}

function getPathValue(obj, pathSpec) {
  if (!obj || !pathSpec) return undefined;
  const specs = Array.isArray(pathSpec) ? pathSpec : [pathSpec];
  for (const spec of specs) {
    let cur = obj;
    for (const part of String(spec).split('.')) {
      if (cur === null || cur === undefined) { cur = undefined; break; }
      cur = cur[part];
    }
    if (cur !== undefined) return cur;
  }
  return undefined;
}

function resolveSessionPath(dir, cfg) {
  const configured = cfg?.auth?.alphaCliSession?.path;
  if (configured) return path.resolve(dir, configured);
  if (process.env.ALPHA_CLI_CONFIG_DIR) {
    return path.join(path.resolve(process.env.ALPHA_CLI_CONFIG_DIR), 'session.json');
  }
  const projectSession = path.join(dir, 'data', 'alpha-session.json');
  if (fs.existsSync(projectSession)) return projectSession;
  return path.join(os.homedir(), '.config', 'alpha-classic-cli', 'session.json');
}

function readJsonSafe(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return null;
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

function loadLawMcpBidConfig(lawmcpDir) {
  const dir = lawmcpDir || process.env.ALPHALAWYER_MCP_DIR || DEFAULT_LAWMCP_DIR;
  const cfgPath = path.join(dir, 'config', 'alphalawyer.json');
  const cfg = readJsonSafe(cfgPath);
  if (!cfg) return null;
  const ep = cfg?.endpoints?.searchLegalBids || cfg?.endpoints?.searchBids || null;
  if (!ep || !ep.path) return null;

  const baseUrl = String(cfg.baseUrl || ALPHALAWYER_ORIGIN);
  const sessionPath = resolveSessionPath(dir, cfg);
  const session = readJsonSafe(sessionPath);
  const autoRefresh = cfg?.auth?.alphaCliSession?.autoRefresh !== false;
  return { baseUrl, ep, session, sessionPath, autoRefresh, cfgPath };
}

async function refreshAlphaSession({ baseUrl, session, sessionPath, timeoutMs, fetchImpl }) {
  if (!session?.refreshToken || !session?.token) return null;
  const refreshUrl = new URL('/user/api/v1/token/refresh', baseUrl).toString();
  const res = await fetchWithTimeout(refreshUrl, {
    method: 'POST',
    timeoutMs,
    fetchImpl,
    headers: {
      accept: 'application/json',
      'content-type': 'text/plain;charset=UTF-8',
      token: String(session.token),
      deviceType: String(session.deviceType || 'ai'),
    },
    body: String(session.refreshToken),
  });
  if (!res.ok) return null;

  let payload;
  try { payload = JSON.parse(res.text); } catch { return null; }
  const code = Number(payload?.code ?? payload?.resultCode ?? 200);
  if (payload?.success === false || payload?.isSuccess === false || ![0, 1, 200].includes(code)) return null;
  const nextTokens = payload?.data;
  if (!nextTokens?.token) return null;

  const next = {
    ...session,
    token: nextTokens.token,
    refreshToken: nextTokens.refreshToken ?? session.refreshToken,
    ...(nextTokens.tokenExpireTime ?? session.tokenExpireTime) !== undefined
      ? { tokenExpireTime: nextTokens.tokenExpireTime ?? session.tokenExpireTime }
      : {},
    ...(nextTokens.refreshTokenExpireTime ?? session.refreshTokenExpireTime) !== undefined
      ? { refreshTokenExpireTime: nextTokens.refreshTokenExpireTime ?? session.refreshTokenExpireTime }
      : {},
    deviceType: session.deviceType || 'ai',
    updatedAt: new Date().toISOString(),
  };
  try {
    if (sessionPath) {
      fs.writeFileSync(sessionPath, JSON.stringify(next, null, 2), { encoding: 'utf8', mode: 0o600 });
    }
  } catch { /* 写回失败不影响本次内存令牌使用 */ }
  return next;
}

function buildAlphaQuery({ keywords = [], legalOnly = true, alphaRegion = '' } = {}) {
  const cleanKws = [...new Set((Array.isArray(keywords) ? keywords : [])
    .map((k) => String(k || '').replace(/[,，|:\s]+/g, '').trim())
    .filter(Boolean))].slice(0, 12);
  const prov = normalizeAlphaProvince(alphaRegion);

  const segs = [];
  if (legalOnly) segs.push('信息类型_1:招标公告');
  if (prov) segs.push(`项目地区_1:${prov}`);
  if (legalOnly && cleanKws.length) {
    segs.push(`标题:${cleanKws.join('||')}`);
  }
  return segs.join(',');
}

function parseWanAmount(val) {
  if (val === null || val === undefined || val === '') return { yuan: null, text: '' };
  const num = Number(val);
  if (!Number.isFinite(num) || num <= 0) return { yuan: null, text: '' };
  const text = `${Number.isInteger(num) ? num : Number(num.toFixed(2))}万元`;
  return { yuan: Math.round(num * 10000), text };
}

export function mapAlphaBidRecord(raw, fields = {}, detailUrlTemplate = ALPHALAWYER_DETAIL_TEMPLATE) {
  if (!raw || typeof raw !== 'object') return null;
  const pick = (logical, fallbacks = []) => {
    if (fields[logical]) {
      const v = getPathValue(raw, fields[logical]);
      if (v !== undefined && v !== null && v !== '') return v;
    }
    for (const key of fallbacks) {
      if (raw[key] !== undefined && raw[key] !== null && raw[key] !== '') return raw[key];
    }
    return '';
  };

  const id = String(pick('id', ['bid', 'id', 'bidId', 'noticeId', 'source_id']) || '').trim();
  const title = String(pick('title', ['title', 'biddingTitle', 'projectName', 'name']) || '').trim();
  if (!title) return null;

  let url = String(pick('url', ['url', 'detailUrl', 'link', 'href']) || '').trim();
  if (!url && detailUrlTemplate && id) {
    url = detailUrlTemplate.replaceAll('{id}', encodeURIComponent(id));
  }

  const province = String(pick('province', ['province', 'region']) || '').trim();
  const city = String(pick('city', ['city']) || '').trim();
  const region = [province, city].filter((x, i, arr) => x && arr.indexOf(x) === i).join('·');

  const procurementMethod = String(pick('procurementMethod', ['bidTypeLevel2', 'biddingType', 'procurement_method', 'procurementMethod']) || '').trim();
  const purchaser = String(pick('purchaser', ['buyer', 'biddingUnit', 'purchaser', 'orgName']) || '').trim();
  const purchaserType = String(pick('purchaserType', ['buyerTypeLevel2']) || '').trim();
  const publishDate = String(pick('publishDate', ['publishDate', 'publish_date', 'pubDate', 'date']) || '').trim();
  const deadline = String(pick('deadline', ['bidEndTime', 'deadline', 'bidDeadline', 'endDate']) || pick('openTime', ['bidOpenTime']) || '').trim();

  const budgetRaw = pick('budgetWan', ['budget']);
  const parsedBudget = parseWanAmount(budgetRaw);
  const budgetText = parsedBudget.text || String(pick('budgetText', ['budget_text', 'budgetText']) || '').trim();

  const winner = String(pick('winner', ['winner', 'winSupplier']) || '').trim();
  const winRaw = pick('winAmountWan', ['bidAmount']);
  const parsedWin = parseWanAmount(winRaw);
  const winAmountText = parsedWin.text || String(pick('winAmountText', ['win_amount_text', 'winAmountText']) || '').trim();

  const isAward = AWARD_TYPES.has(procurementMethod);
  const summaryParts = [
    region,
    procurementMethod,
    purchaserType,
    budgetText ? `预算：${budgetText}` : '',
    purchaser ? `采购人：${purchaser}` : '',
    winner ? `中标：${winner}` : '',
  ].filter(Boolean);

  return {
    source_id: id || url || title,
    title,
    publish_date: publishDate,
    deadline,
    procurement_method: procurementMethod,
    notice_type: procurementMethod,
    purchaser,
    project_code: String(pick('projectCode', ['projectCode', 'project_code', 'thirdId', 'code']) || '').trim(),
    region,
    budget: parsedBudget.yuan,
    budget_text: budgetText,
    winner,
    win_amount: parsedWin.yuan,
    win_amount_text: winAmountText,
    type: isAward ? 'award' : 'notice',
    url,
    summary: String(pick('summary', ['summary', 'description', 'content']) || '').trim() || summaryParts.join(' · '),
    raw,
  };
}

export const alphalawyerAdapter = {
  id: 'alphalawyer',
  name: 'AlphaLawyer 法律招标',
  pageUrl: ALPHALAWYER_PAGE_URL,
  defaultEndpoint: '',

  async fetch({
    keywords = [],
    legalOnly = true,
    alphaRegion = '',
    pageSize = 30,
    timeoutMs = 12000,
    fetchImpl,
    endpoint = '',
    lawmcpDir = '',
  } = {}) {
    const prov = normalizeAlphaProvince(alphaRegion);
    const queryStr = buildAlphaQuery({ keywords, legalOnly, alphaRegion: prov });
    const queryDesc = queryStr
      ? `接口条件：${queryStr}${prov ? '' : '（地区：全国）'}`
      : `接口条件：全量最新法律招标${prov ? `（地区：${prov}）` : '（地区：全国）'}`;

    // 1. 显式传入 endpoint（自定义代理或单测）
    if (endpoint) {
      const url = new URL(endpoint);
      if (queryStr && !url.searchParams.has('query')) url.searchParams.set('query', queryStr);
      const res = await fetchWithTimeout(url.toString(), { timeoutMs, fetchImpl });
      if (!res.ok) {
        return { source: 'alphalawyer', name: this.name, ok: false, notices: [], awards: [], query_desc: queryDesc, error: res.error };
      }
      const rawList = extractJsonList(res.text);
      if (!rawList) {
        return { source: 'alphalawyer', name: this.name, ok: false, notices: [], awards: [], query_desc: queryDesc, error: 'AlphaLawyer 法律招标接口返回非 JSON 列表' };
      }
      const mapped = rawList.map((r) => mapAlphaBidRecord(r)).filter(Boolean);
      const { notices, awards } = partitionItems('alphalawyer', mapped);
      return { source: 'alphalawyer', name: this.name, ok: true, notices, awards, query_desc: queryDesc, error: '' };
    }

    // 2. 读取本机 D:\lawmcp 配置与登录态
    const mcpBid = loadLawMcpBidConfig(lawmcpDir);
    if (!mcpBid) {
      return { source: 'alphalawyer', name: this.name, ok: false, notices: [], awards: [], query_desc: queryDesc, error: MISSING_ENDPOINT_ERROR };
    }

    let session = mcpBid.session;
    if (!session?.token) {
      return { source: 'alphalawyer', name: this.name, ok: false, notices: [], awards: [], query_desc: queryDesc, error: AUTH_EXPIRED_ERROR };
    }

    const { baseUrl, ep, sessionPath, autoRefresh } = mcpBid;
    const reqSize = Math.min(50, Math.max(10, Number(pageSize) || 30));

    const sendRequest = async (activeSession) => {
      const reqUrl = new URL(ep.path, baseUrl);
      const headers = {
        accept: 'application/json',
        'accept-language': 'zh-CN,zh;q=0.9',
        referer: `${ALPHALAWYER_ORIGIN}/`,
        token: String(activeSession.token),
        deviceType: String(activeSession.deviceType || 'ai'),
      };

      const payloadData = { ...(ep.request?.static || {}) };
      const fm = ep.request?.fieldMap || {};
      if (fm.query && queryStr) payloadData[fm.query] = queryStr;
      if (fm.page) payloadData[fm.page] = 1;
      if (fm.pageSize) payloadData[fm.pageSize] = reqSize;

      let body;
      if (ep.request?.location === 'json' && ep.method === 'POST') {
        headers['content-type'] = 'application/json';
        body = JSON.stringify(payloadData);
      } else {
        for (const [k, v] of Object.entries(payloadData)) {
          if (v !== undefined && v !== '') reqUrl.searchParams.set(k, typeof v === 'string' ? v : JSON.stringify(v));
        }
      }

      return fetchWithTimeout(reqUrl.toString(), {
        method: ep.method || 'GET',
        headers,
        body,
        timeoutMs: ep.timeoutMs || timeoutMs,
        fetchImpl,
      });
    };

    let res = await sendRequest(session);

    // 401 时尝试自动刷新 refreshToken 并重试一次
    if (res.status === 401 && autoRefresh && session.refreshToken) {
      const refreshed = await refreshAlphaSession({ baseUrl, session, sessionPath, timeoutMs, fetchImpl });
      if (refreshed?.token) {
        session = refreshed;
        res = await sendRequest(session);
      }
    }

    if (!res.ok) {
      const errorMsg = res.status === 401 || res.status === 403 ? AUTH_EXPIRED_ERROR : res.error;
      return { source: 'alphalawyer', name: this.name, ok: false, notices: [], awards: [], error: errorMsg };
    }

    let parsed;
    try {
      parsed = JSON.parse(res.text);
    } catch {
      return { source: 'alphalawyer', name: this.name, ok: false, notices: [], awards: [], error: 'AlphaLawyer 返回非 JSON 响应' };
    }

    if (ep.response?.successPath && getPathValue(parsed, ep.response.successPath) === false) {
      const msg = ep.response?.messagePath ? getPathValue(parsed, ep.response.messagePath) : '';
      return {
        source: 'alphalawyer',
        name: this.name,
        ok: false,
        notices: [],
        awards: [],
        error: `AlphaLawyer 法律招标接口拒绝请求${msg ? `：${msg}` : ''}`,
      };
    }

    const root = ep.response?.root ? getPathValue(parsed, ep.response.root) : parsed;
    const rawList = ep.response?.items
      ? getPathValue(root, ep.response.items)
      : (Array.isArray(root) ? root : extractJsonList(res.text));
    if (!Array.isArray(rawList)) {
      return { source: 'alphalawyer', name: this.name, ok: false, notices: [], awards: [], error: 'AlphaLawyer 法律招标响应中缺少列表数组' };
    }

    const totalRemote = ep.response?.total ? Number(getPathValue(root, ep.response.total) ?? rawList.length) : rawList.length;
    const mapped = rawList
      .map((r) => mapAlphaBidRecord(r, ep.response?.fields || {}, ep.response?.detailUrlTemplate || ALPHALAWYER_DETAIL_TEMPLATE))
      .filter(Boolean);
    const { notices, awards } = partitionItems('alphalawyer', mapped);

    return {
      source: 'alphalawyer',
      name: this.name,
      ok: true,
      notices,
      awards,
      total_remote: Number.isFinite(totalRemote) ? totalRemote : rawList.length,
      query_desc: queryDesc,
      error: '',
    };
  },
};
