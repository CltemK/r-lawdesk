// 项目类专注弹窗：新建项目 / 编辑 / 删除（移入回收站）/ 程序（诉讼）/ 新建事项（常法）。

// ---------------------------------------------------------------- 常法事项 / 程序（专注弹窗）

import {
  $, CAT_LABEL, CAT_ORDER, CAUSE_LABEL, IN_DRAWER, NAME_LABEL, PROC_KINDS, PROC_STAGES, ROLES, call, catKey, esc, rolesFor,
  findProject, loadList, on, onChange, rememberNext, saveList, seg, splitNames, stageHints, state, toast, withBtn,
} from './core.js';
import { closeModal, modalHead, openModal, setModalBody } from './modal.js';
import { refresh } from './nav.js';
import { pokeIntake } from './intake.js'; // 与 intake.js 的循环引用安全：双方都只在运行期调用对方导出
import { renderProjectList } from './projects.js';

/** 「当前程序阶段」选项：全部阶段并集＋用户历史值；当前值不在其中（旧自由文本）也列为选项防丢。
 *  0.4.48 起从 datalist 改为 select——Chromium 156 把 datalist 指示器画进 UA shadow DOM，
 *  ::-webkit-calendar-picker-indicator 够不到、原生黑三角藏不掉（用户截图点名「丑」）。 */
const stageOpts = (v) => [...new Set([...stageHints(), ...(v && !stageHints().includes(v) ? [v] : [])])]
  .map((s) => `<option value="${esc(s)}" ${s === v ? 'selected' : ''}>${esc(s)}</option>`).join('');

// 事项类别按项目分类走不同清单（0.4.45 专项卷同构）：类别＝业务目录（与 presets.mjs item_categories 对应）；
// hasItems 在 core.js（依赖图的叶子），这里只管类别清单。
// 2026-11-25 起类型可增删改：以看板数据 config.item_types 为准，取不到时回落默认清单。
export const ITEM_CATS_BY = {
  counsel: ['合同审核', '制度审核', '日常咨询', '专项意见', '律师函'],
  special: ['研究与分析', '文书与交付'],
};
export const itemCatsOf = (category) => {
  const live = state.data?.config?.item_types?.[category];
  return live?.length ? live.map((t) => t.label) : ITEM_CATS_BY[category] || [];
};
/** 新建事项弹窗里各类卷的示例事项名。 */
const ITEM_NAME_HINT = { counsel: '如：租赁合同审查', special: '如：标的公司法律尽调' };
/** 类别 → 事项目录落点说明（弹窗注释）。 */
const ITEM_CAT_NOTE = {
  counsel: '落在所选类型对应的业务目录下（类型可在「设置 · 事项类型」增删改）',
  special: '落在所选类型对应的业务目录下（类型可在「设置 · 事项类型」增删改）',
};

function openItemModal(id) {
  const p = findProject(id);
  if (!p) return;
  const cats = itemCatsOf(p.category);
  openModal(`
    ${modalHead(`新建事项 · ${esc(p.name)}`)}
    <div class="modal-body">
      <div class="form">
        <div><label>事项类别<span class="req">*</span></label><select id="item-cat">${cats.map((c) => `<option>${c}</option>`).join('')}</select></div>
        <div><label>事项名<span class="req">*</span></label><input id="item-name" placeholder="${ITEM_NAME_HINT[p.category] || ''}" /></div>
      </div>
      <div class="note" style="margin-top:8px">建 <code>YYMMDD_事项名</code>（内含 01_客户文件 / 02_律师工作 / 90_转换件），${ITEM_CAT_NOTE[p.category] || ''}。</div>
    </div>
    <div class="modal-foot">
      <button class="btn primary" data-act="item-create" data-id="${esc(p.id)}">新建事项</button>
      <button class="btn ghost" data-act="modal-close">取消</button>
    </div>`);
}

/** 程序弹窗（2026-11-25 重做）：当前程序（程序·阶段·该阶段我方地位·案号·机构）＋ 历经阶段（可补录/改/删）。
 *  改了程序或阶段保存，原阶段连同当时的地位/案号/机构自动进历经阶段。 */
