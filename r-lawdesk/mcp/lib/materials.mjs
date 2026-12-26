// 材料索引（2026-12-09，用户提出：新进项目的材料要能扫出来、转换、登记，后续材料处理与研究直接接手）。
//
// 做什么：扫项目（或某个事项）的原件目录 → 与上次登记的索引比对，只处理新增或有变动的文件 →
//         能转的转成带溯源头的 Markdown（PDF 文本层 → 本机 MinerU；Office 走 pandoc / Python / LibreOffice）→ 写索引、登记成果。
// 不做什么：不动原件；不上传（云端识别须设置里已授权）；不做法律判断——抽取、核数、研判交给 lawdesk-material-prep 等技能。
//
// 与自带技能 lawdesk-material-prep 互通：转换件落同样的位置（<转换件根>/<原件相对路径>.md）、带同样的溯源头
//   <!-- source: 相对路径 | sha256: … | method: … | date: … --> 与页锚 <!-- 第 N 页 -->。
//   技能的 convert.py 见到同哈希转换件会直接复用；这边见到技能转好的（溯头条里 sha256 相同）也认，不重转。
//
// 索引：<项目根>/90_转换件/_清单/材料索引.json（机器用：指纹、状态、转换件位置）＋ 材料索引.md（人读：按目录/事项分组的清单）。
// 任务：一次更新是一个后台任务（一份扫描件可能要识别几分钟），进度落 <HOME>/material-progress.json、跨进程可见
//       （面板所在的辅助服务与会话里的 MCP 服务不是同一个进程）；全局一次只跑一个（锁文件记 pid，进程没了自动失效）。

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { countPdfPages, findBin, hasMineruToken, ocrMarkdown, ocrTools, resolveOcrOrder, run, splitPageMarkers, tidyCjk } from './ocr.mjs';
import { pidAlive } from './headless.mjs';
import { presetOf } from './presets.mjs';
import { HOME, getConfig, itemsOf, nowIso, pathKey, readJson, registerArtifact, resolveItem, resolveProject, today, withFileLock, writeJsonAtomic } from './store.mjs';

export const CONV_DIR = '90_转换件';
const LIST_DIR = '_清单';
const INDEX_JSON = '材料索引.json';
const INDEX_MD = '材料索引.md';
export const MATERIAL_STATUS = { converted: '已转换', pending: '待识读', failed: '转换失败', unsupported: '暂不支持', text: '文本件', dup: '重复件', indexed: '待转换' };
const CHANGE_LABEL = { new: '新增', changed: '变动', reindex: '重做', 'done-visual': '识读完成', retry: '重试' };
/** 目录角色里算「原件/来件」的：委托材料、客户提供、我方证据、对方提交、法院文件。研究、文书、报告、日程是自己写的，不进索引。 */
const MATERIAL_ROLES = new Set(['engagement', 'client_docs', 'evidence', 'opponent', 'court']);
const KIND_EXT = {
  pdf: ['.pdf'], image: ['.png', '.jpg', '.jpeg', '.bmp', '.tif', '.tiff', '.webp', '.gif', '.heic'],
  word: ['.docx', '.docm'], excel: ['.xlsx', '.xlsm'], slide: ['.pptx'],
  legacy: ['.doc', '.xls', '.ppt', '.rtf', '.wps', '.et', '.dps'],
  text: ['.txt', '.md', '.markdown', '.csv', '.json', '.xml', '.html', '.htm'],
  archive: ['.zip', '.rar', '.7z'], av: ['.mp3', '.m4a', '.wav', '.amr', '.mp4', '.mov', '.avi', '.mkv'],
};
const KIND_LABEL = { pdf: 'PDF', image: '图片', word: 'Word', excel: '表格', slide: '演示', legacy: '旧版 Office', text: '文本', archive: '压缩包', av: '音视频', other: '其他' };
const UNSUPPORTED_NOTE = { archive: '压缩包，请解压到原目录后再更新索引', av: '音视频需转写，未自动处理', other: '这种类型暂不自动转换' };
const OCR_MAX_BYTES = 150 * 1024 * 1024; // 单份扫描件/图片上限
const OCR_MAX_PAGES = 300; // 单份 PDF 自动识别页数上限，超出部分留待单独处理
const OFFICE_MAX_BYTES = 60 * 1024 * 1024;
const MAX_ATTEMPTS = 3; // 同一份转换失败这么多次后不再自动重试（文件有变动时重新计数）
const SKIP_NAMES = new Set(['thumbs.db', 'desktop.ini', '.ds_store']);
const VISUAL_RE = /待视觉识读/;

const toRel = (p) => String(p).replace(/\\/g, '/');
/** Windows 长路径：转换件路径＝原件镜像再加后缀，目录一深就容易超过 260 字符，加 \\?\ 前缀才写得进去。 */
const longPath = (p) => (process.platform === 'win32' && p.length >= 248 && !p.startsWith('\\\\?\\') ? `\\\\?\\${path.resolve(p)}` : p);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const kindOf = (ext) => Object.keys(KIND_EXT).find((k) => KIND_EXT[k].includes(ext)) || 'other';
const fmt = (iso) => (iso ? String(iso).slice(0, 16).replace('T', ' ') : '—');
const cell = (s) => String(s || '').replace(/\|/g, '／').replace(/\r?\n/g, ' ');
const lastLine = (r) => (String(r?.stderr || '').trim() || String(r?.stdout || '').trim() || `退出码 ${r?.code}`).split(/\r?\n/).slice(-2).join(' ').slice(0, 200);
/** 一页文本算不算「有文字层」：与技能 convert.py 同口径（去空白后不足 30 字、或乱码替换符过多＝没有）。 */
const textOk = (t) => String(t || '').replace(/\s+/g, '').length >= 30 && (String(t).match(/\uFFFD/g) || []).length < 5;

// ---------------------------------------------------------------- 范围与文件清单

/** 扫描范围。项目级＝matter.json 里角色属于原件的目录；事项级＝各事项的客户文件目录。给了事项就只看这一个事项。 */
function scopesOf(p, itemRel = '') {
  const layout = readJson(path.join(p.root, 'matter.json'), {})?.layout || {};
  const dirs = layout.dirs && typeof layout.dirs === 'object' ? layout.dirs : {};
  const convName = typeof dirs.converted === 'string' && dirs.converted ? dirs.converted : CONV_DIR;
  const clientDir = Array.isArray(layout.item_structure?.dirs) && layout.item_structure.dirs[0] ? layout.item_structure.dirs[0] : '01_客户文件';
  const scope = (root, item, dirList) => ({ root, item, dirs: dirList, conv: path.join(root, convName) });
  if (itemRel) {
    const { dir, rel } = resolveItem(p.id, itemRel);
    return { convName, scopes: [scope(dir, rel, [clientDir])] };
  }
  let top = Object.entries(dirs).filter(([role]) => MATERIAL_ROLES.has(role)).map(([, d]) => d);
  // 没登记角色目录的（存量卷、手改过 matter.json）：按预设的角色表
  if (!top.length) top = presetOf(p.category).directories.filter(([, role]) => MATERIAL_ROLES.has(role)).map(([d]) => d);
  const out = [];
  if (top.length) out.push(scope(p.root, '', [...new Set(top)]));
  for (const it of itemsOf(p)) out.push(scope(path.join(p.root, it.dir, it.name), it.rel, [clientDir]));
  return { convName, scopes: out };
}

function isDir(p) {
  try { return fs.statSync(p).isDirectory(); } catch { return false; }
}

