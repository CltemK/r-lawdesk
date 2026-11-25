// 文件归集：分类公共中转站（树状勾选）+ 归集去向弹窗 + 文件只读预览。
// v0.4.8 起：归集改单行树条目——树导线 + 目录折叠 + 点行勾选 + 全选（顶层条目）；
// 去向收进行尾 chip，点 chip 才展开「项目/去向」下拉；勾选目录后子项置灰「随文件夹」（与后端「勾目录=整夹移动」对齐）。
// v0.4.11 起：去向选择改「傻瓜式弹窗」（参照顾问台收件托盘的心智：常法卷去向＝某单位的某事项，文件进事项的
// 01_客户文件；0.4.45 起专项卷同构：去向＝某项目的某事项）——勾完文件点「归集到…」，弹窗里搜索 + 按单位/项目
// 分组的目的地直接点选，常法/专项还能就地新建事项；底部操作条不再放项目/去向下拉。

// ---------------------------------------------------------------- 文件预览（中转站文件 · helper 流式只读，v0.4.13）
// 用户要能先看内容再定去向：PDF/图片就地预览，文本框内看，其余给「打开所在文件夹」。
// 抽屉里与 helper 同源且拿得到 token；原生面板/预览环境不同源——降级为提示（不动文件）。

import {
  $, ICON, DOTS, IN_DRAWER, call, consumeNext, esc, fmtSize, hasItems, helperToken, joinPath, norm, on, onChange, rememberNext, reveal, setHtml, state, toast,
  toastErr, withBtn,
} from './core.js';
import { closeModal, modalHead, openModal, setModalBody } from './modal.js';
import { go, refresh } from './nav.js';
import { itemCatsOf } from './project-modals.js';
import { catHead } from './projects.js';

const PV_IMG = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp']);
const PV_FRAME = new Set(['pdf', 'txt', 'md', 'csv']); // PDF 与纯文本都交给 iframe 就地显示

/** 点文件名 → 预览弹窗（只读）。 */
function openPreview(absPath) {
  const p = String(absPath || '');
  const name = p.split(/[\\/]/).pop();
  const ext = (name.match(/\.([^.]+)$/)?.[1] || '').toLowerCase();
  // 预览走 helper（带 token）：只有抽屉里拿得到 token；原生面板/不同源环境显式降级为提示，
  // 不再建空 token 的 iframe/img 留一个空白弹窗（2026-11-10 审计 R5）
  const canPreview = IN_DRAWER && !!helperToken();
  const url = `/api/preview?t=${encodeURIComponent(helperToken())}&p=${encodeURIComponent(p)}`;
  const body = !canPreview ? `<div class="note" style="padding:22px 4px;text-align:center">预览要在左侧工作台抽屉里打开才有（当前环境拿不到本机辅助服务）；点下方「打开所在文件夹」用本机程序看</div>`
    : PV_FRAME.has(ext) ? `<iframe class="pv-frame" src="${esc(url)}" title="${esc(name)}"></iframe>`
    : PV_IMG.has(ext) ? `<img class="pv-img" src="${esc(url)}" alt="${esc(name)}" />`
    : `<div class="note" style="padding:22px 4px;text-align:center">这类文件（${esc(ext || '无扩展名')}）面板里看不了——点下方「打开所在文件夹」用本机程序打开</div>`;
  openModal(`
    <div class="modal-head"><b title="${esc(p)}">${esc(name)}</b><button class="icon-btn" data-act="modal-close" title="关闭">✕</button></div>
    <div class="modal-body">${body}</div>
    <div class="modal-foot">
      <span class="note">只读预览，不改动文件</span>
      <button class="btn outline" data-act="pv-reveal" data-p="${esc(p)}">打开所在文件夹</button>
      <button class="btn ghost" data-act="copy-text" data-text="${esc(p)}">复制路径</button>
      <button class="btn ghost" data-act="modal-close">关闭</button>
    </div>`, { width: 780 });
}

// ---------------------------------------------------------------- 归集去向弹窗（v0.4.11，傻瓜式）
// 面板只做分类公共中转站的归集。存量案件自带的单项目旧收料口没有面板入口（0.4.11 起），
// 仍可在对话里用 intake_scan / intake_collect 传 project 处理——0.4.25 清掉了面板里残留的单项目分支。

/** 目的地分组（弹窗列表的数据源）：
 *  事项卷（常法/专项）→ 按单位/项目分组，行＝事项（label 去日期前缀、badge＝类别，dest＝事项的 01_客户文件）；
 *  其余类 → 按项目分组，行＝一级目录（子目录缩进一行）。 */
function destGroups() {
  const r = state.intake.data;
  const itemMode = hasItems(state.intakeCat);
  return (r.dests || []).map((d) => ({ pid: d.project.id, pname: d.project.name, pfolder: d.project.folder,
    created: d.project.created_at || '', itemMode,
    rows: itemMode ? (d.items || []).map((m) => ({ dest: m.dest, label: m.label, badge: m.cat })) : dirRows(d.dirs) }));
}

const AUTO_DEST = '@suggest';

/** 上一次真实归集去向：直接读公共中转站既有批次（共享 _staging.json），撤销/换机都不另造状态。
 *  只返回当前仍存在的项目与目录；「按建议分目录」落成的实际 dest 也能记住。 */
function recentDestination(groups) {
  const batches = state.intake?.data?.batches || [];
  for (const b of batches) {
    for (const it of [...(b.items || [])].reverse()) {
      const g = groups.find((x) => x.pfolder && x.pfolder === it.project);
      const row = g?.rows.find((r) => r.dest === it.dest);
      if (g && row) return { g, row, at: b.at || '' };
    }
  }
  return null;
}

/** 非常法项目的候选行：一级目录 + 单层子目录（缩进）。 */
function dirRows(dirs) {
  const rows = [];
  for (const d of dirs || []) {
    rows.push({ dest: d.dir, label: d.dir });
    for (const s of d.subs || []) if (!s.includes('/')) rows.push({ dest: `${d.dir}/${s}`, label: s, sub: true, parent: d.dir });
  }
  return rows;
}

/** 事项类别 → 低饱和色（badge 用，亮暗两态各一套字色；0.4.45 起含专项卷类别）。 */
const TYPE_CLS = { 合同审核: 't1', 制度审核: 't2', 日常咨询: 't3', 专项意见: 't4', 律师函: 't5', 研究与分析: 't3', 文书与交付: 't4' };

/** 项目是不是「刚建的」（≤7 天）：去向第一步置顶并挂「新建」徽标，建完项目马上归材料不用翻列表。 */
const NEW_PROJ_MS = 7 * 86400000;
const isFreshProject = (g) => Date.now() - new Date(g.created || 0).getTime() < NEW_PROJ_MS;

/** 项目/单位级列表（第一步与「第二步搜索跨项目回退」共用，0.4.38）：
 *  置顶优先级＝上次归集 > 本次勾选文件建议指向的项目 > 刚建的项目（0.4.37）。 */
