// 项目类专注弹窗：新建项目 / 编辑 / 删除（移入回收站）/ 程序（诉讼）/ 新建事项（常法）。

// ---------------------------------------------------------------- 常法事项 / 程序（专注弹窗）

import {
  $, CAT_LABEL, CAT_ORDER, CAUSE_LABEL, IN_DRAWER, NAME_LABEL, PROC_KINDS, PROC_STAGES, askAISetup, call, catKey, esc, joinPath, roleOptionsHtml, rolesFor,
  findProject, loadList, on, onChange, rememberNext, saveList, seg, splitNames, stageHints, state, toInject, toast, withBtn,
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

// ---------------------------------------------------------------- 谈案快线清单（嵌入式：新建项目 / 新建事项时按案由自动匹配，可选带入新会话）
const FALLBACK_CHECKLIST_SUMMARIES = [
  { id: 'private-lending', title: '民间借贷纠纷', tags: ['借贷', '借款', '欠款', '民间借贷'] },
  { id: 'labor-dispute', title: '劳动争议', tags: ['劳动', '辞退', '加班', '工伤', '社保'] },
  { id: 'construction-contract', title: '建设工程施工合同纠纷', tags: ['建工', '工程', '施工', '建设工程', '优先受偿'] },
  { id: 'corporate-equity', title: '股权与公司纠纷', tags: ['股权', '股东', '公司', '对赌', '代持', '决议'] },
  { id: 'real-estate-lease', title: '房屋买卖与租赁纠纷', tags: ['房屋', '买卖', '租赁', '租房', '商品房'] },
];

function ensureChecklists(onLoaded) {
  if (state.checklists) return state.checklists;
  state.checklists = FALLBACK_CHECKLIST_SUMMARIES;
  if (!state.checklistsLoading) {
    state.checklistsLoading = true;
    call('checklist_list', {})
      .then((r) => {
        if (Array.isArray(r.checklists) && r.checklists.length) state.checklists = r.checklists;
        onLoaded?.();
      })
      .catch(() => {})
      .finally(() => { state.checklistsLoading = false; });
  }
  return state.checklists;
}

function matchChecklistId(text) {
  const s = String(text || '').trim().toLowerCase();
  if (!s) return '';
  const list = state.checklists || FALLBACK_CHECKLIST_SUMMARIES;
  for (const c of list) {
    const keys = [c.id, c.title, ...(c.tags || [])].filter(Boolean).map((x) => String(x).toLowerCase());
    if (keys.some((k) => s.includes(k) || k.includes(s))) return c.id;
  }
  return '';
}

function checklistFieldHtml(pfx, selectedId, checked) {
  const list = ensureChecklists();
  return `<div class="full cl-embed-box">
    <div class="cl-embed-top">
      <label class="cl-check-label">
        <input type="checkbox" id="${pfx}-cl-use" ${checked ? 'checked' : ''} />
        <span>新会话带入谈案清单</span>
      </label>
      <select id="${pfx}-cl-id" class="cl-embed-sel">
        <option value="">（按案由自动匹配或手动选择清单）</option>
        ${list.map((c) => `<option value="${esc(c.id)}"${c.id === selectedId ? ' selected' : ''}>${esc(c.title)}</option>`).join('')}
      </select>
    </div>
    <div class="note">勾选后，建档并开启新会话时会自动将对应案由的必问事实、追问话术与风险清单预填进新会话。</div>
  </div>`;
}

async function launchSessionWithChecklist(root, itemRel, checklistId, projName) {
  let clText = '';
  if (checklistId) {
    try {
      const r = await call('checklist_get', { id: checklistId });
      const doc = r.checklist;
      if (doc) {
        clText = `\n\n【已带入谈案快线清单：${doc.title}】\n${doc.markdown || (doc.sections || []).map((s) => `## ${s.heading}\n${s.content}`).join('\n\n')}`;
      }
    } catch {
      clText = `\n\n【请先调用 checklist_get(id="${checklistId}") 读取谈案快线清单并据此引导谈案】`;
    }
  }
  const targetDir = itemRel ? joinPath(root, itemRel) : root;
  const text = `请接手处理「${projName || '本项目'}」，工作目录：${targetDir}\n请先查看目录现状并结合以下谈案清单与我核对核心事实与风险要点。${clText}`;
  if (IN_DRAWER) {
    toInject({ type: 'lawdesk:compose-new', root, ...(itemRel ? { item_rel: itemRel } : {}), text });
    toast('已带入谈案清单并开启新会话…', 2400);
    return;
  }
  await askAISetup(text);
}

function openItemModal(id) {
  const p = findProject(id);
  if (!p) return;
  const cats = itemCatsOf(p.category);
  const autoId = matchChecklistId(`${p.cause || ''} ${p.name || ''}`);
  openModal(`
    ${modalHead(`新建事项 · ${esc(p.name)}`)}
    <div class="modal-body">
      <div class="form">
        <div><label>事项类别<span class="req">*</span></label><select id="item-cat">${cats.map((c) => `<option>${c}</option>`).join('')}</select></div>
        <div><label>事项名<span class="req">*</span></label><input id="item-name" placeholder="${ITEM_NAME_HINT[p.category] || ''}" /></div>
        ${checklistFieldHtml('item', autoId, false)}
      </div>
      <div class="note" style="margin-top:8px">会新建一个以今天日期开头的事项文件夹。</div>
    </div>
    <div class="modal-foot">
      <button class="btn primary" data-act="item-create" data-id="${esc(p.id)}">新建事项</button>
      <button class="btn ghost" data-act="modal-close">取消</button>
    </div>`, { width: 560 });
  $('item-name')?.addEventListener('input', (e) => {
    const hit = matchChecklistId(e.target.value);
    const sel = $('item-cl-id');
    const chk = $('item-cl-use');
    if (hit && sel && !sel.value) {
      sel.value = hit;
      sel.dispatchEvent(new Event('change', { bubbles: true }));
      if (chk) chk.checked = true;
    }
  });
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
      // 推断出来的「诉讼·一审」预填进编辑行并视为已改：点保存即落盘（用户可先改地位/案号或删掉）
      hist: (p.procedure_history_detail || []).map((h) => ({ ...h })), histDirty: !!p.procedure_history_implied,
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
  return `<div class="hist-edit">${rows || '<div class="note">暂无。接手时已过一审的，可在这里补录。</div>'}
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
      <div class="note" style="margin-top:6px">进入新阶段时直接改上面的阶段，原阶段会自动记入「历经阶段」。</div>
      <div class="dl-form-title" style="margin-top:12px">历经阶段</div>
      ${histEditor(c.hist, 'pm')}
    </div>
    <div class="modal-foot">
      <button class="btn primary" data-act="pm-save" data-id="${esc(p.id)}">保存</button>
      <button class="btn ghost" data-act="modal-close">取消</button>
    </div>`, { width: 680 });
}

