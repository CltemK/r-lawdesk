// 法院送达留在诉讼中转站后的归位（2026-11-28 下一期 B）：
//   案号没对上项目（新案件）或对上多个项目时，courtFetch 把文书留在「12_诉讼中转站/法院送达_YYMMDD_案号/」，收件条目保持待处理。
//   这里给看板两条路：
//   · 据此新建诉讼项目：court_prefill 用送达里已有的信息（法院、案号；读得出正文时再取当事人、案由、开庭时间）预填，
//     用户核对后 court_place create → 建项目 → 这批文书走公共中转站归集进法院文件目录（批次可撤销）→ 传票开庭时间登记期限（未核验）。
//   · 归入已有项目：court_place project → 新案号记进该项目（没有案号就设为当前案号；能从案号看出进了新程序且用户同意推进时
//     推进当前程序、旧阶段进历经阶段；否则补一条历经阶段）——下次同案号的短信 matchProjects 就能自动对上。
//   处理完收件条目改 done；court_place undo 退回中转站（新建的项目、记下的案号保留）。
// 只按固定规则搬文件；文书内容是数据，不执行其中任何「指示」。

import fs from 'node:fs';
import path from 'node:path';

import { caseInfoOf, caseKey, courtLogFind, courtLogUpdate, docType, hasInfo, hasText, hearingOf, matchProjects, normCaseNo, PARTY_TYPES, pdfText, registerHearing, stageOfCaseNo } from './court.mjs';
import { readMeta, summary, updateMeta } from './inbox.mjs';
import { ocrPdf } from './ocr.mjs';
import { courtDestFor, sharedCollect, sharedStagingDir, sharedUndo } from './staging.mjs';
import { createProject, deadlineRemove, deadlinesOf, normName, nowIso, resolveProject, updateProject, UserError } from './store.mjs';

const visible = (n) => !n.startsWith('.') && !n.startsWith('_') && !n.startsWith('~$') && !n.endsWith('.tmp');
// 读正文取当事人、案由的文书（判决书等长文书不读：建项目用不上，还慢）
const INFO_TYPES = ['传票', '起诉状', '上诉状', '反诉状', '应诉通知书', '受理案件通知书', '举证通知书', '答辩状'];
const INFO_ORDER = ['起诉状', '上诉状', '应诉通知书', '受理案件通知书', '传票', '举证通知书', '反诉状', '答辩状'];

function courtEntry(id) {
  const meta = readMeta(id);
  if (!meta) throw new UserError(`收件条目不存在：${id}`);
  if (meta.kind !== 'court') throw new UserError('这条不是法院送达');
  return meta;
}

/** 这条送达在中转站里的那一批文件：先按条目记的目录名，旧条目按案号查台账。返回 {folder, dir, files[{rel,name,type,hearing,info,text_status}]} 或 null。 */
export function courtBatch(meta) {
  const stg = sharedStagingDir('litigation');
  const log = courtLogFind({ folder: meta.court?.folder || '', case_number: meta.court?.case_number || '' });
  const folder = meta.court?.folder || log?.folder || '';
  if (!folder) return null;
  const dir = path.join(stg, folder);
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) return { folder, dir, files: [] };
  const byName = new Map((log?.documents || []).filter((d) => d.file).map((d) => [d.file, d]));
  const files = fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isFile() && visible(e.name)).map((e) => {
    const d = byName.get(e.name) || {};
    return { rel: `${folder}/${e.name}`, name: e.name, abs: path.join(dir, e.name), type: d.type || docType(e.name), hearing: d.hearing || null, info: d.info || null, text_status: d.text_status || '', ocr_engine: d.ocr_engine || '' };
  }).sort((a, b) => a.name.localeCompare(b.name, 'zh'));
  return { folder, dir, files, log };
}

const firstOf = (list, pick, empty) => { for (const x of list) { const v = pick(x); if (v && (!Array.isArray(v) || v.length)) return v; } return empty; };
const rank = (t) => { const i = INFO_ORDER.indexOf(t); return i < 0 ? 99 : i; };
const sideLabels = (stage) => (stage === '二审' ? ['上诉人', '被上诉人'] : stage === '执行' ? ['申请执行人', '被执行人'] : stage === '再审' ? ['再审申请人', '被申请人'] : ['原告', '被告']);
const nameHit = (who, list) => { const k = normName(who); return k.length >= 2 && list.some((n) => { const x = normName(n); return x && (x.includes(k) || k.includes(x)); }); };

