// 给读不出文字层的 PDF 做 OCR：直接调用工作台已经在用的 MinerU（与 /ocr、设置页「文档识别」同一套），不另装 OCR 工具。
//
// 顺序：① 本机 mineru CLI（本地解析，不上传；4.x 是「server start + parse」，2.x 是单命令）
//       ② mineru-open-api flash-extract（MinerU 技能背后的命令行，走 mineru.net 云端＝材料外发）——
//          只在设置 allow_cloud_ocr 已授权时调用，未授权返回 needs_auth，由 AI 向用户说明后再开（与 /ocr 同一开关）。
// 原件先复制到临时目录、改成英文文件名再处理（Windows 上中文路径常因编码转换出错）；子进程一律异步（不卡 MCP 轮询）；临时文件即删。
// mineru 4.x 的本地服务会在当前目录写 .mineru-service.lock / blobs/，所以固定在工作台数据目录下运行，不落进仓库或案件库。

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { getConfig, HOME } from './store.mjs';

const WIN = process.platform === 'win32';
const isCmd = (f) => /\.(cmd|bat)$/i.test(f);

/** 找可执行文件：PATH + npm/pip 常见全局目录。Windows 先认 .exe，npm 装的命令行多为 .cmd 垫片，也认（经 shell 起）。 */
export function findBin(bin) {
  const extra = WIN
    ? [process.env.APPDATA && path.join(process.env.APPDATA, 'npm'), process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs', 'Python')]
    : ['/usr/local/bin', '/opt/homebrew/bin', path.join(os.homedir(), '.local', 'bin'), path.join(os.homedir(), '.npm-global', 'bin')];
  const exts = WIN ? ['.exe', '.cmd'] : [''];
  const dirs = [...String(process.env.PATH || '').split(path.delimiter), ...extra].filter(Boolean);
  for (const e of exts) {
    for (const d of dirs) {
      const f = path.join(d, bin + e);
      try { if (fs.statSync(f).isFile()) return f; } catch { /* 下一个 */ }
    }
  }
  return '';
}

/** 起子进程并收集输出（超时即杀；binary=true 时 stdout 为原始字节 Buffer，读原始邮件用；input 写进 stdin，发信用）。.cmd/.bat 必须经 shell，参数逐个加引号（参数都是本模块生成的路径与固定选项）。 */
export function run(cmd, args, { timeout = 60000, cwd, binary = false, input } = {}) {
  return new Promise((resolve) => {
    const chunks = [];
    let err = '';
    let done = false;
    let child;
    try {
      child = isCmd(cmd)
        ? spawn(`"${cmd}"`, args.map((a) => `"${String(a).replace(/"/g, '')}"`), { cwd, windowsHide: true, shell: true })
        : spawn(cmd, args, { cwd, windowsHide: true });
    } catch (e) {
      resolve({ code: -1, stdout: '', stderr: String(e?.message || e) });
      return;
    }
    child.stdin?.on('error', () => { /* 子进程不读 stdin 就退出时的 EPIPE，忽略 */ });
    if (input !== undefined) { try { child.stdin?.end(input); } catch { /* */ } } else { try { child.stdin?.end(); } catch { /* */ } }
    const timer = setTimeout(() => { if (!done) { try { child.kill(); } catch { /* */ } } }, timeout);
    child.stdout?.on('data', (b) => { chunks.push(b); });
    child.stderr?.on('data', (b) => { err += b; });
    const finish = (code, extra = '') => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      const buf = Buffer.concat(chunks);
      resolve({ code, stdout: binary ? buf : buf.toString('utf8'), stderr: (err + extra).slice(-2000) });
    };
    child.on('error', (e) => finish(-1, String(e?.message || e)));
    child.on('close', (code, signal) => finish(signal ? -2 : code, signal ? `（超时 ${Math.round(timeout / 1000)} 秒被终止）` : ''));
  });
}

/** OCR 结果常在汉字之间夹空格（「应 到 时 间」），去掉，好让关键词与正则能命中。 */
export function tidyCjk(text) {
  return String(text || '')
    .replace(/(?<=[一-龥（）：，。、])[ \t]+(?=[一-龥（）：，。、\d])/g, '')
    .replace(/(?<=\d)[ \t]+(?=[一-龥（）：])/g, '');
}

let mineruVer = null;
/** 本机 mineru 主版本（缓存一次）：4.x 起是「本地服务 + parse 子命令」，2.x 是单命令。 */
async function mineruMajor(bin) {
  if (mineruVer?.bin !== bin) {
    const r = await run(bin, ['--version'], { timeout: 15000 });
    const m = /(\d+)\.\d+/.exec(`${r.stdout}\n${r.stderr}`);
    mineruVer = { bin, major: m ? Number(m[1]) : 0 };
  }
  return mineruVer.major;
}

