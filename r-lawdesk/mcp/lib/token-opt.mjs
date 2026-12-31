// 省 Token 体检与一键优化（内化到工作台，兼容私有版与公开版）：
// 1. tokenAudit(libraryRoot)：扫描当前工具档位、高耗第三方 MCP、重复/冗余技能、工作纪律同步状态、legal-research 精确白名单状态。
// 2. syncBudgetRules(target)：将「省 Token 与上下文预算纪律」以成对标记块幂等写入 ~/.zcode/AGENTS.md 与/或 ~/.gemini/GEMINI.md（不覆盖用户原有内容，写前留备份）。
// 3. applyResearchWhitelist(action, libraryRoot)：按本机实际启用的法律/工商检索 MCP，一键生成或还原 ~/.zcode/agents/legal-research.md 精确工具白名单。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { mcpInventory, skillInventory } from './doctor.mjs';
import { HOME, UserError, getConfig, libraryToolProfile, nowIso, readJson, writeJsonAtomic } from './store.mjs';

export const RULES_BEGIN = '<!-- lawdesk:token-budget:begin -->';
export const RULES_END = '<!-- lawdesk:token-budget:end -->';
const AGENT_MANAGED_MARK = '<!-- lawdesk:managed:legal-research-whitelist -->';

const PROFILE_ESTIMATE = {
  minimal: { tools: 10, tokens: 2200, label: '省流（最省额度）' },
  standard: { tools: 16, tokens: 3800, label: '均衡（默认推荐）' },
  full: { tools: 40, tokens: 9900, label: '全量（一步直达）' },
};

/** 已知高耗或低频外部 MCP 提示表（仅作识别与提示，绝不静默篡改第三方插件）。 */
const HEAVY_MCP_HINTS = [
  { id: 'tianyancha', re: /tianyancha|天眼查/i, estTokens: 22000, note: '约 65 个工具（~22K tokens/请求），若已用风鸟或非高频工商核验，建议在插件管理中按需停用' },
  { id: 'presentations', re: /\bpresentations?\b/i, estTokens: 1800, note: '演示文稿类插件，日常办案低频使用时建议按需停用' },
  { id: 'spreadsheets', re: /\bspreadsheets?\b/i, estTokens: 1800, note: '电子表格类插件，日常办案低频使用时建议按需停用' },
  { id: 'amap', re: /amap|高德/i, estTokens: 1300, note: '地图查询插件，非高频使用时建议停用' },
];

/** 经过实测验证的法律/工商检索 MCP 精确工具名（ZCode tools 白名单为精确匹配，禁止通配符）。 */
const KNOWN_LEGAL_MCPS = [
  {
    id: 'alphalawyer',
    label: 'AlphaLawyer 法规案例检索',
    match: (s) => /alphalawyer|legal_provider/i.test(`${s.name} ${s.target}`),
    tools: (prefix) => [
      `${prefix}__search_laws`,
      `${prefix}__get_law_materials`,
      `${prefix}__search_cases`,
      `${prefix}__get_case_materials`,
      `${prefix}__download_case_document`,
      `${prefix}__get_legal_templates`,
      `${prefix}__get_retrieval_guide`,
    ],
  },
  {
    id: 'riskbird',
    label: '风鸟企业工商核验',
    match: (s) => /riskbird|风鸟/i.test(`${s.name} ${s.target}`),
    tools: (prefix) => [
      `${prefix}__riskbird_search_companies`,
      `${prefix}__riskbird_get_company_profile`,
      `${prefix}__riskbird_session_status`,
      `${prefix}__riskbird_open_login`,
      `${prefix}__riskbird_close_session`,
    ],
  },
];

const RESEARCH_BASE_TOOLS = ['Bash', 'Read', 'Write', 'Edit', 'Grep', 'Glob'];

