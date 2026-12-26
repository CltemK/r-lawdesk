// 全局搜索（Atlas v2 页头搜索药丸 / Ctrl·⌘+K）：按项目名、客户、案号、案由、目录名即时过滤，回车直达项目专注页。
// 只读本地 board_data，不外发；Esc 或点遮罩关闭（搜索框没有需要保护的长输入，与弹窗「Esc 不关」规则不冲突）。

import { CAT_ICON, CAT_LABEL, ICON, catKey, esc, on, state } from './core.js';
import { modalOpen } from './modal.js';
import { go } from './nav.js';

let root = null;
let sel = 0;
let hits = [];
let prevFocus = null;

const COMMANDS = [
  { id: 'cmd-new', label: '新建项目', icon: ICON.bolt, run: () => document.getElementById('btn-new')?.click() },
  { id: 'cmd-dl', label: '登记期限', icon: CAT_ICON.deadline, act: 'dl-new' },
  { id: 'cmd-radar', label: '招投标雷达', icon: ICON.radar, run: () => go('radar', {}) },
  { id: 'cmd-kb', label: '本地知识库', icon: ICON.book, run: () => go('kb', {}) },
  { id: 'cmd-fcal', label: '同步期限到飞书日历', icon: ICON.calendarSync, act: 'fcal-sync' },
  { id: 'cmd-home', label: '回到看板', icon: ICON.grid, run: () => go('home', {}, { push: false }) },
];

function score(p, q) {
  const fields = [p.name, p.client, p.case_number, p.cause, p.folder, p.court, ...(p.opponents || [])].filter(Boolean).map((x) => String(x).toLowerCase());
  let best = 0;
  for (const f of fields) {
    const i = f.indexOf(q);
    if (i === 0) best = Math.max(best, 3);
    else if (i > 0) best = Math.max(best, 2);
  }
  return best;
}

function scoreItem(p, it, terms) {
  const hay = `${it.label || ''} ${it.cat || ''} ${it.date || ''} ${p.name || ''} ${p.client || ''}`.toLowerCase();
  if (!terms.every((t) => hay.includes(t))) return 0;
  const label = String(it.label || '').toLowerCase();
  return terms.some((t) => label.startsWith(t)) ? 3 : terms.some((t) => label.includes(t)) ? 2 : 1;
}

function search(q) {
  const ql = q.trim().toLowerCase();
  const terms = ql.split(/\s+/).filter(Boolean);
  const projects = state.data?.projects || [];
  const ps = ql
    ? projects.map((p) => ({ p, s: score(p, ql) })).filter((x) => x.s).sort((a, b) => b.s - a.s || Number(a.p.status === 'closed') - Number(b.p.status === 'closed')).map((x) => x.p)
    : projects.filter((p) => p.status !== 'closed').sort((a, b) => (Number(b.sessions?.[0]?.updated_at) || 0) - (Number(a.sessions?.[0]?.updated_at) || 0));
  const itemHits = [];
  if (terms.length) {
    for (const p of projects) {
      for (const it of p.items || []) {
        const s = scoreItem(p, it, terms);
        if (s) itemHits.push({ kind: 'item', p, it, s });
      }
    }
    itemHits.sort((a, b) => b.s - a.s || String(b.it.date || '').localeCompare(String(a.it.date || '')));
  }
  const cmds = COMMANDS.filter((c) => !ql || c.label.includes(q.trim()));
  return [
    ...ps.slice(0, 6).map((p) => ({ kind: 'proj', p })),
    ...itemHits.slice(0, 8),
    ...cmds.map((c) => ({ kind: 'cmd', c })),
  ];
}

function paint() {
  const list = root.querySelector('.pl-list');
  const q = root.querySelector('input').value;
  hits = search(q);
  sel = Math.min(sel, Math.max(hits.length - 1, 0));
  let lastKind = '';
  const secLabel = { proj: q.trim() ? '项目' : '在办项目', item: '事项', cmd: '操作' };
  list.innerHTML = hits.length ? hits.map((h, i) => {
    const head = h.kind !== lastKind ? `<div class="pl-sec">${secLabel[h.kind] || ''}</div>` : '';
    lastKind = h.kind;
    if (h.kind === 'proj') {
      const k = catKey(h.p.category);
      const meta = [CAT_LABEL[k], h.p.client, h.p.case_number].filter(Boolean).join(' · ');
      return `${head}<button class="pl-row ${i === sel ? 'on' : ''}" data-i="${i}">
        <span class="m-ico sm" style="--tc:var(--cat-${k})">${CAT_ICON[k]}</span>
        <span class="pl-body"><b>${esc(h.p.name)}</b><i>${esc(meta)}</i></span>
        ${h.p.status === 'closed' ? '<span class="st st-idle">已结</span>' : h.p.running ? '<span class="st st-run">运行中</span>' : ''}
        <kbd>↵</kbd></button>`;
    }
    if (h.kind === 'item') {
      const k = catKey(h.p.category);
      const meta = [h.p.name, h.it.cat, h.it.date].filter(Boolean).join(' · ');
      return `${head}<button class="pl-row ${i === sel ? 'on' : ''}" data-i="${i}">
        <span class="m-ico sm" style="--tc:var(--cat-${k})">${CAT_ICON[k]}</span>
        <span class="pl-body"><b>${esc(h.it.label)}</b><i>${esc(meta)}</i></span>
        <kbd>↵</kbd></button>`;
    }
    return `${head}<button class="pl-row ${i === sel ? 'on' : ''}" data-i="${i}">
      <span class="pl-cmd">${h.c.icon}</span><span class="pl-body"><b>${esc(h.c.label)}</b></span><kbd>↵</kbd></button>`;
  }).join('') : '<div class="pl-empty">没有匹配结果</div>';
}

