// r-lawdesk · RSY
// 律所工作台 Pro · 会话统计条（与 inject.js 同一份注入源，紧随其后执行）。
// 贴在 ZCode 会话输入框正下方的一排无底色胶囊：
//   ● 活动   「生成中 · 42 tok/s」/「12 轮 74 步 · 35 tok/s」   点开：模型用时 / 工具用时 / 首 token / 平均与最近速度
//   ◆ 用量   「5.0M tok · 缓存 94%」                           点开：总量与未命中输入 / 缓存读 / 缓存写 / 输出
//   ▬ 上下文 「上下文 9%」+ 迷你进度条                          点开：当前占用 / 上限 / 上限来源
//   ▣ 额度   「GLM 5 小时 余 62%」/「DeepSeek ¥86.42」         点开：该账号各窗口与重置时间（设置 → AI 额度 里配的账号）
// 数据：helper /api/session-stats（只读 ZCode 本地会话库 <数据目录>/.zcode/cli/db/db.sqlite，不出本机）。
// 口径与锚定方法参照 Angelholl/zcode-token-bar（MIT）：会话 id 取 DOM 的 data-session-id，输入框卡片找
// 「圆角/阴影/描边、宽≥380」的最近祖先，统计条只放它正下方（窄缝切紧凑档）；ResizeObserver 跟随输入框长高。
// 关闭：条尾 × 或工作台 设置 → 外观与动效 →「会话统计条」（写 ~/.zcode/r-lawdesk/ui.json 的 statsBar）。
(function lawdeskStatsBar() {
  const VERSION = '1.0.2'; // 1.0.2：只放输入框下方（条高 18px，窄缝切 15px），不再挪到上方；1.0.1：让开 ZCode 自己的元素
  if (typeof window === 'undefined' || window.__lawdeskStatsBar === VERSION) return;
  if (typeof window.__lawdeskStatsCleanup === 'function') { try { window.__lawdeskStatsCleanup(); } catch { /* */ } }
  window.__lawdeskStatsBar = VERSION;
  const BOOT = window.__LAWDESK__ || {};
  if (!BOOT.helper) return;

  const BAR = 'lawdesk-stats';
  const POP = 'lawdesk-stats-pop';
  const FAST_MS = 1500; // 生成中
  const SLOW_MS = 4000; // 空闲
  const HIDDEN_MS = 10000; // 窗口不可见 / 没有输入框

  const STYLE = `
  #${BAR}{position:fixed;z-index:2147482990;display:flex;align-items:center;justify-content:center;gap:2px;flex-wrap:wrap;
    padding:0 10px;height:18px;box-sizing:border-box;pointer-events:none;flex-wrap:nowrap;overflow:hidden;
    font:500 11.5px/1 system-ui,-apple-system,"Segoe UI Variable Text","Segoe UI","PingFang SC","Microsoft YaHei UI",sans-serif;
    font-variant-numeric:tabular-nums;letter-spacing:.005em;color:color-mix(in oklch,var(--lw-fg,#151515) 62%,transparent);user-select:none;
    opacity:0;transform:translateY(-2px);transition:opacity .25s cubic-bezier(.16,1,.3,1),transform .25s cubic-bezier(.16,1,.3,1)}
  #${BAR}.show{opacity:1;transform:none}
  #${BAR}.tight{height:15px;font-size:10.5px} #${BAR}.tight .ls-pill{height:15px;padding:0 5px} #${BAR}.tight .ls-meter{width:30px}
  #${BAR} .ls-pill{pointer-events:auto;display:inline-flex;align-items:center;gap:5px;height:18px;padding:0 7px;border:0;border-radius:999px;
    background:transparent;color:inherit;font:inherit;cursor:pointer;white-space:nowrap;transition:background-color .12s,color .12s}
  #${BAR} .ls-pill:hover,#${BAR} .ls-pill[aria-expanded=true]{background:color-mix(in oklch,var(--lw-fg,#151515) 6%,transparent);color:var(--lw-fg,#151515)}
  #${BAR} .ls-pill:focus-visible{outline:2px solid var(--lw-primary,#c6613f);outline-offset:1px}
  #${BAR} .ls-sep{width:1px;height:10px;flex:none;background:color-mix(in oklch,var(--lw-fg,#151515) 14%,transparent)}
  #${BAR} b{font-weight:600;color:color-mix(in oklch,var(--lw-fg,#151515) 82%,transparent)}
  #${BAR} .ls-dot{width:6px;height:6px;flex:none;border-radius:50%;background:color-mix(in oklch,var(--lw-fg,#151515) 30%,transparent)}
  #${BAR} .ls-dot.run{background:var(--lw-clay,#d97757);box-shadow:0 0 0 0 rgb(217 119 87/.55);animation:ls-pulse 1.4s ease-out infinite}
  @keyframes ls-pulse{0%{box-shadow:0 0 0 0 rgb(217 119 87/.55)}70%{box-shadow:0 0 0 5px rgb(217 119 87/0)}100%{box-shadow:0 0 0 0 rgb(217 119 87/0)}}
  #${BAR} .ls-run{color:var(--lw-clay,#d97757);font-weight:600}
  #${BAR} .ls-glyph{width:7px;height:7px;flex:none;border-radius:2px;transform:rotate(45deg);background:color-mix(in oklch,var(--lw-fg,#151515) 30%,transparent)}
  #${BAR} .ls-meter{position:relative;width:40px;height:4px;flex:none;border-radius:999px;overflow:hidden;background:color-mix(in oklch,var(--lw-fg,#151515) 12%,transparent)}
  #${BAR} .ls-meter i{position:absolute;inset:0 auto 0 0;border-radius:inherit;background:var(--ls-c,var(--lw-ok,#3f9b6a));transition:width .4s cubic-bezier(.16,1,.3,1)}
  #${BAR} .t-orange{--ls-c:#f08a24} #${BAR} .t-red{--ls-c:#e5484d}
  #${BAR} .ls-pill.t-orange b{color:#c2720f} #${BAR} .ls-pill.t-red b{color:#e5484d}
  html[data-lw-dark] #${BAR} .ls-pill.t-orange b{color:#f0a63c}
  #${BAR} .ls-mark,#${POP} .ls-mark{display:inline-grid;place-items:center;width:14px;height:14px;flex:none;border-radius:4px;color:#fff;font:700 8.5px/1 system-ui,sans-serif}
  .ls-p-glm{background:linear-gradient(140deg,#4f7cff,#2848d8)} .ls-p-kimi{background:linear-gradient(140deg,#4a4a50,#18181a)}
  .ls-p-deepseek{background:linear-gradient(140deg,#5a8dff,#3b5bdb)} .ls-p-minimax{background:linear-gradient(140deg,#ff6b5b,#e2364f)}
  #${BAR} .ls-x{pointer-events:auto;display:grid;place-items:center;width:18px;height:18px;margin-left:2px;border:0;border-radius:50%;background:transparent;
    color:inherit;cursor:pointer;opacity:0;transition:opacity .15s,background-color .12s}
  #${BAR}:hover .ls-x{opacity:.7} #${BAR} .ls-x:hover{opacity:1;background:color-mix(in oklch,var(--lw-fg,#151515) 8%,transparent)}
  #${POP}{position:fixed;z-index:2147482991;min-width:248px;max-width:320px;box-sizing:border-box;padding:12px 14px 10px;border-radius:14px;
    background:var(--lw-card,#fff);color:var(--lw-fg,#151515);box-shadow:var(--lw-shadow-pop,0 8px 24px rgb(0 0 0/.14));
    font:12px/1.6 system-ui,-apple-system,"Segoe UI","PingFang SC","Microsoft YaHei UI",sans-serif;font-variant-numeric:tabular-nums;
    opacity:0;transform:translateY(4px) scale(.985);transition:opacity .18s cubic-bezier(.16,1,.3,1),transform .18s cubic-bezier(.16,1,.3,1)}
  #${POP}.show{opacity:1;transform:none}
  #${POP} .lp-h{display:flex;align-items:center;gap:8px;margin:0 0 8px;font-weight:600;font-size:12.5px}
  #${POP} .lp-h small{margin-left:auto;font-weight:400;font-size:10.5px;color:var(--lw-muted,#6d6b67)}
  #${POP} .lp-r{display:flex;justify-content:space-between;gap:20px;padding:2px 0}
  #${POP} .lp-r span{color:var(--lw-muted,#6d6b67)} #${POP} .lp-r b{font-weight:600}
  #${POP} .lp-hr{height:1px;margin:6px 0;background:var(--lw-border,rgb(21 21 21/.1))}
  #${POP} .lp-w{display:grid;grid-template-columns:auto 1fr auto;align-items:center;gap:4px 10px;padding:3px 0}
  #${POP} .lp-w span{color:var(--lw-muted,#6d6b67)} #${POP} .lp-w small{grid-column:2/4;margin-top:-2px;font-size:10.5px;color:var(--lw-muted,#6d6b67)}
  #${POP} .lp-bar{height:5px;border-radius:999px;overflow:hidden;background:color-mix(in oklch,var(--lw-fg,#151515) 10%,transparent)}
  #${POP} .lp-bar i{display:block;height:100%;border-radius:inherit;background:var(--ls-c,var(--lw-ok,#3f9b6a))}
  #${POP} .t-orange{--ls-c:#f08a24} #${POP} .t-red{--ls-c:#e5484d}
  #${POP} .lp-foot{margin-top:8px;font-size:10.5px;color:var(--lw-muted,#6d6b67)}
  @media (prefers-reduced-motion:reduce){#${BAR},#${POP}{transition:none}#${BAR} .ls-dot.run{animation:none}}
  `;

  // ---------------------------------------------------------------- 格式

  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const tok = (n) => {
    const a = Math.abs(n || 0);
    if (a >= 1e8) return `${(n / 1e8).toFixed(1)}亿`;
    if (a >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
    if (a >= 1e4) return `${Math.round(n / 1e3)}k`;
    return String(Math.round(n || 0));
  };
  const int = (n) => Number(n || 0).toLocaleString();
  const dur = (ms) => {
    if (!ms || ms <= 0) return '0 秒';
    const s = ms / 1000;
    if (s < 60) return `${Math.round(s * 10) / 10} 秒`;
    const w = Math.round(s);
    return w < 3600 ? `${Math.floor(w / 60)} 分 ${w % 60} 秒` : `${Math.floor(w / 3600)} 时 ${Math.floor((w % 3600) / 60)} 分`;
  };
  const resetIn = (ms) => {
    if (!ms) return '';
    const left = ms - Date.now();
    if (left <= 0) return '即将重置';
    const m = Math.round(left / 60000);
    if (m < 60) return `${m} 分后重置`;
    const h = Math.floor(m / 60);
    return h >= 48 ? `${Math.round(h / 24)} 天后重置` : `${h} 时 ${String(m % 60).padStart(2, '0')} 分后重置`;
  };
  const leftTone = (left) => (left < 15 ? 't-red' : left < 35 ? 't-orange' : '');
  const ctxTone = (p) => (p >= 90 ? 't-red' : p >= 70 ? 't-orange' : '');
  const MARK = { glm: 'G', kimi: 'K', deepseek: 'D', minimax: 'M' };
  const CTX_SRC = { env: '手动指定', provider: '模型配置', model: '同名模型配置', default: '默认值' };
  const money = (b) => `${b.currency === 'USD' ? '$' : '¥'}${Number(b.amount).toFixed(2)}`;

  // ---------------------------------------------------------------- 状态

  let bar = null;
  let pop = null;
  let popFor = '';
  let data = null;
  let lastSig = '';
  let timer = 0;
  let stopped = false;
  let ro = null;
  let roSig = '';
  let watchIv = 0;

  async function api(pathname, opts = {}) {
    const r = await fetch(`${BOOT.helper}${pathname}`, {
      ...opts, headers: { 'content-type': 'application/json', 'x-lawdesk-token': BOOT.token, ...(opts.headers || {}) },
    });
    if (!r.ok) throw new Error(`${pathname} ${r.status}`);
    return r.json();
  }

  // ---------------------------------------------------------------- 输入框与会话

  function composerEl() {
    const drawer = document.getElementById('lawdesk-drawer');
    const visible = (el) => el.offsetParent !== null && !drawer?.contains(el) && !el.closest(`#${BAR},#${POP}`);
    const lexical = [...document.querySelectorAll('[data-testid="v4-composer-input"]')].filter(visible);
    if (lexical.length) return lexical[lexical.length - 1];
    const cands = [...document.querySelectorAll('[contenteditable="true"],[contenteditable=""],textarea')].filter(visible)
      .sort((a, b) => b.getBoundingClientRect().width - a.getBoundingClientRect().width);
    return cands[0] || null;
  }

  /** 输入框所在卡片（含底部工具行）：最近的「圆角≥6 / 阴影 / 描边、宽≥380、高<80% 视口」祖先。 */
  function cardOf(el) {
    let cur = el;
    let plain = null;
    for (let i = 0; i < 10 && cur?.parentElement; i++) {
      cur = cur.parentElement;
      const r = cur.getBoundingClientRect();
      if (r.width < 8 && r.height < 8) continue; // display:contents 包装层
      if (r.width < 380 || r.height >= innerHeight * 0.8) break;
      const cs = getComputedStyle(cur);
      if (parseFloat(cs.borderTopLeftRadius) >= 6 || (cs.boxShadow && cs.boxShadow !== 'none') || parseFloat(cs.borderTopWidth) > 0) return cur;
      if (!plain && r.height >= 60) plain = cur;
    }
    return plain;
  }

  /** 当前会话 id：DOM 的 data-session-id（离输入框最近的优先）→ 侧栏选中会话行。 */
  function currentSessionId(composer) {
    const near = composer?.closest('[data-session-id]');
    const any = near || document.querySelector('main [data-session-id], [data-session-id]');
    const sid = any?.getAttribute('data-session-id');
    if (sid) return sid;
    const sel = document.querySelector('[data-task-item-key][class*="bg-selected"], [data-task-item-key][aria-selected="true"], [data-task-item-key][aria-current="true"]');
    const key = sel?.getAttribute('data-task-item-key') || '';
    const cut = key.lastIndexOf(':');
    return cut > 1 ? key.slice(cut + 1) : '';
  }

  // ---------------------------------------------------------------- 渲染

  function ensureBar() {
    bar = document.getElementById(BAR);
    if (!bar) {
      bar = document.createElement('div');
      bar.id = BAR;
      bar.setAttribute('role', 'toolbar');
      bar.setAttribute('aria-label', '会话统计');
      document.body.appendChild(bar);
      bar.addEventListener('click', onBarClick);
    }
    return bar;
  }

  /** 胶囊：图标与文字两个弹性子项（文字整段包一层，flex gap 才不会把「48」和「%」拆开）。 */
  const pill = (key, icon, text, tip, cls = '') => `<button class="ls-pill ${cls}" data-ls="${key}" title="${esc(tip)}" aria-expanded="${popFor === key}">${icon}<span class="ls-t">${text}</span></button>`;

  function barHtml(d) {
    const parts = [];
    const sp = d.activeTurn ? (d.lastSpeed || d.speed) : d.speed;
    if (d.activeTurn) parts.push(pill('act', '<span class="ls-dot run"></span>', `<span class="ls-run">生成中</span>${sp ? ` <b>${sp}</b> tok/s` : ''}`, '正在生成 · 最近一次请求的输出速度 · 点开看明细'));
    else parts.push(pill('act', '<span class="ls-dot"></span>', `<b>${d.turns}</b> 轮 <b>${d.steps || 0}</b> 步${sp ? ` · <b>${sp}</b> tok/s` : ''}`, '会话进度与平均输出速度 · 点开看明细'));
    if (d.totalTokens > 0) parts.push(pill('use', '<span class="ls-glyph"></span>', `<b>${tok(d.totalTokens)}</b> tok${d.cacheHit != null ? ` · 缓存 <b>${d.cacheHit}</b>%` : ''}`, '本会话 Token 用量 · 点开看分项'));
    if (d.ctxTokens > 0) {
      const t = ctxTone(d.ctxPct);
      parts.push(pill('ctx', `<span class="ls-meter ${t}"><i style="width:${Math.max(2, d.ctxPct)}%"></i></span>`, `上下文 <b>${d.ctxPct}</b>%`, `上下文占用 ${tok(d.ctxTokens)} / ${tok(d.ctxLimit)} tok · 点开看明细`, t));
    }
    const q = d.quota;
    if (q) {
      const mark = `<span class="ls-mark ls-p-${esc(q.provider)}">${MARK[q.provider] || '?'}</span>`;
      if (!q.ok) parts.push(pill('quota', mark, `${esc(q.provider_label)} 额度查询失败`, q.error || '查询失败', 't-red'));
      else if (q.tight?.kind === 'balance') parts.push(pill('quota', mark, `余额 <b>${esc(money(q.tight))}</b>`, `${q.label} 账户余额 · 点开看明细`));
      else if (q.tight) {
        const t = leftTone(q.tight.left);
        parts.push(pill('quota', mark, `${esc(q.tight.label)}余 <b>${q.tight.left}</b>%`, `${q.label}：${q.tight.label}窗口还剩 ${q.tight.left}%${q.tight.resetAt ? `，${resetIn(q.tight.resetAt)}` : ''} · 点开看各窗口`, t));
      }
    }
    return `${parts.join('<span class="ls-sep"></span>')}<button class="ls-x" data-ls="close" title="隐藏统计条（工作台 设置 → 外观与动效 可重新打开）" aria-label="隐藏统计条"><svg viewBox="0 0 24 24" width="10" height="10" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M18 6 6 18M6 6l12 12"/></svg></button>`;
  }

  function place() {
    if (!bar || bar.style.display === 'none') return false;
    const comp = composerEl();
    const card = comp && cardOf(comp);
    if (!card) return false;
    const r = card.getBoundingClientRect();
    if (r.width < 8) return false;
    const left0 = Math.max(8, r.left);
    const width0 = Math.min(r.width, innerWidth - 16);
    // 只放卡片正下方（2026-11-30 用户定：放上方会和 ZCode 浮在输入框上方的「文件变更」提示、额度浮层叠在一起）。
    // 输入框常贴窗口底边、下方只剩 ~20px：条高 18px；更窄就切紧凑档 15px；再不够就贴底边，宁可压住卡片底边 1–2px
    const avail = innerHeight - r.bottom - 2;
    bar.classList.toggle('tight', avail < 18);
    const h = bar.offsetHeight || 18;
    const top = Math.min(r.bottom + 1, innerHeight - h - 1);
    let seg = { l: left0, w: width0 };
    // 卡片下方条带里可能有 ZCode 自己的小元素：让出它们占的横向区间，取剩下最宽的一段（放不全时条内溢出隐藏）
    const hits = occupied(card, top, h, left0, width0);
    if (hits.length) {
      let free = [{ l: left0, r: left0 + width0 }];
      for (const o of hits) {
        free = free.flatMap((f) => {
          const a = o.left - 8;
          const b = o.right + 8;
          if (b <= f.l || a >= f.r) return [f];
          return [{ l: f.l, r: Math.min(a, f.r) }, { l: Math.max(b, f.l), r: f.r }].filter((x) => x.r - x.l > 0);
        });
      }
      const best = free.sort((x, y) => (y.r - y.l) - (x.r - x.l))[0];
      if (best && best.r - best.l >= 120) seg = { l: best.l, w: best.r - best.l };
    }
    bar.style.left = `${seg.l}px`;
    bar.style.width = `${seg.w}px`;
    bar.style.top = `${top}px`;
    if (pop && popFor) positionPop(bar.querySelector(`[data-ls="${popFor}"]`));
    return true;
  }

  /** 卡片下方 [top, top+h] 条带里别人家的小元素（不算我们自己、不算包住卡片的布局容器与大块背景）。 */
  function occupied(card, top, h, left, width) {
    const out = [];
    const seen = new Set();
    bar.style.visibility = 'hidden'; // elementsFromPoint 会跳过 visibility:hidden，免得每次都命中自己
    try {
      for (const y of [top + 3, top + h / 2, top + h - 3]) {
        for (let x = left + 4; x < left + width; x += 20) {
          for (const e of document.elementsFromPoint(x, y)) {
            if (seen.has(e) || e === document.documentElement || e === document.body) continue;
            seen.add(e);
            if (e.closest?.(`#${BAR},#${POP},#lawdesk-drawer,#lawdesk-toast`) || e.contains(card)) continue;
            const rr = e.getBoundingClientRect();
            if (rr.height > 60 || rr.width > width * 0.85 || rr.width < 4) continue; // 布局容器 / 背景层
            const cs = getComputedStyle(e);
            if (cs.visibility === 'hidden' || Number(cs.opacity) === 0) continue;
            out.push(rr);
          }
        }
      }
    } finally {
      bar.style.visibility = '';
    }
    return out;
  }

  function hideBar() {
    if (bar) { bar.classList.remove('show'); bar.style.display = 'none'; }
    closePop();
  }

  function render(d) {
    ensureBar();
    const has = d && d.available && !d.empty && !d.off && (d.turns || d.totalTokens > 0);
    if (!has) { hideBar(); return; }
    const html = barHtml(d);
    if (html !== lastSig) { bar.innerHTML = html; lastSig = html; }
    bar.style.display = '';
    if (!place()) { hideBar(); return; }
    requestAnimationFrame(() => bar?.classList.add('show'));
    if (pop && popFor) pop.innerHTML = popHtml(popFor, d);
    watchComposer();
  }

  // ---------------------------------------------------------------- 明细浮层

  const row = (k, v) => `<div class="lp-r"><span>${k}</span><b>${v}</b></div>`;
  function winRow(w) {
    const left = Math.max(0, Math.round((100 - w.percentUsed) * 10) / 10);
    return `<div class="lp-w ${leftTone(left)}"><span>${esc(w.label)}</span><span class="lp-bar"><i style="width:${left}%"></i></span><b>余 ${left}%</b>${w.resetAt ? `<small>${esc(resetIn(w.resetAt))}</small>` : ''}</div>`;
  }

  function popHtml(key, d) {
    const time = new Date(d.updatedAt || Date.now()).toLocaleTimeString();
    const foot = `<div class="lp-foot">${time} · 读自本机 ZCode 会话库${d.guessed ? ' · 未认出当前会话，显示最近一条' : ''}</div>`;
    if (key === 'act') {
      return `<div class="lp-h">会话统计${d.activeTurn ? '<small>生成中</small>' : ''}</div>
        ${row('轮次 / 步骤', `${d.turns} 轮 ${d.steps || 0} 步`)}
        ${d.lastSpeed ? row('最近一次输出速度', `${d.lastSpeed} tok/s`) : ''}
        ${d.speed ? row('平均输出速度', `${d.speed} tok/s`) : ''}
        ${d.ttftSteps > 0 ? row('首 token 平均', dur(d.ttftMs)) : ''}
        <div class="lp-hr"></div>
        ${row('模型用时', dur(d.llmMs))}${row('工具调用用时', dur(d.toolMs))}
        ${(d.models || []).length > 1 ? `<div class="lp-hr"></div>${d.models.map((m) => row(esc(m.id), `${m.reqs} 次 · 出 ${tok(m.output)}`)).join('')}` : ''}${foot}`;
    }
    if (key === 'use') {
      return `<div class="lp-h">Token 用量<small>精确 ${int(d.totalTokens)}</small></div>
        ${row('总量', `${tok(d.totalTokens)} tok`)}${d.cacheHit != null ? row('缓存命中', `${d.cacheHit}%`) : ''}
        <div class="lp-hr"></div>
        ${row('未命中输入', int(d.uncachedInputTokens))}${row('缓存读', int(d.cacheReadTokens))}${row('缓存写', int(d.cacheWriteTokens))}${row('输出', int(d.outputTokens))}${foot}`;
    }
    if (key === 'ctx') {
      return `<div class="lp-h">上下文<small>${esc(d.modelId || '未知模型')}</small></div>
        ${row('最近一轮 prompt', `${tok(d.ctxTokens)} tok`)}${row('上限', `${tok(d.ctxLimit)} tok`)}${row('占用', `${d.ctxPct}%`)}
        <div class="lp-foot">上限来源：${CTX_SRC[d.ctxLimitSource] || d.ctxLimitSource}${d.ctxPct >= 70 ? ' · 快满了，可考虑让 AI 压缩上下文或开新会话' : ''}</div>`;
    }
    if (key === 'quota' && d.quota) {
      const q = d.quota;
      const body = !q.ok ? `<div class="lp-r"><span>${esc(q.error || '查询失败')}</span></div>`
        : q.balance ? row('账户余额', esc(money(q.balance)))
          : (q.windows || []).map(winRow).join('');
      return `<div class="lp-h"><span class="ls-mark ls-p-${esc(q.provider)}">${MARK[q.provider] || '?'}</span>${esc(q.label)}<small>当前模型 ${esc(d.modelId || '')}</small></div>
        ${body}<div class="lp-foot">${q.fetched_at ? `${new Date(q.fetched_at).toLocaleTimeString()} 查询 · ` : ''}每 10 分钟更新 · 账号在工作台 设置 → AI 额度</div>`;
    }
    return '';
  }

  function positionPop(anchor) {
    if (!pop || !anchor) return;
    const r = anchor.getBoundingClientRect();
    const w = pop.offsetWidth;
    const h = pop.offsetHeight;
    pop.style.left = `${Math.max(8, Math.min(r.left + r.width / 2 - w / 2, innerWidth - w - 8))}px`;
    const above = r.top - h - 8;
    pop.style.top = `${above >= 8 ? above : r.bottom + 8}px`;
  }

  function openPop(key, anchor) {
    closePop();
    if (!data) return;
    pop = document.createElement('div');
    pop.id = POP;
    pop.setAttribute('role', 'dialog');
    pop.innerHTML = popHtml(key, data);
    document.body.appendChild(pop);
    popFor = key;
    anchor.setAttribute('aria-expanded', 'true');
    positionPop(anchor);
    requestAnimationFrame(() => pop?.classList.add('show'));
    setTimeout(() => {
      document.addEventListener('pointerdown', onOutside, true);
      document.addEventListener('keydown', onEsc, true);
    }, 0);
  }
  function closePop() {
    pop?.remove();
    pop = null;
    if (popFor) bar?.querySelector(`[data-ls="${popFor}"]`)?.setAttribute('aria-expanded', 'false');
    popFor = '';
    document.removeEventListener('pointerdown', onOutside, true);
    document.removeEventListener('keydown', onEsc, true);
  }
  function onOutside(e) { if (pop && !pop.contains(e.target) && !e.target.closest?.(`#${BAR}`)) closePop(); }
  function onEsc(e) { if (e.key === 'Escape' && pop) { e.stopPropagation(); closePop(); } }

  async function onBarClick(e) {
    const el = e.target.closest('[data-ls]');
    if (!el) return;
    e.stopPropagation();
    const key = el.dataset.ls;
    if (key === 'close') {
      hideBar();
      try { await api('/api/prefs', { method: 'POST', body: JSON.stringify({ statsBar: false }) }); } catch { /* 离线时只隐藏本次 */ }
      showHint('统计条已隐藏；工作台 设置 → 外观与动效 可重新打开');
      return;
    }
    if (popFor === key) closePop();
    else openPop(key, el);
  }

  function showHint(text) {
    let t = document.getElementById('lawdesk-toast');
    if (!t) { t = document.createElement('div'); t.id = 'lawdesk-toast'; document.body.appendChild(t); }
    t.textContent = text;
    t.classList.add('show');
    clearTimeout(showHint.t);
    showHint.t = setTimeout(() => t.classList.remove('show'), 3200);
  }

  // ---------------------------------------------------------------- 跟随输入框尺寸

  function watchComposer() {
    if (watchIv) return;
    const reflow = () => { try { place(); } catch { /* */ } };
    addEventListener('resize', reflow);
    watchComposer.off = () => removeEventListener('resize', reflow);
    // React 可能重建输入框节点：低频换绑观察目标（输入框 → 卡片整条祖先链）
    watchIv = setInterval(() => {
      try {
        const el = composerEl();
        const card = el && cardOf(el);
        const chain = [];
        for (let cur = el; cur; cur = cur.parentElement) { chain.push(cur); if (cur === card || chain.length > 10) break; }
        const sig = chain.map((n) => `${n.tagName}:${n.className}`).join('|');
        if (sig !== roSig) {
          roSig = sig;
          ro?.disconnect();
          if (chain.length) { ro = ro || new ResizeObserver(reflow); chain.forEach((n) => ro.observe(n)); }
          reflow();
        }
      } catch { /* */ }
    }, 800);
  }

  // ---------------------------------------------------------------- 轮询

  async function tick() {
    if (stopped) return;
    let next = SLOW_MS;
    try {
      const comp = document.visibilityState === 'visible' ? composerEl() : null;
      if (!comp) { hideBar(); next = HIDDEN_MS; }
      else {
        const sid = currentSessionId(comp);
        data = await api(`/api/session-stats${sid ? `?sid=${encodeURIComponent(sid)}` : ''}`);
        if (data?.off) { hideBar(); next = HIDDEN_MS * 3; }
        else { render(data); if (data?.activeTurn) next = FAST_MS; }
      }
    } catch {
      hideBar(); // 启动器退出 / 辅助服务没起
      next = HIDDEN_MS;
    }
    if (!stopped) timer = setTimeout(tick, next);
  }

  // 切会话时立即刷新（点侧栏会话行 / 新建）
  function onNav(e) {
    if (e.target.closest?.('[data-task-item-key], [data-session-id]')) { clearTimeout(timer); timer = setTimeout(tick, 250); }
  }
  function onVisible() { if (document.visibilityState === 'visible') { clearTimeout(timer); tick(); } }

  function start() {
    const st = document.createElement('style');
    st.id = 'lawdesk-stats-style';
    st.textContent = STYLE;
    (document.head || document.documentElement).appendChild(st);
    document.addEventListener('click', onNav, true);
    document.addEventListener('visibilitychange', onVisible);
    window.__lawdeskStatsCleanup = () => {
      stopped = true;
      clearTimeout(timer);
      clearInterval(watchIv);
      watchComposer.off?.();
      ro?.disconnect();
      closePop();
      document.removeEventListener('click', onNav, true);
      document.removeEventListener('visibilitychange', onVisible);
      for (const id of ['lawdesk-stats-style', BAR, POP]) document.getElementById(id)?.remove();
    };
    tick();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
  else start();
})();
