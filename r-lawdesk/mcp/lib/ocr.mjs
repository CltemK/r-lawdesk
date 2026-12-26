// 文档识别（OCR）统一引擎层：支持三路径自由切换与顺延回退。
//   1. cloud_paddle：飞桨星河社区 PaddleOCR 云端异步任务 API（/api/v2/ocr/jobs）
//      单文档默认限 100 页（超出自动切片上传并按原页码回填），本地上传限 50 MB；需访问令牌与允许云端上传。
//   2. cloud_mineru：MinerU 云端命令行（mineru-open-api flash-extract，免 token 限 20 页 / 10 MB，配 Token 可扩大）。
//   3. local_mineru：本机 MinerU CLI（4.x 为「server start + parse」，2.x 为单命令），纯离线不上传。
// 原件先复制到临时目录、改英文名再处理（规避 Windows 中文路径问题）；子进程异步；临时文件即删。

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { assertSafeRemoteUrl, getConfig, HOME, paddleToken, readJson, today, withFileLock, writeJsonAtomic } from './store.mjs';

const WIN = process.platform === 'win32';
const isCmd = (f) => /\.(cmd|bat)$/i.test(f);

/** 解析 npm 生成的 .cmd 包装器中的 JS 入口，以便绕过 cmd.exe 用 Node 直调。 */
function resolveCmdNodeEntry(cmdPath) {
  try {
    const head = fs.readFileSync(cmdPath, 'utf8').slice(0, 1500);
    const m = /"%~?dp0\\?([^"\r\n]+?\.(?:mjs|cjs|js))"/i.exec(head) || /%dp0%\\?([^"\r\n\s]+?\.(?:mjs|cjs|js))/i.exec(head);
    if (!m) return '';
    const entry = path.resolve(path.dirname(cmdPath), m[1]);
    return fs.existsSync(entry) && fs.statSync(entry).isFile() ? entry : '';
  } catch {
    return '';
  }
}

