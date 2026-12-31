// 设置 → 交叉复核（公开透明的多引擎 / 多模型双向配置 + 预留 Codex 等扩展引擎位）
// 数据：cross_review_probe（探测本机已安装 CLI 与可用模型列表 + 连通测试 + 最近复核台账）、lawdesk_settings.cross_review（保存配置）。

import {
  $, DOTS, ICON, call, esc, on, onChange, state, toast, toastErr, withBtn,
} from './core.js';
import { renderSetup } from './settings.js';

const GATE_PILLS = [
  ['hard', '硬阻断（推荐）'],
  ['soft', '软提示'],
  ['off', '关闭闸门'],
];

const REASONING_PILLS = [
  ['low', 'Low'],
  ['high', 'High（推荐）'],
  ['max', 'Max'],
];

const VERDICT_META = {
  pass: ['ok', '通过'],
  pass_with_minor: ['ok', '基本通过'],
  revise_required: ['warn', '需修改'],
};

function currentCfg() {
  return state.data?.config?.cross_review || state.crossReviewProbe?.config || {
    enabled: true,
    gate_mode: 'hard',
    tiers: ['L2', 'L3'],
    timeout_sec: { L2: 150, L3: 240 },
    routes: {
      zcode: { runner: 'antigravity', model_l2: 'gemini-4-neon-medium', model_l3: 'gemini-4-neon-high', prefer_provider: '', reasoning: '', fallback_model: 'gemini-4-carbon-high' },
      antigravity: { runner: 'zcode', model_l2: '', model_l3: '', prefer_provider: 'kimi', reasoning: 'high', fallback_model: '' },
    },
  };
}

export async function loadCrossReviewProbe(refresh = false) {
  if (state.crossReviewBusy) return;
  state.crossReviewBusy = true;
  if (refresh && state.settings && state.setTab === 'cross_review') renderSetup(true);
  try {
    state.crossReviewProbe = await call('cross_review_probe', { action: 'probe', refresh });
  } catch (e) {
    state.crossReviewProbe = { error: e?.message || String(e), runners: [], recent: [] };
  } finally {
    state.crossReviewBusy = false;
    if (state.settings && state.setTab === 'cross_review') renderSetup(true);
  }
}

async function savePatch(patch, okMsg = '交叉复核设置已保存') {
  const cfg = await call('lawdesk_settings', { cross_review: patch });
  if (state.data) state.data.config = cfg;
  if (state.crossReviewProbe) state.crossReviewProbe.config = cfg.cross_review;
  toast(okMsg, 2200);
  if (state.settings && state.setTab === 'cross_review') renderSetup(true);
  return cfg;
}

function runnerOf(id) {
  return (state.crossReviewProbe?.runners || []).find((r) => r.id === id) || null;
}

function runnerSelectHtml(executor, currentRunnerId) {
  const runners = (state.crossReviewProbe?.runners || []).filter((r) => r.id !== executor);
  const list = runners.length ? runners : [
    { id: executor === 'zcode' ? 'antigravity' : 'zcode', label: executor === 'zcode' ? 'Antigravity CLI (agy)' : 'ZCode CLI', status: 'implemented', available: false },
    { id: 'codex', label: 'Codex CLI (codex · 预留)', status: 'reserved', available: false },
  ];
  return `<select class="set-input" data-act="cr-runner" data-exec="${executor}" style="min-width:210px">
    ${list.map((r) => {
      const suffix = r.status === 'reserved' ? '（预留接口）' : (r.available ? ' · 已就绪' : ' · 未就绪');
      return `<option value="${esc(r.id)}" ${r.id === currentRunnerId ? 'selected' : ''} ${r.status === 'reserved' ? 'disabled' : ''}>${esc(r.label)}${suffix}</option>`;
    }).join('')}
  </select>`;
}

function modelSelectHtml(executor, field, value, runnerInfo, { autoLabel = '自动按首选策略选择' } = {}) {
  const models = Array.isArray(runnerInfo?.models) ? runnerInfo.models : [];
  const hasCur = value && models.some((m) => m.id === value);
  const opts = [];
  if (autoLabel) {
    opts.push(`<option value="" ${!value ? 'selected' : ''}>${esc(autoLabel)}</option>`);
  }
  for (const m of models) {
    opts.push(`<option value="${esc(m.id)}" ${m.id === value ? 'selected' : ''}>${esc(m.label || m.id)}</option>`);
  }
  if (value && !hasCur) {
    opts.push(`<option value="${esc(value)}" selected>${esc(value)}（自定义 / 未在当前探测列表）</option>`);
  }
  return `<select class="set-input" data-act="cr-model" data-exec="${executor}" data-field="${field}" style="min-width:220px">${opts.join('')}</select>`;
}

