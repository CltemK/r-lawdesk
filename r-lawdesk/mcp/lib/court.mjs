// 法院送达：短信（粘贴或邮件转发）→ 人民法院在线服务（zxfw）取文书 → 按案号归到诉讼项目。
//
// 流程：解析短信（法院、案号、链接）→ 只认 https://zxfw.court.gov.cn 的链接（假冒法院短信是常见钓鱼，其他域名一律不打开）
//   → 取文书清单（接口要求身份核验时，用本机设置的受送达人手机号/证件号后四位核验一次，同一会话 cookie 再取清单）
//   → 下载到诉讼公共中转站「法院送达_YYMMDD_案号/」→ 识别文书类型、传票开庭时间（本机有 pdftotext 才读得到正文）
//   → 案号唯一命中一个诉讼项目（当前案号或程序历史里的案号）：走公共中转站归集移进该项目法院文件目录（批次可用 intake_undo 撤销），
//     传票读到开庭时间的登记「开庭」期限（未核验）；PDF 读不出文字时，传票与认不出类型的文书交 MinerU 识别（ocr.mjs：本机 mineru 优先，云端须已授权）；多个命中 / 没命中：留在中转站，交给用户确认或新建项目。
//
// 不调用 zxfw 的签收接口（updateSdxxBySdzt）：签收会改变送达状态，留给律师自己在网页上做。
// 只依赖 Node 标准库；网络请求可注入 fetchImpl（自检用假服务，不访问真站点）。

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { assertSafeRemoteUrl, courtVerifyCode, deadlinesOf, deadlineSave, listProjects, normName, nowIso, readJson, sharedStagingDir, UserError, withFileLock, writeJsonAtomic } from './store.mjs';
import { courtDestFor, sharedCollect } from './staging.mjs';
import { ocrPdf, tidyCjk } from './ocr.mjs';

const ZXFW_HOST = 'zxfw.court.gov.cn';
const API_BASE = `https://${ZXFW_HOST}/yzw/yzw-zxfw-sdfw/api/v1/sdfw`;
const API_HEADERS = {
  'Content-Type': 'application/json',
  Origin: `https://${ZXFW_HOST}`,
  Referer: `https://${ZXFW_HOST}/zxfw/`,
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
};
const LOG_FILE = '_法院送达.json';
const MAX_LOG = 300;
const MAX_FILE_BYTES = 100 * 1024 * 1024;
const REQUEST_TIMEOUT = 30000;
const RETRY_DELAYS = [3000, 8000];
const SYSTEM_WORDS = /服务|系统|接口|超时|繁忙|异常|不可用|网络|稍后/;

// ---------------------------------------------------------------- 短信解析

