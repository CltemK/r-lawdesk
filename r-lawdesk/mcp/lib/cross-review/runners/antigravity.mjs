// r-lawdesk · 交叉复核 Runner 适配器：Antigravity CLI (agy)
// 只读无头调用：agy -p ... --mode plan --disable-slash-commands --output-format json --json-schema <file>
// 支持实时探测 `agy models` 供工作台设置页透明展示与选择。

import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const PROBE_TTL_MS = 5 * 60 * 1000;
let probeCache = { at: 0, data: null };

export function clearAntigravityProbeCache() {
  probeCache = { at: 0, data: null };
}

function findAgyBinary() {
  const envBin = String(process.env.LAWDESK_AGY_BIN || '').trim();
  if (envBin && fs.existsSync(envBin)) return envBin;
  const exts = process.platform === 'win32' ? ['.exe', '.cmd', ''] : [''];
  const pathDirs = String(process.env.PATH || '').split(path.delimiter).filter(Boolean);
  for (const dir of pathDirs) {
    for (const ext of exts) {
      const p = path.join(dir, `agy${ext}`);
      if (fs.existsSync(p)) return p;
    }
  }
  if (process.platform === 'win32') {
    const home = os.homedir();
    const candidates = [
      path.join(home, '.gemini', 'antigravity-cli', 'bin', 'agy.exe'),
      path.join(process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), 'Programs', 'Antigravity', 'agy.exe'),
      path.join(process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), 'Antigravity', 'agy.exe'),
    ];
    for (const c of candidates) if (fs.existsSync(c)) return c;
  }
  return '';
}

function stripAnsi(s) {
  return String(s || '').replace(/\x1B\[[0-9;]*[a-zA-Z]/g, '');
}

function parseModelsOutput(stdout) {
  const models = [];
  const seen = new Set();
  for (const line of stripAnsi(stdout).split(/\r?\n/)) {
    const s = line.trim();
    if (!s || /^fetching\b/i.test(s) || /^available\b/i.test(s)) continue;
    const m = s.match(/^([a-z0-9._:/-]+)\s+(.+)$/i);
    if (!m) continue;
    const id = m[1].trim();
    const label = m[2].trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    models.push({ id, label });
  }
  return models;
}

function pickDefaultModels(models) {
  if (!Array.isArray(models) || !models.length) {
    return { l2: 'gemini-4-neon-medium', l3: 'gemini-4-neon-high', fallback: 'gemini-4-carbon-high' };
  }
  const has = (id) => models.some((m) => m.id === id);
  const l2 = has('gemini-4-neon-medium')
    ? 'gemini-4-neon-medium'
    : (models.find((m) => /neon.*medium/i.test(m.id))?.id || models[0]?.id || 'gemini-4-neon-medium');
  const l3 = has('gemini-4-neon-high')
    ? 'gemini-4-neon-high'
    : (models.find((m) => /neon.*high/i.test(m.id))?.id || 'gemini-4-neon-high');
  const fallback = has('gemini-4-carbon-high')
    ? 'gemini-4-carbon-high'
    : (models.find((m) => /carbon/i.test(m.id))?.id || '');
  return { l2, l3, fallback };
}

function runProcess(bin, args, { cwd, env, timeoutMs }) {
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
    let child;
    try {
      child = spawn(bin, args, {
        cwd: cwd || os.tmpdir(),
        env,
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
      finish({ ok: false, code: -1, stdout, stderr: `${stderr}\n复核超时（>${Math.round(timeoutMs / 1000)}s）`.trim(), timedOut: true });
    }, Math.max(10000, timeoutMs || 150000));
  });
}

