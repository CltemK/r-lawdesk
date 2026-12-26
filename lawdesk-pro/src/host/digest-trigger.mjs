// 每日简报触发器：每个自然日第一次打开 ZCode（＝启动器启动）时，替「每日邮件微信简报」自动化任务跑一轮。
//
// 为什么由启动器做：ZCode CLI 没有「触发某条自动化」的命令，原生 cron 只能定时（本机 11:00，电脑没开就 skip）。
// 做法是把自动化的 prompt/工作区/模型从 tasks-index.sqlite（只读）里取出来，用无头 zcode CLI 复跑同一任务——
// 单一事实源在自动化任务本身，这里不含 prompt 副本。无头调用方式照 90-平台层/ycplatform/agent/zcode.py 的成熟做法。
//
// 防重复（三层，触发前依次检查）：当天产物已出（当天归档有 PNG，或根目录当天写了 caption / briefing 正文）→ 当天 automation_runs 已有
// 成功运行 → state 里当天已在跑/已触发。手动「立即生成」用 force=true 绕过前两类。
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { zcodeDataCandidates } from './zcode-index.mjs';
import { findZcode } from './paths.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const HOME = process.env.LAWDESK_HOME || path.join(os.homedir(), '.zcode', 'r-lawdesk');
const LOG_FILE = () => path.join(HOME, 'digest-run.log');
const RUN_TIMEOUT_MS = 45 * 60 * 1000; // 真实一轮约 10-15 分钟；超时只是不再盯，进程照跑
const WATCH_MS = 60 * 1000;
const importAbs = (p) => import(pathToFileURL(p).href);

const pad2 = (n) => String(n).padStart(2, '0');
const localYmd = (d = new Date()) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;

let watchTimer = null;

/** 触发状态里的进程还活着吗（state.pid 存在才查；detached 子进程的 pid 在退出后仍可探测）。 */
function runAlive(pid) {
  if (!pid || !Number.isInteger(pid)) return null; // 未知（旧 state 没记 pid）
  try { process.kill(pid, 0); return true; } catch (e) { return e?.code === 'EPERM' ? true : false; }
}

/** 只读打开候选库里第一个有「简报」自动化的 tasks-index.sqlite，返回 { dbFile, row }。 */
async function findDigestAutomation() {
  let DatabaseSync;
  try { ({ DatabaseSync } = await import('node:sqlite')); } catch { return { error: '本机 Node 无 node:sqlite，读不了自动化任务' }; }
  for (const dir of zcodeDataCandidates()) {
    const f = path.join(dir, 'v2', 'tasks-index.sqlite');
    if (!fs.existsSync(f)) continue;
    let db;
    try { db = new DatabaseSync(f, { readOnly: true }); } catch { continue; }
    try {
      // 任务只要存在就认（enabled=0/paused 也认）——用户停用 11:00 定时是防双跑，不是要废掉首开触发
      // （2026-11-16 实证：0.4.39 只查启用中，用户停用定时后首开触发跟着死了，三天没简报）。
      // 开关位只属于原生 cron；首开触发的让路靠查重（当日产物/当日成功运行/state 在跑）。
      const row = db.prepare(
        'SELECT automation_id, title, prompt, mode, workspace_path, model_selection FROM automations WHERE title LIKE ? ORDER BY updated_at DESC LIMIT 1',
      ).get('%简报%');
      if (row) {
        const runs = db.prepare('SELECT scheduled_at, outcome FROM automation_runs WHERE automation_id=? ORDER BY scheduled_at DESC LIMIT 8').all(row.automation_id);
        return { dbFile: f, row, runs };
      }
    } catch { /* 表不存在等：换下一个候选 */ } finally { try { db.close(); } catch { /* */ } }
  }
  return { error: '没找到「每日邮件微信简报」自动化任务（可能已被删除）' };
}