function routeCardHtml(executor, title, subtitle, route, { group, row, stat }) {
  const rInfo = runnerOf(route.runner);
  const chip = !rInfo
    ? stat('off', '未探测')
    : rInfo.status === 'reserved'
      ? stat('off', '预留接口')
      : rInfo.available
        ? stat('ok', '已就绪')
        : stat('warn', '未就绪');
  const isZCodeRunner = route.runner === 'zcode';
  const recLabel = isZCodeRunner && rInfo?.recommended?.l2
    ? `自动首选（当前匹配：${(rInfo.models || []).find((m) => m.id === rInfo.recommended.l2)?.label || rInfo.recommended.l2}）`
    : (isZCodeRunner ? '自动首选 Kimi（未检测到则用首个可用模型）' : '');

  const rows = [
    row('对向复核引擎', rInfo?.reason || '选择用于复核该端正式成果的异构 CLI 引擎（预留 Codex 等扩展接口）', `${chip} ${runnerSelectHtml(executor, route.runner)}`),
    row(
      isZCodeRunner ? 'L2 常规复核模型' : 'L2 常规复核模型',
      isZCodeRunner ? '常规正式成果的复核模型（推荐 Kimi 强推理）' : '常规正式成果（如律师函、常规诉状、合同批注），推荐 Neon Medium',
      modelSelectHtml(executor, 'model_l2', route.model_l2, rInfo, { autoLabel: recLabel }),
    ),
    row(
      isZCodeRunner ? 'L3 重案复核模型' : 'L3 重案复核模型',
      isZCodeRunner ? '重大复杂交付件的复核模型（留空则同 L2）' : '重大诉讼、法律意见书、类案报告，推荐 Neon High',
      modelSelectHtml(executor, 'model_l3', route.model_l3, rInfo, { autoLabel: isZCodeRunner ? '同 L2 模型 / 自动首选' : '' }),
    ),
  ];

  if (isZCodeRunner) {
    const rLevel = route.reasoning || 'high';
    rows.push(row(
      '推理强度（Reasoning）',
      'Kimi / GLM 等推理模型复核思考深度，默认 High 更容易检出法理与逻辑漏洞',
      `<div class="seg sm set-seg" role="radiogroup">${REASONING_PILLS.map(([k, lbl]) =>
        `<button role="radio" aria-checked="${rLevel === k}" class="${rLevel === k ? 'on' : ''}" data-act="cr-reasoning" data-exec="${executor}" data-v="${k}">${lbl}</button>`).join('')}</div>`,
    ));
  }

  rows.push(row(
    '备用模型（可选）',
    '主复核模型超时或限流时自动回退 1 次',
    modelSelectHtml(executor, 'fallback_model', route.fallback_model, rInfo, { autoLabel: '不使用备用模型' }),
  ));

  const pingState = state.crossReviewPing?.[executor];
  const pingMsg = pingState
    ? `<span class="muted" style="font-size:12px;margin-right:8px">${esc(pingState)}</span>`
    : '';
  rows.push(row(
    '连通性实测',
    '发送一条极简只读指令验证本机 CLI 与所选模型可正常响应',
    `${pingMsg}<button class="btn xs ghost" data-act="cr-ping" data-exec="${executor}">测试连通</button>`,
  ));

  return group(title, rows.join(''), subtitle);
}