function openProcModal(id) {
  const p = findProject(id);
  if (!p) return;
  if (!state.proc || state.proc.pid !== p.id) {
    state.proc = {
      pid: p.id, kind: p.procedure_kind || '诉讼', stage: p.stage && p.stage !== 'unknown' ? p.stage : '',
      role: p.role && p.role !== 'unknown' ? p.role : '', case_number: p.case_number || '', court: p.court || '',
      hist: (p.procedure_history_detail || []).map((h) => ({ ...h })), histDirty: false,
    };
  }
  renderProcModal();
}

const optList = (list, v, empty = '（未定）') => [...new Set([...list, ...(v && !list.includes(v) ? [v] : [])])]
  .map((x) => `<option value="${esc(x)}" ${x === v ? 'selected' : ''}>${esc(x)}</option>`).join('') + `<option value="" ${!v ? 'selected' : ''}>${empty}</option>`;

/** 历经阶段编辑行（程序弹窗与新建表单共用）：pfx 区分两处的 data-act。 */
export function histEditor(hist, pfx) {
  const rows = hist.map((h, i) => {
    const kinds = [...new Set([...PROC_KINDS, ...(h.kind && !PROC_KINDS.includes(h.kind) ? [h.kind] : [])])];
    return `<div class="hist-row" data-i="${i}">
      <select data-act="${pfx}-h" data-i="${i}" data-f="kind">${kinds.map((k) => `<option ${k === h.kind ? 'selected' : ''}>${esc(k)}</option>`).join('')}</select>
      <select data-act="${pfx}-h" data-i="${i}" data-f="stage">${optList(PROC_STAGES[h.kind] || [], h.stage)}</select>
      <select data-act="${pfx}-h" data-i="${i}" data-f="role" title="该阶段我方地位">${optList(rolesFor(h.kind, h.stage), h.role, '（地位未定）')}</select>
      <input data-act="${pfx}-h" data-i="${i}" data-f="case_number" value="${esc(h.case_number || '')}" placeholder="该阶段案号" />
      <button class="icon-btn xs" data-act="${pfx}-hdel" data-i="${i}" title="删除这一阶段">✕</button>
    </div>`;
  }).join('');
  return `<div class="hist-edit">${rows || '<div class="note">还没有历经阶段。接手时已过一审的，在这里补录一审的我方地位与案号。</div>'}
    <button class="btn xs ghost" data-act="${pfx}-hadd">＋ 补录既往阶段</button></div>`;
}

function renderProcModal() {
  const c = state.proc;
  const p = findProject(c?.pid);
  if (!c || !p) { closeModal(); return; }
  const kinds = [...new Set([...PROC_KINDS, ...(c.kind && !PROC_KINDS.includes(c.kind) ? [c.kind] : [])])];
  const axis = c.hist.length
    ? `<div class="proc-line">${c.hist.map((h) => `<span class="proc-step" title="${esc([h.case_number, h.court].filter(Boolean).join(' · ') || '历经阶段')}">${esc(`${[h.kind, h.stage].filter(Boolean).join('·')}${h.role ? `（${h.role}）` : ''}`)}</span>`).join('<span class="proc-arrow">→</span>')}<span class="proc-arrow">→</span><span class="proc-step cur">${esc([c.kind, c.stage].filter(Boolean).join('·') || '当前')}${c.role ? `（${esc(c.role)}）` : ''}</span></div>`
    : '';
  openModal(`
    ${modalHead(`程序 · ${esc(p.name)}`)}
    <div class="modal-body">
      ${axis}
      <div class="dl-form-title">当前阶段</div>
      <div class="form" style="grid-template-columns:1fr 1fr 1fr">
        <div><label>程序</label>
          <select id="pm-kind" data-act="pm-kind">${kinds.map((k) => `<option value="${esc(k)}" ${c.kind === k ? 'selected' : ''}>${esc(k)}</option>`).join('')}</select></div>
        <div><label>阶段</label>
          <select id="pm-stage-sel" data-act="pm-stage">${optList(PROC_STAGES[c.kind] || [], c.stage)}</select></div>
        <div><label>本阶段我方地位</label>
          <select id="pm-role" data-act="pm-role">${optList(rolesFor(c.kind, c.stage), c.role)}</select></div>
        <div><label>本阶段案号</label><input id="pm-case" data-act="pm-text" data-f="case_number" value="${esc(c.case_number)}" /></div>
        <div style="grid-column:span 2"><label>受理机构</label><input id="pm-court" data-act="pm-text" data-f="court" value="${esc(c.court)}" placeholder="法院 / 仲裁机构 / 劳动仲裁委" /></div>
      </div>
      <div class="note" style="margin-top:6px">推进阶段（如一审→二审）时：先选新阶段，再改本阶段地位与案号——保存后原阶段连同当时的地位、案号、机构自动进入「历经阶段」。</div>
      <div class="dl-form-title" style="margin-top:12px">历经阶段<span class="muted">按时间先后；可补录、修改、删除</span></div>
      ${histEditor(c.hist, 'pm')}
    </div>
    <div class="modal-foot">
      <button class="btn primary" data-act="pm-save" data-id="${esc(p.id)}">保存</button>
      <button class="btn ghost" data-act="modal-close">取消</button>
    </div>`, { width: 680 });
}

