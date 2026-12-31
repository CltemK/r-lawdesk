// r-lawdesk · 工作流简报（L1/L2/L3 三档分级版）
// 目的：把「SKILL.md 全文 + workflow 全文 + registry + spec + style」约 40–55KB 的装配，
// 换成一次工具调用返回的 1–2KB：先定重量级（L1 极速 / L2 常规 / L3 重案），再给最小必要路径与规则。
// 只读技能目录、不写文件；找不到技能或匹配不到文书类型时给候选，不猜。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { UserError } from './store.mjs';

const SKILLS = {
  casebench: { dir: 'lawdesk-casebench', label: '案件管理', entry: 'python scripts/bench.py brief --case <案件根> --compact [--topic <事项>]' },
  material: { dir: 'lawdesk-material-prep', label: '材料预处理', entry: 'S档(≤5份清晰件)直读免转换；M/L档跑 scripts/inventory.py' },
  research: { dir: 'lawdesk-research-analysis', label: '法律检索与分析', entry: 'L1靶向直查免建目录；L2/L3用 scripts/ra_init.py --mode standard|heavy' },
  drafting: { dir: 'lawdesk-drafting', label: '文书生成', entry: '' },
};

const DRAFT_STEPS = [
  ['1', '01-madman.md', '搜集'],
  ['2', '02-architect.md', '架构'],
  ['3', '03-carpenter.md', '起草'],
  ['4', '04-judge.md', '把关'],
];
const STYLE = [
  ['00', '00-目标识别.md'],
  ['01', '01-对外沟通.md'],
  ['02', '02-公众号文章.md'],
  ['03', '03-去AI味守则.md'],
];
const CONTRACT_SPECS = new Set(['contract-drafting', 'agency-contract']);
const PUBLIC_SPECS = new Set(['wechat-article']);
const HEAVY_SPECS = new Set(['legal-opinion-vi', 'case-research-report', 'case-strategy', 'bond-bookbuilding-opinion']);
const LIGHT_SPECS = new Set(['filing-forms']);

// 任务关键词 → 技能（按 01→02→03→04 流程顺序）
const ROUTES = [
  ['casebench', ['案件', '建案', '接手', '续接', '状态', '笔记', '期限', '待办', '归档', '定稿', '工时', '卷宗', 'matter']],
  ['material', ['材料', '扫描', 'ocr', '转换', '抽取', '核对金额', '核数', '时间轴', '证据目录', '盘点', '页数']],
  ['research', ['咨询', '法条', '条文', '法规', '类案', '案例', '检索', '研判', '胜诉', '胜算', '站得住', '能不能起诉', '风险', '合规', '隐债', '债务', '效力', '解释', '代付', '注意事项']],
  ['drafting', ['起诉状', '答辩状', '代理词', '上诉状', '质证', '执行申请', '管辖权异议', '意见书', '律师函', '催告函', '催款函', '备忘录', '合同', '协议', '方案', '报告', '公众号', '回复', '微信', '邮件', '承诺', '声明', '起草']],
];

const LIGHT_HINTS = /(微信|邮件|短回复|日常咨询|简单问|咨询一下|回个微信|回个邮件|怎么回复|注意事项|口头咨询|帮我答复)/i;
const HEAVY_HINTS = /(尽调|尽职调查|重大诉讼|提交法院|国资报审|类案检索报告|法律意见书|应诉方案|处置方案|报审议案|簿记建档|全面核查|深度研判)/i;
const MATERIAL_HEAVY_HINTS = /(扫描件|ocr|批量|转换件|核对金额|核数|盘点)/i;

