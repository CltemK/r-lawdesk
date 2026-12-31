// r-lawdesk · 异构模型交叉复核：结构化输出 Schema 与结果归一化
// 供 Antigravity CLI (--json-schema)、ZCode CLI 及未来扩展引擎（Codex 等）共同复用。

export const CROSS_REVIEW_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['verdict', 'summary', 'blocking_issues', 'minor_suggestions', 'verified_points'],
  properties: {
    verdict: {
      type: 'string',
      enum: ['pass', 'pass_with_minor', 'revise_required'],
      description: '整体结论：pass=无问题通过；pass_with_minor=有轻微优化建议但可交付；revise_required=存在阻断问题须修改后复验',
    },
    summary: {
      type: 'string',
      description: '不超过 200 字的总体评审意见，直给核心判断',
    },
    blocking_issues: {
      type: 'array',
      description: '必须修改的阻断性问题（立场倒置、法条失效或条号错误、核心事实/金额/日期矛盾、重大逻辑或法律风险遗漏、内部标记或占位符残留）',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['category', 'location', 'problem', 'suggestion'],
        properties: {
          category: {
            type: 'string',
            enum: ['stance', 'law_citation', 'fact_or_math', 'logic_gap', 'omission', 'format_or_residue', 'other'],
          },
          location: { type: 'string', description: '对应文件、章节或段落定位' },
          problem: { type: 'string', description: '具体问题描述' },
          suggestion: { type: 'string', description: '可执行修改建议' },
        },
      },
    },
    minor_suggestions: {
      type: 'array',
      description: '非阻断的措辞、结构或表达优化建议',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['location', 'suggestion'],
        properties: {
          location: { type: 'string' },
          suggestion: { type: 'string' },
        },
      },
    },
    verified_points: {
      type: 'array',
      description: '已核验确认无误的关键维度（如立场一致、金额加总无误、诉请逻辑闭环等）',
      items: { type: 'string' },
    },
  },
};

const VALID_VERDICTS = new Set(['pass', 'pass_with_minor', 'revise_required']);
const VALID_CATS = new Set(['stance', 'law_citation', 'fact_or_math', 'logic_gap', 'omission', 'format_or_residue', 'other']);

function tryJsonParse(s) {
  if (typeof s !== 'string') return null;
  const trimmed = s.trim();
  if (!trimmed) return null;
  try { return JSON.parse(trimmed); } catch { return null; }
}

/** 从任意字符串或 CLI 包裹对象中提取 JSON 对象（支持 markdown ```json 代码块、NDJSON 事件流和嵌套 result/response 字段）。 */
export function extractJsonPayload(raw) {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    if (typeof raw.verdict === 'string') return raw;
    for (const k of ['structured_output', 'result', 'response', 'output', 'text', 'content', 'message']) {
      if (raw[k] !== undefined) {
        const inner = extractJsonPayload(raw[k]);
        if (inner) return inner;
      }
    }
    return null;
  }
  const text = String(raw || '').trim();
  if (!text) return null;

  // 1. 整体直接是 JSON
  const direct = tryJsonParse(text);
  if (direct) {
    const inner = extractJsonPayload(direct);
    if (inner) return inner;
  }

  // 2. NDJSON 行流（优先从尾部向前找包含 result / assistant text 的行）
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (lines.length > 1) {
    for (let i = lines.length - 1; i >= 0; i--) {
      const obj = tryJsonParse(lines[i]);
      if (!obj) continue;
      const inner = extractJsonPayload(obj);
      if (inner) return inner;
    }
  }

  // 3. ```json ... ``` 代码块（取最后一个，避免把思考过程里示例当成最终答案）
  const fences = [...text.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)];
  for (let i = fences.length - 1; i >= 0; i--) {
    const obj = tryJsonParse(fences[i][1]);
    if (obj) {
      const inner = extractJsonPayload(obj);
      if (inner) return inner;
    }
  }

  // 4. 最后一个平衡花括号 JSON 对象（带 "verdict" 关键字定位）
  const idx = text.lastIndexOf('"verdict"');
  if (idx >= 0) {
    const start = text.lastIndexOf('{', idx);
    if (start >= 0) {
      let depth = 0;
      let inStr = false;
      let esc = false;
      for (let i = start; i < text.length; i++) {
        const ch = text[i];
        if (inStr) {
          if (esc) esc = false;
          else if (ch === '\\') esc = true;
          else if (ch === '"') inStr = false;
        } else {
          if (ch === '"') inStr = true;
          else if (ch === '{') depth++;
          else if (ch === '}') {
            depth--;
            if (depth === 0) {
              const obj = tryJsonParse(text.slice(start, i + 1));
              if (obj && typeof obj.verdict === 'string') return obj;
              break;
            }
          }
        }
      }
    }
  }

  return null;
}

/** 归一化复核结果，保证字段类型完整、verdict 与 blocking_issues 一致。 */
export function normalizeReviewResult(raw) {
  const obj = extractJsonPayload(raw);
  if (!obj || typeof obj !== 'object') return null;

  const blocking = Array.isArray(obj.blocking_issues)
    ? obj.blocking_issues
      .filter((x) => x && typeof x === 'object' && (x.problem || x.suggestion))
      .map((x) => ({
        category: VALID_CATS.has(String(x.category || '').trim()) ? String(x.category).trim() : 'other',
        location: String(x.location || '全文').trim().slice(0, 200),
        problem: String(x.problem || '').trim().slice(0, 1000),
        suggestion: String(x.suggestion || '').trim().slice(0, 1000),
      }))
    : [];

  const minor = Array.isArray(obj.minor_suggestions)
    ? obj.minor_suggestions
      .filter((x) => x && typeof x === 'object' && x.suggestion)
      .map((x) => ({
        location: String(x.location || '全文').trim().slice(0, 200),
        suggestion: String(x.suggestion || '').trim().slice(0, 800),
      }))
    : [];

  const verified = Array.isArray(obj.verified_points)
    ? obj.verified_points.map((x) => String(x || '').trim()).filter(Boolean).slice(0, 30)
    : [];

  let verdict = VALID_VERDICTS.has(String(obj.verdict || '').trim()) ? String(obj.verdict).trim() : '';
  if (blocking.length > 0) verdict = 'revise_required';
  else if (!verdict) verdict = minor.length > 0 ? 'pass_with_minor' : 'pass';
  else if (verdict === 'revise_required' && blocking.length === 0) verdict = minor.length > 0 ? 'pass_with_minor' : 'pass';

  return {
    verdict,
    summary: String(obj.summary || '').trim().slice(0, 600) || (verdict === 'revise_required' ? `发现 ${blocking.length} 项阻断问题需修改` : '交叉复核未发现阻断性错误'),
    blocking_issues: blocking,
    minor_suggestions: minor,
    verified_points: verified,
  };
}
