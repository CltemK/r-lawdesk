// r-lawdesk · 交叉复核 Runner 适配器：ZCode CLI (zcode.cjs)
// 只读无头调用：复用本机 ZCode CLI 与 provider_config.json（绝不泄露任何 API Key），
// 支持任意本机已配模型 + reasoningLevel（low / high / max），默认优先匹配 Kimi 强推理模型（如 k3.1-pro）。

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { findCli, listHeadlessModels, parseModelRef } from '../../headless.mjs';
import { HOME } from '../../store.mjs';
import { tasksDbFile } from '../../zcode-sessions.mjs';

const PROBE_TTL_MS = 3 * 60 * 1000;
let probeCache = { at: 0, data: null };

export function clearZCodeProbeCache() {
  probeCache = { at: 0, data: null };
}

function zcodeDataDir() {
  return (process.env.LAWDESK_ZCODE_DATA_DIR || '').trim() || path.dirname(path.dirname(tasksDbFile()));
}

function builtinProviderConfig(root) {
  const candidates = [
    path.join(root, 'resources', 'config', 'provider', 'zcode-builtin.json'),
    path.join(root, 'resources', 'glm', 'provider', 'zcode-builtin.json'),
  ];
  for (const p of candidates) if (fs.existsSync(p)) return p;
  // 兼容 runtime/provider 目录下按版本存放的 zcode-builtin.json
  try {
    const rt = path.join(zcodeDataDir(), 'v2', 'runtime', 'provider');
    if (fs.existsSync(rt)) {
      const stack = [rt];
      let latest = '';
      let latestMtime = 0;
      while (stack.length) {
        const cur = stack.pop();
        for (const ent of fs.readdirSync(cur, { withFileTypes: true })) {
          const fp = path.join(cur, ent.name);
          if (ent.isDirectory()) stack.push(fp);
          else if (ent.name === 'zcode-builtin.json') {
            const mt = fs.statSync(fp).mtimeMs;
            if (mt >= latestMtime) { latestMtime = mt; latest = fp; }
          }
        }
      }
      if (latest) return latest;
    }
  } catch { /* ignore */ }
  return '';
}

/** 从本机模型列表中按首选供应商（默认 kimi）挑选最佳强推理模型。 */
export function pickPreferredZCodeModel(models, preferProvider = 'kimi') {
  if (!Array.isArray(models) || !models.length) return null;
  const pref = String(preferProvider || '').trim().toLowerCase();
  if (pref) {
    const pool = models.filter((m) =>
      String(m.providerName || '').toLowerCase().includes(pref)
      || String(m.providerId || '').toLowerCase().includes(pref)
      || String(m.modelId || '').toLowerCase().includes(pref),
    );
    if (pool.length) {
      // 优先 pro / max / 非 flash 的强模型
      const pro = pool.find((m) => /\bpro\b|max|thinking|reason|k3\.1/i.test(m.modelId) && !/flash/i.test(m.modelId));
      if (pro) return pro;
      const nonFlash = pool.find((m) => !/flash|mini|lite/i.test(m.modelId));
      if (nonFlash) return nonFlash;
      return pool[0];
    }
  }
  const strong = models.find((m) => !/flash|mini|lite/i.test(m.modelId));
  return strong || models[0];
}

function resolveModelSelection(requestedModel, preferProvider = 'kimi') {
  const inv = listHeadlessModels();
  const models = inv.models || [];
  if (requestedModel) {
    const parsed = parseModelRef(requestedModel);
    if (parsed) {
      const exact = models.find((m) => m.providerId === parsed.providerId && m.modelId === parsed.modelId);
      if (exact) return exact;
      // 允许 providerName/modelId 友好写法（例如 "kimi/k3.1-pro"）
      const byName = models.find(
        (m) => String(m.providerName || '').toLowerCase() === parsed.providerId.toLowerCase()
          && m.modelId.toLowerCase() === parsed.modelId.toLowerCase(),
      );
      if (byName) return byName;
      return { id: `${parsed.providerId}/${parsed.modelId}`, providerId: parsed.providerId, providerName: parsed.providerId, modelId: parsed.modelId, label: requestedModel };
    }
    // 仅给模型名（例如 "k3.1-pro"）
    const byModel = models.find((m) => m.modelId.toLowerCase() === String(requestedModel).trim().toLowerCase());
    if (byModel) return byModel;
  }
  return pickPreferredZCodeModel(models, preferProvider);
}

