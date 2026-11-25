// 极简 CDP 客户端（Node ≥ 22 / ZCode 自带 Electron 运行时的全局 WebSocket 与 fetch，无第三方依赖）。
// 连接浏览器级端点，Target.setAutoAttach(flatten) 自动附着所有页面（含已打开的）。

export class Cdp {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Set();
    this.closed = false;
  }

  async connect(timeoutMs = 10000) {
    if (typeof WebSocket !== 'function') throw new Error('运行时缺少全局 WebSocket（需要 Node ≥ 22，或用 ZCode 自带运行时启动）');
    await new Promise((resolve, reject) => {
      const ws = new WebSocket(this.wsUrl);
      const t = setTimeout(() => { try { ws.close(); } catch { /* */ } reject(new Error('CDP 连接超时')); }, timeoutMs);
      ws.addEventListener('open', () => { clearTimeout(t); resolve(); }, { once: true });
      ws.addEventListener('error', () => { clearTimeout(t); reject(new Error(`无法连接 CDP：${this.wsUrl}`)); }, { once: true });
      this.ws = ws;
    });
    this.ws.addEventListener('message', (ev) => this.#onMessage(String(ev.data)));
    this.ws.addEventListener('close', () => {
      this.closed = true;
      for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(new Error('CDP 连接已关闭')); }
      this.pending.clear();
      for (const fn of this.listeners) { try { fn({ method: '__closed' }); } catch { /* */ } }
    });
  }

  #onMessage(text) {
    let msg;
    try { msg = JSON.parse(text); } catch { return; }
    if (msg.id !== undefined) {
      const p = this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      clearTimeout(p.timer);
      if (msg.error) p.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
      else p.resolve(msg.result);
      return;
    }
    for (const fn of this.listeners) { try { fn(msg); } catch { /* */ } }
  }

  on(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  send(method, params = {}, sessionId, timeoutMs = 30000) {
    if (this.closed) return Promise.reject(new Error('CDP 连接已关闭'));
    const id = this.nextId++;
    const payload = { id, method, params };
    if (sessionId) payload.sessionId = sessionId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`CDP 超时：${method}`)); }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try { this.ws.send(JSON.stringify(payload)); } catch (e) { clearTimeout(timer); this.pending.delete(id); reject(e); }
    });
  }

  close() {
    this.closed = true;
    try { this.ws?.close(); } catch { /* */ }
  }
}

export async function browserWsUrl(port, timeoutMs = 1500) {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const r = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: ac.signal });
    const info = await r.json();
    if (!info.webSocketDebuggerUrl) throw new Error('缺少 webSocketDebuggerUrl');
    return info.webSocketDebuggerUrl;
  } finally {
    clearTimeout(t);
  }
}

export async function cdpAlive(port) {
  try { await browserWsUrl(port, 1200); return true; } catch { return false; }
}
