// r-lawdesk · RSY
// 工作台程序完整性校验（SHA-256 清单）：
//   构建时（scripts/build.mjs）对核心运行文件生成 integrity.json；
//   运行态（设置 → 关于、lawdesk_doctor）核验核心脚本与护栏是否被意外改动或缺失。
//   源码开发仓库（存在 .git 目录）默认标为开发模式，不干扰日常开发。
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const INTEGRITY_FILE = 'integrity.json';
const TEXT_EXT = new Set(['.mjs', '.js', '.json', '.html', '.css', '.sh', '.cmd', '.md', '.txt']);

const PLUGIN_ROOT_DEFAULT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

/** 文本文件统一按 LF 规范化后算哈希，避免跨平台检出 CRLF/LF 差异引发误报。 */
export function hashFile(absPath) {
  const buf = fs.readFileSync(absPath);
  const ext = path.extname(absPath).toLowerCase();
  const data = TEXT_EXT.has(ext) ? Buffer.from(buf.toString('utf8').replace(/\r\n/g, '\n'), 'utf8') : buf;
  return crypto.createHash('sha256').update(data).digest('hex');
}

/** 收集插件内受保护的核心运行文件（相对 pluginRoot，统一正斜杠并排序）。 */
export function collectCoreFiles(pluginRoot = PLUGIN_ROOT_DEFAULT) {
  const out = [];
  const addFile = (rel) => {
    const abs = path.join(pluginRoot, ...rel.split('/'));
    if (fs.existsSync(abs) && fs.statSync(abs).isFile()) out.push(rel);
  };
  const addDir = (relDir, extSet = null) => {
    const absDir = path.join(pluginRoot, ...relDir.split('/'));
    if (!fs.existsSync(absDir)) return;
    for (const e of fs.readdirSync(absDir, { withFileTypes: true })) {
      if (!e.isFile()) continue;
      if (extSet && !extSet.has(path.extname(e.name).toLowerCase())) continue;
      out.push(`${relDir}/${e.name}`);
    }
  };
  addFile('.zcode-plugin/plugin.json');
  addFile('.mcp.json');
  addFile('package.json');
  addFile('dist/board.html');
  addFile('mcp/server.mjs');
  addDir('mcp/lib', new Set(['.mjs']));
  addDir('mcp/assets', new Set(['.json']));
  addDir('hooks', new Set(['.mjs', '.json', '.sh', '.cmd']));
  addDir('extension', new Set(['.mjs']));
  return [...new Set(out)].sort();
}

/** 判断插件目录是否位于源码开发仓库（上两级内存在 .git）。 */
export function isDevRepo(pluginRoot = PLUGIN_ROOT_DEFAULT) {
  const root = path.resolve(pluginRoot);
  return fs.existsSync(path.join(root, '.git')) || fs.existsSync(path.join(path.dirname(root), '.git'));
}

/** 生成完整性清单对象（不直接写盘，方便测试与 build.mjs 共用）。 */
export function buildManifest(pluginRoot = PLUGIN_ROOT_DEFAULT, version = '') {
  const files = {};
  for (const rel of collectCoreFiles(pluginRoot)) {
    files[rel] = hashFile(path.join(pluginRoot, ...rel.split('/')));
  }
  return {
    schema: 1,
    version: String(version || ''),
    generated_at: new Date().toISOString(),
    files,
  };
}

/**
 * 核验工作台核心运行文件完整性。
 * @param {string} [pluginRoot]
 * @param {{ force?: boolean }} [opts] force=true 强制校验（即使在 .git 仓库内，供自检用）
 */
export function verifyIntegrity(pluginRoot = PLUGIN_ROOT_DEFAULT, { force = false } = {}) {
  const root = path.resolve(pluginRoot);
  if (!force && isDevRepo(root)) {
    return { status: 'dev', ok: true, checked: 0, modified: [], missing: [], message: '开发模式（源码仓库内跳过运行态校验）' };
  }
  const manifestPath = path.join(root, INTEGRITY_FILE);
  if (!fs.existsSync(manifestPath)) {
    return { status: 'no_manifest', ok: true, checked: 0, modified: [], missing: [], message: '未附带完整性清单（旧版或未打包）' };
  }
  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  } catch (e) {
    return { status: 'tampered', ok: false, checked: 0, modified: [INTEGRITY_FILE], missing: [], message: `完整性清单损坏：${e.message}` };
  }
  const entries = manifest?.files && typeof manifest.files === 'object' ? Object.entries(manifest.files) : [];
  if (!entries.length) {
    return { status: 'tampered', ok: false, checked: 0, modified: [INTEGRITY_FILE], missing: [], message: '完整性清单为空' };
  }
  const modified = [];
  const missing = [];
  for (const [rel, expected] of entries) {
    const abs = path.join(root, ...rel.split('/'));
    if (!fs.existsSync(abs)) {
      missing.push(rel);
      continue;
    }
    try {
      if (hashFile(abs) !== expected) modified.push(rel);
    } catch {
      modified.push(rel);
    }
  }
  const ok = modified.length === 0 && missing.length === 0;
  return {
    status: ok ? 'ok' : 'tampered',
    ok,
    checked: entries.length,
    version: String(manifest.version || ''),
    generated_at: String(manifest.generated_at || ''),
    modified,
    missing,
    message: ok
      ? `核心程序文件完整（已核验 ${entries.length} 个文件）`
      : `检测到工作台程序文件异常：${modified.length ? `${modified.length} 个被改动` : ''}${modified.length && missing.length ? '，' : ''}${missing.length ? `${missing.length} 个缺失` : ''}`,
  };
}