/** 递归列文件（同步、不读内容）：跳过隐藏件、Office 临时件（~$ 开头）、系统空壳文件、转换件与过程目录。 */
function walk(dir, out) {
  let ents = [];
  try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  ents.sort((a, b) => a.name.localeCompare(b.name, 'zh'));
  for (const e of ents) {
    const full = path.join(dir, e.name);
    const lower = e.name.toLowerCase();
    if (e.isDirectory() || (e.isSymbolicLink() && isDir(full))) {
      if (e.name.startsWith('.') || e.name.startsWith('_') || lower === CONV_DIR || /^12[_ -]/.test(e.name)) continue;
      walk(full, out);
      continue;
    }
    if (e.name.startsWith('.') || e.name.startsWith('~$') || SKIP_NAMES.has(lower)) continue;
    let st;
    try { st = fs.statSync(full); } catch { continue; }
    if (!st.isFile()) continue;
    out.push({ full, name: e.name, ext: path.extname(e.name).toLowerCase(), size: st.size, mtimeMs: Math.round(st.mtimeMs) });
  }
}

/** 范围内全部文件，标好归属：rel＝相对项目根；srcRel＝相对所在范围的根（事项内材料相对事项目录，与技能 convert.py 的口径一致）。 */
function collect(p, scopes) {
  const rows = [];
  const seen = new Set();
  for (const sc of scopes) {
    for (const d of sc.dirs) {
      const found = [];
      walk(path.join(sc.root, d), found);
      for (const f of found) {
        const rel = toRel(path.relative(p.root, f.full));
        if (seen.has(rel)) continue;
        seen.add(rel);
        rows.push({ ...f, sc, dir: d, rel, srcRel: toRel(path.relative(sc.root, f.full)) });
      }
    }
  }
  return rows;
}

const indexPaths = (p, convName = CONV_DIR) => {
  const dir = path.join(p.root, convName, LIST_DIR);
  return { dir, json: path.join(dir, INDEX_JSON), md: path.join(dir, INDEX_MD) };
};
const blankIndex = () => ({ schema: 1, files: {}, updated_at: '', last_run: null });
const loadIndex = (ip) => {
  const j = readJson(ip.json, null);
  return j && typeof j === 'object' && j.files && typeof j.files === 'object' ? { ...blankIndex(), ...j } : blankIndex();
};

/** 新登记一条：按类型定初始状态（文本件免转换；压缩包/音视频/空文件不自动处理）。 */
function blank(r) {
  const kind = kindOf(r.ext);
  const e = {
    size: r.size, mtime_ms: r.mtimeMs, kind, item: r.sc.item, dir: r.dir, name: r.name, ext: r.ext,
    status: 'indexed', out: '', method: '', pages: 0, error: '', note: '', dup_of: '', blocked: '', attempts: 0, at: '',
  };
  if (r.size === 0) return { ...e, status: 'unsupported', note: '空文件' };
  if (kind === 'text') return { ...e, status: 'text' };
  if (kind === 'archive' || kind === 'av' || kind === 'other') return { ...e, status: 'unsupported', note: UNSUPPORTED_NOTE[kind] };
  return e;
}

async function sha256File(file) {
  const h = crypto.createHash('sha256');
  const fh = await fs.promises.open(file, 'r');
  try {
    const buf = Buffer.allocUnsafe(1 << 20);
    for (;;) {
      const { bytesRead } = await fh.read(buf, 0, buf.length, null);
      if (!bytesRead) break;
      h.update(buf.subarray(0, bytesRead));
    }
  } finally {
    await fh.close().catch(() => {});
  }
  return h.digest('hex');
}

const readTextSafe = (file, max = 0) => {
  try {
    const s = fs.readFileSync(longPath(file), 'utf8');
    return max ? s.slice(0, max) : s;
  } catch {
    return '';
  }
};
/** 已有的同哈希转换件（技能 convert.py 转的，或以前转的）：溯头条里 sha256 相同就直接认。 */
const sameHashHead = (outAbs, digest) => {
  const head = readTextSafe(outAbs, 400);
  return head.includes(digest) ? head : '';
};
const methodOf = (head) => (/method:\s*([^|]+)\|/.exec(head)?.[1] || '').trim();

/**
 * 扫描并比对索引（只算不改盘）。返回 { rows:[{…file, entry, change}], gone:[rel] }。
 * change：new 新增 / changed 内容变了 / reindex 转换件不在了 / done-visual 待识读页已识读完；entry 是索引里的那条（内存对象）。
 */
async function diffScan(p, scopes, index) {
  const files = index.files;
  const rows = [];
  const present = new Set();
  for (const r of collect(p, scopes)) {
    present.add(r.rel);
    let e = files[r.rel];
    let change = '';
    const same = e && e.size === r.size && Math.abs((e.mtime_ms || 0) - r.mtimeMs) < 2;
    if (!same) {
      const sha = await sha256File(r.full);
      if (e && e.sha256 === sha) e.mtime_ms = r.mtimeMs; // 动过（复制、触碰时间）但内容没变
      else {
        change = e ? 'changed' : 'new';
        e = { ...blank(r), sha256: sha, registered_at: nowIso() };
      }
    }
    // 没变的也顺手核一遍状态：转换件被删了要重做；待识读的页 AI 已经读完就算完成
    if (e.status === 'converted' && e.out && !fs.existsSync(longPath(path.join(p.root, e.out)))) {
      e.status = 'indexed';
      e.error = '转换件不在了，待重做';
      change = change || 'reindex';
    }
    if (e.status === 'pending' && e.out && !VISUAL_RE.test(readTextSafe(path.join(p.root, e.out)))) {
      e.status = 'converted';
      if (!/visual/.test(e.method || '')) e.method = e.method ? `${e.method}+visual` : 'visual';
      e.blocked = '';
      change = change || 'done-visual';
    }
    rows.push({ ...r, entry: e, change });
  }
  const itemOnly = scopes.length === 1 && scopes[0].item ? scopes[0].item : '';
  const gone = Object.keys(files).filter((rel) => !present.has(rel) && files[rel] && (!itemOnly || files[rel].item === itemOnly));
  return { rows, gone };
}

/** 重复件：同一内容的文件只认路径排前的那份，其余标「重复于」；原先的重复件等它那份不在了就顶上。 */
function resolveDups(rows, index) {
  const files = index.files;
  const seen = new Map();
  const live = ['converted', 'indexed', 'pending', 'failed'];
  for (const r of rows.slice().sort((a, b) => a.rel.localeCompare(b.rel, 'zh'))) {
    const e = r.entry;
    if (['text', 'unsupported'].includes(e.status)) continue;
    const pri = seen.get(e.sha256) || Object.entries(files).find(([rel, x]) => rel !== r.rel && x?.sha256 === e.sha256 && live.includes(x.status))?.[0];
    if (pri) {
      e.status = 'dup';
      e.dup_of = pri;
      e.out = '';
      continue;
    }
    seen.set(e.sha256, r.rel);
    if (e.status === 'dup') { // 它重复的那份已经不在：这份顶上，照常进转换队列
      e.status = 'indexed';
      e.dup_of = '';
    }
  }
}

/** 这条要不要进转换队列。canOcr＝现在有没有识别引擎（没有时「待识读」的不再重试）。 */
function actionOf(e, canOcr) {
  if (['dup', 'converted', 'text', 'unsupported'].includes(e.status)) return 'skip';
  if (e.status === 'pending') return e.blocked === 'no-ocr' && canOcr ? 'convert' : 'skip';
  if (e.status === 'failed' && (e.attempts || 0) >= MAX_ATTEMPTS) return 'skip';
  return 'convert';
}

