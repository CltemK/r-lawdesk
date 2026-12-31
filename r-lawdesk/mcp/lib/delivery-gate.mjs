// r-lawdesk · WP-02 交付前硬闸门（Delivery Gate）
// 纯 Node 24 标准库实现，零外部依赖。
// 三大硬闸门校验：
//   (a) 防假交付（fake_delivery）：核验声称落盘/修改的文件确实存在、非空且包含预期变更片段
//   (b) 内部标记残留扫描（internal_residue）：扫描 FACT-/ISS-/RA-/AA-、占位符【待填】/XXX、内部工具名
//   (c) 立场一致性校验（stance_gate）：对照 matter.json 的我方角色、客户与对方名称，防立场倒置

import fs from 'node:fs';
import path from 'node:path';

import { extractDocxContent } from './contract-check.mjs';
import { verifyCrossReviewGate } from './cross-review/index.mjs';

const RESIDUE_RULES = [
  {
    code: 'INTERNAL_ID_RESIDUE',
    severity: 'error',
    label: '内部编号残留',
    regex: /\b(?:FACT|ISS|RA|AA|PR|FN|CLM)-\d{1,5}\b/g,
    suggestion: '删除所有内部研究/事实/争点编号，改为对外自然表述',
  },
  {
    code: 'PLACEHOLDER_RESIDUE',
    severity: 'error',
    label: '未填占位符残留',
    regex: /【\s*(?:待填|待补充|待确认|待核实|此处填写[^】]*)\s*】|\[\s*(?:待填|TODO|TBD|FIXME)\s*\]|\b(?:TODO|FIXME)\s*[:：]|(?<![A-Za-z0-9])XXX(?![A-Za-z0-9])/g,
    suggestion: '补齐具体内容或删除未填占位符后再交付',
  },
  {
    code: 'TOOL_NAME_RESIDUE',
    severity: 'error',
    label: '内部工具/系统名残留',
    regex: /\b(?:r-lawdesk|lawdesk-casebench|lawdesk-drafting|lawdesk-material-prep|lawdesk-research-analysis|contract-review|style_guard|docx_review_guard|bench\.py|verify\.py|workflow_brief|alphalawyer|riskbird|Antigravity|ZCode|matter\.json|_case_state\.json|WORKLOG\.md)\b/gi,
    suggestion: '清除内部工具、脚本或工作台文件名，对外文书不得暴露作业链路',
  },
];

const CLAIMANT_ROLES = new Set(['原告', '申请人', '上诉人', '仲裁申请人', '申请执行人', '再审申请人']);
const RESPONDENT_ROLES = new Set(['被告', '被申请人', '被上诉人', '仲裁被申请人', '被执行人', '被再审申请人']);

function readFileText(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.docx') {
    return extractDocxContent(filePath).text;
  }
  return fs.readFileSync(filePath, 'utf8');
}

function findMatterJson(startDir) {
  if (!startDir) return null;
  let cur = path.resolve(startDir);
  for (let depth = 0; depth < 5; depth++) {
    const candidate = path.join(cur, 'matter.json');
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      try {
        let raw = fs.readFileSync(candidate, 'utf8');
        if (raw.charCodeAt(0) === 0xfeff) raw = raw.slice(1);
        return { path: candidate, data: JSON.parse(raw) };
      } catch {
        return null;
      }
    }
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return null;
}

function extractMatterStance(matterJson) {
  if (!matterJson || typeof matterJson !== 'object') return null;
  const eng = matterJson.engagement || matterJson.matter?.engagement || matterJson;
  const client = String(eng.client || matterJson.client || '').trim();
  const role = String(eng.role || matterJson.role || matterJson.client_role || '').trim();
  const rawOpps = eng.opponents || matterJson.opponents || [];
  const opponents = Array.isArray(rawOpps)
    ? rawOpps.map((o) => (typeof o === 'string' ? o : o?.name || '')).map((s) => s.trim()).filter(Boolean)
    : [];
  if (!client && !role && opponents.length === 0) return null;
  return { client, role, opponents };
}