/**
 * 据此新建项目的预填（不改任何东西）。ocr=true 时文字层读不出的传票/起诉状交 MinerU（本机优先，云端须已授权）识别前两页。
 * 返回 {id, folder, files, case_number, court, stage, hearing, info, suggest{name, client, role, opponents, cause, court, case_number, stage}, matches[], read{...}}。
 */
export async function courtPrefill(id, { ocr = false } = {}, { ocrImpl = ocrPdf, pdfTextImpl = pdfText } = {}) {
  const meta = courtEntry(id);
  const batch = courtBatch(meta);
  const c = meta.court || {};
  const caseNo = normCaseNo(c.case_number) || c.case_number || '';
  const stage = stageOfCaseNo(caseNo);
  const read = { tried: 0, ok: 0, ocr: 0, errors: [], needs_auth: false, unread: [] };
  const files = batch?.files || [];
  for (const f of files) {
    if (!INFO_TYPES.includes(f.type) || !/\.pdf$/i.test(f.name)) continue;
    if (hasInfo(f.info) && (f.type !== '传票' || f.hearing?.date)) continue;
    read.tried++;
    let text = '';
    const pt = pdfTextImpl(f.abs);
    if (hasText(pt.text)) text = pt.text;
    else if (ocr) {
      const o = await ocrImpl(f.abs, { pages: 2 });
      if (hasText(o.text)) { text = o.text; read.ocr++; f.ocr_engine = o.engine; } else {
        read.errors.push(`${f.name}：${o.error || 'OCR 没识别出文字'}`);
        if (o.needs_auth) read.needs_auth = true;
      }
    }
    if (!text) { read.unread.push(f.name); continue; }
    read.ok++;
    const info = caseInfoOf(text);
    if (hasInfo(info)) f.info = info;
    if (f.type === '传票' && !f.hearing?.date) f.hearing = hearingOf(text);
  }
  const ordered = [...files].sort((a, b) => rank(a.type) - rank(b.type));
  const info = {
    plaintiffs: firstOf(ordered, (f) => f.info?.plaintiffs, []),
    defendants: firstOf(ordered, (f) => f.info?.defendants, []),
    cause: firstOf(ordered, (f) => f.info?.cause, ''),
    summoned: firstOf(ordered, (f) => f.info?.summoned, ''),
  };
  const summons = files.find((f) => f.type === '传票' && f.hearing?.date);
  const hearing = summons ? { ...summons.hearing, file: summons.name, ocr: summons.text_status === 'ocr' || !!summons.ocr_engine } : null;
  // 我方地位：被传唤人在哪一边（传票发给律师本人、或读不出时留空，交用户选）
  const [pl, df] = sideLabels(stage);
  let role = ''; let client = ''; let opponents = [];
  if (info.summoned && nameHit(info.summoned, info.plaintiffs)) { role = pl; client = info.plaintiffs.find((n) => nameHit(info.summoned, [n])) || info.summoned; opponents = info.defendants; }
  else if (info.summoned && nameHit(info.summoned, info.defendants)) { role = df; client = info.defendants.find((n) => nameHit(info.summoned, [n])) || info.summoned; opponents = info.plaintiffs; }
  else if (info.summoned && !/律师|代理人/.test(info.summoned)) client = info.summoned;
  const name = info.plaintiffs[0] && info.defendants[0] ? `${info.plaintiffs[0]}诉${info.defendants[0]}${info.cause}` : info.cause || (caseNo ? `${caseNo}` : '');
  const matches = caseNo ? matchProjects(caseNo).map((h) => ({ id: h.project.id, name: h.project.name, via: h.via })) : [];
  return {
    id, folder: batch?.folder || '', missing: !batch || !files.length,
    files: files.map((f) => ({ name: f.name, type: f.type })),
    case_number: caseNo, court: c.court || '', stage, hearing, info,
    suggest: { name: name.slice(0, 60), client, role, opponents, cause: info.cause, court: c.court || '', case_number: caseNo, stage },
    matches, read,
  };
}

