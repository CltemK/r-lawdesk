// 材料预处理管道增强（WP-08）：
// 1. 内容 SHA-256 指纹台账（改名/重复拷贝直接复用已有 90_转换件/ Markdown，免重跑 OCR）
// 2. PDF 单页 OCR 重试与局部回填（retryPdfPages / splicePageBlocks）
// 3. .docx 内嵌图片提取（word/media/* 解包 + 可选 OCR 回调）
// 4. 二维码/条码文本提取钩子与法律实务类型识别（发票查验码、法院送达码、企业公示码）
// 5. 加密 PDF 检测与可选口令解锁辅助（checkPdfEncrypted）

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';

import { findBin, ocrMarkdown, run, splitPageMarkers } from './ocr.mjs';
import { nowIso, readJson, today, withFileLock, writeJsonAtomic } from './store.mjs';
import { listEntries } from './zip.mjs';

const DEFAULT_CONV_DIR = '90_转换件';
const LEDGER_REL = ['_清单', 'fingerprints.json'];
const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.bmp', '.webp', '.tif', '.tiff']);
const PAGE_ANCHOR_RE = /<!--\s*第\s*(\d+)\s*页\s*-->/g;
const SOURCE_HEAD_RE = /^<!--\s*source:\s*([^|]+)\|\s*sha256:\s*([a-f0-9]{64})\s*\|\s*method:\s*([^|]+)\|/im;

const toRel = (p) => String(p || '').replace(/\\/g, '/');

/** 计算文件流式 SHA-256 十六进制摘要。 */
export async function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  const fh = await fs.promises.open(filePath, 'r');
  try {
    const buf = Buffer.allocUnsafe(1 << 18);
    for (;;) {
      const { bytesRead } = await fh.read(buf, 0, buf.length, null);
      if (!bytesRead) break;
      hash.update(buf.subarray(0, bytesRead));
    }
  } finally {
    await fh.close().catch(() => {});
  }
  return hash.digest('hex');
}

function ledgerPathOf(projectRoot, convDirName = DEFAULT_CONV_DIR) {
  return path.join(projectRoot, convDirName, ...LEDGER_REL);
}

function walkMarkdownFiles(dir, out = []) {
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name.startsWith('_') || e.name.startsWith('.')) continue;
      walkMarkdownFiles(full, out);
    } else if (e.isFile() && e.name.toLowerCase().endsWith('.md')) {
      out.push(full);
    }
  }
  return out;
}

/**
 * 读取项目级 SHA-256 指纹台账。
 */
export function loadFingerprintLedger(projectRoot, convDirName = DEFAULT_CONV_DIR) {
  const file = ledgerPathOf(projectRoot, convDirName);
  const data = readJson(file, null);
  if (data && typeof data === 'object' && data.entries && typeof data.entries === 'object') {
    return { schema: 1, updated_at: data.updated_at || '', entries: data.entries };
  }
  return { schema: 1, updated_at: '', entries: {} };
}

/**
 * 登记一条已完成转换的材料指纹（按 SHA-256 索引，原子落盘）。
 */
export function recordConverted(projectRoot, {
  sha256,
  srcRel,
  outRel,
  method = '',
  pages = 0,
  convDirName = DEFAULT_CONV_DIR,
} = {}) {
  if (!projectRoot) throw new Error('缺少 projectRoot');
  if (!sha256 || !/^[a-f0-9]{64}$/i.test(String(sha256))) throw new Error('无效的 sha256 指纹');
  if (!outRel) throw new Error('缺少 outRel');

  const key = String(sha256).toLowerCase();
  const file = ledgerPathOf(projectRoot, convDirName);
  fs.mkdirSync(path.dirname(file), { recursive: true });

  return withFileLock(file, () => {
    const ledger = loadFingerprintLedger(projectRoot, convDirName);
    const prev = ledger.entries[key];
    const aliases = new Set(prev?.aliases || []);
    if (srcRel) aliases.add(toRel(srcRel));

    const entry = {
      sha256: key,
      primary_source: toRel(srcRel || prev?.primary_source || ''),
      out_rel: toRel(outRel),
      method: method || prev?.method || '',
      pages: Number(pages || prev?.pages || 0),
      aliases: [...aliases],
      recorded_at: prev?.recorded_at || nowIso(),
      updated_at: nowIso(),
    };
    ledger.entries[key] = entry;
    ledger.updated_at = nowIso();
    writeJsonAtomic(file, ledger);
    return entry;
  });
}