function lineNumberAt(text, idx) {
  let line = 1;
  for (let i = 0; i < idx && i < text.length; i++) {
    if (text.charCodeAt(i) === 10) line++;
  }
  return line;
}

function excerptAround(text, idx, len = 40) {
  const start = Math.max(0, idx - 20);
  const end = Math.min(text.length, idx + len);
  return text.slice(start, end).replace(/\s+/g, ' ').trim();
}

function scanResidue(text, fileLabel, issues) {
  for (const rule of RESIDUE_RULES) {
    rule.regex.lastIndex = 0;
    let m;
    while ((m = rule.regex.exec(text)) !== null) {
      issues.push({
        code: rule.code,
        category: 'internal_residue',
        severity: rule.severity,
        file: fileLabel,
        matched: m[0],
        location: `${fileLabel} 第 ${lineNumberAt(text, m.index)} 行`,
        excerpt: excerptAround(text, m.index, m[0].length + 20),
        message: `${rule.label}：检测到「${m[0]}」`,
        suggestion: rule.suggestion,
      });
    }
  }
}

function checkStance(text, fileLabel, stance, issues) {
  if (!stance) return;
  const { client, role, opponents } = stance;

  // 1. 角色方向核对
  if (RESPONDENT_ROLES.has(role)) {
    const badClaims = [
      /(?:受|接受)\s*(?:原告|申请人|上诉人)(?:[^，。\n]{0,20})委托/,
      /作为(?:原告|申请人|上诉人)(?:的)?(?:委托)?(?:诉讼)?代理人/,
      /我方[（(](?:原告|申请人|上诉人)[）)]/,
      /代表(?:原告|申请人|上诉人)提出/,
      /恳请贵院依法支持原告的全部诉讼请求/,
    ];
    for (const re of badClaims) {
      const m = re.exec(text);
      if (m) {
        issues.push({
          code: 'STANCE_ROLE_CONFLICT',
          category: 'stance_gate',
          severity: 'error',
          file: fileLabel,
          location: `${fileLabel} 第 ${lineNumberAt(text, m.index)} 行`,
          excerpt: excerptAround(text, m.index, m[0].length + 20),
          message: `立场冲突：matter.json 记载我方地位为「${role}」，但文书出现「${m[0]}」`,
          expected: `我方地位：${role}`,
          actual: m[0],
          suggestion: '请核查文书代理立场与诉请方向是否写反',
        });
      }
    }
  } else if (CLAIMANT_ROLES.has(role)) {
    const badClaims = [
      /(?:受|接受)\s*(?:被告|被申请人|被上诉人)(?:[^，。\n]{0,20})委托/,
      /作为(?:被告|被申请人|被上诉人)(?:的)?(?:委托)?(?:诉讼)?代理人/,
      /我方[（(](?:被告|被申请人|被上诉人)[）)]/,
      /代表(?:被告|被申请人|被上诉人)答辩/,
      /恳请贵院依法驳回原告的全部诉讼请求/,
    ];
    for (const re of badClaims) {
      const m = re.exec(text);
      if (m) {
        issues.push({
          code: 'STANCE_ROLE_CONFLICT',
          category: 'stance_gate',
          severity: 'error',
          file: fileLabel,
          location: `${fileLabel} 第 ${lineNumberAt(text, m.index)} 行`,
          excerpt: excerptAround(text, m.index, m[0].length + 20),
          message: `立场冲突：matter.json 记载我方地位为「${role}」，但文书出现「${m[0]}」`,
          expected: `我方地位：${role}`,
          actual: m[0],
          suggestion: '请核查文书代理立场与诉请方向是否写反',
        });
      }
    }
  }

  // 2. 委托人/我方误写成对方当事人名称
  for (const opp of opponents) {
    if (opp.length < 2) continue;
    const escaped = opp.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`(?:委托人|我方|代理客户)[：:（(]?\\s*${escaped}`);
    const m = re.exec(text);
    if (m) {
      issues.push({
        code: 'STANCE_PARTY_CONFLICT',
        category: 'stance_gate',
        severity: 'error',
        file: fileLabel,
        location: `${fileLabel} 第 ${lineNumberAt(text, m.index)} 行`,
        excerpt: excerptAround(text, m.index, m[0].length + 20),
        message: `主体立场错误：将对方当事人「${opp}」写成了我方/委托人（正确客户应为「${client || '未设置'}」）`,
        expected: client || '我方客户',
        actual: opp,
        suggestion: `请核对委托人名称应为「${client}」而非对方「${opp}」`,
      });
    }
  }
}

