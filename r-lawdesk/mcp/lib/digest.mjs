// 昨日简报（「每日简报」自动化任务）产物扫描与触发状态。
//
// 产物约定（在设置 digest_dir 指定的目录里，自动化任务每轮落盘）：
//   caption_<跑批MMDD>.txt                     当日推送用的短摘要（简报卡正文）
//   briefing_<覆盖日MMDD>fullday.txt           全文详版
//   archive/<YYYYMMDD>-briefing/               当轮归档：day-*.timeline.json + briefing_*-fullday.png/.html/.pdf
// 「今日已出」三认其一：当天归档里有 PNG ／ 当天的 caption ／ 当天写出的 briefing 正文——后两样任一在，不出图也算（见 digestInfo）。
// 状态文件 ~/.zcode/r-lawdesk/digest-state.json 由启动器（lawdesk-pro digest-trigger）写，这里只在自愈收口时改（digestInfo 的 reconcile）。
//
// 日期一律本地时区字符串（不用 toISOString——东八区会早一天，11-08 的老坑）。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { HOME, getConfig, readJson, writeJsonAtomic, withFileLock } from './store.mjs';
import { findAutomation } from './zcode-sessions.mjs';

const STATE_FILE = () => path.join(HOME, 'digest-state.json');

const pad2 = (n) => String(n).padStart(2, '0');
export function localYmd(d = new Date()) {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}
const compactToYmd = (s) => `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;

/** 触发状态里的进程是否仍存活（null＝旧 state 没记 pid）。 */
function runAlive(pid) {
  if (!pid || !Number.isInteger(pid)) return null;
  try { process.kill(pid, 0); return true; } catch (e) { return e?.code === 'EPERM'; }
}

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

/** 从 himalaya 配置里读出账号（名称、邮箱、是否默认）。轻量 TOML 行扫描：只认表头与 email/default 两个键，
 *  不读密码等其他字段。新版 [accounts.<名>]，旧版 0.x 顶层 [<名>]（有 email 键才算账号）。 */
export function himalayaAccounts(file) {
  let txt = '';
  try { txt = fs.readFileSync(file, 'utf8'); } catch { return []; }
  const accs = new Map();
  let cur = null;
  for (const raw of txt.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const h = /^\[\s*([^\]]+?)\s*\]/.exec(line);
    if (h) {
      const parts = h[1].split('.').map((x) => x.trim().replace(/^["']|["']$/g, ''));
      if (parts[0] === 'accounts') cur = parts[1] || null;
      else cur = parts[0];
      if (cur && !accs.has(cur)) accs.set(cur, { name: cur, email: '', default: false, legacy: parts[0] !== 'accounts' });
      continue;
    }
    const a = cur && accs.get(cur);
    if (!a) continue;
    const em = /^email\s*=\s*["']([^"']*)["']/.exec(line);
    if (em && !a.email) a.email = em[1];
    if (/^default\s*=\s*true\b/.test(line)) a.default = true;
  }
  return [...accs.values()].filter((a) => !a.legacy || a.email).map(({ legacy, ...a }) => a);
}

// ---- 微信记录读取工具（wechat-decrypt 类：config.json 里 db_dir / keys_file / decrypted_dir，
//      find_all_keys.py 从运行中的微信进程取密钥写 all_keys.json，decrypt_db.py 解密到 decrypted/）

const WX_MARKERS = ['find_all_keys.py', 'decrypt_db.py', 'all_keys.json'];

/** 这个目录像不像 wechat-decrypt 类工具：有标志脚本/密钥文件，或 config.json 里有 db_dir。 */
function looksLikeWechatTool(dir) {
  try { if (!fs.statSync(dir).isDirectory()) return false; } catch { return false; }
  if (WX_MARKERS.some((n) => fs.existsSync(path.join(dir, n)))) return true;
  try { return !!JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf8'))?.db_dir; } catch { return false; }
}

/** 找工具目录：设置里登记的 → 环境变量 WECHAT_DECRYPT_DIR → 简报目录本身/上级/同级里名字带 wechat/wx 的 → 家目录与各盘根下的 wechat-decrypt。 */
function findWechatTool() {
  const cfgDir = String(getConfig().wechat_tool_dir || '').trim();
  if (cfgDir) return { dir: looksLikeWechatTool(cfgDir) ? cfgDir : '', configured: cfgDir };
  const cands = [];
  const push = (d) => { if (d && !cands.includes(d)) cands.push(d); };
  push(process.env.WECHAT_DECRYPT_DIR);
  const dd = digestDir();
  if (dd) {
    push(dd);
    const up = path.dirname(dd);
    push(up);
    try { for (const e of fs.readdirSync(up, { withFileTypes: true })) if (e.isDirectory() && /wechat|weixin|wx/i.test(e.name)) push(path.join(up, e.name)); } catch { /* */ }
  }
  for (const name of ['wechat-decrypt', 'wechat_decrypt', 'WeChatDecrypt']) {
    push(path.join(os.homedir(), name));
    push(path.join(os.homedir(), 'Documents', name));
    if (process.platform === 'win32') for (const drv of 'CDEFG') push(`${drv}:\\${name}`);
  }
  return { dir: cands.find(looksLikeWechatTool) || '', configured: '' };
}

/** 从 db_dir 认微信账号目录（WeChat 4：…/xwechat_files/<wxid_xxx_后缀>/db_storage；3.x：…/WeChat Files/<wxid>/Msg）。 */
function wechatAccountOf(dbDir) {
  const segs = String(dbDir || '').split(/[\\/]+/).filter(Boolean);
  const i = segs.findIndex((x) => /^(db_storage|Msg)$/i.test(x));
  if (i > 0) return segs[i - 1];
  return segs.find((x) => /^wxid_/i.test(x)) || '';
}

/** 本机登录过的微信账号目录（只列文件夹名，不读任何聊天内容）。 */
function wechatAccountsOnDisk(hintDbDir) {
  const roots = new Set();
  const segs = String(hintDbDir || '').split(/[\\/]+/);
  const i = segs.findIndex((x) => /^(db_storage|Msg)$/i.test(x));
  if (i > 1) roots.add(segs.slice(0, i - 1).join(path.sep) || path.sep);
  const docs = path.join(os.homedir(), 'Documents');
  roots.add(path.join(docs, 'xwechat_files'));
  roots.add(path.join(docs, 'WeChat Files'));
  const out = [];
  for (const r of roots) {
    try {
      for (const e of fs.readdirSync(r, { withFileTypes: true })) {
        if (!e.isDirectory() || /^(all_users|Applet|WMPF|Backup)$/i.test(e.name)) continue;
        const d = path.join(r, e.name);
        if (fs.existsSync(path.join(d, 'db_storage')) || fs.existsSync(path.join(d, 'Msg'))) if (!out.includes(e.name)) out.push(e.name);
      }
    } catch { /* */ }
  }
  return out;
}

function newestMtime(dir) {
  let best = 0;
  try {
    for (const e of fs.readdirSync(dir, { withFileTypes: true }).slice(0, 400)) {
      try { best = Math.max(best, fs.statSync(path.join(dir, e.name)).mtimeMs); } catch { /* */ }
    }
  } catch { /* */ }
  return best;
}

const ymdHm = (ms) => { const d = new Date(ms); return `${localYmd(d)} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`; };

export function wechatStatus() {
  const { dir, configured } = findWechatTool();
  const base = { key: 'wechat', title: '微信', url: 'https://github.com/search?q=wechat-decrypt&type=repositories' };
  if (!dir) {
    const onDisk = wechatAccountsOnDisk('');
    return {
      ...base,
      status: configured ? 'warn' : 'manual',
      detail: [
        configured ? '填写的位置里没有找到微信工具' : '还没有安装读取微信记录的工具',
        onDisk.length ? `本机的微信账号：${onDisk.join('、')}` : '',
      ].filter(Boolean).join('；'),
      fix: '点「让 AI 帮我部署」；仅限读取你本人的微信',
      // tech：给 AI（部署提示词、lawdesk_doctor）看的技术细节，面板不显示
      tech: configured ? `登记的 wechat_tool_dir 不是可识别的工具目录：${configured}` : '没找到 wechat-decrypt 类工具（查过简报目录、家目录与各盘根下的 wechat-decrypt）',
    };
  }
  let conf = null;
  try { conf = JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf8')); } catch { /* */ }
  const dbDir = String(conf?.db_dir || '');
  const rel = (p, def) => { const v = String(p || def); return path.isAbsolute(v) ? v : path.join(dir, v); };
  const keysFile = rel(conf?.keys_file, 'all_keys.json');
  const decDir = rel(conf?.decrypted_dir, 'decrypted');
  const dbOk = !!dbDir && fs.existsSync(dbDir);
  const keysOk = fs.existsSync(keysFile);
  const decAt = fs.existsSync(decDir) ? newestMtime(decDir) : 0;
  const account = wechatAccountOf(dbDir);
  const onDisk = wechatAccountsOnDisk(dbDir);
  const others = onDisk.filter((a) => a !== account);
  const problems = [];
  if (!conf) problems.push('没有 config.json（首次运行工具会生成，或照工具 README 手写）');
  else if (!dbDir) problems.push('config.json 里没填 db_dir（微信设置 → 文件管理 里能看到数据目录）');
  else if (!dbOk) problems.push(`db_dir 指向的目录不存在：${dbDir}`);
  if (!keysOk) problems.push('还没取到密钥（微信登录状态下，以管理员身份运行 find_all_keys.py）');
  return {
    ...base,
    status: problems.length ? 'warn' : 'ok',
    detail: [
      account ? `读取的微信账号：${account}` : '还没设置读取哪个微信账号',
      others.length ? `本机另有账号：${others.join('、')}` : '',
      decAt ? `最近读取：${ymdHm(decAt)}` : '',
    ].filter(Boolean).join('；'),
    fix: problems.length ? '工具还没设置完，点「让 AI 帮我部署」' : '',
    tech: [`工具目录：${dir}`, keysOk ? '密钥已取得' : '', ...problems].filter(Boolean).join('；'),
  };
}

export function himalayaStatus() {
  const bin = whichCmd('himalaya');
  const cfg = himalayaConfig();
  const accs = cfg.found ? himalayaAccounts(cfg.found) : [];
  const accText = accs.map((a) => `${a.name}${a.email && a.email !== a.name ? `（${a.email}）` : ''}${a.default ? '·默认' : ''}`).join('、');
  return {
    key: 'himalaya', title: '邮件',
    status: bin && cfg.found && accs.length ? 'ok' : 'warn',
    detail: !bin ? '还没有安装读取邮件的工具' : accs.length ? `邮箱：${accText}` : '还没有设置邮箱',
    fix: !bin || !accs.length ? '点「让 AI 帮我部署」' : '',
    tech: [
      bin ? `himalaya 命令：${bin}` : 'PATH 上没找到 himalaya（github.com/pimalaya/himalaya）',
      cfg.found ? `配置：${cfg.found}${accs.length ? '' : '（没有邮箱账号，需 himalaya account configure）'}` : `没找到 config.toml（查过 ${cfg.cands.join('、')}）`,
    ].join('；'),
    accounts: accs,
    url: 'https://github.com/pimalaya/himalaya',
  };
}

function automationStatus(st) {
  const autoErr = /自动化任务/.test(String(st.error || '')) ? st.error : '';
  const base = { key: 'automation', title: '简报定时任务' };
  const a = findAutomation('简报');
  if (!a.available) {
    return { ...base, status: autoErr ? 'warn' : 'manual',
      detail: autoErr ? '找不到简报任务' : '无法自动检查，请确认 ZCode「自动化」里有标题带「简报」的任务',
      fix: autoErr ? '在 ZCode「自动化」里新建或恢复该任务' : '',
      tech: autoErr || `读不到 ZCode 自动化列表（${a.reason || '未知原因'}）；首开触发器按标题匹配「简报」，复用它的 prompt / 工作区 / 模型` };
  }
  if (!a.found) {
    return { ...base, status: 'warn', detail: 'ZCode「自动化」里还没有简报任务', fix: '点「让 AI 帮我部署」，或在「自动化」里新建一个标题带「简报」的任务' };
  }
  const f = a.found;
  const outcome = f.last_run ? (/success|ok|done|complete/i.test(f.last_run.outcome) ? '成功' : /skip/i.test(f.last_run.outcome) ? '跳过' : /fail|error/i.test(f.last_run.outcome) ? '失败' : f.last_run.outcome || '未知') : '';
  return { ...base, status: 'ok',
    detail: [
      `任务：${f.title}`,
      f.last_run?.at ? `最近运行：${ymdHm(f.last_run.at)}${outcome ? ` · ${outcome}` : ''}` : '还没有运行过',
    ].filter(Boolean).join('；'),
    fix: '',
    tech: [f.enabled === false ? '定时已停用（不影响每日首开触发）' : '', f.workspace_path ? `工作区：${f.workspace_path}` : ''].filter(Boolean).join('；') };
}

/**
 * 简报依赖清单。status：ok 就绪 / warn 缺失或有问题 / manual 无法自动检测、需自行确认。
 * 不读任何邮件/聊天内容，只看文件、命令、配置里的账号名在不在。
 */
export function digestDeps() {
  const dir = digestDir();
  const st = readDigestState();
  const items = [];

  let dirOk = false;
  if (dir) { try { dirOk = fs.statSync(dir).isDirectory(); } catch { /* */ } }
  items.push({
    key: 'dir', title: '简报文件夹',
    status: !dir ? 'warn' : dirOk ? 'ok' : 'warn',
    detail: !dir ? '还没有填写' : dirOk ? dir : `文件夹还不存在：${dir}`,
    fix: !dir ? '在上方「简报文件夹」填好并保存' : dirOk ? '' : '第一次生成简报后会自动出现，也可以手动建好',
  });
  items.push(automationStatus(st));
  items.push(himalayaStatus());
  items.push(wechatStatus());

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
  } catch { runs = []; }

  const readTxt = (p) => { try { return fs.readFileSync(p, 'utf8').trim(); } catch { return ''; } };
  // 兜底识别根目录里更新、但尚未生成 archive/<YYYYMMDD>-briefing/ 的 caption_MMDD.txt + briefing_MMDDfullday.txt
  const findRootRun = (minRunYmd) => {
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isFile()); } catch { return null; }
    const caps = entries
      .map((e) => {
        const m = /^caption_(\d{4})\.txt$/i.exec(e.name);
        if (!m) return null;
        const p = path.join(dir, e.name);
        let mt = 0;
        try { mt = fs.statSync(p).mtimeMs; } catch { return null; }
        const runYmd = mmddWithRunYear(m[1], localYmd(new Date(mt)));
        return { name: e.name, path: p, mm: m[1], run: runYmd };
      })
      .filter((x) => x && (!minRunYmd || x.run > minRunYmd))
      .sort((a, b) => b.run.localeCompare(a.run));
    const latest = caps[0];
    if (!latest) return null;
    const caption = readTxt(latest.path);
    if (!caption) return null;
    const dPrev = new Date(`${latest.run}T12:00:00`);
    dPrev.setDate(dPrev.getDate() - 1);
    const prevYmd = localYmd(dPrev);
    const prevMM = prevYmd.slice(5).replace(/-/g, '');
    const briefingPath = path.join(dir, `briefing_${prevMM}fullday.txt`);
    const briefing = readTxt(briefingPath);
    return {
      ...out,
      available: true,
      today_done: out.today_done || latest.run === today,
      run_date: latest.run,
      covers_date: prevYmd,
      caption,
      briefing: briefing.slice(0, briefingMaxChars),
      briefing_truncated: briefing.length > briefingMaxChars,
      briefing_path: briefing ? briefingPath : '',
      has_png: false,
      png_path: '',
    };
  };
  // 按写出时间认的一轮：briefing_<覆盖日MMDD>fullday.txt 哪天写的就算哪天跑的批——不要求 caption，更不要求出图
  // （任务 prompt 删掉出图/推送后只落正文，2026-12-26 实证：首页一直「未生成」、每次首开都重触发）。
  const findBriefingRun = (minRunYmd) => {
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isFile()); } catch { return null; }
    const cands = entries
      .map((e) => {
        const m = /^briefing_(\d{4})fullday\.txt$/i.exec(e.name);
        if (!m) return null;
        const p = path.join(dir, e.name);
        let mt = 0;
        try { mt = fs.statSync(p).mtimeMs; } catch { return null; }
        const run = localYmd(new Date(mt));
        return { path: p, run, covers: mmddWithRunYear(m[1], run) };
      })
      .filter((x) => x && (!minRunYmd || x.run > minRunYmd))
      .sort((a, b) => b.run.localeCompare(a.run) || b.covers.localeCompare(a.covers));
    for (const c of cands) {
      const briefing = readTxt(c.path);
      if (!briefing) continue;
      return {
        ...out,
        available: true,
        today_done: out.today_done || c.run === today,
        run_date: c.run,
        covers_date: c.covers,
        caption: readTxt(path.join(dir, `caption_${c.run.slice(5).replace(/-/g, '')}.txt`)),
        briefing: briefing.slice(0, briefingMaxChars),
        briefing_truncated: briefing.length > briefingMaxChars,
        briefing_path: c.path,
        has_png: false,
        png_path: '',
      };
    }
    return null;
  };
  // 根目录里比 minRunYmd 新的最后一轮：caption 认的一轮与正文认的一轮，取跑批日更晚的；同一天以 caption 那轮为准（带卡片正文）
  const findNewerRootRun = (minRunYmd) => {
    const byCaption = findRootRun(minRunYmd);
    const byBriefing = findBriefingRun(minRunYmd);
    if (!byCaption || !byBriefing) return byCaption || byBriefing;
    return byBriefing.run_date > byCaption.run_date ? byBriefing : byCaption;
  };

  out.today_done = runs.some((r) => {
    if (r.run !== today) return false;
    try { return fs.readdirSync(r.dir).some((n) => /\.png$/i.test(n)); } catch { return false; }
  });
  if (!out.today_done) {
    const todayRoot = findNewerRootRun('');
    if (todayRoot?.run_date === today) out.today_done = true;
  }

  // 运行态自愈：无头进程已退出但 digest-state.json 仍停留在 running 时立即收口，避免首页永久卡在「生成中」
  const reconcile = (res) => {
    const st = res.state;
    if (st?.phase === 'running' && runAlive(st.pid) === false) {
      const next = res.today_done
        ? { phase: 'done', finished_at: Date.now(), error: '' }
        : { phase: 'error', finished_at: Date.now(), error: '简报进程已退出但未生成今日产物' };
      try { res.state = updateDigestState(next); } catch { res.state = { ...st, ...next }; }
    }
    // 当天产物已认出、state 还停在当天那一轮的 error（多半是旧版只认图卡时落下的）→ 一并收口，
    // 免得首页已「今日已出」、依赖自检却一直报「上次生成失败」
    if (res.today_done && st?.phase === 'error' && st.last_trigger === res.today) {
      const next = { phase: 'done', error: '' };
      try { res.state = updateDigestState(next); } catch { res.state = { ...st, ...next }; }
    }
    return res;
  };

  for (const r of runs) {
    let files = [];
    try { files = fs.readdirSync(r.dir); } catch { continue; }
    const pngs = files.filter((n) => /^briefing_.*\.png$/i.test(n));
    if (!pngs.length && !files.some((n) => /\.timeline\.json$/i.test(n) || /\.archify\.md$/i.test(n))) continue;
    const newerRoot = findNewerRootRun(r.run);
    if (newerRoot) return reconcile(newerRoot);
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
    return reconcile({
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
    });
  }
  return reconcile(findNewerRootRun('') || out);
}

/** 微信账号目录（找聊天里收到的文件用）：wechat-decrypt 的 db_dir 上一级；没配工具时本机只有一个账号就用它。只返回路径，不读内容。 */
export function wechatAccountDir() {
  const { dir } = findWechatTool();
  let dbDir = '';
  if (dir) { try { dbDir = String(JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf8'))?.db_dir || ''); } catch { /* */ } }
  if (dbDir && fs.existsSync(dbDir)) return path.dirname(path.resolve(dbDir));
  const docs = path.join(os.homedir(), 'Documents');
  const found = [];
  for (const r of [path.join(docs, 'xwechat_files'), path.join(docs, 'WeChat Files')]) {
    try {
      for (const e of fs.readdirSync(r, { withFileTypes: true })) {
        const d = path.join(r, e.name);
        if (e.isDirectory() && (fs.existsSync(path.join(d, 'db_storage')) || fs.existsSync(path.join(d, 'Msg')))) found.push(d);
      }
    } catch { /* */ }
  }
  return found.length === 1 ? found[0] : '';
}