// ---------------------------------------------------------------- 转换

function engines() {
  const ot = ocrTools();
  return {
    pdfinfo: findBin('pdfinfo'), pdftotext: findBin('pdftotext'), pdftoppm: findBin('pdftoppm'),
    mineru: ot.mineru,
    cloud: ot.open_api && ot.cloud_allowed ? ot.open_api : '',
    mineru_token: ot.mineru_token,
    paddle: ot.paddle_configured && ot.cloud_allowed,
    cloud_allowed: ot.cloud_allowed,
    ocr_primary: ot.primary,
    ocr_primary_set: ot.primary_set,
    ocr_fallback: ot.fallback,
    ocr_order: ot.order,
    paddle_endpoint: ot.paddle_endpoint,
    paddle_model: ot.paddle_model,
    paddle_max_pages: ot.paddle_max_pages,
    paddle_daily_limit: ot.paddle_daily_limit,
    paddle_use_orientation: ot.paddle_use_orientation,
    paddle_use_unwarping: ot.paddle_use_unwarping,
    paddle_use_chart: ot.paddle_use_chart,
    pandoc: findBin('pandoc'), python: findBin('python') || findBin('python3'), soffice: findBin('soffice'),
  };
}
const canOcr = (en) => !!(en.mineru || en.cloud || en.paddle);
const ocrToolsFromEn = (en) => ({
  mineru: en.mineru || '',
  open_api: typeof en.cloud === 'string' ? en.cloud : '',
  mineru_token: !!en.mineru_token || hasMineruToken(),
  cloud_allowed: en.cloud_allowed ?? !!(en.cloud || en.paddle),
  paddle_configured: !!en.paddle,
  paddle_endpoint: en.paddle_endpoint,
  paddle_model: en.paddle_model,
  paddle_max_pages: en.paddle_max_pages || 100,
  paddle_daily_limit: en.paddle_daily_limit || 60000,
  paddle_use_orientation: en.paddle_use_orientation === true,
  paddle_use_unwarping: en.paddle_use_unwarping === true,
  paddle_use_chart: en.paddle_use_chart === true,
  primary: en.ocr_primary,
  primary_set: en.ocr_primary_set,
  fallback: en.ocr_fallback,
  order: en.ocr_order,
});
const ENGINE_LABEL = { cloud_paddle: '云端 PaddleOCR', cloud_mineru: 'MinerU 云端', local_mineru: '本机 MinerU' };
const engineNote = (en) => {
  const ready = resolveOcrOrder(ocrToolsFromEn(en)).filter((id) => (
    (id === 'cloud_paddle' && en.paddle)
    || (id === 'cloud_mineru' && en.cloud)
    || (id === 'local_mineru' && en.mineru)
  ));
  if (!ready.length) return '没有可用的识别引擎（在 设置 → 文档识别 配置 PaddleOCR / MinerU）';
  return ready.map((id) => ENGINE_LABEL[id] || id).join(' → ');
};
/** 供自检与试跑取一份当前的引擎清单（再按需增删后经 materialUpdate 的 en 注入）。 */
export const materialEngines = engines;

/** 溯源头，与技能 convert.py 同格式（它凭 sha256 认已有转换件）。 */
const header = (srcRel, digest, method) => `<!-- source: ${srcRel} | sha256: ${digest} | method: ${method} | date: ${today()} -->\n\n# ${path.basename(srcRel)}\n`;

/** 跑一段内联 Python（脚本走 -c，不落临时脚本；工作目录是临时目录，不从材料目录里加载模块）。
 *  -I 隔离模式下找不到装在用户目录的包时退回普通模式。stdout 按 UTF-8 字节读。 */
async function py(ctx, script, file) {
  const { en, tmp } = ctx;
  if (!en.python) return '';
  const opts = { timeout: 180000, cwd: tmp };
  let r = await run(en.python, ['-I', '-c', script, file], opts);
  if (r.code !== 0 && /ModuleNotFoundError|ImportError|No module named/.test(`${r.stdout}\n${r.stderr}`)) r = await run(en.python, ['-c', script, file], opts);
  return r.code === 0 && String(r.stdout || '').trim() ? String(r.stdout).replace(/\r\n/g, '\n') : '';
}

const PY_XLSX = [
  'import sys, openpyxl',
  'p=sys.argv[1]; out=[]',
  'wb=openpyxl.load_workbook(p,data_only=True); wf=openpyxl.load_workbook(p,data_only=False)',
  'for ws in wb.worksheets:',
  '    fs=wf[ws.title]; out.append("\\n## 工作表："+ws.title+"\\n"); rows=[]',
  '    for i,(rv,rf) in enumerate(zip(ws.iter_rows(),fs.iter_rows())):',
  '        if i>=5000: out.append("（行数超过 5000，后面的行未读出）"); break',
  '        row=[]',
  '        for cv,cf in zip(rv,rf):',
  '            v=cv.value',
  '            if v is None and isinstance(cf.value,str) and cf.value.startswith("="): v="〔公式 "+cf.value+"，无缓存值〕"',
  '            row.append("" if v is None else str(v).replace("|","／").replace("\\n"," "))',
  '        rows.append(row)',
  '    rows=[r for r in rows if any(c.strip() for c in r)]',
  '    if not rows: out.append("（空表）"); continue',
  '    w=max(len(r) for r in rows); rows=[r+[""]*(w-len(r)) for r in rows]',
  '    out.append("| 行 | "+" | ".join(rows[0])+" |"); out.append("|---|"+"---|"*w)',
  '    for i,r in enumerate(rows[1:],2): out.append("| "+str(i)+" | "+" | ".join(r)+" |")',
  'out.append("\\n> 公式单元格取最后一次保存时的计算值；未经 Excel 重算的文件，金额须回原表核对。")',
  'sys.stdout.buffer.write("\\n".join(out).encode("utf-8"))',
].join('\n');

const PY_DOCX = [
  'import sys, docx',
  'from docx.table import Table',
  'from docx.text.paragraph import Paragraph',
  'd=docx.Document(sys.argv[1]); out=[]',
  'def table(tb):',
  '    rows=[[c.text.strip().replace("\\n"," ").replace("|","／") for c in r.cells] for r in tb.rows]',
  '    rows=[r for r in rows if any(r)]',
  '    for i,r in enumerate(rows):',
  '        out.append("| "+" | ".join(r)+" |")',
  '        if i==0: out.append("|"+"---|"*len(r))',
  '    out.append("")',
  'for child in d.element.body.iterchildren():',
  '    tag=child.tag.split("}")[-1]',
  '    if tag=="p":',
  '        par=Paragraph(child,d); t=par.text.strip()',
  '        if not t: continue',
  '        st=(par.style.name if par.style is not None else "").lower()',
  '        if st.startswith("heading") or st.startswith("标题"):',
  '            lvl="".join(ch for ch in st if ch.isdigit()) or "1"; out.append("#"*min(int(lvl),6)+" "+t)',
  '        elif st=="title": out.append("# "+t)',
  '        else: out.append(t)',
  '    elif tag=="tbl": table(Table(child,d))',
  'sys.stdout.buffer.write("\\n".join(out).encode("utf-8"))',
].join('\n');

