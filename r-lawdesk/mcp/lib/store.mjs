// 数据层：配置、项目（matter.json）扫描与写入、运行中标记。
//
// 存放位置：
//   插件自身状态  ~/.zcode/r-lawdesk/（config.json、running.json、activity.json）
//                 可用环境变量 LAWDESK_HOME 改位置
//   业务数据      <案件库根>/ 下：项目 <分类>/<项目名>/matter.json
// 业务数据跟着案件库走（备份/同步/换电脑一起带走），插件状态只是本机运行痕迹。
// 客户只作 matter.json 里的纯文本字段（用户 2026-11-08 定：不做客户库、不做利益冲突检索；
// 旧客户库实现已删，历史在 git）。
// 只依赖 Node 标准库。

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  ALL_STAGING_DIRS, categoryLabel, categoryOf, ITEM_CATEGORIES, LEGACY_STAGING_DIRS, normCategory, sharedStagingName, normStatus, presetOf, STAGING_DIR, statusLabel,
} from './presets.mjs';
import { decryptSecret, encryptSecret } from './vault.mjs';
import { OPEN_TURN_STALE_MS, zcodeActiveAgents, zcodeSessions, zcodeTurnLedger } from './zcode-sessions.mjs';
import { mergeCrossReviewPatch, normalizeCrossReviewConfig } from './cross-review/config.mjs';

export const HOME = process.env.LAWDESK_HOME || path.join(os.homedir(), '.zcode', 'r-lawdesk');
const currentHome = () => process.env.LAWDESK_HOME || HOME;
const PLUGIN_ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const READONLY_DIR_RE = /[\\/](?:01_委托材料|01_客户文件|02_客户提供|06_对方提交|07_法院文件)(?:【只读】)?(?:[\\/]|$)/;
const SENSITIVE_NAME_RE = /^(?:\.env(?:\..+)?|id_rsa.*|id_ed25519.*|config\.toml)$/i;
const SENSITIVE_EXT_RE = /\.(?:pem|key|pfx|p12)$/i;

/** 解析真实规范路径（不存在的文件向上回溯最近存在祖先 realpath，Windows 统一小写）。 */
export function resolveRealPath(targetPath) {
  const raw = String(targetPath || '').trim();
  if (!raw || !path.isAbsolute(raw)) throw new UserError(`需要绝对路径：${raw || '（空）'}`);
  const abs = path.resolve(raw);
  const tail = [];
  let cur = abs;
  let real = abs;
  for (;;) {
    try {
      real = path.join(fs.realpathSync(cur), ...tail);
      break;
    } catch {
      const parent = path.dirname(cur);
      if (parent === cur) break;
      tail.unshift(path.basename(cur));
      cur = parent;
    }
  }
  return real;
}

const cmpPath = (p) => (process.platform === 'win32' ? path.resolve(String(p || '')).toLowerCase() : path.resolve(String(p || '')));
const isUnder = (root, target) => {
  const r = cmpPath(root);
  const t = cmpPath(target);
  return t === r || t.startsWith(r + path.sep);
};

function isInTmpWorkspace(real) {
  const tmp = resolveRealPath(os.tmpdir());
  if (!isUnder(tmp, real)) return false;
  // 即使 LAWDESK_HOME 位于 os.tmpdir() 下（单测环境），HOME 本身仍视为绝对禁区
  if (isUnder(resolveRealPath(currentHome()), real)) return false;
  return true;
}

function sensitiveRoots() {
  const home = os.homedir();
  const list = [
    currentHome(),
    path.join(home, '.zcode'),
    path.join(home, '.gemini'),
    path.join(home, '.claude'),
    path.join(home, '.agents'),
    path.join(home, '.ssh'),
    path.join(home, '.aws'),
    path.join(home, '.config'),
    path.join(home, '.mineru'),
    PLUGIN_ROOT_DIR,
  ];
  const siblingPro = path.join(path.dirname(PLUGIN_ROOT_DIR), 'lawdesk-pro');
  list.push(siblingPro);
  if (process.platform === 'win32') {
    if (process.env.APPDATA) list.push(process.env.APPDATA);
    if (process.env.LOCALAPPDATA) list.push(process.env.LOCALAPPDATA);
    list.push('C:\\Windows', 'C:\\Program Files', 'C:\\Program Files (x86)', 'C:\\ProgramData');
  } else {
    list.push('/etc', '/usr', '/var', '/System', '/Library');
  }
  return list.filter(Boolean).map((p) => {
    try { return resolveRealPath(p); } catch { return path.resolve(p); }
  });
}

function assertNotSensitive(real, label = '文件') {
  const base = path.basename(real);
  const segs = real.split(path.sep);
  if (segs.includes('.git') || SENSITIVE_NAME_RE.test(base) || SENSITIVE_EXT_RE.test(base)) {
    throw new UserError(`安全限制：禁止访问敏感${label}（${base}）`);
  }
  // 最高优先级：即使位于 os.tmpdir()，当前 HOME（r-lawdesk 配置/凭据库）一律禁访
  if (isUnder(resolveRealPath(currentHome()), real)) {
    throw new UserError(`安全限制：禁止直接访问工作台配置与凭据目录（${label}）`);
  }
  if (isInTmpWorkspace(real)) return;
  for (const sr of sensitiveRoots()) {
    if (isUnder(sr, real)) {
      throw new UserError(`安全限制：禁止访问系统、插件或凭据目录（${label}）`);
    }
  }
}

