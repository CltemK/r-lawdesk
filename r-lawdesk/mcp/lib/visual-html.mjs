// WP-06：零外联单文件 HTML 成果可视化生成器与零外联审计工具。
//
// 提供两类完全离线、单文件、零外部依赖的交互式案件可视化：
//   1. renderCaseTimelineHtml — 交互式案件事实时间轴 + 争点对照矩阵（可按主体/阶段/证据/争议筛选，支持打印）
//   2. renderCaseGraphHtml    — 交互式案件关系图 / 程序流程图（纯内联 SVG + JS，支持拖拽、缩放、筛选、节点详情）
//   3. auditZeroOutbound      — 静态零外联安全审计（拦截外链 CDN、fetch/XHR/WebSocket/sendBeacon 等外发向量）

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { today } from './store.mjs';

// ---------------------------------------------------------------- 安全转义与工具

function escapeHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** 将 JSON 安全内联到 <script> 标签中，防止 </script> 注入与行分隔符破坏。 */
function safeJsonScript(obj) {
  return JSON.stringify(obj)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

const CSP_META = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:;">`;

const BASE_CSS = `
:root {
  --bg: #f6f5f2;
  --surface: #ffffff;
  --surface-alt: #f0eee9;
  --ink: #1e242b;
  --ink-muted: #5a6472;
  --border: #ddd8ce;
  --accent: #1d4e89;
  --accent-soft: #e8f0fa;
  --danger: #b42318;
  --danger-soft: #fef3f2;
  --ok: #126b44;
  --ok-soft: #ecfdf3;
  --warn: #9a5b13;
  --warn-soft: #fff8eb;
  --radius: 10px;
}
* { box-sizing: border-box; }
body {
  margin: 0;
  background: var(--bg);
  color: var(--ink);
  font-family: "Source Han Sans SC", "Noto Sans SC", "Microsoft YaHei", "PingFang SC", system-ui, sans-serif;
  font-size: 14px;
  line-height: 1.6;
}
header.topbar {
  background: var(--surface);
  border-bottom: 1px solid var(--border);
  padding: 16px 24px;
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
}
header.topbar h1 { margin: 0; font-size: 19px; font-weight: 700; }
header.topbar .meta { color: var(--ink-muted); font-size: 12px; margin-top: 2px; }
.btn {
  display: inline-flex; align-items: center; gap: 6px;
  border: 1px solid var(--border); background: var(--surface); color: var(--ink);
  padding: 6px 12px; border-radius: 7px; cursor: pointer; font-size: 13px;
}
.btn:hover { background: var(--surface-alt); }
.btn.primary { background: var(--accent); color: #fff; border-color: var(--accent); }
.btn.primary:hover { opacity: 0.92; }
.badge {
  display: inline-block; padding: 2px 8px; border-radius: 999px;
  font-size: 12px; font-weight: 500; border: 1px solid transparent;
}
.badge.stage { background: var(--accent-soft); color: var(--accent); }
.badge.party { background: var(--surface-alt); color: var(--ink); border-color: var(--border); }
.badge.disputed { background: var(--danger-soft); color: var(--danger); border-color: #fecdca; }
.badge.verified { background: var(--ok-soft); color: var(--ok); }
.badge.evidence { background: var(--warn-soft); color: var(--warn); }
@media print {
  body { background: #fff; }
  .no-print { display: none !important; }
  .card, .matrix-wrap { box-shadow: none !important; break-inside: avoid; }
}
`;

// ---------------------------------------------------------------- 1. 交互式事实时间轴

/**
 * 生成零外联单文件 HTML：交互式案件事实时间轴 + 争点对照矩阵。
 *
 * @param {object} data
 * @param {string} [data.title]
 * @param {string} [data.caseNumber]
 * @param {string} [data.subtitle]
 * @param {string} [data.generatedAt]
 * @param {Array<object>} [data.events]
 * @param {Array<object>} [data.comparison]
 * @param {object} [options]
 * @param {string} [options.outputPath] 若提供，同时写入磁盘
 * @returns {string} 完整单文件 HTML
 */
export function renderCaseTimelineHtml(data = {}, options = {}) {
  const title = String(data.title || '案件事实时间轴');
  const caseNumber = String(data.caseNumber || '');
  const subtitle = String(data.subtitle || '');
  const generatedAt = String(data.generatedAt || today());

  const events = (Array.isArray(data.events) ? data.events : []).map((e, i) => ({
    id: String(e?.id || `EV-${String(i + 1).padStart(3, '0')}`),
    date: String(e?.date || ''),
    endDate: String(e?.endDate || ''),
    title: String(e?.title || '未命名事件'),
    summary: String(e?.summary || ''),
    party: String(e?.party || '未指定'),
    stage: String(e?.stage || '未分阶段'),
    evidence: Array.isArray(e?.evidence) ? e.evidence.map(String) : (e?.evidence ? [String(e.evidence)] : []),
    amount: e?.amount != null ? String(e.amount) : '',
    disputed: Boolean(e?.disputed),
    source: String(e?.source || ''),
    notes: String(e?.notes || ''),
  })).sort((a, b) => a.date.localeCompare(b.date));

  const comparison = Array.isArray(data.comparison) && data.comparison.length > 0
    ? data.comparison.map((row, i) => ({
      dimension: String(row?.dimension || `争点 ${i + 1}`),
      claimA: String(row?.claimA || ''),
      claimB: String(row?.claimB || ''),
      evidence: String(row?.evidence || ''),
      assessment: String(row?.assessment || ''),
    }))
    : events
      .filter((e) => e.disputed)
      .map((e) => ({
        dimension: `${e.date} · ${e.title}`,
        claimA: e.summary,
        claimB: e.notes || '待核对方抗辩口径',
        evidence: e.evidence.join('；') || '待补强证据',
        assessment: e.stage,
      }));

  const payload = { title, caseNumber, subtitle, generatedAt, events, comparison };

  const html = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
${CSP_META}
<title>${escapeHtml(title)}</title>
<style>
${BASE_CSS}
.container { max-width: 1120px; margin: 0 auto; padding: 20px 24px 48px; }
.toolbar {
  background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius);
  padding: 14px 16px; margin-bottom: 18px; display: flex; flex-wrap: wrap; gap: 10px; align-items: center;
}
.toolbar input[type="search"], .toolbar select {
  border: 1px solid var(--border); border-radius: 7px; padding: 6px 10px; font-size: 13px; background: #fff;
}
.toolbar label.chk { display: inline-flex; align-items: center; gap: 5px; font-size: 13px; cursor: pointer; }
.stats { display: flex; gap: 12px; flex-wrap: wrap; margin-bottom: 16px; }
.stat {
  background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius);
  padding: 10px 14px; min-width: 120px;
}
.stat .num { font-size: 20px; font-weight: 700; color: var(--accent); }
.stat .lbl { font-size: 12px; color: var(--ink-muted); }
.tabs { display: flex; gap: 8px; margin-bottom: 16px; }
.tab { padding: 7px 14px; border-radius: 8px; border: 1px solid var(--border); background: var(--surface); cursor: pointer; font-weight: 600; }
.tab.active { background: var(--accent); color: #fff; border-color: var(--accent); }
.timeline { position: relative; padding-left: 26px; }
.timeline::before {
  content: ""; position: absolute; left: 9px; top: 6px; bottom: 6px; width: 2px; background: var(--border);
}
.card {
  position: relative; background: var(--surface); border: 1px solid var(--border);
  border-radius: var(--radius); padding: 14px 16px; margin-bottom: 12px;
}
.card::before {
  content: ""; position: absolute; left: -22px; top: 18px; width: 10px; height: 10px;
  border-radius: 50%; background: var(--accent); border: 2px solid var(--surface);
}
.card.is-disputed::before { background: var(--danger); }
.card-head { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; justify-content: space-between; }
.card-date { font-weight: 700; color: var(--accent); font-variant-numeric: tabular-nums; }
.card-title { font-size: 15px; font-weight: 700; margin: 4px 0; }
.card-body { color: var(--ink); margin: 6px 0; white-space: pre-wrap; }
.card-ev { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 8px; }
.matrix-wrap { background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius); overflow-x: auto; }
table.matrix { width: 100%; border-collapse: collapse; font-size: 13px; }
table.matrix th, table.matrix td { border-bottom: 1px solid var(--border); padding: 10px 12px; text-align: left; vertical-align: top; }
table.matrix th { background: var(--surface-alt); font-weight: 700; }
.empty { text-align: center; padding: 36px; color: var(--ink-muted); background: var(--surface); border-radius: var(--radius); border: 1px dashed var(--border); }
.hidden { display: none; }
</style>
</head>
<body>
<header class="topbar">
  <div>
    <h1>${escapeHtml(title)}</h1>
    <div class="meta">${escapeHtml([caseNumber, subtitle, `生成日期：${generatedAt}`, '离线零外联版本'].filter(Boolean).join(' · '))}</div>
  </div>
  <div class="no-print" style="display:flex;gap:8px;">
    <button class="btn" id="btnReset">重置筛选</button>
    <button class="btn primary" id="btnPrint">打印 / 导出 PDF</button>
  </div>
