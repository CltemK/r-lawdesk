// 文件中转站（人工归集）——与诉讼台 00-工作台/backend/staging.py（2026-11-07，a471715）同一契约：
// - 中转站是收料的唯一入口：压缩包 / 散件 / 文件夹直接丢进 12_文件中转站（存量案件沿用旧收料口）。
// - 整理 = 自动解压 + 树状罗列（保留层级）+ 律师逐件 / 逐目录选定去向 → **移动**归集（非复制）。
// - 文件名关键词规则只做「建议去向」预填，不代判、不自动归档。
// - 每批归集留痕（<中转站>/_staging.json，格式与诉讼台一致），整批可撤销；已归集哈希用于「重复」提示。
// 只依赖 Node 标准库。

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { ALL_STAGING_DIRS, categoryLabel, CLASSIFICATION, ITEM_CATEGORIES, LEGACY_STAGING_DIRS, normCategory, presetOf, STAGING_DIR } from './presets.mjs';
import { itemLabelOfDir, listProjects, sharedStagingDir as sharedStagingDirOf, nowIso, readJson, readJsonStrict, renameRetry, UserError, withFileLock, writeJsonAtomic } from './store.mjs';
import { extractZip, ZipError } from './zip.mjs';

const STATE_FILE = '_staging.json';
const TRASH_DIR = '_回收站';
const MAX_BATCHES = 50;
const EXTRACT_SUFFIX = '_解压';
const ARCHIVE_EXT = new Set(['.zip', '.rar', '.7z']);
const SKIP_DEST = new Set([...ALL_STAGING_DIRS, '13_会话记录']);

// ---------------------------------------------------------------- 诉讼：诉辩文书判边（照 staging.py）

const CATEGORY_ROLES = {
  entrust: ['engagement', ''],
  court_procedural: ['court', '程序性文件'],
  court_substantive: ['court', '裁判与实体文书'],
  first_ours: ['drafting', '一审（己方）'],
  first_theirs: ['opponent', '一审'],
  second_ours: ['drafting', '二审（己方）'],
  second_theirs: ['opponent', '二审'],
  enforcement: ['court', '执行文件'],
  preservation: ['court', '保全裁定'], // 2026-11-25：保全裁定集中一处，AI 读取识别后登记查封/冻结期限
};

const RULES = [
  ['preservation', ['保全裁定', '财产保全', '诉前保全', '诉讼保全', '续行查封', '续行冻结', '解除保全', '保全回执', '查封清单', '冻结回执']],
  ['enforcement', ['执行申请书', '执行裁定', '执行通知书', '查封', '冻结裁定', '拍卖', '失信', '限制消费', '限高', '执行财产', '报告财产令', '终结执行', '终结本次执行']],
  ['entrust', ['委托合同', '委托协议', '代理合同', '代理协议', '授权委托书', '授权书', '发票', '所函', '聘请', '法律顾问合同', '收费', '付款凭证']],
  ['court_procedural', ['传票', '应诉通知书', '举证通知书', '受理案件通知书', '缴费通知书', '缴纳诉讼费', '送达回证', '送达证', '风险告知', '权利义务告知', '廉政监督', '出庭通知书', '开庭通知', '参加诉讼通知书', '合议庭组成人员告知', '转换程序通知书', '延期审理', '休庭决定', '中止审理']],
  ['court_substantive', ['判决书', '裁定书', '调解书', '支付令', '决定书', '鉴定意见', '鉴定报告', '司法鉴定', '评估报告', '审计报告', '检验报告', '造价咨询', '医疗损害鉴定']],
];

const SIDE_DOCS = {
  起诉状: 'plaintiff', 变更诉讼请求: 'plaintiff', 撤诉申请: 'plaintiff',
  答辩状: 'defendant', 管辖权异议: 'either', 反诉状: 'defendant',
  上诉状: 'either', 答辩意见: 'defendant', 再审申请: 'either',
  代理词: 'ours', 代理意见: 'ours', 质证意见: 'ours', 证据目录: 'either',
  证据清单: 'either', 证据册: 'ours', 律师函: 'ours', 调解意见: 'ours',
};

const STAGE_KEYS = [['second', ['二审', '上诉', '终审', '终字']], ['enforcement', ['执行', '执字']], ['first', ['一审', '初字', '原审']]];

function stageOf(name) {
  for (const [key, words] of STAGE_KEYS) if (words.some((w) => name.includes(w))) return key;
  return 'first';
}

function roleGroup(role) {
  const r = String(role || '').trim();
  if (['原告', '上诉人', '申请人'].includes(r)) return 'plaintiff';
  if (['被告', '被上诉人', '被申请人'].includes(r)) return 'defendant';
  return 'unknown';
}

/** 诉讼文件名 → 建议类别（null = 交给人工选）。 */
export function classifyLitigation(name, role) {
  for (const [cat, words] of RULES) {
    const hit = words.find((w) => name.includes(w));
    if (hit) return { cat, title: hit };
  }
  const doc = Object.keys(SIDE_DOCS).find((k) => name.includes(k));
  if (!doc) return null;
  const stage = stageOf(name);
  const side = SIDE_DOCS[doc];
  let ours;
  if (name.includes('对方') || name.includes('被申请')) ours = false;
  else if (name.includes('我方') || name.includes('我司')) ours = true;
  else {
    const grp = roleGroup(role);
    if (side === 'ours') ours = true;
    else if (side === 'plaintiff' || side === 'defendant') {
      if (grp === 'unknown') return null;
      ours = grp === side;
    } else return null;
  }
  const cat = stage === 'enforcement' ? 'enforcement' : `${stage}_${ours ? 'ours' : 'theirs'}`;
  return { cat, title: doc };
}

// ---------------------------------------------------------------- 路径工具

