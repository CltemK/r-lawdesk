// 工作台自带技能的停用与自定义（2026-12-09，用户提出：自带的技能也该能停用或更改，除非停了工作台就报错用不了）。
//
// 停用走 ZCode 自己的技能开关：~/.zcode/cli/config.json 顶层 "skill" 里按「SKILL.md 绝对路径」记 {"enable": false}
// （ZCode 发现技能时拿路径及其真实路径比对停用表，命中就不加载——zcode-guide · diagnosing-skills 第 5 条；新开会话生效）。
// 插件装在带版本号的目录里（…/plugins/cache/<市场>/r-lawdesk/<版本>/skills/…），升级一次路径就变，停用项会悄悄失效。
// 所以「停用意图」存工作台自己的 config.json（bundled_skills_disabled），用到时再同步成当前安装路径下的覆盖项，
// 旧版本路径留下的覆盖项顺手清掉。
//
// 自定义＝把自带技能复制一份到 ~/.zcode/skills/<名>/：同名技能用户级优先于插件级，以后改这份就行，自带原件不动
// （插件目录受只读护栏保护，也不该改——升级会被覆盖）。「恢复自带」把这份挪进工作台数据目录留底，不直接删。
//
// 这里只动 ZCode 配置的 "skill" 一个键：其余内容（含 MCP 密钥）原样保留、不打印；写前留一份备份。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { HOME, UserError, getConfig, renameRetry, setConfig, withFileLock } from './store.mjs';

export const BUNDLED_SKILLS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'skills');

/** 自带技能与工作台功能的关系（设置页说明、功能入口检查用）。
 *  hard：工作台程序本身离不开它，停了就报错——不许停用。目前没有：建档、归集、期限、看板、材料转换都是插件自己的代码，
 *        回信自查与工作流简报按路径读技能文件，不受「停用」影响。
 *  features：停用后受影响的功能——只影响 AI 办案时有没有这套方法，不影响工作台运行。 */
export const BUNDLED_DEPS = {
  'lawdesk-casebench': { features: ['前置工作、邮件首轮初稿里 AI 接手案件、登记成果与笔记的方法（工作流简报的案件部分照常可用）'] },
  'lawdesk-material-prep': { features: ['前置工作里材料抽取与核数的方法（工作台的「材料索引」转换由程序完成，不受影响）'] },
  'lawdesk-research-analysis': { features: ['前置工作里的检索、核验与研判方法'] },
  'lawdesk-drafting': { features: ['起草文书的方法与模板；邮件首轮初稿（回信去 AI 味自查由工作台按路径跑脚本，不受影响）'] },
  'contract-review': { features: ['合同审查流程；合同审核类的邮件首轮初稿'] },
};

const normList = (v) => [...new Set((Array.isArray(v) ? v : []).map((x) => String(x || '').trim()).filter(Boolean))];
const keyOf = (p) => (process.platform === 'win32' ? String(p).toLowerCase() : String(p));

/** 自带技能目录清单 [{name, dir, skillMd}]。 */
export function bundledSkills() {
  const out = [];
  try {
    for (const e of fs.readdirSync(BUNDLED_SKILLS, { withFileTypes: true })) {
      if (!e.isDirectory() || e.name.startsWith('.')) continue;
      const dir = path.join(BUNDLED_SKILLS, e.name);
      if (!fs.existsSync(path.join(dir, 'SKILL.md'))) continue;
      out.push({ name: e.name, dir, skillMd: path.join(dir, 'SKILL.md') });
    }
  } catch { /* 没带技能目录 */ }
  return out;
}

/** 这个目录是不是工作台自带的技能（插件目录下 skills/ 之内）。 */
export function isBundledDir(dir) {
  const r = path.resolve(String(dir || ''));
  const b = path.resolve(BUNDLED_SKILLS);
  return r === b || r.startsWith(b + path.sep);
}

/** ZCode 用户配置（技能开关所在）。正常就是 ~/.zcode/cli/config.json；设了 ZCODE_DATA_BASE_DIR 时也认它下面那份，取存在的。 */
export function zcodeConfigFile() {
  const homes = [...new Set([os.homedir(), process.env.ZCODE_DATA_BASE_DIR].filter(Boolean))];
  const files = homes.map((h) => path.join(h, '.zcode', 'cli', 'config.json'));
  return files.find((f) => fs.existsSync(f)) || files[0];
}