function hasMatterAncestor(real) {
  let cur = real;
  for (let i = 0; i < 6; i++) {
    if (fs.existsSync(path.join(cur, 'matter.json'))) return true;
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return false;
}

/** 校验只读路径：拒绝敏感凭据/配置/系统/插件目录，并可选限制扩展名。返回解析后的真实绝对路径。 */
export function assertSafeReadPath(targetPath, { label = '路径', allowedExts = null } = {}) {
  const real = resolveRealPath(targetPath);
  assertNotSensitive(real, label);
  if (Array.isArray(allowedExts) && allowedExts.length) {
    const ext = path.extname(real).toLowerCase();
    if (!allowedExts.includes(ext)) throw new UserError(`安全限制：${label}仅支持 ${allowedExts.join(' / ')} 格式`);
  }
  return real;
}

/** 校验写入路径：拒绝敏感目录、只读原件目录、raw/ 目录；限制扩展名与工作区边界。 */
export function assertSafeWritePath(targetPath, { label = '输出路径', allowedExts = null, requireWorkspace = true } = {}) {
  const real = resolveRealPath(targetPath);
  assertNotSensitive(real, label);
  if (READONLY_DIR_RE.test(real)) {
    throw new UserError(`安全限制：禁止写入只读原件目录（${label}）`);
  }
  const segs = real.split(path.sep).map((s) => s.toLowerCase());
  if (segs.includes('raw')) {
    const kb = getConfig().kb_root;
    if (kb && isUnder(resolveRealPath(kb), real)) throw new UserError('安全限制：禁止写入知识库 raw/ 只读区');
  }
  if (Array.isArray(allowedExts) && allowedExts.length) {
    const ext = path.extname(real).toLowerCase();
    if (!allowedExts.includes(ext)) throw new UserError(`安全限制：${label}仅支持 ${allowedExts.join(' / ')} 格式`);
  }
  if (requireWorkspace) {
    const cfg = getConfig();
    const roots = [cfg.library_root, ...Object.values(cfg.category_dirs || {})]
      .filter(Boolean).map((p) => resolveRealPath(p));
    const inAllowed = roots.some((r) => isUnder(r, real)) || hasMatterAncestor(real) || isInTmpWorkspace(real);
    if (!inAllowed) {
      throw new UserError(`安全限制：${label}必须位于案件库目录、有效案卷目录或系统临时目录内`);
    }
  }
  return real;
}

/** 校验远程 HTTP(S) URL：生产模式下强制 https 且拒绝私网/回环/元数据地址（防 SSRF / Token 泄露）。 */
export function assertSafeRemoteUrl(rawUrl, { allowLocalHttp = false } = {}) {
  let u;
  try { u = new URL(String(rawUrl || '').trim()); } catch { throw new UserError(`无效的远程地址：${rawUrl}`); }
  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  const isLocal = host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '0.0.0.0';
  if (allowLocalHttp && isLocal && (u.protocol === 'http:' || u.protocol === 'https:')) return u;
  if (u.protocol !== 'https:') throw new UserError(`安全限制：远程地址必须使用 HTTPS 协议（${u.protocol}）`);
  if (isLocal || host.endsWith('.local')) throw new UserError(`安全限制：拒绝访问本机回环地址（${host}）`);
  if (/^10\./.test(host) || /^192\.168\./.test(host) || /^169\.254\./.test(host) || /^172\.(1[6-9]|2\d|3[01])\./.test(host) || /^0\./.test(host) || /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(host) || /^(fc|fd|fe80)/i.test(host)) {
    throw new UserError(`安全限制：拒绝访问内网或链路本地地址（${host}）`);
  }
  return u;
}
const RUNNING_TTL_MS = 3 * 60 * 60 * 1000; // 一轮回答超过 3 小时仍无 Stop，视为异常残留
const SCAN_MAX_DEPTH = 3;

// ---------------------------------------------------------------- 基础工具

export function nowIso() {
  const d = new Date();
  const off = -d.getTimezoneOffset();
  const sign = off >= 0 ? '+' : '-';
  const pad = (n) => String(Math.trunc(Math.abs(n))).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}${sign}${pad(off / 60)}:${pad(off % 60)}`;
}

export function today() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function readJson(file, fallback = null) {
  try {
    let text = fs.readFileSync(file, 'utf8');
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
    return JSON.parse(text);
  } catch {
    return fallback;
  }
}

/** 严格读 JSON（写入路径专用）：文件不存在返回 null；被占用（EBUSY 等）或内容损坏一律抛错。
 *  2026-11-10 审计 A4：一次瞬时读取失败曾把 _case_state.json 当成空状态整文件覆盖，
 *  事实/成果/待办全丢。「读不出来」必须中止写入，绝不能回落成 fallback 再写回。 */
export function readJsonStrict(file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT') return null;
    throw new UserError(`读取 ${path.basename(file)} 失败（${e.code || e.message}）。为避免覆盖原有数据，本次操作已中止，请稍后重试`);
  }
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  try {
    return JSON.parse(text);
  } catch (e) {
    throw new UserError(`${path.basename(file)} 内容损坏（${e.message}）。为避免覆盖原有数据，本次操作已中止；可从同目录 .bak 备份或 git/同步盘历史恢复`);
  }
}

export function writeJsonAtomic(file, data, { backup = false } = {}) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (backup && fs.existsSync(file)) {
    try { fs.copyFileSync(file, `${file}.bak`); } catch { /* 备份失败不阻断写入 */ }
  }
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  try {
    renameRetry(tmp, file);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch { /* 清理残留临时文件 */ }
    throw e;
  }
}

export class UserError extends Error {}

/** 同步休眠（锁自旋 / 占用重试用；Node 主线程允许 Atomics.wait）。 */
export const sleepSync = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** Windows 占用锁码：同步盘上传中 / 阅读器握着句柄 / 杀软扫描中，rename/rm 报这些。 */
const BUSY_CODES = ['EBUSY', 'EPERM', 'EACCES', 'ETXTBSY'];
export const isBusy = (e) => BUSY_CODES.includes(e?.code);

/** 带重试的 rename：占用多为瞬时（几百毫秒），退避几轮再判死。 */
export function renameRetry(src, dst, tries = 4) {
  for (let i = 0; ; i++) {
    try { return fs.renameSync(src, dst); } catch (e) {
      if (!isBusy(e) || i >= tries - 1) throw e;
      sleepSync(150 + i * 200);
    }
  }
}

// ---------------------------------------------------------------- 跨进程文件锁
// 多个进程（MCP 会话 / helper / 钩子 / 面板）会同时读改写同一份共享 JSON（running.json、
// _case_state.json、_staging.json…）。writeJsonAtomic 只防半文件，防不了「读全表→改→写全表」
// 互相覆盖：2026-11-10 审计 A3 实测 40 进程同时开始/结束，运行标记每轮只剩 1-2 条。
// 这里用「锁目录 mkdir 原子争用 + 陈旧破门」把读改写临界区串行化；崩溃残留的锁由后来者回收。

const LOCK_STALE_MS = 30_000;
const LOCK_WAIT_MS = 10_000;
const LOCK_POLL_MS = 25;

/** 跨进程串行执行 fn（以 `<file>.lock` 目录为界），fn 抛错则释放锁并上抛。
 *  只应包 JSON 读改写这类毫秒级临界区；目录复制等慢 IO 一律放锁外，否则超过 30s 会被后来者破门。 */
export function withFileLock(file, fn) {
  const lockPath = `${file}.lock`;
  fs.mkdirSync(path.dirname(lockPath), { recursive: true });
  const deadline = Date.now() + LOCK_WAIT_MS;
  for (;;) {
    try {
      fs.mkdirSync(lockPath);
      try {
        fs.writeFileSync(path.join(lockPath, 'owner.json'), `${JSON.stringify({ pid: process.pid, at: Date.now() })}\n`);
      } catch { /* owner 写失败不影响互斥 */ }
      break;
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      // 已被持有：只在「锁目录 mtime 与 owner 心跳都陈旧」时破门（崩溃残留），且破门本身要原子——
      // 先 rename 成人质目录，抢到者回收，抢不到继续自旋
      let stale = false;
      try {
        const st = fs.statSync(lockPath);
        if (Date.now() - st.mtimeMs > LOCK_STALE_MS) {
          const ow = readJson(path.join(lockPath, 'owner.json'), null);
          stale = !ow?.at || Date.now() - ow.at > LOCK_STALE_MS;
        }
      } catch { stale = false; } // 锁刚好被释放等瞬态：下一轮自旋再说
      if (stale) {
        const hostage = `${lockPath}.stale-${process.pid}-${Date.now()}`;
        try {
          fs.renameSync(lockPath, hostage);
          fs.rmSync(hostage, { recursive: true, force: true });
          continue;
        } catch { /* 别人先破，继续自旋 */ }
      }
      if (Date.now() > deadline) {
        throw new UserError(`文件正被其他进程长时间占用（${path.basename(file)}），请稍后重试；若持续出现，关闭其他会话后删除 ${lockPath} 再试`);
      }
      sleepSync(LOCK_POLL_MS);
    }
  }
  try {
    return fn();
  } finally {
    try { fs.rmSync(lockPath, { recursive: true, force: true }); } catch { /* */ }
  }
}

/** 文件/目录名清洗：去掉 Windows 非法字符与首尾空白、句点。 */
export function safeName(s, max = 80) {
  const out = String(s || '')
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+|\.+$/g, '')
    .slice(0, max)
    .trim();
  return out;
}

/** 路径比较键（Windows 不区分大小写、统一分隔符）。 */
export function pathKey(p) {
  const r = path.resolve(String(p || ''));
  return process.platform === 'win32' ? r.toLowerCase() : r;
}

function splitList(v) {
  if (Array.isArray(v)) return v.map((x) => String(x).trim()).filter(Boolean);
  if (!v) return [];
  return String(v).split(/[,，、;；\n]+/).map((x) => x.trim()).filter(Boolean);
}

// ---------------------------------------------------------------- 配置

const CONFIG_FILE = () => path.join(HOME, 'config.json');

export function defaultLibraryRoot() {
  const docs = path.join(os.homedir(), 'Documents');
  return path.join(fs.existsSync(docs) ? docs : os.homedir(), '律所案件库');
}

// ---------------------------------------------------------------- 回信署名

const SIG_TEXT = ['name', 'title', 'firm', 'phone', 'email', 'address'];
const LOGO_EXT = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/gif': '.gif' };
const LOGO_MAX = 200 * 1024; // 内嵌进每封回信，图越小越好；收件端对 200KB 以下的内嵌图不当附件

/** 合并署名改动：单行项压掉换行；extra 最多 5 行；logo_data（data: 地址）存成 HOME/signature-logo.*，logo 给绝对路径则复制进来，空字符串＝去掉。 */
function patchSignature(cur, p) {
  const sig = { ...cur };
  for (const k of SIG_TEXT) if (p[k] !== undefined) sig[k] = String(p[k] || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 120);
  if (p.extra !== undefined) sig.extra = String(p.extra || '').split(/\r?\n/).map((x) => x.trim()).filter(Boolean).slice(0, 5).map((x) => x.slice(0, 120)).join('\n');
  let img = null;
  if (p.logo_data) {
    const m = /^data:(image\/(?:png|jpeg|gif));base64,([A-Za-z0-9+/=\s]+)$/.exec(String(p.logo_data));
    if (!m) throw new UserError('logo 只支持 PNG、JPG、GIF 图片');
    img = { ext: LOGO_EXT[m[1]], data: Buffer.from(m[2], 'base64') };
  } else if (p.logo) {
    const src = assertSafeReadPath(String(p.logo).trim(), { label: '署名 logo', allowedExts: ['.png', '.jpg', '.jpeg', '.gif'] });
    const ext = path.extname(src).toLowerCase().replace('.jpeg', '.jpg');
    if (!fs.existsSync(src)) throw new UserError(`logo 图片不存在：${src}`);
    img = { ext, data: fs.readFileSync(src) };
  } else if (p.logo === '') {
    for (const e of Object.values(LOGO_EXT)) fs.rmSync(path.join(HOME, `signature-logo${e}`), { force: true });
    sig.logo = '';
  }
  if (img) {
    if (img.data.length > LOGO_MAX) throw new UserError(`logo 图片 ${Math.ceil(img.data.length / 1024)}KB，请压到 200KB 以内（高 100 像素左右就够）`);
    fs.mkdirSync(HOME, { recursive: true });
    for (const e of Object.values(LOGO_EXT)) fs.rmSync(path.join(HOME, `signature-logo${e}`), { force: true });
    sig.logo = path.join(HOME, `signature-logo${img.ext}`);
    fs.writeFileSync(sig.logo, img.data);
  }
  return sig;
}

export function getConfig() {
  const cfg = readJson(CONFIG_FILE(), {}) || {};
  const envRoot = process.env.LAWDESK_LIBRARY_ROOT;
  return {
    library_root: envRoot || cfg.library_root || '',
    library_root_source: envRoot ? 'env' : (cfg.library_root ? 'config' : 'unset'),
    default_lawyer: cfg.default_lawyer || '',
    category_dirs: cfg.category_dirs && typeof cfg.category_dirs === 'object' ? cfg.category_dirs : {},
    // 云端 OCR 一次授权长期有效：开启后所选云端引擎（PaddleOCR / MinerU）可直接上传识别，不再逐次询问
    allow_cloud_ocr: cfg.allow_cloud_ocr === true,
    // OCR 多引擎优先级与配置（云端 PaddleOCR / 云端 MinerU / 本地 MinerU）；令牌只写不回显
    ocr: (() => {
      const VALID = ['cloud_paddle', 'cloud_mineru', 'local_mineru'];
      const DEFAULT_ORDER = ['local_mineru', 'cloud_paddle', 'cloud_mineru'];
      const raw = cfg.ocr && typeof cfg.ocr === 'object' ? cfg.ocr : {};
      const pad = raw.paddle && typeof raw.paddle === 'object' ? raw.paddle : {};
      const envToken = String(process.env.PADDLEOCR_ACCESS_TOKEN || process.env.PADDLEOCR_MCP_AISTUDIO_ACCESS_TOKEN || process.env.AISTUDIO_TOKEN || '').trim();
      const cfgToken = decryptSecret(String(pad.token || '').trim());
      const token = cfgToken || envToken;
      const tokenHint = token ? (token.length <= 8 ? '已保存' : `${token.slice(0, 4)}…${token.slice(-4)}`) : '';
      const rawPrimary = VALID.includes(raw.primary) ? raw.primary : '';
      const rawOrder = Array.isArray(raw.order) ? [...new Set(raw.order.filter((k) => VALID.includes(k)))] : [];
      const order = [];
      if (rawPrimary) order.push(rawPrimary);
      for (const k of rawOrder) if (!order.includes(k)) order.push(k);
      for (const k of DEFAULT_ORDER) if (!order.includes(k)) order.push(k);
      const primary = rawPrimary || order[0];
      const maxPages = Number.isInteger(Number(pad.max_pages_per_doc)) ? Math.max(1, Math.min(1000, Number(pad.max_pages_per_doc))) : 100;
      const dailyLimit = Number.isInteger(Number(pad.daily_limit)) ? Math.max(1, Math.min(10_000_000, Number(pad.daily_limit))) : 60000;
      return {
        primary,
        primary_set: !!rawPrimary,
        fallback: raw.fallback !== false,
        order,
        paddle: {
          endpoint: typeof pad.endpoint === 'string' && pad.endpoint.trim()
            ? pad.endpoint.trim().replace(/\/+$/, '') : 'https://paddleocr.aistudio-app.com/api/v2/ocr/jobs',
          model: typeof pad.model === 'string' && pad.model.trim() ? pad.model.trim() : 'PaddleOCR-VL-1.8',
          token_set: !!token,
          token_source: cfgToken ? 'config' : envToken ? 'env' : '',
          token_hint: tokenHint,
          max_pages_per_doc: maxPages,
          daily_limit: dailyLimit,
          use_orientation: pad.use_orientation === true,
          use_unwarping: pad.use_unwarping === true,
          use_chart: pad.use_chart === true,
        },
      };
    })(),
    // 每日简报产物目录：null/''=未启用（不内置任何默认路径）、字符串=指定目录
    digest_dir: cfg.digest_dir === undefined ? null : cfg.digest_dir,
    // 微信记录读取工具目录（简报依赖自检用）：''＝自动查找
    wechat_tool_dir: typeof cfg.wechat_tool_dir === 'string' ? cfg.wechat_tool_dir : '',
    // 新版本检查（到 GitHub 查发布仓库版本号）：默认开，设置「关于」可关
    check_update: cfg.check_update !== false,
    // 法院送达核验（zxfw 要求输入受送达人手机号或证件号后四位）：只回「是否已设置」，值本身只在 courtVerifyCode() 里读
    court_verify: { type: cfg.court_verify?.type === 'zjhm' ? 'zjhm' : 'sjhm', set: /^[0-9Xx]{4}$/.test(decryptSecret(String(cfg.court_verify?.last4 || ''))) },
    // 邮件收件（himalaya）：账号名 ''＝用 himalaya 的默认账号（与每日简报同一个）；只收这一个邮箱的这一个文件夹
    mail: {
      account: typeof cfg.mail?.account === 'string' ? cfg.mail.account : '',
      mailbox: typeof cfg.mail?.mailbox === 'string' && cfg.mail.mailbox ? cfg.mail.mailbox : 'INBOX',
      since_days: Number.isInteger(cfg.mail?.since_days) && cfg.mail.since_days > 0 ? cfg.mail.since_days : 3,
      // 自动收取间隔（分钟）：0＝关；默认 15。只在 ZCode 开着时由插件服务定时收，且要先手动成功收过一次
      auto_minutes: Number.isInteger(cfg.mail?.auto_minutes) && cfg.mail.auto_minutes >= 0 ? cfg.mail.auto_minutes : 15,
      // 本地桥启动命令（himalaya 的 imap.server 指向 127.0.0.1 一类前置服务的部署才填）：「测试连接」探不到端口时按它拉起一次；空＝没有桥
      bridge_start: typeof cfg.mail?.bridge_start === 'string' ? cfg.mail.bridge_start : '',
      // 回信署名（定稿回信末尾的署名块，弹窗里可选不带）：姓名缺省＝默认承办律师；logo＝HOME 下的一张图（设置页上传）
      signature: Object.fromEntries([...SIG_TEXT, 'extra', 'logo'].map((k) => [k, typeof cfg.mail?.signature?.[k] === 'string' ? cfg.mail.signature[k] : ''])),
    },
    // 飞书 12368 短信群：凭证直接填在设置里（用户从开放平台「凭证与基础信息」复制）。
    // app_secret 只写不回显（app_secret_set=true）；config_path 是兼容模式（转发机器人在用的 feishu_bot.json），两者都给时直接凭证优先
    feishu: {
      enabled: cfg.feishu?.enabled !== false,
      app_id: typeof cfg.feishu?.app_id === 'string' ? cfg.feishu.app_id : '',
      app_secret_set: !!decryptSecret(String(cfg.feishu?.app_secret || '').trim()),
      chat_id: typeof cfg.feishu?.chat_id === 'string' ? cfg.feishu.chat_id : '',
      config_path: typeof cfg.feishu?.config_path === 'string' ? cfg.feishu.config_path : '',
    },
    // 飞书日历同步（WP-04，基于本机 lark-cli calendar，严格只操作映射账本内的事件）
    feishu_calendar: {
      enabled: cfg.feishu_calendar?.enabled === true,
      calendar_id: typeof cfg.feishu_calendar?.calendar_id === 'string' && cfg.feishu_calendar.calendar_id.trim()
        ? cfg.feishu_calendar.calendar_id.trim() : 'primary',
      on_close: cfg.feishu_calendar?.on_close === 'delete' ? 'delete' : 'mark',
      auto_sync: cfg.feishu_calendar?.auto_sync === true,
    },
    // 本地知识库根目录（WP-05，默认 D:\LawDeskKB，可通过 LAWDESK_KB_ROOT 环境变量或配置覆盖）
    kb_root: process.env.LAWDESK_KB_ROOT || (typeof cfg.kb_root === 'string' && cfg.kb_root.trim() ? cfg.kb_root.trim() : 'D:\\LawDeskKB'),
    // 招投标雷达配置（alphalawyer）
    bid_radar: (() => {
      const VALID_SOURCES = new Set(['alphalawyer']);
      const DEFAULT_KWS = ['法律', '律师', '诉讼', '顾问', '合规', '知识产权', '尽调'];
      const rawSources = Array.isArray(cfg.bid_radar?.sources) ? cfg.bid_radar.sources : null;
      let sources;
      if (!rawSources) {
        sources = ['alphalawyer'];
      } else {
        const cleaned = [...new Set(rawSources.map((s) => String(s || '').trim()).filter((s) => VALID_SOURCES.has(s)))];
        // 旧配置只有 ccgp/cebpub/ggzy/custom-rss 时平滑迁移到当前渠道；若用户显式清空 [] 则保留 []
        sources = rawSources.length > 0 && cleaned.length === 0 ? ['alphalawyer'] : cleaned;
      }
      const rawKws = Array.isArray(cfg.bid_radar?.keywords)
        ? cfg.bid_radar.keywords.map((s) => String(s || '').trim()).filter(Boolean)
        : null;
      return {
        enabled: cfg.bid_radar?.enabled !== false,
        sources,
        legal_only: cfg.bid_radar?.legal_only !== false,
        alpha_region: typeof cfg.bid_radar?.alpha_region === 'string' ? cfg.bid_radar.alpha_region.trim() : '',
        keywords: rawKws && rawKws.length ? [...new Set(rawKws)] : DEFAULT_KWS,
        poll_minutes: Number.isFinite(Number(cfg.bid_radar?.poll_minutes)) ? Math.max(0, Math.min(1440, Math.round(Number(cfg.bid_radar.poll_minutes)))) : 60,
        rules: cfg.bid_radar?.rules && typeof cfg.bid_radar.rules === 'object' ? cfg.bid_radar.rules : null,
      };
    })(),
    // L2/L3 异构模型交叉复核配置（公开透明、支持在设置页自选引擎与模型，不含任何 API Key）
    cross_review: normalizeCrossReviewConfig(cfg.cross_review),
    // 微信疑似任务：关注的会话（群名/联系人名，包含即算）；auto_clients＝在办项目的客户简称也算关注
    wechat: {
      chats: Array.isArray(cfg.wechat?.chats) ? cfg.wechat.chats.filter((x) => typeof x === 'string' && x.trim()) : [],
      auto_clients: cfg.wechat?.auto_clients !== false,
    },
    // 首轮初稿护栏本机实测通过的时间（scripts/draft-try.mjs 写入）；''＝没验证过，draft_start 拒绝运行
    draft_guard_ok: typeof cfg.draft_guard_ok === 'string' ? cfg.draft_guard_ok : '',
    // 工作台自带技能的停用与自定义（skill-overrides.mjs）：停用的技能名；自定义＝复制到用户级的那份技能的记录
    bundled_skills_disabled: Array.isArray(cfg.bundled_skills_disabled) ? cfg.bundled_skills_disabled.filter((n) => typeof n === 'string' && n) : [],
    bundled_skills_custom: cfg.bundled_skills_custom && typeof cfg.bundled_skills_custom === 'object' ? cfg.bundled_skills_custom : {},
    // 是否已经首次接管过自带技能的停用状态（首次会把 ZCode 设置里已关的一并导入）
    bundled_skills_synced: cfg.bundled_skills_synced === true,
    suggested_root: defaultLibraryRoot(),
    item_types: allItemTypes(envRoot || cfg.library_root || ''),
    ...effectiveToolProfile(envRoot || cfg.library_root || ''),
  };
}

// ---------------------------------------------------------------- 事项类型（可增删改，2026-11-25 用户提出）
// 存在案件库根的 _lawdesk.json（随案件库同步，换机器不丢；不放本机 config.json）。
// 类型＝{label 显示名, dir 业务目录}：新增自动编号建目录（NN_名称）；改名只改显示名、目录不动
// （改目录会断开既有事项的会话挂接与文件链接）；删除只是不再可选，既有事项与目录原样保留。

const LIB_SETTINGS = (root) => path.join(root, '_lawdesk.json');
export const TOOL_GROUP_NAMES = ['maintenance', 'danger', 'write', 'inbox'];
export const TOOL_PROFILES = ['minimal', 'standard', 'full'];

/** 本库的模型侧工具档位：full / standard / minimal，写 _lawdesk.json 的 tool_profile（随库同步）。无效值＝''。 */
export function libraryToolProfile(root) {
  if (!root) return '';
  try {
    const v = readJson(LIB_SETTINGS(root), {})?.tool_profile;
    return TOOL_PROFILES.includes(v) ? v : '';
  } catch {
    return '';
  }
}

function effectiveToolProfile(root) {
  const env = String(process.env.LAWDESK_TOOL_PROFILE || '').trim().toLowerCase();
  if (TOOL_PROFILES.includes(env)) return { tool_profile: env, tool_profile_source: 'env' };
  const lib = libraryToolProfile(root);
  if (lib) return { tool_profile: lib, tool_profile_source: 'library' };
  return { tool_profile: 'standard', tool_profile_source: 'default' };
}

/** 原子写回本库的模型侧工具档位，同时清除旧分组覆盖避免与新档位打架。 */
export function saveLibraryToolProfile(root, profile) {
  if (!root) throw new UserError('尚未设置案件库根目录，无法保存工具档位');
  const v = String(profile || '').trim().toLowerCase();
  if (v && !TOOL_PROFILES.includes(v)) throw new UserError(`tool_profile 只能是 ${TOOL_PROFILES.join(' / ')}`);
  const f = LIB_SETTINGS(root);
  withFileLock(f, () => {
    const cur = readJsonStrict(f) || {};
    if (v) cur.tool_profile = v;
    else delete cur.tool_profile;
    delete cur.tool_groups_on;
    delete cur.tool_groups_off;
    writeJsonAtomic(f, cur);
  });
}

/** 本库持久覆盖的工具分组：{ on, off }（lawdesk_tools enable/disable 写入，重启后仍生效）。 */
export function libraryToolGroups(root) {
  if (!root) return { on: [], off: [] };
  try {
    const j = readJson(LIB_SETTINGS(root), {}) || {};
    const pick = (v) => (Array.isArray(v) ? Array.from(new Set(v)).filter((g) => TOOL_GROUP_NAMES.includes(g)) : []);
    return { on: pick(j.tool_groups_on), off: pick(j.tool_groups_off) };
  } catch {
    return { on: [], off: [] };
  }
}

/** 原子写回持久覆盖的分组；空数组＝清掉对应键。兼容直接传数组（视作 { on }）。 */
export function saveLibraryToolGroups(root, groups) {
  if (!root) return;
  const f = LIB_SETTINGS(root);
  const norm = (v) => Array.from(new Set(v || [])).filter((g) => TOOL_GROUP_NAMES.includes(g));
  const on = Array.isArray(groups) ? norm(groups) : norm(groups?.on);
  const off = Array.isArray(groups) ? [] : norm(groups?.off).filter((g) => !on.includes(g));
  withFileLock(f, () => {
    const cur = readJsonStrict(f) || {};
    if (on.length) cur.tool_groups_on = on;
    else delete cur.tool_groups_on;
    if (off.length) cur.tool_groups_off = off;
    else delete cur.tool_groups_off;
    writeJsonAtomic(f, cur);
  });
}

function defaultItemTypes(category) {
  return Object.entries(presetOf(category).item_categories || {}).map(([label, dir]) => ({ label, dir }));
}

// 看板轮询会对每个事项查显示名：按库根缓存 2 秒，写入时清掉
const itemTypesCache = { root: '', at: 0, saved: null };
function allItemTypes(root) {
  if (itemTypesCache.root !== root || Date.now() - itemTypesCache.at > 2000) {
    itemTypesCache.root = root;
    itemTypesCache.at = Date.now();
    itemTypesCache.saved = root ? (readJson(LIB_SETTINGS(root), {}) || {}).item_types || {} : {};
  }
  const saved = itemTypesCache.saved;
  return Object.fromEntries(ITEM_CATEGORIES.map((c) => {
    const list = Array.isArray(saved[c]) ? saved[c].filter((t) => t && t.label && t.dir) : null;
    return [c, list && list.length ? list.map((t) => ({ label: String(t.label), dir: String(t.dir) })) : defaultItemTypes(c)];
  }));
}

/** 某类项目当前可选的事项类型 [{label, dir}]。 */
export function itemTypesOf(category) {
  const cat = normCategory(category);
  if (!ITEM_CATEGORIES.includes(cat)) return [];
  return getConfig().item_types[cat] || defaultItemTypes(cat);
}

/** 业务目录 → 当前显示名（改过名的类型按新名显示；已删类型、未知目录按目录名去编号）。 */
export function itemLabelOfDir(dir, category) {
  const all = getConfig().item_types;
  const pools = category && all[category] ? [all[category]] : Object.values(all);
  for (const list of pools) { const t = list.find((x) => x.dir === dir); if (t) return t.label; }
  return String(dir || '').replace(/^\d{2}_/, '');
}

/** 事项类型增删改。action: add {label} / rename {from, to} / remove {label} / reset。 */
export function itemTypesUpdate(category, { action, label, from, to } = {}) {
  const cat = normCategory(category);
  if (!ITEM_CATEGORIES.includes(cat)) throw new UserError(`只有顾问（常法）与专项项目有事项类型，收到：${category}`);
  const root = libraryRoot();
  const file = LIB_SETTINGS(root);
  return withFileLock(file, () => {
    const cur = readJsonStrict(file) || {};
    const types = { ...(cur.item_types || {}) };
    let list = (Array.isArray(types[cat]) && types[cat].length ? types[cat] : defaultItemTypes(cat)).map((t) => ({ ...t }));
    const find = (l) => list.findIndex((t) => t.label === String(l || '').trim());
    if (action === 'add') {
      const l = safeName(label, 20).replace(/\s+/g, '');
      if (!l) throw new UserError('事项类型名不能为空');
      if (find(l) >= 0) throw new UserError(`已有事项类型「${l}」`);
      // 编号接在该类预设目录与已有类型之后（90_转换件 这类保留号段不算）
      const used = [...presetOf(cat).directories.map(([d]) => d), ...list.map((t) => t.dir)]
        .map((d) => Number((/^(\d{2})_/.exec(d) || [])[1])).filter((n) => Number.isFinite(n) && n < 90);
      const n = Math.max(-1, ...used) + 1;
      if (n >= 90) throw new UserError('业务目录编号已用到 89，无法再加');
      list.push({ label: l, dir: `${String(n).padStart(2, '0')}_${l}` });
    } else if (action === 'rename') {
      const i = find(from);
      if (i < 0) throw new UserError(`没有事项类型「${from}」`);
      const l = safeName(to, 20).replace(/\s+/g, '');
      if (!l) throw new UserError('新名称不能为空');
      if (l !== list[i].label && find(l) >= 0) throw new UserError(`已有事项类型「${l}」`);
      list[i].label = l;
    } else if (action === 'remove') {
      const i = find(label);
      if (i < 0) throw new UserError(`没有事项类型「${label}」`);
      if (list.length <= 1) throw new UserError('至少保留一个事项类型');
      list.splice(i, 1);
    } else if (action === 'reset') {
      list = defaultItemTypes(cat);
    } else {
      throw new UserError('action 只能是 add / rename / remove / reset');
    }
    types[cat] = list;
    cur.item_types = types;
    writeJsonAtomic(file, cur);
    itemTypesCache.at = 0;
    return { category: cat, category_label: categoryLabel(cat), item_types: list };
  });
}

export function setConfig(patch) {
  return withFileLock(CONFIG_FILE(), () => {
    const cur = readJsonStrict(CONFIG_FILE()) || {};
    if (patch.library_root !== undefined) {
      const p = String(patch.library_root || '').trim();
      if (!p) throw new UserError('案件库根目录不能为空');
      if (!path.isAbsolute(p)) throw new UserError(`案件库根目录必须是绝对路径：${p}`);
      fs.mkdirSync(p, { recursive: true });
      cur.library_root = path.resolve(p);
    }
    if (patch.default_lawyer !== undefined) cur.default_lawyer = String(patch.default_lawyer || '').trim();
    if (patch.allow_cloud_ocr !== undefined) cur.allow_cloud_ocr = patch.allow_cloud_ocr === true;
    if (patch.ocr !== undefined && patch.ocr && typeof patch.ocr === 'object') {
      const VALID = ['cloud_paddle', 'cloud_mineru', 'local_mineru'];
      const prev = cur.ocr && typeof cur.ocr === 'object' ? cur.ocr : {};
      const next = { ...prev };
      if (patch.ocr.primary !== undefined) {
        if (!VALID.includes(patch.ocr.primary)) throw new UserError(`ocr.primary 只能是 ${VALID.join(' / ')}`);
        next.primary = patch.ocr.primary;
      }
      if (patch.ocr.fallback !== undefined) next.fallback = patch.ocr.fallback !== false;
      if (Array.isArray(patch.ocr.order)) {
        const cleaned = [...new Set(patch.ocr.order.filter((k) => VALID.includes(k)))];
        for (const k of VALID) if (!cleaned.includes(k)) cleaned.push(k);
        next.order = cleaned;
        if (patch.ocr.primary === undefined && cleaned.length) next.primary = cleaned[0];
      } else if (next.primary) {
        const rest = (Array.isArray(next.order) ? next.order : VALID).filter((k) => VALID.includes(k) && k !== next.primary);
        for (const k of VALID) if (k !== next.primary && !rest.includes(k)) rest.push(k);
        next.order = [next.primary, ...rest];
      }
      if (patch.ocr.paddle && typeof patch.ocr.paddle === 'object') {
        const pp = patch.ocr.paddle;
        const pnext = { ...(prev.paddle || {}) };
        if (pp.endpoint !== undefined) {
          const ep = String(pp.endpoint || '').trim().replace(/\/+$/, '');
          if (ep) {
            assertSafeRemoteUrl(ep);
            pnext.endpoint = ep;
          } else {
            delete pnext.endpoint;
          }
        }
        if (pp.model !== undefined) {
          const md = String(pp.model || '').trim().slice(0, 80);
          if (md) pnext.model = md; else delete pnext.model;
        }
        if (pp.clear_token === true) {
          delete pnext.token;
        } else if (pp.token !== undefined) {
          const tk = String(pp.token || '').trim().replace(/^bearer\s+/i, '');
          if (/\s/.test(tk)) throw new UserError('PaddleOCR 令牌里不能包含空格或换行，请重新复制');
          if (tk) pnext.token = encryptSecret(tk);
        }
        if (pp.max_pages_per_doc !== undefined) {
          const n = Math.round(Number(pp.max_pages_per_doc));
          if (!Number.isInteger(n) || n < 1 || n > 1000) throw new UserError('单文档页数上限须为 1–1000 的整数');
          pnext.max_pages_per_doc = n;
        }
        if (pp.daily_limit !== undefined) {
          const n = Math.round(Number(pp.daily_limit));
          if (!Number.isInteger(n) || n < 1 || n > 10_000_000) throw new UserError('每日页数上限须为正整数');
          pnext.daily_limit = n;
        }
        if (pp.use_orientation !== undefined) pnext.use_orientation = pp.use_orientation === true;
        if (pp.use_unwarping !== undefined) pnext.use_unwarping = pp.use_unwarping === true;
        if (pp.use_chart !== undefined) pnext.use_chart = pp.use_chart === true;
        next.paddle = pnext;
      }
      cur.ocr = next;
    }
    if (patch.check_update !== undefined) cur.check_update = patch.check_update !== false;
    if (patch.court_verify !== undefined && patch.court_verify && typeof patch.court_verify === 'object') {
      const next = { ...(cur.court_verify || {}) };
      if (patch.court_verify.type !== undefined) {
        if (!['sjhm', 'zjhm'].includes(patch.court_verify.type)) throw new UserError('核验方式只能是 sjhm（手机号）或 zjhm（证件号）');
        next.type = patch.court_verify.type;
      }
      if (patch.court_verify.last4 !== undefined) {
        const v = String(patch.court_verify.last4 || '').trim().toUpperCase();
        if (v && !/^[0-9X]{4}$/.test(v)) throw new UserError('后四位须为 4 位数字（证件号末位可为 X）');
        if (v) next.last4 = encryptSecret(v); else delete next.last4;
      }
      cur.court_verify = next;
    }
    if (patch.mail !== undefined && patch.mail && typeof patch.mail === 'object') {
      const next = { ...(cur.mail || {}) };
      if (patch.mail.account !== undefined) next.account = String(patch.mail.account || '').trim();
      if (patch.mail.mailbox !== undefined) next.mailbox = String(patch.mail.mailbox || '').trim() || 'INBOX';
      if (patch.mail.since_days !== undefined) {
        const n = Number(patch.mail.since_days);
        if (!Number.isInteger(n) || n < 1 || n > 60) throw new UserError('首次收取的回看天数须为 1–60 的整数');
        next.since_days = n;
      }
      if (patch.mail.auto_minutes !== undefined) {
        const n = Number(patch.mail.auto_minutes);
        if (!Number.isInteger(n) || n < 0 || n > 1440 || (n > 0 && n < 5)) throw new UserError('自动收取间隔须为 0（关）或 5–1440 分钟');
        next.auto_minutes = n;
      }
      if (patch.mail.bridge_start !== undefined) next.bridge_start = String(patch.mail.bridge_start || '').trim().slice(0, 500);
      if (patch.mail.signature !== undefined && patch.mail.signature && typeof patch.mail.signature === 'object') next.signature = patchSignature(next.signature || {}, patch.mail.signature);
      cur.mail = next;
    }
    if (patch.feishu !== undefined && patch.feishu && typeof patch.feishu === 'object') {
      const next = { ...(cur.feishu || {}) };
      if (patch.feishu.enabled !== undefined) next.enabled = patch.feishu.enabled !== false;
      if (patch.feishu.app_id !== undefined) {
        const v = String(patch.feishu.app_id || '').trim();
        if (v && !/^cli_[a-z0-9]+$/i.test(v)) throw new UserError(`App ID 应是 cli_ 开头（在飞书开放平台「凭证与基础信息」页复制），收到：${v}`);
        next.app_id = v;
      }
      if (patch.feishu.app_secret !== undefined) {
        const v = String(patch.feishu.app_secret || '').trim();
        if (v) next.app_secret = encryptSecret(v); else delete next.app_secret;
      }
      if (patch.feishu.chat_id !== undefined) next.chat_id = String(patch.feishu.chat_id || '').trim();
      if (patch.feishu.config_path !== undefined) {
        const p = String(patch.feishu.config_path || '').trim();
        if (p && !path.isAbsolute(p)) throw new UserError(`飞书凭证文件路径必须是绝对路径：${p}`);
        next.config_path = p;
      }
      cur.feishu = next;
    }
    if (patch.feishu_calendar !== undefined && patch.feishu_calendar && typeof patch.feishu_calendar === 'object') {
      const next = { enabled: false, calendar_id: 'primary', on_close: 'mark', auto_sync: false, ...(cur.feishu_calendar || {}) };
      if (patch.feishu_calendar.enabled !== undefined) next.enabled = patch.feishu_calendar.enabled === true;
      if (patch.feishu_calendar.calendar_id !== undefined) {
        next.calendar_id = String(patch.feishu_calendar.calendar_id || '').trim() || 'primary';
      }
      if (patch.feishu_calendar.on_close !== undefined) {
        if (!['mark', 'delete'].includes(patch.feishu_calendar.on_close)) {
          throw new UserError('feishu_calendar.on_close 只能是 mark 或 delete');
        }
        next.on_close = patch.feishu_calendar.on_close;
      }
      if (patch.feishu_calendar.auto_sync !== undefined) next.auto_sync = patch.feishu_calendar.auto_sync === true;
      cur.feishu_calendar = next;
    }
    if (patch.kb_root !== undefined) {
      const p = String(patch.kb_root || '').trim();
      if (p && !path.isAbsolute(p)) throw new UserError(`本地知识库路径必须是绝对路径：${p}`);
      cur.kb_root = p || 'D:\\LawDeskKB';
    }
    if (patch.bid_radar !== undefined && patch.bid_radar && typeof patch.bid_radar === 'object') {
      const VALID_SOURCES = new Set(['alphalawyer']);
      const DEFAULT_KWS = ['法律', '律师', '诉讼', '顾问', '合规', '知识产权', '尽调'];
      const prev = cur.bid_radar || {};
      const next = {
        enabled: prev.enabled !== false,
        sources: Array.isArray(prev.sources) ? prev.sources.filter((s) => VALID_SOURCES.has(s)) : ['alphalawyer'],
        legal_only: prev.legal_only !== false,
        alpha_region: typeof prev.alpha_region === 'string' ? prev.alpha_region.trim() : '',
        keywords: Array.isArray(prev.keywords) && prev.keywords.length ? prev.keywords : DEFAULT_KWS,
        poll_minutes: Number.isFinite(Number(prev.poll_minutes)) ? prev.poll_minutes : 60,
        rules: prev.rules ?? null,
      };
      if (patch.bid_radar.enabled !== undefined) next.enabled = patch.bid_radar.enabled !== false;
      if (Array.isArray(patch.bid_radar.sources)) {
        next.sources = [...new Set(patch.bid_radar.sources.map((s) => String(s || '').trim()).filter((s) => VALID_SOURCES.has(s)))];
      }
      if (patch.bid_radar.legal_only !== undefined) next.legal_only = patch.bid_radar.legal_only !== false;
      if (patch.bid_radar.alpha_region !== undefined) next.alpha_region = String(patch.bid_radar.alpha_region || '').trim();
      if (Array.isArray(patch.bid_radar.keywords)) {
        const cleaned = [...new Set(patch.bid_radar.keywords.map((s) => String(s || '').trim()).filter(Boolean))].slice(0, 30);
        next.keywords = cleaned.length ? cleaned : DEFAULT_KWS;
      }
      if (patch.bid_radar.poll_minutes !== undefined) {
        const pm = Math.round(Number(patch.bid_radar.poll_minutes));
        if (Number.isFinite(pm) && pm >= 0 && pm <= 1440) next.poll_minutes = pm;
      }
      if (patch.bid_radar.rules !== undefined) next.rules = patch.bid_radar.rules;
      cur.bid_radar = next;
    }
    if (patch.cross_review !== undefined && patch.cross_review && typeof patch.cross_review === 'object') {
      cur.cross_review = mergeCrossReviewPatch(cur.cross_review, patch.cross_review);
    }
    if (patch.wechat !== undefined && patch.wechat && typeof patch.wechat === 'object') {
      const next = { chats: [], auto_clients: true, ...(cur.wechat || {}) };
      if (Array.isArray(patch.wechat.chats)) next.chats = [...new Set(patch.wechat.chats.map((x) => String(x || '').trim()).filter(Boolean))].slice(0, 200);
      if (patch.wechat.auto_clients !== undefined) next.auto_clients = patch.wechat.auto_clients !== false;
      cur.wechat = next;
    }
    if (patch.draft_guard_ok !== undefined) cur.draft_guard_ok = String(patch.draft_guard_ok || '');
    // 自带技能停用清单：整表替换，去重去空
    if (patch.bundled_skills_disabled !== undefined) {
      cur.bundled_skills_disabled = [...new Set((Array.isArray(patch.bundled_skills_disabled) ? patch.bundled_skills_disabled : []).map((x) => String(x || '').trim()).filter(Boolean))];
    }
    if (patch.bundled_skills_synced !== undefined) cur.bundled_skills_synced = patch.bundled_skills_synced === true;
    // 自带技能的自定义记录：逐技能合并，值为 null＝清掉这条记录
    if (patch.bundled_skills_custom !== undefined && patch.bundled_skills_custom && typeof patch.bundled_skills_custom === 'object') {
      const next = { ...(cur.bundled_skills_custom || {}) };
      for (const [k, v] of Object.entries(patch.bundled_skills_custom)) {
        if (!/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(k)) continue;
        if (v === null || v === undefined) delete next[k];
        else if (v && typeof v === 'object') next[k] = { dir: String(v.dir || ''), at: String(v.at || ''), from_version: String(v.from_version || '') };
      }
      cur.bundled_skills_custom = next;
    }
    if (patch.digest_dir !== undefined) {
      // 简报目录只登记不创建（归自动化任务所有）；''＝显式关闭
      const p = String(patch.digest_dir || '').trim();
      if (p && !path.isAbsolute(p)) throw new UserError(`简报产物目录必须是绝对路径：${p}`);
      cur.digest_dir = p;
    }
    if (patch.wechat_tool_dir !== undefined) {
      const p = String(patch.wechat_tool_dir || '').trim();
      if (p && !path.isAbsolute(p)) throw new UserError(`微信工具目录必须是绝对路径：${p}`);
      cur.wechat_tool_dir = p;
    }
    if (patch.category_dirs !== undefined && patch.category_dirs && typeof patch.category_dirs === 'object') {
      // 四类项目存放文件夹：值为空 = 用默认 <库根>/<分类>；填了必须是绝对路径
      const next = { ...(cur.category_dirs || {}) };
      for (const key of ['litigation', 'counsel', 'special', 'other']) {
        const v = patch.category_dirs[key];
        if (v === undefined) continue;
        const p = String(v || '').trim();
        if (!p) { delete next[key]; continue; }
        if (!path.isAbsolute(p)) throw new UserError(`「${key}」的项目文件夹必须是绝对路径：${p}`);
        fs.mkdirSync(p, { recursive: true });
        next[key] = path.resolve(p);
      }
      cur.category_dirs = next;
    }
    writeJsonAtomic(CONFIG_FILE(), cur);
    try { fs.chmodSync(CONFIG_FILE(), 0o600); } catch { /* Windows 无权限位 */ }
    if (patch.tool_profile !== undefined) {
      const targetRoot = process.env.LAWDESK_LIBRARY_ROOT || cur.library_root || '';
      saveLibraryToolProfile(targetRoot, patch.tool_profile);
    }
    return getConfig();
  });
}

/** 法院送达核验码（本机配置原值）：{type: sjhm|zjhm, last4} 或 null。只给 court.mjs 用，不进任何返回值。 */
export function courtVerifyCode() {
  const v = (readJson(CONFIG_FILE(), {}) || {}).court_verify;
  const last4 = decryptSecret(String(v?.last4 || ''));
  return /^[0-9X]{4}$/.test(last4) ? { type: v.type === 'zjhm' ? 'zjhm' : 'sjhm', last4 } : null;
}

/** 百度飞桨 PaddleOCR 访问令牌（仅内部调用 ocr.mjs 使用，不进任何返回值）。 */
export function paddleToken() {
  const cfg = readJson(CONFIG_FILE(), {}) || {};
  return decryptSecret(String(cfg.ocr?.paddle?.token || '').trim())
    || String(process.env.PADDLEOCR_ACCESS_TOKEN || process.env.PADDLEOCR_MCP_AISTUDIO_ACCESS_TOKEN || process.env.AISTUDIO_TOKEN || '').trim();
}

/** 某类项目的存放文件夹（默认 <库根>/<分类>，可在设置里改）。 */
export function categoryDirOf(category) {
  const cfg = getConfig();
  const key = normCategory(category) || 'other';
  const override = cfg.category_dirs?.[key];
  if (override) return override;
  const cat = categoryOf(key);
  return path.join(libraryRoot(), cat.folder);
}

/** 分类公共中转站：<该类项目文件夹>/12_<分类>中转站。旧名 12_文件中转站 在首次访问时整夹改名迁移
 *  （_staging.json 批次记录与 _回收站 随目录走；被占用改不动时继续用旧名，下次再试）。 */
export function sharedStagingDir(category) {
  const base = categoryDirOf(category);
  const cur = path.join(base, sharedStagingName(normCategory(category) || 'other'));
  const old = path.join(base, STAGING_DIR);
  if (!fs.existsSync(cur) && fs.existsSync(old)) {
    try { renameRetry(old, cur); } catch { return old; }
  }
  return cur;
}

/** 取案件库根；未配置时抛出可读错误（让模型/面板引导用户设置）。 */
export function libraryRoot() {
  const { library_root: root } = getConfig();
  if (!root) {
    throw new UserError(
      `还没有设置案件库根目录。请在「律所工作台」面板的设置里填写，或调用 lawdesk_settings 工具设置 library_root（建议：${defaultLibraryRoot()}）。`,
    );
  }
  fs.mkdirSync(root, { recursive: true });
  return root;
}

/** 名称归一化比较键（搜索/匹配用：全半角括号统一、去空白、小写）。 */
export function normName(s) {
  return String(s || '')
    .replace(/[（]/g, '(').replace(/[）]/g, ')')
    .replace(/\s+/g, '')
    .toLowerCase();
}

// ---------------------------------------------------------------- 项目扫描

function* walkProjects(dir, depth) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  if (entries.some((e) => e.isFile() && e.name === 'matter.json')) {
    yield dir;
    return;
  }
  if (depth >= SCAN_MAX_DEPTH) return;
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    if (e.name.startsWith('.') || e.name.startsWith('_') || e.name === 'node_modules') continue;
    // 中转站里可能躺着客户发来的整个旧案卷（含 matter.json），那不是本库的项目
    if (ALL_STAGING_DIRS.includes(e.name)) continue;
    // 回收站（project_delete 的去处）里的已删案卷不算是库里的项目
    if (e.name === '99_回收站') continue;
    yield* walkProjects(path.join(dir, e.name), depth + 1);
  }
}

/** 是否进入日程与飞书日历同步：
 *  诉讼项目期限全部纳入；非诉讼项目（顾问/专项/其他）只纳入用户手动登记（source='manual'）或已核对条目，
 *  避免历史 AI 自动写入顾问单位的合同核对日期塞满日程或同步到飞书日历。 */
export function isScheduleDeadline(category, deadline) {
  return category === 'litigation' || deadline?.source === 'manual' || Boolean(deadline?.verified);
}

/** 最近一条未办结期限（state＝已读出的 _case_state.json 内容，读不到传 null）。 */
function nextDeadline(state, category) {
  const list = Array.isArray(state?.deadlines) ? state.deadlines : [];
  const t = Date.parse(today());
  let best = null;
  for (const d of list) {
    if ((d.status || 'open') !== 'open' || !d.date) continue;
    if (category && !isScheduleDeadline(category, d)) continue;
    const ms = Date.parse(d.date);
    if (Number.isNaN(ms)) continue;
    const days = Math.round((ms - t) / 86400000);
    if (!best || days < best.days_left) best = { title: d.title || '', date: d.date, days_left: days, verified: !!d.verified };
  }
  return best;
}

// ---------------------------------------------------------------- 程序历经阶段与财产保全（2026-11-25）

/** 程序历史条目规范化：{kind 程序, stage 阶段, role 该阶段我方地位, case_number 该阶段案号, court 该阶段受理机构, until, source}。
 *  source='manual' 为用户补录（接手二审时补一审地位等），自动入史的为 'auto'。 */
function normHistoryEntry(h) {
  if (!h || typeof h !== 'object') return null;
  const clean = (v, n) => { const x = safeName(v, n); return x && x !== 'unknown' ? x : ''; };
  const e = {
    kind: clean(h.kind, 12), stage: clean(h.stage, 12), role: clean(h.role, 12),
    case_number: clean(h.case_number, 60), court: clean(h.court, 60),
  };
  if (!e.kind && !e.stage) return null;
  if (h.until) e.until = String(h.until);
  e.source = h.source === 'manual' ? 'manual' : 'auto';
  return e;
}
/** 存量诉讼案只登了「当前阶段」（二审/再审/执行/检察监督）却从没记过既往阶段：按诉讼常规推断「诉讼·一审」，
 *  地位能从「原审原告/原审被告/原审第三人」反推的带上。只用于展示（implied=true），用户在程序弹窗保存时才落盘。 */
const LIT_LATER_STAGES = new Set(['二审', '再审', '执行', '检察监督']);
const FIRST_ROLE_OF = { 原审原告: '原告', 原审被告: '被告', 原审第三人: '第三人', 原告: '原告', 被告: '被告', 第三人: '第三人' };
function impliedHistory(category, kind, stage, role) {
  if (category !== 'litigation' || (kind && kind !== '诉讼') || !LIT_LATER_STAGES.has(stage)) return [];
  return [{ kind: '诉讼', stage: '一审', role: FIRST_ROLE_OF[role] || '', case_number: '', court: '', source: 'implied' }];
}
export const historyLabel = (h) => `${[h.kind, h.stage].filter(Boolean).join('·')}${h.role ? `（${h.role}）` : ''}`;

// 保全提示对象：一审原告 / 仲裁申请人（当前或历经阶段任一）。保全是请求方的事，被告方不提示。
const CLAIMANT_ROLES = new Set(['原告', '申请人', '仲裁申请人']);
const PRESERVATION_RULES = new Set(['R05', 'R06']);
export const PRESERVATION_SUBDIR = '保全裁定';

function preservationView(category, status, role, history, pres, caseState, root, matter) {
  if (category !== 'litigation') return null;
  const roles = [role, ...history.map((h) => h.role)].filter(Boolean);
  const claimant = roles.some((r) => CLAIMANT_ROLES.has(r));
  const applied = pres?.applied === true ? true : pres?.applied === false ? false : null;
  const open = (Array.isArray(caseState?.deadlines) ? caseState.deadlines : [])
    .filter((d) => (d.status || 'open') === 'open' && (PRESERVATION_RULES.has(String(d.rule || '').toUpperCase()) || /保全|查封|冻结|扣押/.test(d.title || '')));
  const court = matter?.layout?.dirs?.court || '07_法院文件';
  return {
    claimant,
    applied,
    decided_at: pres?.decided_at || '',
    deadlines: open.length,
    dir: `${court}/${PRESERVATION_SUBDIR}`,
    abs_dir: path.join(root, court, PRESERVATION_SUBDIR),
    // 待确认：请求方、在办、尚未回答是否申请保全
    prompt: claimant && status === 'active' && applied === null,
    // 强提醒：已申请保全但一条保全期限都没登记（查封冻结到期不续＝保全失效）
    alert: applied === true && status !== 'closed' && open.length === 0,
  };
}

export function projectView(root, matter, libRoot) {
  const m = matter.matter || {};
  const eng = matter.engagement || {};
  const proc = matter.procedure || {};
  const gov = matter.governance || {};
  const category = normCategory(m.type) || normCategory(matter.layout?.preset) || 'other';
  const status = normStatus(m.status) || 'active';
  // _case_state.json 每案只读一次（next_deadline 与 deadlines 共用）：看板 6 秒、侧栏 3 秒各轮询一遍全库，
  // 案件库常在同步盘上，原先每案每轮读两遍、解析两遍
  const caseState = readJson(caseStatePath(root), null);
  const stored = (Array.isArray(proc.history) ? proc.history : []).map(normHistoryEntry).filter(Boolean);
  const curStage = proc.stage && proc.stage !== 'unknown' ? proc.stage : '';
  const implied = stored.length ? [] : impliedHistory(category, proc.kind || '', curStage, eng.role || '');
  const history = stored.length ? stored : implied;
  // 当前程序：只登过阶段（编辑表单的「当前程序阶段」）没登过程序类型的诉讼案，阶段属诉讼阶段时按「诉讼」显示
  const litStages = ['一审', '二审', '执行', '再审', '检察监督'];
  const kindView = proc.kind || (category === 'litigation' && litStages.includes(curStage) ? '诉讼' : '');
  return {
    id: m.id || '',
    name: m.title || m.name || path.basename(root),
    folder: path.basename(root),
    category,
    category_label: categoryLabel(category),
    status,
    status_label: statusLabel(status),
    client: eng.client || '',
    client_id: eng.client_id || '',
    role: eng.role || '',
    opponents: Array.isArray(eng.opponents) ? eng.opponents.map((o) => (typeof o === 'string' ? o : o?.name)).filter(Boolean) : [],
    cause: proc.cause || m.subject || '',
    stage: proc.stage || '',
    procedure_kind: kindView,
    procedure_stage: proc.stage && proc.stage !== 'unknown' ? proc.stage : '',
    procedure_history: history.map(historyLabel),
    procedure_history_detail: history,
    procedure_history_implied: implied.length > 0,
    preservation: preservationView(category, status, eng.role && eng.role !== 'unknown' ? eng.role : '', history, matter.preservation, caseState, root, matter),
    court: proc.court_or_forum || '',
    case_number: proc.case_number || '',
    lead_lawyer: gov.lead_lawyer || '',
    notes: m.notes || '',
    created_at: m.created_at || '',
    updated_at: m.updated_at || m.created_at || '',
    closed_at: m.closed_at || '',
    root,
    rel: libRoot ? path.relative(libRoot, root) : root,
    next_deadline: nextDeadline(caseState, category),
    deadlines: deadlineViews(caseState),
  };
}

export function scanProjects(root = libraryRoot()) {
  const out = [];
  const seen = new Set();
  // 扫描根目录 + 各分类文件夹（分类文件夹挪到库外时也能扫到）
  const roots = [root];
  const cfg = getConfig();
  for (const key of ['litigation', 'counsel', 'special', 'other']) {
    const v = cfg.category_dirs?.[key];
    if (v) { const r = path.resolve(v); if (!roots.some((x) => path.resolve(x) === r)) roots.push(r); }
  }
  for (const r of roots) {
    for (const dir of walkProjects(r, 0)) {
      if (seen.has(path.resolve(dir))) continue;
      const matter = readJson(path.join(dir, 'matter.json'), null);
      if (!matter || typeof matter !== 'object' || !matter.matter) continue;
      seen.add(path.resolve(dir));
      out.push(projectView(dir, matter, root));
    }
  }
  return out;
}

const STATUS_ORDER = { active: 0, paused: 1, closed: 2 };

/** 飞书凭证的库内原始视图（含 app_secret）：只给发请求的 lib 用；getConfig() 对 UI/AI 永远脱敏。 */
export function feishuSettings() {
  const raw = readJsonStrict(CONFIG_FILE())?.feishu || {};
  return {
    enabled: raw.enabled !== false,
    app_id: typeof raw.app_id === 'string' ? raw.app_id : '',
    app_secret: typeof raw.app_secret === 'string' ? decryptSecret(raw.app_secret) : '',
    chat_id: typeof raw.chat_id === 'string' ? raw.chat_id : '',
    config_path: typeof raw.config_path === 'string' ? raw.config_path : '',
  };
}

/** 看板排序：运行中 → 运行完未读 → 在办 → 暂停 → 结案；同组内期限近的、最近活动的在前。 */
export function sortProjects(list) {
  return list.sort((a, b) => {
    if (!!b.running !== !!a.running) return b.running ? 1 : -1;
    if (!!b.unread !== !!a.unread) return b.unread ? 1 : -1;
    const s = (STATUS_ORDER[a.status] ?? 9) - (STATUS_ORDER[b.status] ?? 9);
    if (s) return s;
    const da = a.next_deadline ? a.next_deadline.days_left : Infinity;
    const db = b.next_deadline ? b.next_deadline.days_left : Infinity;
    if (a.status === 'active' && da !== db) return da - db;
    const ta = String(a.last_active_at || a.updated_at || '');
    const tb = String(b.last_active_at || b.updated_at || '');
    return tb.localeCompare(ta);
  });
}

/** 全库项目（未过滤、未排序），附运行中 / 未读 / 最近活动标记。一次调用＝扫一遍案件库。 */
export function allProjects() {
  const running = runningByProject();
  const unread = unreadByProject();
  const activity = readJson(path.join(HOME, 'activity.json'), {}) || {};
  return scanProjects(libraryRoot())
    .map((p) => {
      const r = running.get(pathKey(p.root));
      const u = unread.get(pathKey(p.root));
      const runIds = new Set(r ? r.map((x) => x.session_id) : []);
      const unreadFiltered = u ? u.filter((x) => !runIds.has(x.session_id)) : [];
      return {
        ...p,
        unread: !r && unreadFiltered.length > 0,
        unread_sessions: unreadFiltered.map((x) => x.session_id),
        running: !!r,
        running_sessions: r ? r.length : 0,
        running_ids: r ? r.map((x) => x.session_id) : [],
        running_since: r ? r.map((x) => x.at).sort()[0] : '',
        last_active_at: activity[pathKey(p.root)] || '',
      };
    });
}

/** 按分类 / 状态 / 客户 / 关键词过滤（不改原数组；条件全空时原样返回一份浅拷贝）。 */
export function filterProjects(list, { category, status, client, query } = {}) {
  const cat = normCategory(category);
  const st = normStatus(status);
  const q = normName(query);
  const cq = normName(client);
  return list
    .filter((p) => !cat || p.category === cat)
    .filter((p) => !st || p.status === st)
    .filter((p) => !cq || normName(p.client).includes(cq))
    .filter((p) => !q || [p.name, p.client, p.cause, p.case_number, p.court, ...(p.opponents || [])].some((v) => normName(v).includes(q)));
}

export function listProjects(filters = {}) {
  return sortProjects(filterProjects(allProjects(), filters));
}

/** 按 id / 绝对路径 / 名称（唯一包含匹配）定位项目。 */
export function resolveProject(ref) {
  const root = libraryRoot();
  const s = String(ref || '').trim();
  if (!s) throw new UserError('请指定项目（id、名称或目录路径）');
  if (path.isAbsolute(s) && fs.existsSync(path.join(s, 'matter.json'))) {
    const matter = readJson(path.join(s, 'matter.json'), null);
    if (matter?.matter) return projectView(path.resolve(s), matter, root);
  }
  const all = scanProjects(root);
  const byId = all.find((p) => p.id === s);
  if (byId) return byId;
  const exact = all.filter((p) => p.name === s || p.folder === s || p.rel === s);
  if (exact.length === 1) return exact[0];
  const q = normName(s);
  const fuzzy = all.filter((p) => normName(p.name).includes(q) || normName(p.rel).includes(q));
  if (fuzzy.length > 1) {
    const exactish = fuzzy.filter((p) => normName(p.name) === q || normName(p.folder) === q);
    if (exactish.length === 1) return exactish[0];
  }
  if (fuzzy.length === 1) return fuzzy[0];
  if (!fuzzy.length) throw new UserError(`找不到项目「${s}」`);
  throw new UserError(`「${s}」匹配到多个项目，请用 id 指定：\n${fuzzy.slice(0, 10).map((p) => `- ${p.name}（id=${p.id}）`).join('\n')}`);
}

// ---------------------------------------------------------------- 新建 / 更新项目

/** 客户简称：去掉常见组织形式后缀（案卷名用），如「湖北某某科技有限公司」→「湖北某某科技」。 */
export function clientShort(name) {
  const s = safeName(name, 60).replace(/\s+/g, '');
  const out = s.replace(/(股份有限公司|有限责任公司|有限公司|股份公司|集团公司|集团|公司)$/u, '');
  return out.length >= 2 ? out : s; // 「甲公司」这类短名去掉后缀只剩一个字，保留原名
}

/**
 * 案卷名（目录名）按 lawdesk-casebench 目录协议 §3：[客户简称]_[类型]_[事项简称]_[年度]。
 * 常法卷省略事项字段（客户_常法_年度）。项目名本身已含下划线分段时视为用户自定的案卷名，原样用。
 */
export function caseFolderName({ category, name, client, year }) {
  const n = safeName(name);
  if (n && /_/.test(n)) return n;
  const cat = categoryOf(category);
  const c = client ? clientShort(client) : '';
  const parts = category === 'counsel' ? [c || n, cat.nameLabel, year] : [c, cat.nameLabel, n, year];
  return safeName(parts.filter(Boolean).join('_').replace(/\s+/g, ''), 100);
}

function infoCard(view, preset, folderName) {
  const lines = [
    `# ${view.name}`,
    '',
    `- 案卷名：${folderName}`,
    `- 分类：${view.category_label}`,
    `- 状态：${view.status_label}`,
    `- 客户：${view.client || '（未填）'}`,
  ];
  if (view.role) lines.push(`- 我方地位：${view.role}`);
  if (view.opponents.length) lines.push(`- 对方当事人：${view.opponents.join('、')}`);
  if (view.cause) lines.push(`- ${({ litigation: '案由', counsel: '顾问事项', special: '专项事务' })[view.category] || '事项'}：${view.cause}`);
  if (view.court) lines.push(`- 法院/仲裁机构：${view.court}`);
  if (view.case_number) lines.push(`- 案号：${view.case_number}`);
  if (view.lead_lawyer) lines.push(`- 承办律师：${view.lead_lawyer}`);
  lines.push(`- 建立时间：${view.created_at}`, '', '## 目录', '');
  for (const [d, , ro] of preset.directories) lines.push(`- ${d}${ro ? '【只读】' : ''}`);
  lines.push(`- ${STAGING_DIR}（文件中转站：新收材料先放这里，再在工作台「文件归集」里逐件确认去向，移动归位，可整批撤销）`);
  if (preset.item_structure) {
    const itemDirs = Object.values(preset.item_categories || {});
    const span = itemDirs.length > 1 ? `${itemDirs[0]}–${itemDirs[itemDirs.length - 1]}` : itemDirs[0] || '';
    lines.push('', `${span} 按事项建子目录：YYMMDD_事项名/（${preset.item_structure.dirs.join(' / ')}）。`);
  }
  lines.push('', '> 本文件由 r-lawdesk 插件在建档时生成，项目信息以 matter.json 为准。', '');
  return lines.join('\n');
}

