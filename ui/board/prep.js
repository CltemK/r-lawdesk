// 前置工作（2026-12-09）：项目页/事项页的「前置工作」卡与开始弹窗；首页「接下来处理」里跑着、卡住、失败的前置工作；跑完提示。
// 一键把「实质性思考、起草文书」之前的活做完：服务端 prep_start 写任务书、后台起一轮无人值守会话
// （更新材料索引 → 材料摘要与核数 → 研判底稿 → 小结）。会话挂在本项目/事项下，跑完在首页「正在处理」里待查看，
// 打开那条会话就能接着往下做。完成以《YYMMDD_前置工作小结.md》为准。

import {
  $, DOTS, ICON, IN_DRAWER, RUN_LABEL, askAISetup, call, esc, findProject, joinPath, on, reveal, seg, state, timeAgo, toast, toInject, withBtn,
} from './core.js';
import { go, itemLabel, refresh } from './nav.js';
import { closeModal, modalHead, openModal } from './modal.js';

const runs = () => (state.data?.prep?.runs || []).filter((v) => v && v.status && v.status !== 'none');
const whereOf = (v) => (v.item_rel ? itemLabel(v.item_rel) : v.project_name);

/** 状态一句话（与服务端 prep.mjs prepLabel 同口径）。 */
export function prepLabel(v) {
  if (!v || v.status === 'none') return '';
  if (v.status === 'running') return v.interactive ? '前置工作进行中（对话会话）' : `前置工作运行中 · 已 ${v.minutes} 分钟`;
  if (v.status === 'stuck') return `前置工作疑似卡住 · 已跑 ${v.minutes} 分钟`;
  if (v.status === 'done') return '前置工作已完成';
  return v.outputs?.length ? `前置工作失败：写了 ${v.outputs.length} 个文件，但没有小结` : '前置工作失败：会话结束了，什么都没写出来';
}

/** 首页「接下来处理」用：跑着、卡住、失败的各一行（跑完的在「正在处理」里以待查看会话的形式出现，不重复）。 */
export function prepRecs() {
  return runs().filter((v) => v.status !== 'done').map((v) => {
    const p = findProject(v.project_id);
    return p && {
      kind: 'prep', prep: v.id, p, rel: v.item_rel || '', cat: p.category, score: v.status === 'failed' ? 96 : v.status === 'stuck' ? 94 : 57,
      at: v.started_at || '', name: whereOf(v), reason: prepLabel(v), action: v.status === 'failed' ? '看日志' : '查看',
    };
  }).filter(Boolean);
}

/** 每次刷新后比对：上一轮还在跑、这一轮完成或失败了 → 首页提示一条（第一次加载只记状态不提示）。 */
export function noticePreps() {
  const now = new Map(runs().map((v) => [v.id, v]));
  const prev = state.prepSeen;
  state.prepSeen = new Map([...now].map(([id, v]) => [id, v.status]));
  if (!prev) return;
  for (const [id, v] of now) {
    const was = prev.get(id);
    if (was !== 'running' && was !== 'stuck') continue;
    if (v.status === 'done') toast(`前置工作已完成：${whereOf(v)}——进项目页看小结`, 6000);
    else if (v.status === 'failed') toast(`前置工作失败：${whereOf(v)}——进项目页看日志或重跑`, 6000);
  }
}

const TIER_NAME = { auto: '自动', light: 'L1 极速', standard: 'L2 常规', heavy: 'L3 重案' };