/** 当天是否已有成功运行（原生 11:00 定时先跑过 → 首开触发让路）。 */
function succeededToday(runs) {
  const today = localYmd();
  return (runs || []).some((r) => r.outcome === 'succeeded' && localYmd(new Date(Number(r.scheduled_at) || 0)) === today);
}

/** 把所选模型排到个人 provider 配置首位（无头新会话取「排第一」的模型；照 zcode.py 的 env 覆盖做法）。
 *  返回值必须带 file：CLI 的 prepareCliProviderRuntimeEnv 要求 BUILTIN 与 PERSONAL 两个 env 同时在才跳过
 *  文件查找——个人文件写不出也要落一份原样副本（2026-11-14 首触发实证：缺任一都会去搜
 *  provider/zcode-builtin.json 并抛「无法定位」）。 */
function writeModelOverride(dbFile, modelSelection) {
  const out = path.join(HOME, 'digest-model.json');
  try {
    const src = path.join(path.dirname(path.dirname(dbFile)), 'v2', 'provider_config.json'); // dbFile=<dir>/v2/tasks-index.sqlite
    const cfg = JSON.parse(fs.readFileSync(src, 'utf8'));
    const sel = JSON.parse(modelSelection || 'null');
    const providerId = String(sel?.providerId || '');
    const modelId = String(sel?.modelId || '');
    let guessed = false;
    if (providerId && modelId) {
      const c = cfg.config || {};
      c.providerOrder = [...(c.providerOrder || [])];
      const rules = c.providerConfigRules?.providerRules || [];
      const rule = rules.find((r) => r.providerId === providerId);
      if (rule) {
        // 手动/模板提供商：modelOrder 提到首位 + providerOrder 提到首位
        rule.config = { ...(rule.config || {}) };
        rule.config.modelOrder = [modelId, ...(rule.config.modelOrder || []).filter((m) => m !== modelId)];
        c.providerOrder = [providerId, ...c.providerOrder.filter((p) => p !== providerId)];
      } else {
        // account:* 登录态提供商不在这份文件里：只能试着把它排到 providerOrder 首位，CLI 认不认以 digest-run.log 为准
        c.providerOrder.unshift(providerId);
        guessed = true;
      }
    }
    fs.mkdirSync(HOME, { recursive: true });
    fs.writeFileSync(out, JSON.stringify(cfg), 'utf8');
    if (!providerId || !modelId) return { file: out, note: '自动化未指定模型，用默认模型跑' };
    return { file: out, providerId, modelId, guessed };
  } catch (e) {
    // 原文件读不到也不能没有个人配置文件：写一份空壳（CLI 走默认模型）
    try {
      fs.mkdirSync(HOME, { recursive: true });
      fs.writeFileSync(out, JSON.stringify({ schemaVersion: 1, config: {} }), 'utf8');
      return { file: out, note: `模型覆盖没写成（${e?.message || e}），空配置兜底` };
    } catch { return { note: `个人配置文件彻底没写成（${e?.message || e}）` }; }
  }
}

/** CLI 的内置 provider 配置（Electron-as-node 走 SEA 分支会去找 <glm>/provider/zcode-builtin.json，
 *  本机实际装在 <ZCode>/resources/config/provider/——直接用 env 指过去，跳过它的目录猜测）。 */
function builtinProviderConfig(cliExeDir) {
  for (const p of [
    path.join(cliExeDir, 'resources', 'config', 'provider', 'zcode-builtin.json'),
    path.join(cliExeDir, 'resources', 'glm', 'provider', 'zcode-builtin.json'),
  ]) {
    try { if (fs.existsSync(p)) return p; } catch { /* */ }
  }
  return '';
}

/** 找无头 CLI：LAWDESK_ZCODE_CLI（zcode.cjs 或 exe）→ ZCode 安装位 resources/glm/zcode.cjs。 */
function findCli() {
  const custom = process.env.LAWDESK_ZCODE_CLI;
  if (custom && fs.existsSync(custom)) return { exe: custom, isCjs: !/\.exe$/i.test(custom) };
  try {
    const cjs = path.join(path.dirname(findZcode()), 'resources', 'glm', 'zcode.cjs');
    if (fs.existsSync(cjs)) return { exe: cjs, isCjs: true };
  } catch { /* findZcode 抛错走下面 */ }
  return { error: '找不到无头 CLI（可用 LAWDESK_ZCODE_CLI 指到 zcode.cjs）' };
}