function orgListHtml(groups, c, note = '') {
  const recentPid = c.recent?.project || '';
  const sug = c.sugPids || [];
  const rank = (g) => (g.pid === recentPid ? 4 : 0) + (sug.includes(g.pid) ? 2 : 0) + (isFreshProject(g) ? 1 : 0);
  const orgs = groups.slice().sort((a, b) => rank(b) - rank(a));
  return `${note ? `<div class="note" style="padding:8px 10px 2px">${note}</div>` : ''}
    <div class="dest-card">
      ${orgs.map((g) => `
      <button class="dest-row org" type="button" data-act="cd-org" data-p="${esc(g.pid)}" data-pname="${esc(g.pname)}" title="${esc(g.pname)}">
        <span class="t">${esc(g.pname)}</span>${g.pid === recentPid ? '<span class="badge">上次归集</span>' : ''}${isFreshProject(g) ? '<span class="badge">新建</span>' : ''}<span class="badge">${g.itemMode ? '事项' : '目录'} ${g.rows.filter((r) => !r.sub).length}</span>${g.itemMode && !g.rows.length ? '<span class="badge" title="该项目还没有事项，进去可就地新建">未建事项</span>' : ''}<span class="sel" style="display:inline">›</span>
      </button>`).join('')}
    </div>`;
}

/** 事项 dest（…/261124_分红方案审查/01_客户文件）→ 目录名里的 YYMMDD 时间戳；无前缀返回 NaN。 */
function itemDestDate(r) {
  const m = /^(\d{6})_/.exec(String(r.dest).split('/')[1] || '');
  return m ? Date.parse(`20${m[1].slice(0, 2)}-${m[1].slice(2, 4)}-${m[1].slice(4, 6)}T00:00:00`) : NaN;
}

/** 事项卷第二步的分节（0.4.50，用户提出：项目下事项多了不好找）：
 *  「近期」＝14 天内归集过文件（_staging.json 批次）或目录名带 14 天内 YYMMDD 的事项，排最前；
 *  其余按类别（itemCatsOf 顺序）分节、节内日期倒序；类别识别不出的并入「其他」。 */
const ITEM_FRESH_MS = 14 * 86400000;
function itemSections(g, c) {
  const now = Date.now();
  const recentDests = new Set();
  for (const b of state.intake?.data?.batches || []) {
    const at = Date.parse(b.at || '');
    if (!(at > 0) || now - at > ITEM_FRESH_MS) continue;
    for (const x of b.items || []) if (x.project === g.pfolder) recentDests.add(x.dest);
  }
  const fresh = [], rest = [];
  for (const r of g.rows) {
    const d = itemDestDate(r);
    ((recentDests.has(r.dest) || (d > 0 && now - d <= ITEM_FRESH_MS)) ? fresh : rest).push(r);
  }
  const byDate = (a, b) => (itemDestDate(b) || 0) - (itemDestDate(a) || 0);
  fresh.sort(byDate);
  const cats = itemCatsOf(c.category);
  const sections = [];
  if (fresh.length) sections.push({ label: '近期', rows: fresh });
  for (const cat of cats) {
    const rows = rest.filter((r) => r.badge === cat).sort(byDate);
    if (rows.length) sections.push({ label: cat, rows });
  }
  const other = rest.filter((r) => !cats.includes(r.badge)).sort(byDate);
  if (other.length) sections.push({ label: '其他', rows: other });
  return sections;
}

/** 弹窗「既有」列表：所有分类都先选项目/单位，再展开具体事项目录。
 *  诉讼等项目的二级目录默认也折叠；搜索时临时展开命中项。上次归集只置顶定位，不替用户选中。
 *  第二步内搜索当前项目没有命中时，自动回退到跨项目搜索（0.4.38）——
 *  「有上次归集直接进第二步」的用户想找别的项目，搜项目名却只搜当前项目的目录，被困在空态里。 */
function cdListHtml() {
  const c = state.collect;
  if (!c) return '';
  const kw = norm(c.q);
  const autoRow = c.auto ? [{ dest: AUTO_DEST, label: '按建议分目录', badge: `${c.rels.length} 件按规则各归其位`, auto: true }] : [];
  const groups = destGroups()
    .map((g) => ({ ...g, rows: g.itemMode ? g.rows : [...autoRow, ...g.rows] }))
    .map((g) => ({ ...g, rows: g.rows.filter((r) => !kw || norm(`${g.pname}${g.pfolder}${r.label}${r.badge || ''}`).includes(kw)) }))
    // 事项卷项目即使还没有事项也保留（0.4.50 修复：零事项项目被整行滤掉——专项 3 个项目只显示 1 个，
    // 用户「弹窗里找不到刚建的项目」就是这个原因；进二级页给「新建事项」引导）。
    // 搜索时除外：关键词既不匹配项目名也不匹配任何事项的项目不占位（搜索就该越搜越少）。
    .filter((g) => (g.itemMode
      ? (!kw || norm(`${g.pname}${g.pfolder}`).includes(kw) || g.rows.length > 0)
      : g.rows.length > 0));
  if (!groups.length) {
    return `<div class="note" style="padding:16px 4px;text-align:center">没有匹配的去向${hasItems(c.category) ? '——可切「新建事项」先建一个' : ''}。</div>`;
  }
  // 第一步只列项目/单位，不再把所有项目和子目录一次性摊开。
  if (!c.org) return orgListHtml(groups, c);
  const cur = groups.filter((g) => g.pid === c.org);
  if (!cur.length) {
    // 第二步搜索没命中当前项目：跨项目回退（kw 过滤后的 groups 已不含当前项目，全是别的命中项目）
    if (kw) return orgListHtml(groups, c, `当前${c.category === 'counsel' ? '单位' : '项目'}内没有匹配「${esc(c.q)}」——以下是分类里命中的项目，点选进入；清空搜索回到当前${c.category === 'counsel' ? '单位' : '项目'}。`);
    return `<div class="note" style="padding:16px 4px;text-align:center">没有匹配的去向——可返回重新选${c.category === 'counsel' ? '单位' : '项目'}。</div>`;
  }
  const back = `<button class="dest-row back" type="button" data-act="cd-back-org" title="重新选${c.category === 'counsel' ? '单位' : '项目'}">‹ 重新选${c.category === 'counsel' ? '单位' : '项目'}${kw ? '（清除搜索）' : ''}</button>`;
  return cur.map((g) => {
    const isRecent = (r) => c.recent && c.recent.project === g.pid && c.recent.dest === r.dest;
    const rowHtml = (r) => {
      const hasChildren = !g.itemMode && g.rows.some((x) => x.parent === r.dest);
      const open = hasChildren && c.dirsOpen?.has(r.dest);
      const chev = hasChildren ? `<span class="chev" data-act="cd-dir-toggle" data-dir="${esc(r.dest)}" title="${open ? '折叠子目录' : '展开子目录'}">${open ? '▾' : '▸'}</span>` : '';
      return `<button class="dest-row${r.sub ? ' sub' : ''}${r.auto ? ' auto' : ''}${c.sel && c.sel.project === g.pid && c.sel.dest === r.dest ? ' on' : ''}" type="button"
        data-act="cd-row" data-p="${esc(g.pid)}" data-dest="${esc(r.dest)}" data-label="${esc(r.label)}" data-pname="${esc(g.pname)}"
        title="${esc(g.pname)} / ${esc(r.dest)}">
        ${chev}<span class="t">${esc(r.label)}</span>${isRecent(r) ? '<span class="badge">上次</span>' : ''}${r.badge && !r.auto ? `<span class="badge typ${TYPE_CLS[r.badge] ? ` ${TYPE_CLS[r.badge]}` : ''}" data-t="${esc(r.badge)}">${esc(r.badge)}</span>` : (r.badge ? `<span class="badge">${esc(r.badge)}</span>` : '')}${r.sub ? '<span class="muted">子目录</span>' : ''}<span class="sel">✓</span>
      </button>`;
    };
    // 事项卷（0.4.50）：分门别类 + 近期优先；一个事项都没有时空态引导就地新建——
    // 「专项 3 个项目只显示 1 个」的另一面：零事项项目以前根本进不了第二步。
    if (g.itemMode) {
      const emptyNote = !g.rows.length ? `
        <div class="note" style="padding:14px 12px 16px;text-align:center">该项目还没有事项。切下方「新建事项」建一个，文件会归进它的 <code>01_客户文件</code>。
          <div style="margin-top:8px"><button class="btn outline xs" data-act="cd-goto-new" data-p="${esc(g.pid)}">去新建事项</button></div>
        </div>` : '';
      const sections = itemSections(g, c);
      return `<div class="dest-card">
      ${back}
      <div class="dest-group" title="${esc(g.pname)}"><span class="gname">${esc(g.pname)}</span><span class="gcount">事项 ${g.rows.length}</span></div>
      ${emptyNote}
      ${sections.map((s) => `<div class="dest-group"><span class="gname">${esc(s.label)}</span><span class="gcount">${s.rows.length}</span></div>${s.rows.map(rowHtml).join('')}`).join('')}
    </div>`;
    }
    const matching = g.rows.filter((r) => kw || !r.sub || c.dirsOpen?.has(r.parent));
    const rows = [
      ...matching.filter((r) => r.auto),
      ...matching.filter((r) => !r.auto && isRecent(r)),
      ...matching.filter((r) => !r.auto && !isRecent(r)),
    ];
    return `<div class="dest-card">
      ${back}
      <div class="dest-group" title="${esc(g.pname)}"><span class="gname">${esc(g.pname)}</span><span class="gcount">目录 ${g.rows.filter((r) => !r.sub).length}</span></div>
      ${rows.map(rowHtml).join('')}
    </div>`;
  }).join('');
}

