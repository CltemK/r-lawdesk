// 无头 ZCode 会话：用 ZCode 自带 CLI（<安装目录>/resources/glm/zcode.cjs）在后台跑一轮。
// 启动方式与 lawdesk-pro/src/host/digest-trigger.mjs（每日简报首开触发，真机跑通）一致；插件安装时只带 r-lawdesk/，
// 不能跨包引用，所以这里是插件自包含的一份：
//   node zcode.cjs --prompt <任务> --cwd <工作区> --mode yolo --json
//   env：ZCODE_BUILTIN_PROVIDER_CONFIG_FILE + ZCODE_PERSONAL_PROVIDER_CONFIG_FILE 两个都在 CLI 才不去猜 provider 目录（2026-11-14 实证）；
//        ZCODE_DATA_BASE_DIR 与桌面端同一数据目录（会话才出现在 ZCode 侧栏）。
// 子代理（2026-11-28 实证）：无头 CLI 的 Provider Registry 里没有任何 `account:` 前缀的 provider（那是应用内登录账号的注册方式），
//   代理定义（~/.zcode/agents/*.md）的 model 钉成 `account:…/…` 时，应用里能派、无头会话里报「Provider Registry 中不存在 Provider」。
//   代理要么不钉 model（继承会话默认，插件自带的就是这样），要么钉非 `account:` 前缀的 provider，并留意该账号额度。
// 无头没人点「允许」，只能 yolo；安全边界由调用方加的环境变量 + 插件 PreToolUse 钩子（hooks/draft-guard.mjs）把守。
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { HOME } from './store.mjs';
import { tasksDbFile } from './zcode-sessions.mjs';

function zcodeExeCandidates() {
  const home = os.homedir();
  if (process.platform === 'win32') {
    const lad = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
    const pf = process.env.ProgramFiles || 'C:\\Program Files';
    return [path.join(lad, 'Programs', 'ZCode', 'ZCode.exe'), path.join(pf, 'ZCode', 'ZCode.exe'), 'D:\\Program Files\\ZCode\\ZCode.exe', 'D:\\ZCode\\ZCode.exe', 'C:\\ZCode\\ZCode.exe'];
  }
  if (process.platform === 'darwin') return ['/Applications/ZCode.app/Contents/MacOS/ZCode', path.join(home, 'Applications', 'ZCode.app', 'Contents', 'MacOS', 'ZCode')];
  return ['/opt/ZCode/zcode', '/usr/lib/zcode/zcode', '/usr/share/zcode/zcode', path.join(home, '.local', 'share', 'ZCode', 'zcode')];
}

/** 找 CLI：LAWDESK_ZCODE_CLI（zcode.cjs）→ LAWDESK_ZCODE_PATH / 常见安装位的 ZCode 可执行文件旁 resources/glm/zcode.cjs。 */
export function findCli() {
  const custom = process.env.LAWDESK_ZCODE_CLI;
  if (custom && fs.existsSync(custom)) return { cjs: custom, root: path.dirname(path.dirname(path.dirname(custom))) };
  for (const exe of [process.env.LAWDESK_ZCODE_PATH, ...zcodeExeCandidates()].filter(Boolean)) {
    let d = path.dirname(exe);
    for (let i = 0; i < 3; i++) {
      for (const sub of [['resources', 'glm'], ['Contents', 'Resources', 'glm'], ['Resources', 'glm']]) {
        const cjs = path.join(d, ...sub, 'zcode.cjs');
        if (fs.existsSync(cjs)) return { cjs, root: path.dirname(path.dirname(path.dirname(cjs))) };
      }
      d = path.dirname(d);
    }
  }
  return { error: '找不到 ZCode 的命令行（resources/glm/zcode.cjs）。ZCode 装在非默认位置的话，设环境变量 LAWDESK_ZCODE_PATH 指向 ZCode.exe' };
}

function builtinProviderConfig(root) {
  for (const p of [path.join(root, 'resources', 'config', 'provider', 'zcode-builtin.json'), path.join(root, 'resources', 'glm', 'provider', 'zcode-builtin.json')]) {
    if (fs.existsSync(p)) return p;
  }
  return '';
}

/** 解析模型引用：支持 "providerId/modelId" 或 { providerId, modelId }。 */
export function parseModelRef(model) {
  if (!model) return null;
  if (typeof model === 'object') {
    const providerId = String(model.providerId || '').trim();
    const modelId = String(model.modelId || '').trim();
    return providerId && modelId ? { providerId, modelId } : null;
  }
  const s = String(model).trim();
  const i = s.indexOf('/');
  if (i <= 0 || i === s.length - 1) return null;
  const providerId = s.slice(0, i).trim();
  const modelId = s.slice(i + 1).trim();
  return providerId && modelId ? { providerId, modelId } : null;
}