function loadMatter(root) {
  const matter = readJson(path.join(root, 'matter.json'), null);
  if (!matter?.matter) throw new UserError(`不是项目目录（缺 matter.json）：${root}`);
  return matter;
}

function categoryOfMatter(matter) {
  return normCategory(matter?.matter?.type) || normCategory(matter?.layout?.preset) || 'other';
}

export function stagingDir(root, matter) {
  const named = matter?.layout?.staging;
  for (const n of [named, STAGING_DIR, ...LEGACY_STAGING_DIRS]) {
    if (n && fs.existsSync(path.join(root, n))) return path.join(root, n);
  }
  return path.join(root, named || STAGING_DIR);
}

function dirOfRole(root, matter, role) {
  const fromLayout = matter?.layout?.dirs?.[role];
  if (fromLayout) return fromLayout;
  const hit = presetOf(categoryOfMatter(matter)).directories.find(([, r]) => r === role);
  return hit ? hit[0] : '';
}

/** 预设目标目录名（如 04_我方证据材料）→ 本案实际目录名（存量案可能是旧名）。 */
function actualDir(root, matter, presetDir) {
  const hit = presetOf(categoryOfMatter(matter)).directories.find(([d]) => d === presetDir);
  return (hit && matter?.layout?.dirs?.[hit[1]]) || presetDir;
}

/** 事项卷（常法/专项）的既有事项：[{dir, name}]（01_合同审核/261109_租赁合同审查 这层）。
 *  不缓存：两层 readdir 很便宜；原 60s 缓存会让刚「新建事项」的去向一分钟内选不到。 */
function counselItems(root) {
  const items = [];
  try {
    for (const e of fs.readdirSync(root, { withFileTypes: true })) {
      if (!e.isDirectory() || !visible(e.name) || !/^\d{2}_/.test(e.name)) continue;
      const full = path.join(root, e.name);
      for (const s of fs.readdirSync(full, { withFileTypes: true })) {
        if (s.isDirectory() && visible(s.name) && /^\d{6}_/.test(s.name)) items.push({ dir: e.name, name: s.name });
      }
    }
  } catch { /* 目录不可读时按无事项处理 */ }
  return items;
}

/** 文件名 ↔ 事项匹配（对齐顾问台 _match_matter 的保守口径）：短名互含才猜，命中多个不猜。 */
function matchCounselItem(root, fileName) {
  const n = String(fileName || '');
  const stem = n.replace(/\.[^.]+$/, '');
  const hits = [];
  for (const it of counselItems(root)) {
    const short = it.name.replace(/^\d{6}_/, '');
    if (short.length < 3) continue;
    if (n.includes(short) || (stem.length >= 3 && short.includes(stem))) hits.push(it);
  }
  return hits.length === 1 ? hits[0] : null;
}

function suggestFor(root, matter, fileName) {
  const category = categoryOfMatter(matter);
  if (category === 'litigation') {
    const hit = classifyLitigation(fileName, matter?.engagement?.role);
    if (hit) {
      const [role, sub] = CATEGORY_ROLES[hit.cat];
      const base = dirOfRole(root, matter, role);
      if (base) return { suggest: [base, sub].filter(Boolean).join('/'), title: hit.title };
    }
  }
  if (ITEM_CATEGORIES.includes(category)) {
    // 事项卷（常法/专项）归集的常态是进「事项」：文件名含事项名 → 直接建议到该事项的 01_客户文件
    const item = matchCounselItem(root, fileName);
    if (item) {
      const itemDirs = matter?.layout?.item_structure?.dirs || presetOf(category).item_structure?.dirs || [];
      const base = itemDirs.find((d) => d !== '90_转换件') || '01_客户文件';
      return { suggest: `${item.dir}/${item.name}/${base}`, title: item.name.replace(/^\d{6}_/, '') };
    }
  }
  for (const [words, target] of CLASSIFICATION[category] || []) {
    const w = words.find((x) => fileName.includes(x));
    if (w) return { suggest: actualDir(root, matter, target), title: w };
  }
  return null;
}

/** 法院送达文书在某诉讼项目里的去向：按文件名规则落到法院文件目录的子类（程序性文件/裁判与实体文书/执行文件/保全裁定），
 *  规则没命中或命中到别的目录时一律退回法院文件目录本身——来源已确定是法院送达，不让关键词把它分到别处。
 *  party=true（法院转来的对方起诉状/上诉状/答辩状副本）归「对方提交」，上诉类进二审子目录、其余按文件名判审级。 */
export function courtDestFor(root, fileName, { party = false } = {}) {
  const matter = loadMatter(root);
  if (party) {
    const opp = dirOfRole(root, matter, 'opponent');
    if (opp) return `${opp}/${/上诉/.test(fileName) || stageOf(fileName) === 'second' ? '二审' : '一审'}`;
  }
  const base = dirOfRole(root, matter, 'court') || '07_法院文件';
  const sug = suggestFor(root, matter, fileName)?.suggest || '';
  return sug === base || sug.startsWith(`${base}/`) ? sug : base;
}

function safeRel(base, rel) {
  const r = String(rel || '').trim().replace(/\\/g, '/').replace(/^\/+/, '');
  if (!r || r.includes('\0')) return null;
  const p = path.resolve(base, r);
  if (p !== path.resolve(base) && !p.startsWith(path.resolve(base) + path.sep)) return null;
  return p;
}