/** 编辑项目（2026-11-26 起与新建共用同一张字段表 projFields：字段、顺序、标签、占位一致）。
 *  分类与案卷目录名只读显示（改目录会断开该案的 ZCode 会话与工作区链接）；历经阶段与新建一样可在表单里补录。 */
function openEditModal(id) {
  const p = findProject(id);
  if (!p) return;
  const implied = !!p.procedure_history_implied;
  state.edit = {
    pid: p.id,
    f: {
      name: p.name || '', client: p.client || '', role: p.role && p.role !== 'unknown' ? p.role : '',
      stage: p.stage && p.stage !== 'unknown' ? p.stage : '', opponents: (p.opponents || []).join('、'),
      cause: p.cause || '', court: p.court || '', case_number: p.case_number || '', lead_lawyer: p.lead_lawyer || '',
      notes: p.notes || '', hist: (p.procedure_history_detail || []).map((h) => ({ ...h })),
    },
    histDirty: implied, // 推断的「诉讼·一审」预填，保存即落盘（与程序弹窗同口径）
  };
  renderEdit();
}

function renderEdit() {
  const c = state.edit;
  const p = findProject(c?.pid);
  if (!c || !p) { closeModal(); return; }
  const cat = catKey(p.category);
  openModal(`
    ${modalHead(`编辑 · ${esc(p.name)}`)}
    <div class="modal-body">
      <div class="form">${projFields(c.f, cat, 'e', p)}</div>
    </div>
    <div class="modal-foot">
      <button class="btn primary" data-act="edit-save" data-id="${esc(p.id)}">保存</button>
      <button class="btn ghost" data-act="modal-close">取消</button>
    </div>`, { width: 720 });
}