/** 编辑项目（台账字段，专注弹窗，0.4.26 起字段按分类与新建表单一致）：
 *  诉讼＝地位/阶段/对方/案由/机构/案号；顾问·专项＝事项/相对方；其他＝事项。
 *  目录名/分类仍不在其中（改目录会断会话与工作区链接）。 */
function openEditModal(id) {
  const p = findProject(id);
  if (!p) return;
  const cat = catKey(p.category);
  const isLit = cat === 'litigation';
  openModal(`
    ${modalHead(`编辑 · ${esc(p.name)}（${esc(p.category_label || '')}）`)}
    <div class="modal-body">
      <div class="form">
        <div class="full"><label>显示名称</label><input id="e-name" value="${esc(p.name)}" /></div>
        <div class="full"><label>客户 / 委托人</label><input id="e-client" value="${esc(p.client || '')}" /></div>
        ${isLit ? `
        <div><label>我方地位</label><select id="e-role"><option value="">（未定）</option>${ROLES.map((r) => `<option ${p.role === r ? 'selected' : ''}>${r}</option>`).join('')}</select></div>
        <div><label>当前程序阶段</label><select id="e-stage"><option value="">（未定）</option>${stageOpts(p.stage && p.stage !== 'unknown' ? p.stage : '')}</select></div>
        <div class="full"><label>对方当事人（逗号/顿号分隔）</label><input id="e-opponents" value="${esc((p.opponents || []).join('、'))}" /></div>` : `
        <div class="full"><label>${cat !== 'other' ? `相对方 / 交易对方（可空）` : '相对方（可空）'}</label><input id="e-opponents" value="${esc((p.opponents || []).join('、'))}" /></div>`}
        <div class="full"><label>${CAUSE_LABEL[cat]}</label><input id="e-cause" value="${esc(p.cause || '')}" /></div>
        ${isLit ? `
        <div><label>受理机构</label><input id="e-court" value="${esc(p.court || '')}" placeholder="法院 / 仲裁机构 / 劳动仲裁委" /></div>
        <div><label>案号</label><input id="e-case_number" value="${esc(p.case_number || '')}" /></div>` : ''}
        <div><label>承办律师</label><input id="e-lead_lawyer" value="${esc(p.lead_lawyer || '')}" /></div>
        <div class="full"><label>备注</label><textarea id="e-notes">${esc(p.notes || '')}</textarea></div>
      </div>
      <div class="note" style="margin-top:8px">目录名与分类不在编辑范围（改目录会断开该案的 ZCode 会话与工作区链接）；改程序阶段会把原组合自动记入既往。</div>
    </div>
    <div class="modal-foot">
      <button class="btn primary" data-act="edit-save" data-id="${esc(p.id)}">保存</button>
      <button class="btn ghost" data-act="modal-close">取消</button>
    </div>`, { width: 700 });
}