function zcodeHome() {
  // 用户级全局指令 ~/.zcode/AGENTS.md、~/.zcode/cli/config.json 与 ~/.zcode/agents/ 始终在用户主目录下，
  // 不随 dataBaseDir 迁移；ZCode 给子进程（含本 MCP 服务）设的 ZCODE_DATA_BASE_DIR 指向数据目录，
  // 用它定位会写到不存在的路径（设置页「同步省 Token 纪律」从此在 ZCode 里永远写不到真正的全局文件）。
  // 与 Antigravity 侧 LAWDESK_AG_HOME 对称：显式覆盖 > 用户主目录。
  return process.env.LAWDESK_ZCODE_HOME || os.homedir();
}

function ruleTargets() {
  const zh = zcodeHome();
  const ah = process.env.LAWDESK_AG_HOME || os.homedir();
  return {
    zcode: {
      id: 'zcode',
      label: 'ZCode（AGENTS.md）',
      dir: path.join(zh, '.zcode'),
      file: path.join(zh, '.zcode', 'AGENTS.md'),
    },
    antigravity: {
      id: 'antigravity',
      label: 'Antigravity（GEMINI.md）',
      dir: path.join(ah, '.gemini'),
      file: path.join(ah, '.gemini', 'GEMINI.md'),
    },
  };
}

function readTextSafe(file) {
  try { return fs.readFileSync(file, 'utf8'); } catch { return ''; }
}

/** 推荐的「省 Token 与上下文预算工作纪律」通用区块（中性脱敏，兼容公开版）。 */
export function budgetRulesBlock() {
  return [
    RULES_BEGIN,
    '## 律所工作台 · 省 Token 与上下文预算纪律',
    '',
    '1. **先定档再动手（L1 / L2 / L3）**：日常短咨询与 ≤3 份短件走 L1 极速档（主会话靶向直查直出，不建底稿/RA 目录、不存原始 JSON、不写 `WORKLOG.md`）；常规起草走 L2（研判合为单份《研判底稿.md》，≤3000 字主会话直出）；重大复杂案件走 L3（最多 2 份研判文档、最多 1 轮实质把关 + 1 轮出厂机检，不套娃复核）。',
    '2. **技能按需装配**：办案起草、材料整理、检索研判前优先调用 `workflow_brief` 获取最小路径与硬规则，禁止整份通读 `SKILL.md`、`specs/_registry.json`、`references/forbidden-expressions.md` 或 `legacy/`。',
    '3. **大材料与重活隔离**：大文档（>30 页）、批量材料与长文书（>3000 字）交由专项子代理（`draft-writer` / `legal-research` / `doc-gen`）在隔离上下文中处理；新进材料优先使用工作台「材料索引」自动扫描转换，减少对话内重复读原件。',
    '4. **检索精准取数**：法规先定位再按条号点名取原文（禁整部或大区间拉取）；案例先看列表再取核心件裁判理由/全文；单次返回超过 8 KB 先摘清单、原文落 `_检索原文/`，禁止落盘几十个原始 JSON 文件。',
    '5. **防上下文膨胀**：同一文件尽量只读一次；命令行与脚本输出只回看尾部 20–30 行；中间稿看 diff 不整份回读；`WORKLOG.md` 单条限 ≤8 行 / ≤250 字（超过 50 条用 `worklog_archive.py` 归档）；临时预览图与解包统一走系统 `%TEMP%`。',
    '6. **L2/L3 异构交叉复核**：凡 L2、L3 级任务输出正式交付成果，交付前调用 `cross_review(files, tier)` 交由工作台「设置 → 交叉复核」指定的对向引擎/异构模型做 1 轮只读实质把关（替代同端隔离审查，不叠加套娃），再调 `delivery_check(files, tier)` 过硬闸门；对向不可用时如实报告，绝不静默跳过。',
    RULES_END,
  ].join('\n');
}