/**
 * 检查文件是否已有同 SHA-256 的转换件（优先查指纹台账，未命中时兜底扫描 90_转换件/ 溯源头）。
 * 命中后返回已有转换件路径与元信息，避免重复 OCR。
 */
export async function materialFingerprintCheck(projectRoot, filePath, { convDirName = DEFAULT_CONV_DIR, scanFallback = true } = {}) {
  const sha256 = await sha256File(filePath);
  const ledger = loadFingerprintLedger(projectRoot, convDirName);
  const hit = ledger.entries[sha256];

  if (hit && hit.out_rel) {
    const abs = path.join(projectRoot, hit.out_rel);
    if (fs.existsSync(abs) && fs.statSync(abs).size > 0) {
      return {
        hit: true,
        source: 'ledger',
        sha256,
        convertedPath: abs,
        convertedRel: hit.out_rel,
        originalSource: hit.primary_source,
        method: hit.method,
        pages: hit.pages || 0,
      };
    }
  }

  // 优先查 fingerprints.json，未命中则兼容只读查询 materials.mjs 的 材料索引.json
  const matIdxPath = path.join(projectRoot, convDirName, '_清单', '材料索引.json');
  if (fs.existsSync(matIdxPath)) {
    const matIdx = readJson(matIdxPath, null);
    const filesMap = matIdx?.files && typeof matIdx.files === 'object' ? matIdx.files : {};
    for (const [srcRel, info] of Object.entries(filesMap)) {
      if (String(info?.sha256 || '').toLowerCase() !== sha256 || !info?.out) continue;
      const abs = path.join(projectRoot, String(info.out));
      if (fs.existsSync(abs) && fs.statSync(abs).size > 0) {
        return {
          hit: true,
          source: 'material-index',
          sha256,
          convertedPath: abs,
          convertedRel: toRel(info.out),
          originalSource: toRel(srcRel),
          method: String(info.method || ''),
          pages: Number(info.pages || 0),
        };
      }
    }
  }

  if (scanFallback) {
    const convRoot = path.join(projectRoot, convDirName);
    for (const mdFile of walkMarkdownFiles(convRoot)) {
      let head = '';
      try {
        head = fs.readFileSync(mdFile, 'utf8').slice(0, 600);
      } catch {
        continue;
      }
      const m = SOURCE_HEAD_RE.exec(head);
      if (m && m[2].toLowerCase() === sha256) {
        const outRel = toRel(path.relative(projectRoot, mdFile));
        const originalSource = m[1].trim();
        const method = m[3].trim();
        // 顺手回填台账，后续检查 O(1) 命中
        recordConverted(projectRoot, { sha256, srcRel: originalSource, outRel, method, convDirName });
        return {
          hit: true,
          source: 'scan',
          sha256,
          convertedPath: mdFile,
          convertedRel: outRel,
          originalSource,
          method,
          pages: 0,
        };
      }
    }
  }

  return {
    hit: false,
    source: 'none',
    sha256,
    convertedPath: '',
    convertedRel: '',
    originalSource: '',
    method: '',
    pages: 0,
  };
}

/**
 * 复用已有转换件：为改名/重复拷贝的新路径生成镜像 .md，更新溯源头 source 并登记别名。
 */
export function reuseConvertedMarkdown(projectRoot, newSrcRel, hit, { convDirName = DEFAULT_CONV_DIR } = {}) {
  if (!hit?.hit || !hit.convertedPath) throw new Error('无有效指纹命中记录');
  const content = fs.readFileSync(hit.convertedPath, 'utf8');
  const normSrc = toRel(newSrcRel);
  const targetAbs = path.join(projectRoot, convDirName, `${normSrc}.md`);
  const targetRel = toRel(path.relative(projectRoot, targetAbs));

  const updated = content.replace(
    /^<!--\s*source:\s*[^|]+\|/,
    `<!-- source: ${normSrc} |`,
  );

  fs.mkdirSync(path.dirname(targetAbs), { recursive: true });
  fs.writeFileSync(targetAbs, updated, 'utf8');
  recordConverted(projectRoot, {
    sha256: hit.sha256,
    srcRel: normSrc,
    outRel: hit.convertedRel,
    method: hit.method,
    pages: hit.pages,
    convDirName,
  });

  return { ok: true, targetPath: targetAbs, targetRel, reusedFrom: hit.convertedRel };
}