const PY_PPTX = [
  'import sys',
  'from pptx import Presentation',
  'prs=Presentation(sys.argv[1]); out=[]',
  'for i,s in enumerate(prs.slides,1):',
  '    out.append("\\n<!-- 第 "+str(i)+" 页 -->\\n### 第 "+str(i)+" 页")',
  '    for sh in s.shapes:',
  '        if getattr(sh,"has_text_frame",False) and sh.text_frame.text.strip(): out.append(sh.text_frame.text.strip())',
  '        if getattr(sh,"has_table",False):',
  '            for j,r in enumerate(sh.table.rows):',
  '                out.append("| "+" | ".join(c.text.strip().replace("\\n"," ") for c in r.cells)+" |")',
  '                if j==0: out.append("|"+"---|"*len(r.cells))',
  '    try:',
  '        if s.has_notes_slide and s.notes_slide.notes_text_frame.text.strip(): out.append("（备注）"+s.notes_slide.notes_text_frame.text.strip())',
  '    except Exception: pass',
  'sys.stdout.buffer.write("\\n".join(out).encode("utf-8"))',
].join('\n');

/** LibreOffice 转成 PDF（旧版 Office 格式，或本机没有 pandoc / Python 时的兜底）。用独立的配置目录，不与开着的 LibreOffice 抢。 */
async function officeToPdf(ctx, work) {
  const { en, tmp } = ctx;
  if (!en.soffice) throw new Error('这种格式要靠 LibreOffice 转换，本机没有安装（或不在 PATH）');
  const outDir = path.join(tmp, 'lo');
  fs.mkdirSync(outDir, { recursive: true });
  const profile = `file:///${toRel(path.join(HOME, 'lo-profile')).replace(/^\//, '')}`;
  const r = await run(en.soffice, ['--headless', `-env:UserInstallation=${profile}`, '--convert-to', 'pdf', '--outdir', outDir, work], { timeout: 240000, cwd: tmp });
  const pdf = (fs.existsSync(outDir) ? fs.readdirSync(outDir) : []).find((n) => n.toLowerCase().endsWith('.pdf'));
  if (!pdf) throw new Error(`LibreOffice 没能转成 PDF（${lastLine(r)}）`);
  return path.join(outDir, pdf);
}

/**
 * PDF → 分页正文。有文字层的页用 pdftotext；没有的（扫描页）交识别引擎，引擎不可用或失败就渲染页图留待视觉识读。
 * prefix：经 LibreOffice 转来的记「soffice→」。返回 { slot:[每页正文], pages, methods, pending:[待识读页码], blocked }。
 */
async function convertPdf(ctx, f, work, convRoot, prefix = '') {
  const { en, tmp } = ctx;
  let pages = 0;
  let texts = [];
  if (en.pdftotext) {
    const r = await run(en.pdftotext, ['-layout', work, '-'], { timeout: 240000, cwd: tmp });
    const parts = String(r.stdout || '').replace(/\r\n/g, '\n').split('\f'); // pdftotext 用换页符分页
    while (parts.length > 1 && !parts[parts.length - 1].trim()) parts.pop();
    texts = parts;
  }
  if (en.pdfinfo) {
    const m = /Pages:\s+(\d+)/.exec((await run(en.pdfinfo, [work], { timeout: 30000, cwd: tmp })).stdout || '');
    if (m) pages = Math.max(pages, Number(m[1]));
  }
  if (!pages) pages = texts.length;
  if (!pages && en.python) {
    pages = await countPdfPages(work, { pdfinfoBin: en.pdfinfo, pythonBin: en.python });
  }
  if (!pages) {
    // 页数和文字层都没读到（没装 poppler，或文件加密/损坏）：按优先级整份交给识别引擎
    if (canOcr(en)) {
      const mm = await ocrMarkdown(work, { tools: ocrToolsFromEn(en), waitRetry: ctx.wait, fileSize: f.size });
      if (mm.ok) {
        let slot;
        if (Array.isArray(mm.pages) && mm.pages.length) slot = mm.pages.map((p) => p.markdown);
        else {
          const parts = splitPageMarkers(mm.markdown);
          slot = parts ? Object.keys(parts).sort((a, b) => a - b).map((k) => parts[k]) : [mm.markdown];
        }
        return { slot, pages: slot.length, methods: [`${prefix}${mm.engine}`], pending: [], blocked: '' };
      }
      throw new Error(`读不出页数与文字层；OCR 也没识别出来（${mm.error}）`);
    }
    throw new Error(en.pdftotext ? '读不出页数与文字层，文件可能已加密或损坏' : '本机没有 pdftotext / pdfinfo，也没有就绪的 OCR 引擎');
  }
  while (texts.length < pages) texts.push('');
  const methods = new Set();
  const slot = new Array(pages).fill('');
  const pending = [];
  texts.forEach((t, i) => {
    if (textOk(t)) { slot[i] = t.trimEnd(); methods.add(`${prefix}text-layer`); } else pending.push(i + 1);
  });
  if (!pending.length) return { slot, pages, methods: [...methods], pending: [], blocked: '' };
  // 待识别页按连续段分组，每段最多 40 页一次（看得见进度，也免得单次等太长）
  const ranges = [];
  for (const pg of pending) {
    const last = ranges[ranges.length - 1];
    if (last && pg === last[1] + 1 && pg - last[0] < 40) last[1] = pg;
    else ranges.push([pg, pg]);
  }
  let overLimit = false;
  let engineFailed = false;
  for (const [a, bAll] of ranges) {
    if (a > OCR_MAX_PAGES) { overLimit = true; continue; }
    const b = Math.min(bAll, OCR_MAX_PAGES);
    if (a <= OCR_MAX_PAGES && bAll > OCR_MAX_PAGES) overLimit = true;
    let ok = false;
    if (canOcr(en)) {
      const mm = await ocrMarkdown(work, { pages: [a, b], tools: ocrToolsFromEn(en), waitRetry: ctx.wait, fileSize: f.size });
      if (mm.ok) {
        if (Array.isArray(mm.pages) && mm.pages.length) {
          for (const item of mm.pages) {
            if (item.page >= a && item.page <= b && item.markdown) slot[item.page - 1] = item.markdown;
          }
        } else {
          const parts = splitPageMarkers(mm.markdown); // 4.x 带页标记，页码是文档绝对页码
          if (parts) { for (let pg = a; pg <= b; pg++) if (parts[pg]) slot[pg - 1] = parts[pg]; }
          else slot[a - 1] = `〔第 ${a}–${b} 页识别结果未分页〕\n\n${mm.markdown}`;
        }
        methods.add(`${prefix}${mm.engine}`);
        ok = true;
      }
    }
    if (!ok) engineFailed = true;
  }
  // 引擎没有、失败或超出页数上限的页：渲染页图留待视觉识读（与技能 convert.py 同一写法），识读完由 AI 写回并删图
  const left = slot.map((s, i) => (s ? 0 : i + 1)).filter(Boolean);
  if (left.length) {
    const relDir = toRel(path.join('_pages', ctx.srcRel));
    const pageDir = path.join(convRoot, '_pages', ctx.srcRel);
    let imgs = [];
    if (en.pdftoppm) {
      fs.mkdirSync(longPath(pageDir), { recursive: true });
      await run(en.pdftoppm, ['-r', '110', '-png', '-f', String(left[0]), '-l', String(left[left.length - 1]), work, path.join(pageDir, 'p')], { timeout: 600000, cwd: tmp });
      try { imgs = fs.readdirSync(longPath(pageDir)).filter((n) => /^p-.*\.png$/i.test(n)).sort(); } catch { imgs = []; }
    }
    if (imgs.length === left.length) left.forEach((pg, i) => { slot[pg - 1] = `〔待视觉识读：${relDir}/${imgs[i]}〕`; });
    else left.forEach((pg) => { slot[pg - 1] = `〔待视觉识读：${ctx.srcRel} 第 ${pg} 页〕`; });
    methods.add(`${prefix}visual-pending`);
  }
  const blocked = overLimit ? 'limit' : !canOcr(en) ? 'no-ocr' : engineFailed ? 'engine-failed' : '';
  return { slot, pages, methods: [...methods], pending: left, blocked };
}

