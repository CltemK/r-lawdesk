// 预览宿主（浏览器端）：用官方 AppBridge 模拟 ZCode 承载面板，工具调用转发给本地 preview 服务。
import { AppBridge, PostMessageTransport } from '@modelcontextprotocol/ext-apps/app-bridge';

const log = (m) => { const el = document.getElementById('log'); el.textContent = `${new Date().toLocaleTimeString()} ${m}\n${el.textContent}`.slice(0, 4000); };
const theme = new URLSearchParams(location.search).get('theme') || 'light';
document.documentElement.dataset.theme = theme;

const iframe = document.getElementById('panel');
const bridge = new AppBridge(null, { name: 'preview-host', version: '0.0.0' }, {
  serverTools: {}, openLinks: {}, message: { text: {} }, updateModelContext: { text: {} },
}, { hostContext: { theme, locale: 'zh-CN', displayMode: 'inline' } });
bridge.oncalltool = async (params) => {
  const r = await fetch('/call', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(params) });
  return r.json();
};
bridge.onmessage = async (p) => { log(`ui/message → ${JSON.stringify(p.content?.[0]?.text || '').slice(0, 300)}`); return {}; };
bridge.onupdatemodelcontext = async () => ({});
bridge.onopenlink = async (p) => { log(`open-link ${p.url}`); return {}; };
// 封顶 900（与外层 CSS 同高）：对齐真实抽屉「视口定高、面板内文档自滚」的行为——
// 不封顶会把弹窗/按钮推出外层可视区，playwright 点不到（0.4.39b 简报缩略图把首页撑高后暴露）
const capH = new URLSearchParams(location.search).get('w') ? 6000 : 900; // ?w= 宽屏预览：放开高度上限便于整页截图
bridge.onsizechange = (p) => { if (p.height) iframe.style.height = `${Math.min(Math.max(p.height, 300), capH)}px`; };

// 先挂好桥再加载页面（真实宿主也是如此），否则页面的 ui/initialize 握手会丢
bridge.oninitialized = () => log('panel initialized');
bridge.connect(new PostMessageTransport(iframe.contentWindow, iframe.contentWindow)).then(() => { iframe.src = '/board.html'; });