function normalizeExpectedSnippets(expectedSnippets) {
  // 统一返回 Map<resolvedOrRawPath, string[]>
  const map = new Map();
  if (!expectedSnippets) return map;
  if (Array.isArray(expectedSnippets)) {
    for (const item of expectedSnippets) {
      if (!item || typeof item !== 'object') continue;
      const f = item.file || item.path;
      const s = item.snippet ?? item.text;
      if (!f || !s) continue;
      const key = path.resolve(f);
      if (!map.has(key)) map.set(key, []);
      map.get(key).push(String(s));
    }
  } else if (typeof expectedSnippets === 'object') {
    for (const [f, val] of Object.entries(expectedSnippets)) {
      const key = path.resolve(f);
      const list = Array.isArray(val) ? val.map(String) : [String(val)];
      map.set(key, list);
    }
  }
  return map;
}

/**
 * 交付前硬闸门主入口。
 * @param {{
 *   files?: Array<string | { path: string, expectedSnippets?: string[] }>,
 *   expectedSnippets?: Record<string, string | string[]> | Array<{ file: string, snippet: string }>,
 *   matterDir?: string,
 *   text?: string,
 *   tier?: string,
 *   executor?: string,
 *   hostIsAntigravity?: boolean,
 *   skipCrossReviewReason?: string,
 *   crossReviewConfig?: object,
 * }} options
 */