const TIER_GUIDE = {
  light: '【执行档位：L1 极速档（目标 2–5 分钟）】靶向核验 1–3 个变动/关键点，主会话直查直出；不建 RA/AA/工作底稿目录，不存原始 JSON，不写任务单与 v1~v3，不跑 style_guard 落盘日志；不触发交叉复核；收工仅 bench.py quick-note 记 1 条 qa 笔记（免改 _case_state.json、免 validate、免写 WORKLOG）。',
  standard: '【执行档位：L2 常规档（目标 10–20 分钟）】S 档材料直读，研判合为单份《研判底稿.md》（不存原始 JSON），文书合并构思与起草（≤3000 字主会话直出）；正式成果交付前须调用 cross_review(tier="L2") 由对向异构模型完成那 1 轮实质把关（替代同端自审，不叠加多轮复核），再跑 delivery_check(tier="L2") 交付闸门与 1 次出厂机检；收工只登记最终交付件与 1 条笔记 + 简短 WORKLOG（≤8 行）；仅诉讼传票/判决/裁定等法院文书期限可自动入日程，顾问/专项严禁自动登记期限。',
  heavy: '【执行档位：L3 重案/交付档】精简为最多 2 份研判核心文档（无原始响应 JSON；核心引用案例核对全文）；正式成果交付前须调用 cross_review(tier="L3") 由对向异构模型完成 1 轮深度隔离复核（不叠加同端套娃复核），阻断项改完复验通过后再跑 delivery_check(tier="L3") + 1 轮出厂机检；严禁在案件目录残留 _logs/、render_v* 与临时脚本；仅诉讼法院文书期限可自动入日程，顾问/专项严禁自动登记期限。',
};

function homeRoots(name) {
  const home = os.homedir();
  return [
    path.join(home, '.zcode', 'skills', name),
    path.join(home, '.agents', 'skills', name),
    path.join(home, '.skills-manager', 'skills', name),
  ];
}

function pluginRoot(name) {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'skills', name);
}

function pickRoot(name, explicit) {
  const roots = [];
  if (explicit) roots.push(path.resolve(String(explicit)));
  roots.push(...homeRoots(name), pluginRoot(name));
  for (const r of roots) {
    if (fs.existsSync(path.join(r, 'SKILL.md'))) return r;
  }
  throw new UserError(`找不到技能目录「${name}」。可在 skill_dir 里给出绝对路径，或先安装该技能。`);
}

function readText(file) {
  try { return fs.readFileSync(file, 'utf8'); } catch { return ''; }
}

function loadDraftRegistry(skillDir) {
  const root = pickRoot(SKILLS.drafting.dir, skillDir);
  const regFile = path.join(root, 'specs', '_registry.json');
  try {
    return { root, regFile, reg: JSON.parse(fs.readFileSync(regFile, 'utf8')) };
  } catch (e) {
    throw new UserError(`registry 读取失败：${regFile}（${e?.message || e}）`);
  }
}

/** 抽取二、三级标题作为清单（去掉序号前缀与加粗符号）。 */
function headings(file) {
  const out = [];
  for (const line of readText(file).split(/\r?\n/)) {
    const m = line.match(/^#{2,3}\s+(.+?)\s*$/);
    if (!m) continue;
    const t = m[1].replace(/\*\*/g, '').replace(/^[0-9]+[.、]\s*/, '').trim();
    if (t && !out.includes(t)) out.push(t);
  }
  return out;
}

function workflowFiles(root) {
  const dir = path.join(root, 'workflow');
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir)
    .filter((f) => /^\d+[-_].*\.md$/i.test(f))
    .sort()
    .map((f) => ({ name: f, path: path.join(dir, f), heads: headings(path.join(dir, f)).slice(0, 6) }));
}