/** 只切选中态并滚入可视区——不重建行节点：pointermove 时重建会把指针下的按钮换掉，
 *  按下与抬起落在新旧两个节点上时浏览器不派发 click，点行没反应。 */
function mark(i) {
  sel = i;
  root?.querySelectorAll('.pl-row').forEach((r) => {
    const on = Number(r.dataset.i) === sel;
    r.classList.toggle('on', on);
    if (on) r.scrollIntoView({ block: 'nearest' });
  });
}

function pick(i) {
  const h = hits[i];
  if (!h) return;
  closePalette();
  if (h.kind === 'proj') return go('proj', { pid: h.p.id });
  if (h.kind === 'item') return go('item', { pid: h.p.id, rel: h.it.rel });
  if (h.c.run) return h.c.run();
  if (h.c.act) {
    const b = document.createElement('button');
    b.dataset.act = h.c.act;
    b.hidden = true;
    document.body.append(b);
    b.click();
    b.remove();
  }
}

export function openPalette() {
  if (!state.data?.configured || modalOpen()) return; // 弹窗开着不叠搜索层（防误跳走丢弹窗输入）
  if (root) { root.querySelector('input').focus(); return; }
  sel = 0;
  prevFocus = document.activeElement;
  root = document.createElement('div');
  root.className = 'palette';
  root.innerHTML = `<div class="pl-scrim"></div>
    <div class="pl-box" role="dialog" aria-label="搜索项目与事项">
      <div class="pl-input">${ICON.search}<input placeholder="搜索项目、事项、客户、案号…" autocomplete="off" spellcheck="false" /><kbd>Esc</kbd></div>
      <div class="pl-list"></div>
    </div>`;
  document.body.append(root);
  const input = root.querySelector('input');
  input.addEventListener('input', () => { sel = 0; paint(); });
  // 键盘挂在整层上：焦点 Tab 到行按钮时 ↑↓/Esc 照样生效，Esc 也不会冒泡到全局去收抽屉
  root.addEventListener('keydown', (e) => {
    if (!hits.length && e.key !== 'Escape') return;
    if (e.key === 'ArrowDown') { mark(Math.min(sel + 1, hits.length - 1)); e.preventDefault(); }
    else if (e.key === 'ArrowUp') { mark(Math.max(sel - 1, 0)); e.preventDefault(); }
    else if (e.key === 'Enter') { if (e.isComposing || e.keyCode === 229) return; pick(sel); e.preventDefault(); }
    else if (e.key === 'Escape') { closePalette(); e.preventDefault(); }
    else return;
    e.stopPropagation();
  });
  root.querySelector('.pl-scrim').addEventListener('click', closePalette);
  root.querySelector('.pl-list').addEventListener('click', (e) => {
    const row = e.target.closest('.pl-row');
    if (row) { e.stopPropagation(); pick(Number(row.dataset.i)); }
  });
  root.querySelector('.pl-list').addEventListener('pointermove', (e) => {
    const row = e.target.closest('.pl-row');
    if (row && Number(row.dataset.i) !== sel) mark(Number(row.dataset.i));
  });
  paint();
  requestAnimationFrame(() => { root?.classList.add('show'); input.focus(); });
}

export function closePalette() {
  if (!root) return;
  const r = root;
  root = null;
  r.classList.remove('show');
  setTimeout(() => r.remove(), 180);
  // 焦点还给打开前的元素（仍在文档里时）；pick 之后的导航会重建视图，此时 prevFocus 已脱离文档，跳过
  if (prevFocus?.isConnected && typeof prevFocus.focus === 'function') prevFocus.focus({ preventScroll: true });
  prevFocus = null;
}

document.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'k') {
    if (!root && (!state.data?.configured || modalOpen())) return; // 不拦截：弹窗里 / 未配置时 Ctrl+K 交还宿主
    e.preventDefault();
    if (root) closePalette(); else openPalette();
  }
}, true);

on({ 'open-search': () => openPalette() });
