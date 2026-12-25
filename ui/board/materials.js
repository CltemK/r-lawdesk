// 材料（2026-12-09）：项目页/事项页的「材料」卡——索引概况、未登记的新文件、逐份状态；「更新索引」按钮与进度。
// 更新由服务端 material_update 在后台跑（一份扫描件可能要识别几分钟）：这里只负责发起、轮询进度（material_progress）、
// 跑完刷新工作区。数据来自 project_workspace.materials；索引本体在项目的 90_转换件/_清单/材料索引.md。

import {
  DOTS, ICON, call, esc, findProject, joinPath, on, pathKey, setHtml, state, timeAgo, toast, openFile, reveal, withBtn,
} from './core.js';
import { itemLabel, refresh } from './nav.js';
import { workspaceSettled } from './focus.js';

const FT = { pdf: 'PDF', image: '图片', word: 'Word', excel: '表格', slide: '演示', text: '笔记' };
const TAG = { converted: ['ok', '已转换'], pending: ['warn', '待识读'], indexed: ['', '待转换'], failed: ['warn', '失败'], unsupported: ['', '暂不处理'], text: ['', '文本件'], dup: ['', '重复'] };
const isTodo = (r) => ['indexed', 'pending', 'failed'].includes(r.status);
const nameOf = (rel) => String(rel || '').split('/').pop();
const MAX_ROWS = 40;

/** 进度一句话（服务端任务对象 → 面板文案）。 */
function jobLine(j) {
  if (!j) return '';
  if (j.phase === 'scan') return '正在扫描比对新增材料…';
  if (j.phase === 'register') return '正在登记…';
  return `正在转换 ${j.done}/${j.total}${j.current ? `：${nameOf(j.current)}` : ''}${j.note ? `（${j.note}）` : ''}`;
}
const progHtml = (j) => `<span class="run-label">更新中</span><span>${esc(jobLine(j))}</span><span class="muted">已转换 ${j.converted} · 待识读 ${j.pending}${j.failed ? ` · 失败 ${j.failed}` : ''}</span>`;

function sumHtml(m) {
  if (m.running) return `<div class="mat-sum" id="mat-prog" data-running="1">${progHtml(m.running)}</div>`;
  const c = m.counts;
  const chips = [
    c.converted ? `已转换 ${c.converted}` : '', c.pending ? `待识读 ${c.pending}` : '', c.indexed ? `待转换 ${c.indexed}` : '', c.failed ? `失败 ${c.failed}` : '',
    m.unregistered ? `未登记 ${m.unregistered}` : '',
  ].filter(Boolean).map((x) => `<span>${x}</span>`);
  if (!m.running && !m.other_running && !chips.length && !m.updated_at) return '<div class="mat-sum" id="mat-prog" hidden></div>';
  return `<div class="mat-sum" id="mat-prog">${m.other_running ? `<span class="err-text">「${esc(m.other_running.project_name)}」的材料正在更新</span>` : ''}
    ${chips.length ? chips.join('<i>·</i>') : '<span class="muted">暂无登记</span>'}${m.updated_at ? `<span class="muted">${esc(timeAgo(Date.parse(m.updated_at)))}</span>` : ''}</div>`;
}

function rowsHtml(p, m) {
  if (!m.rows.length) return '<div class="ag-empty">暂无已登记材料</div>';
  const row = (r) => {
    const out = r.out ? joinPath(p.root, r.out) : '';
    const origAbs = joinPath(p.root, r.rel);
    const abs = out || origAbs;
    const [cls, label] = TAG[r.status] || ['', r.status];
    const where = r.item ? itemLabel(r.item) : r.dir;
    const isDocx = /\.docx$/i.test(r.rel || '');
    const isTextLike = /\.(docx|md|markdown|txt)$/i.test(r.rel || '') || !!out;
    const fname = nameOf(r.rel);
    return `<div class="out-line mat-line">
      <button class="ps-row mat-row" data-act="mat-open" data-p="${esc(abs)}" data-out="${out ? '1' : ''}" title="${esc(r.rel)}${r.note ? `\n${r.note}` : ''}${out ? '\n点击打开转换件（带页码锚点）' : '\n点击在文件夹中定位原件'}">
        <span class="ft-ico ft-${FT[r.kind] || '文件'}">${r.kind === 'text' ? ICON.doc : ICON.file}</span><span class="t">${esc(fname)}</span>
        <span class="muted">${esc(where)}${r.pages ? ` · ${r.pages} 页` : ''}</span>${r.status === 'dup' ? '' : `<span class="tag ${cls}">${label}</span>`}
      </button>
      ${isDocx || isTextLike ? `<div class="out-acts">
        ${isDocx ? `<button class="btn xs outline" data-act="file-host-check" data-p="${esc(origAbs)}" data-title="${esc(fname)}" title="合同硬核验">核验</button>` : ''}
        ${isTextLike ? `<button class="btn xs ghost" data-act="file-desensitize" data-p="${esc(abs)}" data-pid="${esc(p.id)}" data-title="${esc(fname)}" title="按需手动生成脱敏副本">脱敏副本</button>` : ''}
      </div>` : ''}
    </div>`;
  };
  const shown = [...m.rows.filter(isTodo), ...m.rows.filter((r) => !isTodo(r))].slice(0, MAX_ROWS);
  const group = (title, list) => (list.length ? `<div class="item-group-title">${title}<span>${list.length}</span></div>${list.map(row).join('')}` : '');
  return `${group('待处理', shown.filter(isTodo))}${group('已登记', shown.filter((r) => !isTodo(r)))}
    ${m.rows.length > MAX_ROWS ? `<div class="ag-empty">…另有 ${m.rows.length - MAX_ROWS} 份</div>` : ''}`;
}