/** 抽取 SKILL.md 里「纪律/总纲/禁止/全局规则」小节的条目，压成清单（不返回全文）。 */
function hardRules(root) {
  const text = readText(path.join(root, 'SKILL.md'));
  const out = [];
  let inSection = false;
  for (const line of text.split(/\r?\n/)) {
    const h = line.match(/^#{2,3}\s+(.+?)\s*$/);
    if (h) { inSection = /纪律|总纲|禁止|全局规则|硬规则/.test(h[1]); continue; }
    if (!inSection) continue;
    const b = line.match(/^(?:[-*]|\d+\.)\s+(.+)/);
    if (!b) continue;
    const t = b[1].replace(/\*\*/g, '').trim();
    out.push(t.length > 100 ? `${t.slice(0, 100)}…` : t);
  }
  return out.slice(0, 6);
}

function inferSkills(task) {
  const q = String(task || '').trim().toLowerCase();
  if (!q) return [];
  const hits = [];
  for (const [skill, words] of ROUTES) {
    const hit = words.filter((w) => q.includes(w.toLowerCase()));
    if (hit.length) hits.push({ skill, hit });
  }
  return hits;
}

function inferTier(args, matchedSpecId = null) {
  const explicit = String(args?.tier || '').trim().toLowerCase();
  if (['light', 'standard', 'heavy'].includes(explicit)) return explicit;
  const text = `${args?.task || ''} ${args?.document || ''}`.trim();
  if (matchedSpecId && HEAVY_SPECS.has(matchedSpecId)) return 'heavy';
  if (HEAVY_HINTS.test(text)) return 'heavy';
  if (matchedSpecId && LIGHT_SPECS.has(matchedSpecId)) return 'light';
  if (!matchedSpecId && !MATERIAL_HEAVY_HINTS.test(text) && LIGHT_HINTS.test(text)) return 'light';
  return 'standard';
}

function disambiguationHints(reg, query, matchedIds = []) {
  const list = Array.isArray(reg?.disambiguation) ? reg.disambiguation : [];
  if (!list.length) return [];
  const q = String(query || '').trim().toLowerCase();
  return list.filter((line) => {
    const l = String(line).toLowerCase();
    if (q && q.length >= 2 && l.includes(q)) return true;
    if (matchedIds.some((id) => l.includes(id.toLowerCase()))) return true;
    const head = line.match(/[“「"]([^”」"]+)[”」"]/);
    return !!(head && q && q.includes(head[1].toLowerCase()));
  });
}

function skillBrief(skill, args) {
  const meta = SKILLS[skill];
  const root = pickRoot(meta.dir, args.skill_dir);
  const wfs = workflowFiles(root);
  const lines = [`【${meta.label}】${meta.dir}`];
  lines.push(`技能入口：${path.join(root, 'SKILL.md')}（按需查，不整份读）`);
  if (meta.entry) lines.push(`入口命令：${meta.entry}`);
  for (const wf of wfs) {
    lines.push(`  ${wf.name}：${wf.path}`);
    if (wf.heads.length) lines.push(`     要点：${wf.heads.join(' / ')}`);
  }
  const rules = hardRules(root);
  if (rules.length) {
    lines.push('  硬规则：');
    for (const r of rules) lines.push(`   - ${r}`);
  }
  return { skill, root, workflows: wfs, text: lines.join('\n') };
}

function lightConsultationBrief(args) {
  const resRoot = pickRoot(SKILLS.research.dir, args.skill_dir);
  const drRoot = pickRoot(SKILLS.drafting.dir, args.skill_dir);
  const cbRoot = pickRoot(SKILLS.casebench.dir, args.skill_dir);
  const quickSpec = path.join(resRoot, 'specs', 'quick-answer.md');
  const chatStyle = path.join(drRoot, 'style', '01-对外沟通.md');
  const benchPy = path.join(cbRoot, 'scripts', 'bench.py');
  const lines = [
    TIER_GUIDE.light,
    `靶向核验规范（按需）：${quickSpec}`,
    `即时沟通文风（只看第五节 T1-C）：${chatStyle}`,
    `案件内极速开工/收工：python "${benchPy}" brief --case <案件根> --compact --topic <事项> ；收工仅 quick-note`,
    '无需加载完整四步/五步 workflow；仅在发现重大材料或改要正式 Word 意见书时升档为 L2/L3。',
  ];
  return {
    text: lines.join('\n'),
    data: {
      tier: 'light',
      skills: ['quick-answer', 'chat-reply'],
      paths: { quick_spec: quickSpec, chat_style: chatStyle, bench: benchPy },
    },
  };
}

function matchSpec(reg, q) {
  const query = String(q || '').trim();
  if (!query) throw new UserError('请给文书类型或触发词（document），如「律师函」「答辩状」「法律意见书」');
  const ql = query.toLowerCase();
  const hits = [];
  for (const [id, s] of Object.entries(reg.specs || {})) {
    const name = String(s.name || '');
    const nl = name.toLowerCase();
    const trigs = Array.isArray(s.triggers) ? s.triggers.map(String) : [];
    let score = 0;
    if (id.toLowerCase() === ql || nl === ql) {
      score = 100;
    } else if (trigs.some((t) => t.toLowerCase() === ql)) {
      score = 95;
    } else {
      const contained = trigs.filter((t) => t && t.length >= 2 && ql.includes(t.toLowerCase()));
      if (contained.length) {
        score = 70 + Math.min(20, Math.max(...contained.map((t) => t.length)));
      } else if (name.length >= 2 && ql.includes(nl)) {
        score = 70 + Math.min(20, name.length);
      } else if (query.length >= 2 && (trigs.some((t) => t.toLowerCase().includes(ql)) || nl.includes(ql))) {
        score = 50;
      }
    }
    if (score > 0) hits.push({ id, name, score, spec: s });
  }
  hits.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
  if (!hits.length) {
    const names = Object.entries(reg.specs || {}).map(([id, s]) => `${id}（${s.name}）`);
    const hints = disambiguationHints(reg, query);
    throw new UserError(
      `没有匹配「${query}」的文书类型。可选：${names.join('、')}` +
        (hints.length ? `\n消歧提示：${hints.join('；')}` : ''),
    );
  }
  const top = hits.filter((h) => h.score === hits[0].score);
  if (top.length > 1) {
    const hints = disambiguationHints(reg, query, top.map((h) => h.id));
    throw new UserError(
      `「${query}」可对应多份 Spec：${top.map((h) => `${h.id}（${h.name}）`).join('、')}。请指明是哪一份。` +
        (hints.length ? `\n消歧提示：${hints.join('；')}` : ''),
    );
  }
  return hits[0];
}

/** 从一句话任务中做高置信度文书识别（只认 query 包含完整触发词/名称，不猜短子串）。 */
function tryMatchSpecFromTask(reg, task) {
  const ql = String(task || '').trim().toLowerCase();
  if (!ql) return null;
  const hits = [];
  for (const [id, s] of Object.entries(reg.specs || {})) {
    const name = String(s.name || '');
    const trigs = Array.isArray(s.triggers) ? s.triggers.map(String) : [];
    const contained = trigs.filter((t) => t && t.length >= 2 && ql.includes(t.toLowerCase()));
    let score = 0;
    if (contained.length) score = 70 + Math.min(20, Math.max(...contained.map((t) => t.length)));
    else if (name.length >= 2 && ql.includes(name.toLowerCase())) score = 70 + Math.min(20, name.length);
    if (score > 0) hits.push({ id, name, score, spec: s });
  }
  if (!hits.length) return null;
  hits.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
  const top = hits.filter((h) => h.score === hits[0].score);
  if (top.length === 1) return { hit: top[0] };
  return { ambiguous: top, hints: disambiguationHints(reg, task, top.map((h) => h.id)) };
}

function draftingCandidates(root, reg, task = '') {
  const names = Object.entries(reg.specs || {}).map(([id, s]) => `${s.name}(${id})`);
  const hints = disambiguationHints(reg, task);
  const lines = [
    `【文书生成】${SKILLS.drafting.dir}（需先确定文书类型；若为微信/日常邮件短回复，直接走 L1 即时沟通档，无需选 Spec）`,
    `可选 Spec：${names.join('、')}`,
    '确定后调 workflow_brief(document="<名称或id>") 拿 Spec 与精简步骤。',
  ];
  if (hints.length) lines.push(`消歧提示：${hints.join('；')}`);
  return {
    text: lines.join('\n'),
    data: { skill: 'drafting', skill_root: root, need_document: true, specs: Object.keys(reg.specs || {}) },
  };
}

function styleTarget(specId) {
  if (CONTRACT_SPECS.has(specId)) return '合同类：不走文风 DNA，按该 Spec 的条款式文风';
  if (PUBLIC_SPECS.has(specId)) return 'T2 公众号文章（style/02）';
  return 'T1 对外沟通（style/01；按载体分诉讼 litigation / 商业常法 client / 即时沟通 chat 三档）';
}

function draftingBrief(args, preloaded = null) {
  const { root, regFile, reg } = preloaded || loadDraftRegistry(args.skill_dir);
  const hit = args._hit || matchSpec(reg, args.document);
  const tier = inferTier(args, hit.id);
  const stage = String(args.stage || 'all').trim();
  if (!['all', '0', '1', '2', '3', '4'].includes(stage)) {
    throw new UserError('stage 只能是 all / 0 / 1 / 2 / 3 / 4');
  }
  const specFile = path.join(root, 'specs', `${hit.id}.md`);
  const specHeads = headings(specFile);
  const steps = DRAFT_STEPS.map(([n, file, label]) => {
    const p = path.join(root, 'workflow', file);
    return { step: n, label, path: p, exists: fs.existsSync(p), heads: headings(p) };
  });
  const styles = STYLE.map(([n, file]) => ({ key: n, path: path.join(root, 'style', file), exists: fs.existsSync(path.join(root, 'style', file)) }));

  const lines = [];
  if (!args._omitTierHeader) lines.push(TIER_GUIDE[tier]);
  lines.push(`【文书生成】${hit.name}（spec: ${hit.id}）`);
  lines.push(`文风：${styleTarget(hit.id)}`);
  if (hit.spec?.renderer) lines.push(`渲染器：${hit.spec.renderer}${hit.spec.template ? `；模板：${hit.spec.template}` : ''}`);
  lines.push(`Spec：${specFile}`);
  if (specHeads.length) lines.push(`  Spec 小节：${specHeads.join(' / ')}`);
  const want = stage === 'all' ? (tier === 'light' ? ['3', '4'] : ['1', '2', '3', '4']) : [stage];
  for (const s of steps) {
    if (!want.includes(s.step)) continue;
    const short = s.heads.length ? s.heads.slice(0, 4).join(' / ') : '（文件缺失）';
    lines.push(`第${s.step}步 ${s.label}：${s.path}（${short}）`);
  }
  const styleFile = PUBLIC_SPECS.has(hit.id) ? styles[2] : styles[1];
  if (!CONTRACT_SPECS.has(hit.id)) lines.push(`文风包：${styleFile.path}`);
  lines.push(`定稿检核：${styles[3].path}（定稿前跑 1 次 style_guard.py，终端看结论不落 _logs/）`);
  const rules = hardRules(root);
  if (rules.length) {
    lines.push('硬规则：');
    for (const r of rules) lines.push(`  - ${r}`);
  }

  return {
    text: lines.join('\n'),
    data: {
      tier,
      skill: 'drafting',
      skill_root: root,
      spec_id: hit.id,
      spec_name: hit.name,
      style_target: styleTarget(hit.id),
      renderer: hit.spec?.renderer || null,
      template: hit.spec?.template || null,
      paths: {
        spec: specFile,
        registry: regFile,
        style: Object.fromEntries(styles.map((s) => [s.key, s.path])),
        workflow: Object.fromEntries(steps.map((s) => [s.step, s.path])),
      },
      checklists: { spec: specHeads, steps: Object.fromEntries(steps.map((s) => [s.step, s.heads])) },
    },
  };
}

/**
 * 返回 { text, data }：text 给模型看（短），data 给面板/调用方（结构化）。
 * 参数：document（文书类型）、task（自然语言任务，用于路由）、skill（指定技能）、stage、tier、skill_dir。
 */
export function workflowBrief(args = {}) {
  const data = { skills: [] };

  if (args.skill) {
    const key = String(args.skill).trim().toLowerCase();
    const map = { casebench: 'casebench', 'lawdesk-casebench': 'casebench', material: 'material', 'lawdesk-material-prep': 'material', research: 'research', 'lawdesk-research-analysis': 'research', drafting: 'drafting', 'lawdesk-drafting': 'drafting' };
    if (!map[key]) throw new UserError('skill 只能是 casebench / material / research / drafting（或对应 yc-* 目录名）');
    if (map[key] === 'drafting') {
      if (args.document) return draftingBrief(args);
      const loaded = loadDraftRegistry(args.skill_dir);
      if (args.task) {
        const m = tryMatchSpecFromTask(loaded.reg, args.task);
        if (m?.hit) return draftingBrief({ ...args, _hit: m.hit }, loaded);
      }
      return draftingCandidates(loaded.root, loaded.reg, args.task);
    }
    const b = skillBrief(map[key], args);
    const tier = inferTier(args);
    return { text: `${TIER_GUIDE[tier]}\n\n${b.text}`, data: { tier, skill: map[key], skill_root: b.root, paths: { skill: path.join(b.root, 'SKILL.md'), workflow: b.workflows.map((w) => w.path), references: path.join(b.root, 'references') } } };
  }

  if (args.document) return draftingBrief(args);

  const routes = inferSkills(args.task);
  if (!routes.length) {
    throw new UserError('请给 document（文书类型）或 task（一句话任务）或 skill（casebench/material/research/drafting）');
  }

  // 先探测是否命中了明确文书 Spec，用来辅助定级
  let loadedDraft = null;
  let matchedDraft = null;
  if (routes.some((r) => r.skill === 'drafting')) {
    loadedDraft = loadDraftRegistry(args.skill_dir);
    matchedDraft = tryMatchSpecFromTask(loadedDraft.reg, args.task);
  }
  const tier = inferTier(args, matchedDraft?.hit?.id || null);

  // L1 极速档：直接走极简短路径，不倾倒四步/五步重清单
  if (tier === 'light' && !matchedDraft?.hit) {
    return lightConsultationBrief(args);
  }

  data.tier = tier;
  const lines = [TIER_GUIDE[tier]];
  for (const r of routes) {
    if (r.skill === 'drafting') {
      const loaded = loadedDraft || loadDraftRegistry(args.skill_dir);
      const m = matchedDraft || tryMatchSpecFromTask(loaded.reg, args.task);
      if (m?.hit) {
        const db = draftingBrief({ ...args, _hit: m.hit, _omitTierHeader: true }, loaded);
        lines.push(db.text);
        data.skills.push(db.data);
      } else if (m?.ambiguous) {
        const amb = m.ambiguous.map((h) => `${h.name}(${h.id})`).join('、');
        lines.push(
          `【文书生成】任务命中多份 Spec：${amb}。请确定后调 workflow_brief(document="<id>")。` +
            (m.hints.length ? `\n消歧提示：${m.hints.join('；')}` : ''),
        );
        data.skills.push({ skill: 'drafting', need_document: true, candidates: m.ambiguous.map((h) => h.id) });
      } else {
        const c = draftingCandidates(loaded.root, loaded.reg, args.task);
        lines.push(c.text);
        data.skills.push(c.data);
      }
      continue;
    }
    const b = skillBrief(r.skill, args);
    lines.push(b.text);
    data.skills.push({ skill: r.skill, skill_root: b.root, workflows: b.workflows.map((w) => w.path) });
  }
  lines.push('上下文预算：不要通读 SKILL.md、specs/_registry.json、references/forbidden-expressions.md 或 legacy/；大材料与长文书（>3000 字）派子代理隔离执行；检索先定位再按条取原文（禁 JSON 海洋）；脚本输出只看尾部 20–30 行，中间稿看 diff 不整份回读。');
  return { text: lines.join('\n\n'), data };
}