export function createProject(input) {
  const root = libraryRoot();
  const category = normCategory(input.category) || 'litigation';
  const cat = categoryOf(category);
  const basePreset = presetOf(category);
  // 事项卷的业务目录跟随「事项类型」设置：删掉的类型不再建目录，新增的类型补建（2026-11-25）
  const presetItemDirs = Object.values(basePreset.item_categories || {});
  const types = ITEM_CATEGORIES.includes(category) ? itemTypesOf(category) : [];
  const preset = ITEM_CATEGORIES.includes(category) ? {
    ...basePreset,
    directories: [
      ...basePreset.directories.filter(([d]) => !presetItemDirs.includes(d) || types.some((t) => t.dir === d)),
      ...types.filter((t) => !basePreset.directories.some(([d]) => d === t.dir)).map((t) => [t.dir, 'item', false]),
    ].sort((a, b) => a[0].localeCompare(b[0])),
    item_categories: Object.fromEntries(types.map((t) => [t.label, t.dir])),
  } : basePreset;
  const title = safeName(input.name);
  if (!title && category !== 'counsel') throw new UserError('项目名称不能为空');

  // 客户只作纯文本记录（用户 11-08 定：不做客户库管理、不做利益冲突检索）
  const clientName = safeName(input.client, 120);
  if (category === 'counsel' && !clientName) throw new UserError('顾问（常法）项目必须填客户');

  const year = String(input.year || new Date().getFullYear());
  const folder = safeName(input.folder_name, 100) || caseFolderName({ category, name: title, client: clientName, year });
  const dir = path.join(categoryDirOf(category), folder);
  if (fs.existsSync(dir)) throw new UserError(`目录已存在：${dir}（换个名称，或用 project_update 修改已有项目）`);

  const t = nowIso();
  const status = normStatus(input.status) || 'active';
  const id = crypto.randomUUID();
  const display = title || `${clientName} 常年法律顾问 ${year}`;
  const matter = {
    schema_version: 1,
    matter: {
      id,
      name: folder, // 与 bench.py init 一致：matter.name = 案卷名
      title: display, // 工作台显示名
      code: input.code || null,
      type: cat.type,
      status,
      created_at: t,
      updated_at: t,
      ...(input.notes ? { notes: String(input.notes) } : {}),
    },
    engagement: {
      client: clientName || null,
      role: input.role || 'unknown',
      opponents: splitList(input.opponents),
    },
    procedure: {
      cause: input.cause || null,
      court_or_forum: input.court || null,
      case_number: input.case_number || null,
      stage: input.stage || 'unknown',
      ...(input.procedure_kind ? { kind: String(input.procedure_kind) } : {}),
      // 建案即可补录既往阶段（接手二审时记下一审地位/案号）
      history: (Array.isArray(input.procedure_history) ? input.procedure_history : [])
        .map((h) => normHistoryEntry({ ...h, source: 'manual' })).filter(Boolean),
    },
    governance: {
      case_tier: null,
      lead_lawyer: input.lead_lawyer || getConfig().default_lawyer || null,
    },
    layout: {
      preset: cat.type,
      readonly_dirs: preset.directories.filter(([, , ro]) => ro).map(([d]) => d),
      dirs: Object.fromEntries(preset.directories.filter(([, role]) => role !== 'item').map(([d, role]) => [role, d])),
      staging: STAGING_DIR,
      ...(preset.item_structure ? { item_structure: preset.item_structure } : {}),
    },
    created_by: 'r-lawdesk',
  };
  // 与 bench.py init 同形的初始状态文件：lawdesk-casebench 见到 matter.json 却缺它会报 MatterStateMissing
  const state = {
    schema_version: 1, matter_id: id, case_name: folder, facts: [], issues: [], pending_items: [],
    deadlines: [], artifacts: [], reviews: [], sequences: {},
    last_writer: { actor: 'r-lawdesk', at: t }, handoff_history: [],
  };

  fs.mkdirSync(dir, { recursive: true });
  // 写入任一步失败都把半成品目录清掉再抛（审计 R9）：否则下一次同名创建会因目录已存在而失败
  try {
    for (const [d] of preset.directories) fs.mkdirSync(path.join(dir, d), { recursive: true });
    // 收料走分类公共中转站（<该类项目文件夹>/12_文件中转站），不再给单个项目建中转站（用户 11-08 定）
    const sharedStaging = sharedStagingDir(category);
    fs.mkdirSync(sharedStaging, { recursive: true });
    writeJsonAtomic(path.join(dir, 'matter.json'), matter);
    writeJsonAtomic(path.join(dir, '_case_state.json'), state);
    fs.writeFileSync(path.join(dir, '00-案件笔记.md'), `# ${folder} · 案件笔记\n\n> 按日期追加。记录案情脉络、用户指示、策略取舍、阶段结论、待办和成果路径；不复制整份回答。\n`, 'utf8');
    const view = projectView(dir, matter, root);
    fs.writeFileSync(path.join(dir, preset.info), infoCard(view, preset, folder), 'utf8');
    return { project: view, staging_dir: sharedStaging, folder };
  } catch (e) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* */ }
    throw e;
  }
}