/** 按 cross-spawn 规范转义 Windows cmd.exe 参数（配合 windowsVerbatimArguments:true，禁用 shell:true）。 */
export function escapeCmdArg(arg) {
  let s = String(arg ?? '').replace(/[\r\n]+/g, ' ');
  s = `"${s.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\*)$/, '$1$1')}"`;
  return s.replace(/[()%!^"<>&|]/g, '^$&');
}

function escapeCmdBin(bin) {
  return `"${String(bin || '').replace(/"/g, '')}"`.replace(/[()%!^"<>&|]/g, '^$&');
}

export function spawnSafe(cmd, args = [], opts = {}) {
  if (WIN && isCmd(cmd)) {
    const jsEntry = resolveCmdNodeEntry(cmd);
    if (jsEntry) {
      return spawn(process.execPath, [jsEntry, ...args], { ...opts, windowsHide: true, shell: false });
    }
    const line = [escapeCmdBin(cmd), ...args.map(escapeCmdArg)].join(' ');
    return spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `"${line}"`], {
      ...opts,
      windowsHide: true,
      shell: false,
      windowsVerbatimArguments: true,
    });
  }
  return spawn(cmd, args, { ...opts, windowsHide: true, shell: false });
}

export const OCR_ENGINES = ['cloud_paddle', 'cloud_mineru', 'local_mineru'];
export const DEFAULT_PADDLE_ENDPOINT = 'https://paddleocr.aistudio-app.com/api/v2/ocr/jobs';
export const DEFAULT_PADDLE_MODEL = 'PaddleOCR-VL-1.8';
export const PADDLE_MAX_BYTES = 50 * 1024 * 1024;
const OCR_USAGE_FILE = () => path.join(HOME, 'ocr-usage.json');

/** 找可执行文件：PATH + npm/pip 常见全局目录。按目录先后找，同一目录内 Windows 先认 .exe。 */
export function findBin(bin) {
  const extra = WIN
    ? [
      process.env.APPDATA && path.join(process.env.APPDATA, 'npm'),
      process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs', 'Python'),
      path.join(os.homedir(), '.local', 'bin'),
      'C:\\Program Files\\LibreOffice\\program',
    ]
    : ['/usr/local/bin', '/opt/homebrew/bin', path.join(os.homedir(), '.local', 'bin'), path.join(os.homedir(), '.npm-global', 'bin')];
  const exts = WIN ? ['.exe', '.cmd', '.com'] : [''];
  const dirs = [...String(process.env.PATH || '').split(path.delimiter), ...extra].filter(Boolean);
  for (const d of dirs) {
    for (const e of exts) {
      const f = path.join(d, bin + e);
      try { if (fs.statSync(f).isFile()) return f; } catch { /* 下一个 */ }
    }
  }
  return '';
}

/** 起子进程并收集输出（超时即杀；binary=true 时 stdout 为原始字节 Buffer；input 写进 stdin）。 */
export function run(cmd, args, { timeout = 60000, cwd, binary = false, input } = {}) {
  return new Promise((resolve) => {
    const chunks = [];
    let err = '';
    let done = false;
    let child;
    try {
      child = spawnSafe(cmd, args, { cwd });
    } catch (e) {
      resolve({ code: -1, stdout: '', stderr: String(e?.message || e) });
      return;
    }
    child.stdin?.on('error', () => { /* 子进程不读 stdin 就退出时的 EPIPE */ });
    if (input !== undefined) { try { child.stdin?.end(input); } catch { /* */ } } else { try { child.stdin?.end(); } catch { /* */ } }
    const timer = setTimeout(() => { if (!done) { try { child.kill(); } catch { /* */ } } }, timeout);
    child.stdout?.on('data', (b) => { chunks.push(b); });
    child.stderr?.on('data', (b) => { err += b; });
    const finish = (code, extra = '') => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      const buf = Buffer.concat(chunks);
      resolve({ code, stdout: binary ? buf : buf.toString('utf8'), stderr: (err + extra).slice(-2000) });
    };
    child.on('error', (e) => finish(-1, String(e?.message || e)));
    child.on('close', (code, signal) => finish(signal ? -2 : code, signal ? `（超时 ${Math.round(timeout / 1000)} 秒被终止）` : ''));
  });
}

/** OCR 结果常在汉字之间夹空格（「应 到 时 间」），去掉，好让关键词与正则能命中。 */
export function tidyCjk(text) {
  return String(text || '')
    .replace(/(?<=[一-龥（）：，。、])[ \t]+(?=[一-龥（）：，。、\d])/g, '')
    .replace(/(?<=\d)[ \t]+(?=[一-龥（）：])/g, '');
}

let mineruVer = null;
/** 本机 mineru 版本信息（缓存一次）。 */
export async function mineruVersionInfo(bin) {
  if (!bin) return { major: 0, text: '' };
  if (mineruVer?.bin !== bin) {
    const r = await run(bin, ['--version'], { timeout: 15000 });
    const raw = `${r.stdout}\n${r.stderr}`.trim();
    const m = /(\d+)\.(\d+)(?:\.(\d+))?/.exec(raw);
    mineruVer = { bin, major: m ? Number(m[1]) : 0, text: m ? m[0] : raw.split(/\r?\n/)[0]?.slice(0, 40) || '' };
  }
  return { major: mineruVer.major, text: mineruVer.text };
}

async function mineruMajor(bin) {
  return (await mineruVersionInfo(bin)).major;
}

export function hasMineruToken() {
  return !!String(process.env.MINERU_TOKEN || '').trim() || fs.existsSync(path.join(os.homedir(), '.mineru', 'config.yaml'));
}

// ---------------------------------------------------------------- 用量计数（本地估算）

export function readOcrUsage() {
  const d = today();
  const j = readJson(OCR_USAGE_FILE(), null);
  if (!j || j.date !== d) return { date: d, cloud_paddle: 0, cloud_mineru: 0, local_mineru: 0 };
  return {
    date: d,
    cloud_paddle: Number(j.cloud_paddle) || 0,
    cloud_mineru: Number(j.cloud_mineru) || 0,
    local_mineru: Number(j.local_mineru) || 0,
  };
}

export function recordOcrUsage(engine, pages = 1) {
  const n = Math.max(0, Math.round(Number(pages) || 0));
  if (!n || !OCR_ENGINES.includes(engine)) return;
  try {
    const file = OCR_USAGE_FILE();
    withFileLock(file, () => {
      const cur = readOcrUsage();
      cur[engine] = (cur[engine] || 0) + n;
      writeJsonAtomic(file, cur);
    });
  } catch { /* 用量统计失败不影响识别 */ }
}

// ---------------------------------------------------------------- Python PDF 页数与分片（无 poppler 时也可分片上传）

let pyPdfCache = null;
export async function detectPythonPdf(pythonBin = '') {
  const py = pythonBin || findBin('python') || findBin('python3');
  if (!py) return { ok: false, bin: '', lib: '' };
  if (pyPdfCache?.bin === py && Date.now() - pyPdfCache.at < 60_000) return pyPdfCache.res;
  const r = await run(py, ['-c', 'import importlib.util,json; print(json.dumps({"pypdf":bool(importlib.util.find_spec("pypdf")),"fitz":bool(importlib.util.find_spec("fitz"))}))'], { timeout: 10000 });
  let lib = '';
  try {
    const info = JSON.parse(String(r.stdout || '').trim().split(/\r?\n/).pop() || '{}');
    lib = info.pypdf ? 'pypdf' : info.fitz ? 'fitz' : '';
  } catch { lib = ''; }
  const res = { ok: !!lib, bin: py, lib };
  pyPdfCache = { bin: py, at: Date.now(), res };
  return res;
}

const PY_COUNT_PDF = [
  'import sys',
  'p = sys.argv[1]',
  'try:',
  '    from pypdf import PdfReader',
  '    print(len(PdfReader(p).pages))',
  'except Exception:',
  '    import fitz',
  '    d = fitz.open(p)',
  '    print(d.page_count)',
].join('\n');

const PY_SLICE_PDF = [
  'import sys',
  'src, dst, a, b = sys.argv[1], sys.argv[2], int(sys.argv[3]), int(sys.argv[4])',
  'try:',
  '    from pypdf import PdfReader, PdfWriter',
  '    r = PdfReader(src)',
  '    w = PdfWriter()',
  '    total = len(r.pages)',
  '    for i in range(max(1, a) - 1, min(total, b)):',
  '        w.add_page(r.pages[i])',
  '    with open(dst, "wb") as f: w.write(f)',
  '    print(len(w.pages))',
  'except Exception:',
  '    import fitz',
  '    d = fitz.open(src)',
  '    out = fitz.open()',
  '    out.insert_pdf(d, from_page=max(0, a - 1), to_page=min(d.page_count - 1, b - 1))',
  '    out.save(dst)',
  '    print(out.page_count)',
].join('\n');

export async function countPdfPages(file, { pdfinfoBin = '', pythonBin = '' } = {}) {
  const pi = pdfinfoBin || findBin('pdfinfo');
  if (pi) {
    const r = await run(pi, [file], { timeout: 20000 });
    const m = /Pages:\s+(\d+)/.exec(String(r.stdout || ''));
    if (m) return Number(m[1]);
  }
  const py = pythonBin || findBin('python') || findBin('python3');
  if (py) {
    const r = await run(py, ['-c', PY_COUNT_PDF, file], { timeout: 20000 });
    const n = Number(String(r.stdout || '').trim().split(/\r?\n/).pop());
    if (r.code === 0 && Number.isInteger(n) && n > 0) return n;
  }
  return 0;
}

export async function slicePdf(file, fromPage, toPage, outPath, { pythonBin = '' } = {}) {
  const py = pythonBin || findBin('python') || findBin('python3');
  if (!py) return { ok: false, pages: 0, error: '本机没有 Python（无法对超页 PDF 自动切片）' };
  const r = await run(py, ['-c', PY_SLICE_PDF, file, outPath, String(fromPage), String(toPage)], { timeout: 60000 });
  const n = Number(String(r.stdout || '').trim().split(/\r?\n/).pop());
  if (r.code === 0 && fs.existsSync(outPath) && Number.isInteger(n) && n > 0) return { ok: true, pages: n, error: '' };
  return { ok: false, pages: 0, error: lastLines(r) || 'PDF 分片失败（需安装 pypdf 或 PyMuPDF）' };
}

// ---------------------------------------------------------------- 工具与优先级状态

/** OCR 全引擎就绪情况（兼容旧字段 mineru / open_api / cloud_allowed）。 */
export function ocrTools() {
  const cfg = getConfig();
  const o = cfg.ocr || {};
  const pad = o.paddle || {};
  const tk = paddleToken();
  return {
    mineru: findBin('mineru'),
    open_api: findBin('mineru-open-api'),
    mineru_token: hasMineruToken(),
    cloud_allowed: cfg.allow_cloud_ocr === true,
    paddle_configured: !!tk,
    paddle_endpoint: pad.endpoint || DEFAULT_PADDLE_ENDPOINT,
    paddle_model: pad.model || DEFAULT_PADDLE_MODEL,
    paddle_max_pages: pad.max_pages_per_doc || 100,
    paddle_daily_limit: pad.daily_limit || 60000,
    paddle_use_orientation: pad.use_orientation === true,
    paddle_use_unwarping: pad.use_unwarping === true,
    paddle_use_chart: pad.use_chart === true,
    primary: OCR_ENGINES.includes(o.primary) ? o.primary : 'local_mineru',
    primary_set: o.primary_set === true,
    fallback: o.fallback !== false,
    order: Array.isArray(o.order) && o.order.length ? o.order : [...OCR_ENGINES],
  };
}

/** 根据 tools 计算实际尝试顺序；兼容单测注入的旧版 {mineru, open_api, cloud_allowed} 对象。 */
export function resolveOcrOrder(t) {
  const isLegacy = !Array.isArray(t?.order) && !t?.primary_set && t?.paddle_configured === undefined;
  let order;
  if (isLegacy) {
    order = ['local_mineru', 'cloud_mineru', 'cloud_paddle'];
  } else {
    const raw = Array.isArray(t?.order) ? t.order : [];
    order = [];
    if (OCR_ENGINES.includes(t?.primary)) order.push(t.primary);
    for (const k of raw) if (OCR_ENGINES.includes(k) && !order.includes(k)) order.push(k);
    for (const k of OCR_ENGINES) if (!order.includes(k)) order.push(k);
  }
  return t?.fallback === false ? order.slice(0, 1) : order;
}

const isEngineReady = (id, t) => {
  if (id === 'cloud_paddle') return !!(t.paddle_configured && t.cloud_allowed);
  if (id === 'cloud_mineru') return !!(t.open_api && t.cloud_allowed);
  if (id === 'local_mineru') return !!t.mineru;
  return false;
};

/** 没法识别时的原因（''＝能识别）：{reason, needs_auth}。 */
export function ocrMissing(t) {
  const order = resolveOcrOrder(t);
  if (order.some((id) => isEngineReady(id, t))) return { reason: '', needs_auth: false };
  const cloudConfigured = order.filter((id) => (id === 'cloud_paddle' && t.paddle_configured) || (id === 'cloud_mineru' && t.open_api));
  if (cloudConfigured.length && !t.cloud_allowed) {
    const names = cloudConfigured.map((id) => (id === 'cloud_paddle' ? '云端 PaddleOCR' : '云端 MinerU')).join('、');
    return { reason: `已配置${names}，但「允许上传云端 OCR」尚未开启（在 设置 → 文档识别 中打开即可直接识别）`, needs_auth: true };
  }
  if (t.fallback === false) {
    const label = { cloud_paddle: '云端 PaddleOCR', cloud_mineru: '云端 MinerU', local_mineru: '本地 MinerU' }[order[0]] || order[0];
    return { reason: `当前优先引擎「${label}」尚未就绪，且已关闭自动回退`, needs_auth: false };
  }
  return { reason: '三种 OCR 引擎均未就绪（可在 设置 → 文档识别 配置云端 PaddleOCR 令牌、云端 MinerU 或本地 MinerU）', needs_auth: false };
}

function walkFiles(dir, pred, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walkFiles(p, pred, out);
    else if (pred(e.name)) out.push(p);
  }
  return out;
}