/** 弹窗「新建事项」（常法/专项）：选单位/项目 + 事项名 + 类别；确认时先 counsel_item_add 再归集进它的 01_客户文件。 */
function cdNewHtml() {
  const c = state.collect;
  const projects = state.intake.data.projects || [];
  const isCounsel = c.category === 'counsel'; // 仅措辞分叉：单位↔项目、示例事项名；机制两种卷相同
  return `
    <div class="form" style="grid-template-columns:1fr">
      <div><label>${isCounsel ? '顾问单位（事项挂在该单位常法卷下）' : '项目（事项挂在该项目专项卷下）'}<span class="req">*</span></label>
        <select id="cd-nm-proj">${projects.map((p) => `<option value="${esc(p.id)}" ${c.nm.project === p.id ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select></div>
      <div><label>事项名<span class="req">*</span>（自动加当日日期前缀）</label>
        <input id="cd-nm-name" value="${esc(c.nm.name)}" placeholder="${isCounsel ? '如：租赁合同审查' : '如：标的公司法律尽调'}" /></div>
      <div><label>事项类别</label><select id="cd-nm-cat">${itemCatsOf(c.category).map((x) => `<option ${c.nm.cat === x ? 'selected' : ''}>${x}</option>`).join('')}</select></div>
    </div>
    <div class="note" style="margin-top:8px">文件归进新事项的 <code>01_客户文件</code>（只读层）；律师工作产出放 <code>02_律师工作</code>。</div>`;
}

/** 弹窗能否确认：新建事项要选了单位且填了事项名；既有去向要点选了一行。 */
function collectReady(c) {
  return c.seg === 'new' ? !!(c.nm.project && c.nm.name.trim()) : !!c.sel;
}

/** 归集去向弹窗（专注弹窗承载）。keepScroll＝点选/展开行引起的重绘：保持去向列表滚动位置。 */
function renderCollectModal(first = false, keepScroll = false) {
  const c = state.collect;
  if (!c) { closeModal(); return; }
  const n = c.rels.length;
  const itemMode = hasItems(c.category); // 事项卷（常法/专项）才有「既有/新建事项」两段
  const prefix = state.intake?.prefix;
  const ok = collectReady(c);
  // 列表区高度固定（用户 2026-11-25）：既有/新建两态切换、搜索输入、分节增减时弹窗都不跳高
  const FIXED_H = 'height:min(56vh,460px)';
  const html = `
    ${modalHead(`归集 ${n} 件到…`)}
    <div class="modal-body">
      ${itemMode ? `<div class="seg sm cd-seg">
        <button type="button" data-act="cd-seg" data-v="existing" class="${c.seg === 'existing' ? 'on' : ''}">既有事项</button>
        <button type="button" data-act="cd-seg" data-v="new" class="${c.seg === 'new' ? 'on' : ''}">新建事项</button>
      </div>` : ''}
      ${c.seg === 'new' ? `<div style="${FIXED_H};overflow-y:auto">${cdNewHtml()}</div>` : `
      <input id="cd-q" placeholder="${!c.org ? `搜索 ${c.category === 'counsel' ? '顾问单位' : '项目'}…` : `搜索 ${itemMode ? '事项' : '目录'}…`}" value="${esc(c.q)}" />
      <div class="dest-list" id="cd-list" style="${FIXED_H}">${cdListHtml()}</div>`}
    </div>
    <div class="modal-foot">
      <label class="chk" style="margin-left:0"><input type="checkbox" data-act="cd-prefix" ${prefix ? 'checked' : ''}/>加日期</label>
      <span class="note">${c.sel ? `→ ${esc(c.sel.pname)} / ${esc(c.sel.label)}` : itemMode ? '文件归进所选事项的 01_客户文件' : '选定一个去向目录，这批统一归过去'}</span>
      <button class="btn primary" data-act="cd-run" ${ok ? '' : 'disabled'}>${c.seg === 'new' ? '建事项并归集' : `归集 ${n} 件`}</button>
      <button class="btn ghost" data-act="modal-close">取消</button>
    </div>`;
  const listTop = keepScroll ? $('cd-list')?.scrollTop || 0 : 0;
  if (first) openModal(html, { width: 680 });
  else setModalBody(html);
  if (listTop) { const l = $('cd-list'); if (l) l.scrollTop = listTop; }
  // 搜索只重绘列表，不打断输入
  $('cd-q')?.addEventListener('input', (e) => {
    if (!state.collect) return;
    state.collect.q = e.target.value;
    const l = $('cd-list');
    if (l) l.innerHTML = cdListHtml(); // 弹窗内节点，不在 setHtml 契约范围（#view/#crumb/#plist）
  });
  // 新建事项：输入即时同步确认按钮可用态（整卡重绘会打断输入，只动按钮）
  const syncOk = () => {
    if (!state.collect) return;
    const btn = $('modal-root').querySelector('[data-act="cd-run"]');
    if (btn) btn.disabled = !collectReady(state.collect);
  };
  $('cd-nm-name')?.addEventListener('input', (e) => { if (state.collect) { state.collect.nm.name = e.target.value; syncOk(); } });
  $('cd-nm-proj')?.addEventListener('change', (e) => { if (state.collect) { state.collect.nm.project = e.target.value; syncOk(); } });
  $('cd-nm-cat')?.addEventListener('change', (e) => { if (state.collect) state.collect.nm.cat = e.target.value; });
  if (first && c.sel) requestAnimationFrame(() => document.querySelector('#cd-list .dest-row.on')?.scrollIntoView({ block: 'center' }));
}

/** 打开归集去向弹窗（公共中转站：这批统一去向）。
 *  打开前先静默重扫（0.4.36）：dests/projects 是扫描时的快照，新建项目/事项后不重扫会看不到新去向。
 *  预选：所选文件的建议项目/去向全一致时直接选中该行（建议来自文件名与事项名的匹配）。 */
async function openCollectDialog() {
  let it = state.intake;
  if (it?.kind !== 'ok') return;
  let rels = pickedRels(it.sel, it.data.tree);
  if (!rels.length) return toast('先勾选要归集的文件');
  const scannedAt = it.at;
  await openIntake(state.intakeCat, { silent: true }); // 保留勾选，只更新数据；失败时沿用旧数据
  it = state.intake;
  if (it?.kind !== 'ok') return;
  // 静默重扫失败（同步盘占用等）会原样保留旧快照：不提示的话用户会以为新建的项目/事项真不存在（0.4.50）
  if (it.at === scannedAt) toast('去向列表刷新失败，显示的还是上次扫描结果；新建的项目/事项可能没出现，可关掉弹窗重开', 5200);
  rels = rels.filter((rel) => it.sel[rel]); // 重扫后仍存在的所选条目
  if (!rels.length) return toast('所选文件已不在中转站，请重新勾选');
  const category = state.intakeCat;
  const nodes = new Map(flatNodes(it.data.tree).map((x) => [x.rel, x]));
  const picked = rels.map((r) => nodes.get(r)).filter(Boolean);
  const projIds = [...new Set(picked.map((x) => x.project?.id).filter(Boolean))];
  const sugDests = [...new Set(picked.map((x) => x.suggest).filter(Boolean))];
  const groups = destGroups();
  const hasRows = groups.some((g) => g.rows.length);
  const nmProj = projIds[0] || groups[0]?.pid || (it.data.projects || [])[0]?.id || '';
  // 新建事项预填：建议真的落进某个事项（dest 带日期目录）时，把命中的事由带出来当新事项名（对齐顾问台 seedOf）
  const seedName = hasItems(category) && projIds.length <= 1
    ? (picked.find((x) => x.title && /\d{6}_/.test(x.suggest || ''))?.title || '') : '';
  // 「按建议分目录」：非事项卷、所选全是文件即可——建议目录由后端按所选项目逐件算（dest=@suggest；诉讼判边要看该案我方地位）
  const auto = !hasItems(category) && picked.length === rels.length && picked.every((x) => x.kind === 'file');
  state.collect = { rels, category, q: '', auto, org: '', dirsOpen: new Set(), recent: null, sugPids: projIds,
    seg: hasItems(category) && !hasRows ? 'new' : 'existing', sel: null,
    nm: { project: nmProj, name: seedName, cat: catOfSuggest(sugDests[0], category) } };
  const recent = recentDestination(groups);
  if (recent) {
    state.collect.recent = { project: recent.g.pid, dest: recent.row.dest, at: recent.at };
    state.collect.org = recent.g.pid; // 优先展示上次项目/目录，但不默认选中，归集仍须本次确认
    if (recent.row.parent) state.collect.dirsOpen.add(recent.row.parent);
    if (!projIds.length) state.collect.nm.project = recent.g.pid;
  }
  const g0 = projIds.length === 1 ? groups.find((x) => x.pid === projIds[0]) : null;
  if (g0 && sugDests.length === 1) {
    const row = g0.rows.find((r) => r.dest === sugDests[0]);
    if (row) {
      state.collect.sel = { project: g0.pid, pname: g0.pname, dest: row.dest, label: row.label };
      state.collect.org = g0.pid; // 文件名建议比历史去向更具体：预选并定位到该项目
      if (row.parent) state.collect.dirsOpen.add(row.parent);
    }
  } else if (g0 && auto && sugDests.length > 1 && !g0.itemMode) {
    state.collect.sel = { project: g0.pid, pname: g0.pname, dest: AUTO_DEST, label: '按建议分目录' };
    state.collect.org = g0.pid;
  }
  renderCollectModal(true);
}

/** 建议路径 01_合同审核/261109_xx/01_客户文件 → 事项类别（新建事项时预选；按分类走类别清单）。 */
function catOfSuggest(suggest, category) {
  const m = /^(\d{2}_[^/]+)\//.exec(String(suggest || ''));
  const cats = itemCatsOf(category);
  const hit = m && cats.find((x) => x === m[1].replace(/^\d{2}_/, ''));
  return hit || cats[0] || '';
}

/** 旧数据禁归集：中转站数据的分类与当前不一致（慢响应竞态残留）时先重新扫描（审计 A2）。返回 true＝已拦下。 */
function staleIntake() {
  if (state.intake?.cat === state.intakeCat) return false;
  toast('列表与当前分类不一致，正在重新扫描…');
  openIntake(state.intakeCat);
  return true;
}

/** 发起一次归集（一次请求＝一个批次，可整批撤销）；成功后重扫中转站并刷新看板计数。失败返回 null。 */
async function runCollect(btn, items, okText, okMs = 4000) {
  const r = await withBtn(btn, () => call('intake_collect', { category: state.intakeCat, items, by: 'lawyer' }), { keepOnOk: true });
  if (!r) return null;
  toast(okText(r), r.errors?.length ? 5200 : okMs);
  return r;
}
function collectedTarget(it) {
  const p = (state.data?.projects || []).find((x) => x.root === it.project_root || x.folder === it.project);
  if (!p) return null;
  const parts = String(it.dest || '').split('/');
  const rel = hasItems(p.category) && /^\d{2}_/.test(parts[0] || '') && /^\d{6}_/.test(parts[1] || '') ? parts.slice(0, 2).join('/') : '';
  return { p, rel };
}

async function afterCollect(result) {
  // 归集完成也是明确的「下一步」信号：首页给出目标项目/事项的一键入口。
  const grouped = new Map();
  for (const it of result?.items || []) {
    const target = collectedTarget(it);
    if (!target) continue;
    const { p, rel } = target;
    const key = `${p.id}|${rel}|${it.dest}`;
    const old = grouped.get(key);
    if (old) old.count++;
    else grouped.set(key, { pid: p.id, rel, kind: 'collect', dest: it.dest, count: 1 });
  }
  for (const x of [...grouped.values()].reverse()) rememberNext(x);
  await openIntake(state.intakeCat);
  refresh({ quiet: true, force: true });
}

/** 弹窗确认：既有＝按所选去向整批移动；新建＝先建事项再归集。 */
async function collectRun(btn) {
  const c = state.collect;
  if (!c) return;
  if (staleIntake()) return;
  let project = c.sel?.project;
  let dest = c.sel?.dest;
  if (c.seg === 'new') {
    const name = String(c.nm.name || '').trim();
    if (!c.nm.project || !name) return toast(c.category === 'counsel' ? '选顾问单位、填事项名' : '选项目、填事项名');
    const made = await withBtn(btn, () => call('counsel_item_add', { project: c.nm.project, category: c.nm.cat, name }), { keepOnOk: true });
    if (!made) return;
    project = c.nm.project;
    dest = `${made.rel}/01_客户文件`;
  } else if (!c.sel) return toast('先点选一个去向');
  const prefix = !!state.intake?.prefix;
  const items = c.rels.map((rel) => ({ rel, dest, date_prefix: prefix, project }));
  const r = await runCollect(btn, items, (x) => (x.errors?.length
    ? `已移动 ${x.moved} 项；${x.errors.length} 项留在中转站：${x.errors[0].error}`
    : `已移动 ${x.moved} 项（批次 ${x.batch}，可撤销）`));
  if (!r) return;
  state.collect = null;
  closeModal();
  await afterCollect(r);
}

/** 建议落点的短名：事项目录（261109_租赁合同审查）→ 事项名；否则取末级目录名去编号（07_法院文件/程序性文件 → 程序性文件）。 */
function sugLabel(suggest) {
  const parts = String(suggest || '').split('/').filter(Boolean);
  const item = parts.find((x) => /^\d{6}_/.test(x));
  const last = item || parts[parts.length - 1] || '';
  return last.replace(/^\d{6}_/, '').replace(/^\d{2}_/, '');
}

/** 已勾选里「有建议落点、且猜到了项目」的文件：一键按建议归集的对象。目录不算（整夹没有建议）。 */
function suggestedPicks(it, picked = pickedRels(it.sel, it.data.tree)) {
  const nodes = new Map(flatNodes(it.data.tree).map((x) => [x.rel, x]));
  return picked.map((r) => nodes.get(r)).filter((n) => n && n.kind === 'file' && n.suggest && n.project?.id);
}

/** 一键按建议归集：每个文件进各自的建议目录；没建议的留在中转站等「归集到…」。
 *  建议来自扫描快照：先静默重扫再用（0.4.37）——新建项目/事项后不重扫，旧建议永远指向不了新去向。 */
async function collectSuggested(btn) {
  let it = state.intake;
  if (it?.kind !== 'ok') return;
  if (staleIntake()) return;
  let picked = pickedRels(it.sel, it.data.tree);
  if (!picked.length) return toast('先勾选要归集的文件');
  await openIntake(state.intakeCat, { silent: true }); // 保留勾选，只更新数据；失败沿用旧数据
  it = state.intake;
  if (it?.kind !== 'ok') return;
  picked = picked.filter((rel) => it.sel[rel]); // 重扫后仍存在的所选条目
  const picks = suggestedPicks(it, picked);
  if (!picks.length) return toast('勾选的文件里没有带建议的，请用「归集到…」选去向');
  const rest = picked.length - picks.length;
  const items = picks.map((n) => ({ rel: n.rel, dest: n.suggest, date_prefix: !!it.prefix, project: n.project.id }));
  const tail = rest > 0 ? `；另 ${rest} 项没有建议，仍勾着，点「归集到…」选去向` : '';
  const r = await runCollect(btn, items, (x) => (x.errors?.length
    ? `移动 ${x.moved} 项，${x.errors.length} 项失败：${x.errors[0].error}`
    : `已按建议归集 ${x.moved} 项（批次 ${x.batch}，可撤销）${tail}`), 5200);
  if (r) await afterCollect(r);
}

/** 操作条：有建议时「按建议归集」是主按钮（傻瓜式一键），「归集到…」退为次按钮。picked＝已算好的勾选 rel 列表。 */
function collectButtons(it, picked) {
  const nSug = suggestedPicks(it, picked).length;
  return (nSug ? `<button class="btn primary xs" data-act="ic-auto" title="每个文件进各自的建议目录（悬停文件可看建议），一批可整批撤销">按建议归集 ${nSug} 件</button>` : '') +
    `<button class="btn ${nSug ? 'outline' : 'primary'} xs" data-act="ic-collect" ${picked.length ? '' : 'disabled'} title="弹窗里选一个去向，已选的统一归过去（常法卷＝某单位的某事项，可就地新建）">归集到…</button>`;
}

/** 拍平树；collapsed 里的目录跳过子树（渲染用，收集时永远传全量）。collapsed 是 Set，别传错位（传错不报错、只是导线全没）。 */
function flatNodes(nodes, collapsed = null, depth = 0, out = []) {
  for (const n of nodes) {
    out.push({ ...n, depth });
    if (n.kind === 'dir' && !(collapsed && collapsed.has(n.rel))) flatNodes(n.children, collapsed, depth + 1, out);
  }
  return out;
}

/** 祖先目录是否已勾选（勾目录 = 整夹移动，子项随夹走、单独勾选被忽略）。 */
/** 批次的去向文件夹：项目批次看 batch.root，公共批次（跨项目）取首个条目的 project_root；
 *  条目 dest（项目内相对路径）取公共前缀，有分歧就落回项目根。旧批次没记路径时返回空串（不显示按钮）。 */
function batchDir(b) {
  const root = b.root || (b.items || []).map((x) => x.project_root).find(Boolean);
  if (!root) return '';
  const dests = (b.items || []).map((x) => String(x.dest || '').split(/[\\/]+/)).filter((d) => d.length);
  const keep = [];
  if (dests.length) {
    const n = Math.min(...dests.map((d) => d.length));
    for (let i = 0; i < n; i++) {
      const seg = dests[0][i];
      if (!dests.every((d) => d[i] === seg)) break;
      keep.push(seg);
    }
  }
  return keep.length ? joinPath(root, keep.join('/')) : root.replace(/[\\/]+$/, '');
}

function coveredBy(sel, rel) {
  const parts = String(rel).split('/');
  for (let i = 1; i < parts.length; i++) {
    if (sel[parts.slice(0, i).join('/')]?.checked) return true;
  }
  return false;
}

/** 实际要归集的条目 rel 列表：勾选目录后夹内勾选忽略（与 collectIntake / collectSelected 同口径）。 */
function pickedRels(sel, tree) {
  const kinds = new Map(flatNodes(tree).map((n) => [n.rel, n.kind]));
  const picked = Object.entries(sel).filter(([, s]) => s.checked).map(([rel]) => rel)
    .filter((rel) => kinds.has(rel)); // 残留勾选（条目已被删/归集走）不再计入
  const dirs = picked.filter((rel) => kinds.get(rel) === 'dir');
  return picked.filter((rel) => !dirs.some((d) => rel !== d && rel.startsWith(`${d}/`)));
}

/** 勾选残留清理：把已被删除/归集走的条目（含子级）从勾选状态里去掉。 */
function dropSelRels(sel, rels) {
  for (const rel of rels) {
    for (const k of Object.keys(sel)) {
      if (k === rel || k.startsWith(`${rel}/`)) delete sel[k];
    }
  }
}

/** 解压结果一行话：新解压 / 沿用既有目录 / 失败；原压缩包去向（已移入 _回收站，或占用中留待重扫）附在句尾。
 *  archived 与 archived_err 都缺＝旧版 MCP（不会自动归档）：不提原包去向，避免误导。 */
function extractNote(a) {
  if (!a.ok) return a.error;
  const where = a.archived ? '原压缩包已移入 _回收站' : (a.archived_err ? '原压缩包暂留原位，下次扫描自动移入' : '');
  return a.reused ? `已解压过，沿用 ${a.to}${where ? `；${where}` : ''}` : `已解压到 ${a.to}（${a.files} 个文件）${where ? `；${where}` : ''}`;
}

/** 树导线缩进（每层一格，左缘发丝线）+ 折叠箭头（文件行留空位对齐）。 */
function treeIndent(depth, node, collapsed, act) {
  const line = '<span class="tl"></span>'.repeat(depth);
  if (node.kind !== 'dir') return `${line}<span class="chev off"></span>`;
  const open = !(collapsed && collapsed.has(node.rel));
  return `${line}<button class="chev" data-act="${act}" data-rel="${esc(node.rel)}" title="${open ? '折叠' : '展开'}">${open ? '▾' : '▸'}</button>`;
}

// ---------------------------------------------------------------- 公共文件中转站（按分类，独立于单个项目）

export async function openIntake(cat, { silent = false } = {}) {
  state.intakeCat = cat || state.intakeCat || 'litigation';
  // 请求代际 + 分类快照：慢响应回来时若用户已切分类/重新扫描，整包丢弃——
  // 此前任由旧响应落地，出现「标签是诉讼、列表是顾问数据」，勾选归集还会发往错误分类（审计 A2）
  const seq = (state.intakeSeq = (state.intakeSeq || 0) + 1);
  const cat0 = state.intakeCat;
  // 静默重扫（0.4.36）：保留勾选/折叠/日期前缀，不切 busy、不清弹窗草稿；失败留旧数据。
  // 用于「归集到…」打开前刷新去向（新建项目/事项立即可选）等后台更新场景。
  const prev = state.intake?.kind === 'ok' && state.intake.cat === cat0 ? state.intake : null;
  const quiet = silent && !!prev;
  if (!quiet) {
    state.intake = { kind: 'busy' };
    state.collect = null; // 重扫后旧弹窗草稿里的 rel 可能已失效
  }
  // 只在归集页可见时重绘：后台静默重扫不得顶替用户正在看的其他视图
  const showing = () => state.view === 'cat' && state.catTab === 'intake' && state.cat === cat0;
  if (!quiet && showing()) renderIntakeTab();
  try {
    const r = await call('intake_scan', { category: cat0 });
    if (seq !== state.intakeSeq || cat0 !== state.intakeCat) return; // 过期响应：不落地
    const sel = {};
    for (const n of flatNodes(r.tree)) {
      sel[n.rel] = quiet && prev.sel[n.rel] ? prev.sel[n.rel]
        : { checked: n.kind === 'file' && !n.dup && (!!n.suggest || !!n.project) };
    }
    state.intake = { kind: 'ok', data: r, cat: cat0, sel,
      prefix: quiet ? prev.prefix : false,
      collapsed: quiet ? new Set([...prev.collapsed].filter((rel) => sel[rel])) : new Set(),
      at: Date.now() };
  } catch (e) {
    if (seq !== state.intakeSeq || cat0 !== state.intakeCat) return;
    if (quiet) return; // 静默重扫失败：保留旧数据，不打扰当前操作
    state.intake = { kind: 'error', text: e.message };
  }
  if (seq === state.intakeSeq && cat0 === state.intakeCat && showing()) renderIntakeTab();
}

/** 归集快照后台静默刷新（0.4.37）：新建/编辑/删除项目、新建事项、进入归集页时调用。
 *  旧快照扫描时这些去向可能还不存在——列表的建议徽标、「按建议归集」、弹窗去向全都联系不到新建的项目/事项。
 *  只在快照已是该分类且落成 >2.5s 时触发（保留勾选/折叠/前缀，不打扰当前操作；静默失败留旧数据）。 */
export function pokeIntake(cat) {
  const it = state.intake;
  if (it?.kind !== 'ok' || it.cat !== (cat || state.intakeCat)) return;
  if (Date.now() - (it.at || 0) < 2500) return;
  openIntake(it.cat, { silent: true });
}

export function renderIntakeTab() {
  const it = state.intake;
  let body = '<div class="note" style="margin:8px 2px">新收材料放进该类公共中转站目录，这里勾选后点「归集到…」：弹窗里常法卷先选顾问单位再选事项、专项卷先选项目再选事项（都可就地新建）；其他分类按项目分组选目录；勾文件夹 = 整夹移动。压缩包自动解压后原包移入 _回收站；不要的条目勾选后「删除所选」，或点行末 ×。</div>';
  if (it?.kind === 'busy') body = `<section class="card blank"><div class="blank-text">${DOTS} 正在扫描中转站（自动解压、比对重复）…</div></section>`;
  else if (it?.kind === 'error') body = `<section class="card blank"><div class="blank-title">扫描失败</div><div class="err-text">${esc(it.text)}</div><div class="formbar"><button class="btn outline" data-act="ic-refresh">重试</button></div></section>`;
  else if (it?.kind === 'ok') {
    const r = it.data;
    // 行只管勾选：checkbox + 导线/折叠 + 名称 + 徽标 + 大小（建议的落点在 title 里，选中后进弹窗预选）
    const picked = pickedRels(it.sel, r.tree);
    const rows = flatNodes(r.tree, it.collapsed).map((n) => {
      const s = it.sel[n.rel] || {};
      const dim = coveredBy(it.sel, n.rel);
      const on = s.checked && !dim;
      const sugTitle = n.kind === 'file' && (n.project || n.suggest)
        ? `；建议：${esc(n.project ? `${n.project.name} → ${n.suggest}` : n.suggest)}` : '';
      return `<div class="frow2 ${n.kind}${on ? ' on' : ''}${dim ? ' dim' : ''}" data-act="ic-row" data-rel="${esc(n.rel)}" title="${esc(n.rel)}${sugTitle}${n.kind === 'file' ? '；点文件名预览、点行空白处勾选' : ''}">
      <input type="checkbox" data-act="ic-check" data-rel="${esc(n.rel)}" ${on ? 'checked' : ''} ${dim ? 'disabled' : ''} title="${n.kind === 'dir' ? '整个文件夹移动（保留内部层级）' : '归集此文件'}" />
      ${treeIndent(n.depth, n, it.collapsed, 'ic-chev')}
      <button type="button" class="fname${n.kind === 'file' ? ' pv' : ''}" ${n.kind === 'file' ? `data-act="pv" data-p="${esc(joinPath(r.staging_dir, n.rel))}" title="预览 ${esc(n.name)}"` : ''}>${n.kind === 'dir' ? '📁 ' : ''}${esc(n.name)}${n.kind === 'dir' ? `<span class="muted">（${n.count}）</span>` : ''}</button>
      ${n.dup ? '<span class="badge warn-badge" title="中转站内有相同内容，或此前已归集过">重复</span>' : ''}
      ${n.archive ? '<span class="badge" title="已自动解压">压缩包</span>' : ''}
      ${n.kind === 'file' && (n.project || n.suggest) ? `<span class="badge sug" title="建议：${esc(n.project ? `${n.project.name} → ${n.suggest || '（项目内目录待选）'}` : n.suggest)}">→ ${esc(n.suggest ? sugLabel(n.suggest) : n.project.name)}</span>` : ''}
      ${dim ? '<span class="muted" style="flex:none">随文件夹</span>' : ''}
      <span class="fsize">${n.kind === 'file' ? fmtSize(n.size) : ''}</span>
      <button class="icon-btn xs" data-act="ic-trash" data-rel="${esc(n.rel)}" title="移入中转站回收站">×</button>
    </div>`;
    }).join('');
    const tops = r.tree || [];
    const topOn = tops.filter((n) => it.sel[n.rel]?.checked).length;
    requestAnimationFrame(() => {
      const c = $('ic-all');
      if (c) c.indeterminate = topOn > 0 && topOn < tops.length;
    });
    const ext = (r.extracted || []).map((a) => `<div class="path ${a.ok ? '' : 'warn'}">${esc(a.rel)}：${esc(extractNote(a))}</div>`).join('');
    // 最近归集（0.4.26 批次行显示文件名；0.4.50 起文件名可点——直达目标项目/事项页，
    // 样式走内联：文件名链接不依赖 board.css 新类，避免与并行会话的样式改动相撞）
    const goLink = 'border:0;background:none;padding:0;color:inherit;font:inherit;text-align:left;cursor:pointer;text-decoration:underline;text-underline-position:under;text-decoration-color:color-mix(in oklch,currentColor 40%,transparent);max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap';
    const batches = (r.batches || []).slice(0, 5).map((b) => {
      const items = b.items || [];
      const names = items.map((i) => i.new_name || i.orig_name || i.rel);
      const links = items.slice(0, 3).map((i, idx) => `<button type="button" style="${goLink}" data-act="ib-go" data-batch="${esc(b.id)}" data-i="${idx}" title="打开这一件的目标项目/事项">${esc(i.new_name || i.orig_name || i.rel)}</button>`).join('<span class="muted">、</span>');
      const shown = links + (items.length > 3 ? `<span class="muted"> 等 ${items.length} 项</span>` : '');
      return `<div class="batch" title="${esc(names.join('\n'))}"><span class="muted">${esc(String(b.at || '').slice(5, 16).replace('T', ' '))}</span>
        <span class="b-files">${shown || '（空批次）'}</span>
        ${batchDir(b) ? `<button class="btn xs ghost" data-act="ic-open" data-batch="${esc(b.id)}" title="在资源管理器中打开这一批的去向文件夹">打开</button>` : ''}
        <button class="btn xs outline" data-act="ic-undo" data-batch="${esc(b.id)}" title="把这一批文件移回中转站、恢复原名">撤销</button></div>`;
    }).join('');
    // 两种主体：有待归集文件＝勾选树 + 吸底操作条；空＝居中的空状态（说明往哪放 + 路径 + 下一步按钮）
    const main = r.tree.length ? `
    <section class="card">
      <div class="card-title">待归集<span class="muted">勾选后归集；点文件名可先预览</span>
        <button class="btn xs ghost" data-act="ic-refresh" title="重新扫描中转站">刷新</button></div>
      ${ext}
      <div class="ft-head">
        <label class="chk"><input type="checkbox" id="ic-all" data-act="ic-all" ${topOn === tops.length ? 'checked' : ''} title="全选顶层条目（勾文件夹 = 整夹移动，保留内部层级）"/>全选</label>
        <span>已选 <b>${picked.length}</b> 项 · 共 ${r.counts.files} 文件${r.counts.dups ? ` · 重复 ${r.counts.dups}` : ''}</span>
      </div>
      <div class="ftree">${rows}</div>
      <div class="collect-bar">
        ${collectButtons(it, picked)}
        ${picked.length ? `<button class="btn xs ghost" data-act="ic-trash-sel" style="color:var(--destructive)" title="把勾选条目移入中转站 _回收站（可手动找回）">删除所选 ${picked.length} 项</button>` : ''}
        <label class="chk"><input type="checkbox" data-act="ic-prefix" ${it.prefix ? 'checked' : ''}/>文件名加日期前缀</label>
        <span class="spacer"></span>
        <button class="btn xs ghost" data-act="copy-text" data-text="${esc(r.staging_dir)}" title="${esc(r.staging_dir)}">复制中转站路径</button>
        <button class="btn xs ghost" data-act="pv-reveal" data-p="${esc(r.staging_dir)}" title="在资源管理器中打开中转站">打开中转站</button>
      </div>
      <div class="note" style="margin-top:10px">归集是<b>移动</b>文件，每批都可撤销。带「→」标记的已有建议去向，可「按建议归集」一键归位；其余用「归集到…」选去向。</div>
    </section>` : `
    <section class="card blank">
      ${ext}
      <span class="blank-icon">${ICON.inbox}</span>
      <div class="blank-title">中转站是空的</div>
      <div class="blank-text">把这一类新收到的材料放进下面这个文件夹，回到这里点「刷新」，就能勾选并归集到具体项目。</div>
      <span class="path">${esc(r.staging_dir)}</span>
      <div class="formbar">
        <button class="btn outline" data-act="copy-text" data-text="${esc(r.staging_dir)}">复制文件夹路径</button>
        <button class="btn outline" data-act="pv-reveal" data-p="${esc(r.staging_dir)}" title="在资源管理器中打开中转站">打开中转站</button>
        <button class="btn ghost" data-act="ic-refresh">刷新</button>
      </div>
    </section>`;
    body = `
    <div class="sub staging">
      ${main}
      ${batches ? `<section class="card batches"><div class="card-title">最近归集<span class="muted">点文件名直达去向；撤销＝整批移回中转站</span></div>${batches}</section>` : ''}
    </div>`;
  }
  // 勾选/折叠只改状态不整页跳转：重绘前记住文件树滚动位置，绘后还原（0.4.36 修复「勾一个文件就跳回列表首行」）
  const view = $('view');
  const treeTop = view?.querySelector('.ftree')?.scrollTop || 0;
  setHtml(view, `
    ${catHead()}
    ${body}`);
  if (treeTop) { const t = view.querySelector('.ftree'); if (t) t.scrollTop = treeTop; }
}

on({
  'ic-refresh': () => openIntake(),
  'ic-collect': (el) => withBtn(el, () => openCollectDialog()),
  'ic-auto': (el) => collectSuggested(el),
  // 归集去向弹窗：选行 / 两步式选单位 / 切既有-新建 / 确认（移动逻辑在 collectRun）
  'cd-row': (el) => {
    const c = state.collect;
    if (!c) return;
    c.sel = c.sel && c.sel.project === el.dataset.p && c.sel.dest === el.dataset.dest ? null
      : { project: el.dataset.p, pname: el.dataset.pname, dest: el.dataset.dest, label: el.dataset.label };
    renderCollectModal(false, true);
  },
  // 常法两步式（0.4.26）：第一步点单位 → 进该单位事项；返回时清搜索与已选
  'cd-org': (el) => {
    const c = state.collect;
    if (!c) return;
    c.org = el.dataset.p;
    c.q = '';
    c.sel = null;
    renderCollectModal();
  },
  'cd-back-org': () => {
    const c = state.collect;
    if (!c) return;
    c.org = '';
    c.q = '';
    c.sel = null;
    renderCollectModal();
  },
  'cd-dir-toggle': (el) => {
    const c = state.collect;
    if (!c) return;
    const dir = el.dataset.dir;
    if (c.dirsOpen.has(dir)) c.dirsOpen.delete(dir); else c.dirsOpen.add(dir);
    renderCollectModal(false, true);
  },
  'cd-seg': (el) => {
    const c = state.collect;
    if (!c || c.seg === el.dataset.v) return;
    c.seg = el.dataset.v;
    // 两种模式第一步同为选单位/项目：切换时带着已选（事项卷弹窗与顾问台同构，0.4.45 起含专项）
    if (hasItems(c.category)) {
      if (c.seg === 'new') {
        if (c.org) c.nm.project = c.org;
        else if (c.nm.project) c.org = c.nm.project;
      } else {
        c.org = c.nm.project || '';
        if (!c.org) c.nm.project = (state.intake.data.projects || [])[0]?.id || '';
      }
    }
    if (c.seg === 'existing') c.q = '';
    renderCollectModal();
  },
  'cd-run': (el) => collectRun(el),
  // 文件预览（只读）：点文件名开弹窗；「打开所在文件夹」经 helper 调 explorer /select（成果卡也用它定位）
  pv: (el) => openPreview(el.dataset.p || ''),
  'pv-reveal': (el) => reveal(el.dataset.p || ''),
  // 批次行「打开」：开这一批的去向文件夹（dest 公共前缀；旧批次没记 root 时提示到项目页）
  'ic-open': (el) => {
    const b = (state.intake?.data?.batches || []).find((x) => x.id === el.dataset.batch);
    const dir = b && batchDir(b);
    if (!dir) return toast('这一批没记录去向路径（旧批次）——到项目页点「打开文件夹」');
    return reveal(dir, { what: '去向文件夹', okMsg: '已打开去向文件夹' });
  },
  // 批次里点文件名 → 直达目标项目/事项页（0.4.50 用户提出：归集完能快捷打开，撤销区不只是后悔药）
  'ib-go': (el) => {
    const b = (state.intake?.data?.batches || []).find((x) => x.id === el.dataset.batch);
    const item = b?.items?.[Number(el.dataset.i)];
    if (!item) return;
    const t = collectedTarget(item);
    if (!t) return toast('找不到目标项目（可能已删除）——用「打开」看去向文件夹');
    if (t.rel) go('item', { pid: t.p.id, rel: t.rel });
    else go('proj', { pid: t.p.id });
  },
  // 零事项项目的二级页 → 跳「新建事项」并预选该项目（0.4.50 空态引导）
  'cd-goto-new': (el) => {
    const c = state.collect;
    if (!c) return;
    c.seg = 'new';
    if (el.dataset.p) c.nm.project = el.dataset.p;
    renderCollectModal();
  },
  'ic-row': (el, ev) => {
    if (ev.target.closest('input, select, button')) return;
    const it = state.intake;
    const s = it?.kind === 'ok' ? it.sel[el.dataset.rel] : null;
    if (!s || coveredBy(it.sel, el.dataset.rel)) return;
    s.checked = !s.checked;
    renderIntakeTab();
  },
  'ic-chev': (el) => {
    const it = state.intake;
    if (it?.kind !== 'ok') return;
    const c = it.collapsed || (it.collapsed = new Set());
    const rel = el.dataset.rel;
    if (c.has(rel)) c.delete(rel); else c.add(rel);
    renderIntakeTab();
  },
  'ic-trash': async (el) => {
    if (state.intake?.kind !== 'ok') return;
    try {
      const r = await call('intake_trash', { category: state.intakeCat, rels: [el.dataset.rel] });
      if (r.moved.length) dropSelRels(state.intake.sel, r.moved);
      toast(r.moved.length ? '已移入回收站（中转站 _回收站，可手动找回）' : `失败：${r.errors?.[0]?.error || '未知'}`, 4000);
    } catch (e) { toastErr(e); }
    openIntake();
  },
  // 批量删除（2026-11-18 用户提出）：勾选后「删除所选」→ 确认弹窗 → 整批移入中转站 _回收站
  'ic-trash-sel': () => {
    const it = state.intake;
    if (it?.kind !== 'ok') return;
    const rels = pickedRels(it.sel, it.data.tree);
    if (!rels.length) return toast('先勾选要删除的条目');
    const names = rels.map((rel) => rel.split('/').pop());
    const shown = names.join('、');
    openModal(`
      <div class="modal-head"><b style="color:var(--destructive)">删除所选 ${rels.length} 项</b><button class="icon-btn" data-act="modal-close" title="关闭">✕</button></div>
      <div class="modal-body">
        <div class="alert risk-high">
          <div class="alert-title">移入中转站回收站（可找回）</div>
          <div class="path" title="${esc(shown)}">${esc(shown.length > 220 ? `${shown.slice(0, 220)}…` : shown)}</div>
          <div style="margin-top:6px">勾文件夹 = 整夹移入；文件仍在中转站目录 <code>_回收站</code> 下，可在资源管理器手动找回。</div>
        </div>
      </div>
      <div class="modal-foot">
        <button class="btn danger" style="box-shadow:inset 0 0 0 1px color-mix(in oklch,var(--destructive) 45%,transparent)" data-act="ic-trash-run">确认删除（移入回收站）</button>
        <button class="btn ghost" data-act="modal-close">取消</button>
      </div>`, { width: 560 });
  },
  'ic-trash-run': (el) => withBtn(el, async () => {
    const it = state.intake;
    const rels = it?.kind === 'ok' ? pickedRels(it.sel, it.data.tree) : [];
    if (!rels.length) { closeModal(); return; }
    const r = await call('intake_trash', { category: state.intakeCat, rels });
    closeModal();
    if (it?.kind === 'ok') dropSelRels(it.sel, r.moved.length ? r.moved : rels);
    toast(`已删除 ${r.moved.length} 项：移入中转站 _回收站，可手动找回${r.errors?.length ? `；失败 ${r.errors.length} 项` : ''}`, 4000);
    openIntake();
  }),
  'ic-undo': async (el) => {
    const batch = (state.intake?.data?.batches || []).find((b) => b.id === el.dataset.batch);
    try {
      const r = await call('intake_undo', { category: state.intakeCat, batch: el.dataset.batch });
      // 撤销后目标可能已不存在（尤其「新建事项并归集」），同步撤掉首页的归集推荐。
      for (const it of batch?.items || []) {
        const target = collectedTarget(it);
        if (target) consumeNext(target.p.id, target.rel, 'collect');
      }
      toast(`已撤销批次 ${r.batch}：移回 ${r.restored} 项`, 4000);
    } catch (e) { toastErr(e); }
    openIntake();
    refresh({ quiet: true, force: true });
  },
});

// 勾选类控件走 change 通道；三者都要求中转站数据已就绪
const whenReady = (fn) => (el) => { const it = state.intake; if (it?.kind === 'ok') fn(it, el); };
onChange({
  // 弹窗里的「加日期」与操作条上的是同一个开关
  'cd-prefix': (el) => { if (state.intake) state.intake.prefix = el.checked; },
  'ic-prefix': whenReady((it, el) => { it.prefix = el.checked; }),
  // 全选 = 勾所有顶层条目（文件夹整夹走，保留层级）；取消 = 清空全部勾选
  'ic-all': whenReady((it, el) => {
    if (el.checked) for (const n of it.data.tree || []) (it.sel[n.rel] ||= { checked: false }).checked = true;
    else for (const s of Object.values(it.sel)) s.checked = false;
    renderIntakeTab();
  }),
  'ic-check': whenReady((it, el) => {
    (it.sel[el.dataset.rel] ||= { checked: false }).checked = el.checked;
    renderIntakeTab();
  }),
});