// ---------------------------------------------------------------- 期限（_case_state.json，与 lawdesk-casebench 同库）

/** 期限规则库（13 条，自民诉期间规则库移植，2026-10 全部核验）。 */
let RULES_CACHE = null;
export function deadlineRules() {
  if (!RULES_CACHE) {
    const file = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'assets', 'deadline-rules.json');
    RULES_CACHE = readJson(file, { version: 1, source: '', doc_map: {}, rules: [] });
  }
  return RULES_CACHE;
}

function caseStatePath(root) {
  return path.join(root, '_case_state.json');
}

function readCaseState(root) {
  const s = readJson(caseStatePath(root), null);
  return s && typeof s === 'object' && Array.isArray(s.deadlines) ? s : null;
}

/** 写入路径的读：文件不存在才允许新建初始状态；读得出但损坏/占用/结构异常一律中止（审计 A4）。 */
function readCaseStateForWrite(root) {
  const file = caseStatePath(root);
  const s = readJsonStrict(file);
  if (s === null) {
    return {
      schema_version: 1, matter_id: '', case_name: path.basename(root), facts: [], issues: [], pending_items: [],
      deadlines: [], artifacts: [], reviews: [], sequences: {}, last_writer: { actor: 'r-lawdesk', at: nowIso() }, handoff_history: [],
    };
  }
  if (typeof s !== 'object' || !Array.isArray(s.deadlines)) {
    throw new UserError(`${path.basename(file)} 结构异常（缺 deadlines 字段）。为避免覆盖既有数据，本次操作已中止，请人工检查`);
  }
  return s;
}