/** 转换一份材料，状态写回 row.entry。返回 'converted' | 'pending' | 'failed'。 */
async function convertOne(ctx, row) {
  const { p, en, tmp } = ctx;
  const e = row.entry;
  const f = row;
  const sc = f.sc;
  const outAbs = path.join(sc.conv, `${f.srcRel}.md`);
  const outRel = toRel(path.relative(p.root, outAbs));
  // 同哈希转换件已在（技能转的、或以前转的）：直接认。「待识读」的除外——那只是占位，引擎现在有了就该真转一遍
  const head = e.status === 'pending' ? '' : sameHashHead(outAbs, e.sha256);
  if (head) {
    const visual = VISUAL_RE.test(readTextSafe(outAbs));
    Object.assign(e, { status: visual ? 'pending' : 'converted', out: outRel, method: methodOf(head), at: e.at || nowIso(), error: '', note: '', blocked: visual ? (canOcr(en) ? 'engine-failed' : 'no-ocr') : '' });
    return e.status;
  }
  e.attempts = (e.attempts || 0) + 1;
  e.at = nowIso();
  e.error = '';
  e.note = '';
  e.blocked = '';
  try {
    const mb = (f.size / 1048576).toFixed(0);
    if (['pdf', 'image'].includes(e.kind) && f.size > OCR_MAX_BYTES) throw new Error(`文件过大（${mb} MB），未自动识别`);
    if (!['pdf', 'image'].includes(e.kind) && f.size > OFFICE_MAX_BYTES) throw new Error(`文件过大（${mb} MB），未自动转换`);
    const work = path.join(tmp, `in${f.ext || ''}`);
    fs.copyFileSync(f.full, work);
    const sub = { ...ctx, srcRel: f.srcRel };
    let out;
    let body = '';
    if (e.kind === 'pdf') {
      out = await convertPdf(sub, f, work, sc.conv);
    } else if (e.kind === 'image') {
      let md = '';
      let method = '';
      let failedWith = '';
      if (canOcr(en)) {
        const mm = await ocrMarkdown(work, { tools: ocrToolsFromEn(en), waitRetry: ctx.wait, fileSize: f.size });
        if (mm.ok) {
          const raw = Array.isArray(mm.pages) && mm.pages.length ? mm.pages[0].markdown : mm.markdown;
          const parts = splitPageMarkers(raw);
          md = (parts ? parts[1] || '' : raw).trim();
          method = mm.engine;
        } else failedWith = String(mm.error || '').slice(0, 160);
      }
      if (md) out = { slot: [md], pages: 1, methods: [method], pending: [], blocked: '' };
      else {
        out = { slot: [`〔待视觉识读：${f.srcRel}〕`], pages: 1, methods: ['visual-pending'], pending: [1], blocked: canOcr(en) ? 'engine-failed' : 'no-ocr' };
        e.note = failedWith || engineNote(en);
      }
    } else if (e.kind === 'word' || e.kind === 'excel') {
      const isX = e.kind === 'excel';
      if (!isX && en.pandoc) {
        const r = await run(en.pandoc, [work, '-t', 'gfm', '--wrap=none'], { timeout: 120000, cwd: tmp });
        if (r.code === 0 && String(r.stdout || '').trim()) { body = String(r.stdout); out = { methods: ['pandoc'] }; }
      }
      if (isX && en.python) { body = await py(ctx, PY_XLSX, work); if (body) out = { methods: ['openpyxl'] }; }
      if (!isX && !body && en.python) { body = await py(ctx, PY_DOCX, work); if (body) out = { methods: ['python-docx'] }; }
      if (isX && !body && en.pandoc) {
        const r = await run(en.pandoc, [work, '-t', 'gfm', '--wrap=none'], { timeout: 120000, cwd: tmp });
        if (r.code === 0 && String(r.stdout || '').trim()) { body = String(r.stdout); out = { methods: ['pandoc（只读第一张工作表）'] }; }
      }
      if (!body) out = await convertPdf(sub, f, await officeToPdf(ctx, work), sc.conv, 'soffice→'); // 兜底：转 PDF 再按页取
    } else if (e.kind === 'slide' || e.kind === 'legacy') {
      if (e.kind === 'slide' && en.python) { body = await py(ctx, PY_PPTX, work); if (body) out = { methods: ['python-pptx'] }; }
      if (!body) out = await convertPdf(sub, f, await officeToPdf(ctx, work), sc.conv, 'soffice→');
    } else {
      throw new Error('这种类型不走自动转换');
    }
    // 成文：溯源头（与技能 convert.py 同格式）＋ 分页正文（整份文本型的 Office 文档不分页）
    const methods = out.methods || [];
    const lines = [header(f.srcRel, e.sha256, methods.join('+') || 'none')];
    if (methods.some((m) => /mineru|paddle/.test(m))) lines.push('> 识别页由 OCR 引擎自动识别，未经人工核对；引用请回原件核对页码与数字。', '');
    if (body) lines.push(body.trim());
    else out.slot.forEach((s, i) => { lines.push(`\n<!-- 第 ${i + 1} 页 -->\n${String(s || '').trim()}`); });
    fs.mkdirSync(longPath(path.dirname(outAbs)), { recursive: true });
    fs.writeFileSync(longPath(outAbs), `${lines.join('\n')}\n`, 'utf8');
    Object.assign(e, { out: outRel, method: methods.join('+'), pages: body ? 0 : out.slot.length, status: out.pending?.length ? 'pending' : 'converted', blocked: out.blocked || '' });
    if (e.status === 'converted') {
      // 这一回识别全了：先前留待视觉识读时渲染的页图用不上了，顺手清掉（识读中间件本就该即时清理）
      try { fs.rmSync(longPath(path.join(sc.conv, '_pages', f.srcRel)), { recursive: true, force: true }); } catch { /* 没渲染过或被占用 */ }
    }
    return e.status;
  } catch (err) {
    e.status = 'failed';
    e.error = String(err?.message || err).slice(0, 300);
    if ((e.attempts || 0) >= MAX_ATTEMPTS) e.note = `已失败 ${e.attempts} 次，不再自动重试（文件有变动时会重新尝试）`;
    return 'failed';
  }
}

/** 挪了位置或改了名的文件（旧路径不在了、新路径出现、内容相同）：旧转换件改个溯源头搬过来，不重新识别。 */
function adoptMoved(p, moved) {
  for (const { from, to } of moved) {
    const text = readTextSafe(path.join(p.root, from.out));
    if (!text) continue;
    const outAbs = path.join(to.sc.conv, `${to.srcRel}.md`);
    try {
      fs.mkdirSync(longPath(path.dirname(outAbs)), { recursive: true });
      fs.writeFileSync(longPath(outAbs), text.replace(/^<!-- source: [^|]+\|/, `<!-- source: ${to.srcRel} |`), 'utf8');
    } catch {
      continue; // 搬不过去就照常转换
    }
    Object.assign(to.entry, { status: 'converted', out: toRel(path.relative(p.root, outAbs)), method: from.method, pages: from.pages, at: from.at || nowIso() });
  }
}

