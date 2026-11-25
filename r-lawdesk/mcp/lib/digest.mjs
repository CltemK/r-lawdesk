// 昨日简报（「每日简报」自动化任务）产物扫描与触发状态。
//
// 产物约定（在设置 digest_dir 指定的目录里，自动化任务每轮落盘）：
//   caption_<跑批MMDD>.txt                     当日推送用的短摘要（简报卡正文）
//   briefing_<覆盖日MMDD>fullday.txt           全文详版
//   archive/<YYYYMMDD>-briefing/               当轮归档：day-*.timeline.json + briefing_*-fullday.png/.html/.pdf
// 状态文件 ~/.zcode/r-lawdesk/digest-state.json 由启动器（lawdesk-pro digest-trigger）写，这里只读。
//
// 日期一律本地时区字符串（不用 toISOString——东八区会早一天，11-08 的老坑）。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { HOME, getConfig, readJson, writeJsonAtomic, withFileLock } from './store.mjs';

const STATE_FILE = () => path.join(HOME, 'digest-state.json');

const pad2 = (n) => String(n).padStart(2, '0');
export function localYmd(d = new Date()) {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}
const compactToYmd = (s) => `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;

/** 简报目录：只在设置里显式配置 digest_dir 才启用（未设置/空＝关闭），不内置任何默认路径。 */
export function digestDir() {
  const { digest_dir } = getConfig();
  return typeof digest_dir === 'string' && digest_dir.trim() ? digest_dir.trim() : '';
}

export function readDigestState() {
  return readJson(STATE_FILE(), {}) || {};
}

/** 更新触发状态（锁内合并写，避免与轮询读撞写坏 JSON）。 */
export function updateDigestState(patch) {
  return withFileLock(STATE_FILE(), () => {
    const cur = readJson(STATE_FILE(), {}) || {};
    Object.assign(cur, patch);
    writeJsonAtomic(STATE_FILE(), cur);
    return cur;
  });
}

/** MMDD（无年份）＋跑批年份 → 完整日期；跨年（覆盖日晚于跑批日，如 0101 跑批覆盖 1231）回退一年。 */
function mmddWithRunYear(mmdd, runYmd) {
  const year = Number(runYmd.slice(0, 4));
  const guess = `${year}-${mmdd.slice(0, 2)}-${mmdd.slice(2, 4)}`;
  return guess > runYmd ? `${year - 1}-${mmdd.slice(0, 2)}-${mmdd.slice(2, 4)}` : guess;
}

/** 从归档目录推「覆盖日」：timeline.json 首事件日期优先，退回文件名 MMDD。 */
function coversDateOf(archDir, runYmd) {
  try {
    for (const name of fs.readdirSync(archDir)) {
      if (!/^day-.*\.timeline\.json$/i.test(name)) continue;
      const j = JSON.parse(fs.readFileSync(path.join(archDir, name), 'utf8'));
      const at = (j.events || []).map((e) => String(e.at || '')).find(Boolean);
      const d = at.slice(0, 10);
      if (/^\d{4}-\d{2}-\d{2}$/.test(d)) return d;
    }
  } catch { /* timeline 读不了走文件名 */ }
  try {
    const m = fs.readdirSync(archDir).map((n) => /^briefing_(\d+)[-.-]/.exec(n)).find(Boolean);
    if (!m) return '';
    const digits = m[1];
    if (digits.length === 8) return compactToYmd(digits);
    if (digits.length === 4) return mmddWithRunYear(digits, runYmd);
  } catch { /* */ }
  return '';
}

// ---------------------------------------------------------------- 依赖自检（设置页「简报依赖」）
// 工作台不安装也不调用这些工具（它们由用户自建的自动化任务 prompt 调用），这里只做本机可见性检查，
// 让用户知道缺哪一样：产物目录 / 标题带「简报」的自动化任务 / himalaya 邮件 / 微信记录工具。

/** PATH 上找可执行文件（Windows 按 PATHEXT 补后缀）。 */
function whichCmd(name) {
  const exts = process.platform === 'win32'
    ? (process.env.PATHEXT || '.EXE;.CMD;.BAT;.COM').split(';').filter(Boolean)
    : [''];
  for (const dir of String(process.env.PATH || '').split(path.delimiter)) {
    if (!dir) continue;
    for (const ext of exts) {
      for (const e of process.platform === 'win32' ? [ext.toLowerCase(), ext.toUpperCase()] : [ext]) {
        const p = path.join(dir.replace(/^"|"$/g, ''), name + e);
        try { if (fs.statSync(p).isFile()) return p; } catch { /* */ }
      }
    }
  }
  return '';
}

/** himalaya 配置文件候选：HIMALAYA_CONFIG → %APPDATA%\himalaya → ~/.config/himalaya → ~/.himalayarc。 */
function himalayaConfig() {
  const home = os.homedir();
  const cands = [
    process.env.HIMALAYA_CONFIG,
    process.env.APPDATA && path.join(process.env.APPDATA, 'himalaya', 'config.toml'),
    path.join(process.env.XDG_CONFIG_HOME || path.join(home, '.config'), 'himalaya', 'config.toml'),
    path.join(home, '.himalayarc'),
  ].filter(Boolean);
  for (const p of cands) { try { if (fs.statSync(p).isFile()) return { found: p, cands }; } catch { /* */ } }
  return { found: '', cands };
}

/**
 * 简报依赖清单。status：ok 就绪 / warn 缺失或有问题 / manual 无法自动检测、需自行确认。
 * 不读任何邮件/聊天内容，只看文件与命令在不在。
 */
export function digestDeps() {
  const dir = digestDir();
  const st = readDigestState();
  const items = [];

  let dirOk = false;
  if (dir) { try { dirOk = fs.statSync(dir).isDirectory(); } catch { /* */ } }
  items.push({
    key: 'dir', title: '简报产物目录',
    status: !dir ? 'warn' : dirOk ? 'ok' : 'warn',
    detail: !dir ? '未填写：首页不显示简报卡，每日首开也不触发'
      : dirOk ? dir : `目录不存在：${dir}（自动化任务第一次落盘后会出现，或手动建好）`,
    fix: !dir ? '在上方「每日简报产物目录」填自动化任务落盘的目录并保存' : '',
  });

  const autoErr = /自动化任务/.test(String(st.error || '')) ? st.error : '';
  items.push({
    key: 'automation', title: '「简报」自动化任务',
    status: autoErr ? 'warn' : 'manual',
    detail: autoErr || 'ZCode 自动化里要有一个标题带「简报」二字的任务（首开触发器按标题匹配，复用它的 prompt / 工作区 / 模型）',
    fix: autoErr ? '在 ZCode「自动化」里新建或恢复该任务' : '',
  });

  const bin = whichCmd('himalaya');
  const cfg = himalayaConfig();
  items.push({
    key: 'himalaya', title: '邮件：himalaya',
    status: bin && cfg.found ? 'ok' : 'warn',
    detail: [
      bin ? `命令：${bin}` : '命令：PATH 上没找到 himalaya',
      cfg.found ? `配置：${cfg.found}` : `配置：没找到 config.toml（查过 ${cfg.cands.join('、')}）`,
    ].join('；'),
    fix: !bin ? '安装 himalaya（github.com/soywod/himalaya）并加入 PATH，再运行 himalaya 配好工作邮箱账号'
      : !cfg.found ? '运行 himalaya 按向导配好工作邮箱账号（IMAP）' : '',
    url: 'https://github.com/soywod/himalaya',
  });

  items.push({
    key: 'wechat', title: '微信记录读取工具',
    status: 'manual',
    detail: '方案不固定（wechat-decrypt 类开源工具），工作台无法自动检测；仅用于你自己的账号，注意合规',
    fix: '自行部署后，在自动化任务的 prompt 里写明调用方式',
  });

  return { items, log_file: path.join(HOME, 'digest-run.log'), last_error: st.phase === 'error' ? (st.error || '') : '' };
}

/** 扫描最新一期简报。未启用/无产物时 available=false，字段尽量给足让面板优雅降级。 */
export function digestInfo({ briefingMaxChars = 12000 } = {}) {
  const dir = digestDir();
  const state = readDigestState();
  const today = localYmd();
  if (!dir) return { enabled: false, available: false, today, today_done: false, state };

  const out = { enabled: true, available: false, dir, today, today_done: false, state };
  const archRoot = path.join(dir, 'archive');
  let runs = [];
  try {
    runs = fs.readdirSync(archRoot, { withFileTypes: true })
      .filter((e) => e.isDirectory() && /^(\d{8})-briefing$/.test(e.name))
      .map((e) => ({ name: e.name, dir: path.join(archRoot, e.name), run: compactToYmd(/^(\d{8})/.exec(e.name)[1]) }))
      .sort((a, b) => b.run.localeCompare(a.run));
  } catch { return out; }
  out.today_done = runs.some((r) => {
    if (r.run !== today) return false;
    try { return fs.readdirSync(r.dir).some((n) => /\.png$/i.test(n)); } catch { return false; }
  });

  const readTxt = (p) => { try { return fs.readFileSync(p, 'utf8').trim(); } catch { return ''; } };
  for (const r of runs) {
    let files = [];
    try { files = fs.readdirSync(r.dir); } catch { continue; }
    const pngs = files.filter((n) => /^briefing_.*\.png$/i.test(n));
    if (!pngs.length && !files.some((n) => /\.timeline\.json$/i.test(n) || /\.archify\.md$/i.test(n))) continue;
    const covers = coversDateOf(r.dir, r.run);
    const mm = r.run.slice(5).replace(/-/g, '');
    const png = pngs.sort((a, b) => {
      const ma = fs.statSync(path.join(r.dir, a)).mtimeMs, mb = fs.statSync(path.join(r.dir, b)).mtimeMs;
      return mb - ma;
    })[0];
    // 全文：根目录 briefing_<覆盖日MMDD>fullday.txt 优先，退回归档里的 archify md
    const coversMM = covers ? covers.slice(5).replace(/-/g, '') : '';
    const briefingPath = path.join(dir, `briefing_${coversMM}fullday.txt`);
    let briefing = readTxt(briefingPath);
    let briefingPathUsed = briefing ? briefingPath : '';
    if (!briefing) {
      const md = files.find((n) => /\.archify\.md$/i.test(n));
      if (md) { briefingPathUsed = path.join(r.dir, md); briefing = readTxt(briefingPathUsed); }
    }
    return {
      ...out,
      available: true,
      run_date: r.run,
      covers_date: covers,
      caption: readTxt(path.join(dir, `caption_${mm}.txt`)),
      briefing: briefing.slice(0, briefingMaxChars),
      briefing_truncated: briefing.length > briefingMaxChars,
      briefing_path: briefingPathUsed,
      has_png: !!png,
      png_path: png ? path.join(r.dir, png) : '',
    };
  }
  return out;
}