/** 设置 → 交叉复核 分区正文。 */
export function crossReviewSettingsGroups({ group, row, stat }) {
  if (!state.crossReviewProbe && !state.crossReviewBusy) loadCrossReviewProbe(false);
  const cfg = currentCfg();
  const probe = state.crossReviewProbe;
  const tiers = new Set(cfg.tiers || ['L2', 'L3']);

  const basicBody = [
    row(
      '启用 L2/L3 异构交叉复核',
      '正式成果交付前交由对向异构引擎在只读独立上下文中复核（替代原同端隔离把关，不叠加套娃；L1 极速档永不触发）',
      `<label class="switch"><input type="checkbox" data-act="cr-enabled" ${cfg.enabled !== false ? 'checked' : ''} /><span></span></label>`,
    ),
    row(
      '交付闸门拦截策略（delivery_check）',
      '硬阻断：L2/L3 未复核或改稿后哈希变化直接拦截（允许显式传跳过理由）；软提示：仅提醒不拦截',
      `<div class="seg sm set-seg" role="radiogroup">${GATE_PILLS.map(([k, lbl]) =>
        `<button role="radio" aria-checked="${cfg.gate_mode === k}" class="${cfg.gate_mode === k ? 'on' : ''}" data-act="cr-gate" data-v="${k}">${lbl}</button>`).join('')}</div>`,
    ),
    row(
      '适用任务档位',
      '勾选需要经过交叉复核闸门的任务档位',
      `<div style="display:flex;gap:14px;align-items:center">
        <label style="display:inline-flex;align-items:center;gap:6px;cursor:pointer"><input type="checkbox" data-act="cr-tier" data-v="L2" ${tiers.has('L2') ? 'checked' : ''} /><span>L2 常规正式成果</span></label>
        <label style="display:inline-flex;align-items:center;gap:6px;cursor:pointer"><input type="checkbox" data-act="cr-tier" data-v="L3" ${tiers.has('L3') ? 'checked' : ''} /><span>L3 重案/高规格交付</span></label>
      </div>`,
    ),
    row(
      '单次复核超时上限（秒）',
      '超时后立即终止子进程并返回可用降级提示，不卡死主流程',
      `<div style="display:flex;gap:8px;align-items:center">
        <span class="muted" style="font-size:12px">L2</span>
        <input id="cr-timeout-l2" class="set-input" type="number" min="30" max="600" value="${Number(cfg.timeout_sec?.L2) || 150}" style="width:78px" />
        <span class="muted" style="font-size:12px">L3</span>
        <input id="cr-timeout-l3" class="set-input" type="number" min="30" max="900" value="${Number(cfg.timeout_sec?.L3) || 240}" style="width:78px" />
        <button class="btn xs ghost" data-act="cr-save-timeout">保存</button>
      </div>`,
    ),
  ].join('');

  const zcodeRouteCard = routeCardHtml(
    'zcode',
    '当 ZCode 执行时 · 对向复核配置',
    '默认调用 Antigravity CLI（Neon：L2 Medium / L3 High）；后续开放 Codex CLI 后可在此自由切换。',
    cfg.routes?.zcode || {},
    { group, row, stat },
  );

  const agRouteCard = routeCardHtml(
    'antigravity',
    '当 Antigravity 执行时 · 对向复核配置',
    '默认调用 ZCode CLI（首选本机已配置的 Kimi 强推理模型 + High 深度）；若使用其他模型（DeepSeek / MiniMax 等）可直接在下拉框公开切换。',
    cfg.routes?.antigravity || {},
    { group, row, stat },
  );

  const runners = probe?.runners || [];
  const engineBody = state.crossReviewBusy && !probe
    ? `<div class="set-loading">${DOTS}<span>正在探测本机复核引擎与可用模型…</span></div>`
    : (runners.length
      ? runners.map((r) => row(
        r.label,
        `${r.reason || ''}${r.bin ? ` · ${r.bin}` : ''}`,
        r.status === 'reserved'
          ? stat('off', '预留接口')
          : r.available
            ? stat('ok', `${(r.models || []).length} 个模型`)
            : stat('warn', r.installed ? '未登录/无模型' : '未安装'),
      )).join('')
      : `<div class="set-empty">${esc(probe?.error || '尚未探测引擎状态')}</div>`);

  const recent = probe?.recent || [];
  const recentBody = recent.length
    ? recent.slice(0, 8).map((e) => {
      const [kind, lbl] = VERDICT_META[e.verdict] || ['off', e.verdict || '—'];
      const filesText = (e.files || []).map((f) => f.name).join('、') || '—';
      return row(
        `${esc(filesText)}（${esc(e.tier)}）`,
        `${esc(e.at?.slice(0, 16)?.replace('T', ' ') || '')} · ${esc(e.executor)} → ${esc(e.reviewer_label || e.reviewer_runner)} / ${esc(e.reviewer_model)}${e.blocking_count ? ` · 阻断 ${e.blocking_count} 项` : ''}`,
        stat(kind, lbl),
      );
    }).join('')
    : '<div class="set-empty">暂无交叉复核记录。复核回执仅存本机工作台目录（按文件 SHA-256 校验），不污染案件目录。</div>';

  return [
    group('全局策略', basicBody, '所有模型与引擎选项均公开透明，不含任何 API Key；公开版与私有版共用同一套配置。'),
    zcodeRouteCard,
    agRouteCard,
    group(
      '本机引擎探针与扩展接口',
      engineBody,
      '工作台采用统一 Runner 适配器契约，第一期已实装 Antigravity CLI 与 ZCode CLI，并预留 Codex CLI 等外部引擎接口。',
      `<button class="btn xs ghost" data-act="cr-probe-refresh" style="margin-left:auto">${ICON.refresh}重新探测</button>`,
    ),
    group('最近交叉复核台账', recentBody),
  ].join('');
}