// ---------------------------------------------------------------- PDF 单页 OCR 重试与局部回填

/**
 * 纯函数：把重新识别的单页内容按 `<!-- 第 N 页 -->` 锚点回填到既有 Markdown 中。
 * 保留文件顶部溯源头与其余未重试页面的全部原文；若目标页原本不存在则按页码顺序插入。
 */
export function splicePageBlocks(markdown, pageUpdates) {
  const text = String(markdown || '').replace(/\r\n/g, '\n');
  const updates = new Map();
  for (const [k, v] of Object.entries(pageUpdates || {})) {
    const pg = Number(k);
    if (Number.isInteger(pg) && pg > 0) updates.set(pg, String(v ?? '').trim());
  }
  if (!updates.size) return text;

  const matches = [...text.matchAll(PAGE_ANCHOR_RE)];
  if (!matches.length) {
    // 原文档尚无页锚：保留原正文并在末尾按页码追加
    const tail = [...updates.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([pg, body]) => `\n<!-- 第 ${pg} 页 -->\n${body}`)
      .join('\n');
    return `${text.trimEnd()}\n${tail}\n`;
  }

  const preamble = text.slice(0, matches[0].index).trimEnd();
  const blocks = new Map();
  for (let i = 0; i < matches.length; i++) {
    const pg = Number(matches[i][1]);
    const start = matches[i].index + matches[i][0].length;
    const end = i + 1 < matches.length ? matches[i + 1].index : text.length;
    blocks.set(pg, text.slice(start, end).trim());
  }

  for (const [pg, newBody] of updates.entries()) {
    blocks.set(pg, newBody);
  }

  const ordered = [...blocks.entries()].sort((a, b) => a[0] - b[0]);
  const parts = [preamble];
  for (const [pg, body] of ordered) {
    parts.push(`\n<!-- 第 ${pg} 页 -->\n${body}`);
  }
  return `${parts.join('\n')}\n`;
}

/**
 * 对 PDF 指定页码重新执行 OCR，并将结果局部回填到已有转换件 .md。
 * 支持通过 `ocrFn(pdfPath, pageNum)` 注入自定义/模拟 OCR 引擎（便于测试或外部服务接入）。
 */