/** 盯产物与子进程：出了今日产物或子进程退出即收口，不再干等 45 分钟导致一直显示「生成中」。 */
function watchCompletion(log, mod, { child = null, pid = null, force = false } = {}) {
  if (watchTimer) clearInterval(watchTimer);
  const t0 = Date.now();
  let settled = false;
  const stop = () => {
    settled = true;
    if (watchTimer) { clearInterval(watchTimer); watchTimer = null; }
  };
  const onExit = (code = null) => {
    if (settled) return;
    stop();
    try {
      const d = mod.digestInfo();
      if (d.today_done) {
        mod.updateDigestState({ phase: 'done', finished_at: Date.now(), error: '' });
        log('简报进程已结束，今日产物已就绪');
      } else {
        const msg = code ? `简报进程异常退出（code ${code}）` : '简报进程已退出但未生成今日产物';
        mod.updateDigestState({ phase: 'error', finished_at: Date.now(), error: msg });
        log(`简报未生成今日产物：${msg}`);
      }
    } catch { /* */ }
  };
  child?.once?.('exit', (code) => onExit(code));
  watchTimer = setInterval(() => {
    if (settled) return;
    try {
      if (pid && runAlive(pid) === false) { onExit(null); return; }
      const d = mod.digestInfo();
      if (!force && d.today_done) {
        stop();
        mod.updateDigestState({ phase: 'done', finished_at: Date.now(), error: '' });
        log('简报产物已出，触发流程结束');
      } else if (Date.now() - t0 > RUN_TIMEOUT_MS) {
        stop();
        mod.updateDigestState({ phase: 'timeout' });
        log('简报 45 分钟未出产物（进程仍在跑，不再盯）');
      }
    } catch { /* 扫描失败下轮再试 */ }
  }, WATCH_MS);
  watchTimer.unref?.();
}

/**
 * 首开/手动触发入口。
 * @returns {{action:'skipped'|'triggered'|'error', reason?:string, ...}} 给调用方（启动器日志 / helper 端点）回执。
 */