const enough = (t) => String(t || '').replace(/\s+/g, '').length >= 20;
const lastLines = (r) => (String(r.stderr || '').trim() || String(r.stdout || '').trim() || `退出码 ${r.code}`).split(/\r?\n/).slice(-2).join(' ').slice(0, 200);
const mimeOf = (file) => {
  const ext = path.extname(file).toLowerCase();
  if (ext === '.pdf') return 'application/pdf';
  if (ext === '.png') return 'image/png';
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  if (ext === '.webp') return 'image/webp';
  if (ext === '.bmp') return 'image/bmp';
  if (ext === '.tif' || ext === '.tiff') return 'image/tiff';
  return 'application/octet-stream';
};

// ---------------------------------------------------------------- 云端 PaddleOCR 客户端

function extractMarkdownListFromObj(obj, out) {
  if (!obj || typeof obj !== 'object') return;
  const list = obj.result?.layoutParsingResults || obj.layoutParsingResults || obj.data?.layoutParsingResults;
  if (Array.isArray(list)) {
    for (const item of list) {
      const text = typeof item?.markdown?.text === 'string'
        ? item.markdown.text
        : typeof item?.markdown === 'string'
          ? item.markdown
          : '';
      out.push(tidyCjk(text));
    }
    return;
  }
  if (typeof obj.markdown?.text === 'string') { out.push(tidyCjk(obj.markdown.text)); return; }
  if (typeof obj.markdown === 'string') { out.push(tidyCjk(obj.markdown)); return; }
  if (typeof obj.result?.markdown === 'string') { out.push(tidyCjk(obj.result.markdown)); }
}