/** 删除项目（专注确认弹窗）：整卷移入 99_回收站，可恢复；运行中的项目服务端会拒绝。 */
function openDelModal(id) {
  const p = findProject(id);
  if (!p) return;
  openModal(`
    <div class="modal-head"><b style="color:var(--destructive)">删除项目 · ${esc(p.name)}</b><button class="icon-btn" data-act="modal-close" title="关闭">✕</button></div>
    <div class="modal-body">
      <div class="alert risk-high">
        <div class="alert-title">整卷移入回收站</div>
        <div class="path">${esc(p.root)}</div>
        <div style="margin-top:6px">案卷全部文件（含期限、中转站状态）将一起移走；该案在 ZCode 里的历史会话不受影响，但侧栏/面板不再显示此项目。运行中的项目会被拒绝删除。</div>
      </div>
      <div class="note" style="margin-top:8px">可恢复：到 <code>案件库\\99_回收站</code> 找到带时间戳的整卷，移回原目录并去掉时间戳前缀即可。</div>
    </div>
    <div class="modal-foot">
      <button class="btn danger" style="box-shadow:inset 0 0 0 1px color-mix(in oklch,var(--destructive) 45%,transparent)" data-act="del-confirm" data-id="${esc(p.id)}">确认删除（移入回收站）</button>
      <button class="btn ghost" data-act="modal-close">取消</button>
    </div>`, { width: 560 });
}

// ---------------------------------------------------------------- 新建项目

const NAME_HINT = {
  litigation: '事项简称，如：某某贸易诉我方买卖合同纠纷',
  counsel: '可不填（常法卷按「客户_常法_年度」命名）',
  special: '事项简称，如：股权收购尽调',
  other: '如：所务杂项',
};