/** 构造 0600 临时 provider_config.json（包含所选模型与 reasoningLevel，进程退出立即删除）。 */
function buildTempPersonalConfig(dataDir, sel, reasoning = 'high') {
  fs.mkdirSync(HOME, { recursive: true });
  const out = path.join(HOME, `cr-zcode-model-${process.pid}-${Date.now()}.json`);
  const srcPath = path.join(dataDir, 'v2', 'provider_config.json');
  const raw = fs.readFileSync(srcPath, 'utf8');
  const cfg = JSON.parse(raw);
  const c = cfg.config || (cfg.config = {});
  const rules = Array.isArray(c.providerConfigRules?.providerRules) ? c.providerConfigRules.providerRules : [];
  const rule = sel ? rules.find((r) => r.providerId === sel.providerId) : null;
  if (rule && sel) {
    rule.config = { ...(rule.config || {}) };
    rule.config.modelOrder = [
      sel.modelId,
      ...(Array.isArray(rule.config.modelOrder) ? rule.config.modelOrder : []).filter((m) => m !== sel.modelId),
    ];
    c.providerConfigRules = { ...(c.providerConfigRules || {}), providerRules: [rule] };
    c.providerOrder = [sel.providerId];
    const rLevel = ['low', 'high', 'max'].includes(String(reasoning || '').toLowerCase()) ? String(reasoning).toLowerCase() : 'high';
    c.defaultModelSelection = {
      providerId: sel.providerId,
      modelId: sel.modelId,
      options: { reasoningLevel: rLevel },
    };
  }
  fs.writeFileSync(out, JSON.stringify(cfg), { encoding: 'utf8', mode: 0o600 });
  return out;
}

function runZCodeProcess(cli, args, { cwd, env, timeoutMs }) {
  return new Promise((resolve) => {
    const started = Date.now();
    let stdout = '';
    let stderr = '';
    let settled = false;
    const finish = (res) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ ...res, durationMs: Date.now() - started });
    };
    const nodeBin = process.execPath;
    const runEnv = { ...env };
    if (/electron|zcode(\.exe)?$/i.test(nodeBin)) runEnv.ELECTRON_RUN_AS_NODE = '1';
    else delete runEnv.ELECTRON_RUN_AS_NODE;

    let child;
    try {
      child = spawn(nodeBin, [cli.cjs, ...args], {
        cwd: cwd || os.tmpdir(),
        env: runEnv,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (e) {
      return finish({ ok: false, code: -1, stdout: '', stderr: String(e?.message || e), timedOut: false });
    }
    child.stdout?.setEncoding('utf8');
    child.stderr?.setEncoding('utf8');
    child.stdout?.on('data', (chunk) => { stdout += chunk; });
    child.stderr?.on('data', (chunk) => { stderr += chunk; });
    child.on('error', (err) => finish({ ok: false, code: -1, stdout, stderr: `${stderr}\n${err?.message || err}`.trim(), timedOut: false }));
    child.on('close', (code) => finish({ ok: code === 0, code: code ?? -1, stdout, stderr, timedOut: false }));

    const timer = setTimeout(() => {
      try {
        if (process.platform === 'win32' && child.pid) {
          spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
        } else {
          child.kill('SIGTERM');
        }
      } catch { /* ignore */ }
      finish({ ok: false, code: -1, stdout, stderr: `${stderr}\nZCode 复核超时（>${Math.round(timeoutMs / 1000)}s）`.trim(), timedOut: true });
    }, Math.max(10000, timeoutMs || 180000));
  });
}