function writeCaseState(root, state) {
  state.last_writer = { actor: 'r-lawdesk', at: nowIso() };
  writeJsonAtomic(caseStatePath(root), state, { backup: true });
}

// 成果编号前缀，与 lawdesk-casebench 的 ARTIFACT_KINDS 一致
const ARTIFACT_PREFIX = { research: 'RA', analysis: 'AA', draft: 'DR', final: 'FN', prep: 'PR' };

function fileSha256(file) {
  const h = crypto.createHash('sha256');
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.allocUnsafe(1 << 20);
    for (;;) {
      const n = fs.readSync(fd, buf, 0, buf.length, null);
      if (!n) break;
      h.update(buf.subarray(0, n));
    }
  } finally {
    fs.closeSync(fd);
  }
  return h.digest('hex');
}

/** 登记一件成果到 _case_state.json.artifacts[]，与 lawdesk-casebench 的 `artifact register` 同形
 *  （编号 PR-/RA-/… 经 sequences 高水位分配，不回收）。同类型同路径已登记过＝刷新哈希与日期，不重复编号——
 *  工作台自己维护的成果（材料索引等）每次更新都走这里，不刷流水账。返回 {artifact_id, path, updated}。 */
export function registerArtifact(root, { kind, file, title, harness = 'r-lawdesk' }) {
  const prefix = ARTIFACT_PREFIX[kind];
  if (!prefix) throw new UserError(`成果类型只能是 ${Object.keys(ARTIFACT_PREFIX).join(' / ')}`);
  if (!fs.existsSync(file)) throw new UserError(`成果文件不存在：${file}`);
  return withFileLock(caseStatePath(root), () => {
    const st = readCaseStateForWrite(root);
    if (!Array.isArray(st.artifacts)) st.artifacts = [];
    if (!st.sequences || typeof st.sequences !== 'object') st.sequences = {};
    const norm = (p) => String(p || '').replace(/\\/g, '/');
    const rel = norm(path.relative(root, file));
    const sha = fileSha256(file);
    const key = `artifact_${prefix}`;
    const exist = st.artifacts.find((a) => a && a.kind === kind && norm(a.path) === rel);
    let id;
    if (exist) {
      id = exist.artifact_id;
      Object.assign(exist, { title, sha256: sha, status: 'current', applicable_date: today(), updated_at: nowIso() });
    } else {
      const re = new RegExp(`^${prefix}-(\\d+)$`);
      const mx = st.artifacts.reduce((m, a) => Math.max(m, Number((re.exec(String(a?.artifact_id || '')) || [])[1]) || 0), Number(st.sequences[key]) || 0);
      id = `${prefix}-${String(mx + 1).padStart(4, '0')}`;
      st.sequences[key] = mx + 1;
      st.artifacts.push({ artifact_id: id, kind, title, path: rel, sha256: sha, inputs: [], applicable_date: today(), status: 'current', created_at: nowIso(), harness });
    }
    writeCaseState(root, st);
    return { artifact_id: id, path: rel, updated: !!exist };
  });
}

/** 真实日历日期校验（审计 A6：2026-02-31 / 2027-02-29 这类不存在的日期此前被原样收下；
 *  UI 的 date 控件挡不住 MCP 直调，数据层必须自校验）。 */
export function validCalendarDate(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || ''));
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d;
}

// 期限条目与 lawdesk-casebench 状态契约一致：{deadline_id: "DL-0001", title, date, basis, verified, status: open|closed}，
// 编号经 sequences.deadline 高水位分配（同 bench.py next_id）。本插件 11-08 版本写过 {id:"D…", status:"done"}
// 的旧条目：读时照常显示，任何一次写入时就地补 deadline_id、done→closed（旧 id 留在 legacy_id 便于对照）。

function dlKey(d) {
  return d.deadline_id || d.id || '';
}

function nextDeadlineId(state) {
  const seq = state.sequences && typeof state.sequences === 'object' ? state.sequences : (state.sequences = {});
  let mx = Number(seq.deadline) || 0;
  for (const d of state.deadlines || []) {
    const m = /^DL-(\d+)$/.exec(String(d.deadline_id || ''));
    if (m) mx = Math.max(mx, Number(m[1]));
  }
  seq.deadline = mx + 1;
  return `DL-${String(mx + 1).padStart(4, '0')}`;
}

/** 把旧格式条目规范成技能契约（就地修改）。 */
function normalizeDeadlines(state) {
  for (const d of state.deadlines || []) {
    if (!d || typeof d !== 'object') continue;
    if (!d.deadline_id) {
      if (d.id) d.legacy_id = d.id;
      delete d.id;
      d.deadline_id = nextDeadlineId(state);
    }
    if (d.status === 'done') d.status = 'closed';
    if (!d.status) d.status = 'open';
    if (!('basis' in d)) d.basis = null;
  }
}

/** 按法定期间推算届满日（民诉法第 85 条：开始之日不计入；民法典第 203 条：到期月无对应日的以月末日为最后一日）。
 *  不处理节假日顺延——届满日遇法定休假日的，以休假日后第一日为最后一日，须人工核对。 */
export function addPeriod(dateStr, n, unit) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateStr || '').slice(0, 10));
  if (!m) throw new UserError(`起算日须为 YYYY-MM-DD：${dateStr}`);
  let [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (unit === '日') {
    const t = new Date(Date.UTC(y, mo - 1, d) + n * 86400000);
    return t.toISOString().slice(0, 10); // 纯 UTC 日期运算，不受本机时区影响
  }
  const months = unit === '年' ? n * 12 : unit === '月' ? n : NaN;
  if (Number.isNaN(months)) throw new UserError(`不支持的期间单位：${unit}`);
  const total = (y * 12 + (mo - 1)) + months;
  y = Math.floor(total / 12);
  mo = (total % 12) + 1;
  const last = new Date(Date.UTC(y, mo, 0)).getUTCDate();
  return `${y}-${String(mo).padStart(2, '0')}-${String(Math.min(d, last)).padStart(2, '0')}`;
}

/** 期限清单（升序），带剩余天数。id 即 deadline_id（旧条目暂用其旧 id）。 */
export function deadlinesOf(root) {
  return deadlineViews(readJson(caseStatePath(root), null));
}

/** 同上，但吃已读出的 _case_state.json 内容（projectView 用，免重复读盘）；结构不对一律空清单。 */
function deadlineViews(s) {
  if (!s || typeof s !== 'object' || !Array.isArray(s.deadlines)) return [];
  const t = Date.parse(today());
  return s.deadlines
    .filter((d) => d && d.date)
    .map((d) => {
      const ms = Date.parse(d.date);
      const st = d.status === 'done' ? 'closed' : (d.status || 'open');
      return {
        id: dlKey(d) || `${d.title}|${d.date}`,
        deadline_id: d.deadline_id || null,
        title: d.title || '',
        date: d.date,
        verified: !!d.verified,
        status: st,
        ...(d.rule ? { rule: d.rule } : {}),
        ...(d.basis ? { basis: d.basis } : {}),
        ...(d.source ? { source: d.source } : {}),
        days_left: Number.isNaN(ms) ? null : Math.round((ms - t) / 86400000),
      };
    })
    .sort((a, b) => String(a.date).localeCompare(String(b.date)));
}

function findDeadline(state, id) {
  const k = String(id || '');
  return state.deadlines.findIndex((x) => x && (x.deadline_id === k || x.id === k || x.legacy_id === k || `${x.title}|${x.date}` === k));
}

/** 新增或修改期限（带 id 改，不带 id 增）。返回更新后的清单。
 *  自动填写边界（2026-12-23）：除诉讼项目可由传票/判决/裁定等法院文书自动登记外，
 *  非诉讼项目（顾问/专项/其他）禁止 AI 自动新增日程期限，仅允许用户在面板手动登记（source='manual'）。 */
export function deadlineSave(ref, { id, title, date, verified, status, rule, event_date, asset, source }) {
  const p = resolveProject(ref);
  if (!id && p.category !== 'litigation' && source !== 'manual') {
    throw new UserError(`「${p.name}」是${p.category_label}项目，禁止自动登记日程期限：仅诉讼项目可由传票、判决、裁定等法院文书自动登记；顾问合同节点与核对日期请写在笔记或审稿意见中，确需入日程请由用户在面板手动登记。`);
  }
  // 规则登记：rule=规则 id（R01…），event_date=起算日 → 标题默认规则名、日期按规则推算、条目挂法律依据
  let basis = '';
  let computed = false;
  if (rule) {
    // 13 条均为民诉期间规则，只在数据层拦住非诉讼项目（此前只有 UI 拦，MCP 直调可绕——审计 A7）
    if (p.category !== 'litigation') {
      throw new UserError(`期限规则只适用于诉讼类项目；「${p.name}」是${p.category_label}项目，请直接给 date 自由登记`);
    }
    const r = (deadlineRules().rules || []).find((x) => x.id === String(rule).toUpperCase());
    if (!r) throw new UserError(`找不到期限规则：${rule}（可用 deadline_rules 查询）`);
    basis = `${r.basis}｜${r.period}，自${r.start_from}起算`;
    // 查封/冻结（R06）按财产类型取期限：银行存款 1 年、动产 2 年、不动产与其他财产权 3 年
    const byAsset = asset && r.auto_by_asset ? r.auto_by_asset[String(asset).trim()] : null;
    if (asset && r.auto_by_asset && !byAsset) throw new UserError(`财产类型只能是：${Object.keys(r.auto_by_asset).join(' / ')}`);
    const auto = byAsset || r.auto;
    if (!title) title = byAsset ? `保全到期·${byAsset.label}（届满前办续行）` : r.name;
    if (auto && event_date && !date) {
      if (!validCalendarDate(event_date)) throw new UserError(`起算日是不存在的日期：${event_date}`);
      date = addPeriod(event_date, auto.n, auto.unit);
      computed = true;
    }
  }
  return withFileLock(caseStatePath(p.root), () => {
    const state = readCaseStateForWrite(p.root);
    normalizeDeadlines(state);
    const i = id ? findDeadline(state, id) : -1;
    if (id && i < 0) throw new UserError(`找不到期限 ${id}`);
    const cur = i >= 0 ? state.deadlines[i] : null;
    const t = String(title ?? cur?.title ?? '').trim();
    const d = String(date ?? cur?.date ?? '').trim();
    if (!t) throw new UserError('期限标题不能为空');
    if (!validCalendarDate(d)) throw new UserError(`期限日期须为真实存在的 YYYY-MM-DD：${d}`);
    const item = cur || { deadline_id: nextDeadlineId(state), basis: null, status: 'open' };
    item.title = t;
    item.date = d;
    // 未经人工回原件核对的一律 verified=false（自动推算的也一样），与原工作台口径一致
    if (verified !== undefined || !cur) item.verified = verified === true;
    if (status !== undefined) {
      const st = status === 'done' || status === 'closed' ? 'closed' : 'open';
      if (st === 'closed' && item.status !== 'closed') item.closed_at = nowIso();
      if (st === 'open') { delete item.closed_at; delete item.close_note; }
      item.status = st;
    }
    if (rule) { item.rule = String(rule).toUpperCase(); if (basis) item.basis = basis; }
    if (asset) item.asset = String(asset).trim();
    if (event_date && rule) item.event_date = String(event_date);
    if (source) item.source = String(source);
    if (!cur) state.deadlines.push(item);
    writeCaseState(p.root, state);
    const note = computed ? '按法定期间推算（开始日不计入、月末对齐）；未按节假日顺延，届满日遇法定休假日的顺延至节后第一日，请回原件核对后标记已核验。' : '';
    return { project: p.name, saved: { ...item, id: item.deadline_id }, note, deadlines: deadlinesOf(p.root) };
  });
}

/** 删除期限。 */
export function deadlineRemove(ref, id) {
  const p = resolveProject(ref);
  return withFileLock(caseStatePath(p.root), () => {
    const state = readJsonStrict(caseStatePath(p.root));
    if (!state || !Array.isArray(state.deadlines)) throw new UserError('该项目没有期限记录');
    const i = findDeadline(state, id);
    if (i < 0) throw new UserError(`找不到期限 ${id}`);
    state.deadlines.splice(i, 1);
    normalizeDeadlines(state);
    writeCaseState(p.root, state);
    return { project: p.name, removed: id, deadlines: deadlinesOf(p.root) };
  });
}