function mcpToolPrefix(server) {
  // ZCode MCP 工具名前缀规则：用户级 mcp__<serverName>，插件级 mcp__plugin_<plugin>_<serverName>
  const name = String(server.name || '').trim();
  const m = String(server.scope || '').match(/^插件\s+(.+)$/);
  if (m) return `mcp__plugin_${m[1].trim()}_${name}`;
  return `mcp__${name}`;
}

function detectLegalMcps(servers) {
  const active = (servers || []).filter((s) => !s.disabled);
  const detected = [];
  const seen = new Set();
  for (const spec of KNOWN_LEGAL_MCPS) {
    const hit = active.find((s) => spec.match(s));
    if (!hit || seen.has(spec.id)) continue;
    seen.add(spec.id);
    const prefix = mcpToolPrefix(hit);
    detected.push({
      id: spec.id,
      label: spec.label,
      server_name: hit.name,
      scope: hit.scope,
      prefix,
      tools: spec.tools(prefix),
    });
  }
  return detected;
}

function researchAgentFile() {
  return path.join(zcodeHome(), '.zcode', 'agents', 'legal-research.md');
}

function researchMetaFile() {
  return path.join(HOME, 'agent-backups', 'legal-research.meta.json');
}

function inspectResearchAgent(detectedMcps) {
  const file = researchAgentFile();
  const exists = fs.existsSync(file);
  const text = exists ? readTextSafe(file) : '';
  const fm = text.match(/^---\s*\r?\n([\s\S]*?)\r?\n---/);
  const hasTools = !!(fm && /^tools\s*:/m.test(fm[1]));
  const managed = text.includes(AGENT_MANAGED_MARK);
  const meta = readJson(researchMetaFile(), null);
  const candidateTools = [...RESEARCH_BASE_TOOLS, ...detectedMcps.flatMap((m) => m.tools)];
  return {
    file,
    exists,
    has_tools: hasTools,
    managed_by_lawdesk: managed,
    can_generate: detectedMcps.length > 0,
    detected_mcps: detectedMcps.map((m) => ({ id: m.id, label: m.label, server_name: m.server_name, tool_count: m.tools.length })),
    candidate_tool_count: candidateTools.length,
    backup: meta?.backup && fs.existsSync(meta.backup) ? meta.backup : '',
  };
}