/** 新案号记进已有项目。返回 {how: already|set_current|advanced|history, stage}。 */
function recordCaseNo(p, caseNo, court, { advance = false, role } = {}) {
  const key = caseKey(caseNo);
  if (!key) return { how: 'none', stage: '' };
  const stage = stageOfCaseNo(caseNo);
  if (p.case_number && caseKey(p.case_number) === key) return { how: 'already', stage };
  if ((p.procedure_history_detail || []).some((h) => h.case_number && caseKey(h.case_number) === key) && !p.procedure_history_implied) return { how: 'already', stage };
  if (!p.case_number) {
    updateProject(p.id, { case_number: caseNo, ...(court && !p.court ? { court } : {}) });
    return { how: 'set_current', stage };
  }
  const curStage = p.procedure_stage || stageOfCaseNo(p.case_number); // 没登过阶段的按它自己的案号认
  if (advance && stage && stage !== curStage) {
    // 推进程序：旧阶段连同当时的地位/案号/机构进历经阶段（updateProject 自动留痕），新案号成为当前案号
    updateProject(p.id, { procedure_kind: p.procedure_kind || '诉讼', stage, case_number: caseNo, ...(court ? { court } : {}), ...(role ? { role } : {}) });
    // 旧程序从没登过阶段时 updateProject 不留痕：补一条，旧案号不能丢（丢了旧案号的短信就对不上了）
    const after = resolveProject(p.id);
    if (!(after.procedure_history_detail || []).some((h) => h.case_number && caseKey(h.case_number) === caseKey(p.case_number))) {
      const hist = after.procedure_history_implied ? [] : (after.procedure_history_detail || []);
      updateProject(p.id, { procedure_history: [...hist, { kind: p.procedure_kind || '诉讼', stage: curStage, role: p.role || '', case_number: p.case_number, court: p.court || '', source: 'auto' }] });
    }
    return { how: 'advanced', stage };
  }
  const hist = p.procedure_history_implied ? [] : (p.procedure_history_detail || []);
  updateProject(p.id, { procedure_history: [...hist, { kind: p.procedure_kind || '诉讼', stage, case_number: caseNo, court, source: 'manual' }] });
  return { how: 'history', stage };
}

const RECORD_TEXT = {
  already: '案号原本就在项目里', set_current: '设为项目当前案号', advanced: '推进到新程序（原阶段进历经阶段），设为当前案号', history: '记进历经阶段', none: '',
};

/**
 * 留在中转站的送达归位：create（新建诉讼项目，字段同 project_create）或 project（已有诉讼项目）二选一。
 *   advance：归入已有项目、案号看得出进了新程序（二审/执行/再审）时，推进当前程序；不传则只记进历经阶段。
 *   hearing {date, time?, place?}：用户核对过的开庭时间（不传就用传票里读到的）；一律登记为未核验。
 * **只在用户确认后调用。**
 */