/** 解析 PaddleOCR 异步任务返回的 jsonUrl（兼容 JSONL 逐行与整份 JSON）。 */
export function parsePaddleJsonl(raw) {
  const text = String(raw || '').trim();
  if (!text) return [];
  const out = [];
  try {
    const whole = JSON.parse(text);
    extractMarkdownListFromObj(whole, out);
    return out;
  } catch { /* 按 JSONL 逐行解析 */ }
  for (const line of text.split(/\r?\n/)) {
    const s = line.trim();
    if (!s) continue;
    try { extractMarkdownListFromObj(JSON.parse(s), out); } catch { /* 跳过非 JSON 行 */ }
  }
  return out;
}

const sleep = (ms) => new Promise((res) => setTimeout(res, ms));

/** 提交单个文件（PDF ≤100 页或单张图片）到飞桨 PaddleOCR 异步 API 并等待结果。 */
async function paddleSubmitOne(filePath, { endpoint, model, token, optionalPayload, fetchImpl = globalThis.fetch, onProgress = null, pollTimeoutMs = 600_000 }) {
  if (!fetchImpl) throw new Error('当前 Node 环境不支持 fetch');
  const buf = fs.readFileSync(filePath);
  if (buf.length > PADDLE_MAX_BYTES) {
    throw new Error(`文件 ${(buf.length / 1048576).toFixed(1)} MB，超出飞桨本地上传上限 50 MB`);
  }
  const form = new FormData();
  form.append('file', new Blob([buf], { type: mimeOf(filePath) }), path.basename(filePath));
  form.append('model', model || DEFAULT_PADDLE_MODEL);
  if (optionalPayload && Object.keys(optionalPayload).length) {
    form.append('optionalPayload', JSON.stringify(optionalPayload));
  }
  const allowLocalHttp = fetchImpl !== globalThis.fetch;
  assertSafeRemoteUrl(endpoint, { allowLocalHttp });
  const headers = { Authorization: `bearer ${token}` };
  const subRes = await fetchImpl(endpoint, { method: 'POST', headers, body: form, redirect: 'error', signal: AbortSignal.timeout(120_000) });
  const subText = await subRes.text();
  let subJson = null;
  try { subJson = JSON.parse(subText); } catch { /* */ }
  if (!subRes.ok || (subJson?.code !== undefined && subJson.code !== 0) || (subJson?.errorCode !== undefined && subJson.errorCode !== 0)) {
    const msg = subJson?.msg || subJson?.errorMsg || subText.slice(0, 180) || `HTTP ${subRes.status}`;
    throw new Error(`PaddleOCR 提交失败（${subRes.status}）：${msg}`);
  }
  const jobId = subJson?.data?.jobId || subJson?.jobId;
  if (!jobId) throw new Error(`PaddleOCR 未返回 jobId：${subText.slice(0, 180)}`);

  const statusUrl = `${endpoint.replace(/\/+$/, '')}/${encodeURIComponent(jobId)}`;
  assertSafeRemoteUrl(statusUrl, { allowLocalHttp });
  const t0 = Date.now();
  let delay = 2000;
  while (Date.now() - t0 < pollTimeoutMs) {
    await sleep(delay);
    delay = Math.min(5000, delay + 500);
    const stRes = await fetchImpl(statusUrl, { method: 'GET', headers, redirect: 'error', signal: AbortSignal.timeout(30_000) });
    const stText = await stRes.text();
    let stJson = null;
    try { stJson = JSON.parse(stText); } catch { /* */ }
    if (!stRes.ok) {
      throw new Error(`PaddleOCR 查询失败（${stRes.status}）：${stJson?.msg || stText.slice(0, 160)}`);
    }
    const data = stJson?.data || stJson || {};
    const state = String(data.state || data.status || '').toLowerCase();
    if (onProgress && data.extractProgress) onProgress({ jobId, state, ...data.extractProgress });
    if (state === 'failed' || state === 'error') {
      throw new Error(`PaddleOCR 任务失败：${data.errorMsg || data.error || stJson?.msg || '未知错误'}`);
    }
    if (state === 'done' || state === 'completed' || state === 'success') {
      const jsonUrl = data.resultUrl?.jsonUrl || data.jsonUrl || '';
      const mdUrl = data.resultUrl?.markdownUrl || data.markdownUrl || '';
      if (jsonUrl) {
        assertSafeRemoteUrl(jsonUrl, { allowLocalHttp });
        const jr = await fetchImpl(jsonUrl, { redirect: 'error', signal: AbortSignal.timeout(120_000) });
        if (jr.ok) {
          const pageMds = parsePaddleJsonl(await jr.text());
          if (pageMds.length) return pageMds;
        }
      }
      if (mdUrl) {
        assertSafeRemoteUrl(mdUrl, { allowLocalHttp });
        const mr = await fetchImpl(mdUrl, { redirect: 'error', signal: AbortSignal.timeout(120_000) });
        if (mr.ok) {
          const mdText = tidyCjk(await mr.text());
          if (mdText.trim()) return [mdText];
        }
      }
      if (data.result) {
        const inline = [];
        extractMarkdownListFromObj(data.result, inline);
        if (inline.length) return inline;
      }
      throw new Error('PaddleOCR 任务已完成但未返回解析内容');
    }
  }
  throw new Error(`PaddleOCR 轮询超时（>${Math.round(pollTimeoutMs / 1000)} 秒）`);
}