export const antigravityRunner = {
  id: 'antigravity',
  label: 'Antigravity CLI (agy)',
  shortLabel: 'Antigravity',
  status: 'implemented',
  supportsReasoningFlag: false, // agy 思考等级已编码在模型 ID（如 gemini-4-neon-medium / -high）
  description: '调用本机 agy CLI 在只读 plan 模式下执行异构复核（支持 JSON Schema 强约束）',

  async probe({ refresh = false } = {}) {
    if (!refresh && probeCache.data && Date.now() - probeCache.at < PROBE_TTL_MS) {
      return probeCache.data;
    }
    const bin = findAgyBinary();
    if (!bin) {
      const out = {
        id: this.id,
        label: this.label,
        status: this.status,
        installed: false,
        available: false,
        version: '',
        bin: '',
        models: [],
        recommended: { l2: 'gemini-4-neon-medium', l3: 'gemini-4-neon-high', fallback: 'gemini-4-carbon-high' },
        reason: '未在 PATH 或默认安装位找到 agy 可执行文件',
      };
      probeCache = { at: Date.now(), data: out };
      return out;
    }
    let version = '';
    try {
      const v = await execFileAsync(bin, ['--version'], { timeout: 6000, windowsHide: true });
      version = String(v.stdout || v.stderr || '').trim().split(/\r?\n/)[0] || '';
    } catch { /* ignore */ }

    let models = [];
    let modelErr = '';
    try {
      const r = await execFileAsync(bin, ['models'], { timeout: 25000, windowsHide: true });
      models = parseModelsOutput(r.stdout || r.stderr);
    } catch (e) {
      modelErr = String(e?.stderr || e?.message || e).trim().slice(0, 180);
    }

    const cliSettings = path.join(os.homedir(), '.gemini', 'antigravity-cli', 'settings.json');
    const available = models.length > 0 || fs.existsSync(cliSettings);
    const out = {
      id: this.id,
      label: this.label,
      status: this.status,
      installed: true,
      available,
      version,
      bin,
      models,
      recommended: pickDefaultModels(models),
      reason: available ? `已就绪${version ? `（v${version}）` : ''}，探测到 ${models.length} 个模型` : (modelErr || '尚未登录 agy（请先在终端运行 agy login）'),
    };
    probeCache = { at: Date.now(), data: out };
    return out;
  },

  async run({ prompt, promptFile, schemaFile, cwd, matterDir, model, timeoutMs = 150000 }) {
    const bin = findAgyBinary();
    if (!bin) {
      return { ok: false, errorCode: 'RUNNER_NOT_INSTALLED', error: '本机未安装 Antigravity CLI（agy）', durationMs: 0 };
    }
    const chosenModel = String(model || 'gemini-4-neon-medium').trim();
    const timeoutSec = Math.max(15, Math.min(600, Math.round(timeoutMs / 1000)));
    const instruction = promptFile
      ? `请使用只读工具读取复核任务包文件「${promptFile}」，严格按照其中的要求完成独立法律交叉复核，并仅输出符合 JSON Schema 的最终评审 JSON。`
      : String(prompt || '').trim();

    const args = [
      '-p', instruction,
      '--mode', 'plan',
      '--disable-slash-commands',
      '--output-format', 'json',
      '--model', chosenModel,
      '--print-timeout', `${timeoutSec}s`,
    ];
    if (schemaFile && fs.existsSync(schemaFile)) {
      args.push('--json-schema', schemaFile);
    }
    const addDirs = new Set();
    if (promptFile) addDirs.add(path.dirname(path.resolve(promptFile)));
    if (matterDir && fs.existsSync(matterDir)) addDirs.add(path.resolve(matterDir));
    for (const d of addDirs) args.push('--add-dir', d);

    const env = { ...process.env, LAWDESK_CROSS_REVIEW: '1' };
    const res = await runProcess(bin, args, { cwd: matterDir || cwd || os.tmpdir(), env, timeoutMs: timeoutMs + 10000 });
    if (res.timedOut) {
      return { ok: false, errorCode: 'CROSS_REVIEW_TIMEOUT', error: `Antigravity 复核超时（>${timeoutSec}s）`, raw: res.stdout, stderr: res.stderr, model: chosenModel, durationMs: res.durationMs };
    }
    if (!res.ok) {
      const msg = (res.stderr || res.stdout || `退出码 ${res.code}`).trim();
      const auth = /login|unauthenticated|auth|sign\s*in|401|403/i.test(msg);
      const quota = /quota|rate\s*limit|exhausted|429/i.test(msg);
      return {
        ok: false,
        errorCode: auth ? 'CROSS_REVIEW_AUTH_REQUIRED' : quota ? 'CROSS_REVIEW_QUOTA_EXCEEDED' : 'CROSS_REVIEW_FAILED',
        error: msg.slice(0, 400),
        raw: res.stdout,
        stderr: res.stderr,
        model: chosenModel,
        durationMs: res.durationMs,
      };
    }
    return {
      ok: true,
      raw: res.stdout,
      stderr: res.stderr,
      model: chosenModel,
      durationMs: res.durationMs,
    };
  },

  async ping({ model, timeoutMs = 35000 } = {}) {
    const bin = findAgyBinary();
    if (!bin) return { ok: false, errorCode: 'RUNNER_NOT_INSTALLED', error: '本机未找到 agy 可执行文件' };
    const chosenModel = String(model || 'gemini-4-neon-medium').trim();
    const args = [
      '-p', '仅回复 OK 两个字母，不要调用任何工具。',
      '--mode', 'plan',
      '--disable-slash-commands',
      '--output-format', 'text',
      '--model', chosenModel,
      '--print-timeout', `${Math.max(15, Math.round(timeoutMs / 1000))}s`,
    ];
    const res = await runProcess(bin, args, { cwd: os.tmpdir(), env: { ...process.env, LAWDESK_CROSS_REVIEW: '1' }, timeoutMs: timeoutMs + 5000 });
    return {
      ok: res.ok && String(res.stdout || '').trim().length > 0,
      model: chosenModel,
      durationMs: res.durationMs,
      reply: String(res.stdout || '').trim().slice(0, 80),
      error: res.ok ? '' : String(res.stderr || res.stdout || `退出码 ${res.code}`).trim().slice(0, 240),
    };
  },
};