/** 事项（常法卷/专项卷通用，0.4.44 起专项同构）：<业务目录>/YYMMDD_事项名/{01_客户文件,02_律师工作,90_转换件}（同 bench.py item add）。 */
export function addCounselItem(ref, { category, name }) {
  const p = resolveProject(ref);
  if (!ITEM_CATEGORIES.includes(p.category)) throw new UserError(`「${p.name}」是${p.category_label}项目，只有常法卷与专项卷按事项建子目录`);
  const preset = presetOf(p.category);
  const types = itemTypesOf(p.category);
  const want = String(category || '').trim();
  const dirName = (types.find((t) => t.label === want) || types.find((t) => t.dir === want || t.dir.replace(/^\d{2}_/, '') === want))?.dir;
  if (!dirName) throw new UserError(`事项类别只能是：${types.map((t) => t.label).join(' / ')}`);
  const n = safeName(name, 60).replace(/\s+/g, '');
  if (!n) throw new UserError('事项名不能为空');
  const d = new Date();
  const tag = `${String(d.getFullYear()).slice(2)}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  const matter = readJson(path.join(p.root, 'matter.json'), {});
  const role = preset.directories.find(([dd]) => dd === dirName)?.[1];
  const base = path.join(p.root, (role && matter.layout?.dirs?.[role]) || dirName);
  const item = path.join(base, `${tag}_${n}`);
  if (fs.existsSync(item)) throw new UserError(`同日同名事项已存在：${item}（换个能区分的事项名）`);
  for (const sub of preset.item_structure.dirs) fs.mkdirSync(path.join(item, sub), { recursive: true });
  itemCache.delete(pathKey(p.root)); // 新建事项立即可见（清单有 10 秒缓存）
  return { project_id: p.id, item_dir: item, rel: path.relative(p.root, item) };
}

/** 解析事项 rel → 绝对路径（rel 第一段就是磁盘上的业务目录名，无需再查 matter.layout）。
 *  rel 必须是 <NN_业务目录>/<YYMMDD_事项名> 两段形态，防上跳。 */
function resolveItemDir(ref, itemRel) {
  const p = resolveProject(ref);
  if (!ITEM_CATEGORIES.includes(p.category)) throw new UserError(`「${p.name}」是${p.category_label}项目，没有事项`);
  const rel = String(itemRel || '').replace(/\\/g, '/').replace(/\/+$/, '');
  const parts = rel.split('/');
  if (parts.length !== 2 || parts.some((x) => !x || x === '.' || x === '..' || x.startsWith('_'))) {
    throw new UserError(`事项路径不对（应为「业务目录/YYMMDD_事项名」两段）：${itemRel}`);
  }
  const dir = path.resolve(p.root, ...parts);
  if (!dir.startsWith(path.resolve(p.root) + path.sep)) throw new UserError('事项路径越界');
  if (!fs.existsSync(dir)) throw new UserError(`事项不存在（可能刚被删除或改名）：${rel}`);
  return { p, rel, dir, name: parts[1] };
}

/** 对外：校验并解析事项（session_link 等工具用）。 */
export const resolveItem = (ref, itemRel) => resolveItemDir(ref, itemRel);

/** 该事项挂接的会话里有没有正在跑的（运行中保护用；dom-running 只有项目粒度，另行整案拒绝）。 */
function itemRunningSessions(p, rel) {
  const running = new Set((runningByProject().get(pathKey(p.root)) || []).map((x) => x.session_id));
  if (!running.size) return [];
  const links = sessionLinks();
  return Object.entries(links)
    .filter(([, l]) => pathKey(l.root) === pathKey(p.root) && l.item_rel === rel)
    .map(([tid]) => tid)
    .filter((tid) => running.has(tid));
}

/** 改事项名：目录保留原日期前缀，label 换成新名；同步 session-links 里该事项的挂接（面板勾稽显示）。 */
export function renameCounselItem(ref, itemRel, name) {
  const { p, rel, dir, name: oldName } = resolveItemDir(ref, itemRel);
  const n = safeName(name, 60).replace(/\s+/g, '');
  if (!n) throw new UserError('事项名不能为空');
  const tag = (/^(\d{6})_/.exec(oldName) || [])[1] || '';
  const newName = /^\d{6}_/.test(n) ? n : `${tag}_${n}`;
  if (newName === oldName) return { project_id: p.id, from: rel, to: rel, links_updated: 0, unchanged: true };
  const target = path.join(path.dirname(dir), newName);
  if (fs.existsSync(target)) throw new UserError(`同名事项已存在：${newName}（换个能区分的名字）`);
  if (itemRunningSessions(p, rel).length) throw new UserError('该事项下有会话正在运行，等它结束再改名');
  renameRetry(dir, target);
  itemCache.delete(pathKey(p.root));
  const newRel = `${rel.split('/')[0]}/${newName}`;
  const linksUpdated = remapSessionLinks(pathKey(p.root), rel, newRel);
  return { project_id: p.id, from: rel, to: newRel, links_updated: linksUpdated };
}

/** 删事项＝事项目录移入 <库根>/99_回收站（带时间戳，可恢复，不硬删），并解除该事项的会话挂接。
 *  该事项下有会话在跑、或侧栏 loader 信号显示整案运行中时拒绝。 */
export function deleteCounselItem(ref, itemRel) {
  const { p, rel, dir, name } = resolveItemDir(ref, itemRel);
  const running = itemRunningSessions(p, rel);
  if (running.length) throw new UserError(`该事项还有 ${running.length} 个运行中的会话，先等它们结束再删除`);
  if (domRunningByProject().get(pathKey(p.root))) throw new UserError('该项目侧栏仍显示运行中（原生 loader 信号），先等它结束再删除事项');
  const trash = path.join(libraryRoot(), '99_回收站');
  fs.mkdirSync(trash, { recursive: true });
  const stamp = new Date();
  const pad = (x) => String(x).padStart(2, '0');
  const base = `${stamp.getFullYear()}${pad(stamp.getMonth() + 1)}${pad(stamp.getDate())}_${pad(stamp.getHours())}${pad(stamp.getMinutes())}${pad(stamp.getSeconds())}_${name}`;
  let dest = path.join(trash, base);
  let i = 2;
  while (fs.existsSync(dest)) dest = path.join(trash, `${base}-${i++}`);
  try {
    renameRetry(dir, dest);
  } catch (e) {
    if (e.code === 'EXDEV') {
      try { fs.cpSync(dir, dest, { recursive: true }); } catch (e2) {
        try { fs.rmSync(dest, { recursive: true, force: true }); } catch { /* */ }
        throw new UserError(`跨盘复制失败（${e2.message || e2}），已放弃，原目录未动`);
      }
      fs.rmSync(dir, { recursive: true, force: true });
    } else {
      throw new UserError(`事项目录无法移动（${e.code || e.message}）：多半被占用，关闭后重试。原目录未动`);
    }
  }
  itemCache.delete(pathKey(p.root));
  const removed = remapSessionLinks(pathKey(p.root), rel, null);
  return {
    project: p.name,
    rel,
    moved_to: dest,
    links_removed: removed,
    recover: `可恢复：把 ${path.basename(dest)} 移回 ${path.dirname(dir)} 并去掉时间戳前缀即可`,
  };
}

/** session-links 批量改/删：某案下 item_rel === from 的挂接，to 为 null 则删除、否则改指 to。
 *  锁内严格读（审计 A3/A4 纪律）。返回改/删条数。 */
function remapSessionLinks(rootKey, from, to) {
  const want = normRel(from);
  return withFileLock(LINKS_FILE(), () => {
    const links = normalizedLinks(readJsonStrict(LINKS_FILE()));
    let n = 0;
    for (const [tid, l] of Object.entries(links)) {
      if (!l?.item_rel || pathKey(l.root) !== rootKey || l.item_rel !== want) continue;
      if (to) links[tid] = { ...l, item_rel: normRel(to), at: nowIso() };
      else delete links[tid];
      n++;
    }
    if (n) writeJsonAtomic(LINKS_FILE(), { links });
    return n;
  });
}

const UPDATABLE = {
  name: ['matter', 'title'],
  status: ['matter', 'status'],
  notes: ['matter', 'notes'],
  code: ['matter', 'code'],
  client: ['engagement', 'client'],
  role: ['engagement', 'role'],
  cause: ['procedure', 'cause'],
  court: ['procedure', 'court_or_forum'],
  case_number: ['procedure', 'case_number'],
  lead_lawyer: ['governance', 'lead_lawyer'],
};

export function updateProject(ref, patch) {
  const p = resolveProject(ref);
  const file = path.join(p.root, 'matter.json');
  return withFileLock(file, () => {
    const matter = readJsonStrict(file);
    if (!matter?.matter) throw new UserError(`matter.json 读取失败：${file}`);
    const changed = [];
    // 程序推进时旧阶段带走「当时」的地位/案号/机构：先于字段循环取快照（同一次保存可能连地位一起改）
    const before = {
      role: matter.engagement?.role && matter.engagement.role !== 'unknown' ? matter.engagement.role : '',
      case_number: matter.procedure?.case_number || '',
      court: matter.procedure?.court_or_forum || '',
    };
    for (const [k, [sec, key]] of Object.entries(UPDATABLE)) {
      if (patch[k] === undefined) continue;
      let v = patch[k];
      if (k === 'status') {
        v = normStatus(v);
        if (!v) throw new UserError(`状态只能是 在办/暂停/结案（active/paused/closed），收到：${patch[k]}`);
        if (v === 'closed' && matter.matter.status !== 'closed') matter.matter.closed_at = nowIso();
        if (v !== 'closed') delete matter.matter.closed_at;
      } else if (k === 'name') {
        v = safeName(v);
        if (!v) throw new UserError('项目名称不能为空'); // 只改显示名（matter.title），案卷目录名不动
      } else if (k === 'client') {
        v = safeName(v, 120); // 纯文本，不做客户库关联
      }
      matter[sec] = matter[sec] || {};
      matter[sec][key] = v === '' ? null : v;
      changed.push(k);
    }
    if (patch.opponents !== undefined) {
      matter.engagement = matter.engagement || {};
      matter.engagement.opponents = splitList(patch.opponents);
      changed.push('opponents');
    }
    if (patch.category !== undefined) {
      const c = normCategory(patch.category);
      if (!c) throw new UserError(`分类只能是 诉讼/顾问/专项/其他，收到：${patch.category}`);
      matter.matter.type = categoryOf(c).type; // 只改分类标记，不搬目录、不改既有子目录
      changed.push('category');
    }
    if (patch.procedure_history !== undefined) {
      // 整表替换（先于阶段推进处理：同一次保存里推进阶段，旧阶段追加在替换后的表尾）：补录 / 修改 / 删除既往阶段（程序弹窗「历经阶段」编辑）
      if (!Array.isArray(patch.procedure_history)) throw new UserError('procedure_history 须为数组');
      matter.procedure = matter.procedure || {};
      matter.procedure.history = patch.procedure_history.map(normHistoryEntry).filter(Boolean);
      changed.push('procedure_history');
    }
    if (patch.procedure_kind !== undefined || patch.stage !== undefined) {
      // 程序＝类型+阶段（诉讼/仲裁/劳动仲裁 × 各自阶段，v0.4.18）：组合变化即把旧组合进 history
      // 永久保留（不可删）——阶段推进（一审→二审）与类型切换（劳动仲裁→诉讼）同样留痕。
      matter.procedure = matter.procedure || {};
      const normStage = (x) => (x && x !== 'unknown' ? x : ''); // 旧数据的 'unknown' 哨兵一律视为未定
      const oldStage = normStage(matter.procedure.stage);
      // 只登过诉讼阶段、没登过程序类型的存量案：旧程序按「诉讼」算（与看板显示一致），
      // 否则在程序弹窗点保存（类型默认诉讼）会把「二审」当成旧组合再入一次史
      const oldKind = matter.procedure.kind
        || (normCategory(matter.matter?.type) === 'litigation' && ['一审', '二审', '执行', '再审', '检察监督'].includes(oldStage) ? '诉讼' : '');
      const kind = patch.procedure_kind !== undefined ? safeName(patch.procedure_kind, 12) : oldKind;
      const stage = normStage(patch.stage !== undefined ? safeName(patch.stage, 12) : oldStage);
      if (patch.procedure_kind !== undefined && !kind) throw new UserError('当前程序不能为空');
      if (kind !== oldKind || stage !== oldStage) {
        // 存量项目从没设过程序、只有一审式地位（原告/被告/第三人）就直接推到二审/再审/执行：
        // 那个地位只能是一审的，补成「诉讼·一审（地位）」入史，免得一审地位随改动丢失
        if (!oldKind && !oldStage && ['原告', '被告', '第三人'].includes(before.role) && ['二审', '再审', '执行'].includes(stage)) {
          matter.procedure.history = Array.isArray(matter.procedure.history) ? matter.procedure.history : [];
          if (!matter.procedure.history.length) matter.procedure.history.push({ kind: '诉讼', stage: '一审', ...before, until: nowIso(), source: 'auto' });
        }
        if (oldKind || oldStage) {
          matter.procedure.history = Array.isArray(matter.procedure.history) ? matter.procedure.history : [];
          const last = matter.procedure.history[matter.procedure.history.length - 1];
          const label = (k, st) => [k, st].filter(Boolean).join('·');
          if (!last || label(last.kind, last.stage) !== label(oldKind, oldStage)) {
            matter.procedure.history.push({ kind: oldKind, stage: oldStage, ...before, until: nowIso(), source: 'auto' });
          }
        }
        matter.procedure.kind = kind;
        matter.procedure.stage = stage;
        if (kind !== oldKind) changed.push('procedure_kind');
        if (stage !== oldStage) changed.push('stage');
      } else if (kind && !matter.procedure.kind) {
        matter.procedure.kind = kind; // 补登推断出的程序类型，不入史
        changed.push('procedure_kind');
      }
    }
    if (patch.preservation !== undefined) {
      const v = String(patch.preservation || '').trim();
      const applied = ['applied', 'true', 'yes', '已申请'].includes(v) ? true : ['not_applied', 'false', 'no', '未申请'].includes(v) ? false : null;
      if (applied === null && v) throw new UserError(`preservation 只能是 applied / not_applied / ''（清空），收到：${v}`);
      matter.preservation = applied === null ? undefined : { applied, decided_at: nowIso() };
      if (applied === true) {
        // 建好保全裁定收件夹：用户把裁定放进来，AI 读取识别后登记期限
        const court = matter.layout?.dirs?.court || '07_法院文件';
        fs.mkdirSync(path.join(p.root, court, PRESERVATION_SUBDIR), { recursive: true });
      }
      changed.push('preservation');
    }
    if (!changed.length) throw new UserError('没有可更新的字段');
    matter.matter.updated_at = nowIso();
    writeJsonAtomic(file, matter);
    return { project: projectView(p.root, matter, libraryRoot()), changed };
  });
}

/** 删除项目＝整个案卷目录移入 <库根>/99_回收站/<时间戳>_<案卷名>（可恢复，不硬删）。
 *  该案还有 ZCode 会话在跑（钩子标记或侧栏 loader 的 DOM 信号）时拒绝；
 *  回收站在库根下（扫描器只认分类目录里的 matter.json，不会把回收站当项目）。 */
export function deleteProject(ref) {
  const p = resolveProject(ref);
  const running = runningByProject().get(pathKey(p.root)) || [];
  if (running.length) throw new UserError(`该项目还有 ${running.length} 个运行中的会话，先等它们结束或清除标记再删除`);
  const dom = domRunningByProject().get(pathKey(p.root));
  if (dom) throw new UserError('该项目侧栏仍显示运行中（原生 loader 信号，钩子可能失效），先等它结束或在面板清除标记再删除');
  const root = libraryRoot();
  const trash = path.join(root, '99_回收站');
  fs.mkdirSync(trash, { recursive: true });
  const stamp = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const base = `${stamp.getFullYear()}${pad(stamp.getMonth() + 1)}${pad(stamp.getDate())}_${pad(stamp.getHours())}${pad(stamp.getMinutes())}${pad(stamp.getSeconds())}_${p.folder}`;
  let dest = path.join(trash, base);
  let i = 2;
  while (fs.existsSync(dest)) dest = path.join(trash, `${base}-${i++}`);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  // 同盘 rename 即原子移动（被占用先退避重试）；只有跨盘 EXDEV 才退回「复制+删源」，
  // 且复制中断要清掉半成品——此前任意 rename 错误都走复制+删除，EBUSY 时可能留下不完整副本（审计 R1）
  try {
    renameRetry(p.root, dest);
  } catch (e) {
    if (e.code === 'EXDEV') {
      try {
        fs.cpSync(p.root, dest, { recursive: true });
      } catch (e2) {
        try { fs.rmSync(dest, { recursive: true, force: true }); } catch { /* */ }
        throw new UserError(`跨盘复制失败（${e2.message || e2}），已放弃，原目录未动`);
      }
      fs.rmSync(p.root, { recursive: true, force: true });
    } else {
      throw new UserError(`案卷目录无法移动（${e.code || e.message}）：多半被同步盘/阅读器/资源管理器占用，关闭后重试。原目录未动`);
    }
  }
  return {
    project: p.name,
    moved_from: p.root,
    moved_to: dest,
    recover: `整卷可恢复：把 ${path.basename(dest)} 移回 ${path.dirname(p.root)} 并去掉时间戳前缀即可`,
  };
}

// ---------------------------------------------------------------- 运行中标记（由钩子写入）

const RUNNING_FILE = () => path.join(HOME, 'running.json');

/** 从会话工作目录向上找项目根（含 matter.json 的目录）。 */
export function findProjectRoot(cwd) {
  if (!cwd) return null;
  let d = path.resolve(cwd);
  for (let i = 0; i < 8; i++) {
    if (fs.existsSync(path.join(d, 'matter.json'))) return d;
    const up = path.dirname(d);
    if (up === d) break;
    d = up;
  }
  return null;
}

function pruneSessions(sessions, ttlMs) {
  const now = Date.now();
  for (const [sid, s] of Object.entries(sessions)) {
    if (!s || !s.at || now - Date.parse(s.at) > ttlMs) delete sessions[sid];
  }
  return sessions;
}

export function loadRunning() {
  const data = readJson(RUNNING_FILE(), {}) || {};
  const sessions = data.sessions && typeof data.sessions === 'object' ? data.sessions : {};
  return pruneSessions(sessions, RUNNING_TTL_MS);
}

/** 锁内读 running.json（读改写专用）：损坏/占用一律中止，不静默当空表覆盖（审计 A3/A4）。 */
function runningForWrite() {
  return pruneSessions((readJsonStrict(RUNNING_FILE()) || {}).sessions || {}, RUNNING_TTL_MS);
}

export function markRunning(sessionId, cwd, preview = '') {
  const projectRoot = findProjectRoot(cwd);
  const sid = String(sessionId || '_');
  withFileLock(RUNNING_FILE(), () => {
    const sessions = runningForWrite();
    if (!projectRoot) {
      if (sessions[sid]) {
        delete sessions[sid];
        writeJsonAtomic(RUNNING_FILE(), { sessions });
      }
      return;
    }
    sessions[sid] = { cwd, project_root: projectRoot, at: new Date().toISOString(), preview: String(preview).slice(0, 80) };
    writeJsonAtomic(RUNNING_FILE(), { sessions });
  });
  // 用户在这个会话里又发了一条消息＝已经看过上一轮结果：清掉它的「运行完未读」，免得侧栏同一会话既「运行中」又「待查看」
  if (projectRoot) { try { clearUnread({ sessionIds: [sid] }); } catch { /* 未读表占用：不影响运行标记 */ } }
  // 也解除上次手动清除留下的冷静期：新一轮照常显示运行中
  try { undismiss(sid); } catch { /* 冷静期表占用：不影响运行标记 */ }
  if (!projectRoot) return null;
  const actFile = path.join(HOME, 'activity.json');
  withFileLock(actFile, () => {
    const act = readJsonStrict(actFile) || {};
    act[pathKey(projectRoot)] = nowIso();
    writeJsonAtomic(actFile, act);
  });
  return projectRoot;
}

export function clearRunning(sessionId) {
  const sid = String(sessionId || '_');
  return withFileLock(RUNNING_FILE(), () => {
    const sessions = runningForWrite();
    if (!sessions[sid]) return false;
    delete sessions[sid];
    writeJsonAtomic(RUNNING_FILE(), { sessions });
    return true;
  });
}

// ---------------------------------------------------------------- 运行完未读（Stop 时记下，在 ZCode 里打开该会话即清除）

const UNREAD_FILE = () => path.join(HOME, 'unread.json');
const UNREAD_TTL_MS = 3 * 24 * 60 * 60 * 1000;

export function loadUnread() {
  const data = readJson(UNREAD_FILE(), {}) || {};
  const sessions = data.sessions && typeof data.sessions === 'object' ? data.sessions : {};
  return pruneSessions(sessions, UNREAD_TTL_MS);
}

function recordUnread(sid, projectRoot) {
  withFileLock(UNREAD_FILE(), () => {
    const sessions = pruneSessions((readJsonStrict(UNREAD_FILE()) || {}).sessions || {}, UNREAD_TTL_MS);
    sessions[sid] = { project_root: projectRoot, at: new Date().toISOString() };
    writeJsonAtomic(UNREAD_FILE(), { sessions });
  });
}

/** Stop 钩子：会话这一轮跑完 → 从运行中移到「运行完未读」。 */
export function markFinished(sessionId, cwd) {
  const sid = String(sessionId || '_');
  let was = null;
  withFileLock(RUNNING_FILE(), () => {
    const sessions = runningForWrite();
    was = sessions[sid] || null;
    if (sessions[sid]) {
      delete sessions[sid];
      writeJsonAtomic(RUNNING_FILE(), { sessions });
    }
  });
  const projectRoot = was?.project_root || findProjectRoot(cwd);
  if (!projectRoot) return null;
  recordUnread(sid, projectRoot);
  return projectRoot;
}

/** 已查看：按会话 id 清除；传 projectRoot 则清该项目全部未读。 */
export function clearUnread({ sessionIds = [], projectRoot } = {}) {
  return withFileLock(UNREAD_FILE(), () => {
    const sessions = pruneSessions((readJsonStrict(UNREAD_FILE()) || {}).sessions || {}, UNREAD_TTL_MS);
    let n = 0;
    const want = new Set(sessionIds.map(String));
    const key = projectRoot ? pathKey(projectRoot) : null;
    for (const [sid, s] of Object.entries(sessions)) {
      if (want.has(sid) || (key && pathKey(s.project_root) === key)) {
        delete sessions[sid];
        n++;
      }
    }
    if (n) writeJsonAtomic(UNREAD_FILE(), { sessions });
    return n;
  });
}

const UNREAD_ORPHAN_GRACE_MS = 60 * 1000;

export function unreadByProject() {
  const map = new Map();
  const zc = zcodeSessions();
  const now = Date.now();
  const orphans = [];
  for (const [sid, s] of Object.entries(loadUnread())) {
    if (!s.project_root) continue;
    // ZCode 会话（sess_*）若已不在桌面任务库中且超过宽限期（已删除/无头 CLI/子代理产生的幽灵未读），
    // 用户在侧栏永远点不到它，自动过滤并清理，避免「待查看」死挂。
    if (zc.available && sid.startsWith('sess_') && !zc.byTask.has(sid)) {
      const atMs = Date.parse(s.at || '');
      if (Number.isFinite(atMs) && now - atMs > UNREAD_ORPHAN_GRACE_MS) {
        orphans.push(sid);
        continue;
      }
    }
    const k = pathKey(s.project_root);
    if (!map.has(k)) map.set(k, []);
    map.get(k).push({ session_id: sid, at: s.at });
  }
  if (orphans.length) {
    try { clearUnread({ sessionIds: orphans }); } catch { /* 锁忙时下次轮询再清 */ }
  }
  return map;
}

// ---------------------------------------------------------------- 运行中标记对账（Stop 钩子失灵时的兜底）
// Stop 钩子只在会话正常收尾时触发。进程被杀、应用崩溃、无头会话不触发 Stop 时，UserPromptSubmit 写下的标记
// 没人来删，项目要挂满 3 小时 TTL（2026-12-17 实测：某常法项目没有会话在跑却一直显示运行中——主会话派生的
// 一条核验会话在两次法规查询执行途中被杀，承载进程已退出；这条会话又不在桌面任务库里，用户点不到）。
// 这里拿 ZCode 自己的回合台账与进程登记对账，命中即视同 Stop 钩子来过：
//   ① 标记之后这一轮已结算（跑完 / 中断 / 出错）；② 承载进程已不在；③ 超过静默窗口没有任何动静。

let reconcileCache = { sig: '', at: 0, done: [] };

function markerFinished(st, marker) {
  if (!st?.found || !marker?.at) return false;
  if (st.deleted || st.dead === true) return true;
  const markerMs = Date.parse(marker.at) || 0;
  if (st.settled && !st.open) return true;
  // 查不到进程登记（旧版 ZCode）时才退到静默窗口；进程还活着就相信它在跑
  return st.dead !== false && Date.now() - Math.max(st.lastActivityMs, markerMs) > OPEN_TURN_STALE_MS;
}

/** 把 running.json 与 ZCode 台账对账；返回本次判定已结束并清掉的会话 id。 */
export function reconcileRunning() {
  const entries = Object.entries(loadRunning()).filter(([, s]) => s?.project_root && s.at);
  const sig = entries.map(([sid, s]) => `${sid}@${s.at}`).join('|');
  if (reconcileCache.sig === sig && Date.now() - reconcileCache.at < 3000) return reconcileCache.done;
  const done = [];
  if (entries.length) {
    const ledger = zcodeTurnLedger(entries.map(([sid, s]) => ({ sid, sinceMs: Date.parse(s.at) })));
    const zc = zcodeSessions();
    for (const [sid, s] of entries) {
      if (!markerFinished(ledger.get(sid), s)) continue;
      let cleared = false;
      try {
        withFileLock(RUNNING_FILE(), () => {
          const sessions = runningForWrite();
          if (sessions[sid]?.at !== s.at) return; // 期间用户又发了消息（标记被重写）或已被清掉：不动
          delete sessions[sid];
          writeJsonAtomic(RUNNING_FILE(), { sessions });
          cleared = true;
        });
      } catch { continue; /* 标记表占用：下次轮询再对 */ }
      if (!cleared) continue;
      // 桌面任务库里没有的会话（无头 / 派生的子任务）用户点不到，不记「待查看」
      if (!zc.available || zc.byTask.has(sid)) { try { recordUnread(sid, s.project_root); } catch { /* 未读表占用：不影响清标记 */ } }
      done.push(sid);
    }
  }
  reconcileCache = { sig, at: Date.now(), done };
  return done;
}

// ---------------------------------------------------------------- 手动清除后的冷静期
// 「清除运行标记」清的是钩子标记；没结算的回合仍会被 zcodeActiveAgents 按台账推断顶回「运行中」。
// 记下清除时刻：这一轮不再回弹，之后新开的回合照常显示。

const DISMISSED_FILE = () => path.join(HOME, 'dismissed.json');

export function loadDismissed() {
  return pruneSessions((readJson(DISMISSED_FILE(), {}) || {}).sessions || {}, OPEN_TURN_STALE_MS);
}

/** 面板「清除运行标记」调用：这些会话当前这一轮不再显示运行中。 */
export function dismissRunning(sessionIds) {
  const want = [...new Set((Array.isArray(sessionIds) ? sessionIds : []).map((x) => String(x || '')).filter(Boolean))];
  if (!want.length) return 0;
  return withFileLock(DISMISSED_FILE(), () => {
    const sessions = pruneSessions((readJsonStrict(DISMISSED_FILE()) || {}).sessions || {}, OPEN_TURN_STALE_MS);
    for (const sid of want) sessions[sid] = { at: new Date().toISOString() };
    writeJsonAtomic(DISMISSED_FILE(), { sessions });
    return want.length;
  });
}

function undismiss(sessionId) {
  const sid = String(sessionId || '_');
  return withFileLock(DISMISSED_FILE(), () => {
    const sessions = pruneSessions((readJsonStrict(DISMISSED_FILE()) || {}).sessions || {}, OPEN_TURN_STALE_MS);
    if (!sessions[sid]) return false;
    delete sessions[sid];
    writeJsonAtomic(DISMISSED_FILE(), { sessions });
    return true;
  });
}

export function runningByProject() {
  reconcileRunning();
  const map = new Map();
  const seen = new Map();
  const push = (projectRoot, entry) => {
    const k = pathKey(projectRoot);
    if (!map.has(k)) { map.set(k, []); seen.set(k, new Set()); }
    if (seen.get(k).has(entry.session_id)) {
      const hit = map.get(k).find((x) => x.session_id === entry.session_id);
      if (hit && entry.subagents) hit.subagents = Math.max(hit.subagents || 0, entry.subagents);
      return;
    }
    seen.get(k).add(entry.session_id);
    map.get(k).push(entry);
  };
  for (const [sid, s] of Object.entries(loadRunning())) {
    if (!s.project_root) continue;
    push(s.project_root, { session_id: sid, at: s.at, preview: s.preview || '' });
  }
  // 合并 ZCode 子智能体 / 动态工作流 / 未结算续跑回合：只要该会话仍有智能体（含子智能体）活跃，就标为运行中而非待查看
  const unreadRaw = loadUnread();
  for (const [sid, a] of zcodeActiveAgents({ unreadBySid: unreadRaw, dismissedBySid: loadDismissed() })) {
    const projectRoot = (a.cwd && findProjectRoot(a.cwd)) || unreadRaw[sid]?.project_root || null;
    if (!projectRoot) continue;
    push(projectRoot, { session_id: sid, at: a.at, preview: '', subagents: a.subagents || 0, active_kind: a.kind });
  }
  return map;
}

// ---------------------------------------------------------------- 侧栏 loader 的 DOM 运行态（跨进程第二路信号）
// 注入层从原生侧栏 loader 观察到的「运行中」只存在 helper 内存，钩子失效时删除保护看不见它
// （审计 R2）。helper 收到 /api/dom-running 时同步落盘一份，deleteProject 检查两路信号。

const DOM_RUNNING_FILE = () => path.join(HOME, 'dom-running.json');
const DOM_RUNNING_TTL_MS = 5 * 60 * 1000;

/** helper 调用：把 DOM 观察到的运行中项目根目录写盘（带时间戳，过期即视为失效）。 */
export function saveDomRunning(roots) {
  withFileLock(DOM_RUNNING_FILE(), () => {
    writeJsonAtomic(DOM_RUNNING_FILE(), { at: new Date().toISOString(), roots: (Array.isArray(roots) ? roots : []).map(String) });
  });
}

/** DOM 运行态按项目根分组；文件缺失或超过 5 分钟未刷新视为无信号。 */
export function domRunningByProject() {
  const map = new Map();
  const data = readJson(DOM_RUNNING_FILE(), null);
  if (!data?.at || Date.now() - Date.parse(data.at) > DOM_RUNNING_TTL_MS) return map;
  for (const r of Array.isArray(data.roots) ? data.roots : []) {
    if (!r) continue;
    const k = pathKey(r);
    if (!map.has(k)) map.set(k, r);
  }
  return map;
}

// ---------------------------------------------------------------- 会话 ↔ 事项勾稽 + 事项/成果视图（v0.4.22 专注工作台）

const LINKS_FILE = () => path.join(HOME, 'session-links.json');
const INTENT_FILE = () => path.join(HOME, 'session-intent.json');
const INTENT_TTL_MS = 15 * 60 * 1000; // 未绑定草稿的意图：15 分钟内该工作区没有出现新建的会话 → 放弃
const INTENT_BOUND_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 已绑定草稿的意图：草稿一直没发首条消息，7 天后放弃
const INTENT_GRACE_MS = 2000; // 会话创建时间允许比意图登记早一点点（点按钮到 ZCode 落库的时序余量）
const INTENT_MAX = 8;

/** 事项相对路径统一成正斜杠（早期写入过反斜杠版本：item_rel 与目录扫描出的 rel 对不上，同一条事项归不到一组）。 */
export const normRel = (rel) => String(rel || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');

function normalizedLinks(data) {
  const raw = data?.links && typeof data.links === 'object' ? data.links : {};
  const out = {};
  for (const [tid, l] of Object.entries(raw)) {
    if (!l || typeof l !== 'object' || !l.item_rel || !l.root) continue;
    out[tid] = { ...l, item_rel: normRel(l.item_rel) };
  }
  return out;
}

/** 全部勾稽：{ task_id: {root, item_rel, at} }。item_rel 一律正斜杠（读的时候顺手归一，旧记录不用迁移）。 */
export function sessionLinks() {
  return normalizedLinks(readJson(LINKS_FILE(), {}));
}

/** 读改写同其余共享 JSON 的纪律（审计 A3/A4）：锁内严格读——读不出来就中止，不把全部勾稽当空表覆盖。 */
export function addSessionLink(taskId, root, itemRel) {
  return withFileLock(LINKS_FILE(), () => {
    const links = normalizedLinks(readJsonStrict(LINKS_FILE()));
    const rec = { root, item_rel: normRel(itemRel), at: nowIso() };
    links[String(taskId)] = rec;
    writeJsonAtomic(LINKS_FILE(), { links });
    return rec;
  });
}

/** 改挂 / 解除挂接（面板「会话移动」与 session_link 工具）：itemRel 为空＝解除，会话回到项目级。
 *  记录带 by:'manual'（自动归属是 by:'auto'；0.4.49 之前的记录没有这个字段，按自动论）——
 *  审计台账时据此区分「人工挪过」与「被自动规则挂错」。
 *  返回 { task_id, from, to, changed }。 */
export function setSessionLink(taskId, root, itemRel) {
  const r = withFileLock(LINKS_FILE(), () => {
    const links = normalizedLinks(readJsonStrict(LINKS_FILE()));
    const tid = String(taskId || '');
    const from = links[tid]?.item_rel || '';
    const to = normRel(itemRel);
    if (to) links[tid] = { root, item_rel: to, at: nowIso(), by: 'manual' };
    else delete links[tid];
    if (from !== to) writeJsonAtomic(LINKS_FILE(), { links });
    return { task_id: tid, from, to, changed: from !== to };
  });
  // 手动移出＝用户的明确意思：记下来，首条消息对账不再把它自动挂回去
  try { markManualUnlink(taskId, !r.to); } catch { /* 记录表占用：不影响移动本身 */ }
  return r;
}

// ---------------------------------------------------------------- 会话归属对账：首条消息写明的「工作目录」优先
// 事项页「＋新会话」会把事项目录预填进首条消息（「工作目录：<事项目录>」）——这是会话归属最硬的证据：
// 实测常法卷绝大多数会话的首条消息都写明了事项目录，且只对应一个事项。
// 按时间配对的意图（resolveSessionIntents）在「连点两个事项」「草稿没发出去」等时序下会把会话挂错
// （例如连点两个事项时把甲事项会话错挂到乙事项），项目级开的会话更不会自动归事项。
// 这里拿首条消息对账：写明且只写明一个现存事项的 → 没挂的挂上、自动挂错的改对；
// 手动移动过的不动，手动移出的不再自动挂回。

const UNLINKED_FILE = () => path.join(HOME, 'session-unlinked.json');
const footprintDone = new Set(); // 本进程内对过的会话（首条消息不会变，对一次就够）

function manualUnlinked() {
  const d = readJson(UNLINKED_FILE(), {});
  return new Set(Object.keys(d?.sessions && typeof d.sessions === 'object' ? d.sessions : {}));
}

function markManualUnlink(taskId, unlinked) {
  withFileLock(UNLINKED_FILE(), () => {
    const sessions = { ...((readJsonStrict(UNLINKED_FILE()) || {}).sessions || {}) };
    const tid = String(taskId || '');
    if (unlinked) sessions[tid] = nowIso();
    else delete sessions[tid];
    writeJsonAtomic(UNLINKED_FILE(), { sessions });
  });
}

/** 首条消息里「工作目录：」写明的、落在本项目事项目录上的事项相对路径（NN_业务目录/YYMMDD_事项名，去重）。 */
export function itemFootprint(text, projectRoot) {
  const out = new Set();
  const base = String(projectRoot || '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  if (!base) return out;
  for (const m of String(text || '').matchAll(/工作目录[：:]\s*([^\n\r]+)/g)) {
    const p = m[1].trim().replace(/^[「"'`《\s]+/, '').replace(/[」"'`》，。；;,\s]+$/, '').replace(/\\/g, '/').replace(/\/+$/, '');
    if (!p.toLowerCase().startsWith(base)) continue;
    const hit = /^(\d{2}_[^/]+\/\d{6}_[^/]+)(?:\/|$)/.exec(p.slice(base.length).replace(/^\/+/, ''));
    if (hit) out.add(normRel(hit[1]));
  }
  return out;
}