/**
 * 使用云端 PaddleOCR 解析文件（PDF 支持页范围与超 100 页自动分片，图片直传）。
 * 返回 { ok, markdown, pages: [{ page, markdown }] | null, engine: 'paddle-cloud', error }。
 */
export async function paddleOcrFile(file, { pages = null, tools = null, token = '', fetchImpl = globalThis.fetch, onProgress = null } = {}) {
  const t = tools || ocrTools();
  const tk = token || paddleToken();
  if (!tk) return { ok: false, markdown: '', pages: null, engine: '', error: '未配置 PaddleOCR 访问令牌' };
  const endpoint = String(t.paddle_endpoint || DEFAULT_PADDLE_ENDPOINT).replace(/\/+$/, '');
  const model = String(t.paddle_model || DEFAULT_PADDLE_MODEL);
  const maxPages = Math.max(1, Math.min(1000, Number(t.paddle_max_pages) || 100));
  const optionalPayload = {
    useDocOrientationClassify: t.paddle_use_orientation === true,
    useDocUnwarping: t.paddle_use_unwarping === true,
    useChartRecognition: t.paddle_use_chart === true,
  };
  const isPdf = path.extname(file).toLowerCase() === '.pdf';
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'yc-paddle-'));
  try {
    if (!isPdf) {
      const mds = await paddleSubmitOne(file, { endpoint, model, token: tk, optionalPayload, fetchImpl, onProgress });
      const md = mds.join('\n\n').trim();
      if (!md) return { ok: false, markdown: '', pages: null, engine: '', error: 'PaddleOCR 未识别出文字' };
      recordOcrUsage('cloud_paddle', 1);
      return { ok: true, markdown: md, pages: [{ page: 1, markdown: md }], engine: 'paddle-cloud', error: '' };
    }
    const total = await countPdfPages(file);
    let from = pages?.[0] ? Math.max(1, Number(pages[0])) : 1;
    let to = pages?.[1] ? Number(pages[1]) : (total || 0);
    if (total && to) to = Math.min(to, total);

    // 单片且无需裁剪（总页数 ≤ maxPages，或读不到页数）→ 直接提交
    const needFullDirect = !to || (from === 1 && total && to === total && total <= maxPages);
    if (needFullDirect && (!total || total <= maxPages)) {
      const mds = await paddleSubmitOne(file, { endpoint, model, token: tk, optionalPayload, fetchImpl, onProgress });
      const pageList = mds.map((markdown, idx) => ({ page: from + idx, markdown }));
      const joined = pageList.map((p) => p.markdown).join('\n\n').trim();
      if (!joined) return { ok: false, markdown: '', pages: null, engine: '', error: 'PaddleOCR 未识别出文字' };
      recordOcrUsage('cloud_paddle', Math.max(pageList.length, total || 1));
      return { ok: true, markdown: joined, pages: pageList, engine: 'paddle-cloud', error: '' };
    }

    // 需要裁剪页范围或超 maxPages 分片上传
    if (!to) to = from + maxPages - 1;
    const outPages = [];
    for (let a = from; a <= to; a += maxPages) {
      const b = Math.min(to, a + maxPages - 1);
      const chunkPdf = path.join(tmp, `chunk-${a}-${b}.pdf`);
      const sliced = await slicePdf(file, a, b, chunkPdf);
      if (!sliced.ok) {
        // 如果切片不可用且原文档本身 ≤ maxPages，或者页数未知（无 pdfinfo/pypdf）但文件 ≤ 15MB（如传票/短文书），退回整份上传并按页范围截取
        const fileSizeBytes = (() => { try { return fs.statSync(file).size; } catch { return 0; } })();
        if ((total && total <= maxPages) || (!total && fileSizeBytes > 0 && fileSizeBytes <= 15 * 1024 * 1024)) {
          const mds = await paddleSubmitOne(file, { endpoint, model, token: tk, optionalPayload, fetchImpl, onProgress });
          const filtered = mds.map((markdown, idx) => ({ page: idx + 1, markdown })).filter((p) => p.page >= from && p.page <= to);
          const chosen = filtered.length ? filtered : mds.slice(0, Math.max(1, to - from + 1)).map((markdown, idx) => ({ page: idx + 1, markdown }));
          const joined = chosen.map((p) => p.markdown).join('\n\n').trim();
          if (!joined) return { ok: false, markdown: '', pages: null, engine: '', error: 'PaddleOCR 未识别出文字' };
          recordOcrUsage('cloud_paddle', chosen.length);
          return { ok: true, markdown: joined, pages: chosen, engine: 'paddle-cloud', error: '' };
        }
        return { ok: false, markdown: '', pages: null, engine: '', error: `PDF 共 ${total || '?'} 页，分片失败：${sliced.error}` };
      }
      const mds = await paddleSubmitOne(chunkPdf, { endpoint, model, token: tk, optionalPayload, fetchImpl, onProgress });
      mds.forEach((markdown, idx) => outPages.push({ page: a + idx, markdown }));
      recordOcrUsage('cloud_paddle', sliced.pages || mds.length);
      try { fs.unlinkSync(chunkPdf); } catch { /* */ }
    }
    const joined = outPages.map((p) => p.markdown).join('\n\n').trim();
    if (!joined) return { ok: false, markdown: '', pages: null, engine: '', error: 'PaddleOCR 未识别出文字' };
    return { ok: true, markdown: joined, pages: outPages, engine: 'paddle-cloud', error: '' };
  } catch (e) {
    return { ok: false, markdown: '', pages: null, engine: '', error: String(e?.message || e).slice(0, 220) };
  } finally {
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* */ }
  }
}