/** 项目页/事项页的「材料」卡。ws＝state.ws（project_workspace 的结果），rel＝事项相对路径（事项页）。 */
export function materialsCard(p, ws, rel = '') {
  const m = ws?.kind === 'ok' ? ws.materials || null : null;
  const running = !!m?.running || !!m?.other_running;
  const body = !ws || ws.kind === 'busy' ? `<div class="ag-empty">${DOTS}<span>正在读取…</span></div>`
    : ws.kind === 'error' ? `<div class="ag-empty">读取失败：${esc(ws.error)}</div>`
      : !m?.counts ? '<div class="ag-empty">暂无数据</div>' : rowsHtml(p, m);
  return `<div class="card mat-card" id="pk-mat">
    <div class="card-title">材料${m?.counts ? `<span class="cnt-badge">${m.counts.total - m.counts.dup}</span>` : ''}
      <button class="btn xs outline" data-act="mat-update" data-id="${esc(p.id)}" data-rel="${esc(rel)}"${running ? ' disabled' : ''} title="按需扫描并转换材料，登记进索引">${m?.running ? '更新中…' : '更新索引'}</button>
      ${m?.index_md ? `<button class="btn xs ghost" data-act="mat-index" data-p="${esc(m.index_md)}" title="打开材料索引">索引</button>` : ''}
    </div>
    ${m?.counts ? sumHtml(m) : ''}
    <div class="card-scroll">${body}</div>
  </div>`;
}

// ---------------------------------------------------------------- 更新进度轮询
// 卡上带 data-running 时每 1.8 秒问一次 material_progress：跑着就只更新那一行进度（不整页重绘，不打断滚动与点击）；
// 跑完刷新工作区并提示结果。页面切走了（卡不在了）自动停。

let watchTimer = 0;

/** 跑完的一句话（按钮回执与进度轮询共用）。 */
const doneToast = (j) => toast(j.status === 'failed'
  ? `材料索引更新失败${j.error ? `：${j.error}` : ''}`
  : `材料索引${j.no_change ? '已是最新' : `已更新：转换 ${j.converted} 份${j.pending ? `，待识读 ${j.pending} 份` : ''}${j.failed ? `，失败 ${j.failed} 份` : ''}`}`, 5200);

/** force＝不看卡上有没有「更新中」标记，盯着刚起的这个任务直到收尾（点「更新索引」后用）。 */
export function ensureWatchMaterials(pid, force = false) {
  if (watchTimer) return;
  // 空项目的更新一瞬间就跑完，等面板重绘时卡上已经没有「更新中」——只认卡上的标记，收尾提示就永远发不出来（点了没回音）
  if (!force && !document.getElementById('mat-prog')?.dataset.running) return;
  watchTimer = setInterval(async () => {
    if (!document.getElementById('mat-prog')) { clearInterval(watchTimer); watchTimer = 0; return; }
    let r;
    try { r = await call('material_progress', { project: pid }); } catch { return; /* 读不到进度就等下一轮 */ }
    const el = document.getElementById('mat-prog');
    if (!el) return;
    if (r.running) {
      el.dataset.running = '1';
      const html = progHtml(r.running);
      if (el.__lwHtml !== html) setHtml(el, html);
      return;
    }
    clearInterval(watchTimer);
    watchTimer = 0;
    delete el.dataset.running;
    state.ws = null; // 材料卡的数据来自工作区：重拉
    await refresh({ quiet: true, force: true });
    await workspaceSettled(); // 卡刷新到位再提示
    const j = r.last;
    if (j && Date.now() - (Date.parse(j.finished_at) || 0) < 90000) doneToast(j);
  }, 1800);
}

on({
  'mat-update': (el) => withBtn(el, async () => {
    const rel = el.dataset.rel || '';
    const pid = el.dataset.id;
    const r = await call('material_update', { project: pid, ...(rel ? { item_rel: rel } : {}) });
    if (r.busy === 'other') { toast(`「${r.job?.project_name || '另一个项目'}」的材料正在更新，等它结束再来`, 4200); return; }
    const done = r.job?.status === 'done' ? r.job : null;
    state.ws = null;
    await refresh({ quiet: true, force: true }); // 先把卡刷新到位再提示：否则提示出来了，卡上还是「正在读取…」
    await workspaceSettled();
    if (done) doneToast(done);
    else {
      toast('已在后台开始更新材料索引，进度显示在材料卡上', 3600);
      // 任务可能跑得比重绘还快（卡上已无「更新中」）：照样盯到它收尾，把结果提示出来
      ensureWatchMaterials(pid, true);
    }
  }, { keepOnOk: true }),
  'mat-open': (el) => (el.dataset.out ? openFile(el.dataset.p) : reveal(el.dataset.p, { what: '原件', okMsg: '已在资源管理器中定位原件' })),
  'mat-index': (el) => openFile(el.dataset.p),
});