/**
 * 列出无头 CLI 可用的模型（来自 ZCode 的 v2/provider_config.json，仅含已配置 API Key 且未停用的模型；
 * 跳过 account:* 登录态提供商——无头 CLI 的 Provider Registry 里没有它）。绝不返回任何 API Key。
 */
const zcodeDataDir = (override) => override || (process.env.LAWDESK_ZCODE_DATA_DIR || '').trim() || path.dirname(path.dirname(tasksDbFile()));

const PLAN_LABELS = {
  'builtin:bigmodel-coding-plan': '智谱 GLM 个人套餐',
  'builtin:zai-coding-plan': 'Z.AI 个人套餐',
  'builtin:bigmodel-start-plan': '智谱 Start 套餐',
  'builtin:zai-start-plan': 'Z.AI Start 套餐',
};

function detectAccountPlans(dir) {
  try {
    const cpc = JSON.parse(fs.readFileSync(path.join(dir, 'v2', 'coding-plan-cache.json'), 'utf8'));
    const items = cpc?.entryStatus?.items || {};
    return Object.entries(items)
      .filter(([, v]) => v?.status === 'available')
      .map(([k]) => PLAN_LABELS[k] || k);
  } catch {
    return [];
  }
}

export function listHeadlessModels(dataDir) {
  try {
    const dir = zcodeDataDir(dataDir);
    const account_plans = detectAccountPlans(dir);
    const cfg = JSON.parse(fs.readFileSync(path.join(dir, 'v2', 'provider_config.json'), 'utf8'));
    const c = cfg?.config || {};
    const rules = Array.isArray(c.providerConfigRules?.providerRules) ? c.providerConfigRules.providerRules : [];
    const byId = new Map(rules.map((r) => [r.providerId, r]));
    const order = [...(Array.isArray(c.providerOrder) ? c.providerOrder : []), ...rules.map((r) => r.providerId)];
    const seenProv = new Set();
    const disabled = new Set();
    for (const k of ['providerModelRules', 'manualProviderModelRules']) {
      for (const mr of c.modelConfigRules?.[k] || []) {
        if (mr?.config?.enabled === false && mr.providerId && mr.modelId) disabled.add(`${mr.providerId}\0${mr.modelId}`);
      }
    }
    const models = [];
    for (const pid of order) {
      if (!pid || seenProv.has(pid) || String(pid).startsWith('account:')) continue;
      seenProv.add(pid);
      const r = byId.get(pid);
      if (!r || !String(r.config?.access?.apiKey || '').trim()) continue;
      const pName = String(r.providerName || pid).trim();
      const rawModels = [...(Array.isArray(r.config?.modelOrder) ? r.config.modelOrder : []), ...(Array.isArray(r.config?.personalModelIds) ? r.config.personalModelIds : [])];
      const seenMod = new Set();
      for (const mid of rawModels) {
        const m = String(mid || '').trim();
        if (!m || seenMod.has(m) || disabled.has(`${pid}\0${m}`)) continue;
        seenMod.add(m);
        models.push({ id: `${pid}/${m}`, providerId: pid, providerName: pName, modelId: m, label: `${pName} / ${m}`, isDefault: models.length === 0 });
      }
    }
    return { default: models[0] || null, models, account_plans };
  } catch {
    return { default: null, models: [], account_plans: [] };
  }
}

/** 清理超过 10 分钟的历史临时 headless-model-*.json，防明文 apiKey 长期残留磁盘。 */
function sweepStaleHeadlessConfigs() {
  try {
    const now = Date.now();
    for (const f of fs.readdirSync(HOME)) {
      if (!/^headless-model-\d+-\d+\.json$/.test(f)) continue;
      const fp = path.join(HOME, f);
      try {
        if (now - fs.statSync(fp).mtimeMs > 10 * 60 * 1000) fs.rmSync(fp, { force: true });
      } catch { /* */ }
    }
  } catch { /* */ }
}