function cleanName(name, max = 120) {
  return String(name || '').replace(/[\\/:*?"<>|\r\n\t]/g, '').trim().replace(/^\.+|\.+$/g, '').slice(0, max);
}

function uniq(target) {
  if (!fs.existsSync(target)) return target;
  const ext = path.extname(target);
  const stem = target.slice(0, target.length - ext.length);
  for (let n = 2; ; n++) {
    const c = `${stem}-${n}${ext}`;
    if (!fs.existsSync(c)) return c;
  }
}

/** 同步退避（文件 IO 全同步的模块里用；总阻塞 <1.5s，与既有 sync IO 同量级）。 */
const syncSleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** Windows 占用锁码：同步盘上传中 / 阅读器握着句柄 / 杀软扫描中，rename/rm 报这些。 */
const BUSY_CODES = ['EBUSY', 'EPERM', 'EACCES', 'ETXTBSY'];
const isBusy = (e) => BUSY_CODES.includes(e?.code);

/** 归集失败的可读提示：占用类错误告诉律师去关什么，别甩 EBUSY + 满屏路径。 */
function moveErrText(e) {
  return isBusy(e) ? '文件被其他程序占用（PDF 阅读器 / 同步盘 / 杀软），关闭后点「刷新」重试' : `移动失败：${e?.message || e}`;
}

function moveSync(src, dst) {
  try {
    renameRetry(src, dst);
  } catch (e) {
    if (e.code !== 'EXDEV') throw e;
    fs.cpSync(src, dst, { recursive: true, preserveTimestamps: true });
    for (let i = 0; ; i++) {
      try { fs.rmSync(src, { recursive: true, force: true }); return; } catch (e2) {
        if (!isBusy(e2) || i >= 3) throw e2; // 源删不掉（被占用）：宁可报错，不留双份
        syncSleep(150 + i * 200);
      }
    }
  }
}

/** 撤销时只删「这次归集新建的」空目录：从去向最深一级往上删到 created（含）为止，遇非空即停。
 *  原做法会把去向里所有空子目录一并清掉——用户事先建好的空目录（如事项的 01_客户文件、诉讼卷的空分类夹）也被误删。
 *  旧批次没有 created 记录：一律不删目录（宁留空夹，不误删）。 */
function removeCreated(root, dest, created) {
  const top = path.resolve(root, created);
  if (!top.startsWith(path.resolve(root) + path.sep)) return;
  let d = path.resolve(root, dest);
  if (d !== top && !d.startsWith(top + path.sep)) return;
  for (;;) {
    try { if (fs.readdirSync(d).length) return; fs.rmdirSync(d); } catch { return; }
    if (d === top) return;
    d = path.dirname(d);
  }
}

function pruneEmptyDirs(base) {
  if (!fs.existsSync(base)) return;
  const dirs = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (e.isDirectory()) { const p = path.join(d, e.name); dirs.push(p); walk(p); }
    }
  };
  walk(base);
  dirs.sort((a, b) => b.length - a.length);
  for (const d of dirs) {
    if (path.basename(d) === TRASH_DIR) continue;
    try { if (!fs.readdirSync(d).length) fs.rmdirSync(d); } catch { /* */ }
  }
}

function sha256(file) {
  const h = crypto.createHash('sha256');
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.allocUnsafe(1 << 20);
    let n;
    while ((n = fs.readSync(fd, buf, 0, buf.length, null)) > 0) h.update(buf.subarray(0, n));
  } finally {
    fs.closeSync(fd);
  }
  return h.digest('hex');
}

const stateFileOf = (stg) => path.join(stg, STATE_FILE);

function readState(stg) {
  const s = readJson(stateFileOf(stg), null);
  if (s && typeof s === 'object') {
    s.hash_cache = s.hash_cache || {};
    s.batches = Array.isArray(s.batches) ? s.batches : [];
    return s;
  }
  return { schema_version: 1, hash_cache: {}, batches: [], last_scan: null };
}

/** 锁内的读（写台账专用）：损坏/占用一律中止，不回落成空台账覆盖既有批次（审计 A3/A4）。 */
function readStateForWrite(stg) {
  const s = readJsonStrict(stateFileOf(stg));
  if (s === null) return { schema_version: 1, hash_cache: {}, batches: [], last_scan: null };
  if (typeof s !== 'object' || !Array.isArray(s.batches)) {
    throw new UserError(`${STATE_FILE} 结构异常（缺 batches 字段）。为避免覆盖既有归集台账，本次操作已中止，请人工检查`);
  }
  s.hash_cache = s.hash_cache || {};
  return s;
}

function writeState(stg, state) {
  writeJsonAtomic(stateFileOf(stg), state);
}

