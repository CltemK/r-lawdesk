// r-lawdesk · RSY
// 律所工作台 Pro · 注入 ZCode 应用页面的侧栏增强（启动器经 CDP 注入，不改客户端文件）。
// 视觉语言沿用工作台 ui-kit（90-平台层/ui-kit/src/tokens.css）：暖灰表面、陶土主色、发丝细边。
//
// 定位：案件 = ZCode 项目（工作区），一个案件下可以有多个会话。
// 侧栏独立区块（不动 ZCode 自己的任何节点）· 未读专属行（2026-11-10 二轮定案）：
//   R  律所工作台        ← 标题行：●N运行 ●N待查看 在办N 计数；点＝开抽屉并回到上次停的页面（项目/事项/分类；
//                          面板自己记位置；停在首页时直达当前会话所属案件。2026-12-09 起不再强制回看板，回看板走面板内返回键）
//   ✦ 案件行            ← 列「待查看」（运行完未读）与「运行中」两种，行样式一致、只换标识（2026-11-26 用户定案：
//                          侧栏不能只当入口）：待查看＝绿点、运行中＝陶土呼吸点；同一案两种都有时一行挂两个标识。
//                          行首色点＝分类；点行＝直接切到该案最新未读会话 / 正在运行的会话（对话优先）；
//                          定位不到会话才退回开抽屉沉浸页。超过 8 行时末尾一行「还有 K 件 · 看板」。
//   （「全部 N 案 · 看板」收口行 2026-11-26 删除：与标题行同一去处，重复入口。）
// 「待查看」只在用户明确看过时清除：点会话行、经工作台进会话、选中项切到该会话、或在该会话主区里有操作。
//   旧做法「侧栏选中的就是看过的」会把一直停在选中态的会话一跑完就清掉——人不在、抽屉开着时也算看过（2026-11-26 事故）。
//
// 进对话/开新对话的通道：抽屉沉浸页会话卡 → open-session/new-session 消息；案件不是当前工作区时由 helper 托管
//   spawn `ZCode.exe --open-workspace <路径>`（右键集成同款，全程无确认；zcode:// 深链只剩兜底）。
//   新会话（1.1.0 起）：点该案分区自带的「新建任务」按钮，等主区出现空白草稿后往输入框落目录；按钮没渲染时
//   切工作区再新建。官方通道 workbench.startDraft 暂停使用（OFFICIAL_DRAFT=false）：实测它收下
//   目标工作区参数却不认——草稿落进 ZCode 暂存区，发首条消息后归到当时活动的工作区，会话既不进项目也挂不上事项。
//   会话→事项归属：事项页「＋新会话」只向 helper 登记意图；配对由 helper 按「会话创建时间不早于意图」完成，
//   注入层不再按侧栏选中行/更新时间挂会话（旧做法会把同项目下的旧会话改挂到新事项——2026-11-24）。
// 抽屉：铺满对话区（左缘贴侧栏右缘）；面板进 proj/item 视图时自动全屏专注（lawdesk:geom，左缘推到 0），
//   Esc 分层＝先退全屏、再收抽屉；左缘把手收回（贴右缘），右缘小把手再展开。
(function lawdeskInject() {
  // 版本化注入：热更新时先卸掉旧实例（清节点/属性/监听），避免双实例与样式残留
  const VERSION = '1.5.0'; // 注入层独立版本线随正式版并轨；只做相等比较，热更新靠「与已注入值不同」
  // 官方开草稿通道（helper → 扩展 → workbench.startDraft）：默认关。实测问题：
  // startDraft 回 ok，但草稿建在 <ZCode 数据>/.zcode/workspace/draft-… 暂存区，发首条消息后落到当时活动的工作区、
  // 不在目标项目根——意图按工作区根配对，会话挂不上事项、也不进项目。历史上挂对的会话全部走分区原生按钮。
  // 等 ZCode 修好 targetWorkspace 再打开（打开前补真机验证：从别的工作区发起，会话 workspace_path 必须是目标根）。
  const OFFICIAL_DRAFT = false;
  if (typeof window === 'undefined' || window.__lawdeskInjected === VERSION) return;
  if (typeof window.__lawdeskCleanup === 'function') { try { window.__lawdeskCleanup(); } catch { /* */ } }
  window.__lawdeskInjected = VERSION;
  const BOOT = window.__LAWDESK__ || {};
  const POLL_MS = 3000;

  const ICON = {
    chevron: '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m9 18 6-6-6-6"/></svg>',
    gripClose: '<svg viewBox="0 0 24 24" width="13" height="26" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m15 18-6-6 6-6"/></svg>',
    gripOpen: '<svg viewBox="0 0 24 24" width="12" height="24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m9 18 6-6-6-6"/></svg>',
    panel: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="18" height="18" x="3" y="3" rx="2"/><path d="M15 3v18"/></svg>',
    x: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 6 6 18M6 6l12 12"/></svg>',
  };

  const STYLE = `
  :root{--lw-fg:#151515;--lw-muted:#6d6b67;--lw-border:rgb(21 21 21/.1);--lw-surface:#fafaf8;--lw-card:#fff;
    --lw-primary:#c6613f;--lw-clay:#d97757;--lw-clay-soft:#fbf3ef;--lw-hover:rgb(21 21 21/.05);--lw-ok:#3f9b6a;
    --lw-cat-litigation:#c6613f;--lw-cat-counsel:#3f9b6a;--lw-cat-special:#2a78d6;--lw-cat-other:#7d6f57;
    --lw-shadow-pop:0 0 0 1px var(--lw-border),0 8px 24px rgb(0 0 0/.12),0 2px 6px rgb(0 0 0/.08);
    --lw-ease:cubic-bezier(.16,1,.3,1)}
  html[data-lw-dark]{--lw-fg:#f5f5f3;--lw-muted:#a3a29c;--lw-border:rgb(255 255 255/.09);--lw-surface:#151515;--lw-card:#1c1c1b;
    --lw-clay-soft:rgb(217 119 87/.15);--lw-hover:rgb(255 255 255/.05);
    --lw-cat-litigation:#c6613f;--lw-cat-counsel:#5ab381;--lw-cat-special:#5a9ae8;--lw-cat-other:#a89a7d;
    --lw-shadow-pop:inset 0 0 0 1px rgb(255 255 255/.1),0 8px 28px rgb(0 0 0/.65),0 2px 8px rgb(0 0 0/.45)}

  .lw-dot{display:inline-block;width:6px;height:6px;flex:none;border-radius:50%;background:color-mix(in oklch,var(--lw-muted) 45%,transparent)}
  .lw-dot[data-kind=running]{background:var(--lw-clay);animation:lw-blink 1.2s ease-in-out infinite}
  .lw-dot[data-kind=ok]{background:var(--lw-ok)}
  @keyframes lw-blink{0%,100%{opacity:.3}50%{opacity:1}}

  /* ── 独立区块：与 ZCode 自带列表发丝细边区隔；左右内边距对齐「新建任务」（8px 外沿 + 10px 行内） */
  #lawdesk-block{margin:6px 8px 8px;border-top:1px solid var(--lw-border);border-bottom:1px solid var(--lw-border);
    padding:8px 0 6px;display:flex;flex-direction:column;gap:1px}
  #lawdesk-block .lw-head{display:flex;align-items:center;gap:8px;min-height:30px;padding:2px 10px;border-radius:8px;cursor:pointer;
    font-size:13px;color:inherit;user-select:none;transition:background-color 120ms}
  #lawdesk-block .lw-head:hover{background:var(--lw-hover)}
  #lawdesk-block .lw-head .lw-mark{display:grid;place-items:center;width:20px;height:20px;flex:none;border-radius:6px;background:var(--lw-primary);color:#fff;
    font:700 12px/1 ui-serif,"Iowan Old Style",Georgia,"PingFang SC","Microsoft YaHei",serif}
  #lawdesk-block .lw-head .lw-title{flex:1;min-width:0;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  #lawdesk-block .lw-head .lw-meta{display:inline-flex;align-items:center;gap:5px;font-size:11px;color:var(--lw-muted);font-variant-numeric:tabular-nums}
  #lawdesk-block .lw-head .lw-icon{display:grid;place-items:center;width:22px;height:22px;border-radius:6px;color:var(--lw-muted)}
  #lawdesk-block .lw-head:hover .lw-icon{color:inherit}

  /* 行首分类色点：分类是案件属性，不做层级（两级化定案 2026-11-10；色值同面板 --cat-*） */
  #lawdesk-block .lw-cdot{flex:none;width:6px;height:6px;border-radius:50%;background:color-mix(in oklch,var(--lw-muted) 45%,transparent)}
  #lawdesk-block .lw-cdot[data-cat=litigation]{background:var(--lw-cat-litigation)}
  #lawdesk-block .lw-cdot[data-cat=counsel]{background:var(--lw-cat-counsel)}
  #lawdesk-block .lw-cdot[data-cat=special]{background:var(--lw-cat-special)}
  #lawdesk-block .lw-cdot[data-cat=other]{background:var(--lw-cat-other)}

  /* 项目行（工作台自己的节点，不碰 ZCode 的）：未读专属——只承载原生列表表达不了的「待查看」 */
  #lawdesk-block .lw-row{display:flex;align-items:center;gap:6px;min-height:28px;margin:1px 0;padding:3px 10px;border-radius:8px;cursor:pointer;
    font-size:12px;color:inherit;user-select:none;transition:background-color 120ms;white-space:nowrap}
  #lawdesk-block .lw-row:hover{background:var(--lw-hover)}
  #lawdesk-block .lw-row .lw-name{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis}
  #lawdesk-block .lw-badge{display:inline-flex;align-items:center;gap:4px;flex:none;font-size:11px;font-weight:500;line-height:1;color:var(--lw-muted)}
  #lawdesk-block .lw-badges{display:inline-flex;align-items:center;gap:8px;flex:none}
  #lawdesk-block .lw-badge[data-k=running]{color:var(--lw-clay)}
  #lawdesk-block .lw-empty{min-height:24px;padding:2px 10px;font-size:11px;color:var(--lw-muted);display:flex;align-items:center}
  /* 收口行：看板入口；未读超出上限时显示「还有 K 件待查看」 */
  #lawdesk-block .lw-more{display:flex;align-items:center;gap:4px;min-height:24px;margin-top:1px;padding:2px 10px;border-radius:8px;cursor:pointer;
    font-size:11px;color:var(--lw-muted);user-select:none;transition:background-color 120ms,color 120ms}
  #lawdesk-block .lw-more:hover{background:var(--lw-hover);color:var(--lw-fg)}
  #lawdesk-block .lw-more svg{opacity:.7}
  @media (prefers-reduced-motion:reduce){.lw-dot{animation:none !important}}

  /* 抽屉：铺满对话区（左缘贴侧栏右边、顶天立地），不盖左侧列表——操作工作台时本就无法同时对话，窄浮窗浪费 */
  #lawdesk-drawer{position:fixed;top:0;right:0;bottom:0;z-index:2147483000;display:flex;flex-direction:column;
    background:var(--lw-surface);color:var(--lw-fg);border-left:1px solid var(--lw-border);overflow:visible;
    transform:translateX(100%);transition:transform 300ms var(--lw-ease)}
  #lawdesk-drawer.open{transform:none}
  /* ZCode 是无边框 Electron 窗口：顶部一条 -webkit-app-region:drag 的拖拽区。拖拽区按「主文档里的矩形」算，
     与层叠顺序无关——抽屉盖在它上面也没用，落在那条矩形里的真实鼠标点击会被窗口当成「拖标题栏」吞掉，
     页面收不到任何事件（合成点击不经过窗口层，所以自动化测不出）。Electron 的正解是给盖在上面的元素声明
     no-drag，把自己的矩形从拖拽区里挖掉。0.4.28~0.5.22 的下移 64px / 抖宽度 / 重载 iframe 都是在绕这件事。 */
  #lawdesk-drawer,#lawdesk-drawer iframe,#lawdesk-drawer-tab,#lawdesk-block,#lawdesk-toast{-webkit-app-region:no-drag;app-region:no-drag}
  /* 兜底开关（~/.zcode/r-lawdesk/ui.json 里 "safeTop": true）：no-drag 在某版 ZCode 上不生效时，让抽屉整体从拖拽条下方开始 */
  #lawdesk-drawer[data-lw-safe-top="1"]{top:56px}
  /* 左缘「贴边收起」把手（开着时贴抽屉左缘，点击收回）；收起后右缘留展开小把手 */
  .lw-drawer-grip{position:absolute;left:0;top:50%;transform:translate(-50%,-50%);width:20px;height:72px;border:1px solid var(--lw-border);
    border-radius:8px;background:var(--lw-card);color:var(--lw-muted);cursor:pointer;display:grid;place-items:center;
    box-shadow:0 2px 10px rgb(0 0 0/.1);z-index:1;transition:color 120ms,background-color 120ms}
  .lw-drawer-grip:hover{color:var(--lw-primary);background:var(--lw-clay-soft)}
  #lawdesk-drawer:not(.open) .lw-drawer-grip{display:none} /* 收起后左把手随抽屉出画，避免和右缘展开把手重合 */
  #lawdesk-drawer-tab{position:fixed;right:0;top:50%;transform:translateY(-50%);width:18px;height:64px;border:1px solid var(--lw-border);
    border-right:0;border-radius:8px 0 0 8px;background:var(--lw-card);color:var(--lw-muted);cursor:pointer;display:none;
    place-items:center;box-shadow:-2px 2px 10px rgb(0 0 0/.1);z-index:2147482999}
  #lawdesk-drawer-tab.show{display:grid}
  #lawdesk-drawer iframe{flex:1;border:0;width:100%;background:var(--lw-surface)}
  #lawdesk-toast{position:fixed;left:50%;bottom:96px;transform:translateX(-50%);z-index:2147483001;background:var(--lw-fg);color:var(--lw-surface);
    padding:7px 14px;border-radius:10px;font-size:12px;opacity:0;transition:opacity 200ms;pointer-events:none;box-shadow:var(--lw-shadow-pop)}
  #lawdesk-toast.show{opacity:.95}`;

  let data = null;
  // entry：整块显示。（0.5.15 未读专属行后 badges/runningGlow/group/autoHide 均无消费者；服务端仍会下发，忽略即可）
  let prefs = { entry: true };

  const norm = (p) => {
    let s = String(p || '').replace(/[\\/]+/g, '/').replace(/\/+$/, '');
    if (/^\/?[a-z]:/i.test(s)) s = s.toLowerCase();
    return s;
  };
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  /** 会话行 key＝`<工作区路径>:<task_id>`（路径里可能有盘符冒号，按最后一个冒号切）；不合形返回 null。 */
  const splitKey = (key) => {
    const cut = String(key || '').lastIndexOf(':');
    return cut > 1 ? { root: key.slice(0, cut), taskId: key.slice(cut + 1) } : null;
  };
  /** 案件库里根目录为 root 的案件（面板消息 / 区块点击都按 root 认案）。 */
  const projectByRoot = (root) => (data?.projects || []).find((x) => x.root === root);
  // ZCode 项目索引的查找表：每次轮询到新数据时建一次（setData）。区块在对话流式输出期间每 150ms 就可能
  // 重绘一次，原先每个案件每次重绘都线性扫一遍索引并反复 norm 路径。
  let zIndex = { byId: new Map(), byRoot: new Map(), order: new Map() };
  function setData(d) {
    data = d;
    const idx = { byId: new Map(), byRoot: new Map(), order: new Map() };
    (d?.zcode?.projects || []).forEach((z, i) => {
      idx.order.set(z, i);
      if (!idx.byId.has(z.id)) idx.byId.set(z.id, z);
      for (const r of z.roots || []) { const k = norm(r); if (!idx.byRoot.has(k)) idx.byRoot.set(k, z); }
    });
    zIndex = idx;
  }
  // project_id → 路径：任务行挂载时学到的记一份（ZCode 索引读不到时的兜底）
  let pidPath = {};
  try { pidPath = JSON.parse(localStorage.getItem('lawdesk.pidPath') || '{}') || {}; } catch { /* */ }
  const savePidPath = () => { try { localStorage.setItem('lawdesk.pidPath', JSON.stringify(pidPath)); } catch { /* */ } };

  async function api(pathname, opts = {}) {
    const r = await fetch(`${BOOT.helper}${pathname}`, {
      ...opts, headers: { 'content-type': 'application/json', 'x-lawdesk-token': BOOT.token, ...(opts.headers || {}) },
    });
    if (!r.ok) throw new Error(`${pathname} ${r.status}`);
    return r.json();
  }

  function toast(text, ms = 2600) {
    let t = document.getElementById('lawdesk-toast');
    if (!t) { t = document.createElement('div'); t.id = 'lawdesk-toast'; document.body.appendChild(t); }
    t.textContent = text;
    t.classList.add('show');
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => t.classList.remove('show'), ms);
  }

  /** 执行轨迹（排障）：写 ~/.zcode/r-lawdesk/inject-trace.log，用户点一次即可回读，不需要 CDP。 */
  function trace(tag, extra = '') {
    try { api('/api/trace', { method: 'POST', body: JSON.stringify({ v: VERSION, tag, extra: String(extra).slice(0, 300) }) }).catch(() => {}); } catch { /* */ }
  }

  // 深浅色跟随 ZCode：按侧栏实际底色亮度判断（不依赖类名）
  function syncTheme() {
    let n = document.querySelector('aside[data-testid="sidebar"]') || document.body;
    let rgb = null;
    while (n && n !== document.documentElement) {
      const m = getComputedStyle(n).backgroundColor.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?/);
      if (m && (m[4] === undefined || Number(m[4]) > 0.5)) { rgb = m.slice(1, 4).map(Number); break; }
      n = n.parentElement;
    }
    const dark = rgb ? (0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2]) < 128
      : document.documentElement.classList.contains('dark');
    if (dark) document.documentElement.setAttribute('data-lw-dark', '');
    else document.documentElement.removeAttribute('data-lw-dark');
    return dark;
  }

  // ---------------------------------------------------------------- ZCode 侧栏读数（视觉排序集中在 prioritizeNativeList）

  /** 当前侧栏视图：project=按项目分组（section 行=项目）；task=会话平铺（li 行=会话，key 带工作区路径）。 */
  function readSidebar() {
    const out = { mode: 'none', byPath: new Map(), byName: new Map() }; // normPath -> { section?, lis[], pid? }
    const add = (p, v) => {
      const k = norm(p);
      if (!k) return;
      if (!out.byPath.has(k)) out.byPath.set(k, { lis: [] });
      Object.assign(out.byPath.get(k), v);
    };
    let learned = false;
    for (const sec of document.querySelectorAll('section[data-project-id]')) {
      const host = sec.getAttribute('data-project-host');
      if (host !== null && host !== 'local') continue;
      const id = sec.getAttribute('data-project-id');
      // ① ZCode 项目索引（最可靠：折叠、没有会话的项目也认得出）
      const z = zIndex.byId.get(id);
      const roots = z ? z.roots.slice() : [];
      // ② 挂载着的会话行
      for (const el of sec.querySelectorAll('[data-task-item-key]')) {
        const k = splitKey(el.getAttribute('data-task-item-key'));
        if (k) {
          const p = k.root;
          if (!roots.some((r) => norm(r) === norm(p))) roots.push(p);
          if (pidPath[id] !== p) { pidPath[id] = p; learned = true; }
          break;
        }
      }
      // ③ 以前学到的
      if (!roots.length && pidPath[id]) roots.push(pidPath[id]);
      for (const r of roots) add(r, { section: sec, pid: id });
      // ④ 名称（ZCode 默认项目名=文件夹名）：路径全不知道时按名找
      const name = (z?.name || sec.querySelector('[data-testid="virtual-project-toggle"]')?.textContent || '').trim();
      if (name) out.byName.set(name, { section: sec, pid: id, lis: [] });
      out.mode = 'project';
    }
    if (learned) savePidPath();
    for (const li of document.querySelectorAll('li[data-task-item-key]')) {
      const k = splitKey(li.getAttribute('data-task-item-key'));
      if (!k) continue;
      add(k.root, {});
      out.byPath.get(norm(k.root)).lis.push(li);
      if (out.mode !== 'project') out.mode = 'task';
    }
    return out;
  }

  /** 这个案件在 ZCode 里对应的项目（侧栏行 + 索引条目）。 */
  function locate(p, sb) {
    const hit = sb.byPath.get(norm(p.root)) || sb.byName.get(p.folder) || null;
    // 索引条目：侧栏行的 project_id 命中或根路径命中，两者都中时取索引里靠前的那条（与原线性查找同序）
    const a = (hit?.pid && zIndex.byId.get(hit.pid)) || null;
    const b = zIndex.byRoot.get(norm(p.root)) || null;
    const z = a && b ? (zIndex.order.get(a) <= zIndex.order.get(b) ? a : b) : (a || b);
    return { hit, z };
  }

  /** 案件在侧栏里的原生分区节点（只读定位，用于代理点击它自带的展开/新建按钮）。 */
  function sectionOf(p) {
    const { hit, z } = locate(p, readSidebar());
    return (z && z.id && document.querySelector(`section[data-project-id="${CSS.escape(z.id)}"]`)) || hit?.section || null;
  }

  /** 当前选中的会话（ZCode 选中态类名 bg-selected，2026-11-07 CDP 实证）。 */
  function selectedTaskKey() {
    const el = document.querySelector('[data-task-item-key][class*="bg-selected"], [data-task-item-key][aria-selected="true"], [data-task-item-key][aria-current="true"], [data-task-item-key][data-active="true"]');
    return el ? el.getAttribute('data-task-item-key') : '';
  }

  /** 案件的显示状态：侧栏转圈（DOM）或钩子标记＝运行中；否则看未读。
   *  （0.5.15 未读专属行之后「当前案」不再占行，原先每次重绘都算的选中归属已无消费者，0.5.18 去掉。） */
  function matterState(p, sb) {
    const { hit } = locate(p, sb);
    const domRunning = !!(hit && ((hit.section && hit.section.querySelector('[data-task-item-key] svg[class*="lucide-loader"]')) || hit.lis.some((li) => li.querySelector('svg[class*="lucide-loader"]'))));
    const state = domRunning || p.running ? 'running' : p.unread ? 'unread' : '';
    return { state, domRunning };
  }

  async function waitFor(fn, ms = 2500) {
    const t0 = Date.now();
    for (;;) {
      const v = fn();
      if (v || Date.now() - t0 > ms) return v || null;
      await sleep(80);
    }
  }

  function isExpanded(sec) {
    const t = sec.querySelector('[data-testid="virtual-project-toggle"]');
    const a = t?.getAttribute('aria-expanded') ?? sec.querySelector('[aria-expanded]')?.getAttribute('aria-expanded');
    if (a === 'true' || a === 'false') return a === 'true';
    return !!sec.querySelector('[data-task-item-key]');
  }

  /** 点案件行（两级化定案 2026-11-10）：只打开工作台抽屉并聚焦该案沉浸页——
   *  不切工作区、不进对话；进对话走抽屉沉浸页会话卡或 ZCode 原生列表，行尾「＋」开新对话。 */
  function openCaseHome(p) {
    toggleDrawer(true);
    focusCaseInPanel(p.root);
  }

  /** 点「待查看」行（0.5.17 用户定案：对话优先）——直接切到该案最新一条未读会话，
   *  成果在对话里直接可见，不再绕工作台抽屉；没有可定位的会话才退回开抽屉沉浸页。 */
  async function openCaseLatest(p) {
    const { z } = locate(p, readSidebar());
    const unList = p.unread_sessions || [];
    const un = new Set(unList);
    const list = z?.sessions || [];
    // 若有未读会话已不在该案可见会话列表中（已删/无头/归档），用户明确点进该案「待查看」时一并清除，避免死挂
    if (list.length && unList.length) {
      const visible = new Set(list.map((s) => s.task_id));
      const ghosts = unList.filter((id) => !visible.has(id));
      if (ghosts.length) markSessionsSeen(ghosts);
    }
    const target = list.find((s) => un.has(s.task_id)) || list[0];
    if (target?.task_id) return openSession(p, target.task_id);
    openCaseHome(p);
  }

  /** 让 ZCode 切到某案件的工作区（无确认官方通道）。 */
  async function hostOpenWorkspace(p) {
    const r = await api('/api/open-workspace', { method: 'POST', body: JSON.stringify({ root: p.root }) }).catch((e) => ({ ok: false, error: e?.message || String(e) }));
    if (r?.ok) return true;
    toast('正在换一种方式打开，ZCode 可能会询问一次', 4000);
    const a = document.createElement('a');
    a.href = `zcode://workspace/open?path=${encodeURIComponent(p.root)}`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    return false;
  }

  /** 当前工作区路径：选中会话行的 task key 前缀。
   *  新任务草稿没有选中行 → 退回「最近一次确认过的工作区」（lastRoot）：
   *  否则停在草稿态时会被误判为「不是这个案件」，白白切一次工作区后新建命令落在同一草稿上=看着没反应
   *  （2026-11-08 用户报「侧栏新会话不能开、面板能开」的根因路径）。 */
  let lastRoot = ''; // 最近一次可确认的当前工作区
  function currentRoot() {
    const r = splitKey(selectedTaskKey())?.root;
    if (r) lastRoot = r;
    return lastRoot;
  }
  function noteRoot(root) { if (root) lastRoot = root; }

  /** 切到案件下的某条会话：代理点击 ZCode 侧栏真实会话行；行还没渲染就展开项目，再不行先打开工作区。 */
  async function openSession(p, taskId) {
    const rowOf = () => document.querySelector(`li[data-task-item-key$=":${CSS.escape(taskId)}"]`);
    let row = rowOf();
    if (!row) {
      const sec = sectionOf(p);
      if (sec && !isExpanded(sec)) sec.querySelector('[data-testid="virtual-project-toggle"]')?.click();
      row = await waitFor(rowOf, 1800);
    }
    if (row) { row.click(); markSessionSeen(taskId); noteRoot(p.root); toggleDrawer(false); return; } // 进对话＝收起工作台，并按明确动作清除待查看
    toast(`正在打开「${p.name}」…`, 2400);
    await hostOpenWorkspace(p);
    row = await waitFor(rowOf, 1800);
    if (!row) {
      // 工作区打开后分区可能刚挂载且仍是折叠态；再展开一次，不能只等一个从未渲染的会话行。
      const sec = sectionOf(p);
      if (sec && !isExpanded(sec)) sec.querySelector('[data-testid="virtual-project-toggle"]')?.click();
      row = await waitFor(rowOf, 3200);
    }
    if (row) { row.click(); markSessionSeen(taskId); noteRoot(p.root); toggleDrawer(false); }
    else toast(`已进入「${p.name}」，请在左侧列表里点这条会话`, 3600);
  }

  /** 在案件下开新会话（1.1.0 起原生按钮为主）。
   *  ① 点案件分区自带的「新建任务」按钮（data-testid=virtual-project-create-task）——ZCode 自己在该案件下开新任务草稿，
   *     会话工作区就是项目根（历史上挂对事项的会话全部走这条）；等主区出现空白草稿再预填目录。
   *  ② 按钮没渲染（案件不在侧栏/虚拟列表没挂载）→ 请 ZCode 切工作区；切没切成看三路信号
   *     （当前根 / 项目自带按钮出现在侧栏 / 主区变成空白草稿，见函数内注释），成了再走 ① 或直接预填。
   *  官方通道 workbench.startDraft 仅在 OFFICIAL_DRAFT=true 时最先尝试（默认关，原因见常量注释）。
   *  带 item_rel 时先向 helper 登记归属意图；配对按「会话工作区＝项目根 且 创建时间不早于意图」。 */
  async function newSession(p, itemRel = '', customText = '') {
    trace('newSession', `enter root=${p?.root?.slice(-24)} cur=${(currentRoot() || '').slice(-24)} item=${itemRel || '-'}`);
    if (itemRel) {
      try {
        await api('/api/session-intent', { method: 'POST', body: JSON.stringify({ root: p.root, item_rel: itemRel }) });
        toast(`新会话将归到事项：${itemRel.split('/').pop().replace(/^\d{6}_/, '')}`, 3600);
      } catch { trace('intent', '登记失败，会话不挂事项'); }
    }
    if (OFFICIAL_DRAFT) {
      const dir = sessionDirectory(p, itemRel);
      const text = customText || `工作目录：${dir}`;
      const official = await api('/api/start-draft', { method: 'POST', body: JSON.stringify({ root: p.root, text }) })
        .catch((e) => ({ ok: false, error: e?.message || String(e) }));
      if (official?.ok) {
        trace('newTask', `draft started via workbench.startDraft item=${itemRel || '-'}`);
        toast(customText ? '已新开会话并填入任务指令，选好模型后回车发送' : `已开新会话并填入${itemRel ? '事项' : '项目'}目录，确认后发送`, 4200);
        toggleDrawer(false);
        return true;
      }
      trace('newTask', `official channel unavailable: ${official?.error || 'no-response'} ${official?.message || ''}`);
    }
    const variantBefore = headerVariant();
    const btnOf = () => sectionOf(p)?.querySelector('[data-testid="virtual-project-create-task"]') || null;
    let btn = btnOf();
    if (!btn) btn = await waitFor(btnOf, 1600);
    if (btn) {
      try {
        btn.click();
        // 按钮属于目标项目，可安全记根；仍须等到主区出现空白草稿的 composer 才预填，避免写进旧会话。
        noteRoot(p.root);
        trace('newTask', 'via per-project native button');
        await finishNewSession(p, itemRel, variantBefore, customText);
        return;
      } catch (e) { trace('newTask', `native btn click err: ${e?.message || e}`); }
    }
    trace('newSession', 'native button 不可达，走切工作区兜底');
    toast(`正在切到「${p.name}」…`, 2400);
    const { z } = locate(p, readSidebar());
    const latest = (z?.sessions || [])[0]?.task_id || '';
    if (latest) await openSession(p, latest).catch((e) => trace('newSession', `openSession err: ${e?.message || e}`));
    else await hostOpenWorkspace(p);
    // 「切过去了没有」看三路信号，任一成立即可（2026-12-10）；helper 的「已派发 --open-workspace」本身不算切换。
    //   root   当前根已是目标——来自选中会话行或官方 onOpenWorkspacePath 事件（原有判据）。两样都不保证有：
    //          项目头一回在 ZCode 打开时主区是一张空白草稿，没有会话行可认。
    //   button 目标项目自带的「新建任务」按钮出现在侧栏＝ZCode 已登记并打开它：回到路径 ①，点它自己的按钮。
    //   draft  派发前主区是会话、现在变成了空白草稿＝ZCode 打开新工作区时自己开的那张：直接往里填。
    // 只认 root 的旧版：真机 20 次兜底里 3 次误判（2026-11-19、11-30、12-10）——ZCode 日志显示 12-10 那次 2 秒多就已切到
    // 目标并开出草稿，注入层却等满 5 秒报「没能切到」，目录和任务指令都没填。
    const how = await waitFor(() => {
      if (norm(currentRoot()) === norm(p.root)) return 'root';
      if (btnOf()) return 'button';
      if (variantBefore !== 'draft' && draftShown() && findComposer()) return 'draft';
      return null;
    }, 10000);
    trace('newSession', `switchConfirmed=${how || 'null'} cur=${(currentRoot() || '').slice(-24)}`);
    if (!how) {
      toast(`没能切到「${p.name}」：先在左侧 ZCode 列表点一下该案卷，再点「＋ 新会话」`, 5200);
      return false;
    }
    if (how !== 'root') {
      if (how === 'button') {
        btnOf()?.click(); // 与路径 ① 同一个按钮：ZCode 自己在该项目下开草稿
        noteRoot(p.root);
        trace('newTask', 'via per-project native button (after switch)');
      } else trace('newTask', 'ZCode 自开的空白草稿，直接预填');
      await finishNewSession(p, itemRel, variantBefore, customText);
      return;
    }
    await sleep(900);
    if (!fireNewTask()) return false;
    await sleep(900);
    if (selectedTaskKey()) { trace('newTask', 'retry after settle'); fireNewTask(); }
    await finishNewSession(p, itemRel, variantBefore, customText);
  }

  /** 主区顶栏的形态标记。ZCode 只在「当前是新建的空白任务」时给 draft（真机 DOM 实证 2026-11-24：
   *  header[data-testid="workspace-header"][data-workspace-header-variant="draft"|"task"]）。
   *  没有这个标记（主区不在对话视图，或更旧的 ZCode）返回空串。 */
  function headerVariant() {
    return document.querySelector('header[data-testid="workspace-header"][data-workspace-header-variant]')?.getAttribute('data-workspace-header-variant') || '';
  }
  const draftShown = () => headerVariant() === 'draft';

  /** 新会话落地后的统一收尾（备用路径）：确认主区已是空白草稿，再预填项目/事项目录（只填不发送）。
   *  0.5.31 重做「草稿确认」。旧判据是「侧栏没有任何选中行 + 当前根是目标 + 输入框可见」——从别的工作区切过来
   *  头一次必失败（ZCode 自己 2 秒就有了草稿，用户也看得见空对话，这个判据却整整 8 秒不成立；立刻重试才成功），
   *  真机轨迹 2026-11-24 两次复现。现在：
   *   ① 点击前主区是会话、现在顶栏标成 draft → 这个草稿就是这次点击开的，直接认，不看侧栏还留着谁的高亮；
   *   ② 点击前主区已经是草稿（用户本来停在某个空白新任务上）→ 沿用旧判据（目标根下无选中会话且输入框可见）；
   *   ③ 这版 ZCode 没有顶栏标记 → 沿用旧判据。
   *  等待放宽到 20 秒（首次进入某个工作区要冷加载）；等待期间的状态变化写进轨迹，再出问题一眼看得出卡在哪。
   *  填入后回读校验（0.5.30）：Lexical 桥可能晚就绪、草稿挂载瞬间可能重置文本，不在就重试。 */
  let draftWaitAt = 0;
  async function finishNewSession(p, itemRel, variantBefore = '', customText = '') {
    let lastSig = '';
    const composer = await waitFor(() => {
      const selected = selectedTaskKey();
      const variant = headerVariant();
      const c = findComposer();
      const sig = `header=${variant || '-'} selected=${selected ? selected.slice(-8) : '-'} composer=${c ? 'y' : 'n'} cur=${(currentRoot() || '').slice(-14)}`;
      if (sig !== lastSig && Date.now() - draftWaitAt > 1000) { lastSig = sig; draftWaitAt = Date.now(); trace('draft-wait', sig); }
      const legacy = !selected && norm(currentRoot()) === norm(p.root) && !!c;
      if (variant === 'draft' && variantBefore !== 'draft' && c) return c; // ①
      if (variant === 'draft' && legacy) return c; // ②
      if (!variant && legacy) return c; // ③
      return null;
    }, 20000);
    if (!composer) {
      trace('newTask', `draft composer 未确认(${lastSig || '无状态'})，未预填目录`);
      toast('新会话已打开，请确认后再输入内容', 5200);
      toggleDrawer(false);
      return false;
    }
    const dir = sessionDirectory(p, itemRel);
    const text = customText || `工作目录：${dir}`;
    const needle = customText ? customText.slice(0, 24) : dir;
    let landed = false;
    for (let i = 0; i < 6 && !landed; i++) {
      if (i) await sleep(400);
      fillComposer(text, false);
      await sleep(350); // 给 Lexical 一拍：草稿挂载/桥就绪都可能把文本重置掉
      landed = composerText().includes(needle);
    }
    if (!landed) {
      trace('newTask', `prefill not verified after retries item=${itemRel || '-'}`);
      toast(customText ? '没能自动填入任务指令，请重试' : `没能自动填入目录：${dir}`, 5200);
      return false;
    }
    trace('newTask', `draft ready; prefilled item=${itemRel || '-'} custom=${!!customText}`);
    toast(customText ? '已新开前置工作会话并填入指令，选好模型后回车发送' : `已开新会话并填入${itemRel ? '事项' : '项目'}目录，确认后发送`, 4200);
    toggleDrawer(false);
    return true;
  }

  /** 回读输入框现有文本（与 findComposer 同源）：预填后校验文本真的落进编辑器状态。 */
  function composerText() {
    const el = findComposer();
    if (!el) return '';
    const bridge = el.__zcodeLexicalInputE2E;
    if (typeof bridge?.getText === 'function') return String(bridge.getText() || '');
    if (el.tagName === 'TEXTAREA' || el instanceof HTMLInputElement) return String(el.value || '');
    return el.textContent || '';
  }

  function sessionDirectory(p, itemRel = '') {
    // 分隔符跟随项目根的风格：写死 \\ 时 macOS/Linux 上预填的「工作目录」不存在
    const root = String(p.root || '').replace(/[\\/]+$/, '');
    const sep = root.includes('\\') || /^[a-z]:/i.test(root) ? '\\' : '/';
    return itemRel ? `${root}${sep}${String(itemRel).replace(/[\\/]+/g, sep)}` : root;
  }

  function fireNewTask() {
    // 优先点 ZCode 自己的「新建任务」按钮（= 人手点击，模式/焦点等判断都由 ZCode 自己处理）；
    // 找不到按钮才退回官方桥 executeDesktopCommand('zcode:new-task')（= Ctrl+N 同一命令）。
    const native = nativeNewTaskButton();
    if (native) {
      try {
        native.click();
        trace('newTask', 'via native button');
        return true;
      } catch (e) { trace('newTask', `native click failed: ${e?.message || e}`); }
    }
    if (typeof window.zcode?.executeDesktopCommand !== 'function') {
      trace('newTask', 'bridge unavailable');
      toast('请按 Ctrl+N 新建会话', 3200);
      return false;
    }
    try {
      window.zcode.executeDesktopCommand('zcode:new-task');
      trace('newTask', 'via bridge');
      return true;
    } catch (e) {
      trace('newTask', `bridge failed: ${e?.message || e}`);
      toast('请按 Ctrl+N 新建会话', 3200);
      return false;
    }
  }

  /** 找侧栏主导航里的「新建任务」按钮（ZCode 原生入口）。
   *  ZCode 某版起它不再是 button，而是 div[data-testid="task-new-button"][role="group"]，
   *  文本在内层 SPAN（真机 DOM 实证 2026-11-13）——先按 testid 直选，找不到再退回 button 文本匹配。 */
  function nativeNewTaskButton() {
    const nav = document.querySelector('[data-testid="sidebar-primary-navigation"]') || document.querySelector('aside[data-testid="sidebar"]');
    if (!nav) return null;
    const host = nav.querySelector('[data-testid="task-new-button"]');
    if (host) return host;
    const cands = [...nav.querySelectorAll('button, a, [role="button"]')];
    return cands.find((b) => /新建任务|新建会话|新会话|New task|New chat/i.test(`${b.textContent || ''}`)) || null;
  }

  // ---------------------------------------------------------------- 回报辅助服务
  // ① 侧栏转圈看到的运行中项目 → 面板与侧栏口径一致；② 用户在 ZCode 里点开了某会话 → 清掉它的「运行完未读」
  let lastDomRun = '';
  const seenAt = new Map(); // task_id → 最近一次清除请求（1s 节流；同一会话以后再次未读仍能再清）
  function markSessionsSeen(taskIds) {
    const now = Date.now();
    const sids = [...new Set((taskIds || []).map((id) => String(id || '')).filter((sid) => sid && now - (seenAt.get(sid) || 0) >= 1000))];
    if (!sids.length) return;
    const drop = new Set(sids);
    for (const sid of sids) seenAt.set(sid, now);
    // 用户动作已经明确：先更新本地状态，待查看行立即消失；随后以服务端 unread.json 为准轮询。
    for (const p of data?.projects || []) {
      if (!(p.unread_sessions || []).some((id) => drop.has(id))) continue;
      p.unread_sessions = p.unread_sessions.filter((id) => !drop.has(id));
      p.unread = p.unread_sessions.length > 0;
    }
    render();
    api('/api/seen', { method: 'POST', body: JSON.stringify({ session_ids: sids }) })
      .then((r) => { trace('seen', `${sids.join(',')} cleared=${r?.cleared ?? '?'}`); return poll(); })
      .catch(() => { for (const sid of sids) seenAt.delete(sid); });
  }
  function markSessionSeen(taskId) {
    markSessionsSeen([taskId]);
  }
  const isUnread = (sid) => !!sid && (data?.projects || []).some((p) => (p.unread_sessions || []).includes(sid));
  let prevSelKey = null; // null＝还没观察过（注入/重启后第一次看到的选中项不算「切过去」）
  function report(domRun, selKey) {
    const k = domRun.slice().sort().join('\n');
    if (k !== lastDomRun) {
      lastDomRun = k;
      api('/api/dom-running', { method: 'POST', body: JSON.stringify({ roots: domRun }) }).catch(() => { lastDomRun = ''; });
    }
    // 选中项「切换到」某个未读会话才算看过（键盘切换等没经过点击的路径）。一直停在选中态的会话跑完不清：
    // 人可能不在电脑前、或抽屉正盖着主区——2026-11-26 用户报「没点进去待查看就自己消失了」即此路径。
    const first = prevSelKey === null;
    const changed = selKey !== prevSelKey;
    prevSelKey = selKey || '';
    if (!first && changed && selKey) {
      const sid = splitKey(selKey)?.taskId ?? selKey;
      if (isUnread(sid)) markSessionSeen(sid);
    }
  }
  /** 在主区（侧栏与工作台之外）有点击/按键，且抽屉没盖着＝用户正在看当前选中的会话。 */
  const onMainActivity = (e) => {
    const t = e.target;
    if (!(t instanceof Element) || t.closest('aside[data-testid="sidebar"],#lawdesk-block,#lawdesk-drawer,#lawdesk-drawer-tab')) return;
    if (document.getElementById('lawdesk-drawer')?.classList.contains('open')) return;
    const sid = splitKey(selectedTaskKey())?.taskId;
    if (isUnread(sid)) markSessionSeen(sid);
  };

  // 会话→事项归属的配对不在注入层做（0.5.31 起）：注入层只负责在「＋新会话」时登记意图，
  // helper 按「会话创建时间不早于意图」配对。旧的「选中行即时挂接 / 更新时间兜底」会把同项目的旧会话改挂到新事项。

  // ---------------------------------------------------------------- 区块渲染

  /** 案件里正在运行的会话：侧栏转圈的会话行优先，其次钩子记下的会话。 */
  function runningTaskOf(p, sb) {
    const { hit } = locate(p, sb);
    const lis = [...(hit?.section ? hit.section.querySelectorAll('li[data-task-item-key]') : []), ...(hit?.lis || [])];
    const li = lis.find((x) => x.querySelector('svg[class*="lucide-loader"]'));
    return (li && splitKey(li.getAttribute('data-task-item-key'))?.taskId) || (p.running_ids || [])[0] || '';
  }
  /** 会话标题（悬停提示用）。 */
  function taskTitle(p, sb, taskId) {
    if (!taskId) return '';
    const { z } = locate(p, sb);
    return (z?.sessions || []).find((x) => x.task_id === taskId)?.title || '';
  }

  function blockHtml(sb) {
    const selKey = selectedTaskKey();
    const projects = data?.projects || [];
    const rows = [];
    const domRun = [];
    for (const p of projects) {
      const { state, domRunning } = matterState(p, sb);
      if (domRunning) domRun.push(p.root);
      const unreadN = (p.unread_sessions || []).length;
      rows.push({ p, running: state === 'running', unreadN });
    }
    report(domRun, selKey);
    let run = 0, unread = 0, active = 0;
    for (const it of rows) {
      if (it.running) run++;
      if (it.unreadN) unread++;
      if (it.p.status === 'active') active++;
    }
    const meta = data && !data.configured
      ? '<span style="color:var(--lw-primary)">未设置案件库</span>'
      : `${run ? `<span class="lw-dot" data-kind="running"></span>${run}` : ''}${unread ? `<span class="lw-dot" data-kind="ok" style="margin-left:${run ? 4 : 0}px"></span>${unread}` : ''}<span style="margin-left:${run || unread ? 6 : 0}px">在办 ${active}</span>`;
    // 待查看在前（等人处理），运行中在后；同一案两种都有时一行两个标识。上限 8 行防刷屏。
    const live = rows.filter((it) => it.running || it.unreadN)
      .sort((a, b) => (b.unreadN ? 1 : 0) - (a.unreadN ? 1 : 0));
    const CAP = 8;
    let html = live.slice(0, CAP).map((it) => {
      const p = it.p;
      const rootAttr = esc(encodeURIComponent(p.root));
      const runTask = it.running ? runningTaskOf(p, sb) : '';
      const unTask = (p.unread_sessions || [])[0] || '';
      const sessTitle = taskTitle(p, sb, it.unreadN ? unTask : runTask);
      const tip = `${p.name}${sessTitle ? `｜${sessTitle}` : ''}——${it.unreadN ? '点行切到该案最新的待查看会话' : '点行切到正在运行的会话'}`;
      const badges = `${it.unreadN ? `<span class="lw-badge" data-k="unread"><span class="lw-dot" data-kind="ok"></span>待查看${it.unreadN > 1 ? ` ${it.unreadN}` : ''}</span>` : ''}${it.running ? '<span class="lw-badge" data-k="running"><span class="lw-dot" data-kind="running"></span>运行中</span>' : ''}`;
      return `<div class="lw-row" data-act="${it.unreadN ? 'open' : 'run'}" data-root="${rootAttr}" data-task="${esc(it.unreadN ? '' : runTask)}" title="${esc(tip)}"><span class="lw-cdot" data-cat="${esc(p.category || 'other')}"></span><span class="lw-name">${esc(p.name)}</span><span class="lw-badges">${badges}</span></div>`;
    }).join('');
    if (live.length > CAP) html += `<div class="lw-more" data-act="board" title="打开看板">还有 ${live.length - CAP} 件 · 看板${ICON.chevron}</div>`;
    else if (!live.length && data?.configured) html += '<div class="lw-empty">暂无运行中或待查看的会话</div>';
    return `<div class="lw-head" data-act="drawer" title="打开工作台，回到上次停的页面（快捷键 Alt+L）"><span class="lw-mark">R</span><span class="lw-title">律所工作台</span><span class="lw-meta">${meta}</span><span class="lw-icon">${ICON.panel}</span></div>${html}`;
  }

  function render() {
    const anchor = document.querySelector('[data-testid^="sidebar-task-list-re"]');
    if (!anchor || !anchor.parentElement) return;
    let block = document.getElementById('lawdesk-block');
    if (!prefs.entry) { block?.remove(); return; }
    // 多代残留守卫（2026-11-10 真机实证）：热升级链断裂时区块可能由旧代创建、监听还是旧代的
    // （0.5.11 残留监听吞掉标题回看板）——代际标记不符一律拆除重建，监听与当前代码同代。
    if (block && block.dataset.lwGen !== VERSION) { block.remove(); block = null; }
    if (!block) {
      block = document.createElement('div');
      block.id = 'lawdesk-block';
      block.dataset.lwGen = VERSION;
      block.addEventListener('click', (e) => {
        const t = e.target.closest('[data-act]');
        if (!t) return;
        e.stopPropagation();
        const act = t.dataset.act;
        if (act === 'drawer') { toggleDrawer(true); resumeInPanel(); } // 点标题＝开抽屉并回到上次位置（2026-12-09，不再强制回看板）
        else if (act === 'board') { toggleDrawer(true); goHomeInPanel(); } // 收口行＝看板
        else if (act === 'open') {
          const p = projectByRoot(decodeURIComponent(t.dataset.root || ''));
          if (p) openCaseLatest(p); // 待查看行＝直接切到该案最新未读会话（对话优先），定位不到才开抽屉
        } else if (act === 'run') {
          const p = projectByRoot(decodeURIComponent(t.dataset.root || ''));
          if (!p) return;
          const tid = t.dataset.task || runningTaskOf(p, readSidebar());
          if (tid) openSession(p, tid); else openCaseHome(p); // 运行中行＝切到正在运行的会话
        }
      });
    }
    const html = blockHtml(readSidebar());
    if (block.dataset.html !== html) { block.innerHTML = html; block.dataset.html = html; }
    if (!block.parentElement || block.nextElementSibling !== anchor) anchor.parentElement.insertBefore(block, anchor);
  }

  let applying = false;
  function apply() {
    if (applying) return;
    applying = true;
    try { render(); updateDrawerGeom(); } finally { applying = false; }
  }

  // ---------------------------------------------------------------- 浮层抽屉

  /** 抽屉几何：左缘贴 ZCode 侧栏右边（侧栏可折叠/变宽，动态跟随），铺满对话区。
   *  全屏专注态（0.5.16，面板进 proj/item 视图经 lawdesk:geom 请求）：左缘推到 0 盖住侧栏。
   *  ⚠ apply() 在 ZCode 每次 DOM 变化都会跑（150ms 防抖）——几何签名没变就绝不能再动样式（0.5.21 的教训）。 */
  let geomSig = '';
  function updateDrawerGeom() {
    const d = document.getElementById('lawdesk-drawer');
    if (!d) return;
    let left = 0;
    if (d.dataset.lwFull !== '1') {
      const sb = document.querySelector('aside[data-testid="sidebar"]');
      try { left = sb ? Math.round(sb.getBoundingClientRect().right) : 0; } catch { /* */ }
      left = Math.max(0, Math.min(left, Math.floor(window.innerWidth * 0.6)));
    }
    const safeTop = prefs.safeTop ? '1' : '0';
    const sig = `${left}|${window.innerWidth}|${window.innerHeight}|${safeTop}`;
    if (sig === geomSig) return; // 几何没变：不写样式
    geomSig = sig;
    d.style.left = `${left}px`;
    d.dataset.lwSafeTop = safeTop;
    settleInput();
  }

  /** 抽屉几何落定后，让窗口重算一次「哪些地方能点」（0.5.23，取代 0.5.20 的抖宽度与 0.5.22 的重载 iframe）。
   *  为什么需要：拖拽区只在主文档发生布局时重算；而抽屉开合走的是 transform 滑入（纯合成，不触发布局），
   *  所以刚滑进来时窗口手里的 no-drag 矩形还是抽屉在屏幕外的旧位置——顶部那条依旧会吞点击，直到下一次布局。
   *  「缩一下窗口就好」「抖一下宽度就好」都是因为顺带触发了布局。
   *  做法：过渡结束后把抽屉底部内边距改 1px 再改回——一次真实的主文档布局（拖拽区随之重算），
   *  同时 iframe 高度变 1px（跨域 iframe 的输入命中区也跟着刷新，兜住另一种可能的过期）。
   *  内容顶对齐、只动最底下一像素，肉眼不可见：不抖、不闪、不重载，面板状态与未保存的输入都不受影响。
   *  360ms＝300ms 滑入过渡 + 余量；连续触发（拖窗口边缘）只在最后落定时做一次。 */
  let settleTimer = 0;
  function settleInput() {
    clearTimeout(settleTimer);
    settleTimer = setTimeout(() => {
      const d = document.getElementById('lawdesk-drawer');
      if (!d) return;
      d.style.paddingBottom = '1px';
      setTimeout(() => { d.style.paddingBottom = ''; traceDragRegions(d); }, 60);
    }, 360);
  }

  /** 排障：把「与抽屉重叠的拖拽区」记进 inject-trace.log（每种抽屉状态只记一次）。
   *  真机上若还有点不动的地方，这条日志能直接说明是不是拖拽区、是哪个节点。 */
  const dragTraced = new Set();
  function traceDragRegions(d) {
    const key = `${d.classList.contains('open') ? 'open' : 'closed'}|${d.dataset.lwFull === '1' ? 'full' : 'side'}`;
    if (!d.classList.contains('open') || dragTraced.has(key)) return;
    dragTraced.add(key);
    try {
      const box = d.getBoundingClientRect();
      const hits = [];
      for (const el of document.querySelectorAll('body *')) {
        if (d.contains(el)) continue;
        const cs = getComputedStyle(el);
        if ((cs.getPropertyValue('-webkit-app-region') || cs.getPropertyValue('app-region')).trim() !== 'drag') continue;
        const r = el.getBoundingClientRect();
        if (r.width && r.height && r.right > box.left && r.left < box.right && r.bottom > box.top && r.top < box.bottom) {
          hits.push(`${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ''}[${Math.round(r.left)},${Math.round(r.top)} ${Math.round(r.width)}x${Math.round(r.height)}]`);
        }
      }
      const own = getComputedStyle(d).getPropertyValue('-webkit-app-region') || getComputedStyle(d).getPropertyValue('app-region');
      trace('drag-regions', `${key} drawer=[${Math.round(box.left)},${Math.round(box.top)} ${Math.round(box.width)}x${Math.round(box.height)}] own=${own.trim() || '?'} overlap=${hits.length} ${hits.slice(0, 4).join(' ')}`);
    } catch (e) { trace('drag-regions', `err ${e?.message || e}`); }
  }

  /** 全屏专注开关（面板驱动：go('proj'/'item')＝true、go('home'/'cat')＝false；状态跨收起/展开保持，面板每次导航都会重发）。 */
  function setDrawerFull(full) {
    const d = document.getElementById('lawdesk-drawer');
    if (!d) return;
    const want = full ? '1' : '0';
    if (d.dataset.lwFull === want) return;
    d.dataset.lwFull = want;
    if (d.classList.contains('open')) updateDrawerGeom();
  }

  function toggleDrawer(force) {
    let d = document.getElementById('lawdesk-drawer');
    if (!d) {
      d = document.createElement('div');
      d.id = 'lawdesk-drawer';
      // v0.5.8：去掉抽屉标题栏——面板自带标题与收起按钮，标题栏上的三个开关挪进面板「设置 → 左侧栏显示」
      d.innerHTML = `<iframe></iframe><button class="lw-drawer-grip" title="收回工作台（贴右缘）">${ICON.gripClose}</button>`;
      d.querySelector('.lw-drawer-grip').addEventListener('click', () => toggleDrawer(false));
      document.body.appendChild(d);
      // 收起后贴右缘的展开小把手（抽屉本体已整块移出视口）
      const tab = document.createElement('button');
      tab.id = 'lawdesk-drawer-tab';
      tab.title = '展开工作台';
      tab.innerHTML = ICON.gripOpen;
      tab.addEventListener('click', () => toggleDrawer(true));
      document.body.appendChild(tab);
    }
    const open = force === undefined ? !d.classList.contains('open') : force;
    if (open) {
      updateDrawerGeom();
      const f = d.querySelector('iframe');
      const theme = syncTheme() ? 'dark' : 'light';
      if (!f.src || f.dataset.theme !== theme) {
        f.dataset.theme = theme;
        f.src = `${BOOT.helper}/panel?t=${encodeURIComponent(BOOT.token)}&theme=${theme}`;
      }
    }
    d.classList.toggle('open', open);
    document.getElementById('lawdesk-drawer-tab')?.classList.toggle('show', !open && !!d.querySelector('iframe')?.src);
    // 开合走 transform 滑动、不触发布局：落定后补一次（见 settleInput）。收起时同理——把挖掉的矩形还给 ZCode 的拖拽条
    settleInput();
  }

  /** 抽屉打开后面板里聚焦某案件（展开其卡片）：页面 → 宿主页 → 面板板页 的消息链。
   *  抽屉首次打开时面板还在加载（监听器没就位），消息会丢——补发几次。
   *  v0.5.13：focus-case 与 go-home 共用一个单调计数器（面板按同一序号去重）——
   *  「点案件行后马上点标题回看板」时，迟到的 focus-case 补发（旧号）不再把面板拽回沉浸页。 */
  let msgSeq = Date.now();
  /** 面板就绪（0.5.17）：main() 完成即发 lawdesk:panel-ready——叫停还没发出的补发。
   *  抽屉首次打开+面板慢加载时补发会全部落在就绪前（丢失），就绪后迟到的「第一条」
   *  会把用户已抢先导航的视图打回看板/沉浸页（msgSeq 只防同号重放，防不了首条晚到）。 */
  const pendingResends = new Set();
  /** 不随面板就绪叫停的补发，只有 resume 用（见 resumeInPanel）。 */
  const stickyResends = new Set();
  function panelReady() {
    for (const t of pendingResends) { clearTimeout(t); pendingResends.delete(t); }
  }
  /** 发一条带序号的面板消息：立即发一次 + 按 resendAt 补发（同一序号，面板只处理一次）。
   *  时序是事故换来的（见上），这里只是把两处同构代码收到一起——序号、补发时刻、就绪叫停都没动。
   *  sticky＝补发不随面板就绪叫停，只给「迟到了也无害」的消息用（面板不在首页就原样不动的那类）。 */
  function postToPanel(msg, resendAt, { sticky = false } = {}) {
    const seq = ++msgSeq;
    const send = () => {
      const f = document.getElementById('lawdesk-drawer')?.querySelector('iframe');
      try { f?.contentWindow?.postMessage({ ...msg, seq }, '*'); } catch { /* */ }
    };
    send();
    const bag = sticky ? stickyResends : pendingResends;
    for (const ms of resendAt) {
      const t = setTimeout(() => { bag.delete(t); send(); }, ms);
      bag.add(t);
    }
  }
  function focusCaseInPanel(root) {
    postToPanel({ type: 'lawdesk:focus-case', root }, [900, 2000, 3600]);
  }

  /** 回看板（v0.5.12）：确保抽屉开着、面板回首页。2026-12-09 起只由收口行「还有 K 件 · 看板」触发（标题行改走 resumeInPanel）。
   *  补发尾巴与 focus-case 同长（面板慢加载时消息才不会全丢）；
   *  面板就绪信号一到即停（就绪后再补发只会打断用户已完成的导航）。 */
  function goHomeInPanel() {
    postToPanel({ type: 'lawdesk:go-home' }, [600, 1800, 3600]);
  }

  /** 点标题「律所工作台」＝回到上次位置（2026-12-09，用户反馈：切到会话再回来每次都被打回看板、还得重新进项目）。
   *  面板自己记着上次停在哪个分类/项目/事项（nav.js 位置记忆，重载也恢复），这里不再发 go-home；
   *  只补一条 resume：面板停在首页、而当前选中的会话属于某个案件时，直接进那个案件的项目页。
   *  面板加载慢时把早到的请求记下、数据到了再办（不依赖补发）；补发只是为了防这条消息本身丢失。
   *  补发不随面板就绪叫停（2026-12-10 修）：首次打开抽屉时面板页还没加载，第一条必丢；面板就绪又常早于第一次补发
   *  （本机 e2e 实测约 300ms 就绪、补发排在 1.2s），一叫停这条请求就永远丢了。resume 迟到无害：面板不在首页只记序号不动。 */
  function resumeInPanel() {
    postToPanel({ type: 'lawdesk:resume', root: currentRoot() }, [500, 1200, 2500, 5000], { sticky: true });
  }

  // 面板「交给 AI」→ 填进 ZCode 输入框
  function findComposer() {
    const drawer = document.getElementById('lawdesk-drawer');
    const visible = (el) => el.offsetParent !== null && !drawer?.contains(el);
    // ZCode 现行 Lexical 主输入框自带 E2E 桥；优先用它可正确同步编辑器状态，旧版再走通用 DOM。
    const lexical = [...document.querySelectorAll('[data-testid="v4-composer-input"][data-e2e-lexical-bridge="ready"]')].filter(visible);
    if (lexical.length) return lexical[lexical.length - 1];
    const cands = [...document.querySelectorAll('textarea, [contenteditable="true"]')].filter(visible);
    cands.sort((a, b) => b.getBoundingClientRect().bottom - a.getBoundingClientRect().bottom);
    return cands[0] || null;
  }

  function fillComposer(text, append = true) {
    const el = findComposer();
    if (!el) return false;
    const bridge = el.__zcodeLexicalInputE2E;
    if (typeof bridge?.setText === 'function') {
      const previous = append && typeof bridge.getText === 'function' ? String(bridge.getText() || '') : '';
      bridge.setText(previous ? `${previous}\n${text}` : text);
      bridge.focus?.();
      return true;
    }
    el.focus();
    if (el.tagName === 'TEXTAREA') {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
      setter.call(el, append && el.value ? `${el.value}\n${text}` : text);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    } else {
      document.execCommand('insertText', false, text);
    }
    return true;
  }

  function compose(text) {
    if (!fillComposer(text, true)) {
      navigator.clipboard?.writeText(text).then(() => toast('没找到输入框，已复制指令，粘贴发送即可'), () => toast('没找到输入框'));
      return;
    }
    toggleDrawer(false);
    toast('已填入输入框，确认后回车发送');
  }

  /** 设置页「让 AI 帮我配置」专用：优先点原生「新建任务」开独立草稿，避免污染律师正在办案的对话。 */
  async function composeInNewDraft(text) {
    toggleDrawer(false);
    const newBtn = document.querySelector('[data-testid="task-new-button"]');
    if (newBtn) {
      newBtn.click();
      await sleep(220);
      await waitFor(() => !!findComposer(), 1800);
      if (fillComposer(text, false)) {
        toast('已新开配置会话并填入指令，确认后回车发送', 3200);
        return;
      }
    }
    compose(text);
  }

  // window 级监听按代注册、随 __lawdeskCleanup 摘除（v0.5.8）。
  // 0.5.7 及之前用全局 __lawdeskKeys 只注册一次 + 过代守卫：热更新后旧代监听被守卫拦掉、新代又因标记已置位不注册，
  // 结果面板里「＋ 新会话 / 切会话 / 收起 / 交给 AI」与 Alt+L、Esc 全部失灵，直到重启 ZCode。
  const onMessage = (ev) => {
      if (window.__lawdeskInjected !== VERSION) return; // 过代守卫（双保险）
      if (ev.origin !== BOOT.helper) return;
      const msg = ev.data;
    if (msg?.type === 'lawdesk:compose' && msg.text) { compose(String(msg.text)); return; }
    if (msg?.type === 'lawdesk:compose-new' && msg.text) { composeInNewDraft(String(msg.text)); return; }
    // 面板（抽屉）请求：在某个案件下开新会话 / 切到某条会话 / 收起抽屉 / 全屏专注切换
    if (msg?.type === 'lawdesk:close-drawer') { toggleDrawer(false); return; }
    if (msg?.type === 'lawdesk:geom') { setDrawerFull(!!msg.full); return; }
    if (msg?.type === 'lawdesk:esc') { escStep(); return; } // 面板 iframe 里按 Esc（焦点在内层，顶层窗口收不到）
    if (msg?.type === 'lawdesk:panel-ready') { panelReady(); return; } // 面板就绪：叫停未发的补发（0.5.17）
    if (msg?.type === 'lawdesk:new-session' || msg?.type === 'lawdesk:open-session') {
      const p = projectByRoot(msg.root);
      if (!p) { toast('找不到这个项目，刷新后再试', 3200); return; }
      if (msg.type === 'lawdesk:new-session') newSession(p, typeof msg.item_rel === 'string' ? msg.item_rel : '', typeof msg.text === 'string' ? msg.text : '').catch((e) => toast(`开新会话失败：${e?.message || e}`));
      else if (msg.task_id) openSession(p, String(msg.task_id)).catch((e) => toast(`切换会话失败：${e?.message || e}`));
    }
  };
  /** 这个 ZCode 原生分区（section[data-project-id]）是不是案件库里的案子：
   *  是 → 点它的原生行不收抽屉（管案子走我们的区块）；不是（别人的项目）→ 收（用户定案 2026-11-10）。 */
  function isOurSection(sec) {
    if (!sec) return false;
    const id = sec.getAttribute('data-project-id') || '';
    const z = zIndex.byId.get(id);
    const roots = z ? z.roots : (pidPath[id] ? [pidPath[id]] : []);
    const ours = new Set((data?.projects || []).map((p) => norm(p.root)));
    return roots.some((r) => ours.has(norm(r)));
  }
  // 用户在 ZCode 原生界面进入对话/操作原生功能 → 收起工作台（对话优先）。
  // v0.5.29 泛化（用户反馈「点侧栏剩余原生按键都不收」）：侧栏内一切原生点击都收——
  // 主导航（新建任务/自动化/插件市场及未来新增）、搜索/视图菜单、别人的项目分区等；
  // 唯一例外＝我们自己案件分区的标题/项目行（非会话行）：展开收起会话列表不该打断工作台
  // （2026-11-10 定案保留）；会话行与各分区「新建任务/文件/⋯」按钮仍收（打开的是主区域/对话）。
  // v0.5.28：主导航「新建任务」已改为 div[data-testid=task-new-button]（无 button 祖先），
  // 文本匹配那支对它失效——按 testid 补进 closest 列表（真机 DOM 实证 2026-11-13）。
  // 2026-11-24 加固：一律从 composedPath() 上找节点。事件路径在派发那一刻就冻结；ZCode 的 React（或测试里的仿侧栏）
  // 可能在轮到本监听之前就把点击目标重渲染摘离 DOM，那时再对 e.target 调 closest() 一律落空，
  // 表现为「点原生分区行不收抽屉」（2026-11-13 起的已知隐患，e2e-pro 预先红的根因）。
  const onNativeChat = (e) => {
    const path = e.composedPath?.() || [];
    const hit = (sel) => path.find((n) => n instanceof Element && n.matches(sel)) || null;
    if (hit('#lawdesk-block,#lawdesk-drawer')) return;
    const taskRow = hit('li[data-task-item-key]');
    const btn = hit('button, a, [role="button"]');
    const sec = hit('section[data-project-id]');
    if (taskRow) {
      const sid = splitKey(taskRow.getAttribute('data-task-item-key'))?.taskId;
      if (sid) markSessionSeen(sid);
    }
    const inSidebar = !!hit('aside[data-testid="sidebar"]');
    const opensMain = !!hit('li[data-task-item-key], [data-testid="virtual-project-create-task"], [data-testid="task-new-button"], [data-testid="virtual-project-files"], [data-testid="virtual-project-menu"]');
    if (opensMain || (btn && /新建任务|新建会话|New task/i.test(btn.textContent || '')) || (inSidebar && !(sec && isOurSection(sec) && !taskRow))) toggleDrawer(false);
  };
  /** Esc 分层：全屏→先退全屏（抽屉仍在）；非全屏→收抽屉。顶层窗口与面板 iframe 两条路都汇到这。 */
  function escStep() {
    const d = document.getElementById('lawdesk-drawer');
    if (!d?.classList.contains('open')) return;
    if (d.dataset.lwFull === '1') { d.dataset.lwFull = '0'; updateDrawerGeom(); }
    else toggleDrawer(false);
  }
  const onKey = (e) => {
      if (window.__lawdeskInjected !== VERSION) return; // 过代守卫
      if (e.altKey && !e.ctrlKey && !e.metaKey && (e.key === 'l' || e.key === 'L')) { e.preventDefault(); toggleDrawer(); }
      if (e.key === 'Escape') escStep();
  };

  // ---------------------------------------------------------------- 启动

  async function poll() {
    try {
      const d = await api('/api/sidebar');
      setData(d);
      prefs = { ...prefs, ...(d.prefs || {}) };
    } catch {
      /* 启动器退出后静默：保留最后状态 */
    }
    apply();
  }

  // 卸载旧版残留；0.5.25 的视觉排序状态也在热更新/退出时统一还原，不写回原生数据。
  function cleanupLegacy() {
    document.querySelectorAll('#lawdesk-head').forEach((e) => e.remove());
    document.querySelectorAll('.lawdesk-grouped,.lawdesk-native-order').forEach((e) => e.classList.remove('lawdesk-grouped', 'lawdesk-native-order'));
    document.querySelectorAll('[data-lw-order-unit]').forEach((e) => { e.style.order = ''; e.removeAttribute('data-lw-order-unit'); });
    document.querySelectorAll('section[data-project-id],[data-testid^="workspace-item-"],li[data-task-item-key]').forEach((e) => {
      e.style.order = '';
      e.removeAttribute('data-lw-hidden');
      e.removeAttribute('data-lw-state');
      e.removeAttribute('data-lw-status');
    });
    document.querySelectorAll('.lw-cat,.lw-badge').forEach((e) => { if (!e.closest('#lawdesk-block')) e.remove(); });
    // 0.5.14 两级化：分类展开/会话手风琴状态已无消费者，清掉旧存储
    for (const k of ['lawdesk.expanded.v2', 'lawdesk.sessOpen']) { try { localStorage.removeItem(k); } catch { /* */ } }
  }

  function start() {
    const st = document.createElement('style');
    st.id = 'lawdesk-style';
    st.textContent = STYLE;
    (document.head || document.documentElement).appendChild(st);
    syncTheme();
    cleanupLegacy();
    let timer = 0;
    const mo = new MutationObserver((muts) => {
      if (applying) return;
      if (muts.every((m) => m.target.closest?.('#lawdesk-block,#lawdesk-drawer,#lawdesk-toast'))) return;
      clearTimeout(timer);
      timer = setTimeout(apply, 150);
    });
    mo.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'aria-selected', 'aria-current'] });
    const iv = setInterval(() => { syncTheme(); poll(); }, POLL_MS);
    window.addEventListener('message', onMessage);
    document.addEventListener('click', onNativeChat, true);
    document.addEventListener('pointerdown', onMainActivity, true);
    document.addEventListener('keydown', onMainActivity, true);
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', updateDrawerGeom);
    // 官方工作区事件是空工作区/新草稿态唯一可靠的当前根信号：此时侧栏没有选中会话行，
    // 若仍沿用 lastRoot，会把首次打开的案件误判为切换失败（0.5.24）。
    let offOpenWorkspace = null;
    try {
      offOpenWorkspace = window.zcode?.onOpenWorkspacePath?.((payload) => {
        const root = typeof payload === 'string' ? payload : payload?.root || payload?.path || payload?.workspacePath || '';
        // 这条事件是空工作区/新草稿态的根信号来源之一；2026-12-10 排障时无从确认它每次是否送达、带什么字段——记一笔，下次不用猜
        trace('open-workspace', `root=${String(root).slice(-24)} shape=${payload && typeof payload === 'object' ? Object.keys(payload).slice(0, 5).join('|') : typeof payload}`);
        if (root) noteRoot(root);
      }) || null;
    } catch { /* 旧版没有该桥时保留原选中行路径 */ }
    window.__lawdeskKeys = false; // 旧版（≤0.5.7）的一次性标记：清掉，免得回滚到旧版时它不注册监听
    window.__lawdeskCleanup = () => {
      clearTimeout(timer); clearTimeout(settleTimer); clearInterval(iv); mo.disconnect();
      for (const t of stickyResends) clearTimeout(t);
      offOpenWorkspace?.();
      window.removeEventListener('message', onMessage);
      document.removeEventListener('click', onNativeChat, true);
      document.removeEventListener('pointerdown', onMainActivity, true);
      document.removeEventListener('keydown', onMainActivity, true);
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('resize', updateDrawerGeom);
      for (const id of ['lawdesk-style', 'lawdesk-block', 'lawdesk-drawer', 'lawdesk-drawer-tab', 'lawdesk-toast']) document.getElementById(id)?.remove();
      cleanupLegacy();
      document.documentElement.removeAttribute('data-lw-dark');
      document.documentElement.classList.remove('lw-no-glow');
    };
    poll();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
  else start();
})();