/** 个人 provider 配置副本（写入 0600 临时文件，最小化只保留所选 provider，子进程退出即删）。 */
function personalProviderConfig(dataDir, model = null) {
  fs.mkdirSync(HOME, { recursive: true });
  sweepStaleHeadlessConfigs();
  const out = path.join(HOME, `headless-model-${process.pid}-${Date.now()}.json`);
  const sel = parseModelRef(model);
  try {
    const raw = fs.readFileSync(path.join(dataDir, 'v2', 'provider_config.json'), 'utf8');
    if (sel) {
      const cfg = JSON.parse(raw);
      const c = cfg.config || (cfg.config = {});
      const rules = Array.isArray(c.providerConfigRules?.providerRules) ? c.providerConfigRules.providerRules : [];
      const rule = rules.find((r) => r.providerId === sel.providerId);
      if (rule) {
        rule.config = { ...(rule.config || {}) };
        rule.config.modelOrder = [sel.modelId, ...(Array.isArray(rule.config.modelOrder) ? rule.config.modelOrder : []).filter((m) => m !== sel.modelId)];
        c.providerConfigRules = { ...(c.providerConfigRules || {}), providerRules: [rule] };
        c.providerOrder = [sel.providerId];
        fs.writeFileSync(out, JSON.stringify(cfg), { encoding: 'utf8', mode: 0o600 });
        return { file: out, applied: { providerId: sel.providerId, providerName: rule.providerName || sel.providerId, modelId: sel.modelId } };
      }
    }
    fs.writeFileSync(out, raw, { encoding: 'utf8', mode: 0o600 });
    return { file: out, applied: null };
  } catch {
    fs.writeFileSync(out, JSON.stringify({ schemaVersion: 1, config: {} }), { encoding: 'utf8', mode: 0o600 });
    return { file: out, applied: null };
  }
}

/** 进程还活着吗（detached 子进程退出后 pid 不再可探）。 */
export function pidAlive(pid) {
  if (!pid || !Number.isInteger(pid)) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e?.code === 'EPERM'; }
}

/**
 * 后台起一轮无头会话。返回 {ok, pid, log, model?, error}。
 * model：可选，"providerId/modelId" 或 { providerId, modelId }；留空用桌面端默认模型。
 * extraEnv：调用方的标记（如 LAWDESK_DRAFT），钩子据此限制本会话。omitEnv：排查用，去掉指定变量。spawnImpl 可注入（自检）。
 */
export function startHeadless({ prompt, cwd, model = null, extraEnv = {}, logName = 'headless-run.log', omitEnv = [] }, { spawnImpl = spawn, cli = findCli() } = {}) {
  if (cli.error) return { ok: false, error: cli.error };
  const dataDir = zcodeDataDir(); // <数据目录>/.zcode
  const builtin = builtinProviderConfig(cli.root);
  const pCfg = personalProviderConfig(dataDir, model);
  const env = { ...process.env, LAWDESK_HEADLESS: '1', ...extraEnv };
  if (/electron|zcode(\.exe)?$/i.test(process.execPath)) env.ELECTRON_RUN_AS_NODE = '1';
  else delete env.ELECTRON_RUN_AS_NODE;
  if (builtin) env.ZCODE_BUILTIN_PROVIDER_CONFIG_FILE = builtin;
  env.ZCODE_PERSONAL_PROVIDER_CONFIG_FILE = pCfg.file;
  env.ZCODE_DATA_BASE_DIR = dataDir; // 与简报触发器同一写法（真机跑通）
  for (const k of omitEnv) delete env[k]; // 排查用（scripts/subagent-try.mjs）：去掉某个变量看 CLI 怎么走
  const log = path.join(HOME, logName);
  fs.mkdirSync(HOME, { recursive: true });
  const fd = fs.openSync(log, 'a');
  const modelNote = pCfg.applied ? ` model=${pCfg.applied.providerName}/${pCfg.applied.modelId}` : '';
  fs.writeSync(fd, `\n===== ${new Date().toISOString()} 无头会话 cwd=${cwd}${modelNote} =====\n${builtin ? '' : '（没找到 zcode-builtin.json，CLI 可能报「无法定位 Built-in Provider Config」）\n'}`);
  try {
    const child = spawnImpl(process.execPath, [cli.cjs, '--prompt', prompt, '--cwd', cwd, '--mode', 'yolo', '--json'], { cwd, detached: true, stdio: ['ignore', fd, fd], windowsHide: true, env });
    child.on?.('exit', () => { try { fs.rmSync(pCfg.file, { force: true }); } catch { /* */ } });
    child.unref?.();
    return { ok: true, pid: child.pid || null, log, ...(pCfg.applied ? { model: pCfg.applied } : {}) };
  } catch (e) {
    return { ok: false, error: `起无头会话失败：${e?.message || e}`, log };
  } finally {
    try { fs.closeSync(fd); } catch { /* */ }
  }
}
