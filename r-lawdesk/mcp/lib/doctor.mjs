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
  const m = text.match(/^---\s*\n([\s\S]*?)\n---/);
  const n = m && m[1].match(/^name:\s*(.+)$/m);
  return n ? n[1].trim().replace(/^["']|["']$/g, '') : fallback;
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
      skills.push({ name: frontmatterName(text, path.basename(s)), dir: s, scope });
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
        fix: `二选一：改技能 assets/presets/${id}.json，或告诉我把工作台预设改成和技能一致。`,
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
  const data = {
    checked_at: new Date().toISOString(),
    skills: skills.map((s) => ({ name: s.name, scope: s.scope, dir: s.dir })),
    issues,
    counts: { conflict: issues.filter((i) => i.level === 'conflict').length, warn: issues.filter((i) => i.level === 'warn').length, info: issues.filter((i) => i.level === 'info').length },
  };
  cache = { at: Date.now(), key, data };
  return data;
}
