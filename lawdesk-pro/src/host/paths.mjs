// 定位 ZCode 可执行文件：参数 → 环境变量 LAWDESK_ZCODE_PATH → 常见安装位 → 注册表卸载项（Windows）。
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

function regCandidates() {
  const out = [];
  for (const key of [
    'HKCU\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
    'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
    'HKLM\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
  ]) {
    let txt = '';
    try { txt = execFileSync('reg', ['query', key, '/s', '/v', 'InstallLocation'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true }); } catch { continue; }
    for (const line of txt.split(/\r?\n/)) {
      const v = (line.split(/REG_(?:EXPAND_)?SZ\s+/)[1] || '').trim().replace(/^"|"$/g, '');
      if (v && /zcode/i.test(v)) out.push(path.join(v, 'ZCode.exe'));
    }
  }
  return out;
}

export function candidates() {
  const home = os.homedir();
  if (process.platform === 'win32') {
    const lad = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
    const pf = process.env.ProgramFiles || 'C:\\Program Files';
    return [
      path.join(lad, 'Programs', 'ZCode', 'ZCode.exe'),
      path.join(pf, 'ZCode', 'ZCode.exe'),
      'D:\\Program Files\\ZCode\\ZCode.exe', 'D:\\ZCode\\ZCode.exe', 'C:\\ZCode\\ZCode.exe',
      ...regCandidates(),
    ];
  }
  if (process.platform === 'darwin') {
    return ['/Applications/ZCode.app/Contents/MacOS/ZCode', path.join(home, 'Applications', 'ZCode.app', 'Contents', 'MacOS', 'ZCode')];
  }
  return ['/opt/ZCode/zcode', '/usr/lib/zcode/zcode', '/usr/share/zcode/zcode', path.join(home, '.local', 'share', 'ZCode', 'zcode')];
}

export function findZcode(explicit) {
  const list = [explicit, process.env.LAWDESK_ZCODE_PATH, ...candidates()].filter(Boolean);
  for (const p of list) {
    try { if (fs.statSync(p).isFile()) return p; } catch { /* */ }
  }
  const e = new Error(`找不到 ZCode 可执行文件。用 --zcode-path 指定，或设环境变量 LAWDESK_ZCODE_PATH。已尝试：\n  ${list.join('\n  ')}`);
  e.code = 'ZCODE_NOT_FOUND';
  throw e;
}

/** ZCode 安装根（含 resources/glm/zcode.cjs）。 */
export function installRootOf(exe) {
  let d = path.dirname(path.resolve(exe));
  for (let i = 0; i < 4; i++) {
    if (fs.existsSync(path.join(d, 'resources', 'glm', 'zcode.cjs'))) return d;
    if (fs.existsSync(path.join(d, 'Contents', 'Resources', 'glm', 'zcode.cjs'))) return path.join(d, 'Contents');
    const up = path.dirname(d);
    if (up === d) break;
    d = up;
  }
  return null;
}
