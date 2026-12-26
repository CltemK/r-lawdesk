// 技能冲突检查：本工作台不自带技能，直接用 ZCode 里装的技能。这里扫描 ZCode 能发现的技能，
// 找出与工作台约定冲突的地方（目录预设、收料方式、目录命名、命令重名），给出文件与行号，由用户去改技能。
//
// ZCode 技能发现位置（zcode-guide · diagnosing-skills）：~/.zcode/skills、~/.agents/skills、
// 工作区 .zcode/skills 与 .agents/skills（从工作目录逐级向上）、已装插件的 skills/。
// 命令：~/.zcode/commands、~/.agents/commands（用户级同名命令会盖住插件命令）。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { PRESETS, STAGING_DIR } from './presets.mjs';
import { getConfig, readJson } from './store.mjs';
import { findBin, ocrTools, readOcrUsage, resolveOcrOrder } from './ocr.mjs';
import { BUNDLED_DEPS, BUNDLED_SKILLS, bundledSkills, isBundledDir, setBundledDisabled, syncBundledOverrides } from './skill-overrides.mjs';

const MAX_FILE = 400 * 1024;
const OUR_COMMANDS = ['lawdesk', 'new-matter', 'intake'];

function homeRoots() {
  const homes = [os.homedir()];
  if (process.env.ZCODE_DATA_BASE_DIR) homes.push(process.env.ZCODE_DATA_BASE_DIR);
  return [...new Set(homes)];
}

function skillRoots(libraryRoot) {
  const roots = [];
  for (const h of homeRoots()) {
    roots.push({ dir: path.join(h, '.zcode', 'skills'), scope: '用户' });
    roots.push({ dir: path.join(h, '.agents', 'skills'), scope: '用户' });
    // 已装插件：~/.zcode/cli/plugins/cache/<市场>/<插件>/<版本>/skills
    const cache = path.join(h, '.zcode', 'cli', 'plugins', 'cache');
    for (const m of safeDirs(cache)) for (const p of safeDirs(m)) for (const v of safeDirs(p)) {
      if (path.basename(p) === 'r-lawdesk') continue;
      roots.push({ dir: path.join(v, 'skills'), scope: `插件 ${path.basename(p)}` });
    }
  }
  // 内置（seed）插件：<ZCode 安装>/resources/glm/packages/*/skills
  const exe = process.env.LAWDESK_ZCODE_PATH;
  if (exe) {
    for (const base of [path.join(path.dirname(exe), 'resources', 'glm', 'packages'), path.join(path.dirname(exe), '..', 'Resources', 'glm', 'packages')]) {
      for (const p of safeDirs(base)) if (path.basename(p) !== 'r-lawdesk') roots.push({ dir: path.join(p, 'skills'), scope: `内置插件 ${path.basename(p)}` });
    }
  }
  if (libraryRoot) {
    let d = path.resolve(libraryRoot);
    for (let i = 0; i < 6; i++) {
      roots.push({ dir: path.join(d, '.zcode', 'skills'), scope: '工作区' });
      roots.push({ dir: path.join(d, '.agents', 'skills'), scope: '工作区' });
      const up = path.dirname(d);
      if (up === d) break;
      d = up;
    }
  }
  return roots;
}

function safeDirs(d) {
  try {
    return fs.readdirSync(d, { withFileTypes: true }).filter((e) => e.isDirectory() && !e.name.startsWith('.')).map((e) => path.join(d, e.name));
  } catch {
    return [];
  }
}

function readText(f) {
  try {
    const st = fs.statSync(f);
    if (!st.isFile() || st.size > MAX_FILE) return '';
    return fs.readFileSync(f, 'utf8');
  } catch {
    return '';
  }
}