/** 项目页/事项页的「前置工作」卡。ws＝state.ws（project_workspace 的结果），rel＝事项相对路径（事项页）。 */
export function prepCard(p, ws, rel = '') {
  const v = (ws?.kind === 'ok' && ws.prep?.status ? ws.prep : { status: 'none' });
  const busy = v && !v.interactive && (v.status === 'running' || v.status === 'stuck');
  const startable = !busy && !(p.category === 'counsel' && !rel);
  const startBtn = `<button class="btn xs ${v && v.status !== 'none' && v.status !== 'failed' ? 'outline' : 'primary'}" data-act="prep-start" data-id="${esc(p.id)}" data-rel="${esc(rel)}" data-force="${v && v.status !== 'none' ? '1' : ''}"${startable ? '' : ' disabled'} title="${esc(busy ? '这一轮还在跑' : '写好任务书并在对话框新开会话：可直接选择任意模型（含 GLM 个人套餐）')}">${v && v.status !== 'none' ? '再跑一轮' : '开始'}</button>`;
  let body;
  if (!ws || ws.kind === 'busy') body = `<div class="ag-empty">${DOTS}<span>正在读取…</span></div>`;
  else if (ws.kind === 'error') body = `<div class="ag-empty">读取失败：${esc(ws.error)}</div>`;
  else if (v.status === 'none') {
    body = `<div class="ag-empty prep-intro">${p.category === 'counsel' && !rel ? '常法卷按事项跑：点上面的事项进事项页，再点「开始」。<br>' : ''}一键把实质性思考、起草文书之前的活做完：<br>① 更新材料索引　② 材料摘要与核数<br>③ 研判底稿（争点、法条、类案）　④ 小结与待确认事项</div>`;
  } else {
    const t0 = Date.parse(v.started_at);
    const outs = v.outputs?.length ? `<div class="sess-scroll">${v.outputs.map((n) => `<button class="ps-row" data-act="prep-open-file" data-p="${esc(joinPath(v.out_dir, n))}" title="在文件夹中定位：${esc(n)}">${ICON.doc}<span class="t">${esc(n)}</span></button>`).join('')}</div>` : '';
    const tip = {
      running: v.interactive
        ? '已写好前置工作任务书并在对话框新开会话（可在输入框自由切换任意模型，含 GLM 个人套餐）。写出小结后这里自动变成「已完成」。'
        : '后台会话挂在本项目下（首页「正在处理」里能看到），写出小结后这里变成「已完成」。想接着往下做，直接打开那条会话。',
      stuck: `跑了 ${v.minutes} 分钟还没结束。工作台不会自动结束它：先打开会话看是不是卡在某一步，确实卡住就在任务管理器里结束该进程，这里会变成「失败」，再点重跑。`,
      done: '小结里有：一句话现状、关键发现、法律要点、待你确认的事项、建议的下一步。接着做：打开那条会话继续说（它读过的材料、查过的法条都还在），或按小结的建议起草文书。',
      failed: '会话结束了，但没有写出小结。看日志找原因，或直接重跑。',
    }[v.status];
    const fileBtn = (label, file, primary) => `<button class="btn xs ${primary ? 'primary' : 'ghost'}" data-act="prep-open-file" data-p="${esc(file)}">${label}</button>`;
    const acts = v.status === 'running' || v.status === 'stuck'
      ? `<button class="btn xs primary" data-act="prep-session" data-id="${esc(p.id)}" data-rel="${esc(v.item_rel || '')}" data-at="${esc(v.started_at || '')}">打开会话</button>`
      : v.status === 'done'
        ? `${fileBtn('查看小结', v.summary, true)}<button class="btn xs ghost" data-act="prep-session" data-id="${esc(p.id)}" data-rel="${esc(v.item_rel || '')}" data-at="${esc(v.started_at || '')}">打开会话</button>`
        : `<button class="btn xs primary" data-act="prep-log" data-id="${esc(p.id)}" data-rel="${esc(v.item_rel || '')}">看日志</button><button class="btn xs ghost" data-act="prep-session" data-id="${esc(p.id)}" data-rel="${esc(v.item_rel || '')}" data-at="${esc(v.started_at || '')}">打开会话</button>`;
    const metaParts = [
      v.focus ? `重点关注：${v.focus}` : '',
      v.tier && v.tier !== 'auto' ? (TIER_NAME[v.tier] || v.tier) : '',
      v.model_label ? `模型：${v.model_label}` : '',
    ].filter(Boolean);
    body = `<div class="card-scroll">
      <div class="note"><b>${esc(prepLabel(v))}</b>${t0 ? ` · ${esc(timeAgo(t0))}开始` : ''}</div>
      ${metaParts.length ? `<div class="note" style="margin-top:4px">${esc(metaParts.join(' · '))}</div>` : ''}
      <div class="note" style="margin-top:6px">${tip}</div>
      ${outs}
    </div>
    <div class="actions proj-actions">${acts}</div>`;
  }
  return `<div class="card prep-card" id="pk-prep">
    <div class="card-title">前置工作${v?.status === 'running' ? RUN_LABEL : ''}${startBtn}</div>
    ${body}
  </div>`;
}

// ---------------------------------------------------------------- 开始弹窗