on({
  'cr-gate': (el) => withBtn(el, () => savePatch({ gate_mode: el.dataset.v }, `交付闸门已切为「${el.textContent.trim()}」`)),
  'cr-reasoning': (el) => {
    const exec = el.dataset.exec;
    return withBtn(el, () => savePatch({ routes: { [exec]: { reasoning: el.dataset.v } } }, `推理强度已设为 ${el.dataset.v}`));
  },
  'cr-save-timeout': (el) => withBtn(el, async () => {
    const l2 = Math.round(Number($('cr-timeout-l2')?.value));
    const l3 = Math.round(Number($('cr-timeout-l3')?.value));
    if (!Number.isFinite(l2) || l2 < 30 || l2 > 600) return toast('L2 超时须在 30–600 秒之间', 3000);
    if (!Number.isFinite(l3) || l3 < 30 || l3 > 900) return toast('L3 超时须在 30–900 秒之间', 3000);
    await savePatch({ timeout_sec: { L2: l2, L3: l3 } }, `超时已更新（L2 ${l2}s / L3 ${l3}s）`);
  }),
  'cr-probe-refresh': (el) => withBtn(el, () => loadCrossReviewProbe(true)),
  'cr-ping': (el) => withBtn(el, async () => {
    const exec = el.dataset.exec;
    const cfg = currentCfg();
    const route = cfg.routes?.[exec] || {};
    state.crossReviewPing = { ...(state.crossReviewPing || {}), [exec]: '正在测试连通…' };
    renderSetup(true);
    try {
      const r = await call('cross_review_probe', {
        action: 'ping',
        runner: route.runner,
        model: route.model_l2 || route.model_l3 || '',
        prefer_provider: route.prefer_provider || '',
        reasoning: route.reasoning || 'high',
      });
      state.crossReviewPing[exec] = r.ok
        ? `连通成功（${r.model}，${(r.durationMs / 1000).toFixed(1)}s）`
        : `失败：${r.error || '未知错误'}`;
      toast(r.ok ? `连通测试通过（${r.model}）` : `连通失败：${r.error}`, r.ok ? 2600 : 5000);
    } catch (e) {
      state.crossReviewPing[exec] = `失败：${e?.message || e}`;
      toastErr(e);
    } finally {
      if (state.settings && state.setTab === 'cross_review') renderSetup(true);
    }
  }),
});

onChange({
  'cr-enabled': async (el) => {
    try {
      await savePatch({ enabled: el.checked }, el.checked ? '已开启异构交叉复核' : '已关闭异构交叉复核');
    } catch (e) {
      el.checked = !el.checked;
      toastErr(e);
    }
  },
  'cr-tier': async (el) => {
    const cfg = currentCfg();
    const set = new Set(cfg.tiers || ['L2', 'L3']);
    if (el.checked) set.add(el.dataset.v);
    else set.delete(el.dataset.v);
    try {
      await savePatch({ tiers: [...set] }, `适用档位已更新（${set.size ? [...set].join(' / ') : '无'}）`);
    } catch (e) {
      el.checked = !el.checked;
      toastErr(e);
    }
  },
  'cr-runner': async (el) => {
    const exec = el.dataset.exec;
    try {
      await savePatch({ routes: { [exec]: { runner: el.value } } }, '已切换复核引擎');
    } catch (e) { toastErr(e); }
  },
  'cr-model': async (el) => {
    const exec = el.dataset.exec;
    const field = el.dataset.field;
    try {
      await savePatch({ routes: { [exec]: { [field]: el.value } } }, '已更新复核模型');
    } catch (e) { toastErr(e); }
  },
});