export const zcodeRunner = {
  id: 'zcode',
  label: 'ZCode CLI',
  shortLabel: 'ZCode',
  status: 'implemented',
  supportsReasoningFlag: true,
  description: '调用本机 ZCode 无头 CLI（只读护栏 + 禁用写入工具），支持 Kimi / DeepSeek / MiniMax 等已配置模型',

  async probe({ refresh = false } = {}) {
    if (!refresh && probeCache.data && Date.now() - probeCache.at < PROBE_TTL_MS) {
      return probeCache.data;
    }
    const cli = findCli();
    if (cli.error) {
      const out = {
        id: this.id,
        label: this.label,
        status: this.status,
        installed: false,
        available: false,
        version: '',
        bin: '',
        models: [],
        recommended: { l2: '', l3: '', fallback: '' },
        reason: cli.error,
      };
      probeCache = { at: Date.now(), data: out };
      return out;
    }
    const inv = listHeadlessModels();
    const models = (inv.models || []).map((m) => ({
      id: m.id,
      label: m.label,
      providerId: m.providerId,
      providerName: m.providerName,
      modelId: m.modelId,
    }));
    const prefKimi = pickPreferredZCodeModel(models, 'kimi');
    const fallback = models.find((m) => !prefKimi || m.id !== prefKimi.id)?.id || '';
    const available = models.length > 0;
    const out = {
      id: this.id,
      label: this.label,
      status: this.status,
      installed: true,
      available,
      version: '',
      bin: cli.cjs,
      models,
      account_plans: inv.account_plans || [],
      recommended: {
        l2: prefKimi?.id || '',
        l3: prefKimi?.id || '',
        fallback,
      },
      reason: available
        ? `已就绪，探测到 ${models.length} 个无头可用模型${prefKimi ? `（首选推荐：${prefKimi.label}）` : ''}`
        : '未在 ZCode provider_config.json 中找到已配置 API Key 的可用模型（account:* 登录态暂不支持直接无头调用，请在 ZCode 配置 Kimi / DeepSeek / MiniMax API Key）',
    };
    probeCache = { at: Date.now(), data: out };
    return out;
  },

  async run({ prompt, promptFile, cwd, matterDir, model, preferProvider = 'kimi', reasoning = 'high', timeoutMs = 180000 }) {
    const cli = findCli();
    if (cli.error) {
      return { ok: false, errorCode: 'RUNNER_NOT_INSTALLED', error: cli.error, durationMs: 0 };
    }
    const sel = resolveModelSelection(model, preferProvider);
    if (!sel) {
      return {
        ok: false,
        errorCode: 'CROSS_REVIEW_NO_MODEL',
        error: 'ZCode 无头 CLI 未找到可用模型，请在工作台「设置 → 交叉复核」中选择本机已配置 API Key 的模型（如 Kimi）',
        durationMs: 0,
      };
    }
    const dataDir = zcodeDataDir();
    const builtin = builtinProviderConfig(cli.root);
    let tmpCfg = '';
    try {
      tmpCfg = buildTempPersonalConfig(dataDir, sel, reasoning);
    } catch (e) {
      return { ok: false, errorCode: 'CROSS_REVIEW_CONFIG_ERROR', error: `构造 ZCode 模型配置失败：${e?.message || e}`, durationMs: 0 };
    }

    const instruction = promptFile
      ? `请只读读取复核任务包文件「${promptFile}」，严格按照其中规范完成独立法律交叉复核。禁止修改或创建任何文件，最后仅输出一个符合要求的纯 JSON 对象（不要加多余说明）。`
      : String(prompt || '').trim();

    const args = [
      '--prompt', instruction,
      '--cwd', matterDir || cwd || os.tmpdir(),
      '--mode', 'plan',
      '--disallowed-tools', 'Edit Write MultiEdit ApplyPatch NotebookEdit',
      '--toolsearch-mode', 'off',
    ];
    const env = {
      ...process.env,
      LAWDESK_HEADLESS: '1',
      LAWDESK_DRAFT: '1',
      LAWDESK_CROSS_REVIEW: '1',
      LAWDESK_DRAFT_ROOT: matterDir || cwd || os.tmpdir(),
      ZCODE_PERSONAL_PROVIDER_CONFIG_FILE: tmpCfg,
      ZCODE_DATA_BASE_DIR: dataDir,
    };
    if (builtin) env.ZCODE_BUILTIN_PROVIDER_CONFIG_FILE = builtin;

    try {
      const res = await runZCodeProcess(cli, args, { cwd: matterDir || cwd || os.tmpdir(), env, timeoutMs });
      if (res.timedOut) {
        return { ok: false, errorCode: 'CROSS_REVIEW_TIMEOUT', error: `ZCode 复核超时（>${Math.round(timeoutMs / 1000)}s）`, raw: res.stdout, stderr: res.stderr, model: sel.label || sel.id, durationMs: res.durationMs };
      }
      if (!res.ok) {
        const msg = (res.stderr || res.stdout || `退出码 ${res.code}`).trim();
        const auth = /api\s*key|401|403|unauthorized|Select a model/i.test(msg);
        const quota = /quota|rate\s*limit|429|余额/i.test(msg);
        return {
          ok: false,
          errorCode: auth ? 'CROSS_REVIEW_AUTH_REQUIRED' : quota ? 'CROSS_REVIEW_QUOTA_EXCEEDED' : 'CROSS_REVIEW_FAILED',
          error: msg.slice(0, 400),
          raw: res.stdout,
          stderr: res.stderr,
          model: sel.label || sel.id,
          durationMs: res.durationMs,
        };
      }
      return {
        ok: true,
        raw: res.stdout,
        stderr: res.stderr,
        model: sel.label || sel.id,
        reasoning: reasoning || 'high',
        durationMs: res.durationMs,
      };
    } finally {
      try { if (tmpCfg) fs.rmSync(tmpCfg, { force: true }); } catch { /* ignore */ }
    }
  },

  async ping({ model, preferProvider = 'kimi', reasoning = 'high', timeoutMs = 45000 } = {}) {
    const res = await this.run({
      prompt: '请不要调用任何工具，仅原样回复 OK 两个字母。',
      cwd: os.tmpdir(),
      model,
      preferProvider,
      reasoning,
      timeoutMs,
    });
    return {
      ok: res.ok && String(res.raw || '').trim().length > 0,
      model: res.model || model || '',
      durationMs: res.durationMs || 0,
      reply: String(res.raw || '').trim().slice(0, 80),
      error: res.ok ? '' : String(res.error || '').slice(0, 240),
    };
  },
};