// ---------------------------------------------------------------- 本地 MinerU

const PAGE_MARK = /<!--\s*page\s+(\d+)\s+of\s+(\d+)\s*-->/gi;

/**
 * 本机 MinerU 解析一份文件或 PDF 的一段页范围 → Markdown。
 * 4.x 输出自带页标记 `<!-- page N of M -->`；2.x 逐页调用。
 */
export async function mineruMarkdown(file, { pages, tools, waitRetry = null } = {}) {
  const t = tools || ocrTools();
  if (!t.mineru) return { ok: false, error: '本机没有 MinerU', engine: '', pages: null, markdown: '' };
  const work = path.join(HOME, 'mineru');
  fs.mkdirSync(work, { recursive: true });
  const major = await mineruMajor(t.mineru);
  const gone = (p, dir = false) => { try { fs.rmSync(p, dir ? { recursive: true, force: true } : { force: true }); } catch { /* */ } };
  if (major >= 4) {
    await run(t.mineru, ['server', 'start'], { timeout: 60000, cwd: work });
    const out = path.join(path.dirname(file), `mm-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}.md`);
    const args = ['parse', file, ...(pages ? ['-p', `${pages[0]}-${pages[1]}`] : []), '-o', out, '--wait', '540'];
    let r = await run(t.mineru, args, { timeout: 620000, cwd: work });
    for (let i = 0; i < 4 && /engine available|parse-server/i.test(`${r.stdout}\n${r.stderr}`); i++) {
      if (waitRetry) waitRetry(i + 1);
      await sleep(20000);
      r = await run(t.mineru, args, { timeout: 620000, cwd: work });
    }
    let md = '';
    try { md = fs.readFileSync(out, 'utf8'); } catch { /* */ }
    gone(out);
    if (md.trim()) {
      recordOcrUsage('local_mineru', pages ? (pages[1] - pages[0] + 1) : 1);
      return { ok: true, markdown: tidyCjk(md), pages: null, engine: 'mineru', error: '' };
    }
    return { ok: false, error: `MinerU 没有产出（${lastLines(r)}）`, engine: '', pages: null, markdown: '' };
  }
  const outs = [];
  for (const pg of pages ? Array.from({ length: pages[1] - pages[0] + 1 }, (_, i) => pages[0] + i) : [null]) {
    const out = path.join(path.dirname(file), `mm-${Date.now().toString(36)}-${outs.length}`);
    const r = await run(t.mineru, ['-p', file, '-o', out, '-m', 'ocr', '-l', 'ch', ...(pg ? ['-s', String(pg - 1), '-e', String(pg - 1)] : [])], { timeout: 600000, cwd: work });
    const mds = fs.existsSync(out) ? (fs.statSync(out).isFile() ? [out] : walkFiles(out, (n) => n.endsWith('.md'))) : [];
    const md = tidyCjk(mds.map((f) => fs.readFileSync(f, 'utf8')).join('\n'));
    gone(out, true);
    if (!md.trim()) return { ok: false, error: `MinerU 没有产出（${lastLines(r)}）`, engine: '', pages: null, markdown: '' };
    outs.push({ page: pg, markdown: md });
  }
  recordOcrUsage('local_mineru', outs.length);
  return { ok: true, markdown: '', pages: outs, engine: 'mineru', error: '' };
}

/** 把 4.x 带页标记的 Markdown 切成 {页码: 内容}。 */
export function splitPageMarkers(md) {
  const out = {};
  const text = String(md || '');
  const marks = [...text.matchAll(PAGE_MARK)];
  if (!marks.length) return null;
  const lead = text.slice(0, marks[0].index).trim();
  marks.forEach((m, i) => {
    const end = i + 1 < marks.length ? marks[i + 1].index : text.length;
    out[Number(m[1])] = `${i === 0 && lead ? `${lead}\n\n` : ''}${text.slice(m.index + m[0].length, end).trim()}`;
  });
  return out;
}

// ---------------------------------------------------------------- 云端 MinerU CLI