// ---------------------------------------------------------------- 索引文件

function indexMd(p, index, ip, convName) {
  const entries = Object.entries(index.files).map(([rel, e]) => ({ rel, ...e }));
  const count = (s) => entries.filter((e) => e.status === s).length;
  const groups = new Map();
  for (const e of entries.sort((a, b) => a.rel.localeCompare(b.rel, 'zh'))) {
    const k = e.item ? `item:${e.item}` : `dir:${e.dir}`;
    if (!groups.has(k)) groups.set(k, { title: e.item ? `事项 · ${e.item}` : e.dir, rows: [] });
    groups.get(k).rows.push(e);
  }
  const last = index.last_run;
  const lines = [
    `# 材料索引 · ${p.name}`, '',
    `> 工作台维护的登记表（更新于 ${fmt(index.updated_at)}）。「更新材料索引」只处理新增或有变动的材料。原件只读；转换件只用于检索定位，**引用回原件页码**。`, '',
    `- 材料 ${entries.length - count('dup')} 份（另有重复 ${count('dup')} 份）：已转换 ${count('converted')} · 待识读 ${count('pending')} · 待转换 ${count('indexed')} · 失败 ${count('failed')} · 暂不支持 ${count('unsupported')} · 文本件 ${count('text')}`,
    `- 索引文件：\`${toRel(path.relative(p.root, ip.md))}\`；转换件在各范围的 \`${convName}/\` 下，路径与原件镜像（原件相对路径加 .md）；待识读的页图在 \`${convName}/_pages/\`，识读完请删除`, '',
  ];
  if (last) {
    lines.push(`## 本次更新（${fmt(last.at)}${last.scope ? ` · ${last.scope}` : ''}）`, '');
    lines.push(last.no_change ? '没有新增或有变动的材料，索引已是最新。' : `新增 ${last.new} · 变动 ${last.changed} · 移除 ${last.gone}${last.moved ? ` · 挪动 ${last.moved}（沿用原转换件）` : ''}；本次转换 ${last.converted} 份，待识读 ${last.pending} 份，失败 ${last.failed} 份。`, '');
    if (last.details?.length) {
      lines.push('| 材料 | 情况 | 结果 | 备注 |', '|---|---|---|---|');
      for (const d of last.details.slice(-200)) lines.push(`| \`${cell(d.rel)}\` | ${CHANGE_LABEL[d.change] || cell(d.change)} | ${MATERIAL_STATUS[d.status] || cell(d.status)} | ${cell(d.note)} |`);
      lines.push('');
    }
  }
  lines.push('## 清单', '');
  for (const g of groups.values()) {
    lines.push(`### ${g.title}`, '', '| # | 文件 | 类型 | 页数 | 状态 | 转换件 | 备注 |', '|---|---|---|---|---|---|---|');
    for (const [i, e] of g.rows.entries()) {
      lines.push(`| ${i + 1} | \`${cell(e.rel)}\` | ${KIND_LABEL[e.kind] || '—'} | ${e.pages || ''} | ${MATERIAL_STATUS[e.status] || cell(e.status)} | ${e.out ? `\`${cell(e.out)}\`` : ''} | ${cell(e.error || e.note || (e.dup_of ? `重复于 \`${e.dup_of}\`` : ''))} |`);
    }
    lines.push('');
  }
  return lines.join('\n');
}

function saveIndex(ip, index, p, convName) {
  fs.mkdirSync(longPath(ip.dir), { recursive: true });
  writeJsonAtomic(longPath(ip.json), index);
  try { fs.writeFileSync(longPath(ip.md), indexMd(p, index, ip, convName), 'utf8'); } catch { /* 人读的那份写不成，不影响机器用的索引 */ }
}

function countsOf(index, itemRel = '') {
  const c = { total: 0, converted: 0, pending: 0, indexed: 0, failed: 0, unsupported: 0, text: 0, dup: 0 };
  for (const e of Object.values(index.files)) {
    if (itemRel && e.item !== itemRel) continue;
    c.total++;
    if (c[e.status] !== undefined) c[e.status]++;
  }
  return c;
}

// ---------------------------------------------------------------- 后台任务与进度

const jobs = new Map(); // pathKey(root) → 本进程在跑的任务
const LOCK = () => path.join(HOME, 'material.lock');
const PROGRESS = () => path.join(HOME, 'material-progress.json');
const pendingCache = new Map(); // 「未登记数」（只比对大小与时间）的短缓存

/** 占全局锁（一次只跑一个更新任务）；持有进程已不在的残留锁自动清掉。 */
function acquireLock(info) {
  fs.mkdirSync(HOME, { recursive: true });
  for (let i = 0; i < 2; i++) {
    try {
      fs.writeFileSync(LOCK(), JSON.stringify(info), { flag: 'wx' });
      return true;
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      const ow = readJson(LOCK(), null);
      if (ow?.pid && pidAlive(ow.pid)) return false;
      try { fs.unlinkSync(LOCK()); } catch { return false; }
    }
  }
  return false;
}
const releaseLock = () => { try { fs.unlinkSync(LOCK()); } catch { /* */ } };

const publicJob = (j) => (!j ? null : {
  id: j.id, key: j.key, pid: j.pid, project_id: j.project_id, project_name: j.project_name, item_rel: j.item_rel || '',
  status: j.status, phase: j.phase || '', started_at: j.started_at, finished_at: j.finished_at || '',
  minutes: Math.max(0, Math.floor((Date.now() - (Date.parse(j.started_at) || Date.now())) / 60000)),
  total: j.total || 0, done: j.done || 0, converted: j.converted || 0, pending: j.pending || 0, failed: j.failed || 0,
  new: j.new || 0, changed: j.changed || 0, gone: j.gone || 0, moved: j.moved || 0, no_change: !!j.no_change,
  current: j.current || '', note: j.note || '', error: j.error || '', index_md: j.index_md || '',
  recent: (j.recent || []).slice(-12), result: j.result || null,
});

/** 进度落盘（节流）：跑着的放 running 段给别的进程看，结束的挪到 last。 */
function persist(job, force = false) {
  if (!force && job.status === 'running' && Date.now() - (job.savedAt || 0) < 400) return;
  job.savedAt = Date.now();
  try {
    withFileLock(PROGRESS(), () => {
      const d = readJson(PROGRESS(), {}) || {};
      const running = {};
      for (const [k, x] of Object.entries(d.running || {})) if (x?.pid && pidAlive(x.pid) && Date.now() - (Date.parse(x.started_at) || 0) < 86400000) running[k] = x;
      const last = d.last && typeof d.last === 'object' ? d.last : {};
      if (job.status === 'running') running[job.key] = publicJob(job);
      else {
        delete running[job.key];
        last[job.key] = publicJob(job);
        for (const k of Object.keys(last).filter((x) => x !== job.key).slice(0, -20)) delete last[k]; // 每个项目只留最近一次，最多 20 个项目
      }
      writeJsonAtomic(PROGRESS(), { running, last });
    });
  } catch { /* 进度写不成不影响任务本身 */ }
}

/** 正在跑的任务（本进程的，或进度文件里别的进程还活着的）。全局一次只跑一个。 */
function runningJob() {
  const mine = jobs.values().next().value;
  if (mine) return { job: publicJob(mine), own: true };
  const d = readJson(PROGRESS(), {}) || {};
  const other = Object.values(d.running || {}).find((j) => j && j.pid && pidAlive(j.pid) && Date.now() - (Date.parse(j.started_at) || 0) < 86400000);
  return other ? { job: other, own: false } : null;
}
const lastJob = (key) => readJson(PROGRESS(), {})?.last?.[key] || null;

// ---------------------------------------------------------------- 对外

/** 只读：扫一遍并比对索引，看有什么新增/变动/待转换（不落盘、不转换）。 */
export async function materialScan(ref, itemRel = '') {
  const p = resolveProject(ref);
  const rel = itemRel ? resolveItem(p.id, itemRel).rel : '';
  const { convName, scopes } = scopesOf(p, rel);
  const index = loadIndex(indexPaths(p, convName));
  const scan = await diffScan(p, scopes, index);
  resolveDups(scan.rows, index);
  const en = engines();
  const rows = scan.rows.map((r) => ({
    rel: r.rel, kind: r.entry.kind, pages: r.entry.pages || 0, status: r.entry.status, change: r.change,
    action: actionOf(r.entry, canOcr(en)), out: r.entry.out || '', note: r.entry.error || r.entry.note || (r.entry.dup_of ? `重复于 ${r.entry.dup_of}` : ''),
  })).sort((a, b) => Number(b.action === 'convert') - Number(a.action === 'convert') || a.rel.localeCompare(b.rel, 'zh'));
  return {
    project_id: p.id, project_name: p.name, item_rel: rel, scanned_at: nowIso(),
    counts: { ...countsOf(index, rel), registered: rows.length, new: rows.filter((r) => r.change === 'new').length, changed: rows.filter((r) => r.change === 'changed').length, gone: scan.gone.length, todo: rows.filter((r) => r.action === 'convert').length },
    rows, gone: scan.gone,
    engines: { ocr: engineNote(en), text_layer: !!en.pdftotext, office: en.pandoc || en.python ? 'pandoc / Python' : en.soffice ? 'LibreOffice' : '缺（Office 文档转不了）' },
  };
}

/** 开始一次更新（扫描 → 转换 → 登记）。有任务在跑就回它的进度，不重复起。waitSeconds＝最多等多少秒再返回（≤50）。 */
export async function materialUpdate(ref, itemRel = '', { convert = true, waitSeconds = 0, en: enginesOverride = null } = {}) {
  const p = resolveProject(ref);
  const rel = itemRel ? resolveItem(p.id, itemRel).rel : '';
  const key = pathKey(p.root);
  const running = runningJob();
  if (running) return { started: false, busy: running.job.key === key ? 'same' : 'other', job: running.job };
  if (!acquireLock({ pid: process.pid, root: p.root, at: nowIso() })) return { started: false, busy: 'other', job: runningJob()?.job || null };
  const job = {
    id: `mat-${Date.now().toString(36)}`, key, pid: process.pid, p, project_id: p.id, project_name: p.name, item_rel: rel,
    status: 'running', phase: 'scan', started_at: nowIso(), finished_at: '', current: '', note: '', error: '', index_md: '',
    total: 0, done: 0, converted: 0, pending: 0, failed: 0, new: 0, changed: 0, gone: 0, recent: [], no_change: false, result: null,
  };
  jobs.set(key, job);
  const task = (async () => {
    try {
      await runJob(job, { convert, enginesOverride });
    } catch (e) {
      job.status = 'failed';
      job.error = String(e?.message || e).slice(0, 400);
    } finally {
      job.finished_at = nowIso();
      jobs.delete(key);
      releaseLock();
      persist(job, true);
    }
  })();
  if (waitSeconds > 0) await Promise.race([task, sleep(Math.min(50, waitSeconds) * 1000)]);
  return { started: true, busy: '', job: publicJob(job) };
}

async function runJob(job, { convert, enginesOverride }) {
  const p = job.p;
  const { convName, scopes } = scopesOf(p, job.item_rel);
  const ip = indexPaths(p, convName);
  job.index_md = toRel(path.relative(p.root, ip.md));
  const index = loadIndex(ip);
  const en = enginesOverride || engines();
  job.phase = 'scan';
  persist(job, true);
  const scan = await diffScan(p, scopes, index);
  // 挪了位置/改了名、内容没变的：旧转换件搬过来用。要在删旧条目之前配对
  const moved = [];
  for (const rel of scan.gone) {
    const g = index.files[rel];
    if (!g || g.status !== 'converted' || !g.out) continue;
    const to = scan.rows.find((r) => r.change === 'new' && r.entry.sha256 === g.sha256 && !moved.some((m) => m.to === r));
    if (to) moved.push({ from: g, to });
  }
  for (const rel of scan.gone) delete index.files[rel];
  if (moved.length) adoptMoved(p, moved);
  resolveDups(scan.rows, index);
  for (const r of scan.rows) {
    if (r.change === 'new') job.new++;
    else if (r.change === 'changed') job.changed++;
  }
  job.gone = scan.gone.length - moved.length; // 挪了位置的不算「移除」，单独报
  job.moved = moved.length;
  const todo = convert ? scan.rows.filter((r) => actionOf(r.entry, canOcr(en)) === 'convert') : [];
  job.total = todo.length;
  job.no_change = !scan.rows.some((r) => r.change) && !job.gone && !moved.length && !todo.length; // 空项目第一次跑也算「已是最新」
  pendingCache.clear();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'yc-mat-'));
  const ctx = { p, en, tmp, wait: (n) => { job.note = `本机识别引擎启动中，第 ${n} 次重试`; persist(job); } };
  try {
    job.phase = 'convert';
    persist(job, true);
    for (const r of todo) {
      job.current = r.rel;
      job.note = '';
      persist(job);
      const what = await convertOne(ctx, r);
      job.done++;
      job[what]++;
      job.recent.push({ rel: r.rel, change: r.change || 'retry', status: r.entry.status, note: r.entry.error || r.entry.note || r.entry.method || '' });
      index.files[r.rel] = r.entry; // 每份落一次盘：中途被打断（进程退出、关机），已完成的登记不丢
      index.updated_at = nowIso();
      saveIndex(ip, index, p, convName);
      persist(job);
    }
  } finally {
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* 临时目录留给系统清 */ }
  }
  job.phase = 'register';
  persist(job, true);
  for (const r of scan.rows) index.files[r.rel] = r.entry;
  const rest = scan.rows.filter((r) => r.change && !todo.includes(r) && !moved.some((m) => m.to === r)).map((r) => ({ rel: r.rel, change: r.change, status: r.entry.status, note: r.entry.note || '' }));
  index.last_run = {
    at: nowIso(), scope: job.item_rel, new: job.new, changed: job.changed, gone: job.gone, moved: moved.length,
    converted: job.converted, pending: job.pending, failed: job.failed, no_change: job.no_change,
    details: [...moved.map((m) => ({ rel: m.to.rel, change: 'new', status: 'converted', note: `由 ${m.from.out} 搬移复用` })), ...rest, ...job.recent].slice(-200),
  };
  index.updated_at = nowIso();
  saveIndex(ip, index, p, convName);
  let artifact = null;
  try {
    artifact = registerArtifact(p.root, { kind: 'prep', file: ip.md, title: `材料索引（${Object.values(index.files).filter((e) => e.status !== 'dup').length} 份）` });
  } catch (e) {
    job.note = `成果登记没写成：${e?.message || e}`;
  }
  pendingCache.clear();
  job.status = 'done';
  job.current = '';
  job.result = { ...countsOf(index, job.item_rel), artifact_id: artifact?.artifact_id || '', artifact_updated: !!artifact?.updated, index_md: job.index_md, moved: moved.length };
}

/** 未登记的新文件数（只比对大小与修改时间，不读内容）。结果缓存几秒：同步盘上列目录不便宜。 */
export function pendingMaterials(p, itemRel = '') {
  const key = `${pathKey(p.root)}|${itemRel}`;
  const hit = pendingCache.get(key);
  if (hit && Date.now() - hit.at < 5000) return hit.data;
  const { convName, scopes } = scopesOf(p, itemRel);
  const files = loadIndex(indexPaths(p, convName)).files;
  const byItem = {};
  let n = 0;
  for (const r of collect(p, scopes)) {
    const e = files[r.rel];
    if (e && e.size === r.size && Math.abs((e.mtime_ms || 0) - r.mtimeMs) < 2) continue;
    n++;
    byItem[r.sc.item] = (byItem[r.sc.item] || 0) + 1;
  }
  const data = { total: n, by_item: byItem };
  pendingCache.set(key, { at: Date.now(), data });
  if (pendingCache.size > 60) pendingCache.delete(pendingCache.keys().next().value);
  return data;
}

/** 面板项目页「材料」卡用：索引概况＋最近登记的若干条＋未登记的新文件数＋任务进度。只读、同步。 */
export function materialsSummary(p, itemRel = '') {
  const { convName } = scopesOf(p, itemRel);
  const ip = indexPaths(p, convName);
  const index = loadIndex(ip);
  const inScope = (e) => !itemRel || e.item === itemRel;
  const rows = Object.entries(index.files).filter(([, e]) => inScope(e))
    .map(([rel, e]) => ({ rel, kind: e.kind, pages: e.pages || 0, status: e.status, out: e.out || '', method: e.method || '', note: e.error || e.note || (e.dup_of ? `重复于 ${e.dup_of}` : ''), item: e.item || '', dir: e.dir || '', at: e.at || '', registered_at: e.registered_at || '' }))
    .sort((a, b) => String(b.registered_at).localeCompare(String(a.registered_at)) || a.rel.localeCompare(b.rel, 'zh'));
  const itemTotals = {};
  for (const e of Object.values(index.files)) {
    const k = e.item || '';
    itemTotals[k] = itemTotals[k] || { total: 0, todo: 0 };
    itemTotals[k].total++;
    if (e.status === 'indexed' || e.status === 'failed' || e.status === 'pending') itemTotals[k].todo++;
  }
  let fresh = { total: 0, by_item: {} };
  try { fresh = pendingMaterials(p, itemRel); } catch { /* 范围读不到按 0 */ }
  // 正在跑的任务：全局只有一个，是本项目的才挂 running；别的项目的单独给出（面板提示「另一项在更新」）
  const r = runningJob();
  const running = r && r.job.key === pathKey(p.root) ? r.job : null;
  return {
    counts: countsOf(index, itemRel), unregistered: fresh.total, unregistered_by_item: fresh.by_item,
    rows: rows.slice(0, 80), item_totals: itemTotals,
    last_run: index.last_run ? { at: index.last_run.at, new: index.last_run.new, changed: index.last_run.changed, converted: index.last_run.converted, pending: index.last_run.pending, failed: index.last_run.failed } : null,
    running, other_running: !running && r ? r.job : null, last: lastJob(pathKey(p.root)),
    index_md: fs.existsSync(ip.md) ? ip.md : '',
    updated_at: index.updated_at || '',
  };
}

/** 任务进度（面板轮询用）。 */
export function materialProgress(ref) {
  const p = resolveProject(ref);
  const running = runningJob();
  return { project_id: p.id, project_name: p.name, running: running ? running.job : null, last: lastJob(pathKey(p.root)) };
}

/** 给模型看的进度与结果。 */
export function materialJobText(r) {
  const j = r.job;
  if (!j) return '没有正在进行的材料更新。';
  const where = `${j.project_name}${j.item_rel ? ` / ${j.item_rel}` : ''}`;
  const other = r.busy === 'other' ? `另一项材料更新正在进行（${where}），等它结束再试：` : '';
  if (j.status === 'running') {
    const phase = j.phase === 'scan' ? '正在扫描比对' : j.phase === 'register' ? '正在登记' : `正在转换 ${j.done}/${j.total}`;
    return `${other}材料索引更新中（${where}）：${phase}${j.current ? `，当前：${j.current}` : ''}${j.note ? `（${j.note}）` : ''}。已转换 ${j.converted}，待识读 ${j.pending}，失败 ${j.failed}。接着等：material_update（带 wait_seconds）或 material_progress。`;
  }
  if (j.status === 'failed') return `${other}材料索引更新失败（${where}）：${j.error || '原因未知'}`;
  const c = j.result || {};
  return [
    `${other}材料索引${j.no_change ? '已是最新' : '已更新'}（${where}）：新增 ${j.new}、变动 ${j.changed}、移除 ${j.gone}${j.moved ? `、挪动 ${j.moved}（沿用原转换件）` : ''}；本次转换 ${j.converted} 份${j.pending ? `，待识读 ${j.pending} 份（本机没有识别引擎或识别失败，页图/原件留待视觉识读）` : ''}${j.failed ? `，失败 ${j.failed} 份` : ''}。`,
    `现在共 ${c.total || 0} 份材料：已转换 ${c.converted || 0}、待识读 ${c.pending || 0}、待转换 ${c.indexed || 0}、失败 ${c.failed || 0}、暂不支持 ${c.unsupported || 0}、文本件 ${c.text || 0}${c.dup ? `、重复 ${c.dup}` : ''}。`,
    `索引：${j.index_md}${c.artifact_id ? `（成果 ${c.artifact_id}）` : ''}；转换件在 ${CONV_DIR}/ 下，路径与原件镜像。`,
    j.pending || c.pending || j.failed ? '待识读的页按 lawdesk-material-prep 的转换规则用读图逐页识读、写回转换件并删除 _pages/；失败的看索引里的原因。' : '',
  ].filter(Boolean).join('\n');
}

/** 给模型看的扫描结果。 */
export function materialScanText(r) {
  const c = r.counts;
  const head = `材料扫描（${r.project_name}${r.item_rel ? ` / ${r.item_rel}` : ''}）：已登记 ${c.registered} 份；新增 ${c.new}、变动 ${c.changed}、移除 ${c.gone}；待转换 ${c.todo}。识别引擎：${r.engines.ocr}。`;
  const interesting = r.rows.filter((x) => x.action === 'convert' || x.change === 'new' || x.change === 'changed').slice(0, 60);
  const lines = interesting.map((x) => `- ${x.rel}（${KIND_LABEL[x.kind] || x.kind}${x.pages ? `，${x.pages} 页` : ''}）${CHANGE_LABEL[x.change] ? `〔${CHANGE_LABEL[x.change]}〕` : ''} ${MATERIAL_STATUS[x.status] || x.status}${x.note ? `：${x.note}` : ''}`);
  return `${head}${lines.length ? `\n${lines.join('\n')}` : '\n（没有需要处理的材料）'}${interesting.length < r.rows.length ? `\n…另有 ${r.rows.length - interesting.length} 份已登记且无变动（见索引）` : ''}\n要转换并登记：material_update。`;
}
