// 抽屉宿主页（由辅助服务 /panel 提供，ZCode 窗口内的抽屉 iframe 加载它）：
// 用官方 AppBridge 承载 r-lawdesk 的 board.html，工具调用转发到辅助服务 /api/call；
// 面板里「交给 AI」发出的消息转给外层 ZCode 页面（注入脚本把它填进输入框）。
import { AppBridge, PostMessageTransport } from '@modelcontextprotocol/ext-apps/app-bridge';

const token = window.__LAWDESK_TOKEN__;
const dark = matchMedia('(prefers-color-scheme: dark)').matches;
const theme = new URLSearchParams(location.search).get('theme') || (dark ? 'dark' : 'light');
const iframe = document.getElementById('panel');
const toZcode = (text) => window.parent.postMessage({ type: 'lawdesk:compose', text }, '*');

const bridge = new AppBridge(null, { name: 'lawdesk-pro', version: '0.1.0' }, {
  serverTools: {}, openLinks: {}, message: { text: {} }, updateModelContext: { text: {} },
}, { hostContext: { theme, locale: 'zh-CN', displayMode: 'inline' } });
bridge.oncalltool = async (params) => {
  const r = await fetch('/api/call', {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-lawdesk-token': token }, body: JSON.stringify(params),
  });
  return r.json();
};
const textOf = (p) => (p?.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('\n');
bridge.onmessage = async (p) => { toZcode(textOf(p)); return {}; };
bridge.onupdatemodelcontext = async (p) => { toZcode(textOf(p)); return {}; };
bridge.onopenlink = async (p) => {
  const u = String(p?.url || '').trim();
  if (/^https?:\/\/\S+$/i.test(u)) window.open(u, '_blank', 'noopener,noreferrer');
  return {};
};
window.addEventListener('message', (ev) => {
  if (ev.source === window.parent && ev.data?.type === 'lawdesk:theme') bridge.setHostContext({ theme: ev.data.theme });
  // 页面注入脚本 → 面板（聚焦某案件 / 回看板 / 点标题回到工作台）：转发给内层 board
  // lawdesk:resume（2026-12-09 加的消息）此前漏在这一行之外：注入层发了、面板收不到，「首页时直达当前案」一直没生效
  if (ev.source === window.parent && (ev.data?.type === 'lawdesk:focus-case' || ev.data?.type === 'lawdesk:go-home' || ev.data?.type === 'lawdesk:resume')) {
    iframe.contentWindow?.postMessage(ev.data, location.origin);
    return;
  }
  // 面板 → ZCode 页面注入脚本：开新会话 / 切会话 / 收抽屉（面板不直接碰 CDP）
  if (ev.source === iframe.contentWindow && typeof ev.data?.type === 'string' && ev.data.type.startsWith('lawdesk:')) {
    window.parent.postMessage(ev.data, '*');
  }
});
bridge.connect(new PostMessageTransport(iframe.contentWindow, iframe.contentWindow)).then(() => { iframe.src = '/board.html'; });