async function mineruCloudMarkdown(file, { pages, tools, fileSize = 0 }) {
  const bin = tools?.open_api;
  if (!bin) return { ok: false, markdown: '', pages: null, engine: '', error: '本机没有 mineru-open-api' };
  const hasTok = !!tools.mineru_token;
  const span = pages ? pages[1] - pages[0] + 1 : 0;
  const sz = fileSize || (() => { try { return fs.statSync(file).size; } catch { return 0; } })();
  if (!hasTok && (span > 20 || sz > 10 * 1024 * 1024)) {
    return { ok: false, markdown: '', pages: null, engine: '', error: 'MinerU 云端免 Token 模式限 20 页 / 10 MB（可配置 Token 或改用 PaddleOCR）' };
  }
  const tmp = path.dirname(file);
  const args = ['flash-extract', file, ...(pages ? ['--pages', `${pages[0]}-${pages[1]}`] : []), '--language', 'ch'];
  const r = await run(bin, args, { timeout: 300000, cwd: tmp });
  const md = tidyCjk(r.stdout);
  if (r.code === 0 && enough(md)) {
    recordOcrUsage('cloud_mineru', span || 1);
    return { ok: true, markdown: md, pages: null, engine: 'mineru-open-api', error: '' };
  }
  return { ok: false, markdown: '', pages: null, engine: '', error: `mineru-open-api 没识别出文字：${lastLines(r)}` };
}

// ---------------------------------------------------------------- 统一调度入口

/**
 * 按用户配置的三引擎优先级与回退策略识别一份文件（或 PDF 的 [from, to] 页范围）。
 * 返回 { ok, markdown, pages:[{page,markdown}]|null, engine:'paddle-cloud'|'mineru'|'mineru-open-api'|'', error, needs_auth }。
 */
export async function ocrMarkdown(file, { pages = null, tools = null, waitRetry = null, onProgress = null, fileSize = 0, fetchImpl = globalThis.fetch } = {}) {
  const t = tools || ocrTools();
  const miss = ocrMissing(t);
  if (miss.reason) return { ok: false, markdown: '', pages: null, engine: '', error: miss.reason, needs_auth: miss.needs_auth };
  const order = resolveOcrOrder(t);
  const errors = [];
  for (const id of order) {
    if (!isEngineReady(id, t)) continue;
    if (id === 'cloud_paddle') {
      const r = await paddleOcrFile(file, { pages, tools: t, fetchImpl, onProgress });
      if (r.ok) return { ...r, needs_auth: false };
      errors.push(`云端 PaddleOCR：${r.error}`);
    } else if (id === 'cloud_mineru') {
      const r = await mineruCloudMarkdown(file, { pages, tools: t, fileSize });
      if (r.ok) return { ...r, needs_auth: false };
      errors.push(`云端 MinerU：${r.error}`);
    } else if (id === 'local_mineru') {
      const r = await mineruMarkdown(file, { pages, tools: t, waitRetry });
      if (r.ok) return { ...r, needs_auth: false };
      errors.push(`本地 MinerU：${r.error}`);
    }
  }
  return { ok: false, markdown: '', pages: null, engine: '', error: errors.join('；') || '没有可用引擎', needs_auth: false };
}

/**
 * 识别 PDF 前 pages 页（传票/起诉状预读用）。
 * 返回 {engine: 'paddle-cloud'|'mineru'|'mineru-open-api'|'', text, error, needs_auth}。
 */
export async function ocrPdf(file, { pages = 2, tools } = {}) {
  const t = tools || ocrTools();
  const miss = ocrMissing(t);
  if (miss.reason) return { engine: '', text: '', error: miss.reason, needs_auth: miss.needs_auth };
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'yc-ocr-'));
  try {
    const src = path.join(tmp, 'in.pdf');
    fs.copyFileSync(file, src);
    const r = await ocrMarkdown(src, { pages: [1, pages], tools: t });
    if (r.ok) {
      const text = r.markdown || (r.pages || []).map((p) => p.markdown).join('\n');
      if (enough(text)) return { engine: r.engine, text, error: '', needs_auth: false };
      return { engine: '', text: '', error: `${r.engine} 识别结果为空或过短`, needs_auth: false };
    }
    return { engine: '', text: '', error: r.error, needs_auth: !!r.needs_auth };
  } finally {
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* */ }
  }
}

// ---------------------------------------------------------------- 在线状态检测与 1 页实测

