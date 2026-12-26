// 主题化下拉（2026-11-26）：替换所有 <select> 的系统弹出列表（Windows 上是蓝底高亮的原生列表，与面板风格不符、长列表难找）。
//
// 做法是「渐进增强」而不是换组件：页面里照旧写 <select>（值、change 事件、表单读取一律不变），
// 只在用户要打开它时（鼠标按下 / 回车 / 空格 / Alt+↓）拦下原生弹层，改弹工作台自己的浮层：
//   · 分组标题（<optgroup>）、当前项打勾、悬停/键盘高亮用陶土浅底；
//   · 选项多于 8 个时顶部带筛选框，输入即过滤；闭合状态下直接打字也能跳到匹配项；
//   · ↑↓ / Home / End 移动，回车选定，Esc 或点外面关闭；空间不够时向上弹。
// 选定后写回 select.value 并派发冒泡的 input + change——board.js 的 change 委托照常分发。
// 不想要浮层的个别 select 加 data-native 即退回原生。

const SEARCH_MIN = 9;
let cur = null; // { sel, pop, list, input, items, active }

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const CHECK = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>';

const enhanced = (el) => el instanceof HTMLSelectElement && !el.multiple && !el.disabled && !el.hasAttribute('data-native') && (el.size || 0) <= 1;

/** 读 select 的结构：[{ group, label, value, index, disabled }]。 */
function readOptions(sel) {
  const out = [];
  for (const node of sel.children) {
    if (node instanceof HTMLOptGroupElement) {
      for (const o of node.children) if (o instanceof HTMLOptionElement) out.push({ group: node.label, o });
    } else if (node instanceof HTMLOptionElement) out.push({ group: '', o: node });
  }
  return out.map(({ group, o }) => ({ group, label: o.textContent.trim() || ' ', value: o.value, index: o.index, disabled: o.disabled, hidden: o.hidden }))
    .filter((x) => !x.hidden);
}

function render(filter = '') {
  const { sel } = cur;
  const q = filter.trim().toLowerCase();
  const opts = readOptions(sel).filter((x) => !q || x.label.toLowerCase().includes(q) || x.group.toLowerCase().includes(q));
  let html = '';
  let lastGroup = null;
  for (const x of opts) {
    if (x.group !== lastGroup) {
      if (x.group) html += `<div class="dd-group">${esc(x.group)}</div>`;
      lastGroup = x.group;
    }
    const on = x.index === sel.selectedIndex;
    html += `<div class="dd-opt${on ? ' on' : ''}${x.disabled ? ' dis' : ''}" role="option" aria-selected="${on}" data-i="${x.index}"><span class="dd-l">${esc(x.label)}</span>${on ? `<span class="dd-ck">${CHECK}</span>` : ''}</div>`;
  }
  cur.list.innerHTML = html || '<div class="dd-empty">没有匹配的选项</div>';
  cur.items = [...cur.list.querySelectorAll('.dd-opt:not(.dis)')];
  const selIdx = cur.items.findIndex((n) => Number(n.dataset.i) === sel.selectedIndex);
  setActive(q ? 0 : Math.max(0, selIdx), true);
}

function setActive(i, center = false) {
  if (!cur || !cur.items.length) { if (cur) cur.active = -1; return; }
  cur.active = Math.max(0, Math.min(cur.items.length - 1, i));
  cur.items.forEach((n, k) => n.classList.toggle('act', k === cur.active));
  const n = cur.items[cur.active];
  const L = cur.list;
  if (center) L.scrollTop = Math.max(0, n.offsetTop - L.clientHeight / 2 + n.offsetHeight / 2);
  else if (n.offsetTop < L.scrollTop) L.scrollTop = n.offsetTop - 4;
  else if (n.offsetTop + n.offsetHeight > L.scrollTop + L.clientHeight) L.scrollTop = n.offsetTop + n.offsetHeight - L.clientHeight + 4;
}

function place() {
  if (!cur) return;
  const r = cur.sel.getBoundingClientRect();
  if (!r.width && !r.height) return close();
  const pop = cur.pop;
  const vw = window.innerWidth, vh = window.innerHeight;
  pop.style.minWidth = `${Math.round(r.width)}px`;
  pop.style.maxWidth = `${Math.max(r.width, Math.min(420, vw - 16))}px`;
  const below = vh - r.bottom - 8, above = r.top - 8;
  const want = Math.min(pop.scrollHeight, 340);
  const up = below < Math.min(want, 220) && above > below;
  const room = Math.max(120, Math.min(340, up ? above - 6 : below - 6));
  pop.style.maxHeight = `${room}px`;
  pop.classList.toggle('up', up);
  const w = pop.offsetWidth;
  pop.style.left = `${Math.round(Math.max(8, Math.min(r.left, vw - w - 8)))}px`;
  pop.style.top = up ? `${Math.round(r.top - 6 - Math.min(pop.offsetHeight, room))}px` : `${Math.round(r.bottom + 6)}px`;
}

