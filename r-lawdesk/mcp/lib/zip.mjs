// 极简 zip 解压（只用 Node 标准库）：stored / deflate 两种压缩方式。
// 防护：zip-slip（绝对路径、..）、条目数与解压总量上限、单条压缩比上限、加密包、zip64 拒收。
// 文件名编码：UTF-8 标志位 → UTF-8；Info-ZIP Unicode Path 扩展 → UTF-8；否则按 GBK 解
// （国内 Windows 打的包几乎都是 GBK 文件名），解不了退回 latin1。
// rar / 7z 无标准库实现，调用方提示用户手动解压。

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const MAX_ENTRIES = 5000;
const MAX_TOTAL = 2 * 1024 * 1024 * 1024; // 2 GB
const MAX_RATIO = 200;

export class ZipError extends Error {}

let gbk = null;
try {
  gbk = new TextDecoder('gbk', { fatal: true });
} catch {
  gbk = null;
}

function decodeName(buf, utf8Flag) {
  if (utf8Flag) return buf.toString('utf8');
  // 纯 ASCII 直接返回
  if (buf.every((b) => b < 0x80)) return buf.toString('latin1');
  // 先试 UTF-8（有些工具不置标志位但写的就是 UTF-8）
  const u = buf.toString('utf8');
  if (!u.includes('�')) return u;
  if (gbk) {
    try {
      return gbk.decode(buf);
    } catch {
      /* fall through */
    }
  }
  return buf.toString('latin1');
}

function unicodePathExtra(extra) {
  let i = 0;
  while (i + 4 <= extra.length) {
    const id = extra.readUInt16LE(i);
    const size = extra.readUInt16LE(i + 2);
    if (id === 0x7075 && size >= 5 && i + 4 + size <= extra.length) {
      return extra.subarray(i + 9, i + 4 + size).toString('utf8');
    }
    i += 4 + size;
  }
  return null;
}

function findEocd(buf) {
  const min = Math.max(0, buf.length - 0xffff - 22);
  for (let i = buf.length - 22; i >= min; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) return i;
  }
  throw new ZipError('不是有效的 zip 文件（找不到目录尾）');
}

export function listEntries(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 22) throw new ZipError('不是有效的 zip 文件（文件过短）');
  const eocd = findEocd(buf);
  const count = buf.readUInt16LE(eocd + 10);
  const cdSize = buf.readUInt32LE(eocd + 12);
  const cdOff = buf.readUInt32LE(eocd + 16);
  if (count === 0xffff || cdOff === 0xffffffff || cdSize === 0xffffffff) throw new ZipError('zip64 格式暂不支持，请手动解压');
  if (count > MAX_ENTRIES) throw new ZipError(`条目过多（${count}），疑似异常压缩包`);
  if (cdOff > buf.length) throw new ZipError('中央目录偏移越界损坏');
  const entries = [];
  let p = cdOff;
  for (let n = 0; n < count; n++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) throw new ZipError('中央目录损坏');
    const flags = buf.readUInt16LE(p + 8);
    const method = buf.readUInt16LE(p + 10);
    const compSize = buf.readUInt32LE(p + 20);
    const size = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const localOff = buf.readUInt32LE(p + 42);
    const entryEnd = p + 46 + nameLen + extraLen + commentLen;
    if (entryEnd > buf.length) throw new ZipError('中央目录条目越界损坏');
    const nameBuf = buf.subarray(p + 46, p + 46 + nameLen);
    const extra = buf.subarray(p + 46 + nameLen, p + 46 + nameLen + extraLen);
    const name = unicodePathExtra(extra) || decodeName(nameBuf, (flags & 0x800) !== 0);
    entries.push({ name, flags, method, compSize, size, localOff, dir: name.endsWith('/') || name.endsWith('\\') });
    p = entryEnd;
  }
  return entries;
}

function safeRel(name) {
  const norm = name.replace(/\\/g, '/');
  if (norm.startsWith('/') || /^[a-zA-Z]:/.test(norm)) return null;
  const parts = norm.split('/').filter((s) => s && s !== '.');
  if (parts.some((s) => s === '..')) return null;
  const clean = parts.map((s) => s.replace(/[:*?"<>|\u0000-\u001f]/g, '_').trim()).filter(Boolean);
  return clean.length ? clean.join(path.sep) : null;
}

/** 把 zipPath 解压到 destDir；返回 { files: [相对路径], skipped: [{name, reason}] }。 */
export function extractZip(zipPath, destDir) {
  const buf = fs.readFileSync(zipPath);
  const entries = listEntries(buf);
  const total = entries.reduce((s, e) => s + e.size, 0);
  if (total > MAX_TOTAL) throw new ZipError('解压后体积超过 2GB，疑似压缩炸弹，请手动处理');
  const files = [];
  const skipped = [];
  const root = path.resolve(destDir);
  let extractedBytes = 0;
  fs.mkdirSync(root, { recursive: true });
  for (const e of entries) {
    if (e.dir) continue;
    const rel = safeRel(e.name);
    if (!rel) {
      skipped.push({ name: e.name, reason: '路径不安全，已跳过' });
      continue;
    }
    if (rel.split(path.sep).some((s) => s === '__MACOSX') || path.basename(rel) === '.DS_Store') continue;
    if (e.flags & 0x1) {
      skipped.push({ name: e.name, reason: '加密条目，需手动解压' });
      continue;
    }
    if ((e.compSize === 0 && e.size > 0) || (e.compSize > 0 && e.size / e.compSize > MAX_RATIO && e.size > 5 * 1024 * 1024)) {
      skipped.push({ name: e.name, reason: '压缩比异常，已跳过' });
      continue;
    }
    const lo = e.localOff;
    if (lo < 0 || lo + 30 > buf.length || buf.readUInt32LE(lo) !== 0x04034b50) {
      skipped.push({ name: e.name, reason: '本地头损坏' });
      continue;
    }
    const start = lo + 30 + buf.readUInt16LE(lo + 26) + buf.readUInt16LE(lo + 28);
    if (start < 0 || start + e.compSize > buf.length) {
      skipped.push({ name: e.name, reason: '压缩数据越界损坏' });
      continue;
    }
    const raw = buf.subarray(start, start + e.compSize);
    const remain = MAX_TOTAL - extractedBytes;
    if (remain <= 0) throw new ZipError('累计解压体积超过 2GB，疑似压缩炸弹，请手动处理');
    let data;
    try {
      if (e.method === 0) {
        if (raw.length > remain) throw new ZipError('累计解压体积超过 2GB，疑似压缩炸弹，请手动处理');
        data = raw;
      } else if (e.method === 8) {
        data = zlib.inflateRawSync(raw, { maxOutputLength: Math.min(remain, Math.max(e.size, 1024 * 1024)) });
      } else {
        skipped.push({ name: e.name, reason: `不支持的压缩方式 ${e.method}` });
        continue;
      }
    } catch (err) {
      if (err instanceof ZipError) throw err;
      skipped.push({ name: e.name, reason: `解压失败：${err.message}` });
      continue;
    }
    extractedBytes += data.length;
    if (extractedBytes > MAX_TOTAL) throw new ZipError('累计解压体积超过 2GB，疑似压缩炸弹，请手动处理');
    const out = path.join(root, rel);
    if (!path.resolve(out).startsWith(root + path.sep)) {
      skipped.push({ name: e.name, reason: '路径越界，已跳过' });
      continue;
    }
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, data);
    files.push(rel);
  }
  return { files, skipped };
}