// 极简白底黑字 PNG（仅用于「实测识别 1 页」，含清晰 ASCII 字符 "YC OCR"）
async function makeTestPng(tmpDir) {
  const out = path.join(tmpDir, 'probe.png');
  const py = findBin('python') || findBin('python3');
  if (py) {
    const script = [
      'import sys',
      'p = sys.argv[1]',
      'try:',
      '    import fitz',
      '    doc = fitz.open()',
      '    page = doc.new_page(width=420, height=120)',
      '    page.insert_text((36, 72), "YC LAWDESK OCR TEST 2026", fontsize=22, color=(0, 0, 0))',
      '    page.get_pixmap(dpi=144).save(p)',
      '    print("ok")',
      'except Exception:',
      '    from PIL import Image, ImageDraw',
      '    im = Image.new("RGB", (420, 120), "white")',
      '    d = ImageDraw.Draw(im)',
      '    d.text((36, 48), "YC LAWDESK OCR TEST 2026", fill="black")',
      '    im.save(p)',
      '    print("ok")',
    ].join('\n');
    const r = await run(py, ['-c', script, out], { timeout: 15000 });
    if (r.code === 0 && fs.existsSync(out)) return out;
  }
  // 兜底：1x1 白色 PNG（至少能验证提交接口与鉴权链路）
  fs.writeFileSync(out, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'));
  return out;
}

/**
 * 检测三种 OCR 引擎的当前可用状态；liveTest=true 且 target='cloud_paddle' 时提交 1 张测试图验证完整链路。
 */
export async function ocrProbe({ target = 'all', liveTest = false, fetchImpl = globalThis.fetch } = {}) {
  const cfg = getConfig();
  const t = ocrTools();
  const tk = paddleToken();
  const res = { checked_at: new Date().toISOString(), cloud_allowed: t.cloud_allowed, primary: t.primary, order: resolveOcrOrder(t), engines: {} };

  if (target === 'all' || target === 'cloud_paddle') {
    const start = Date.now();
    if (!tk) {
      res.engines.cloud_paddle = { ok: false, status: 'unconfigured', latency_ms: 0, message: '未配置飞桨访问令牌' };
    } else if (liveTest) {
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'yc-ocr-probe-'));
      try {
        const png = await makeTestPng(tmp);
        const r = await paddleOcrFile(png, { tools: t, token: tk, fetchImpl });
        const ms = Date.now() - start;
        res.engines.cloud_paddle = r.ok
          ? { ok: true, status: 'ready', latency_ms: ms, sample: r.markdown.replace(/\s+/g, ' ').slice(0, 80), message: `端到端识别成功（${(ms / 1000).toFixed(1)} 秒）` }
          : { ok: false, status: 'error', latency_ms: ms, message: r.error || '实测识别失败' };
      } finally {
        try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* */ }
      }
    } else {
      // 无损探测：用不存在的 jobId 探测网络可达性与令牌鉴权（不消耗页数额度）
      try {
        const allowLocalHttp = fetchImpl !== globalThis.fetch;
        const url = `${String(t.paddle_endpoint).replace(/\/+$/, '')}/__yc_probe_nonexistent__`;
        assertSafeRemoteUrl(url, { allowLocalHttp });
        const r = await fetchImpl(url, { method: 'GET', headers: { Authorization: `bearer ${tk}` }, redirect: 'error', signal: AbortSignal.timeout(12_000) });
        const ms = Date.now() - start;
        const bodyText = await r.text();
        let json = null;
        try { json = JSON.parse(bodyText); } catch { /* */ }
        const msg = String(json?.msg || json?.errorMsg || json?.message || bodyText.slice(0, 140) || '');
        const authFail = r.status === 401 || r.status === 403 || /unauth|invalid.{0,12}token|token.{0,12}(invalid|expired|error)|鉴权|令牌无效|无权限/i.test(msg);
        if (authFail) {
          res.engines.cloud_paddle = { ok: false, status: 'auth_error', latency_ms: ms, message: `令牌校验失败（HTTP ${r.status}）：${msg || '请检查飞桨 Access Token'}` };
        } else if (r.status >= 500) {
          res.engines.cloud_paddle = { ok: false, status: 'error', latency_ms: ms, message: `飞桨服务暂时异常（HTTP ${r.status}）：${msg}` };
        } else {
          res.engines.cloud_paddle = {
            ok: true,
            status: t.cloud_allowed ? 'ready' : 'needs_cloud_switch',
            latency_ms: ms,
            message: t.cloud_allowed
              ? `网络可达、令牌已通过初步校验（${ms} ms，未消耗页数额度）`
              : `令牌可达（${ms} ms），开启上方「允许上传云端」后即可使用`,
          };
        }
      } catch (e) {
        const ms = Date.now() - start;
        res.engines.cloud_paddle = { ok: false, status: 'error', latency_ms: ms, message: `连接飞桨接口失败：${String(e?.message || e).slice(0, 140)}` };
      }
    }
  }

  if (target === 'all' || target === 'cloud_mineru') {
    if (!t.open_api) {
      res.engines.cloud_mineru = { ok: false, status: 'unconfigured', message: '未检测到 mineru-open-api 命令行' };
    } else {
      const r = await run(t.open_api, ['version'], { timeout: 10000 });
      const ver = `${r.stdout}\n${r.stderr}`.trim().split(/\r?\n/)[0]?.slice(0, 60) || '';
      res.engines.cloud_mineru = {
        ok: r.code === 0,
        status: r.code === 0 ? (t.cloud_allowed ? 'ready' : 'needs_cloud_switch') : 'error',
        version: ver,
        token: t.mineru_token,
        message: r.code === 0
          ? `${ver || '已安装'}${t.mineru_token ? ' · 已配 Token' : ' · 免费额度（20页/10MB）'}${t.cloud_allowed ? '' : '（待开启允许云端上传）'}`
          : `命令行运行异常：${lastLines(r)}`,
      };
    }
  }

  if (target === 'all' || target === 'local_mineru') {
    if (!t.mineru) {
      res.engines.local_mineru = { ok: false, status: 'unconfigured', message: '未检测到本机 mineru CLI' };
    } else {
      const vi = await mineruVersionInfo(t.mineru);
      res.engines.local_mineru = {
        ok: true,
        status: 'ready',
        version: vi.text || '',
        major: vi.major,
        message: `已就绪${vi.text ? `（v${vi.text}）` : ''} · 纯离线不上传`,
      };
    }
  }

  res.python_pdf = await detectPythonPdf();
  res.uvx = findBin('uvx');
  res.usage = readOcrUsage();
  return res;
}