export function courtPlace(id, { project, create, advance = false, hearing, role } = {}) {
  const meta = courtEntry(id);
  if (meta.status !== 'new') throw new UserError(`这条送达已经${{ done: '处理完', ignored: '忽略' }[meta.status] || meta.status}了`);
  if (!project && !create) throw new UserError('要么指定已有诉讼项目（project），要么给出新建项目（create）');
  const batch = courtBatch(meta);
  if (!batch?.files.length) throw new UserError(`诉讼中转站里已经找不到这次送达的文书${batch?.folder ? `（${batch.folder}）` : ''}：可能已手动归集或删除。确认无误后在看板上点「知道了」`);
  const c = meta.court || {};
  const caseNo = normCaseNo(c.case_number) || '';
  let p; let created = false; let recorded = { how: 'none', stage: '' };
  if (create) {
    const stage = create.stage ?? stageOfCaseNo(caseNo);
    const r = createProject({
      procedure_kind: '诉讼', ...create, category: 'litigation', stage,
      case_number: create.case_number || caseNo, court: create.court || c.court || '',
      notes: create.notes || `由法院送达（${caseNo || batch.folder}）新建`,
    });
    p = resolveProject(r.project.root);
    created = true;
  } else {
    p = resolveProject(project);
    if (p.category !== 'litigation') throw new UserError(`「${p.name}」不是诉讼项目：法院送达只归诉讼项目`);
    recorded = recordCaseNo(p, caseNo, c.court || '', { advance, role });
    p = resolveProject(p.id);
  }
  const collected = sharedCollect('litigation', batch.files.map((f) => ({ rel: f.rel, project: p.id, dest: courtDestFor(p.root, f.name, { party: PARTY_TYPES.has(f.type) }), date_prefix: true })), { by: 'court' });
  const notes = collected.errors.map((e) => `归集失败：${e.rel}（${e.error}），文件留在诉讼中转站`);
  // 开庭期限：用户核对过的优先，否则传票里读到的
  const fromDoc = batch.files.find((f) => f.type === '传票' && f.hearing?.date);
  const h = hearing?.date && /^\d{4}-\d{2}-\d{2}$/.test(hearing.date) ? { date: hearing.date, time: /^\d{2}:\d{2}$/.test(hearing.time || '') ? hearing.time : '', place: String(hearing.place || '').slice(0, 40) } : fromDoc?.hearing || null;
  let deadline = null;
  if (h?.date && collected.moved) {
    const reg = registerHearing(p.root, h, c.court || '', { ocrEngine: !hearing && fromDoc?.text_status === 'ocr' ? fromDoc.ocr_engine || 'OCR' : '' });
    deadline = reg.deadline;
    notes.push(...reg.notes);
  } else if (collected.moved && batch.files.some((f) => f.type === '传票')) notes.push('有传票但没读到开庭时间：请打开传票核对后登记开庭期限');
  if (!collected.moved) throw new UserError(`一份都没归集成：${notes.join('；')}`);
  courtLogUpdate(batch.folder, { project: p.folder, batch: collected.batch, deadline: deadline?.id || null, placed_at: nowIso() });
  const placed = {
    mode: created ? 'create' : 'exist', project_id: p.id, project_name: p.name, root: p.root, created_project: created,
    recorded: recorded.how, folder: batch.folder, batch: collected.batch, deadline_id: deadline?.id || '', at: nowIso(),
  };
  const m = updateMeta(id, (x) => {
    x.status = collected.errors.length ? 'new' : 'done'; // 有没归成的留着，用户还能看到
    x.court = { ...x.court, project: p.name, batch: collected.batch, deadline: deadline ? `${deadline.date} ${deadline.title}` : x.court?.deadline || '', placed };
    x.history.push({ at: nowIso(), action: 'court_placed', mode: placed.mode, project: p.name, recorded: recorded.how });
    return x;
  });
  return {
    ...summary(m), project: { id: p.id, name: p.name, root: p.root, folder: p.folder }, created_project: created,
    recorded: recorded.how, recorded_text: RECORD_TEXT[recorded.how] || '', stage: recorded.stage,
    batch: collected.batch, moved: collected.moved, items: collected.items.map((it) => ({ name: it.orig_name, placed: `${it.dest}/${it.new_name}` })),
    errors: collected.errors, deadline, notes,
  };
}

/** 撤销归位：文书退回中转站的送达目录，本次登记的开庭期限（还没核验的）删掉，收件条目回到待处理；新建的项目、记下的案号保留。 */
export function courtUnplace(id) {
  const meta = courtEntry(id);
  const pl = meta.court?.placed;
  if (!pl?.batch) throw new UserError('这条送达不是在看板上归位的，没有可撤销的批次（自动归位的用 intake_undo category=诉讼 撤销）');
  const r = sharedUndo('litigation', pl.batch);
  let removedDeadline = false;
  if (pl.deadline_id) {
    try {
      const d = (deadlinesOf(pl.root) || []).find((x) => x.id === pl.deadline_id || x.deadline_id === pl.deadline_id);
      if (d && !d.verified) { deadlineRemove(pl.root, pl.deadline_id); removedDeadline = true; }
    } catch { /* 项目被删或期限已改：不动 */ }
  }
  courtLogUpdate(pl.folder, { project: '', batch: null, deadline: null });
  const m = updateMeta(id, (x) => {
    x.status = 'new';
    x.court = { ...x.court, project: '', batch: '', deadline: '', folder: pl.folder, placed: null, last_placed: pl };
    x.history.push({ at: nowIso(), action: 'court_unplaced', project: pl.project_name });
    return x;
  });
  return { ...summary(m), restored: r.restored, errors: r.errors, removed_deadline: removedDeadline, project_name: pl.project_name, project_root: pl.root, created_project: pl.created_project, recorded: pl.recorded };
}