function choose(index) {
  if (!cur) return;
  const sel = cur.sel;
  const changed = sel.selectedIndex !== index;
  close(true);
  if (changed) {
    sel.selectedIndex = index;
    sel.dispatchEvent(new Event('input', { bubbles: true }));
    sel.dispatchEvent(new Event('change', { bubbles: true }));
  }
}

function open(sel) {
  if (cur?.sel === sel) return close(true);
  close();
  const pop = document.createElement('div');
  pop.className = 'dd-pop';
  pop.setAttribute('role', 'listbox');
  const many = sel.options.length >= SEARCH_MIN;
  pop.innerHTML = `${many ? '<div class="dd-search"><input type="text" placeholder="输入筛选…" aria-label="筛选选项" /></div>' : ''}<div class="dd-list"></div>`;
  document.body.appendChild(pop);
  cur = { sel, pop, list: pop.querySelector('.dd-list'), input: pop.querySelector('.dd-search input'), items: [], active: -1 };
  sel.classList.add('dd-open');
  render();
  place();
  requestAnimationFrame(() => { pop.classList.add('show'); place(); });
  if (cur.input) {
    cur.input.focus({ preventScroll: true });
    cur.input.addEventListener('input', () => { render(cur.input.value); place(); });
  }
  pop.addEventListener('mousedown', (e) => { if (!e.target.closest('input')) e.preventDefault(); }); // 不抢走 select 焦点
  pop.addEventListener('click', (e) => {
    const n = e.target.closest('.dd-opt:not(.dis)');
    if (n) choose(Number(n.dataset.i));
  });
  pop.addEventListener('mousemove', (e) => {
    const n = e.target.closest('.dd-opt:not(.dis)');
    const k = n ? cur.items.indexOf(n) : -1;
    if (k >= 0 && k !== cur.active) setActive(k);
  });
}

function close(refocus = false) {
  if (!cur) return;
  const { sel, pop } = cur;
  cur = null;
  sel.classList.remove('dd-open');
  pop.classList.remove('show');
  pop.classList.add('hide');
  setTimeout(() => pop.remove(), 140);
  if (refocus && sel.isConnected) sel.focus({ preventScroll: true });
}

function onKey(e) {
  if (!cur) return false;
  const k = e.key;
  if (k === 'Escape' || k === 'Tab') { close(k === 'Escape'); if (k === 'Escape') { e.preventDefault(); e.stopPropagation(); } return true; }
  if (k === 'ArrowDown') { setActive(cur.active + 1); e.preventDefault(); return true; }
  if (k === 'ArrowUp') { setActive(cur.active - 1); e.preventDefault(); return true; }
  if (k === 'Home' && !cur.input) { setActive(0); e.preventDefault(); return true; }
  if (k === 'End' && !cur.input) { setActive(cur.items.length - 1); e.preventDefault(); return true; }
  if (k === 'Enter' || (k === ' ' && !cur.input)) {
    if (k === 'Enter' && (e.isComposing || e.keyCode === 229)) return false;
    const n = cur.items[cur.active];
    if (n) choose(Number(n.dataset.i));
    e.preventDefault();
    return true;
  }
  // 没有筛选框时：打字跳到首个以该字开头/包含该字的项
  if (!cur.input && k.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
    const q = k.toLowerCase();
    const i = cur.items.findIndex((n) => n.textContent.trim().toLowerCase().startsWith(q));
    if (i >= 0) setActive(i, true);
    e.preventDefault();
    return true;
  }
  return false;
}

let installed = false;
export function installSelects() {
  if (installed || typeof document === 'undefined') return;
  installed = true;
  document.addEventListener('mousedown', (e) => {
    const sel = e.target instanceof Element ? e.target.closest('select') : null;
    if (sel && enhanced(sel) && e.button === 0) {
      e.preventDefault(); // 拦下原生弹层
      sel.focus({ preventScroll: true });
      open(sel);
      return;
    }
    if (cur && !cur.pop.contains(e.target)) close();
  }, true);
  document.addEventListener('keydown', (e) => {
    if (onKey(e)) return;
    const sel = e.target instanceof HTMLSelectElement ? e.target : null;
    if (!sel || !enhanced(sel)) return;
    if (e.key === 'Enter' || e.key === ' ' || (e.altKey && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) || e.key === 'F4') {
      e.preventDefault();
      open(sel);
    }
  }, true);
  // 页面滚动/尺寸变化：跟着 select 走；select 被重绘摘掉了就收起
  window.addEventListener('resize', () => place());
  document.addEventListener('scroll', (e) => {
    if (!cur) return;
    if (cur.pop.contains(e.target)) return;
    if (!cur.sel.isConnected) close(); else place();
  }, true);
  new MutationObserver(() => { if (cur && !cur.sel.isConnected) close(); }).observe(document.body, { childList: true, subtree: true });
}