const CASE_RE = /[（(]\s*((?:19|20)\d{2})\s*[)）]\s*([一-龥][一-龥\d\s]{0,24}?\d+)\s*号(之[一二三四五六七八九十]+)?/g;
const URL_RE = /https?:\/\/[^\s<>"'，。；、）)】]+/g;

/** 案号规范写法：全角括号、去空格，如「（2026）鄂0102民初123号」。 */
export function normCaseNo(s) {
  CASE_RE.lastIndex = 0;
  const m = CASE_RE.exec(String(s || ''));
  return m ? `（${m[1]}）${m[2].replace(/\s+/g, '')}号${m[3] || ''}` : '';
}

/** 比对用的键：括号半角、去空格、小写。 */
export const caseKey = (s) => normName(normCaseNo(s) || s);

/** 解析法院短信：{court, recipient, case_numbers[], links[{url, host, official}]}。 */
export function parseSms(text) {
  const t = String(text || '');
  const court = /【([^】]{2,40}?(?:法院|法庭|仲裁委员会))】/.exec(t)?.[1] || '';
  const recipient = /】\s*([^\s，,。:：]{2,12}?)\s*[，,]?\s*(?:你好|您好)/.exec(t)?.[1] || '';
  const case_numbers = [];
  CASE_RE.lastIndex = 0;
  for (let m; (m = CASE_RE.exec(t));) {
    const c = `（${m[1]}）${m[2].replace(/\s+/g, '')}号${m[3] || ''}`;
    if (!case_numbers.includes(c)) case_numbers.push(c);
  }
  const links = [];
  for (const raw of t.match(URL_RE) || []) {
    let u;
    try { u = new URL(raw); } catch { continue; }
    links.push({ url: raw, host: u.hostname, official: u.protocol === 'https:' && u.hostname === ZXFW_HOST });
  }
  return { court, recipient, case_numbers, links };
}

/** 送达链接参数（在 # 后面）：qdbh / sdbh / sdsin。 */
export function linkParams(url) {
  const out = {};
  for (const k of ['qdbh', 'sdbh', 'sdsin']) {
    const m = new RegExp(`[?&#]${k}=([A-Za-z0-9]+)`).exec(String(url || ''));
    if (m) out[k] = m[1];
  }
  return out.qdbh && out.sdbh && out.sdsin ? out : null;
}

// ---------------------------------------------------------------- 项目匹配

/** 案号 → 诉讼项目（当前案号与程序历史里的案号都比）。返回 [{project, via: 'current'|'history'}]。 */
export function matchProjects(caseNo) {
  const key = caseKey(caseNo);
  if (!key) return [];
  const hits = [];
  for (const p of listProjects({ category: 'litigation' })) {
    if (p.case_number && caseKey(p.case_number) === key) hits.push({ project: p, via: 'current' });
    else if ((p.procedure_history_detail || []).some((h) => h.case_number && caseKey(h.case_number) === key)) hits.push({ project: p, via: 'history' });
  }
  return hits;
}

// ---------------------------------------------------------------- 文书识别

const DOC_TYPES = ['传票', '判决书', '裁定书', '调解书', '决定书', '支付令', '应诉通知书', '举证通知书', '受理案件通知书', '缴费通知书', '缴纳诉讼费',
  '出庭通知书', '开庭通知', '合议庭组成人员告知', '起诉状', '答辩状', '上诉状', '反诉状', '证据', '告知书', '须知'];

// 法院常把文书名写成简称（实测「上诉」＝民事上诉状）：名字去掉案号后正好是简称、或以简称结尾时按全称认
const SHORT_NAMES = { 上诉: '上诉状', 起诉: '起诉状', 答辩: '答辩状', 反诉: '反诉状' };

/** 文书类型：先看文书名（含简称），再看正文开头。 */
export function docType(name, text = '') {
  const n = String(name || '');
  const head = String(text || '').slice(0, 800);
  const hit = DOC_TYPES.find((k) => n.includes(k));
  if (hit) return hit;
  const bare = n.replace(CASE_RE, '').replace(/\.[a-z0-9]+$/i, '').replace(/[\s_（）()]/g, '');
  CASE_RE.lastIndex = 0;
  const short = Object.keys(SHORT_NAMES).find((k) => bare === k || bare.endsWith(k));
  if (short) return SHORT_NAMES[short];
  return DOC_TYPES.find((k) => head.includes(k)) || '';
}

/** 法院转来的对方诉辩文书（起诉状副本、上诉状副本、答辩状等）：归「对方提交」而不是法院文件。 */
export const PARTY_TYPES = new Set(['起诉状', '上诉状', '答辩状', '反诉状']);

/** 传票里的开庭时间与地点（只认「应到时间/开庭时间」等标签后面的日期，不拿落款日期猜）。 */
export function hearingOf(text) {
  const t = tidyCjk(text);
  const m = /(?:应到时间|开庭时间|到庭时间|传唤时间|应到日期)[\s：:]*((?:19|20)\d{2})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日([^\d]{0,8})(\d{1,2})?\s*(?:[:：时点]\s*(\d{1,2})?)?/.exec(t);
  if (!m) return null;
  const pad = (x) => String(x).padStart(2, '0');
  const date = `${m[1]}-${pad(m[2])}-${pad(m[3])}`;
  let time = '';
  if (m[5] !== undefined) {
    let h = Number(m[5]);
    if (/下午|晚上/.test(m[4]) && h < 12) h += 12;
    if (h <= 23) time = `${pad(h)}:${pad(m[6] || 0)}`;
  }
  const place = /(?:应到处所|开庭地点|应到地点)[\s：:]*([^\n]{2,40})/.exec(t)?.[1]?.trim() || '';
  return { date, time, place };
}

/** 案号里的程序代字 → 阶段：民初→一审、民终→二审、执（含执恢/执异/执复）→执行、民再/民申/民监→再审；认不出返回空。 */
export function stageOfCaseNo(caseNo) {
  const c = normCaseNo(caseNo);
  if (!c) return '';
  const code = c.replace(/^（\d{4}）/, '').replace(/\d+号.*$/, '').replace(/^[一-龥]?\d+/, '');
  if (/执/.test(code)) return '执行';
  if (/终/.test(code)) return '二审';
  if (/再|申|监/.test(code)) return '再审';
  if (/初/.test(code)) return '一审';
  return '';
}

const PLAINTIFF_LABELS = '原告|上诉人|申请人|申请执行人|再审申请人|起诉人';
const DEFENDANT_LABELS = '被告|被上诉人|被申请人|被执行人';
const cutName = (s) => String(s || '').trim()
  .replace(/(?:男|女)(?:[，,、\s]|汉族|\d|$).*$/, '') // 自然人：「张三，男，汉族…」「张三男1980年…」
  .replace(/(?:住所地|住址|地址|统一社会信用代码|法定代表人|负责人|委托诉讼代理人|身份证号|公民身份号码).*$/, '')
  .replace(/[，,。；;：:、\s]+$/, '').slice(0, 40);

/** 从传票、起诉状、应诉/受理通知书正文里取当事人与案由（只认带标签的写法，取不到就空着，交用户核对）。
 *  返回 {plaintiffs[], defendants[], cause, summoned 被传唤人}。 */
export function caseInfoOf(text) {
  const t = tidyCjk(text);
  const grab = (labels) => {
    const out = [];
    const re = new RegExp(`(?:^|[\\n\\s])(?:${labels})[\\s：:]+([^\\n，,。；;（(]{2,60})`, 'g');
    for (const m of t.matchAll(re)) {
      const n = cutName(m[1]);
      if (n.length >= 2 && !out.includes(n) && !/^(?:人|称|方)/.test(n)) out.push(n);
    }
    return out.slice(0, 6);
  };
  let plaintiffs = grab(PLAINTIFF_LABELS);
  let defendants = grab(DEFENDANT_LABELS);
  // 通知书常见句式：「原告某某与（诉）被告某某买卖合同纠纷一案」
  const pair = /(?:原告|上诉人|申请人)([^\s，,。、]{2,40}?)(?:与|诉)(?:被告|被上诉人|被申请人)([^\s，,。、]{2,40}?)([一-龥]{2,20}纠纷)一案/.exec(t);
  let pairCause = '';
  if (pair) {
    // 被告名与案由紧挨着没有分隔：按单位名后缀切（「某某公司金融借款合同纠纷」→ 某某公司 / 金融借款合同纠纷）；自然人名取最短
    let dName = pair[2];
    pairCause = pair[3];
    const joined = `${pair[2]}${pair[3]}`;
    let cut = -1;
    for (const m of joined.matchAll(/(?:有限责任公司|股份有限公司|有限公司|公司|集团|银行|分行|支行|合作社|委员会|中心|厂|局|所|店|院)/g)) {
      const end = m.index + m[0].length;
      if (end >= 2 && joined.length - end >= 4) cut = end;
    }
    if (cut > 0) { dName = joined.slice(0, cut); pairCause = joined.slice(cut); }
    if (!plaintiffs.length) plaintiffs = [cutName(pair[1])];
    if (!defendants.length) defendants = [cutName(dName)];
  }
  const cause = /案\s*由[\s：:]*([一-龥]{2,24}?(?:纠纷|争议))/.exec(t)?.[1] || pairCause || /([一-龥]{2,20}纠纷)一案/.exec(t)?.[1] || '';
  const summoned = cutName(/被传唤人[\s：:]*([^\n，,；;（(]{2,60})/.exec(t)?.[1] || '');
  return { plaintiffs, defendants, cause, summoned };
}

/** 读出来的东西有没有用（任一字段非空）。 */
export const hasInfo = (i) => !!(i && (i.plaintiffs?.length || i.defendants?.length || i.cause || i.summoned));

/** 本机 pdftotext 读前两页正文：{ran 工具是否跑起来, text}。
 *  实测 zxfw 的 PDF 退出码 0 但输出为空（无 ToUnicode 映射；poppler 装在中文路径下时编码表也会加载失败），
 *  所以「读到了」以实际文字量为准，不看退出码。 */
export function pdfText(file) {
  try {
    const r = spawnSync('pdftotext', ['-l', '2', '-enc', 'UTF-8', file, '-'], { encoding: 'utf8', timeout: 20000, windowsHide: true });
    if (r.error) return { ran: false, text: '' };
    return { ran: r.status === 0, text: r.status === 0 ? String(r.stdout || '') : '' };
  } catch { return { ran: false, text: '' }; }
}

/** 有没有读出可用的文字（去空白后至少 20 个字符）。 */
export const hasText = (t) => String(t || '').replace(/\s+/g, '').length >= 20;

const cleanName = (s, max = 100) => String(s || '').replace(/[\\/:*?"<>|\r\n\t]/g, '').trim().replace(/^\.+|\.+$/g, '').slice(0, max);

/** 落盘文件名：保留法院给的文书名；传票读到开庭时间的写进名字；文书名里没有类型词而正文有的，前面补类型。 */
export function docFileName(doc, type, hearing, ext) {
  let base = cleanName(doc.c_wsmc) || type || '送达文书';
  if (type && type !== base && type.startsWith(base)) base = type; // 「上诉」→「上诉状」，不写成「上诉状_上诉」
  else if (type && !base.includes(type)) base = `${type}_${base}`;
  if (type === '传票' && hearing?.date) base = `${base}（开庭${hearing.date}${hearing.time ? ` ${hearing.time.replace(':', '时')}分` : ''}）`;
  return `${base}${ext}`;
}

// ---------------------------------------------------------------- zxfw 接口

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 同一次送达的请求共用 cookie（核验通过的凭据在会话里，取清单要带上）。 */
function client(fetchImpl, wait) {
  const jar = new Map();
  const remember = (res) => {
    const list = typeof res.headers?.getSetCookie === 'function' ? res.headers.getSetCookie() : [res.headers?.get?.('set-cookie')].filter(Boolean);
    for (const c of list) {
      const [pair] = String(c).split(';');
      const i = pair.indexOf('=');
      if (i > 0) jar.set(pair.slice(0, i).trim(), pair.slice(i + 1).trim());
    }
  };
  const cookie = () => [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
  async function post(api, body) {
    let lastErr;
    for (let attempt = 0; attempt <= RETRY_DELAYS.length; attempt++) {
      try {
        const res = await fetchImpl(`${API_BASE}/${api}`, {
          method: 'POST', body: JSON.stringify(body),
          headers: { ...API_HEADERS, ...(jar.size ? { Cookie: cookie() } : {}) },
          signal: AbortSignal.timeout(REQUEST_TIMEOUT),
        });
        remember(res);
        const text = await res.text();
        try { return JSON.parse(text); } catch { return { code: res.status, msg: `非 JSON 响应（HTTP ${res.status}）` }; }
      } catch (e) {
        lastErr = e; // 网络错误/超时才重试；业务码错误直接返回给调用方判断
        if (attempt < RETRY_DELAYS.length) await wait(RETRY_DELAYS[attempt]);
      }
    }
    throw new UserError(`连不上法院送达平台（${lastErr?.name === 'TimeoutError' ? '超时' : lastErr?.message || lastErr}）。链接有时效，请稍后重试或在手机上直接打开短信链接`);
  }
  const isCourtOfficialHost = (u) => {
    try {
      const parsed = u instanceof URL ? u : new URL(String(u));
      const h = parsed.hostname.toLowerCase();
      return parsed.protocol === 'https:' && (h === 'court.gov.cn' || h.endsWith('.court.gov.cn'));
    } catch { return false; }
  };
  const allowLocalHttp = fetchImpl !== globalThis.fetch;
  async function download(url) {
    let lastErr;
    for (let attempt = 0; attempt <= RETRY_DELAYS.length; attempt++) {
      try {
        let curUrl = String(url || '');
        let res = null;
        for (let hop = 0; hop <= 3; hop++) {
          const parsed = assertSafeRemoteUrl(curUrl, { allowLocalHttp });
          // 仅向官方 HTTPS *.court.gov.cn 域发送核验会话 Cookie 与 Referer；跨域 OSS/CDN 自动剥离 Cookie
          const sendAuth = isCourtOfficialHost(parsed);
          res = await fetchImpl(parsed.toString(), {
            headers: {
              'User-Agent': API_HEADERS['User-Agent'],
              ...(sendAuth ? { Referer: `https://${ZXFW_HOST}/`, ...(jar.size ? { Cookie: cookie() } : {}) } : {}),
            },
            redirect: 'manual',
            signal: AbortSignal.timeout(60000),
          });
          if (res.status >= 300 && res.status < 400) {
            const loc = res.headers?.get?.('location');
            if (!loc || hop >= 3) throw new Error(`重定向次数过多或缺少 Location（HTTP ${res.status}）`);
            curUrl = new URL(loc, parsed).toString();
            continue;
          }
          break;
        }
        if (!res || !res.ok) throw new Error(`HTTP ${res?.status || 'ERR'}`);
        const buf = Buffer.from(await res.arrayBuffer());
        if (buf.length > MAX_FILE_BYTES) throw new UserError('文件超过 100MB，未保存');
        return buf;
      } catch (e) {
        if (e instanceof UserError) throw e;
        lastErr = e;
        if (attempt < RETRY_DELAYS.length) await wait(RETRY_DELAYS[attempt]);
      }
    }
    throw new Error(String(lastErr?.message || lastErr));
  }
  return { post, download };
}

const isOk = (r) => r && r.code === 200 && (r.success === undefined || r.success === true);
const msgOf = (r) => String(r?.msg || r?.message || '');

/** 清单接口在要求身份核验（而不是系统故障）。 */
export function needsIdentity(r) {
  if (!r || isOk(r)) return false;
  const msg = msgOf(r);
  return /身份|后四位|核验|验证|校验/.test(msg) && !SYSTEM_WORDS.test(msg);
}

/** 文件头校验：PDF / OFD·docx（zip）/ 图片；网关错误页（HTML）拒收。 */
export function sniffExt(buf, hint = '') {
  const head = buf.subarray(0, 1024);
  if (head.includes(Buffer.from('%PDF-'))) return '.pdf';
  if (head[0] === 0x50 && head[1] === 0x4b) return /^\.(ofd|docx|xlsx|zip)$/.test(hint) ? hint : '.ofd';
  if (head[0] === 0xff && head[1] === 0xd8) return '.jpg';
  if (head.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]))) return '.png';
  return '';
}

// ---------------------------------------------------------------- 台账

const logPath = () => path.join(sharedStagingDir('litigation'), LOG_FILE);
function readLog() {
  const j = readJson(logPath(), null);
  return j && Array.isArray(j.deliveries) ? j : { schema_version: 1, deliveries: [] };
}
function appendLog(entry) {
  fs.mkdirSync(path.dirname(logPath()), { recursive: true });
  withFileLock(logPath(), () => {
    const j = readLog();
    j.deliveries.push(entry);
    j.deliveries = j.deliveries.slice(-MAX_LOG);
    writeJsonAtomic(logPath(), j);
  });
}

const yymmdd = (d = new Date()) => `${String(d.getFullYear()).slice(2)}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;

/** 传票读到的开庭时间登记成项目期限（未核验）；同日已有未结的开庭期限不重复登记。返回 {deadline|null, notes[]}。 */
export function registerHearing(root, h, court = '', { ocrEngine = '' } = {}) {
  const notes = [];
  if (!h?.date) return { deadline: null, notes };
  const exists = (deadlinesOf(root) || []).some((x) => (x.status || 'open') === 'open' && x.date === h.date && /开庭/.test(x.title || ''));
  if (exists) return { deadline: null, notes: [`开庭期限 ${h.date} 已登记过，未重复登记`] };
  try {
    const r = deadlineSave(root, { title: `开庭${h.time ? ` ${h.time}` : ''}${court || h.place ? `（${[court, h.place].filter(Boolean).join(' ')}）` : ''}`, date: h.date, source: 'court' });
    if (ocrEngine) notes.push(`开庭时间是 OCR（${ocrEngine}）识别的，数字可能认错，务必回传票原件核对后再标已核验`);
    return { deadline: { id: r.saved.id, title: r.saved.title, date: r.saved.date }, notes };
  } catch (e) { return { deadline: null, notes: [`开庭期限登记失败：${e.message}`] }; }
}

// ---------------------------------------------------------------- 主流程

/**
 * 处理一条法院短信。
 * @param {object} args { text 短信原文, case_number? 手动指定案号, verify_last4?/verify_type? 本次改用的核验码（不落盘）, dry_run? 只解析+匹配+取清单不下载, force? 同一送达重复处理 }
 * @param {object} opts { fetchImpl?, wait?, ocrImpl?, pdfTextImpl? }（自检注入）
 */
export async function courtFetch(args = {}, { fetchImpl = globalThis.fetch, wait = sleep, ocrImpl = ocrPdf, pdfTextImpl = pdfText } = {}) {
  const sms = parseSms(args.text);
  const notes = [];
  const caseNo = normCaseNo(args.case_number) || sms.case_numbers[0] || '';
  if (sms.case_numbers.length > 1 && !args.case_number) notes.push(`短信里有多个案号（${sms.case_numbers.join('、')}），按第一个处理；不对请带 case_number 重发`);
  const skipped = sms.links.filter((l) => !l.official).map((l) => l.host);
  if (skipped.length) notes.push(`未打开非官方域名的链接：${[...new Set(skipped)].join('、')}（只认 ${ZXFW_HOST}，防钓鱼）`);
  const hits = caseNo ? matchProjects(caseNo) : [];
  const match = { status: hits.length === 1 ? 'unique' : hits.length ? 'multiple' : 'none', projects: hits.map((h) => ({ id: h.project.id, name: h.project.name, folder: h.project.folder, via: h.via })) };
  const base = { sms: { court: sms.court, recipient: sms.recipient, case_numbers: sms.case_numbers }, case_number: caseNo, match, notes };

  const link = sms.links.find((l) => l.official);
  const params = link && linkParams(link.url);
  if (!params) {
    notes.push(link ? '送达链接参数不完整（缺 qdbh/sdbh/sdsin），请复制完整短信' : `短信里没有 ${ZXFW_HOST} 的送达链接：可能是其他送达平台或纯文字通知，请自行下载后放进诉讼中转站`);
    return { ...base, status: 'no_link', documents: [] };
  }
  if (!args.force && !args.dry_run) {
    const prev = readLog().deliveries.find((d) => d.sdbh === params.sdbh && d.status === 'done');
    if (prev) return { ...base, status: 'duplicate', previous: prev, documents: prev.documents || [] };
  }
  if (typeof fetchImpl !== 'function') throw new UserError('当前 Node 没有 fetch（需 Node 18 及以上）');

  // 1) 取清单；要求核验时用后四位核验一次再取（核验码错了不反复试，免得触发平台锁定）
  const http = client(fetchImpl, wait);
  let list = await http.post('getWsListBySdbhNew', params);
  let identity = 'not_required';
  if (!isOk(list) || !Array.isArray(list.data) || !list.data.length) {
    const gate = needsIdentity(list) ? { data: true } : await http.post('getSfhyKg', params).catch(() => null);
    if (needsIdentity(list) || gate?.data === true || gate?.data === 'true') {
      const override = /^[0-9Xx]{4}$/.test(String(args.verify_last4 || '')) ? { type: args.verify_type === 'zjhm' ? 'zjhm' : 'sjhm', last4: String(args.verify_last4).toUpperCase() } : null;
      const code = override || courtVerifyCode();
      if (!code) {
        notes.push('平台要求输入受送达人手机号（或证件号）后四位：请在设置里填写（lawdesk_settings 的 court_verify），或本次带 verify_last4 重发');
        return { ...base, status: 'needs_verify', documents: [] };
      }
      const chk = await http.post('checkSdryxx', { ...params, jylx: code.type, jyz: code.last4 });
      if (!isOk(chk)) {
        identity = 'rejected';
        notes.push(`身份核验未通过（${msgOf(chk) || `code ${chk?.code}`}）。受送达人可能不是设置里的号码（如短信发给客户），请确认实际接收短信的手机号后四位，带 verify_last4 重发`);
        return { ...base, status: 'verify_rejected', identity, documents: [] };
      }
      identity = `verified_${code.type}`;
      list = await http.post('getWsListBySdbhNew', params);
    }
  }
  if (!isOk(list) || !Array.isArray(list.data)) {
    notes.push(`法院平台未返回文书清单（${msgOf(list) || `code ${list?.code}`}）：链接可能已过期，请在手机上直接打开短信链接`);
    return { ...base, status: 'list_failed', identity, documents: [] };
  }
  const docs = list.data.filter((d) => d && d.wjlj);
  const court = sms.court || docs.find((d) => d.c_fymc)?.c_fymc || '';
  const finalCase = caseNo || docs.map((d) => normCaseNo(d.c_wsmc)).find(Boolean) || '';
  if (!caseNo && finalCase) { base.case_number = finalCase; Object.assign(base.match, (() => { const h = matchProjects(finalCase); return { status: h.length === 1 ? 'unique' : h.length ? 'multiple' : 'none', projects: h.map((x) => ({ id: x.project.id, name: x.project.name, folder: x.project.folder, via: x.via })) }; })()); }
  if (args.dry_run) {
    return { ...base, status: 'dry_run', identity, court, documents: docs.map((d) => ({ name: d.c_wsmc || '', type: docType(d.c_wsmc) })) };
  }

  // 2) 下载到诉讼公共中转站的本次送达目录
  const stg = sharedStagingDir('litigation');
  const folder = cleanName(`法院送达_${yymmdd()}_${base.case_number || params.sdbh.slice(0, 8)}`);
  const dir = path.join(stg, folder);
  fs.mkdirSync(dir, { recursive: true });
  const documents = [];
  for (const d of docs) {
    const item = { name: d.c_wsmc || '', type: '', file: '', ok: false };
    try {
      if (!/^https?:\/\//i.test(d.wjlj)) throw new Error('下载地址不合法');
      const buf = await http.download(d.wjlj);
      const hint = `.${String(d.c_wjgs || '').toLowerCase().replace(/^\./, '')}`;
      const ext = sniffExt(buf, hint);
      if (!ext) throw new Error('下载到的不是文书文件（可能是错误页或链接过期）');
      const tmp = path.join(dir, `.dl-${process.pid}-${documents.length}${ext}`);
      fs.writeFileSync(tmp, buf);
      const pt = ext === '.pdf' ? pdfTextImpl(tmp) : { ran: false, text: '' };
      let text = hasText(pt.text) ? pt.text : '';
      item.text_status = text ? 'ok' : pt.ran ? 'empty' : ext === '.pdf' ? 'no_tool' : 'not_pdf';
      // 文字层读不出：传票（要开庭时间）和文书名认不出类型的，本机 OCR 前两页；判决书等长文书不跑，省时间
      const nameType = docType(d.c_wsmc);
      if (!text && ext === '.pdf' && (!nameType || nameType === '传票')) {
        const o = await ocrImpl(tmp, { pages: 2 });
        if (hasText(o.text)) { text = o.text; item.text_status = 'ocr'; item.ocr_engine = o.engine; }
        else { item.ocr_error = o.error || 'OCR 没识别出文字'; if (o.needs_auth) item.ocr_needs_auth = true; }
      }
      item.type = docType(d.c_wsmc, text);
      if (item.type === '传票') item.hearing = hearingOf(text);
      if (text) { const info = caseInfoOf(text); if (hasInfo(info)) item.info = info; } // 留在中转站时「据此新建项目」预填当事人、案由
      let name = docFileName(d, item.type, item.hearing, ext);
      for (let n = 2; fs.existsSync(path.join(dir, name)); n++) name = docFileName(d, item.type, item.hearing, `-${n}${ext}`);
      fs.renameSync(tmp, path.join(dir, name));
      Object.assign(item, { file: name, rel: `${folder}/${name}`, size: buf.length, text_read: !!text, ok: true });
    } catch (e) {
      item.error = String(e?.message || e).slice(0, 160);
    }
    documents.push(item);
  }
  const got = documents.filter((x) => x.ok);
  if (!got.length) { try { fs.rmdirSync(dir); } catch { /* 留着空目录也无妨 */ } }

  // 3) 案号唯一命中 → 归集进项目（走公共中转站批次，可撤销）；传票登记开庭期限
  let collected = null;
  let deadline = null;
  const hit = base.match.status === 'unique' ? matchProjects(base.case_number)[0]?.project : null;
  if (hit && got.length) {
    collected = sharedCollect('litigation', got.map((x) => ({ rel: x.rel, project: hit.id || hit.folder, dest: courtDestFor(hit.root, x.file, { party: PARTY_TYPES.has(x.type) }), date_prefix: true })), { by: 'court' });
    for (const it of collected.items) {
      const doc = got.find((x) => x.rel === it.rel);
      if (doc) doc.placed = `${it.dest}/${it.new_name}`;
    }
    for (const e of collected.errors) notes.push(`归集失败：${e.rel}（${e.error}），文件留在诉讼中转站`);
    const summons = got.find((x) => x.type === '传票' && x.hearing?.date);
    if (summons) {
      const h = registerHearing(hit.root, summons.hearing, court, { ocrEngine: summons.text_status === 'ocr' ? summons.ocr_engine : '' });
      deadline = h.deadline;
      notes.push(...h.notes);
    } else if (got.some((x) => x.type === '传票')) {
      const s0 = got.find((x) => x.type === '传票');
      if (s0.ocr_needs_auth) {
        notes.push(`传票读不出文字，${s0.ocr_error}：请向用户提示在 设置 → 文档识别 开启「允许上传云端 OCR」后重试（或调 lawdesk_settings 设 allow_cloud_ocr=true）；不同意上传就打开传票看图核对后登记`);
      } else {
        const why = s0.ocr_error ? `PDF 读不出文字，OCR 识别也没成：${s0.ocr_error}` : s0.text_status === 'ocr' ? `已用 ${s0.ocr_engine} 识别，但没找到「应到时间」` : '传票里没找到「应到时间」';
        notes.push(`有传票但没读到开庭时间（${why}）：请打开传票看图核对后用 deadline_save 登记开庭期限`);
      }
    }
  }
  if (got.length && !collected) {
    notes.push(base.match.status === 'multiple'
      ? '案号对上了多个项目，文件留在诉讼中转站：请在看板这条送达上点「归入已有项目」选定（或 court_place 带 project）'
      : `案件库里没有案号 ${base.case_number || '（未识别）'} 的项目：文件留在诉讼中转站。新案件在看板这条送达上点「据此新建诉讼项目」；同一案件进了新程序（二审、执行换了案号）点「归入已有项目」（对话里用 court_prefill → 用户确认 → court_place）`);
  }

  const status = got.length === documents.length && documents.length ? 'done' : got.length ? 'partial' : 'download_failed';
  const strip = ({ rel, ...x }) => x;
  appendLog({ at: nowIso(), sdbh: params.sdbh, court, case_number: base.case_number, status, identity, folder,
    project: hit ? hit.folder : '', batch: collected?.batch || null, deadline: deadline?.id || null, documents: documents.map(strip) });
  return { ...base, status, identity, court, staging_dir: stg, folder, documents: documents.map(strip), collected: collected && { batch: collected.batch, moved: collected.moved, project: hit.name, project_id: hit.id }, deadline };
}

/** courtFetch 的结果 → 收件条目里记的送达摘要（看板送达弹窗、留在中转站后的建项目/归入用）。 */
export function courtMetaOf(r) {
  const dupProjFolder = r.status === 'duplicate' ? (r.previous?.project || '') : '';
  const matchedPrev = dupProjFolder
    ? (r.match?.projects || []).find((x) => x.folder === dupProjFolder || x.name === dupProjFolder)
    : null;
  const project = r.collected?.project || matchedPrev?.name || dupProjFolder || '';
  const projectId = r.collected?.project_id || matchedPrev?.id || '';
  const batch = r.collected?.batch || (dupProjFolder ? r.previous?.batch || '' : '');
  return {
    status: r.status, court: r.court || r.sms?.court || '', case_number: r.case_number || '',
    documents: (r.documents || []).length, project, project_id: projectId, batch,
    deadline: r.deadline ? `${r.deadline.date} ${r.deadline.title}` : '', notes: r.notes || [], error: r.error || '',
    folder: (r.collected || dupProjFolder) ? '' : r.folder || r.previous?.folder || '',
    match: r.match?.status || '', candidates: (r.match?.projects || []).map((x) => ({ id: x.id, name: x.name })),
  };
}

/** 改台账里某次送达（按中转站目录名找最近一条）：留在中转站的批次后来归了项目时补记项目与批次。 */
export function courtLogUpdate(folder, patch) {
  if (!folder || !fs.existsSync(logPath())) return null;
  return withFileLock(logPath(), () => {
    const j = readLog();
    const d = [...j.deliveries].reverse().find((x) => x.folder === folder);
    if (!d) return null;
    Object.assign(d, patch);
    writeJsonAtomic(logPath(), j);
    return d;
  });
}

/** 某次送达的台账条目：先按目录名，再按案号（只取目录还在中转站里的那条）。 */
export function courtLogFind({ folder = '', case_number = '' } = {}) {
  const list = readLog().deliveries.slice().reverse();
  const stg = sharedStagingDir('litigation');
  const alive = (d) => d.folder && fs.existsSync(path.join(stg, d.folder));
  if (folder) { const d = list.find((x) => x.folder === folder); if (d) return d; }
  const key = case_number ? caseKey(case_number) : '';
  return key ? list.find((x) => x.case_number && caseKey(x.case_number) === key && alive(x)) || null : null;
}

/** 最近的送达台账（看板/对话查「最近收到哪些法院文书」）。 */
export function courtLog(limit = 20) {
  return readLog().deliveries.slice(-limit).reverse();
}