const visible = (name) => !name.startsWith('.') && !name.startsWith('_') && !name.startsWith('~$') && !name.endsWith('.tmp');
const yymmdd = (d = new Date()) => `${String(d.getFullYear()).slice(2)}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;

// ---------------------------------------------------------------- 统计（看板用，轻量）

/** 中转站里待归集的文件数（不算 _ / . 开头的条目，不算哈希）。 */
export function pendingCount(root, matter) {
  const stg = stagingDir(root, matter);
  if (!fs.existsSync(stg)) return 0;
  let n = 0;
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (!visible(e.name)) continue;
      if (e.isDirectory()) walk(path.join(d, e.name));
      else if (e.isFile()) n++;
    }
  };
  try { walk(stg); } catch { /* */ }
  return n;
}

// ---------------------------------------------------------------- 去向目录

/** 案件一级目录 + 一级子目录（常法再下探到 事项/01_客户文件 等），供选去向。 */
export function destDirs(root, matter = loadMatter(root)) {
  const category = categoryOfMatter(matter);
  const defaultSubs = {};
  if (category === 'litigation') {
    for (const [role, sub] of Object.values(CATEGORY_ROLES)) {
      const base = dirOfRole(root, matter, role);
      if (base && sub) (defaultSubs[base] ||= new Set()).add(sub);
    }
  }
  const names = new Set(Object.values(matter?.layout?.dirs || {}));
  for (const e of fs.readdirSync(root, { withFileTypes: true })) {
    if (e.isDirectory() && visible(e.name) && !SKIP_DEST.has(e.name)) names.add(e.name);
  }
  const itemDirs = new Set(matter?.layout?.item_structure?.dirs || presetOf(category).item_structure?.dirs || []);
  const out = [];
  for (const name of [...names].filter((n) => !SKIP_DEST.has(n)).sort()) {
    const full = path.join(root, name);
    const subs = new Set(defaultSubs[name] || []);
    if (fs.existsSync(full)) {
      for (const e of fs.readdirSync(full, { withFileTypes: true })) {
        if (!e.isDirectory() || !visible(e.name)) continue;
        subs.add(e.name);
        // 常法事项：YYMMDD_事项名/01_客户文件 …
        if (itemDirs.size && /^\d{6}_/.test(e.name)) {
          for (const d of itemDirs) if (d !== '90_转换件') subs.add(`${e.name}/${d}`);
        }
      }
    }
    out.push({ dir: name, subs: [...subs].sort() });
  }
  return out;
}

/** 事项卷（常法/专项）「事项」清单（归集弹窗用，对齐顾问台心智：去向＝某项目/单位的某事项，文件进事项的 01_客户文件）。
 *  [{dir, name, dest, label, cat}]：dir=01_合同审核 · name=261109_租赁合同审查 · dest=项目内相对路径 · label=去日期事项名 · cat=类别（合同审核…）。 */
export function destItems(root, matter = loadMatter(root)) {
  const category = categoryOfMatter(matter);
  if (!ITEM_CATEGORIES.includes(category)) return [];
  const itemDirs = matter?.layout?.item_structure?.dirs || presetOf(category).item_structure?.dirs || [];
  const base = itemDirs.find((d) => d !== '90_转换件') || '01_客户文件';
  return counselItems(root).map((it) => ({
    dir: it.dir, name: it.name,
    dest: `${it.dir}/${it.name}/${base}`,
    label: it.name.replace(/^\d{6}_/, ''),
    cat: itemLabelOfDir(it.dir, category),
  }));
}

// ---------------------------------------------------------------- 扫描

/** 解压完成后把原压缩包移入中转站 _回收站（保层级、重名自动 -2；占用时抛错由调用方留包重试）。
 *  2026-11-18 之前原包一直留在中转站：_解压 目录被归集走后，下次扫描见 zip 没有对应解压目录
 *  又解压一遍——刚归集的内容在原位「复活」，看起来像归集变成了复制（用户 2026-11-18 报告）。 */
function archiveOriginal(stg, p, rel) {
  const dst = path.join(stg, TRASH_DIR, rel);
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  moveSync(p, uniq(dst));
  return path.relative(stg, dst).split(path.sep).join('/');
}

function extractArchives(stg) {
  const out = [];
  const DONE_MARK = '_解压完成'; // 以 _ 开头：树扫描/计数自动忽略
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (!visible(e.name)) continue;
      const p = path.join(d, e.name);
      if (e.isDirectory()) {
        if (!e.name.endsWith(EXTRACT_SUFFIX) && !e.name.includes('.part-')) walk(p); // .part- = 解压中途的临时目录
        continue;
      }
      const ext = path.extname(e.name).toLowerCase();
      if (!ARCHIVE_EXT.has(ext)) continue;
      const rel = path.relative(stg, p).split(path.sep).join('/');
      const dest = path.join(d, `${path.basename(e.name, path.extname(e.name))}${EXTRACT_SUFFIX}`);
      const to = path.relative(stg, dest).split(path.sep).join('/');
      if (fs.existsSync(path.join(dest, DONE_MARK))) {
        // 已完整解压过：原包是冗余，一并归档（同包重投＝沿用既有解压目录，内容是否更新看文件级「重复」徽标）
        try {
          const archived = archiveOriginal(stg, p, rel);
          out.push({ name: e.name, rel, ok: true, reused: true, to, archived });
        } catch (err) {
          out.push({ name: e.name, rel, ok: true, reused: true, to, archived: '', archived_err: moveErrText(err).slice(0, 120) });
        }
        continue; // 幂等：上次已完整解压
      }
      if (ext !== '.zip') {
        out.push({ name: e.name, rel, ok: false, error: `${ext} 包需手动解压到中转站` });
        continue;
      }
      // 旧版失败可能留下没有完成标记的半成品目录：删掉重来，别永远跳过（审计 R6）
      try { fs.rmSync(dest, { recursive: true, force: true }); } catch { /* 删不掉就交给下面的失败路径报错 */ }
      // 先解压到临时目录、成功后 rename 落位并写完成标记：半途失败不留「看似已解压」的残目录
      const tmp = `${dest}.part-${process.pid}-${Date.now()}`;
      try {
        const r = extractZip(p, tmp);
        renameRetry(tmp, dest);
        fs.writeFileSync(path.join(dest, DONE_MARK), '');
        let archived = '';
        let archived_err = '';
        try { archived = archiveOriginal(stg, p, rel); } catch (err) { archived_err = moveErrText(err).slice(0, 120); } // 原包被占用：留着，下次扫描已走「已解压过」分支再收
        out.push({ name: e.name, rel, ok: true, to, files: r.files.length, skipped: r.skipped, archived, ...(archived_err ? { archived_err } : {}) });
      } catch (err) {
        try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* */ }
        out.push({ name: e.name, rel, ok: false, error: String(err instanceof ZipError ? err.message : err?.message || err).slice(0, 160) });
      }
    }
  };
  walk(stg);
  return out;
}

function scanTree(root, matter, stg, dir, relBase, cache, inTree) {
  const nodes = [];
  const entries = fs.readdirSync(dir, { withFileTypes: true }).filter((e) => visible(e.name))
    .sort((a, b) => (a.isFile() - b.isFile()) || a.name.localeCompare(b.name, 'zh'));
  for (const e of entries) {
    const p = path.join(dir, e.name);
    const rel = relBase ? `${relBase}/${e.name}` : e.name;
    if (e.isDirectory()) {
      const children = scanTree(root, matter, stg, p, rel, cache, inTree);
      const count = children.reduce((s, c) => s + (c.kind === 'file' ? 1 : c.count), 0);
      nodes.push({ rel, name: e.name, kind: 'dir', children, count, size: children.reduce((s, c) => s + (c.size || 0), 0) });
    } else if (e.isFile()) {
      const st = fs.statSync(p);
      const key = cache[rel];
      let digest;
      if (key && key.mtime === st.mtimeMs && key.size === st.size && key.sha256) digest = key.sha256;
      else {
        digest = sha256(p);
        cache[rel] = { sha256: digest, mtime: st.mtimeMs, size: st.size };
      }
      inTree[digest] = (inTree[digest] || 0) + 1;
      const node = { rel, name: e.name, kind: 'file', size: st.size, mtime: new Date(st.mtimeMs).toISOString(), sha256: digest,
        archive: ARCHIVE_EXT.has(path.extname(e.name).toLowerCase()) };
      const s = node.archive ? null : suggestFor(root, matter, e.name);
      if (s) Object.assign(node, s);
      nodes.push(node);
    }
  }
  return nodes;
}

function markDups(nodes, inTree, collected) {
  for (const n of nodes) {
    if (n.kind === 'file') n.dup = (inTree[n.sha256] || 0) > 1 || collected.has(n.sha256);
    else { markDups(n.children, inTree, collected); n.dup = n.children.some((c) => c.dup); }
  }
}

/** 扫描中转站：自动解压 → 树状罗列 → 重复与建议标注。 */
export function scan(root) {
  const matter = loadMatter(root);
  const stg = stagingDir(root, matter);
  fs.mkdirSync(stg, { recursive: true });
  const extracted = extractArchives(stg);
  const state = readState(stg);
  const collected = new Set(state.batches.flatMap((b) => (b.items || []).map((i) => i.sha256).filter(Boolean)));
  const cache = state.hash_cache;
  const inTree = {};
  const tree = scanTree(root, matter, stg, stg, '', cache, inTree);
  markDups(tree, inTree, collected);
  const counts = { files: 0, dirs: 0, dups: 0, suggested: 0 };
  const count = (ns) => ns.forEach((n) => {
    if (n.kind === 'file') { counts.files++; if (n.dup) counts.dups++; if (n.suggest) counts.suggested++; }
    else { counts.dirs++; count(n.children); }
  });
  count(tree);
  // 台账更新（hash_cache 清理、last_scan）走「锁内重读再写」：直接写旧引用会把并发归集刚落的批次覆盖掉
  withFileLock(stateFileOf(stg), () => {
    const s = readStateForWrite(stg);
    s.hash_cache = Object.fromEntries(Object.entries(cache).filter(([k]) => fs.existsSync(path.join(stg, k))));
    s.last_scan = { at: nowIso(), files: counts.files, dirs: counts.dirs, dups: counts.dups, extracted };
    writeState(stg, s);
  });
  return { staging_dir: stg, staging_name: path.basename(stg), tree, counts, extracted,
    batches: state.batches.slice(-10).reverse(), dests: destDirs(root, matter),
    items: destItems(root, matter) };
}

// ---------------------------------------------------------------- 归集 / 撤销 / 回收

/** dest = "@suggest"：按目标项目的规则当场算建议目录（诉讼判边要看该案我方地位，所以只能在选定项目后算）。 */
export const SUGGEST_DEST = '@suggest';
function resolveDest(root, matter, src, dest) {
  if (String(dest || '').trim() !== SUGGEST_DEST) return dest;
  if (fs.statSync(src).isDirectory()) throw new UserError('文件夹没有建议去向，请手动选目录');
  const sug = suggestFor(root, matter || loadMatter(root), path.basename(src));
  if (!sug?.suggest) throw new UserError('没有建议去向，请手动选目录');
  return sug.suggest;
}

/** mkdirSync(recursive) 在 Windows 返回带 \\?\ 扩展前缀的路径，path.relative 相对化不动它
 *  （created 会存成绝对路径 → 撤销的 removeCreated 包含检查失效、只保守不清理）。先剥前缀再相对化。
 *  云端 Linux 测不出（无前缀）；本机 Node 24.15 实证 path.win32.fromNamespacedPath 尚不存在，手工剥。 */
function relCreated(root, made) {
  if (!made) return null;
  const plain = String(made).replace(/^\\\\\?\\/, '');
  return path.relative(root, plain).split(path.sep).join('/');
}

function validateDest(root, stg, dest) {
  const d = String(dest || '').trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  if (!d) throw new UserError('去向目录不能为空');
  const parts = d.split('/');
  if (parts.some((p) => !p || p === '.' || p === '..' || p.startsWith('.') || p.startsWith('_'))) throw new UserError(`去向目录不合法：${d}`);
  const target = path.resolve(root, d);
  if (!target.startsWith(path.resolve(root) + path.sep)) throw new UserError(`去向目录越界：${d}`);
  if (target === path.resolve(stg) || target.startsWith(path.resolve(stg) + path.sep)) throw new UserError('不能归集到中转站自身');
  return { target, dest: d };
}

/** 逐件移动归集。items: [{rel, dest, new_name?, date_prefix?}]；目录项 = 整目录移入（保留内部层级）。 */
export function collect(root, items, { by = 'lawyer' } = {}) {
  const matter = loadMatter(root);
  const stg = stagingDir(root, matter);
  if (!Array.isArray(items) || !items.length) throw new UserError('没有要归集的条目');
  const state = readState(stg);
  const batch = { id: `B${yymmdd()}-${crypto.randomBytes(2).toString('hex')}`, at: nowIso(), by, root, items: [] }; // root＝项目根（批次行「打开去向」用；公共模式跨项目时看 items[].project_root）
  const errors = [];
  for (const it of items) {
    const rel = String(it?.rel || '').trim();
    try {
      const src = safeRel(stg, rel);
      if (!src || !fs.existsSync(src) || src === path.resolve(stg)) throw new UserError(`不在中转站：${rel}`);
      const { target, dest } = validateDest(root, stg, resolveDest(root, matter, src, it.dest));
      let newName = cleanName(it.new_name || '');
      const isDir = fs.statSync(src).isDirectory();
      const made = fs.mkdirSync(target, { recursive: true }); // 返回本次新建的最上一级目录（已存在则 undefined）
      let final;
      if (isDir) final = newName || path.basename(src);
      else {
        const ext = path.extname(src);
        if (newName && !newName.toLowerCase().endsWith(ext.toLowerCase())) newName += ext; // 扩展名随原件
        final = (it.date_prefix ? `${yymmdd()}_` : '') + (newName || path.basename(src));
      }
      const destPath = uniq(path.join(target, final));
      const digest = isDir ? null : (state.hash_cache[rel]?.sha256 || sha256(src));
      moveSync(src, destPath);
      batch.items.push({
        rel, kind: isDir ? 'dir' : 'file', orig_name: path.basename(src), new_name: path.basename(destPath), dest,
        created: relCreated(root, made),
        return_to: path.relative(stg, path.dirname(src)).split(path.sep).join('/'), sha256: digest,
      });
    } catch (e) {
      errors.push({ rel, error: e instanceof UserError ? e.message : moveErrText(e).slice(0, 160) });
    }
  }
  if (batch.items.length) {
    pruneEmptyDirs(stg);
    // 文件移动在锁外；台账的「读→并批次→写」必须整段持锁，否则并发归集互相覆盖丢批次（审计 A3）
    withFileLock(stateFileOf(stg), () => {
      const s = readStateForWrite(stg);
      s.batches.push(batch);
      s.batches = s.batches.slice(-MAX_BATCHES);
      writeState(stg, s);
    });
  }
  return { batch: batch.items.length ? batch.id : null, moved: batch.items.length, items: batch.items, errors };
}

/** 整批撤销：移回中转站并恢复原名（缺省撤销最近一批）。
 *  部分失败时：成功项出账，失败项留在批次里可再次撤销——不得整批删台账（审计 A5：
 *  此前失败项失去重试记录，与「每批可整批撤销」的承诺不符）。 */
export function undo(root, batchId) {
  const matter = loadMatter(root);
  const stg = stagingDir(root, matter);
  const state = readState(stg);
  const batch = batchId ? state.batches.find((b) => b.id === batchId) : state.batches[state.batches.length - 1];
  if (!batch) throw new UserError(batchId ? `找不到批次 ${batchId}` : '没有可撤销的归集批次');
  const errors = [];
  const failed = [];
  const dests = new Set();
  let restored = 0;
  for (const it of [...batch.items].reverse()) {
    try {
      const cur = path.join(root, it.dest, it.new_name);
      if (!fs.existsSync(cur)) throw new UserError(`文件已不在原位：${it.new_name}`);
      const back = path.join(stg, it.return_to || '');
      fs.mkdirSync(back, { recursive: true });
      moveSync(cur, uniq(path.join(back, it.orig_name)));
      if (it.created) dests.add(JSON.stringify([it.dest, it.created]));
      restored++;
    } catch (e) {
      errors.push({ rel: it.rel, error: String(e?.message || e).slice(0, 160) });
      failed.push(it);
    }
  }
  for (const key of dests) removeCreated(root, ...JSON.parse(key));
  withFileLock(stateFileOf(stg), () => {
    const s = readStateForWrite(stg);
    const b = s.batches.find((x) => x.id === batch.id);
    if (!b) { /* 并发下批次已被移除：接受 */ }
    else if (!failed.length) s.batches = s.batches.filter((x) => x.id !== batch.id); // 全部成功才销账
    else b.items = failed; // 只留失败项，修好后可再 undo 同一批次
    writeState(stg, s);
  });
  return { batch: batch.id, restored, errors, ...(failed.length ? { retry_hint: `批次 ${batch.id} 保留了 ${failed.length} 个失败项，处理后可再次撤销` } : {}) };
}

/** 移入中转站内 _回收站/（保留层级，扫描不罗列，可在资源管理器手动找回）。 */
export function trash(root, rels) {
  const matter = loadMatter(root);
  const stg = stagingDir(root, matter);
  const moved = [];
  const errors = [];
  for (const rel of rels || []) {
    try {
      const src = safeRel(stg, rel);
      if (!src || !fs.existsSync(src) || src === path.resolve(stg)) throw new UserError(`不在中转站：${rel}`);
      const dst = path.join(stg, TRASH_DIR, rel);
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      moveSync(src, uniq(dst));
      moved.push(rel);
    } catch (e) {
      errors.push({ rel, error: String(e?.message || e).slice(0, 160) });
    }
  }
  if (moved.length) pruneEmptyDirs(stg);
  return { moved, errors };
}

/** 项目目录概览：各一级目录文件数 + 中转站待归集数。 */
export function dirSummary(root) {
  const matter = loadMatter(root);
  const count = (d) => {
    let n = 0;
    const walk = (x) => { for (const e of fs.readdirSync(x, { withFileTypes: true })) { if (!visible(e.name)) continue; if (e.isDirectory()) walk(path.join(x, e.name)); else n++; } };
    try { walk(d); } catch { /* */ }
    return n;
  };
  const stg = stagingDir(root, matter);
  const dirs = destDirs(root, matter).map((d) => ({ dir: d.dir, files: count(path.join(root, d.dir)) }));
  return { staging_dir: path.relative(root, stg), pending: pendingCount(root, matter), dirs };
}

// ---------------------------------------------------------------- 分类公共中转站（用户 2026-11-08 定）
// 每类项目文件夹下一个公共中转站（12_诉讼中转站 / 12_顾问中转站 …，2026-11-25 前叫 12_文件中转站）：收料不挂在单个项目下；
// 建议先按文件名猜项目（项目名/客户/案号/对方），再按该项目的规则猜去向目录，律师逐件确认。

export function sharedStagingDir(category) {
  return sharedStagingDirOf(category);
}

/** 文件名 → 最像的项目（得分≥4 才建议，宁缺勿滥）。 */
function projectMatch(name, projects) {
  const n = String(name || '');
  let best = null;
  let bestScore = 0;
  let tie = false;
  for (const p of projects) {
    let score = 0;
    for (const f of [p.folder, p.name, p.client, p.case_number, ...(p.opponents || [])].filter((x) => x && String(x).length >= 3)) {
      if (n.includes(String(f))) { score += 6; break; }
    }
    if (!score) {
      for (const w of String(p.name).split(/[：:，,、（）()\s]+/)) {
        if (w.length >= 2 && n.includes(w)) score += 2;
      }
    }
    if (score > bestScore) { best = p; bestScore = score; tie = false; }
    else if (score && score === bestScore) tie = true;
  }
  // 并列（如同一客户名下多个项目、文件名只含客户名）→ 不猜，交给律师选
  return bestScore >= 4 && !tie ? best : null;
}

/** 公共中转站待归集文件数。 */
export function sharedPending(category) {
  const stg = sharedStagingDir(category);
  if (!fs.existsSync(stg)) return 0;
  let n = 0;
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (!visible(e.name)) continue;
      if (e.isDirectory()) walk(path.join(d, e.name));
      else n++;
    }
  };
  try { walk(stg); } catch { /* */ }
  return n;
}

/** 扫描分类公共中转站：解压 → 树 → 项目+去向建议 → 重复标注。 */
export function sharedScan(category) {
  const cat = normCategory(category) || 'other';
  const stg = sharedStagingDir(cat);
  fs.mkdirSync(stg, { recursive: true });
  const projects = listProjects({ category: cat });
  const extracted = extractArchives(stg);
  const state = readState(stg);
  const collected = new Set(state.batches.flatMap((b) => (b.items || []).map((i) => i.sha256).filter(Boolean)));
  const cache = state.hash_cache;
  const inTree = {};
  const scanDir = (dir, relBase) => {
    const nodes = [];
    const entries = fs.readdirSync(dir, { withFileTypes: true }).filter((e) => visible(e.name))
      .sort((a, b) => (a.isFile() - b.isFile()) || a.name.localeCompare(b.name, 'zh'));
    for (const e of entries) {
      const p = path.join(dir, e.name);
      const rel = relBase ? `${relBase}/${e.name}` : e.name;
      if (e.isDirectory()) {
        const children = scanDir(p, rel);
        nodes.push({ rel, name: e.name, kind: 'dir', children, count: children.reduce((s, c) => s + (c.kind === 'file' ? 1 : c.count), 0), size: children.reduce((s, c) => s + (c.size || 0), 0) });
      } else if (e.isFile()) {
        const st = fs.statSync(p);
        const key = cache[rel];
        let digest;
        if (key && key.mtime === st.mtimeMs && key.size === st.size && key.sha256) digest = key.sha256;
        else { digest = sha256(p); cache[rel] = { sha256: digest, mtime: st.mtimeMs, size: st.size }; }
        inTree[digest] = (inTree[digest] || 0) + 1;
        const node = { rel, name: e.name, kind: 'file', size: st.size, mtime: new Date(st.mtimeMs).toISOString(), sha256: digest,
          archive: ARCHIVE_EXT.has(path.extname(e.name).toLowerCase()) };
        if (!node.archive) {
          const proj = projectMatch(e.name, projects);
          if (proj) {
            node.project = { id: proj.id, name: proj.name, folder: proj.folder };
            const s = suggestFor(proj.root, loadMatter(proj.root), e.name);
            if (s) Object.assign(node, s);
          }
        }
        nodes.push(node);
      }
    }
    return nodes;
  };
  const tree = scanDir(stg, '');
  markDups(tree, inTree, collected);
  const counts = { files: 0, dirs: 0, dups: 0, suggested: 0 };
  const count = (ns) => ns.forEach((n) => {
    if (n.kind === 'file') { counts.files++; if (n.dup) counts.dups++; if (n.suggest || n.project) counts.suggested++; }
    else { counts.dirs++; count(n.children); }
  });
  count(tree);
  withFileLock(stateFileOf(stg), () => {
    const s = readStateForWrite(stg);
    s.hash_cache = Object.fromEntries(Object.entries(cache).filter(([k]) => fs.existsSync(path.join(stg, k))));
    s.last_scan = { at: nowIso(), files: counts.files, dirs: counts.dirs, dups: counts.dups, extracted };
    writeState(stg, s);
  });
  const dests = projects.map((p) => {
    let dirs = [];
    let items = [];
    try { dirs = destDirs(p.root); items = destItems(p.root); } catch { /* 项目目录不可读时给空表 */ }
    // created_at 给面板把「刚建的项目」在去向列表置顶（0.4.37：新建项目后要能快速定位到它）
    return { project: { id: p.id, name: p.name, folder: p.folder, created_at: p.created_at || '' }, dirs, items };
  });
  return { staging_dir: stg, staging_name: path.basename(stg), category: cat, category_label: categoryLabel(cat),
    projects: projects.map((p) => ({ id: p.id, name: p.name, folder: p.folder })), tree, counts, extracted,
    batches: state.batches.slice(-10).reverse(), dests };
}

/** 公共中转站归集。items: [{rel, project（id 或案卷名）, dest（项目内相对去向）, new_name?, date_prefix?}] */
export function sharedCollect(category, items, { by = 'lawyer' } = {}) {
  const cat = normCategory(category) || 'other';
  const stg = sharedStagingDir(cat);
  const projects = listProjects({ category: cat });
  const byId = new Map(projects.map((p) => [p.id, p]));
  const byFolder = new Map(projects.map((p) => [p.folder, p]));
  if (!Array.isArray(items) || !items.length) throw new UserError('没有要归集的条目');
  const state = readState(stg);
  const batch = { id: `B${yymmdd()}-${crypto.randomBytes(2).toString('hex')}`, at: nowIso(), by, items: [] };
  const errors = [];
  for (const it of items) {
    const rel = String(it?.rel || '').trim();
    try {
      const proj = byId.get(it.project) || byFolder.get(it.project);
      if (!proj) throw new UserError(`找不到目标项目：${it.project}`);
      const src = safeRel(stg, rel);
      if (!src || !fs.existsSync(src) || src === path.resolve(stg)) throw new UserError(`不在中转站：${rel}`);
      const { target, dest } = validateDest(proj.root, stg, resolveDest(proj.root, null, src, it.dest));
      let newName = cleanName(it.new_name || '');
      const isDir = fs.statSync(src).isDirectory();
      const made = fs.mkdirSync(target, { recursive: true }); // 返回本次新建的最上一级目录（已存在则 undefined）
      let final;
      if (isDir) final = newName || path.basename(src);
      else {
        const ext = path.extname(src);
        if (newName && !newName.toLowerCase().endsWith(ext.toLowerCase())) newName += ext;
        final = (it.date_prefix ? `${yymmdd()}_` : '') + (newName || path.basename(src));
      }
      const destPath = uniq(path.join(target, final));
      const digest = isDir ? null : (state.hash_cache[rel]?.sha256 || sha256(src));
      moveSync(src, destPath);
      batch.items.push({
        rel, kind: isDir ? 'dir' : 'file', orig_name: path.basename(src), new_name: path.basename(destPath), dest,
        project: proj.folder, project_root: proj.root,
        created: relCreated(proj.root, made),
        return_to: path.relative(stg, path.dirname(src)).split(path.sep).join('/'), sha256: digest,
      });
    } catch (e) {
      errors.push({ rel, error: e instanceof UserError ? e.message : moveErrText(e).slice(0, 160) });
    }
  }
  if (batch.items.length) {
    pruneEmptyDirs(stg);
    withFileLock(stateFileOf(stg), () => {
      const s = readStateForWrite(stg);
      s.batches.push(batch);
      s.batches = s.batches.slice(-MAX_BATCHES);
      writeState(stg, s);
    });
  }
  return { batch: batch.items.length ? batch.id : null, moved: batch.items.length, items: batch.items, errors };
}

/** 撤销公共中转站的归集批次。部分失败时失败项留账可重试（同 undo，审计 A5）。 */
export function sharedUndo(category, batchId) {
  const cat = normCategory(category) || 'other';
  const stg = sharedStagingDir(cat);
  const state = readState(stg);
  const batch = batchId ? state.batches.find((b) => b.id === batchId) : state.batches[state.batches.length - 1];
  if (!batch) throw new UserError(batchId ? `找不到批次 ${batchId}` : '没有可撤销的归集批次');
  const errors = [];
  const failed = [];
  const touched = new Set();
  let restored = 0;
  for (const it of [...batch.items].reverse()) {
    try {
      const cur = path.join(it.project_root, it.dest, it.new_name);
      if (!fs.existsSync(cur)) throw new UserError(`文件已不在原位：${it.new_name}`);
      const back = path.join(stg, it.return_to || '');
      fs.mkdirSync(back, { recursive: true });
      moveSync(cur, uniq(path.join(back, it.orig_name)));
      if (it.created) touched.add(JSON.stringify([it.project_root, it.dest, it.created]));
      restored++;
    } catch (e) {
      errors.push({ rel: it.rel, error: String(e?.message || e).slice(0, 160) });
      failed.push(it);
    }
  }
  for (const key of touched) removeCreated(...JSON.parse(key));
  withFileLock(stateFileOf(stg), () => {
    const s = readStateForWrite(stg);
    const b = s.batches.find((x) => x.id === batch.id);
    if (!b) { /* 并发下批次已被移除：接受 */ }
    else if (!failed.length) s.batches = s.batches.filter((x) => x.id !== batch.id);
    else b.items = failed;
    writeState(stg, s);
  });
  return { batch: batch.id, restored, errors, ...(failed.length ? { retry_hint: `批次 ${batch.id} 保留了 ${failed.length} 个失败项，处理后可再次撤销` } : {}) };
}

/** 公共中转站内移入 _回收站/。 */
export function sharedTrash(category, rels) {
  const cat = normCategory(category) || 'other';
  const stg = sharedStagingDir(cat);
  const moved = [];
  const errors = [];
  for (const rel of rels || []) {
    try {
      const src = safeRel(stg, rel);
      if (!src || !fs.existsSync(src) || src === path.resolve(stg)) throw new UserError(`不在中转站：${rel}`);
      const dst = path.join(stg, TRASH_DIR, rel);
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      moveSync(src, uniq(dst));
      moved.push(rel);
    } catch (e) {
      errors.push({ rel, error: String(e?.message || e).slice(0, 160) });
    }
  }
  if (moved.length) pruneEmptyDirs(stg);
  return { moved, errors };
}