export async function maybeTriggerDailyDigest({ log = () => {}, force = false, dryRun = false } = {}) {
  const { digestInfo, updateDigestState, digestDir } = await importAbs(
    path.resolve(here, '..', '..', '..', 'r-lawdesk', 'mcp', 'lib', 'digest.mjs'),
  );
  if (!digestDir()) return { action: 'skipped', reason: '简报功能未启用（未在设置里配置 digest_dir）' };
  const today = localYmd();
  const d = digestInfo();
  if (d.today_done && !force) {
    if (d.state?.phase === 'running') updateDigestState({ phase: 'done', finished_at: Date.now() });
    return { action: 'skipped', reason: '今日简报已生成' };
  }
  // 「正在跑」的拦截对 force 也生效：今天首开触发已在跑时再手动重跑＝两个无头进程并行、
  // 产物文件互踩、推送通道发两条（2026-11-16 实证）。真要重跑先等它跑完（或杀进程）。
  if (d.state?.last_trigger === today && d.state?.phase === 'running') {
    const alive = runAlive(d.state?.pid);
    if (alive === true) return { action: 'skipped', reason: '今日已在生成中（若确认卡死，先结束该进程再重跑）' };
    // 进程已死（首轮 SEA 分支死亡的实证路径）：落 error 后放行重触发；旧 state 没记 pid（null）时按已死处理
    updateDigestState({ phase: 'error', error: alive === false ? '上轮进程已退出且未出产物' : '上轮进程状态未知，重触发' });
    log('简报：上轮 running 状态的进程不在了，落 error 并重触发');
  }
  const auto = await findDigestAutomation();
  if (auto.error) {
    log(`简报触发跳过：${auto.error}`);
    updateDigestState({ phase: 'error', error: auto.error, error_at: Date.now() }); // 面板简报卡/设置页依赖自检据此提示
    return { action: 'error', reason: auto.error };
  }
  if (!force && succeededToday(auto.runs)) return { action: 'skipped', reason: '原生自动化今天已成功运行过' };

  const plan = { automation: auto.row.title, workspace: auto.row.workspace_path, mode: auto.row.mode || 'yolo' };
  if (dryRun) return { action: 'skipped', reason: 'dry-run', plan };
  const cli = findCli();
  if (cli.error) {
    log(`简报触发失败：${cli.error}`);
    updateDigestState({ phase: 'error', error: cli.error, error_at: Date.now() });
    return { action: 'error', reason: cli.error };
  }
  const model = writeModelOverride(auto.dbFile, auto.row.model_selection);
  if (model.note) log(model.note); else log(`模型覆盖：${model.providerId}/${model.modelId}${model.guessed ? '（account 提供商，排序是否生效以 log 为准）' : ''}`);
  const builtin = builtinProviderConfig(path.dirname(path.dirname(path.dirname(cli.exe)))); // cli.exe 在 <ZCode>/resources/glm/ 下
  if (!builtin) log('简报：没找到 zcode-builtin.json，CLI 可能报「无法定位 Built-in Provider Config」');

  fs.mkdirSync(HOME, { recursive: true });
  const env = { ...process.env };
  // 启动器可能借 ZCode 运行时（Electron）跑：zcode.cjs 要用 node 语义执行；纯 node 则不能带这个变量
  if (/\.exe$/i.test(process.execPath) && !cli.isCjs) {
    // CLI 本身是 exe（自定义部署），不借 node
    delete env.ELECTRON_RUN_AS_NODE;
  } else if (cli.isCjs) {
    if (/electron|zcode\.exe$/i.test(process.execPath)) env.ELECTRON_RUN_AS_NODE = '1';
    else delete env.ELECTRON_RUN_AS_NODE;
  }
  // 两个 provider env 同时在，CLI 才跳过对 provider/zcode-builtin.json 的目录查找（2026-11-14 实证）
  if (builtin) env.ZCODE_BUILTIN_PROVIDER_CONFIG_FILE = builtin;
  if (model.file) env.ZCODE_PERSONAL_PROVIDER_CONFIG_FILE = model.file;
  // 无头会话与桌面端同一数据目录（真实库在 dataBaseDir，不是 %USERPROFILE%\.zcode）
  env.ZCODE_DATA_BASE_DIR = path.dirname(path.dirname(auto.dbFile));

  const stamp = new Date().toISOString();
  let child = null;
  let pid = null;
  const fd = fs.openSync(LOG_FILE(), 'a');
  fs.writeSync(fd, `\n===== ${stamp} 首开触发 ${auto.row.title} =====\n`);
  try {
    const argv = cli.isCjs
      ? [process.execPath, cli.exe, '--prompt', auto.row.prompt, '--cwd', auto.row.workspace_path, '--mode', plan.mode, '--json']
      : [cli.exe, '--prompt', auto.row.prompt, '--cwd', auto.row.workspace_path, '--mode', plan.mode, '--json'];
    child = spawn(argv[0], argv.slice(1), { detached: true, stdio: ['ignore', fd, fd], windowsHide: true, env });
    pid = child.pid;
    child.unref();
  } finally { try { fs.closeSync(fd); } catch { /* */ } }
  updateDigestState({ last_trigger: today, phase: 'running', started_at: Date.now(), pid, error: '' });
  watchCompletion(log, { digestInfo, updateDigestState }, { child, pid, force });
  log(`已触发无头简报任务（工作区 ${auto.row.workspace_path}），日志 ${LOG_FILE()}`);
  return { action: 'triggered', ...plan };
}