function readConfigText(file) {
  let text = '';
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (e) {
    if (e.code !== 'ENOENT') throw new UserError(`读取 ZCode 配置失败（${e.code || e.message}），自带技能的停用状态没有同步`);
  }
  let cfg = {};
  if (text.trim()) {
    try {
      cfg = JSON.parse(text.replace(/^\uFEFF/, ''));
    } catch (e) {
      throw new UserError(`ZCode 配置文件不是合法 JSON（${file}：${e.message}）。为避免覆盖原有内容，本次没有改动它`);
    }
    if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) cfg = {};
  }
  return { cfg, text };
}

/** 缩进风格跟随原文件，尽量不改动其他行的排版。 */
const indentOf = (text) => (/\n\t+"/.test(text) ? '\t' : /\n {4}"/.test(text) ? 4 : 2);

function writeConfigText(file, cfg, prevText) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (prevText.trim()) {
    try { fs.writeFileSync(`${file}.bak-lawdesk`, prevText, 'utf8'); } catch { /* 备份失败不阻断 */ }
  }
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(cfg, null, indentOf(prevText))}\n`, 'utf8');
  try {
    renameRetry(tmp, file);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch { /* 清理残留临时文件 */ }
    throw e;
  }
}

/** 这条停用项是不是「某个版本/某种安装位置下的工作台自带技能」：路径里带 r-lawdesk，且以 skills/<自带技能名>/SKILL.md 结尾
 *  （正式装在 …/plugins/cache/<市场>/r-lawdesk/<版本>/skills/…，开发仓库在 r-lawdesk/skills/…，版本号与位置都会变）。 */
function bundledKeySkill(k, skills) {
  const norm = String(k).replace(/\\/g, '/');
  if (!/r-lawdesk/i.test(norm)) return null;
  const m = /\/skills\/([^/]+)\/SKILL\.md$/i.exec(norm);
  return m ? skills.find((s) => s.name.toLowerCase() === m[1].toLowerCase()) || null : null;
}

/**
 * 把「停用意图」与 ZCode 配置对齐：意图里停用的 → 当前安装路径下写 {"enable": false}；其余自带技能的停用项
 * （旧版本路径留下的、已重新启用的）从配置里清掉。意图为准——在工作台里点了启用，ZCode 配置里就必须真的去掉。
 *  唯一的例外是首次接管（bundled_skills_synced 还没记）：此前用户可能在 ZCode 自己的设置里关过自带技能，
 *  那些一次性导入成工作台的停用意图，免得升级后被悄悄打开。
 * 返回 { disabled:[名], applied:[SKILL.md 路径], removed, file, changed }。onlyCheck＝只算不写；file / config 可注入（自检用）。
 */
export function syncBundledOverrides({ onlyCheck = false, file = zcodeConfigFile(), config = null } = {}) {
  const skills = bundledSkills();
  const injected = config !== null; // 自检注入配置对象：不走锁、不回写工作台配置
  const cfgNow = config || getConfig();
  const firstTime = cfgNow.bundled_skills_synced !== true; // 自检注入的配置对象也认这个标记
  const disabled = new Set(normList(cfgNow.bundled_skills_disabled).filter((n) => skills.some((s) => s.name === n)));
  const run = () => {
    const { cfg, text } = readConfigText(file);
    const skill = cfg.skill && typeof cfg.skill === 'object' && !Array.isArray(cfg.skill) ? cfg.skill : {};
    const next = {};
    let removed = 0;
    for (const [k, v] of Object.entries(skill)) {
      const cur = bundledKeySkill(k, skills);
      if (!cur) { next[k] = v; continue; } // 不是自带技能的停用项：原样保留
      const off = !!v && typeof v === 'object' && v.enable === false;
      if (off && firstTime) disabled.add(cur.name); // 首次接管：ZCode 设置里关过的，认
      if (keyOf(k) === keyOf(cur.skillMd) && off && disabled.has(cur.name)) next[k] = v;
      else removed++;
    }
    const applied = [];
    for (const s of skills) {
      if (!disabled.has(s.name)) continue;
      applied.push(s.skillMd);
      next[s.skillMd] = { enable: false };
    }
    const same = Object.keys(next).length === Object.keys(skill).length && Object.entries(next).every(([k, v]) => JSON.stringify(skill[k]) === JSON.stringify(v));
    if (!onlyCheck && !same) {
      cfg.skill = next;
      writeConfigText(file, cfg, text);
    }
    return { changed: !same, removed, applied };
  };
  const r = injected ? run() : withFileLock(file, run);
  const list = skills.map((s) => s.name).filter((n) => disabled.has(n));
  // 意图与记的不一致（首次接管导入的、已不带的技能名）：记回工作台配置；首次接管完成后记一笔
  if (!onlyCheck && !injected) {
    const saved = normList(cfgNow.bundled_skills_disabled);
    if (firstTime || list.some((n) => !saved.includes(n)) || saved.some((n) => !list.includes(n) && skills.some((s) => s.name === n))) {
      setConfig({ bundled_skills_disabled: list, bundled_skills_synced: true });
    }
  }
  return { disabled: list, applied: r.applied, removed: r.removed, file, changed: r.changed };
}

/** 停用 / 启用一个自带技能：记意图并同步到 ZCode 配置。 */
export function setBundledDisabled(name, disabled) {
  const s = bundledSkills().find((x) => x.name === name);
  if (!s) throw new UserError(`没有自带技能「${name}」`);
  if (disabled && BUNDLED_DEPS[name]?.hard) throw new UserError(`「${name}」是工作台运行离不开的技能，停了工作台会出错，不能停用`);
  const cur = normList(getConfig().bundled_skills_disabled).filter((n) => n !== name);
  setConfig({ bundled_skills_disabled: disabled ? [...cur, name] : cur });
  const r = syncBundledOverrides();
  return { name, enabled: !disabled, ...r };
}

/** 用户级技能目录：自定义副本放这里（同名技能用户级优先，接管自带版本）。 */
export const userSkillDir = (name) => path.join(os.homedir(), '.zcode', 'skills', name);

/** 自定义：把自带技能整份复制到用户级。已有一份同名用户级技能时拒绝（那就是正在接管的版本，直接改它即可）。 */
export function customizeBundled(name, { version = '', dest = userSkillDir(name), srcRoot = BUNDLED_SKILLS } = {}) {
  const src = path.join(srcRoot, String(name || ''));
  if (!/^[a-z0-9][a-z0-9._-]*$/i.test(String(name || '')) || !fs.existsSync(path.join(src, 'SKILL.md'))) throw new UserError(`没有自带技能「${name}」`);
  if (fs.existsSync(dest)) throw new UserError(`已有一份用户级的「${name}」（${dest}）——同名技能以它为准，直接改那一份就行；想换回自带版本，先把它移出技能目录`);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.cpSync(src, dest, { recursive: true, filter: (p) => !/[\\/]__pycache__([\\/]|$)|[\\/]\.DS_Store$/.test(p) });
  setConfig({ bundled_skills_custom: { [name]: { dir: dest, at: new Date().toISOString(), from_version: version } } });
  return { name, dir: dest };
}

/** 恢复自带：把工作台复制出去的那份挪到 <HOME>/skill-backups/<名>-<时间>/ 留底，用户级一让开，自带版本重新生效。 */
export function restoreBundled(name, { backups = path.join(HOME, 'skill-backups') } = {}) {
  const rec = getConfig().bundled_skills_custom?.[name];
  const dir = rec?.dir || userSkillDir(name);
  // 只动工作台自己复制出去的那份：用户另外装的版本（没有记录）不碰
  if (!rec) throw new UserError(`「${name}」的用户级版本不是工作台复制的（${dir}），工作台不动它；想换回自带版本，自己把这个文件夹移出技能目录即可`);
  if (!fs.existsSync(path.join(dir, 'SKILL.md'))) {
    setConfig({ bundled_skills_custom: { [name]: null } });
    throw new UserError(`找不到「${name}」的用户级副本（${dir}），它可能已经被移走；记录已清掉，自带版本本就在生效`);
  }
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
  const to = path.join(backups, `${name}-${stamp}`);
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.renameSync(dir, to);
  setConfig({ bundled_skills_custom: { [name]: null } });
  return { name, from: dir, backup: to };
}