function renderPrepModal() {
  const f = state.prepForm;
  const p = findProject(f.pid);
  if (!p) return closeModal();
  if ($('pp-focus')) f.focus = $('pp-focus').value;
  const step = (n, title, text) => `<div class="step"><i>${n}</i><div><b>${title}</b><span>${text}</span></div></div>`;
  openModal(`
    ${modalHead(`前置工作 · ${esc(f.rel ? itemLabel(f.rel) : p.name)}`)}
    <div class="modal-body">
      <div class="set-steps" style="border-top:0">
        ${step(1, '更新材料索引', '扫描新增材料，能转的转成可检索的文本（本机程序直转，不耗模型 Token），登记')}
        ${step(2, '材料处理', '《材料摘要与核数》：主体、时间轴要点、金额勾稽、矛盾与缺口，每条带出处')}
        ${step(3, '研究工作', '争点、法条核验、类案倾向 → 《研判底稿》；核不到的如实写「未核验到」')}
        ${step(4, '小结', '关键发现、待你确认或决策的事项、建议下一步（起草什么、按哪个模板）')}
      </div>
      <div class="form" style="margin-top:12px">
        <div class="full"><label>重点关注（可选）<span class="muted">不填则按材料与来件自行判断</span></label>
          <textarea id="pp-focus" rows="2" placeholder="如：违约责任与管辖；客户问能不能解除合同">${esc(f.focus || '')}</textarea></div>
        <div class="full"><label>档位<span class="muted">决定做多深：材料少的问题走 L1，常规 L2，重大诉讼、尽调、报审类走 L3</span></label>
          ${seg([['auto', '自动'], ['light', 'L1 极速'], ['standard', 'L2 常规'], ['heavy', 'L3 重案']], f.tier, 'pp-tier')}</div>
      </div>
      <div class="note" style="margin-top:10px">点击开始后，会生成《00_前置工作任务书.md》并在对话框新开一条本项目的会话、自动填入执行指令——你可以直接在对话框切换任意模型（含 ZCode 自带 GLM 个人套餐），确认后回车发送。</div>
    </div>
    <div class="modal-foot">
      <button class="btn primary" data-act="prep-go" data-id="${esc(f.pid)}" data-rel="${esc(f.rel || '')}">新开会话并填入指令</button>
      <button class="btn ghost" data-act="modal-close">取消</button>
    </div>`, { width: 620 });
}

export function openPrepModal(pid, rel = '', { force = false } = {}) {
  const p = findProject(pid);
  if (!p) return;
  state.prepForm = { pid, rel, tier: 'auto', focus: '', force: !!force };
  renderPrepModal();
}

/** 首页「接下来处理」的前置工作行：失败/卡住 → 状态弹窗（看日志、重跑）；跑着的 → 进项目/事项页。 */
export function openPrepRun(id) {
  const v = runs().find((x) => x.id === id);
  if (!v) return toast('这一轮前置工作的记录不在了，刷新后再看', 3500);
  if (v.status === 'failed' || v.status === 'stuck') return openPrepStatusModal(v);
  go(v.item_rel ? 'item' : 'proj', { pid: v.project_id, rel: v.item_rel || '' });
}

/** 状态弹窗（首页「接下来处理」的失败/卡住行点进来）：状态、产出、日志末尾、打开会话/重跑。 */
function openPrepStatusModal(v) {
  const ended = v.status === 'failed';
  openModal(`
    ${modalHead(`前置工作 · ${esc(whereOf(v))}`)}
    <div class="modal-body">
      <div class="note"><b>${esc(prepLabel(v))}</b>${v.started_at ? ` · ${esc(timeAgo(Date.parse(v.started_at)))}开始` : ''}</div>
      ${v.status === 'stuck' ? '<div class="note" style="margin-top:6px">工作台不会自动结束它：先打开会话看是不是卡在某一步，确实卡住就在任务管理器里结束该进程，这里会变成「失败」，再点重跑。</div>' : ''}
      ${v.outputs?.length ? `<div class="note" style="margin-top:6px">已写出：${v.outputs.map(esc).join('、')}</div>` : ''}
      ${ended ? `<div style="margin-top:10px"><label>本轮日志（末尾）</label>
        <pre class="note" style="white-space:pre-wrap;word-break:break-all;margin-top:4px;max-height:260px;overflow:auto">${esc(v.log_tail || '（日志里没有这一轮的内容）')}</pre>
        <div class="note">完整日志：${esc(v.log || '')}</div></div>` : ''}
    </div>
    <div class="modal-foot">
      ${ended ? `<button class="btn primary" data-act="prep-rerun" data-id="${esc(v.project_id)}" data-rel="${esc(v.item_rel || '')}">重跑</button>` : ''}
      <button class="btn ${ended ? 'ghost' : 'primary'}" data-act="prep-session" data-id="${esc(v.project_id)}" data-rel="${esc(v.item_rel || '')}" data-at="${esc(v.started_at || '')}">打开会话</button>
      <button class="btn ghost" data-act="prep-item" data-id="${esc(v.project_id)}" data-rel="${esc(v.item_rel || '')}">进入${v.item_rel ? '事项' : '项目'}</button>
      <button class="btn ghost" data-act="modal-close">关闭</button>
    </div>`, { width: 600 });
}