/** 全量省 Token 体检（只读）。 */
export function tokenAudit(libraryRoot = getConfig().library_root || '') {
  const prof = libraryToolProfile(libraryRoot) || 'standard';
  const profMeta = PROFILE_ESTIMATE[prof] || PROFILE_ESTIMATE.standard;
  const mcpData = mcpInventory(libraryRoot);
  const activeMcps = (mcpData.servers || []).filter((s) => !s.disabled);

  const heavyMcps = [];
  for (const s of activeMcps) {
    const h = HEAVY_MCP_HINTS.find((x) => x.re.test(`${s.name} ${s.scope} ${s.target}`));
    if (h) heavyMcps.push({ name: s.name, scope: s.scope, est_tokens: h.estTokens, note: h.note });
  }

  const legalMcps = detectLegalMcps(activeMcps);
  const skills = skillInventory(libraryRoot);
  const enabledSkills = skills.filter((s) => !s.disabled);
  const otherSkills = enabledSkills.filter((s) => s.topic === 'other');
  const shadowedSkills = enabledSkills.filter((s) => Array.isArray(s.shadowed_by) && s.shadowed_by.length > 0);

  const targets = ruleTargets();
  const rulesStatus = {};
  for (const [k, t] of Object.entries(targets)) {
    const dirExists = fs.existsSync(t.dir);
    const fileExists = fs.existsSync(t.file);
    const content = fileExists ? readTextSafe(t.file) : '';
    rulesStatus[k] = {
      id: k,
      label: t.label,
      dir_exists: dirExists,
      file_exists: fileExists,
      file: t.file,
      synced: content.includes(RULES_BEGIN) && content.includes(RULES_END),
    };
  }

  const research = inspectResearchAgent(legalMcps);

  const suggestions = [];
  if (prof === 'full') suggestions.push({ id: 'profile', level: 'warn', text: '当前对话工具档位为「全量」，建议切到「均衡」或「省流」可省 62%–87% 工作台工具开销' });
  for (const h of heavyMcps) suggestions.push({ id: `mcp-${h.name}`, level: 'warn', text: `检测到高耗插件「${h.name}」（约 ${Math.round(h.est_tokens / 1000)}K tokens/请求）：${h.note}` });
  if (!rulesStatus.zcode.synced && rulesStatus.zcode.dir_exists) suggestions.push({ id: 'rules-zcode', level: 'info', text: 'ZCode 全局规则（AGENTS.md）尚未同步工作台省 Token 纪律' });
  if (!rulesStatus.antigravity.synced && rulesStatus.antigravity.dir_exists) suggestions.push({ id: 'rules-ag', level: 'info', text: 'Antigravity 全局规则（GEMINI.md）尚未同步工作台省 Token 纪律' });
  if (!research.has_tools && research.can_generate) suggestions.push({ id: 'research-wl', level: 'warn', text: `检测到 ${research.detected_mcps.map((m) => m.label).join('、')}，建议一键为 legal-research 子代理生成精确工具白名单（可将检索子代理底座从 ~64K 压至 ~13K）` });
  if (otherSkills.length >= 10) suggestions.push({ id: 'skills-other', level: 'info', text: `当前已启用 ${otherSkills.length} 个非法律通用技能，可在「技能」分区按需停用低频技能` });

  return {
    checked_at: nowIso(),
    tool_profile: { current: prof, ...profMeta },
    heavy_mcps: heavyMcps,
    active_mcp_count: activeMcps.length,
    skills: {
      enabled_total: enabledSkills.length,
      other_enabled: otherSkills.length,
      shadowed_count: shadowedSkills.length,
    },
    budget_rules: rulesStatus,
    research_whitelist: research,
    suggestions,
    suggestion_count: suggestions.length,
  };
}

/** 幂等写入/更新省 Token 纪律区块到 AGENTS.md / GEMINI.md（绝不覆盖用户原有内容，写前留单份备份）。 */
export function syncBudgetRules(target = 'both') {
  const targets = ruleTargets();
  const keys = target === 'zcode' ? ['zcode'] : target === 'antigravity' ? ['antigravity'] : ['zcode', 'antigravity'];
  const block = budgetRulesBlock();
  const results = [];

  for (const k of keys) {
    const t = targets[k];
    if (!t) continue;
    // both 模式下只写宿主目录已存在的目标（如果两个都不存在，至少写入 zcode）
    if (target === 'both' && !fs.existsSync(t.dir) && !(k === 'zcode' && !fs.existsSync(targets.antigravity.dir))) {
      results.push({ id: k, file: t.file, skipped: true, reason: '未检测到该宿主配置目录' });
      continue;
    }
    fs.mkdirSync(t.dir, { recursive: true });
    const old = readTextSafe(t.file);
    let next;
    if (old.includes(RULES_BEGIN) && old.includes(RULES_END)) {
      const re = new RegExp(`${RULES_BEGIN.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[\\s\\S]*?${RULES_END.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`);
      next = old.replace(re, block);
    } else if (old.trim()) {
      next = `${old.replace(/\s*$/, '')}\n\n${block}\n`;
    } else {
      next = `# 全局工作指南\n\n${block}\n`;
    }
    if (old && old !== next) {
      fs.writeFileSync(`${t.file}.lawdesk.bak`, old, 'utf8');
    }
    fs.writeFileSync(t.file, next, 'utf8');
    results.push({ id: k, file: t.file, updated: old !== next, existed: !!old });
  }
  return { results };
}