/** 与服务端 caseFolderName 同规则：客户简称_类型_事项简称_年度（常法：客户简称_常法_年度）。 */
function clientShort(name) {
  const s = String(name || '').replace(/[\\/:*?"<>|\s]+/g, '');
  const out = s.replace(/(股份有限公司|有限责任公司|有限公司|股份公司|集团公司|集团|公司)$/u, '');
  return out.length >= 2 ? out : s; // 与服务端同：去后缀后只剩一个字就保留原名
}
function folderPreview(f) {
  const cat = f.category || 'litigation';
  const n = String(f.name || '').replace(/[\\/:*?"<>|]+/g, ' ').trim();
  if (n && n.includes('_')) return n;
  const year = f.year || String(new Date().getFullYear());
  const c = f.client ? clientShort(f.client) : '';
  const parts = cat === 'counsel' ? [c || n, NAME_LABEL[cat], year] : [c, NAME_LABEL[cat], n, year];
  return parts.filter(Boolean).join('_').replace(/\s+/g, '');
}

export function renderCreate() {
  const f = state.form;
  const cat = f.category || 'litigation';
  const isLit = cat === 'litigation';
  if (state.created) {
    const p = state.created.project;
    setModalBody(`${modalHead(`<span class="status-dot" data-kind="ok" style="margin-right:6px"></span>已新建${esc(p.category_label)}项目`)}
      <div class="modal-body">
        <div class="title-lg">${esc(p.name)}</div>
        <div class="kv"><span>案卷</span><code>${esc(p.root)}</code></div>
        <div class="kv"><span>中转站</span><code>${esc(state.created.staging_dir)}</code></div>
        <div class="note" style="margin-top:6px">新收材料放进上面的中转站，再到看板「${esc(p.category_label)}」分类下的「文件归集」一键归位。${p.category === 'counsel' ? '常法卷的具体事项在项目上点「新建事项」。' : p.category === 'special' ? '专项卷的具体事项在项目上点「新建事项」。' : '案件进入什么程序后，在项目卡「程序」里设置与推进。'}</div>
      </div>
      <div class="modal-foot">
        ${IN_DRAWER ? `<button class="btn primary" data-act="sess-new" data-id="${esc(p.id)}" data-root="${esc(p.root)}">在此案件开新会话</button>` : `<button class="btn primary" data-act="ask" data-id="${esc(p.id)}">在对话中继续</button>`}
        <button class="btn outline" data-act="copy-text" data-text="${esc(state.created.staging_dir)}">复制中转站路径</button>
        <button class="btn ghost" data-act="create-again">再建一个</button>
      </div>`);
    return;
  }
  openModal(`
    ${modalHead('新建项目')}
    <div class="modal-body">
      <div class="form">
        <div class="full"><label>分类</label>${seg(CAT_ORDER.map((k) => [k, CAT_LABEL[k]]), cat, 'f-cat', 'fill')}</div>
        <div class="full"><label>客户 / 委托人${cat !== 'other' ? '<span class="req">*</span>' : ''}</label><input id="f-client" value="${esc(f.client || '')}" placeholder="如：某某科技有限公司" /></div>
        <div class="full"><label>${cat === 'counsel' ? '项目名称' : '事项简称'}${cat === 'counsel' ? '' : '<span class="req">*</span>'}</label><input id="f-name" value="${esc(f.name || '')}" placeholder="${NAME_HINT[cat]}" /></div>
        ${isLit ? `
        <div><label>我方地位</label><select id="f-role"><option value="">（未定）</option>${ROLES.map((r) => `<option ${f.role === r ? 'selected' : ''}>${r}</option>`).join('')}</select></div>
        <div><label>当前程序阶段</label><select id="f-stage"><option value="">（未定）</option>${stageOpts(f.stage)}</select></div>
        <div class="full"><label>对方当事人（逗号/顿号分隔）</label><input id="f-opponents" value="${esc(f.opponents || '')}" /></div>
        <div><label>案由</label><input id="f-cause" value="${esc(f.cause || '')}" placeholder="如：买卖合同纠纷" /></div>
        <div><label>受理机构</label><input id="f-court" value="${esc(f.court || '')}" placeholder="法院 / 仲裁机构 / 劳动仲裁委" /></div>
        <div><label>案号</label><input id="f-case_number" value="${esc(f.case_number || '')}" /></div>
        <div class="full"><label>历经阶段（可空：接手时已过一审的，补录一审我方地位与案号）</label>${histEditor(f.hist || [], 'fh')}</div>` : `
        <div class="full"><label>${CAUSE_LABEL[cat]}</label><input id="f-cause" value="${esc(f.cause || '')}" placeholder="${cat === 'counsel' ? '如：常年法律顾问（合同审查、日常咨询、培训）' : cat === 'special' ? '如：股权收购法律尽调' : ''}" /></div>
        ${cat !== 'other' ? `<div class="full"><label>相对方 / 交易对方（可空）</label><input id="f-opponents" value="${esc(f.opponents || '')}" /></div>` : ''}`}
        <div><label>承办律师</label><input id="f-lead_lawyer" value="${esc(f.lead_lawyer ?? state.data?.config?.default_lawyer ?? '')}" /></div>
        <div><label>年度</label><input id="f-year" value="${esc(f.year || '')}" placeholder="${new Date().getFullYear()}（跨年写 2024_2026）" /></div>
        <div class="full"><label>案卷目录名（按命名规范自动生成，可改）</label><input id="f-folder_name" value="${esc(f.folder_name || '')}" placeholder="${esc(folderPreview(f))}" /></div>
        <div class="full"><label>备注</label><textarea id="f-notes">${esc(f.notes || '')}</textarea></div>
      </div>
    </div>
    <div class="modal-foot">
      <button class="btn primary" data-act="create">新建项目</button>
      <span class="note">${cat === 'other' ? '「其他」只做区分，建几个通用目录' : '目录按 lawdesk-casebench 协议（NN_名称）建；程序不必现在选，案件推进时在项目卡「程序」里维护'}</span>
    </div>`, { width: 720 });
  for (const k of ['f-name', 'f-client', 'f-year']) {
    $(k)?.addEventListener('input', () => { readForm(); const fe = $('f-folder_name'); if (fe) fe.placeholder = folderPreview(state.form); });
  }
}

function readForm() {
  const f = state.form;
  for (const k of ['name', 'client', 'role', 'stage', 'opponents', 'cause', 'court', 'case_number', 'lead_lawyer', 'notes', 'year', 'folder_name']) {
    const el = $(`f-${k}`);
    if (el) f[k] = el.value.trim();
  }
  return f;
}

async function doCreate(btn) {
  const f = readForm();
  const cat = f.category || 'litigation';
  if (!f.name && cat !== 'counsel') return toast('请填写事项简称');
  if (!f.client && cat !== 'other') return toast('请填写客户');
  await withBtn(btn, async () => {
    const args = { ...f, category: cat, opponents: splitNames(f.opponents) };
    delete args.proc; // 兼容旧缓存状态
    delete args.hist;
    if (cat === 'litigation' && f.hist?.length) args.procedure_history = f.hist.filter((h) => h.kind || h.stage);
    for (const k of Object.keys(args)) if (args[k] === '') delete args[k];
    if (f.stage) saveList('lawdesk.stages', [...loadList('lawdesk.stages'), f.stage]);
    state.created = await call('project_create', args);
    rememberNext({ pid: state.created.project.id, kind: 'create' });
    state.form = { category: cat };
    renderCreate();
    pokeIntake(cat); // 归集快照静默刷新（0.4.37）：新建项目立即进「归集到…」去向列表
    refresh({ quiet: true, force: true });
  });
}

on({
  'item-new': (el) => openItemModal(el.dataset.id),
  'item-create': (el) => {
    const name = $('item-name')?.value.trim();
    if (!name) return toast('请填写事项名');
    const cat = findProject(el.dataset.id)?.category; // 归集快照按该项目分类刷新
    return withBtn(el, async () => {
      const r = await call('counsel_item_add', { project: el.dataset.id, category: $('item-cat').value, name });
      rememberNext({ pid: el.dataset.id, rel: r.rel, kind: 'item' });
      state.ws = null; // 下次进入项目/事项时立即看到新事项
      pokeIntake(cat); // 归集去向里立即可选新事项（0.4.37）
      toast(`已新建 ${r.rel}`, 3500);
      closeModal();
      refresh({ quiet: true, force: true });
    });
  },
  'proc-open': (el) => openProcModal(el.dataset.id),
  // 「⋯」菜单里的编辑 / 删除：先收菜单再开弹窗
  edit: (el) => { state.menu = null; renderProjectList(); openEditModal(el.dataset.id); },
  del: (el) => { state.menu = null; renderProjectList(); openDelModal(el.dataset.id); },
  'edit-save': (el) => {
    const p = findProject(el.dataset.id);
    if (!p) return;
    const read = (id) => ($(id)?.value ?? '').trim();
    const args = { project: p.id, opponents: splitNames(read('e-opponents')) };
    // 只带表单里实际渲染的字段（0.4.26 编辑字段按分类对齐新建：诉讼有地位/阶段/机构/案号，其余没有）
    for (const k of ['name', 'client', 'role', 'stage', 'cause', 'court', 'case_number', 'lead_lawyer', 'notes']) {
      if ($(`e-${k}`)) args[k] = read(`e-${k}`);
    }
    return withBtn(el, async () => {
      const r = await call('project_update', args);
      pokeIntake(p.category); // 改名/改对方会影响归集去向显示与文件名建议，静默刷新快照
      toast(`已保存：${r.changed.join('、') || '（无变化）'}`);
      closeModal();
      refresh({ quiet: true, force: true });
    });
  },
  'del-confirm': (el) => withBtn(el, async () => {
    const cat = findProject(el.dataset.id)?.category; // 删除后再查就没了，先取分类
    const r = await call('project_delete', { project: el.dataset.id, confirm: true });
    closeModal();
    pokeIntake(cat); // 去向列表里去掉已删项目（0.4.37）
    toast(`已删除「${r.project}」（回收站可恢复）`, 4200);
    refresh({ quiet: true, force: true });
  }, { keepOnOk: true }),
  'pm-save': (el) => {
    const c = state.proc;
    if (!c || !findProject(c.pid)) return;
    return withBtn(el, async () => {
      const args = { project: c.pid, procedure_kind: c.kind, stage: c.stage || '', role: c.role || '', case_number: c.case_number || '', court: c.court || '' };
      if (c.histDirty) args.procedure_history = c.hist.map((h) => ({ ...h, source: h.source || 'manual' }));
      const r = await call('project_update', args);
      const combo = [r.project.procedure_kind, r.project.procedure_stage].filter(Boolean).join(' · ');
      const hist = r.project.procedure_history || [];
      toast(`程序 → ${combo}${r.project.role ? `（${r.project.role}）` : ''}${hist.length ? `；历经：${hist.join(' → ')}` : ''}`, 4500);
      state.proc = null;
      closeModal();
      refresh({ quiet: true, force: true });
    });
  },
  'pm-hadd': () => { const c = state.proc; if (!c) return; const last = c.hist[c.hist.length - 1]; c.hist.push({ kind: last?.kind || c.kind || '诉讼', stage: '', role: '', case_number: '', source: 'manual' }); c.histDirty = true; renderProcModal(); },
  'pm-hdel': (el) => { const c = state.proc; if (!c) return; c.hist.splice(Number(el.dataset.i), 1); c.histDirty = true; renderProcModal(); },
  'fh-hadd': () => { readForm(); const f = state.form; f.hist = f.hist || []; f.hist.push({ kind: '诉讼', stage: '一审', role: '', case_number: '' }); renderCreate(); },
  'fh-hdel': (el) => { readForm(); state.form.hist.splice(Number(el.dataset.i), 1); renderCreate(); },
  'f-cat': (el) => { readForm(); state.form.category = el.dataset.v; renderCreate(); },
  create: (el) => doCreate(el),
  'create-again': () => { state.created = null; state.form = { category: state.form.category }; renderCreate(); },
});

onChange({
  // 换程序类型 → 阶段下拉联动（原阶段不属于新类型时清空）
  'pm-kind': (el) => {
    const c = state.proc;
    if (!c) return;
    c.kind = el.value;
    if (c.stage && !(PROC_STAGES[c.kind] || []).includes(c.stage)) c.stage = '';
    if (c.role && !rolesFor(c.kind, c.stage).includes(c.role)) c.role = '';
    renderProcModal();
  },
  'pm-stage': (el) => {
    const c = state.proc;
    if (!c) return;
    c.stage = el.value;
    if (c.role && !rolesFor(c.kind, c.stage).includes(c.role)) c.role = ''; // 地位随阶段换候选：旧地位不属于新阶段即清空让用户重选
    renderProcModal();
  },
  'pm-role': (el) => { if (state.proc) state.proc.role = el.value; },
  'pm-text': (el) => { if (state.proc) state.proc[el.dataset.f] = el.value.trim(); },
  'pm-h': (el) => {
    const c = state.proc;
    const h = c?.hist[Number(el.dataset.i)];
    if (!h) return;
    h[el.dataset.f] = el.value.trim();
    if (el.dataset.f === 'kind' && h.stage && !(PROC_STAGES[h.kind] || []).includes(h.stage)) h.stage = '';
    c.histDirty = true;
    if (el.tagName === 'SELECT') renderProcModal(); // 下拉联动（阶段/地位候选）；文本框不重绘保输入焦点
  },
  'fh-h': (el) => {
    const h = state.form.hist?.[Number(el.dataset.i)];
    if (!h) return;
    h[el.dataset.f] = el.value.trim();
    if (el.dataset.f === 'kind' && h.stage && !(PROC_STAGES[h.kind] || []).includes(h.stage)) h.stage = '';
    if (el.tagName === 'SELECT') { readForm(); renderCreate(); }
  },
});