/** 写过的文件落在哪个现存事项：只落在唯一一个事项目录里才返回它（NN_业务目录/YYMMDD_事项名），否则空串。 */
function soleWriteItem(paths, projectRoot, itemRels) {
  const base = String(projectRoot || '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  const hits = new Set();
  for (const p of paths || []) {
    if (!base || !String(p).startsWith(`${base}/`)) continue;
    const hit = /^(\d{2}_[^/]+\/\d{6}_[^/]+)\//.exec(String(p).slice(base.length + 1));
    if (hit) hits.add(normRel(hit[1]));
  }
  const live = [...hits].filter((rel) => itemRels.has(rel));
  return live.length === 1 ? live[0] : '';
}

/** 按首条消息对一遍事项归属；返回改动的 [{ task_id, from, to }]。
 *  itemRels＝该项目现存事项的相对路径集合；textsByTask＝zcodeSessionTexts(projectRoot)；
 *  writesByTask＝zcodeSessionWrites(…)，只给首条消息没写明、又还没挂接的会话当第二证据（已挂的不据此改）。 */
export function reconcileSessionFootprints(projectRoot, itemRels, textsByTask, writesByTask = null) {
  const root = String(projectRoot || '');
  const pending = [...(textsByTask || new Map())].filter(([tid]) => !footprintDone.has(tid));
  if (!pending.length || !root) return [];
  const changes = [];
  withFileLock(LINKS_FILE(), () => {
    const links = normalizedLinks(readJsonStrict(LINKS_FILE()));
    const unlinked = manualUnlinked();
    let dirty = false;
    for (const [tid, text] of pending) {
      footprintDone.add(tid);
      const foot = [...itemFootprint(text, root)].filter((rel) => itemRels.has(rel));
      // 写了多个 / 用户手动移出：都不动
      if (foot.length > 1 || unlinked.has(tid)) continue;
      const cur = links[tid];
      if (cur?.by === 'manual') continue;
      let rel = foot[0] || '';
      if (!rel) {
        // 首条消息没写明（项目级开的会话、事项是代理在会话里才建的）：只对还没挂的会话，看文件写进了哪个现存事项
        if (cur) continue;
        rel = soleWriteItem(writesByTask?.get(tid), root, itemRels);
        if (!rel) continue;
      }
      if (cur && normRel(cur.item_rel) === rel && pathKey(cur.root) === pathKey(root)) continue;
      links[tid] = { root, item_rel: rel, at: nowIso(), by: 'auto' };
      changes.push({ task_id: tid, from: cur?.item_rel || '', to: rel });
      dirty = true;
    }
    if (dirty) writeJsonAtomic(LINKS_FILE(), { links });
  });
  return changes;
}

// ---- 归属意图：事项页「＋新会话」→ 登记意图 → 该工作区里**意图之后新建**的会话挂到这个事项。
// 2026-11-24 重写（用户报「某个会话在不同事项间乱跑」）：旧实现是单槽意图 + 注入层按「侧栏选中行 / 更新时间」认会话，
// 意图生效的 15 分钟里点开或继续聊同项目下任何一条旧会话，都会被改挂到新事项上。
// 现在：只认创建时间不早于意图登记时间的会话；扩展（ZCode 扩展宿主）上报草稿时再把意图绑定到具体草稿 id。

function loadIntents() {
  const data = readJson(INTENT_FILE(), null);
  // 兼容 0.4.22–0.4.48 的单槽格式 { root, item_rel, at }
  const list = Array.isArray(data?.intents) ? data.intents : data?.root && data.item_rel ? [data] : [];
  return list
    .filter((x) => x?.root && x.item_rel && x.at)
    .map((x) => ({ root: x.root, item_rel: normRel(x.item_rel), at: x.at, atMs: Date.parse(x.at) || 0, draft_id: typeof x.draft_id === 'string' ? x.draft_id : '' }));
}

function saveIntents(list) {
  if (!list.length) { clearSessionIntent(); return; }
  writeJsonAtomic(INTENT_FILE(), { intents: list.map(({ root, item_rel, at, draft_id }) => ({ root, item_rel, at, ...(draft_id ? { draft_id } : {}) })) });
}

/** 全部未配对的归属意图（新的在前）。 */
export function sessionIntents() {
  return loadIntents();
}

/** 最新一条意图（兼容旧调用）；没有则 null。 */
export function sessionIntent() {
  return loadIntents()[0] || null;
}

/** 登记归属意图。同一事项 2 秒内重复登记（连点）不重复记；不同时间的登记各留各的——
 *  先后点两次「＋新会话」会留下两个草稿，它们的创建时间分别对得上各自那次的登记。 */
export function setSessionIntent(root, itemRel) {
  return withFileLock(INTENT_FILE(), () => {
    const list = loadIntents();
    const rel = normRel(itemRel);
    const now = Date.now();
    const dup = list.find((x) => !x.draft_id && pathKey(x.root) === pathKey(root) && x.item_rel === rel && now - x.atMs < INTENT_GRACE_MS);
    const it = dup || { root, item_rel: rel, at: nowIso(), draft_id: '' };
    saveIntents([it, ...list.filter((x) => x !== it)].slice(0, INTENT_MAX));
    return it;
  });
}

/** 清除意图：不传＝全部；传 { root, item_rel }＝只清该事项尚未绑定草稿的那些。 */
export function clearSessionIntent(match) {
  if (!match) {
    try { fs.rmSync(INTENT_FILE(), { force: true }); } catch { /* 无所谓 */ }
    return;
  }
  withFileLock(INTENT_FILE(), () => {
    saveIntents(loadIntents().filter((x) => x.draft_id || pathKey(x.root) !== pathKey(match.root) || x.item_rel !== normRel(match.item_rel)));
  });
}

// 最近一次上报里各工作区有哪些会话 id：绑定只认「这一次上报里新出现的草稿」（module 级，辅助服务进程存活期内有效）
let lastSeenByRoot = new Map();

/** 扩展上报可见会话（含草稿）后调用：把新出现的草稿绑到同工作区最早一条未绑定的意图上。
 *  sessions: [{ sessionId, workspacePath, isDraft, focused }]；传 root 时只认这个工作区（startDraft 刚返回，
 *  此时不要求「新出现」——那条 focused 的草稿就是刚开的）。
 *  只绑新出现的草稿：用户点「＋新会话」之前就开着的旧草稿不算，否则旧草稿哪天发出消息会被挂到别人的事项上。
 *  绑定后这条意图只认这个草稿 id——用户在同一个工作区里用 ZCode 原生入口点开/另开的会话不会被它认领
 *  （草稿的 id 从建草稿起就不变，发出首条消息后还是它）。 */
export function bindSessionDrafts(sessions, now = Date.now(), { root = '' } = {}) {
  return withFileLock(INTENT_FILE(), () => {
    const list = loadIntents();
    const all = (Array.isArray(sessions) ? sessions : []).filter((s) => s?.sessionId && s.workspacePath);
    const cur = new Map();
    for (const s of all) {
      const k = pathKey(s.workspacePath);
      if (!cur.has(k)) cur.set(k, new Set());
      cur.get(k).add(s.sessionId);
    }
    let bound = 0;
    for (const s of all.filter((x) => x.isDraft).sort((a, b) => Number(!!b.focused) - Number(!!a.focused))) {
      const key = pathKey(s.workspacePath);
      if (root && pathKey(root) !== key) continue;
      if (!root && lastSeenByRoot.get(key)?.has(s.sessionId)) continue; // 上一轮就在：不是这次点击开的
      if (list.some((x) => x.draft_id === s.sessionId)) continue;
      const it = list
        .filter((x) => !x.draft_id && pathKey(x.root) === key && x.atMs <= now + INTENT_GRACE_MS && now - x.atMs < INTENT_TTL_MS)
        .sort((a, b) => a.atMs - b.atMs)[0];
      if (!it) continue;
      it.draft_id = s.sessionId;
      bound++;
    }
    if (bound) saveIntents(list);
    lastSeenByRoot = cur;
    return { bound };
  });
}

/** 意图配对（辅助服务每次轮询调用，也可在工具里按需调用）：把「意图之后才新建的会话」挂到对应事项并落盘。
 *  sessionsOf(root) → 该工作区的会话 [{ task_id, created_at }]（ZCode 任务索引；created_at 为 0 表示索引给不出创建时间）。
 *  · 已绑定草稿的意图：只认会话 id 等于草稿 id 的那条；
 *  · 未绑定的意图：会话创建时间 ≥ 意图登记时间（留余量）；多条意图时，每条会话认领「创建时间之前最近的一条」；
 *  · 创建时间早于意图的会话（同项目下的旧会话）永远不挂；已经挂接过的会话（含手动移动过）不再自动改挂。
 *  返回本次落盘的挂接 [{ task_id, root, item_rel }]。 */
export function resolveSessionIntents(sessionsOf, now = Date.now()) {
  if (typeof sessionsOf !== 'function') return [];
  return withFileLock(INTENT_FILE(), () => {
    const list = loadIntents();
    if (!list.length) return [];
    const live = list.filter((x) => now - x.atMs < (x.draft_id ? INTENT_BOUND_TTL_MS : INTENT_TTL_MS));
    const taken = new Set();
    const hits = [];
    const byRoot = new Map();
    for (const it of live) {
      const k = pathKey(it.root);
      if (!byRoot.has(k)) byRoot.set(k, []);
      byRoot.get(k).push(it);
    }
    const links = normalizedLinks(readJsonStrict(LINKS_FILE()));
    for (const its of byRoot.values()) {
      let sess = [];
      try { sess = (sessionsOf(its[0].root) || []).filter((s) => s?.task_id); } catch { /* 索引读不到：这一轮不配对 */ }
      const claimed = new Set();
      // ① 已绑定草稿的意图：会话 id 精确命中（已挂接过的会话不重挂，但这条意图算用掉）
      for (const it of its) {
        if (taken.has(it) || !it.draft_id) continue;
        const s = sess.find((x) => x.task_id === it.draft_id);
        if (!s) continue;
        taken.add(it);
        claimed.add(s.task_id);
        if (!links[s.task_id]) hits.push({ task_id: s.task_id, root: it.root, item_rel: it.item_rel });
      }
      // ② 未绑定的意图：会话按创建时间升序，各自认领「创建时间之前最近的一条未用意图」
      const open = its.filter((x) => !x.draft_id).sort((a, b) => a.atMs - b.atMs);
      if (open.length) {
        const rows = sess.slice().sort((a, b) => Number(a.created_at) - Number(b.created_at));
        for (const s of rows) {
          const created = Number(s.created_at);
          // 已经挂接过的会话不参与配对、也不占用意图（手动移动过的归属是准的，自动规则不去改它）
          if (claimed.has(s.task_id) || !(created > 0) || links[s.task_id]) continue;
          let pick = null;
          for (const it of open) {
            if (taken.has(it) || it.atMs > created + INTENT_GRACE_MS) continue;
            pick = it;
          }
          if (!pick) continue;
          taken.add(pick);
          claimed.add(s.task_id);
          hits.push({ task_id: s.task_id, root: pick.root, item_rel: pick.item_rel });
        }
      }
    }
    if (hits.length) {
      for (const h of hits) links[h.task_id] = { root: h.root, item_rel: h.item_rel, at: nowIso(), by: 'auto' };
      writeJsonAtomic(LINKS_FILE(), { links });
    }
    const rest = list.filter((x) => live.includes(x) && !taken.has(x));
    if (rest.length !== list.length) saveIntents(rest);
    return hits.map(({ task_id, root, item_rel }) => ({ task_id, root, item_rel }));
  });
}

// 事项清单缓存（案件库在同步盘，readdir 不便宜；10s 平衡「新建事项即见」与轮询成本）
const itemCache = new Map(); // pathKey(root) -> { at, items }

/** 事项实体化（常法卷/专项卷通用）：事项本是纯文件夹（counsel_item_add 只 mkdir），字段从目录名推导——
 *  <root>/<NN_业务目录>/<YYMMDD_事项名>/；files=事项内 01_客户文件/02_律师工作 的文件计数；
 *  links 传入时附每事项挂接会话数。按日期倒序（最近事项在前）。 */
export function itemsOf(project, links = null) {
  const root = project?.root;
  if (!root) return [];
  const key = pathKey(root);
  const hit = itemCache.get(key);
  const items = hit && Date.now() - hit.at < 10000 ? hit.items : scanCounselItems(root, key);
  if (!links) return items.map((it) => ({ ...it }));
  const nByRel = new Map();
  for (const l of Object.values(links)) {
    if (!l?.item_rel || pathKey(l.root) !== key) continue;
    nByRel.set(l.item_rel, (nByRel.get(l.item_rel) || 0) + 1);
  }
  return items.map((it) => ({ ...it, sessions: nByRel.get(it.rel) || 0 }));
}

function scanCounselItems(root, key) {
  const items = [];
  try {
    for (const e of fs.readdirSync(root, { withFileTypes: true })) {
      if (!e.isDirectory() || e.name.startsWith('.') || e.name.startsWith('_') || !/^\d{2}_/.test(e.name)) continue;
      const base = path.join(root, e.name);
      let subs = [];
      try { subs = fs.readdirSync(base, { withFileTypes: true }); } catch { continue; }
      for (const s of subs) {
        if (!s.isDirectory() || s.name.startsWith('.') || !/^\d{6}_/.test(s.name)) continue;
        const m = /^(\d{2})(\d{2})(\d{2})_(.+)$/.exec(s.name);
        items.push({
          cat: itemLabelOfDir(e.name),
          dir: e.name,
          name: s.name,
          label: m ? m[4] : s.name,
          date: m ? `20${m[1]}-${m[2]}-${m[3]}` : '',
          rel: `${e.name}/${s.name}`,
          files: countItemFiles(path.join(base, s.name)),
        });
      }
    }
  } catch { /* 根不可读按无事项处理 */ }
  items.sort((a, b) => (a.date || '').localeCompare(b.date || ''));
  items.reverse();
  itemCache.set(key, { at: Date.now(), items });
  return items;
}

function countItemFiles(dir) {
  const out = { client: 0, work: 0 };
  for (const [k, sub] of [['client', '01_客户文件'], ['work', '02_律师工作']]) {
    try {
      out[k] = fs.readdirSync(path.join(dir, sub), { withFileTypes: true }).filter((e) => e.isFile()).length;
    } catch { /* 子目录不存在 */ }
  }
  return out;
}

const OUTPUT_ROLES = ['drafting', 'research']; // 05_法律文书/04_文书与交付 + 03_研究与分析

/** 成果：优先 _case_state.json.artifacts[]（lawdesk-casebench artifact register 登记的，带编号/类型/路径），
 *  无登记时退回扫成果目录文件（诉讼/专项=项目级 drafting/research 目录；带 itemRel=事项 02_律师工作）。
 *  返回 [{id?, kind, title, path, at}]，按时间倒序取前 40（面板按类型分组展示）。path 相对案卷根（面板拼 root 去 reveal）。 */
export function outputsOf(project, itemRel = '') {
  const root = project?.root;
  if (!root) return [];
  const caseState = readCaseState(root);
  const arts = Array.isArray(caseState?.artifacts) ? caseState.artifacts : [];
  const norm = (p) => String(p || '').replace(/[\\]/g, '/');
  if (itemRel) {
    const mine = arts.filter((a) => norm(a.path).includes(norm(itemRel)));
    if (mine.length) return topOutputs(mine.map((a) => ({ id: a.artifact_id, kind: a.kind, title: a.title, path: norm(a.path), at: a.created_at })));
    return scanOutputFiles(path.join(root, itemRel, '02_律师工作'), root);
  }
  if (arts.length) {
    return topOutputs(arts.map((a) => ({ id: a.artifact_id, kind: a.kind, title: a.title, path: norm(a.path), at: a.created_at })));
  }
  const preset = presetOf(project.category || 'other');
  const out = [];
  for (const [dir] of preset.directories || []) {
    if (!OUTPUT_ROLES.includes((preset.directories.find(([d]) => d === dir) || [])[1])) continue;
    out.push(...scanOutputFiles(path.join(root, dir), root));
  }
  return topOutputs(out);
}

function topOutputs(list) {
  return list.filter((x) => x && x.title).sort((a, b) => String(b.at || '').localeCompare(String(a.at || ''))).slice(0, 40);
}

function scanOutputFiles(dir, root) {
  const out = [];
  try {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!e.isFile() || e.name.startsWith('.') || e.name.startsWith('_')) continue;
      const full = path.join(dir, e.name);
      let at = '';
      try { at = new Date(fs.statSync(full).mtime).toISOString(); } catch { /* 占位 */ }
      out.push({ kind: 'file', title: e.name, path: path.relative(root, full).replace(/[\\]/g, '/'), at });
    }
  } catch { /* 目录不存在 */ }
  return out;
}