/** 为 ZCode 的 legal-research 子代理生成或还原精确 MCP 工具白名单。 */
export function applyResearchWhitelist(action = 'generate', libraryRoot = getConfig().library_root || '') {
  const file = researchAgentFile();
  const metaPath = researchMetaFile();

  if (action === 'restore') {
    const meta = readJson(metaPath, null);
    if (meta?.backup && fs.existsSync(meta.backup)) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.copyFileSync(meta.backup, file);
      return { action: 'restore', file, restored_from: meta.backup };
    }
    if (fs.existsSync(file) && readTextSafe(file).includes(AGENT_MANAGED_MARK)) {
      fs.unlinkSync(file);
      return { action: 'restore', file, removed: true };
    }
    throw new UserError('未找到可还原的备份或由工作台生成的 legal-research.md');
  }

  const mcpData = mcpInventory(libraryRoot);
  const detected = detectLegalMcps((mcpData.servers || []).filter((s) => !s.disabled));
  if (!detected.length) {
    throw new UserError('未检测到已启用的已知法律/工商检索 MCP（如 AlphaLawyer、风鸟），无法生成精确白名单；如需使用请先在数据服务中配置对应 MCP。');
  }

  const tools = [...RESEARCH_BASE_TOOLS, ...detected.flatMap((m) => m.tools)];
  let backup = '';
  if (fs.existsSync(file)) {
    const cur = readTextSafe(file);
    if (!cur.includes(AGENT_MANAGED_MARK)) {
      const bakDir = path.join(HOME, 'agent-backups');
      fs.mkdirSync(bakDir, { recursive: true });
      backup = path.join(bakDir, `legal-research.${Date.now()}.md`);
      fs.writeFileSync(backup, cur, 'utf8');
      writeJsonAtomic(metaPath, { backup, generated_at: nowIso(), file });
    } else {
      const oldMeta = readJson(metaPath, null);
      backup = oldMeta?.backup || '';
    }
  } else {
    writeJsonAtomic(metaPath, { backup: '', generated_at: nowIso(), file });
  }

  const mcpLabels = detected.map((m) => m.label).join('、');
  const content = [
    '---',
    'name: "legal-research"',
    `description: "法律检索专项子代理（工作台精确白名单版：${mcpLabels}）：用于 L2/L3 多维度法规/类案/工商检索。只执行精准检索并结构化回报，不作长篇分析、不落盘原始 JSON 海洋。"`,
    'color: red',
    'thoughtLevel: high',
    `tools: ${JSON.stringify(tools)}`,
    '---',
    AGENT_MANAGED_MARK,
    '',
    '你是法律检索专项子代理，只负责精准检索并结构化返回核验结果，不做长篇法律分析。',
    '',
    '- **按派单档位控制开销**：',
    '  - **轻量单点模式（L1）**：只查派单指定的 1–3 个关键法条/案例倾向，**不建任何目录或文件**，直接返回精炼要点清单（条号/效力/核心裁判口径/零命中）。',
    '  - **深度并行模式（L2/L3）**：按派单范围检索并写入指定的单一 Markdown 文件；**严禁创建 `原始响应/` 目录或把接口返回保存成数十个 JSON 文件**。',
    '- **先定位后按条取原文**：法规按条号点名取（禁拉整部法典或大区间，单次 ≤4 部×8 条）；案例先取列表，核心件读裁判理由或全文；单次返回超 8 KB 先摘清单、原文落 `_检索原文/`。',
    '- **止损上限**：默认每组首轮取 3–5 条、两轮无新增即停；核验不到写“未核验到”，未连通渠道记 `not_available`。',
    '- **硬边界**：**不写根目录 `WORKLOG.md`**；不在案件目录残留 `_logs/` 或临时脚本；不评胜败、不下最终法律结论。',
    '',
  ].join('\n');

  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content, 'utf8');
  return {
    action: 'generate',
    file,
    backup,
    tool_count: tools.length,
    detected_mcps: detected.map((m) => ({ id: m.id, label: m.label, server_name: m.server_name })),
  };
}