function readEdit() {
  const f = state.edit?.f;
  if (!f) return null;
  for (const k of FORM_KEYS) { const el = $(`e-${k}`); if (el) f[k] = el.value.trim(); }
  return f;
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
        <div style="margin-top:6px">案卷里的全部文件会一起移入回收站，之后可以恢复。AI 正在处理的项目不能删除。</div>
      </div>
      <div class="note" style="margin-top:8px">需要恢复时，在案件库的「99_回收站」里找到它，移回原处即可。</div>
    </div>
    <div class="modal-foot">
      <button class="btn danger" style="box-shadow:inset 0 0 0 1px color-mix(in oklch,var(--destructive) 45%,transparent)" data-act="del-confirm" data-id="${esc(p.id)}">确认删除（移入回收站）</button>
      <button class="btn ghost" data-act="modal-close">取消</button>
    </div>`, { width: 560 });
}

// ---------------------------------------------------------------- 新建项目

const NAME_HINT = {
  litigation: '事项简称，如：某某贸易诉我方买卖合同纠纷',
  counsel: '可不填',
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

/** 新建与编辑共用的字段（读表单时按 id 前缀 f- / e- 取）。 */
const FORM_KEYS = ['name', 'client', 'role', 'stage', 'opponents', 'cause', 'court', 'case_number', 'lead_lawyer', 'notes'];
const nameLabel = (cat) => (cat === 'counsel' ? '项目名称' : '事项简称');
const CAUSE_HINT = { litigation: '如：买卖合同纠纷', counsel: '如：常年法律顾问（合同审查、日常咨询、培训）', special: '如：股权收购法律尽调', other: '' };

/** 项目字段表（2026-11-26：新建与编辑同一份，杜绝两边字段/标签/顺序走样）。
 *  pfx：'f' 新建 / 'e' 编辑；edit 传入当前项目时分类、案卷目录名只读，名称必填（显示名不能为空）。 */
function projFields(f, cat, pfx, edit = null) {
  const isLit = cat === 'litigation';
  const id = (k) => `${pfx}-${k}`;
  const v = (k) => esc(f[k] ?? '');
  const nameReq = edit || cat !== 'counsel';
  const catRow = edit
    ? `<div class="full"><label>分类</label><div class="ro-field"><span class="cat-dot" style="background:var(--cat-${cat})"></span>${esc(CAT_LABEL[cat] || '其他')}</div></div>`
    : `<div class="full"><label>分类</label>${seg(CAT_ORDER.map((k) => [k, CAT_LABEL[k]]), cat, 'f-cat', 'fill')}</div>`;
  const tail = edit
    ? `<div><label>承办律师</label><input id="${id('lead_lawyer')}" value="${v('lead_lawyer')}" /></div>
        <div class="full"><label>案卷文件夹</label><div class="ro-field path">${esc(edit.folder || '')}</div></div>`
    : `<div><label>承办律师</label><input id="${id('lead_lawyer')}" value="${esc(f.lead_lawyer ?? state.data?.config?.default_lawyer ?? '')}" /></div>
        <div><label>年度</label><input id="f-year" value="${v('year')}" placeholder="${new Date().getFullYear()}（跨年可写 2024_2026）" /></div>
        <div class="full"><label>案卷文件夹名（自动生成，可改）</label><input id="f-folder_name" value="${v('folder_name')}" placeholder="${esc(folderPreview(f))}" /></div>`;
  return `
        ${catRow}
        <div class="full"><label>客户 / 委托人${cat !== 'other' ? '<span class="req">*</span>' : ''}</label><input id="${id('client')}" value="${v('client')}" placeholder="如：某某科技有限公司" /></div>
        <div class="full"><label>${nameLabel(cat)}${nameReq ? '<span class="req">*</span>' : ''}</label><input id="${id('name')}" value="${v('name')}" placeholder="${NAME_HINT[cat]}" /></div>
        ${isLit ? `
        <div><label>我方地位</label><select id="${id('role')}">${roleOptionsHtml(f.role)}</select></div>
        <div><label>当前程序阶段</label><select id="${id('stage')}"><option value="">（未定）</option>${stageOpts(f.stage)}</select></div>
        <div class="full"><label>对方当事人</label><input id="${id('opponents')}" value="${v('opponents')}" placeholder="多个用顿号隔开" /></div>
        <div><label>${CAUSE_LABEL[cat]}</label><input id="${id('cause')}" value="${v('cause')}" placeholder="${CAUSE_HINT[cat]}" /></div>
        <div><label>受理机构</label><input id="${id('court')}" value="${v('court')}" placeholder="法院 / 仲裁机构 / 劳动仲裁委" /></div>
        <div><label>案号</label><input id="${id('case_number')}" value="${v('case_number')}" /></div>
        <div class="full"><label>历经阶段（可不填）</label>${histEditor(f.hist || [], `${pfx}h`)}</div>` : `
        <div class="full"><label>${CAUSE_LABEL[cat]}</label><input id="${id('cause')}" value="${v('cause')}" placeholder="${CAUSE_HINT[cat]}" /></div>
        <div class="full"><label>${cat === 'other' ? '相对方（可空）' : '相对方 / 交易对方（可空）'}</label><input id="${id('opponents')}" value="${v('opponents')}" /></div>`}
        ${tail}
        ${!edit ? checklistFieldHtml('f', f.checklist_id || matchChecklistId(f.cause), !!f.use_checklist) : ''}
        <div class="full"><label>备注</label><textarea id="${id('notes')}">${v('notes')}</textarea></div>`;
}

export function renderCreate() {
  const f = state.form;
  const cat = f.category || 'litigation';
  if (state.created) {
    const p = state.created.project;
    const clId = state.created.checklist_id || '';
    setModalBody(`${modalHead(`<span class="status-dot" data-kind="ok" style="margin-right:6px"></span>已新建${esc(p.category_label)}项目`)}
      <div class="modal-body">
        <div class="title-lg">${esc(p.name)}</div>
        <div class="kv"><span>案卷</span><code>${esc(p.root)}</code></div>
        <div class="kv"><span>中转站</span><code>${esc(state.created.staging_dir)}</code></div>
        ${clId ? `<div class="kv"><span>谈案清单</span><code>${esc(clId)}（开启新会话时自动带入）</code></div>` : ''}
        <div class="note" style="margin-top:6px">新收的材料放进中转站，再到「${esc(p.category_label)}」的「文件归集」里一键归位。</div>
      </div>
      <div class="modal-foot">
        ${clId
          ? `<button class="btn primary" data-act="sess-new-cl" data-id="${esc(p.id)}" data-root="${esc(p.root)}" data-cl="${esc(clId)}" data-name="${esc(p.name)}">带入谈案清单开新会话</button>`
          : `<button class="btn primary" data-act="sess-new" data-id="${esc(p.id)}" data-root="${esc(p.root)}">在此案件开新会话</button>`}
        <button class="btn outline" data-act="copy-text" data-text="${esc(state.created.staging_dir)}">复制中转站路径</button>
        <button class="btn ghost" data-act="create-again">再建一个</button>
      </div>`);
    return;
  }
  openModal(`
    ${modalHead('新建项目')}
    <div class="modal-body">
      <div class="form">
        ${projFields(f, cat, 'f')}
      </div>
    </div>
    <div class="modal-foot">
      <button class="btn primary" data-act="create">新建项目</button>
    </div>`, { width: 720 });
  for (const k of ['f-name', 'f-client', 'f-year']) {
    $(k)?.addEventListener('input', () => { readForm(); const fe = $('f-folder_name'); if (fe) fe.placeholder = folderPreview(state.form); });
  }
  $('f-cause')?.addEventListener('input', (e) => {
    const hit = matchChecklistId(e.target.value);
    const sel = $('f-cl-id');
    const chk = $('f-cl-use');
    if (hit && sel) {
      sel.value = hit;
      sel.dispatchEvent(new Event('change', { bubbles: true }));
      if (chk) chk.checked = true;
    }
  });
}

function readForm() {
  const f = state.form;
  for (const k of [...FORM_KEYS, 'year', 'folder_name']) {
    const el = $(`f-${k}`);
    if (el) f[k] = el.value.trim();
  }
  const clUse = $('f-cl-use');
  const clId = $('f-cl-id');
  if (clUse) f.use_checklist = clUse.checked;
  if (clId) f.checklist_id = clId.value;
  return f;
}

async function doCreate(btn) {
  const f = readForm();
  const cat = f.category || 'litigation';
  if (!f.name && cat !== 'counsel') return toast('请填写事项简称');
  if (!f.client && cat !== 'other') return toast('请填写客户');
  const useCl = !!f.use_checklist;
  const clId = useCl ? (f.checklist_id || matchChecklistId(f.cause || f.name)) : '';
  await withBtn(btn, async () => {
    const args = { ...f, category: cat, opponents: splitNames(f.opponents) };
    delete args.proc; // 兼容旧缓存状态
    delete args.hist;
    delete args.use_checklist;
    delete args.checklist_id;
    if (cat === 'litigation' && f.hist?.length) args.procedure_history = f.hist.filter((h) => h.kind || h.stage);
    for (const k of Object.keys(args)) if (args[k] === '') delete args[k];
    if (f.stage) saveList('lawdesk.stages', [...loadList('lawdesk.stages'), f.stage]);
    state.created = await call('project_create', args);
    if (clId) state.created.checklist_id = clId;
    rememberNext({ pid: state.created.project.id, kind: 'create' });
    state.form = { category: cat };
    renderCreate();
    pokeIntake(cat); // 归集快照静默刷新（0.4.37）：新建项目立即进「归集到…」去向列表
    refresh({ quiet: true, force: true });
  });
}

/** 保存提示：按字段对比前后，说人话（原先直接列 name、client 这类字段键，且没改的也算「已保存」）。 */
const FIELD_LABEL = { name: '名称', client: '客户', role: '我方地位', stage: '阶段', cause: '事项/案由', court: '受理机构', case_number: '案号', lead_lawyer: '承办律师', notes: '备注' };
function diffText(a, b) {
  const norm = (x) => (x === 'unknown' || x == null ? '' : String(x));
  const out = Object.entries(FIELD_LABEL).filter(([k]) => norm(a[k]) !== norm(b[k])).map(([k, l]) => (k === 'name' ? `名称 → ${b.name}` : k === 'cause' ? CAUSE_LABEL[catKey(a.category)] || l : l));
  if ((a.opponents || []).join('、') !== (b.opponents || []).join('、')) out.push(catKey(a.category) === 'litigation' ? '对方当事人' : '相对方');
  if ((a.procedure_history || []).join('→') !== (b.procedure_history || []).join('→')) out.push('历经阶段');
  return out.length ? `已保存：${out.join('、')}` : '没有改动';
}

on({
  'item-new': (el) => openItemModal(el.dataset.id),
  'item-create': (el) => {
    const name = $('item-name')?.value.trim();
    if (!name) return toast('请填写事项名');
    const p = findProject(el.dataset.id);
    const cat = p?.category; // 归集快照按该项目分类刷新
    const useCl = $('item-cl-use')?.checked === true;
    const clId = useCl ? ($('item-cl-id')?.value || matchChecklistId(name)) : '';
    return withBtn(el, async () => {
      const r = await call('counsel_item_add', { project: el.dataset.id, category: $('item-cat').value, name });
      rememberNext({ pid: el.dataset.id, rel: r.rel, kind: 'item' });
      state.ws = null; // 下次进入项目/事项时立即看到新事项
      pokeIntake(cat); // 归集去向里立即可选新事项（0.4.37）
      toast(`已新建事项「${name}」`, 3500);
      closeModal();
      refresh({ quiet: true, force: true });
      if (clId && p?.root) {
        await launchSessionWithChecklist(p.root, r.rel, clId, `${p.name} / ${name}`);
      }
    });
  },
  'sess-new-cl': (el) => withBtn(el, async () => {
    closeModal();
    await launchSessionWithChecklist(el.dataset.root, '', el.dataset.cl, el.dataset.name);
  }),
  'proc-open': (el) => openProcModal(el.dataset.id),
  // 「⋯」菜单里的编辑 / 删除：先收菜单再开弹窗
  edit: (el) => { state.menu = null; renderProjectList(); openEditModal(el.dataset.id); },
  del: (el) => { state.menu = null; renderProjectList(); openDelModal(el.dataset.id); },
  'edit-save': (el) => {
    const p = findProject(el.dataset.id);
    const f = readEdit();
    if (!p || !f) return;
    const cat = catKey(p.category);
    if (!f.name) return toast(`请填写${nameLabel(cat)}`);
    if (!f.client && cat !== 'other') return toast('请填写客户');
    // 只带表单里实际渲染的字段（诉讼有地位/阶段/机构/案号，其余没有）
    const args = { project: p.id, opponents: splitNames(f.opponents) };
    for (const k of FORM_KEYS) if (k !== 'opponents' && $(`e-${k}`)) args[k] = f[k];
    if (cat === 'litigation' && state.edit.histDirty) args.procedure_history = (f.hist || []).filter((h) => h.kind || h.stage).map((h) => ({ ...h, source: h.source || 'manual' }));
    return withBtn(el, async () => {
      const r = await call('project_update', args);
      if (f.stage) saveList('lawdesk.stages', [...loadList('lawdesk.stages'), f.stage]);
      pokeIntake(p.category); // 改名/改对方会影响归集去向显示与文件名建议，静默刷新快照
      toast(diffText(p, r.project));
      state.edit = null;
      closeModal();
      refresh({ quiet: true, force: true });
    });
  },
  'eh-hadd': () => { readEdit(); const c = state.edit; if (!c) return; const last = c.f.hist[c.f.hist.length - 1]; c.f.hist.push({ kind: last?.kind || '诉讼', stage: last ? '' : '一审', role: '', case_number: '', source: 'manual' }); c.histDirty = true; renderEdit(); },
  'eh-hdel': (el) => { readEdit(); const c = state.edit; if (!c) return; c.f.hist.splice(Number(el.dataset.i), 1); c.histDirty = true; renderEdit(); },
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
  'eh-h': (el) => {
    const c = state.edit;
    const h = c?.f.hist?.[Number(el.dataset.i)];
    if (!h) return;
    h[el.dataset.f] = el.value.trim();
    if (el.dataset.f === 'kind' && h.stage && !(PROC_STAGES[h.kind] || []).includes(h.stage)) h.stage = '';
    c.histDirty = true;
    if (el.tagName === 'SELECT') { readEdit(); renderEdit(); }
  },
  'fh-h': (el) => {
    const h = state.form.hist?.[Number(el.dataset.i)];
    if (!h) return;
    h[el.dataset.f] = el.value.trim();
    if (el.dataset.f === 'kind' && h.stage && !(PROC_STAGES[h.kind] || []).includes(h.stage)) h.stage = '';
    if (el.tagName === 'SELECT') { readForm(); renderCreate(); }
  },
});