export async function retryPdfPages(pdfPath, convertedMdPath, pages, { ocrFn = null, tools = null, dryRun = false } = {}) {
  const pageList = [...new Set((pages || []).map((n) => Number(n)).filter((n) => Number.isInteger(n) && n > 0))].sort((a, b) => a - b);
  if (!pageList.length) throw new Error('pages 必须包含至少一个正整数页码');
  if (!fs.existsSync(convertedMdPath)) throw new Error(`转换件不存在：${convertedMdPath}`);
  if (!ocrFn && !fs.existsSync(pdfPath)) throw new Error(`原 PDF 不存在：${pdfPath}`);

  const updates = {};
  const updatedPages = [];
  const failedPages = [];

  let tmpDir = '';
  let workPdf = pdfPath;
  if (!ocrFn) {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yc-retry-'));
    workPdf = path.join(tmpDir, 'in.pdf');
    fs.copyFileSync(pdfPath, workPdf);
  }

  try {
    for (const pg of pageList) {
      try {
        let md = '';
        if (ocrFn) {
          const r = await ocrFn(pdfPath, pg);
          md = typeof r === 'string' ? r : String(r?.markdown || r?.text || '');
        } else {
          const mm = await ocrMarkdown(workPdf, { pages: [pg, pg], tools });
          if (mm.ok) {
            const parts = splitPageMarkers(mm.markdown);
            md = parts ? (parts[pg] || Object.values(parts)[0] || '') : (mm.pages?.[0]?.markdown || mm.markdown || '');
          } else {
            throw new Error(mm.error || 'OCR 识别失败');
          }
        }
        if (!md.trim()) {
          failedPages.push({ page: pg, error: '识别结果为空' });
        } else {
          updates[pg] = md.trim();
          updatedPages.push(pg);
        }
      } catch (err) {
        failedPages.push({ page: pg, error: String(err?.message || err) });
      }
    }
  } finally {
    if (tmpDir) {
      try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* */ }
    }
  }

  const originalMd = fs.readFileSync(convertedMdPath, 'utf8');
  const mergedMd = splicePageBlocks(originalMd, updates);

  if (!dryRun && updatedPages.length > 0) {
    const tmpOut = `${convertedMdPath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmpOut, mergedMd, 'utf8');
    fs.renameSync(tmpOut, convertedMdPath);
  }

  return {
    ok: updatedPages.length > 0 && failedPages.length === 0,
    updatedPages,
    failedPages,
    markdown: mergedMd,
    path: convertedMdPath,
  };
}

// ---------------------------------------------------------------- .docx 内嵌图片提取（word/media/*）

/**
 * 从 .docx（ZIP 容器）中提取 word/media/* 下的内嵌图片（如微信截图、转账凭证）。
 * 纯 Node 标准库解包，支持 SHA-256 去重及可选 `ocrFn(imagePath, info)` 识别回调。
 */
export async function extractDocxImages(docxPath, {
  destDir = '',
  ocrFn = null,
  dedup = true,
} = {}) {
  if (!fs.existsSync(docxPath)) throw new Error(`Word 文件不存在：${docxPath}`);
  const buf = fs.readFileSync(docxPath);
  const entries = listEntries(buf);

  const outDir = destDir || fs.mkdtempSync(path.join(os.tmpdir(), 'yc-docx-img-'));
  fs.mkdirSync(outDir, { recursive: true });

  const images = [];
  const skipped = [];
  const seenHashes = new Set();

  for (const e of entries) {
    if (e.dir) continue;
    const norm = e.name.replace(/\\/g, '/');
    if (!/^word\/media\//i.test(norm)) continue;
    const baseName = path.basename(norm);
    const ext = path.extname(baseName).toLowerCase();
    if (!IMAGE_EXTS.has(ext)) {
      skipped.push({ name: norm, reason: `非图片格式（${ext || '无扩展名'}）` });
      continue;
    }
    if (e.flags & 0x1) {
      skipped.push({ name: norm, reason: '加密条目' });
      continue;
    }

    const lo = e.localOff;
    if (buf.readUInt32LE(lo) !== 0x04034b50) {
      skipped.push({ name: norm, reason: 'ZIP 本地头损坏' });
      continue;
    }
    const start = lo + 30 + buf.readUInt16LE(lo + 26) + buf.readUInt16LE(lo + 28);
    const raw = buf.subarray(start, start + e.compSize);

    let data;
    try {
      if (e.method === 0) data = raw;
      else if (e.method === 8) data = zlib.inflateRawSync(raw, { maxOutputLength: Math.max(e.size, 1) });
      else {
        skipped.push({ name: norm, reason: `不支持的压缩方式 ${e.method}` });
        continue;
      }
    } catch (err) {
      skipped.push({ name: norm, reason: `解压失败：${err.message}` });
      continue;
    }

    const sha256 = crypto.createHash('sha256').update(data).digest('hex');
    if (dedup && seenHashes.has(sha256)) {
      skipped.push({ name: norm, reason: '重复图片已跳过' });
      continue;
    }
    seenHashes.add(sha256);

    const safeName = baseName.replace(/[^a-zA-Z0-9._-]/g, '_');
    const outPath = path.join(outDir, safeName);
    fs.writeFileSync(outPath, data);

    const item = {
      name: baseName,
      entry: norm,
      ext,
      size: data.length,
      sha256,
      path: outPath,
      ocrText: '',
    };

    if (typeof ocrFn === 'function') {
      try {
        const res = await ocrFn(outPath, item);
        item.ocrText = typeof res === 'string' ? res.trim() : String(res?.text || res?.markdown || '').trim();
      } catch (err) {
        item.ocrError = String(err?.message || err);
      }
    }

    images.push(item);
  }

  let markdownSection = '';
  if (images.length) {
    const lines = [`\n## 文档内嵌图片识别结果（提取于 ${today()}）\n`];
    for (let i = 0; i < images.length; i++) {
      const img = images[i];
      lines.push(`### 图片 ${i + 1}：${img.name}`);
      if (img.ocrText) lines.push(img.ocrText);
      else if (img.ocrError) lines.push(`〔识别失败：${img.ocrError}〕`);
      else lines.push(`〔待视觉识读：${img.name}〕`);
      lines.push('');
    }
    markdownSection = lines.join('\n');
  }

  return {
    ok: true,
    destDir: outDir,
    count: images.length,
    images,
    skipped,
    markdownSection,
  };
}