/** MinerU 就绪情况：{mineru 本机 CLI, open_api 云端命令行, cloud_allowed 已授权云端}。 */
export function ocrTools() {
  return { mineru: findBin('mineru'), open_api: findBin('mineru-open-api'), cloud_allowed: getConfig().allow_cloud_ocr === true };
}

/** 没法识别时的原因（''＝能识别）：{reason, needs_auth}。 */
export function ocrMissing(t) {
  if (t.mineru || (t.open_api && t.cloud_allowed)) return { reason: '', needs_auth: false };
  if (t.open_api) return { reason: '本机只有云端版 MinerU（mineru-open-api），云端 OCR 尚未授权（会把文件上传到 mineru.net）', needs_auth: true };
  return { reason: '本机没有 MinerU（既没有本机 mineru，也没有 mineru-open-api）', needs_auth: false };
}

function walkFiles(dir, pred, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walkFiles(p, pred, out);
    else if (pred(e.name)) out.push(p);
  }
  return out;
}

const enough = (t) => String(t || '').replace(/\s+/g, '').length >= 20;
const lastLines = (r) => (String(r.stderr || '').trim() || String(r.stdout || '').trim() || `退出码 ${r.code}`).split(/\r?\n/).slice(-2).join(' ').slice(0, 200);

/**
 * 识别 PDF 前 pages 页。返回 {engine: 'mineru'|'mineru-open-api'|'', text, error, needs_auth}。
 * opts.tools 可注入（自检用）。
 */
export async function ocrPdf(file, { pages = 2, tools } = {}) {
  const t = tools || ocrTools();
  const miss = ocrMissing(t);
  if (miss.reason) return { engine: '', text: '', error: miss.reason, needs_auth: miss.needs_auth };
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'yc-ocr-'));
  try {
    const src = path.join(tmp, 'in.pdf');
    fs.copyFileSync(file, src);
    const errors = [];
    if (t.mineru) {
      const work = path.join(HOME, 'mineru');
      fs.mkdirSync(work, { recursive: true });
      const out = path.join(tmp, 'mineru-out');
      const major = await mineruMajor(t.mineru);
      let r;
      if (major >= 4) {
        // 4.x：本地服务幂等启动（已在跑时秒回），parse 页码 1 起含两端；绝不加 --remote（那会上传到 mineru.net）
        await run(t.mineru, ['server', 'start'], { timeout: 60000, cwd: work });
        const parseArgs = ['parse', src, '-p', `1-${pages}`, '-o', out, '--wait', '540'];
        r = await run(t.mineru, parseArgs, { timeout: 600000, cwd: work });
        // 冷启动竞态（真机实测）：server start 秒回，但解析引擎加载模型要几十秒，期间 parse 不等待、立即报
        // 「No … engine available」；--wait 只等解析本身。按此特征等引擎就绪再试（服务热了之后只有第一次 OCR 会走到）
        for (let i = 0; i < 4 && /engine available|parse-server/i.test(`${r.stdout}\n${r.stderr}`); i++) {
          await new Promise((res) => setTimeout(res, 20000));
          r = await run(t.mineru, parseArgs, { timeout: 600000, cwd: work });
        }
      } else {
        // 2.x：-s/-e 为 0 起页码；-m ocr 强制 OCR；-l ch 中文；首次运行会下载模型
        r = await run(t.mineru, ['-p', src, '-o', out, '-m', 'ocr', '-l', 'ch', '-s', '0', '-e', String(pages - 1)], { timeout: 600000, cwd: work });
      }
      const mds = fs.existsSync(out) ? (fs.statSync(out).isFile() ? [out] : walkFiles(out, (n) => n.endsWith('.md'))) : [];
      const text = tidyCjk(mds.map((f) => fs.readFileSync(f, 'utf8')).join('\n'));
      if (enough(text)) return { engine: 'mineru', text, error: '', needs_auth: false };
      errors.push(`本机 mineru 没识别出文字：${lastLines(r)}`); // 4.x 出错退出码也是 0、错误写在 stdout
    }
    if (t.open_api && t.cloud_allowed) {
      // MinerU 技能的免 token 快速模式：结果 Markdown 打到 stdout，进度在 stderr；限 10MB / 20 页
      const r = await run(t.open_api, ['flash-extract', src, '--pages', `1-${pages}`, '--language', 'ch'], { timeout: 300000, cwd: tmp });
      const text = tidyCjk(r.stdout);
      if (r.code === 0 && enough(text)) return { engine: 'mineru-open-api', text, error: '', needs_auth: false };
      errors.push(`mineru-open-api 没识别出文字：${lastLines(r)}`);
    }
    return { engine: '', text: '', error: errors.join('；'), needs_auth: false };
  } finally {
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* 临时目录删不掉就留给系统清 */ }
  }
}