</header>

<main class="container">
  <section class="stats" id="stats"></section>

  <section class="toolbar no-print">
    <input type="search" id="qSearch" placeholder="搜索事件、证据、金额、备注…" style="min-width:220px;flex:1;">
    <select id="fParty"><option value="">全部主体</option></select>
    <select id="fStage"><option value="">全部阶段</option></select>
    <select id="fEvidence">
      <option value="">证据不限</option>
      <option value="has">仅有证据支撑</option>
      <option value="none">无证据 / 待补强</option>
    </select>
    <label class="chk"><input type="checkbox" id="fDisputed"> 仅看争议事实</label>
  </section>

  <div class="tabs no-print">
    <button class="tab active" data-view="timeline">事实时间轴</button>
    <button class="tab" data-view="matrix">争点对照矩阵</button>
    <button class="tab" data-view="both">并列展示</button>
  </div>

  <section id="secTimeline" class="timeline"></section>
  <section id="secMatrix" class="matrix-wrap hidden" style="margin-top:16px;"></section>
</main>

<script>
const DATA = ${safeJsonScript(payload)};
const state = { q: '', party: '', stage: '', evidence: '', disputed: false, view: 'timeline' };

const esc = (s) => String(s ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');

function initFilters() {
  const parties = [...new Set(DATA.events.map((e) => e.party).filter(Boolean))];
  const stages = [...new Set(DATA.events.map((e) => e.stage).filter(Boolean))];
  const pSel = document.getElementById('fParty');
  const sSel = document.getElementById('fStage');
  parties.forEach((p) => { const o = document.createElement('option'); o.value = p; o.textContent = p; pSel.appendChild(o); });
  stages.forEach((s) => { const o = document.createElement('option'); o.value = s; o.textContent = s; sSel.appendChild(o); });
}

function filteredEvents() {
  const q = state.q.trim().toLowerCase();
  return DATA.events.filter((e) => {
    if (state.party && e.party !== state.party) return false;
    if (state.stage && e.stage !== state.stage) return false;
    if (state.disputed && !e.disputed) return false;
    if (state.evidence === 'has' && e.evidence.length === 0) return false;
    if (state.evidence === 'none' && e.evidence.length > 0) return false;
    if (q) {
      const hay = [e.date, e.title, e.summary, e.party, e.stage, e.amount, e.notes, e.source, ...e.evidence].join(' ').toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

function render() {
  const list = filteredEvents();
  const disputedCnt = list.filter((e) => e.disputed).length;
  const evCnt = list.filter((e) => e.evidence.length > 0).length;
  document.getElementById('stats').innerHTML =
    '<div class="stat"><div class="num">' + list.length + ' / ' + DATA.events.length + '</div><div class="lbl">当前展示节点</div></div>' +
    '<div class="stat"><div class="num">' + evCnt + '</div><div class="lbl">有证据支撑</div></div>' +
    '<div class="stat"><div class="num" style="color:var(--danger)">' + disputedCnt + '</div><div class="lbl">争议事实</div></div>' +
    '<div class="stat"><div class="num">' + DATA.comparison.length + '</div><div class="lbl">对照矩阵条目</div></div>';

  const tl = document.getElementById('secTimeline');
  if (!list.length) {
    tl.innerHTML = '<div class="empty">当前筛选条件下没有匹配的事实节点。</div>';
  } else {
    tl.innerHTML = list.map((e) => {
      const dateTxt = e.endDate ? (e.date + ' ~ ' + e.endDate) : e.date;
      const evHtml = e.evidence.map((ev) => '<span class="badge evidence">证据：' + esc(ev) + '</span>').join('');
      return '<article class="card' + (e.disputed ? ' is-disputed' : '') + '">' +
        '<div class="card-head">' +
          '<span class="card-date">' + esc(dateTxt) + (e.amount ? ' · ' + esc(e.amount) : '') + '</span>' +
          '<div style="display:flex;gap:6px;flex-wrap:wrap;">' +
            '<span class="badge party">' + esc(e.party) + '</span>' +
            '<span class="badge stage">' + esc(e.stage) + '</span>' +
            (e.disputed ? '<span class="badge disputed">争议事实</span>' : '') +
          '</div>' +
        '</div>' +
        '<div class="card-title">' + esc(e.title) + '</div>' +
        (e.summary ? '<div class="card-body">' + esc(e.summary) + '</div>' : '') +
        (e.notes ? '<div class="meta" style="color:var(--ink-muted);font-size:12px;">备注：' + esc(e.notes) + '</div>' : '') +
        (evHtml ? '<div class="card-ev">' + evHtml + '</div>' : '') +
      '</article>';
    }).join('');
  }

  const mx = document.getElementById('secMatrix');
  if (!DATA.comparison.length) {
    mx.innerHTML = '<div class="empty">暂无争点对照矩阵数据。</div>';
  } else {
    mx.innerHTML = '<table class="matrix"><thead><tr><th>争点 / 维度</th><th>我方 / 甲方主张</th><th>对方 / 乙方主张</th><th>关键证据</th><th>初步评估 / 阶段</th></tr></thead><tbody>' +
      DATA.comparison.map((r) =>
        '<tr><td><strong>' + esc(r.dimension) + '</strong></td><td>' + esc(r.claimA) + '</td><td>' + esc(r.claimB) + '</td><td>' + esc(r.evidence) + '</td><td>' + esc(r.assessment) + '</td></tr>'
      ).join('') + '</tbody></table>';
  }

  tl.classList.toggle('hidden', state.view === 'matrix');
  mx.classList.toggle('hidden', state.view === 'timeline');
}

initFilters();
render();

document.getElementById('qSearch').addEventListener('input', (e) => { state.q = e.target.value; render(); });
document.getElementById('fParty').addEventListener('change', (e) => { state.party = e.target.value; render(); });
document.getElementById('fStage').addEventListener('change', (e) => { state.stage = e.target.value; render(); });
document.getElementById('fEvidence').addEventListener('change', (e) => { state.evidence = e.target.value; render(); });
document.getElementById('fDisputed').addEventListener('change', (e) => { state.disputed = e.target.checked; render(); });
document.getElementById('btnReset').addEventListener('click', () => {
  state.q = ''; state.party = ''; state.stage = ''; state.evidence = ''; state.disputed = false;
  document.getElementById('qSearch').value = '';
  document.getElementById('fParty').value = '';
  document.getElementById('fStage').value = '';
  document.getElementById('fEvidence').value = '';
  document.getElementById('fDisputed').checked = false;
  render();
});
document.getElementById('btnPrint').addEventListener('click', () => window.print());
document.querySelectorAll('.tab').forEach((btn) => {
  btn.addEventListener('click', () => {
    state.view = btn.dataset.view;
    document.querySelectorAll('.tab').forEach((b) => b.classList.toggle('active', b === btn));
    render();
  });
});
</script>
</body>
</html>`;

  if (options.outputPath) {
    const ext = path.extname(String(options.outputPath)).toLowerCase();
    if (ext !== '.html' && ext !== '.htm') throw new Error(`安全限制：时间轴输出文件须为 .html/.htm（收到：${ext || '无后缀'}）`);
    fs.mkdirSync(path.dirname(options.outputPath), { recursive: true });
    fs.writeFileSync(options.outputPath, html, 'utf8');
  }
  return html;
}

// ---------------------------------------------------------------- 2. 交互式案件关系图 / 程序图

/**
 * 生成零外联单文件 HTML：交互式案件关系图 / 程序流程图（纯内联 SVG + JS）。
 *
 * @param {object} data
 * @param {string} [data.title]
 * @param {string} [data.caseNumber]
 * @param {string} [data.subtitle]
 * @param {'relationship'|'procedure'|'mixed'} [data.mode]
 * @param {Array<object>} [data.nodes]
 * @param {Array<object>} [data.edges]
 * @param {object} [options]
 * @param {string} [options.outputPath]
 * @returns {string}
 */
export function renderCaseGraphHtml(data = {}, options = {}) {
  const title = String(data.title || '案件法律关系图');
  const caseNumber = String(data.caseNumber || '');
  const subtitle = String(data.subtitle || '');
  const mode = ['relationship', 'procedure', 'mixed'].includes(data.mode) ? data.mode : 'relationship';
  const generatedAt = String(data.generatedAt || today());

  const rawNodes = Array.isArray(data.nodes) ? data.nodes : [];
  const width = 960;
  const height = 580;

  // 确定性初始布局（无随机抖动，打开即整洁）
  const nodes = rawNodes.map((n, i) => {
    let x = typeof n?.x === 'number' ? n.x : null;
    let y = typeof n?.y === 'number' ? n.y : null;
    if (x === null || y === null) {
      if (mode === 'procedure') {
        const cols = Math.max(1, Math.min(4, rawNodes.length));
        const col = i % cols;
        const row = Math.floor(i / cols);
        const gapX = width / (cols + 1);
        x = Math.round(gapX * (col + 1));
        y = Math.round(110 + row * 140);
      } else {
        const cx = width / 2;
        const cy = height / 2;
        const rx = Math.min(340, 140 + rawNodes.length * 22);
        const ry = Math.min(210, 100 + rawNodes.length * 14);
        const angle = (2 * Math.PI * i) / Math.max(1, rawNodes.length) - Math.PI / 2;
        x = Math.round(cx + rx * Math.cos(angle));
        y = Math.round(cy + ry * Math.sin(angle));
      }
    }
    return {
      id: String(n?.id || `N-${i + 1}`),
      label: String(n?.label || `节点 ${i + 1}`),
      type: String(n?.type || 'party'),
      role: String(n?.role || ''),
      details: String(n?.details || ''),
      x,
      y,
    };
  });

  const nodeIds = new Set(nodes.map((n) => n.id));
  const edges = (Array.isArray(data.edges) ? data.edges : [])
    .filter((e) => e && nodeIds.has(String(e.from)) && nodeIds.has(String(e.to)))
    .map((e, i) => ({
      id: String(e.id || `E-${i + 1}`),
      from: String(e.from),
      to: String(e.to),
      label: String(e.label || ''),
      type: String(e.type || 'claim'),
      amount: e.amount != null ? String(e.amount) : '',
      dashed: Boolean(e.dashed),
    }));

  const payload = { title, caseNumber, subtitle, mode, generatedAt, width, height, nodes, edges };

  const html = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
${CSP_META}
<title>${escapeHtml(title)}</title>
<style>
${BASE_CSS}
.layout { display: grid; grid-template-columns: 1fr 300px; gap: 16px; max-width: 1320px; margin: 0 auto; padding: 18px 24px 36px; }
@media (max-width: 900px) { .layout { grid-template-columns: 1fr; } }
.canvas-wrap {
  background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius);
  overflow: hidden; position: relative;
}
.canvas-tools {
  padding: 10px 14px; border-bottom: 1px solid var(--border); background: var(--surface-alt);
  display: flex; flex-wrap: wrap; gap: 8px; align-items: center; justify-content: space-between;
}
.legend { display: flex; flex-wrap: wrap; gap: 6px; }
.chip {
  padding: 3px 9px; border-radius: 999px; font-size: 12px; cursor: pointer;
  border: 1px solid var(--border); background: var(--surface);
}
.chip.active { border-color: var(--accent); background: var(--accent-soft); color: var(--accent); font-weight: 600; }
svg#graph { width: 100%; height: 580px; display: block; cursor: grab; user-select: none; background: #fcfbf9; }
svg#graph:active { cursor: grabbing; }
.node-g { cursor: pointer; }
.node-g rect { stroke-width: 1.8; rx: 8; ry: 8; transition: filter 0.15s; }
.node-g.selected rect { stroke-width: 3; filter: drop-shadow(0 2px 6px rgba(29,78,137,0.28)); }
.edge-label { font-size: 11px; fill: #3c4654; pointer-events: none; }
.drawer {
  background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius);
  padding: 16px; height: fit-content;
}
.drawer h2 { margin: 0 0 10px; font-size: 15px; border-bottom: 1px solid var(--border); padding-bottom: 8px; }
.kv { margin-bottom: 8px; font-size: 13px; }
.kv .k { color: var(--ink-muted); display: block; font-size: 12px; }
</style>
</head>
<body>
<header class="topbar">
  <div>
    <h1>${escapeHtml(title)}</h1>
    <div class="meta">${escapeHtml([caseNumber, subtitle, `模式：${mode}`, `生成日期：${generatedAt}`, '离线零外联版本'].filter(Boolean).join(' · '))}</div>
  </div>
  <div class="no-print" style="display:flex;gap:8px;">
    <button class="btn" id="btnZoomIn">放大</button>
    <button class="btn" id="btnZoomOut">缩小</button>
    <button class="btn" id="btnResetView">重置视图</button>
    <button class="btn primary" id="btnPrint">打印 / 导出 PDF</button>
  </div>
</header>

<main class="layout">
  <section class="canvas-wrap">
    <div class="canvas-tools no-print">
      <div class="legend" id="typeFilters"></div>
      <span style="font-size:12px;color:var(--ink-muted);">提示：可拖拽节点调整布局，点击节点或连线查看详情</span>
    </div>
    <svg id="graph" viewBox="0 0 ${width} ${height}" xmlns="http://www.w3.org/2000/svg">
      <defs>
        <marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
          <path d="M 0 1 L 10 5 L 0 9 z" fill="#5a6472"></path>
        </marker>
      </defs>
      <g id="viewport"></g>
    </svg>
  </section>

  <aside class="drawer">
    <h2>节点 / 关系详情</h2>
    <div id="detailBox" style="color:var(--ink-muted);font-size:13px;">点击画布中的任意节点或连线查看详情。</div>
  </aside>
</main>

<script>
const DATA = ${safeJsonScript(payload)};
const TYPE_STYLE = {
  party:    { fill: '#e8f0fa', stroke: '#1d4e89', label: '主体' },
  court:    { fill: '#f3e8ff', stroke: '#6b21a8', label: '法院/机构' },
  contract: { fill: '#ecfdf3', stroke: '#126b44', label: '合同/文件' },
  asset:    { fill: '#fff8eb', stroke: '#9a5b13', label: '财产/标的' },
  stage:    { fill: '#fef3f2', stroke: '#b42318', label: '程序节点' },
  evidence: { fill: '#f0eee9', stroke: '#475467', label: '证据' },
  event:    { fill: '#e0f2fe', stroke: '#0369a1', label: '事件' },
};

const nodes = DATA.nodes.map((n) => ({ ...n, origX: n.x, origY: n.y }));
const nodeMap = new Map(nodes.map((n) => [n.id, n]));
const activeTypes = new Set(nodes.map((n) => n.type));
let selectedId = null;
let scale = 1;
let panX = 0;
let panY = 0;
let dragNode = null;

const svg = document.getElementById('graph');
const vp = document.getElementById('viewport');
const esc = (s) => String(s ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');

function svgEl(tag, attrs = {}) {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  return el;
}

function initFilters() {
  const wrap = document.getElementById('typeFilters');
  const types = [...new Set(nodes.map((n) => n.type))];
  types.forEach((t) => {
    const st = TYPE_STYLE[t] || { label: t };
    const btn = document.createElement('button');
    btn.className = 'chip active';
    btn.textContent = st.label;
    btn.addEventListener('click', () => {
      if (activeTypes.has(t)) activeTypes.delete(t);
      else activeTypes.add(t);
      btn.classList.toggle('active', activeTypes.has(t));
      renderGraph();
    });
    wrap.appendChild(btn);
  });
}

function showDetail(html) {
  document.getElementById('detailBox').innerHTML = html;
}

function renderGraph() {
  vp.setAttribute('transform', 'translate(' + panX + ',' + panY + ') scale(' + scale + ')');
  vp.innerHTML = '';

  const visibleIds = new Set(nodes.filter((n) => activeTypes.has(n.type)).map((n) => n.id));

  for (const e of DATA.edges) {
    if (!visibleIds.has(e.from) || !visibleIds.has(e.to)) continue;
    const a = nodeMap.get(e.from);
    const b = nodeMap.get(e.to);
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const dist = Math.hypot(dx, dy) || 1;
    const padStart = 58;
    const padEnd = 62;
    const x1 = a.x + (dx / dist) * Math.min(padStart, dist / 3);
    const y1 = a.y + (dy / dist) * Math.min(26, dist / 3);
    const x2 = b.x - (dx / dist) * Math.min(padEnd, dist / 3);
    const y2 = b.y - (dy / dist) * Math.min(28, dist / 3);

    const line = svgEl('line', {
      x1, y1, x2, y2,
      stroke: '#667085',
      'stroke-width': 1.8,
      'marker-end': 'url(#arrow)',
      ...(e.dashed ? { 'stroke-dasharray': '5,4' } : {}),
    });
    line.style.cursor = 'pointer';
    line.addEventListener('click', () => {
      showDetail(
        '<div class="kv"><span class="k">关系</span><strong>' + esc(e.label || e.type) + '</strong></div>' +
        '<div class="kv"><span class="k">起点 → 终点</span>' + esc(a.label) + ' → ' + esc(b.label) + '</div>' +
        (e.amount ? '<div class="kv"><span class="k">涉及金额</span>' + esc(e.amount) + '</div>' : '')
      );
    });
    vp.appendChild(line);

    const txt = [e.label, e.amount].filter(Boolean).join(' · ');
    if (txt) {
      const mx = (x1 + x2) / 2;
      const my = (y1 + y2) / 2 - 6;
      const t = svgEl('text', { x: mx, y: my, 'text-anchor': 'middle', class: 'edge-label' });
      t.textContent = txt;
      vp.appendChild(t);
    }
  }

  for (const n of nodes) {
    if (!visibleIds.has(n.id)) continue;
    const st = TYPE_STYLE[n.type] || { fill: '#f0eee9', stroke: '#475467', label: n.type };
    const w = Math.max(118, Math.min(200, n.label.length * 13 + 26));
    const h = n.role ? 50 : 38;
    const g = svgEl('g', { class: 'node-g' + (selectedId === n.id ? ' selected' : ''), transform: 'translate(' + (n.x - w / 2) + ',' + (n.y - h / 2) + ')' });
    g.appendChild(svgEl('rect', { width: w, height: h, fill: st.fill, stroke: st.stroke }));
    const t1 = svgEl('text', { x: w / 2, y: n.role ? 20 : 23, 'text-anchor': 'middle', 'font-size': 13, 'font-weight': 700, fill: '#1e242b' });
    t1.textContent = n.label;
    g.appendChild(t1);
    if (n.role) {
      const t2 = svgEl('text', { x: w / 2, y: 38, 'text-anchor': 'middle', 'font-size': 11, fill: '#5a6472' });
      t2.textContent = n.role;
      g.appendChild(t2);
    }

    g.addEventListener('mousedown', (ev) => {
      ev.stopPropagation();
      dragNode = n;
      selectedId = n.id;
      const relEdges = DATA.edges.filter((e) => e.from === n.id || e.to === n.id);
      showDetail(
        '<div class="kv"><span class="k">名称</span><strong>' + esc(n.label) + '</strong></div>' +
        '<div class="kv"><span class="k">类型</span>' + esc(st.label) + (n.role ? ' · ' + esc(n.role) : '') + '</div>' +
        (n.details ? '<div class="kv"><span class="k">说明</span>' + esc(n.details) + '</div>' : '') +
        '<div class="kv"><span class="k">关联边数</span>' + relEdges.length + '</div>'
      );
      renderGraph();
    });
    vp.appendChild(g);
  }
}

svg.addEventListener('mousemove', (ev) => {
  if (!dragNode) return;
  const rect = svg.getBoundingClientRect();
  const sx = (ev.clientX - rect.left) * (DATA.width / rect.width);
  const sy = (ev.clientY - rect.top) * (DATA.height / rect.height);
  dragNode.x = Math.round((sx - panX) / scale);
  dragNode.y = Math.round((sy - panY) / scale);
  renderGraph();
});
window.addEventListener('mouseup', () => { dragNode = null; });

document.getElementById('btnZoomIn').addEventListener('click', () => { scale = Math.min(2.2, scale + 0.15); renderGraph(); });
document.getElementById('btnZoomOut').addEventListener('click', () => { scale = Math.max(0.5, scale - 0.15); renderGraph(); });
document.getElementById('btnResetView').addEventListener('click', () => {
  scale = 1; panX = 0; panY = 0;
  nodes.forEach((n) => { n.x = n.origX; n.y = n.origY; });
  renderGraph();
});
document.getElementById('btnPrint').addEventListener('click', () => window.print());

initFilters();
renderGraph();
</script>
</body>
</html>`;

  if (options.outputPath) {
    const ext = path.extname(String(options.outputPath)).toLowerCase();
    if (ext !== '.html' && ext !== '.htm') throw new Error(`安全限制：关系图输出文件须为 .html/.htm（收到：${ext || '无后缀'}）`);
    fs.mkdirSync(path.dirname(options.outputPath), { recursive: true });
    fs.writeFileSync(options.outputPath, html, 'utf8');
  }
  return html;
}

// ---------------------------------------------------------------- 3. 零外联安全审计

const OUTBOUND_RULES = [
  { rule: 'external_attr_url', re: /\b(?:src|href|action|poster|data)\s*=\s*["']\s*(?:https?:|wss?:|ftp:|\/\/)/gi },
  { rule: 'css_external_url', re: /url\(\s*["']?\s*(?:https?:|\/\/)/gi },
  { rule: 'css_import', re: /@import\s+(?:url\()?["']?\s*(?:https?:|\/\/)/gi },
  { rule: 'js_fetch', re: /\bfetch\s*\(/g },
  { rule: 'js_xhr', re: /\bXMLHttpRequest\b/g },
  { rule: 'js_websocket', re: /\bWebSocket\b/g },
  { rule: 'js_eventsource', re: /\bEventSource\b/g },
  { rule: 'js_sendbeacon', re: /\bsendBeacon\s*\(/g },
  { rule: 'js_dynamic_import_url', re: /\bimport\s*\(\s*["']\s*(?:https?:|\/\/)/gi },
];

/**
 * 静态审计单文件 HTML 是否真正满足「零外联」要求（无任何外部 CDN、外链图片/样式、fetch/XHR/WebSocket 等）。
 *
 * @param {string} html
 * @returns {{ pass: boolean, violations: Array<{ rule: string, match: string, index: number, excerpt: string }>, sha256: string }}
 */
export function auditZeroOutbound(html) {
  const text = String(html || '');
  const violations = [];
  for (const { rule, re } of OUTBOUND_RULES) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(text)) !== null) {
      const start = Math.max(0, m.index - 20);
      const end = Math.min(text.length, m.index + m[0].length + 40);
      violations.push({
        rule,
        match: m[0],
        index: m.index,
        excerpt: text.slice(start, end).replace(/\s+/g, ' '),
      });
    }
  }
  const sha256 = crypto.createHash('sha256').update(text, 'utf8').digest('hex');
  return {
    pass: violations.length === 0,
    violations,
    sha256,
  };
}