export function runDeliveryCheck({
  files = [],
  expectedSnippets,
  matterDir,
  text,
  tier = '',
  executor = '',
  hostIsAntigravity = false,
  skipCrossReviewReason = '',
  crossReviewConfig = null,
} = {}) {
  const issues = [];
  const checkedFiles = [];
  const snippetMap = normalizeExpectedSnippets(expectedSnippets);

  // 展平文件列表（支持传入目录，自动扫描该目录下待交付文书）
  const targets = [];
  for (const entry of files) {
    const rawPath = typeof entry === 'string' ? entry : entry?.path;
    const inlineSnippets = typeof entry === 'object' && Array.isArray(entry?.expectedSnippets)
      ? entry.expectedSnippets
      : [];
    if (!rawPath) continue;
    const resolved = path.resolve(rawPath);
    if (fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()) {
      for (const child of fs.readdirSync(resolved, { withFileTypes: true })) {
        if (!child.isFile()) continue;
        const ext = path.extname(child.name).toLowerCase();
        if (['.md', '.txt', '.docx', '.html', '.htm'].includes(ext)) {
          targets.push({ path: path.join(resolved, child.name), inlineSnippets: [] });
        }
      }
    } else {
      targets.push({ path: resolved, inlineSnippets });
    }
  }

  // 把只在 expectedSnippets 里声明但没列进 files 的路径也纳入防假交付核验
  for (const key of snippetMap.keys()) {
    if (!targets.some((t) => t.path === key)) {
      targets.push({ path: key, inlineSnippets: [] });
    }
  }

  // 读取 matter.json（显式 matterDir 优先，否则从首个交付文件向上查找）
  const matterFound = findMatterJson(matterDir || (targets[0] ? path.dirname(targets[0].path) : null));
  const stance = matterFound ? extractMatterStance(matterFound.data) : null;

  // 逐文件执行三大闸门
  for (const t of targets) {
    const label = path.basename(t.path);
    if (!fs.existsSync(t.path)) {
      issues.push({
        code: 'FAKE_DELIVERY_MISSING',
        category: 'fake_delivery',
        severity: 'error',
        file: t.path,
        location: t.path,
        message: `防假交付拦截：声称已交付的文件不存在（${t.path}）`,
        suggestion: '请确认文件是否真实写入磁盘后再宣称交付',
      });
      continue;
    }

    const stat = fs.statSync(t.path);
    if (!stat.isFile() || stat.size === 0) {
      issues.push({
        code: 'FAKE_DELIVERY_EMPTY',
        category: 'fake_delivery',
        severity: 'error',
        file: t.path,
        location: t.path,
        message: `防假交付拦截：文件为空（0 字节）：${t.path}`,
        suggestion: '请检查写入过程是否失败',
      });
      continue;
    }

    let content = '';
    try {
      content = readFileText(t.path);
    } catch (err) {
      issues.push({
        code: 'FAKE_DELIVERY_UNREADABLE',
        category: 'fake_delivery',
        severity: 'error',
        file: t.path,
        location: t.path,
        message: `交付文件无法读取：${err.message}`,
        suggestion: '请确认文件未损坏且编码正常',
      });
      continue;
    }

    checkedFiles.push(t.path);

    // (a) 预期修改片段核验
    const requiredSnippets = [...(snippetMap.get(t.path) || []), ...t.inlineSnippets];
    const normContent = content.replace(/\s+/g, ' ');
    for (const snip of requiredSnippets) {
      if (!content.includes(snip) && !normContent.includes(snip.replace(/\s+/g, ' '))) {
        issues.push({
          code: 'FAKE_DELIVERY_SNIPPET_MISSING',
          category: 'fake_delivery',
          severity: 'error',
          file: t.path,
          location: label,
          expected: snip,
          message: `防假交付拦截：文件「${label}」未包含声称已写入的关键片段「${snip.slice(0, 50)}」`,
          suggestion: '请回核文件正文，确保修改确实已落盘',
        });
      }
    }

    // (b) 内部标记残留扫描
    scanResidue(content, label, issues);

    // (c) 立场一致性校验
    checkStance(content, label, stance, issues);
  }

  // 也支持直接传入纯文本做闸门检查
  if (typeof text === 'string' && text.length > 0) {
    scanResidue(text, '<inline>', issues);
    checkStance(text, '<inline>', stance, issues);
  }

  // (d) L2/L3 异构模型交叉复核硬闸门（默认硬阻断，可按设置页配置软提示/关闭，或显式传跳过理由）
  const crossReview = verifyCrossReviewGate({
    files: checkedFiles,
    tier,
    executor,
    hostIsAntigravity,
    skipReason: skipCrossReviewReason,
    configOverride: crossReviewConfig,
  });
  if (crossReview.issues?.length) {
    issues.push(...crossReview.issues);
  }

  const errorCount = issues.filter((i) => i.severity === 'error').length;
  const warningCount = issues.filter((i) => i.severity === 'warning').length;

  return {
    ok: errorCount === 0,
    passed: errorCount === 0,
    blocked: errorCount > 0,
    summary: {
      errorCount,
      warningCount,
      totalIssues: issues.length,
      checkedFilesCount: checkedFiles.length,
      matterLoaded: Boolean(stance),
      crossReviewActive: crossReview.active,
      crossReviewGateMode: crossReview.gate_mode,
      crossReviewVerifiedCount: crossReview.receipts?.length || 0,
    },
    matterInfo: stance,
    crossReview,
    checkedFiles,
    issues,
  };
}
