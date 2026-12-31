// r-lawdesk · 交叉复核配置模型与归一化（零外部依赖，避免 store.mjs 循环引用）

const VALID_GATE_MODES = new Set(['hard', 'soft', 'off']);
const VALID_REASONING = new Set(['', 'low', 'high', 'max']);
const VALID_TIERS = new Set(['L2', 'L3']);

export function normalizeTier(raw) {
  const s = String(raw || '').trim().toLowerCase();
  if (s === 'l1' || s === 'light' || s === '1') return 'L1';
  if (s === 'l2' || s === 'standard' || s === '2') return 'L2';
  if (s === 'l3' || s === 'heavy' || s === '3') return 'L3';
  return '';
}

export function normalizeExecutor(raw, hostIsAntigravity = false) {
  const s = String(raw || '').trim().toLowerCase();
  if (s === 'antigravity' || s === 'agy') return 'antigravity';
  if (s === 'zcode') return 'zcode';
  return hostIsAntigravity ? 'antigravity' : 'zcode';
}

export function defaultCrossReviewConfig() {
  return {
    enabled: true,
    gate_mode: 'hard', // hard（默认硬阻断）| soft（软提示）| off（关闭闸门）
    tiers: ['L2', 'L3'],
    timeout_sec: { L2: 150, L3: 240 },
    routes: {
      zcode: {
        runner: 'antigravity',
        model_l2: 'gemini-4-neon-medium',
        model_l3: 'gemini-4-neon-high',
        prefer_provider: '',
        reasoning: '',
        fallback_model: 'gemini-4-carbon-high',
      },
      antigravity: {
        runner: 'zcode',
        model_l2: '', // 留空＝按 prefer_provider 自动选本机 Kimi 强推理模型（如 kimi/k3.1-pro），设置页可显式选具体模型
        model_l3: '',
        prefer_provider: 'kimi',
        reasoning: 'high',
        fallback_model: '',
      },
    },
  };
}

function normRoute(raw, def) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const runner = String(r.runner || def.runner).trim().toLowerCase() || def.runner;
  const reasoning = String(r.reasoning ?? def.reasoning ?? '').trim().toLowerCase();
  return {
    runner,
    model_l2: typeof r.model_l2 === 'string' ? r.model_l2.trim().slice(0, 140) : def.model_l2,
    model_l3: typeof r.model_l3 === 'string' ? r.model_l3.trim().slice(0, 140) : def.model_l3,
    prefer_provider: typeof r.prefer_provider === 'string' ? r.prefer_provider.trim().slice(0, 40) : def.prefer_provider,
    reasoning: VALID_REASONING.has(reasoning) ? reasoning : def.reasoning,
    fallback_model: typeof r.fallback_model === 'string' ? r.fallback_model.trim().slice(0, 140) : def.fallback_model,
  };
}

export function normalizeCrossReviewConfig(raw) {
  const def = defaultCrossReviewConfig();
  const c = raw && typeof raw === 'object' ? raw : {};
  const gateMode = VALID_GATE_MODES.has(c.gate_mode) ? c.gate_mode : def.gate_mode;
  const tiers = Array.isArray(c.tiers)
    ? [...new Set(c.tiers.map((t) => normalizeTier(t)).filter((t) => VALID_TIERS.has(t)))]
    : def.tiers;
  const t2 = Math.round(Number(c.timeout_sec?.L2));
  const t3 = Math.round(Number(c.timeout_sec?.L3));
  return {
    enabled: c.enabled !== false,
    gate_mode: gateMode,
    tiers,
    timeout_sec: {
      L2: Number.isFinite(t2) && t2 >= 30 && t2 <= 600 ? t2 : def.timeout_sec.L2,
      L3: Number.isFinite(t3) && t3 >= 30 && t3 <= 900 ? t3 : def.timeout_sec.L3,
    },
    routes: {
      zcode: normRoute(c.routes?.zcode, def.routes.zcode),
      antigravity: normRoute(c.routes?.antigravity, def.routes.antigravity),
    },
  };
}

/** 局部补丁合并进已有 cross_review 配置（供 store.setConfig 使用）。 */
export function mergeCrossReviewPatch(prevRaw, patch) {
  const prev = normalizeCrossReviewConfig(prevRaw);
  const p = patch && typeof patch === 'object' ? patch : {};
  return normalizeCrossReviewConfig({
    ...prev,
    ...(p.enabled !== undefined ? { enabled: p.enabled !== false } : {}),
    ...(p.gate_mode !== undefined ? { gate_mode: p.gate_mode } : {}),
    ...(p.tiers !== undefined ? { tiers: p.tiers } : {}),
    timeout_sec: {
      ...prev.timeout_sec,
      ...(p.timeout_sec && typeof p.timeout_sec === 'object' ? p.timeout_sec : {}),
    },
    routes: {
      zcode: {
        ...prev.routes.zcode,
        ...(p.routes?.zcode && typeof p.routes.zcode === 'object' ? p.routes.zcode : {}),
      },
      antigravity: {
        ...prev.routes.antigravity,
        ...(p.routes?.antigravity && typeof p.routes.antigravity === 'object' ? p.routes.antigravity : {}),
      },
    },
  });
}