function frontmatterName(text, fallback) {
  const m = text.match(/^---\s*\r?\n([\s\S]*?)\r?\n---/);
  const n = m && m[1].match(/^name:\s*(.+)$/m);
  return n ? n[1].trim().replace(/^["']|["']$/g, '') : fallback;
}

/** frontmatter 的 description（支持单行与 > / | 折叠块），压成一行、截 160 字。 */
function frontmatterDesc(text) {
  const m = text.match(/^---\s*\r?\n([\s\S]*?)\r?\n---/);
  if (!m) return '';
  const lines = m[1].split(/\r?\n/);
  const i = lines.findIndex((l) => /^description:/.test(l));
  if (i < 0) return '';
  let v = lines[i].replace(/^description:\s*/, '').trim();
  if (!v || v === '>' || v === '|' || v === '>-' || v === '|-') {
    const more = [];
    for (let j = i + 1; j < lines.length && /^\s+\S/.test(lines[j]); j++) more.push(lines[j].trim());
    v = more.join(' ');
  }
  v = v.replace(/^["']|["']$/g, '').replace(/\s+/g, ' ').trim();
  return v.length > 160 ? `${v.slice(0, 158)}…` : v;
}

/** 技能目录下要看的文件：SKILL.md + references/*.md + assets/presets/*.json。 */
function skillFiles(dir) {
  const out = [path.join(dir, 'SKILL.md')];
  for (const sub of ['references', 'reference', 'docs']) {
    for (const e of (() => { try { return fs.readdirSync(path.join(dir, sub)); } catch { return []; } })()) {
      if (e.endsWith('.md')) out.push(path.join(dir, sub, e));
    }
  }
  return out.filter((f) => fs.existsSync(f));
}

function findSkills(libraryRoot) {
  const seen = new Set();
  const skills = [];
  for (const { dir, scope } of skillRoots(libraryRoot)) {
    for (const s of safeDirs(dir)) {
      const md = path.join(s, 'SKILL.md');
      if (!fs.existsSync(md)) continue;
      const real = (() => { try { return fs.realpathSync(s); } catch { return s; } })();
      if (seen.has(real)) continue;
      seen.add(real);
      const text = readText(md);
      skills.push({ name: frontmatterName(text, path.basename(s)), dir: s, scope, root: dir });
    }
  }
  return skills;
}

/** 在技能文本里找命中行（文件、行号、原文）。 */
function grepLines(files, re, limit = 5) {
  const hits = [];
  for (const f of files) {
    const lines = readText(f).split(/\r?\n/);
    for (let i = 0; i < lines.length && hits.length < limit; i++) {
      if (re.test(lines[i])) hits.push({ file: f, line: i + 1, text: lines[i].trim().slice(0, 160) });
    }
  }
  return hits;
}

// ---------------------------------------------------------------- 规则

const PRESET_IDS = { litigation: 'litigation', counsel: 'counsel', 'non-litigation': 'special' };

function checkCasebenchPresets(skill) {
  const issues = [];
  const dir = path.join(skill.dir, 'assets', 'presets');
  for (const [id, ours] of Object.entries(PRESET_IDS)) {
    const p = readJson(path.join(dir, `${id}.json`), null);
    if (!p || !Array.isArray(p.directories)) continue;
    const theirs = p.directories.map((d) => d.dir);
    const mine = PRESETS[ours].directories.map(([d]) => d);
    const missing = mine.filter((d) => !theirs.includes(d));
    const extra = theirs.filter((d) => !mine.includes(d));
    if (missing.length || extra.length) {
      issues.push({
        level: 'conflict',
        title: `目录预设不一致：${id}`,
        detail: `技能建档目录与工作台不同。技能多出：${extra.join('、') || '无'}；工作台多出：${missing.join('、') || '无'}。同一案件库里两边各建各的，目录会对不上。`,
        fix: `建议修改技能目录下的 assets/presets/${id}.json 以对齐工作台预设（工作台插件程序受只读保护，请勿直接修改工作台代码）。`,
        hits: [{ file: path.join(dir, `${id}.json`), line: 1, text: theirs.join(' / ') }],
      });
    }
  }
  return issues;
}

const RULES = [
  {
    id: 'auto-classify',
    applies: (s, text) => /matter\.json|案件目录|案卷/.test(text),
    re: /归类建目|自动归档|自动归类|一键整理|自动整理.*材料|按分类.*移动|(整理|归类).{0,8}(分发|归档)到/,
    level: 'conflict',
    title: '材料整理方式冲突：技能让 AI 自行归类',
    detail: `工作台约定新材料先进分类公共中转站（12_诉讼中转站 等；存量案件为 ${STAGING_DIR}），由律师逐件确认去向后移动（可整批撤销）；技能里有让 AI 自行归类、归档材料的说法，AI 可能绕过中转站直接挪文件。`,
    fix: '把技能里「整理/归类建目」改成：只列出建议去向，等用户在工作台确认；或注明“有 12_*中转站 的案件，由工作台归集”。',
  },
  {
    id: 'old-intake',
    applies: () => true,
    re: /12[ _-]+(📥\s*)?原始(案卷|材料)/,
    level: 'warn',
    title: '收料口名称不一致',
    detail: `技能仍以「原始案卷/原始材料」为收料口；工作台新案用 ${STAGING_DIR}（存量案件会回落识别旧名，不影响旧案）。`,
    fix: `把技能里的收料口改成 ${STAGING_DIR}，或在技能里注明两者都认。`,
  },
  {
    id: 'old-dir-naming',
    applies: (s, text) => /matter\.json|案件目录|new-case|建案/.test(text),
    re: /\b\d{2} - |[📅🤝📄🔍📤📎📝📥🏛📊📚⚙🎯]️?\s*\S*(委托|分析|研究|提供|证据|文书|提交|送达|笔录|报告|参考|转换)/u,
    level: 'warn',
    title: '目录命名口径不一致',
    detail: '技能里还有「NN - 名称」或带 emoji 的目录名；工作台与 lawdesk-casebench 0.4 起一律 NN_名称。',
    fix: '把技能里的目录名改成 NN_名称（如 01_委托材料），或删掉旧的 new-case 12 目录说明。',
  },
];

function checkOtherType(skill, libraryRoot) {
  if (!/casebench/i.test(skill.name)) return [];
  let n = 0;
  const walk = (d, depth) => {
    for (const s of safeDirs(d)) {
      if (path.basename(s).startsWith('_')) continue;
      const m = readJson(path.join(s, 'matter.json'), null);
      if (m?.matter) { if (m.matter.type === 'other') n++; continue; }
      if (depth < 3) walk(s, depth + 1);
    }
  };
  if (libraryRoot) walk(libraryRoot, 0);
  if (!n) return [];
  return [{
    level: 'info',
    title: `「其他」类项目不在技能的三种类型里（现有 ${n} 个）`,
    detail: 'lawdesk-casebench 只认 litigation / counsel / non-litigation。对「其他」类项目让 AI 用该技能建档、迁移（init/adopt/item）时会报未知类型；读写状态、笔记不受影响。',
    fix: '一般不用改。若希望技能也能处理，可在技能 assets/presets 下加一个 other.json。',
    hits: [],
  }];
}

function checkCommands() {
  const issues = [];
  for (const h of homeRoots()) {
    for (const d of [path.join(h, '.zcode', 'commands'), path.join(h, '.agents', 'commands')]) {
      for (const c of OUR_COMMANDS) {
        const f = path.join(d, `${c}.md`);
        if (fs.existsSync(f)) {
          issues.push({
            level: 'warn',
            title: `命令 /${c} 重名`,
            detail: `用户级命令 ${f} 会盖住工作台插件的 /${c}。`,
            fix: '给其中一个改名。',
            hits: [{ file: f, line: 1, text: '' }],
          });
        }
      }
    }
  }
  return issues;
}

// ---------------------------------------------------------------- 技能清单 / MinerU / MCP（设置页「技能」「MCP 服务」「文档识别」）

const LEGAL_RE = /法律|律师|律所|案件|案卷|诉讼|仲裁|合同|证据|判决|裁判|裁定|检索|尽调|合规|文书|起诉|答辩|法规|类案|执行|工商|企业信息|legal|lawyer|\blaw\b|contract|litigation|court|casebench/i;
const DOC_RE = /mineru|paddleocr|\bocr\b|pdf|docx|xlsx|pptx|word|excel|文档|扫描|表格|图表|可视化/i;
/** 用户可停用的技能根：只限用户级与工作区的 .zcode/skills、.agents/skills（其他插件的技能由各自插件管理，不动）。 */
const TOGGLE_SCOPES = new Set(['用户', '工作区']);
const disabledRootOf = (skillsRoot) => path.join(path.dirname(skillsRoot), 'skills-disabled');

function topicOf(name, desc) {
  const t = `${name} ${desc}`;
  if (LEGAL_RE.test(t)) return 'legal';
  if (DOC_RE.test(t)) return 'doc';
  return 'other';
}

/** 全部技能（含工作台自带、已停用的），供设置页列表：{name, desc, scope, dir, topic, bundled, disabled, togglable}。
 *  自带技能另带：skill_md（ZCode 停用用的路径）、required_by（停用后受影响的功能）、shadowed_by（接管了它的用户级/工作区同名技能）、
 *  custom（工作台复制出去的那份的记录）。进设置页顺手把停用状态与 ZCode 配置对齐（插件升级后路径变了要重新同步）。 */
export function skillInventory(libraryRoot) {
  const out = [];
  const push = (dir, scope, extra = {}) => {
    const text = readText(path.join(dir, 'SKILL.md'));
    if (!text) return;
    const name = frontmatterName(text, path.basename(dir));
    const desc = frontmatterDesc(text);
    out.push({ name, desc, scope, dir, topic: topicOf(name, desc), bundled: false, disabled: false, togglable: false, ...extra });
  };
  const cfg = getConfig();
  let disabled = cfg.bundled_skills_disabled || [];
  try {
    disabled = syncBundledOverrides().disabled; // 对不上（如刚升级完）就先对齐；失败不影响列清单
  } catch { /* 配置文件被占用等：按工作台记着的意图显示 */ }
  const custom = cfg.bundled_skills_custom || {};
  const discovered = findSkills(libraryRoot);
  const bundled = bundledSkills();
  for (const s of bundled) {
    const hard = BUNDLED_DEPS[s.name]?.hard === true;
    const forks = discovered.filter((x) => x.name === s.name);
    push(s.dir, '工作台自带', {
      bundled: true, skill_md: s.skillMd, disabled: disabled.includes(s.name), togglable: !hard, hard,
      required_by: BUNDLED_DEPS[s.name]?.features || [],
      shadowed_by: forks.map((f) => ({ dir: f.dir, scope: f.scope })),
      custom: custom[s.name] || null,
    });
  }
  const bundledNames = new Set(bundled.map((s) => s.name));
  for (const s of discovered) push(s.dir, s.scope, { togglable: TOGGLE_SCOPES.has(s.scope), ...(bundledNames.has(s.name) ? { shadows: s.name } : {}) });
  // 已停用（本工作台停用＝把技能目录挪到同级 skills-disabled/，ZCode 不再发现；启用再挪回）
  const seenRoots = new Set();
  for (const { dir, scope } of skillRoots(libraryRoot)) {
    if (!TOGGLE_SCOPES.has(scope)) continue;
    const off = disabledRootOf(dir);
    if (seenRoots.has(off)) continue;
    seenRoots.add(off);
    for (const s of safeDirs(off)) push(s, scope, { disabled: true, togglable: true, enable_to: path.join(dir, path.basename(s)) });
  }
  return out;
}

/** 停用 / 启用一个技能（可逆）。用户级与工作区技能：目录在 skills ↔ skills-disabled 之间平移；
 *  工作台自带技能：插件目录只读、升级还会被覆盖，不动目录——记下意图并同步到 ZCode 的技能开关（skill-overrides.mjs）。 */
export function toggleSkill(dir, enable) {
  if (isBundledDir(dir)) {
    const r = setBundledDisabled(path.basename(path.resolve(dir)), !enable);
    return { bundled: true, name: r.name, from: dir, to: dir, enabled: !!enable, applied: r.applied, config_file: r.file };
  }
  const { library_root: libraryRoot } = getConfig();
  const target = path.resolve(String(dir || ''));
  const roots = skillRoots(libraryRoot).filter((r) => TOGGLE_SCOPES.has(r.scope));
  const inRoot = (root) => path.dirname(target) === path.resolve(root);
  let from;
  let to;
  if (enable) {
    const r = roots.find((x) => inRoot(disabledRootOf(x.dir)));
    if (!r) throw new Error('这个技能不在可启用的位置（只管理用户级与工作区技能）');
    from = target;
    to = path.join(r.dir, path.basename(target));
  } else {
    const r = roots.find((x) => inRoot(x.dir));
    if (!r) throw new Error('只能停用用户级或工作区技能；其他插件带的技能请到 ZCode 插件管理里处理');
    from = target;
    to = path.join(disabledRootOf(r.dir), path.basename(target));
  }
  if (!fs.existsSync(path.join(from, 'SKILL.md'))) throw new Error(`找不到技能：${from}`);
  if (fs.existsSync(to)) throw new Error(`目标位置已有同名目录：${to}`);
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.renameSync(from, to);
  cache = { at: 0, key: '', data: null };
  return { from, to, enabled: !!enable };
}

/** 某个技能现在 AI 能不能用（后台开工前检查用）：用户级/工作区有一份同名的就算能（同名技能用户级优先，接管自带版本）；
 *  否则看自带的那份有没有被停用。返回 {ok, via: user|bundled|disabled|missing, dir}。 */
export function skillUsable(name, libraryRoot = getConfig().library_root) {
  const fork = findSkills(libraryRoot).find((s) => s.name === name) || null;
  if (fork) return { ok: true, via: 'user', dir: fork.dir };
  const bundled = bundledSkills().find((s) => s.name === name) || null;
  if (bundled && !(getConfig().bundled_skills_disabled || []).includes(name)) return { ok: true, via: 'bundled', dir: bundled.dir };
  return { ok: false, via: bundled ? 'disabled' : 'missing', dir: '' };
}

/** PATH 上找可执行文件（不起子进程）；另补几处常见的全局安装目录（ZCode 拉起的进程 PATH 可能比终端短）。 */
function which(bin) {
  const exts = process.platform === 'win32' ? ['.exe', '.cmd', '.bat', ''] : [''];
  const extra = process.platform === 'win32'
    ? [process.env.APPDATA && path.join(process.env.APPDATA, 'npm'), process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs', 'Python'), path.join(os.homedir(), '.local', 'bin')]
    : [path.join(os.homedir(), '.npm-global', 'bin'), path.join(os.homedir(), '.local', 'bin'), '/usr/local/bin', '/opt/homebrew/bin'];
  const dirs = [...String(process.env.PATH || '').split(path.delimiter), ...extra].filter(Boolean);
  for (const d of dirs) {
    for (const e of exts) {
      const f = path.join(d, bin + e);
      try { if (fs.statSync(f).isFile()) return f; } catch { /* 下一个 */ }
    }
  }
  return '';
}

/** MinerU 就绪情况（保留旧字段兼容）：技能、云端客户端 mineru-open-api、本机解析 mineru、云端 token。 */
export function mineruStatus(skills) {
  const skill = (skills || []).find((s) => /mineru/i.test(s.name) && !s.disabled) || null;
  const cli = which('mineru-open-api');
  const local = which('mineru');
  const token = !!process.env.MINERU_TOKEN || fs.existsSync(path.join(os.homedir(), '.mineru', 'config.yaml'));
  const level = local ? 'local' : (skill && cli) ? 'cloud' : (skill || cli) ? 'partial' : 'none';
  return {
    level, ready: level === 'local' || level === 'cloud',
    skill: skill ? { name: skill.name, scope: skill.scope, dir: skill.dir } : null,
    cli, local, token,
  };
}

/** 三引擎 OCR 综合就绪快照（云端 PaddleOCR / 云端 MinerU / 本地 MinerU）。 */
export function ocrStatus(skills, mcpServers = null) {
  const cfg = getConfig();
  const mu = mineruStatus(skills);
  const t = ocrTools();
  const pad = cfg.ocr?.paddle || {};
  const usage = readOcrUsage();
  const order = resolveOcrOrder({ ...t, fallback: true });
  const effectiveOrder = resolveOcrOrder(t);
  const uvxBin = findBin('uvx');
  const srvs = Array.isArray(mcpServers) ? mcpServers : [];
  const paddleMcp = srvs.find((s) => /paddleocr/i.test(`${s.name} ${s.target}`) && !s.disabled)
    || srvs.find((s) => /paddleocr/i.test(`${s.name} ${s.target}`))
    || null;

  const cloudPaddleReady = !!(pad.token_set && t.cloud_allowed);
  const cloudMineruReady = !!(mu.cli && t.cloud_allowed);
  const localMineruReady = !!mu.local;

  const engines = {
    cloud_paddle: {
      id: 'cloud_paddle',
      label: '云端 PaddleOCR',
      kind: 'cloud',
      status: cloudPaddleReady ? 'ready' : pad.token_set ? 'needs_cloud_switch' : 'unconfigured',
      configured: !!pad.token_set,
      allowed: !!t.cloud_allowed,
      ready: cloudPaddleReady,
      endpoint: pad.endpoint,
      model: pad.model,
      token_set: !!pad.token_set,
      token_source: pad.token_source || '',
      token_hint: pad.token_hint || '',
      max_pages_per_doc: pad.max_pages_per_doc || 100,
      daily_limit: pad.daily_limit || 60000,
      today_pages: usage.cloud_paddle || 0,
      mcp: {
        uvx: !!uvxBin,
        uvx_bin: uvxBin,
        installed: !!(paddleMcp && !paddleMcp.disabled),
        server: paddleMcp ? { name: paddleMcp.name, scope: paddleMcp.scope, disabled: !!paddleMcp.disabled } : null,
      },
      reason: cloudPaddleReady
        ? `已就绪 · ${pad.model}（单文档 ≤ ${pad.max_pages_per_doc || 100} 页自动分片）`
        : pad.token_set
          ? '已保存令牌，开启「允许上传云端 OCR」即可启用'
          : '未配置飞桨星河社区 Access Token',
    },
    cloud_mineru: {
      id: 'cloud_mineru',
      label: '云端 MinerU',
      kind: 'cloud',
      status: cloudMineruReady ? 'ready' : mu.cli ? 'needs_cloud_switch' : mu.skill ? 'partial' : 'unconfigured',
      configured: !!mu.cli,
      allowed: !!t.cloud_allowed,
      ready: cloudMineruReady,
      skill: mu.skill,
      cli: mu.cli,
      token: mu.token,
      today_pages: usage.cloud_mineru || 0,
      reason: cloudMineruReady
        ? (mu.token ? '已就绪 · 已配置云端 Token' : '已就绪 · 免费额度（20 页 / 10 MB）')
        : mu.cli
          ? '已安装组件，开启「允许上传云端 OCR」即可启用'
          : mu.skill ? '已装技能，缺 mineru-open-api 命令行' : '未安装 mineru-open-api 命令行',
    },
    local_mineru: {
      id: 'local_mineru',
      label: '本地 MinerU',
      kind: 'local',
      status: localMineruReady ? 'ready' : 'unconfigured',
      configured: localMineruReady,
      allowed: true,
      ready: localMineruReady,
      bin: mu.local,
      today_pages: usage.local_mineru || 0,
      reason: localMineruReady ? '已就绪 · 本机离线解析，不上传文件' : '本机未安装 mineru CLI',
    },
  };

  const anyReady = effectiveOrder.some((id) => engines[id]?.ready);
  return {
    primary: order[0],
    primary_set: !!cfg.ocr?.primary_set,
    fallback: t.fallback !== false,
    order,
    cloud_allowed: !!t.cloud_allowed,
    ready: anyReady,
    active_engine: effectiveOrder.find((id) => engines[id]?.ready) || '',
    engines,
    usage,
  };
}

function mcpFiles(libraryRoot) {
  const files = [];
  for (const h of homeRoots()) {
    for (const rel of [
      ['.zcode', 'mcp.json'], ['.zcode', 'mcp_settings.json'], ['.zcode', 'settings.json'], ['.zcode', 'config.json'],
      ['.zcode', 'cli', 'mcp.json'], ['.zcode', 'cli', 'settings.json'], ['.zcode', 'cli', 'config.json'], ['.zcode', 'cli', '.claude.json'],
      ['.zcode.json'],
    ]) files.push({ file: path.join(h, ...rel), scope: '用户' });
    files.push({ file: path.join(h, '.gemini', 'antigravity', 'mcp_config.json'), scope: 'Antigravity' });
    const cache = path.join(h, '.zcode', 'cli', 'plugins', 'cache');
    for (const m of safeDirs(cache)) for (const p of safeDirs(m)) {
      // 同一插件可能缓存了多个版本：取最近修改的那个
      const vers = safeDirs(p).map((v) => { try { return [v, fs.statSync(v).mtimeMs]; } catch { return [v, 0]; } }).sort((a, b) => b[1] - a[1]);
      if (vers[0]) files.push({ file: path.join(vers[0][0], '.mcp.json'), scope: path.basename(p) === 'r-lawdesk' ? '工作台自带' : `插件 ${path.basename(p)}` });
    }
  }
  if (libraryRoot) files.push({ file: path.join(libraryRoot, '.mcp.json'), scope: '工作区' });
  return files;
}

/** 已配置的 MCP 服务（只读）：{name, scope, file, kind, target, topic, disabled}。不回传 env / headers（可能含密钥）。 */
export function mcpInventory(libraryRoot) {
  const seen = new Set();
  const out = [];
  const files = [];
  for (const { file, scope } of mcpFiles(libraryRoot)) {
    const j = readJson(file, null);
    if (!j || typeof j !== 'object') continue;
    const servers = j.mcpServers || j.mcp?.servers || j.mcp?.mcpServers || null;
    if (!servers || typeof servers !== 'object') continue;
    files.push({ file, scope });
    for (const [name, c] of Object.entries(servers)) {
      if (!c || typeof c !== 'object') continue;
      const key = `${scope}|${name}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const url = typeof c.url === 'string' ? c.url.replace(/[?#].*$/, '') : '';
      const cmd = [c.command, ...(Array.isArray(c.args) ? c.args : [])].filter((x) => typeof x === 'string').join(' ');
      const target = url || cmd;
      out.push({
        name, scope, file, kind: url ? (c.type || 'http') : (c.type || 'stdio'),
        target: target.length > 120 ? `${target.slice(0, 118)}…` : target,
        topic: topicOf(name, target) === 'other' && /riskbird|tianyancha|qcc|qichacha|alpha|pkulaw|wkinfo|wenshu|lawmcp|lawdesk/i.test(`${name} ${target}`) ? 'legal' : topicOf(name, target),
        disabled: c.disabled === true || c.enabled === false,
      });
    }
  }
  return { servers: out, files };
}

let cache = { at: 0, key: '', data: null };

/** 运行检查（结果缓存 60 秒；force 跳过缓存）。 */
export function runDoctor({ force = false } = {}) {
  const { library_root: libraryRoot } = getConfig();
  const key = libraryRoot || '';
  if (!force && cache.data && cache.key === key && Date.now() - cache.at < 60_000) return cache.data;
  const skills = findSkills(libraryRoot);
  const issues = [];
  for (const s of skills) {
    const files = skillFiles(s.dir);
    const text = files.map(readText).join('\n');
    const found = [];
    if (/casebench/i.test(s.name) || fs.existsSync(path.join(s.dir, 'assets', 'presets', 'litigation.json'))) {
      found.push(...checkCasebenchPresets(s));
    }
    for (const r of RULES) {
      if (!r.applies(s, text)) continue;
      const hits = grepLines(files, r.re);
      if (hits.length) found.push({ level: r.level, title: r.title, detail: r.detail, fix: r.fix, hits, rule: r.id });
    }
    found.push(...checkOtherType(s, libraryRoot));
    for (const f of found) issues.push({ skill: s.name, scope: s.scope, skill_dir: s.dir, ...f });
  }
  issues.push(...checkCommands().map((f) => ({ skill: '（命令）', scope: '用户', ...f })));
  const order = { conflict: 0, warn: 1, info: 2 };
  issues.sort((a, b) => order[a.level] - order[b.level]);
  const allSkills = [...skills, ...safeDirs(BUNDLED_SKILLS).map((d) => ({ name: path.basename(d), dir: d, scope: '工作台自带' }))];
  const mcpInv = mcpInventory(libraryRoot);
  const data = {
    checked_at: new Date().toISOString(),
    mineru: mineruStatus(allSkills),
    ocr: ocrStatus(allSkills, mcpInv.servers),
    skills: skills.map((s) => ({ name: s.name, scope: s.scope, dir: s.dir })),
    issues,
    counts: { conflict: issues.filter((i) => i.level === 'conflict').length, warn: issues.filter((i) => i.level === 'warn').length, info: issues.filter((i) => i.level === 'info').length },
  };
  cache = { at: Date.now(), key, data };
  return data;
}