// ---------------------------------------------------------------- 二维码/条码提取钩子

/**
 * 识别二维码/条码文本对应的法律实务类型（增值税发票查验、法院电子送达、企业公示等）。
 */
export function classifyQrPayload(rawText) {
  const raw = String(rawText || '').trim();
  if (!raw) return null;

  // 增值税发票二维码标准格式：01,04,发票代码,发票号码,金额,开票日期,校验码,随机码
  const invMatch = /^01,(\d{2}),(\d{10,12}|),(\d{8,20}),([0-9.]+),(\d{8}),([^,]*)/.exec(raw);
  if (invMatch || /inv-veri\.chinatax\.gov\.cn|etax\..*\.chinatax\.gov\.cn/i.test(raw)) {
    return {
      type: 'invoice',
      label: '增值税发票查验码',
      raw,
      parsed: invMatch ? {
        invoice_type: invMatch[1],
        invoice_code: invMatch[2],
        invoice_no: invMatch[3],
        amount: invMatch[4],
        date: invMatch[5],
        check_code: invMatch[6],
      } : { url: raw },
    };
  }

  if (/court\.gov\.cn|12368|zjsfgkw|susong|splcgk|wenshu/i.test(raw)) {
    return {
      type: 'court_service',
      label: '法院送达/诉讼平台二维码',
      raw,
      parsed: { url: raw },
    };
  }

  if (/gsxt\.gov\.cn|统一社会信用代码|91[0-9A-Z]{16}/i.test(raw)) {
    const creditMatch = /(91[0-9A-HJ-NPQRTUWXY]{16})/.exec(raw);
    return {
      type: 'enterprise',
      label: '市场主体/营业执照二维码',
      raw,
      parsed: { credit_code: creditMatch ? creditMatch[1] : '', url: /^https?:\/\//i.test(raw) ? raw : '' },
    };
  }

  if (/^https?:\/\//i.test(raw)) {
    return { type: 'url', label: '网页链接二维码', raw, parsed: { url: raw } };
  }

  return { type: 'text', label: '文本二维码/条码', raw, parsed: {} };
}

const PY_QR_SCAN = [
  'import json, sys',
  'p = sys.argv[1]',
  'out = []',
  'try:',
  '    from PIL import Image',
  '    from pyzbar.pyzbar import decode',
  '    for obj in decode(Image.open(p)):',
  '        out.append(obj.data.decode("utf-8", errors="replace"))',
  '    print(json.dumps({"engine": "pyzbar", "values": out}, ensure_ascii=False))',
  '    sys.exit(0)',
  'except Exception:',
  '    pass',
  'try:',
  '    import cv2',
  '    img = cv2.imread(p)',
  '    det = cv2.QRCodeDetector()',
  '    ok, decoded, _, _ = det.detectAndDecodeMulti(img)',
  '    if ok and decoded: out = [x for x in decoded if x]',
  '    print(json.dumps({"engine": "opencv", "values": out}, ensure_ascii=False))',
  '    sys.exit(0)',
  'except Exception:',
  '    print(json.dumps({"engine": "none", "values": []}))',
].join('\n');

/**
 * 提取图片/材料中的二维码与条码线索。
 * 支持注入 `decodeFn(filePath)`（返回字符串数组）；未注入时自动探测本机 Python pyzbar/opencv，无解码库时优雅降级。
 */
export async function extractQrHints(filePath, { decodeFn = null, pythonBin = '' } = {}) {
  if (!decodeFn && !fs.existsSync(filePath)) {
    return { ok: false, available: false, hints: [], engine: '', note: `文件不存在：${filePath}` };
  }

  if (typeof decodeFn === 'function') {
    const rawValues = await decodeFn(filePath);
    const list = Array.isArray(rawValues) ? rawValues : (rawValues ? [rawValues] : []);
    const hints = list.map(classifyQrPayload).filter(Boolean);
    return { ok: true, available: true, hints, engine: 'custom', note: '' };
  }

  const py = pythonBin || findBin('python') || findBin('python3');
  if (!py) {
    return { ok: true, available: false, hints: [], engine: 'none', note: '未检测到 Python 或二维码解码库（可选安装 pyzbar / opencv-python）' };
  }

  const r = await run(py, ['-c', PY_QR_SCAN, filePath], { timeout: 20000 });
  if (r.code !== 0 || !String(r.stdout || '').trim()) {
    return { ok: true, available: false, hints: [], engine: 'none', note: '本机未安装二维码解码库，已跳过' };
  }

  try {
    const parsed = JSON.parse(r.stdout.trim());
    const available = parsed.engine && parsed.engine !== 'none';
    const hints = (parsed.values || []).map(classifyQrPayload).filter(Boolean);
    return {
      ok: true,
      available: Boolean(available),
      hints,
      engine: parsed.engine || 'none',
      note: available ? '' : '未安装 pyzbar/opencv-python，已跳过二维码扫描',
    };
  } catch {
    return { ok: true, available: false, hints: [], engine: 'none', note: '二维码探测输出解析失败' };
  }
}

// ---------------------------------------------------------------- 加密 PDF 检测

/**
 * 检测 PDF 是否加密（纯二进制扫描 %PDF- 头与 /Encrypt 字典，无需外部工具即可判定）。
 * 若提供 `password` 且本机有 qpdf（或注入 `runFn`），可尝试校验/解锁输出至 `unlockToPath`。
 */
export async function checkPdfEncrypted(pdfPath, { password = '', unlockToPath = '', runFn = run } = {}) {
  if (!fs.existsSync(pdfPath)) {
    return { isPdf: false, encrypted: false, version: '', reason: `文件不存在：${pdfPath}`, unlocked: false, unlockMethod: '' };
  }

  const buf = fs.readFileSync(pdfPath);
  const head = buf.subarray(0, 16).toString('latin1');
  const verMatch = /^%PDF-(\d+\.\d+)/.exec(head);
  if (!verMatch) {
    return { isPdf: false, encrypted: false, version: '', reason: '文件头不是有效的 %PDF- 格式', unlocked: false, unlockMethod: '' };
  }

  // 检查文件头部与尾部（及小文件全文）是否包含 /Encrypt 字典引用
  const scanStr = buf.length <= 2 * 1024 * 1024
    ? buf.toString('latin1')
    : `${buf.subarray(0, 262144).toString('latin1')}\n${buf.subarray(buf.length - 262144).toString('latin1')}`;

  const hasEncryptRef = /\/Encrypt\s+(\d+\s+\d+\s+R|<<)/.test(scanStr);
  const hasFilterStandard = /\/Filter\s*\/Standard\b/.test(scanStr);
  const encrypted = hasEncryptRef || hasFilterStandard;

  const result = {
    isPdf: true,
    encrypted,
    version: verMatch[1],
    reason: encrypted ? '检测到 PDF /Encrypt 加密字典' : '未检测到加密标记',
    unlocked: false,
    unlockMethod: '',
  };

  if (encrypted && password) {
    const qpdf = findBin('qpdf');
    if (qpdf && unlockToPath) {
      const r = await runFn(qpdf, [`--password=${password}`, '--decrypt', pdfPath, unlockToPath], { timeout: 60000 });
      if (r.code === 0) {
        result.unlocked = true;
        result.unlockMethod = 'qpdf';
      } else {
        result.reason = `口令解锁失败：${String(r.stderr || r.stdout || '').trim().slice(0, 160)}`;
      }
    } else if (!qpdf) {
      result.reason = 'PDF 已加密；本机未安装 qpdf，无法自动按口令解密';
    }
  }

  return result;
}
