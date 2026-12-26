// 构建面板页：ui/board.js（esbuild 打包 @modelcontextprotocol/ext-apps）内联进 ui/board.html
// → r-lawdesk/dist/board.html（单文件、无运行时依赖；MCP 服务 resources/read 读取它）。
import esbuild from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildManifest, INTEGRITY_FILE } from '../r-lawdesk/mcp/lib/integrity.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// 作者水印：写进两份打包产物头部（legalComments:none 也不会剥掉 banner）
const BANNER = '/*! r-lawdesk · RSY */';
const built = await esbuild.build({
  entryPoints: [path.join(root, 'ui', 'board.js')],
  bundle: true, format: 'iife', target: 'es2022', minify: true, charset: 'utf8',
  write: false, legalComments: 'none', logLevel: 'warning', banner: { js: BANNER },
});
const js = built.outputFiles.map((f) => f.text).join('\n');
const html = fs.readFileSync(path.join(root, 'ui', 'board.html'), 'utf8');
const marker = '/*__APP_JS__*/';
if (!html.includes(marker)) throw new Error('ui/board.html 缺少 /*__APP_JS__*/ 占位符');
// 内联离线拉丁变量字体（Inter + JetBrains Mono，SIL OFL-1.1，单文件零外联）
const inlineFont = (file) => {
  const p = path.join(root, 'ui', 'fonts', file);
  return fs.existsSync(p) ? `data:font/woff2;base64,${fs.readFileSync(p).toString('base64')}` : '';
};
const withFonts = html
  .replace('/*__FONT_INTER__*/', () => {
    const src = inlineFont('inter-latin-var.woff2');
    return src ? `@font-face{font-family:"Inter Variable";font-style:normal;font-weight:100 900;font-display:swap;src:url(${src}) format("woff2");}` : '';
  })
  .replace('/*__FONT_JBMONO__*/', () => {
    const src = inlineFont('jetbrains-mono-latin-var.woff2');
    return src ? `@font-face{font-family:"JetBrains Mono Variable";font-style:normal;font-weight:100 800;font-display:swap;src:url(${src}) format("woff2");}` : '';
  });
// </script> 不能出现在内联脚本里
const safeJs = js.replace(/<\/script/gi, '<\\/script');
const out = path.join(root, 'r-lawdesk', 'dist', 'board.html');
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, withFonts.replace(marker, () => safeJs));
console.log(`built ${path.relative(root, out)} (${(fs.statSync(out).size / 1024).toFixed(1)} KB)`);

// 律所工作台 Pro 抽屉宿主页（AppBridge 打包成单文件，辅助服务 /panel 内联）
const host = await esbuild.build({
  entryPoints: [path.join(root, 'lawdesk-pro', 'src', 'panel-host.js')],
  bundle: true, format: 'iife', target: 'es2022', minify: true, charset: 'utf8', write: false, legalComments: 'none', logLevel: 'warning', banner: { js: BANNER },
});
const hostOut = path.join(root, 'lawdesk-pro', 'dist', 'panel-host.js');
fs.mkdirSync(path.dirname(hostOut), { recursive: true });
fs.writeFileSync(hostOut, host.outputFiles[0].text);
console.log(`built ${path.relative(root, hostOut)} (${(fs.statSync(hostOut).size / 1024).toFixed(1)} KB)`);

// 生成核心运行文件 SHA-256 完整性清单（运行态在 设置 → 关于 与 lawdesk_doctor 核验）
const pluginDir = path.join(root, 'r-lawdesk');
const pluginVer = JSON.parse(fs.readFileSync(path.join(pluginDir, '.zcode-plugin', 'plugin.json'), 'utf8').replace(/^\uFEFF/, '')).version || '';
const manifest = buildManifest(pluginDir, pluginVer);
const manifestOut = path.join(pluginDir, INTEGRITY_FILE);
fs.writeFileSync(manifestOut, `${JSON.stringify(manifest, null, 2)}\n`);
console.log(`built ${path.relative(root, manifestOut)} (${Object.keys(manifest.files).length} files)`);