/** 打开这一轮的会话：优先开始之后建的那条，否则该事项/项目最近的一条；不在抽屉里就进项目/事项页。 */
function openPrepSession(pid, rel, startedAt) {
  const p = findProject(pid);
  if (!p) return toast('项目不在了');
  const t0 = Date.parse(startedAt) || 0;
  const ms = (v) => (v > 1e12 ? v : v * 1000); // 索引里的时间可能是秒
  const ws = state.ws?.pid === pid && state.ws.kind === 'ok' ? state.ws : null;
  const all = (Array.isArray(ws?.sessions) ? ws.sessions : p.sessions) || []; // 项目页取全量会话，首页只有最近几条
  const list = all.filter((x) => (x.item_rel || '') === (rel || ''));
  const s = list.filter((x) => t0 && ms(x.created_at || 0) >= t0 - 120000).sort((a, b) => ms(a.created_at) - ms(b.created_at))[0]
    || list.sort((a, b) => ms(b.updated_at || 0) - ms(a.updated_at || 0))[0];
  if (!IN_DRAWER || !s) { closeModal(); toast(s ? '在律所工作台抽屉里才能直接切到会话' : '还没找到这条会话（ZCode 可能还没落库），进项目页看', 3500); return; }
  toInject({ type: 'lawdesk:open-session', root: p.root, task_id: s.task_id });
  toast('正在切换到前置工作的会话…', 1800);
}

async function startPrep(el, extra = {}) {
  const pid = el.dataset.id || '';
  const rel = el.dataset.rel || '';
  const r = await call('prep_start', { project: pid, ...(rel ? { item_rel: rel } : {}), mode: 'interactive', ...extra });
  if (r.prompt) {
    const p = findProject(pid);
    const root = r.root || p?.root || '';
    if (IN_DRAWER && root) {
      toInject({ type: 'lawdesk:new-session', root, ...(rel ? { item_rel: rel } : {}), text: r.prompt });
      // 成没成由注入层落地后提示（填上了 / 没能切到 / 没能填入）：这里只报「已发出」，不提前报成功
      toast(`已生成任务书，正在新开会话并填入任务指令：${r.project_name}${r.item_rel ? ` / ${itemLabel(r.item_rel)}` : ''}`, 5200);
    } else {
      askAISetup(r.prompt);
    }
  } else {
    toast(`前置工作已在后台开始：${r.project_name}${r.item_rel ? ` / ${itemLabel(r.item_rel)}` : ''}`, 5200);
  }
  await refresh({ quiet: true, force: true });
}

on({
  'prep-start': (el) => openPrepModal(el.dataset.id, el.dataset.rel || '', { force: el.dataset.force === '1' }),
  'pp-tier': (el) => { state.prepForm.tier = el.dataset.v; renderPrepModal(); },
  'prep-go': (el) => withBtn(el, async () => {
    // 先取输入再关弹窗：关了输入框就没了
    const pid = el.dataset.id || state.prepForm?.pid || '';
    const rel = el.dataset.rel ?? state.prepForm?.rel ?? '';
    const focus = ($('pp-focus')?.value || '').trim();
    const tier = state.prepForm?.tier || 'auto';
    const force = !!state.prepForm?.force;
    closeModal();
    await startPrep({ dataset: { id: pid, rel } }, { focus, tier, ...(force ? { force: true } : {}) });
  }, { keepOnOk: true }),
  'prep-rerun': (el) => openPrepModal(el.dataset.id, el.dataset.rel || '', { force: true }),
  'prep-log': (el) => withBtn(el, async () => {
    const rel = el.dataset.rel || '';
    openPrepStatusModal(await call('prep_status', { project: el.dataset.id, ...(rel ? { item_rel: rel } : {}) }));
  }),
  'prep-session': (el) => openPrepSession(el.dataset.id, el.dataset.rel || '', el.dataset.at || ''),
  'prep-open-file': (el) => reveal(el.dataset.p),
  'prep-item': (el) => { closeModal(); go(el.dataset.rel ? 'item' : 'proj', { pid: el.dataset.id, rel: el.dataset.rel || '' }); },
});
