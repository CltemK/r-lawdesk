// 财产保全（2026-11-25 用户提出，仅诉讼类）：
//   我方为请求方（一审原告 / 仲裁申请人，当前或历经阶段任一）→ 提示确认「是否已申请保全」；
//   已申请却没登记查封/冻结期限 → 强提醒（到期不续行＝保全失效）：手动按 R06 登记，
//   或把保全裁定放进 07_法院文件/保全裁定，交给 AI 读取识别后登记。
// 数据来自 projectView.preservation（服务端判定），这里只负责展示与三个动作。

import { askAI, call, esc, findProject, on, toast, withBtn } from './core.js';
import { openDeadlines } from './deadlines.js';
import { refresh } from './nav.js';

/** 项目卡 / 项目页的保全提示块；无需提示时返回空串。 */
export function presBanner(p) {
  const ps = p?.preservation;
  if (!ps) return '';
  const id = esc(p.id);
  if (ps.alert) {
    return `<div class="alert risk-high pres-alert">
      <div class="alert-title">已申请财产保全，但还没登记查封/冻结期限</div>
      <div>冻结银行存款最长 1 年、查封动产 2 年、查封不动产与冻结其他财产权 3 年，到期前不申请续行，保全即失效。</div>
      <div class="pres-ops">
        <button class="btn xs primary" data-act="pres-dl" data-id="${id}">登记保全期限</button>
        <button class="btn xs outline" data-act="pres-ai" data-id="${id}" title="把保全裁定放进右侧文件夹后，让 AI 读取裁定、识别财产类型与实施日并登记">让 AI 读保全裁定</button>
        <button class="btn xs ghost" data-act="pv-reveal" data-p="${esc(ps.abs_dir)}" title="${esc(ps.abs_dir)}">打开 ${esc(ps.dir)}</button>
        <button class="btn xs ghost" data-act="pres-set" data-id="${id}" data-v="not_applied" title="点错了：改回未申请">未申请</button>
      </div>
    </div>`;
  }
  if (ps.prompt) {
    return `<div class="alert pres-ask">
      <div class="alert-title">我方为请求方：是否已申请财产保全？</div>
      <div class="pres-ops">
        <button class="btn xs primary" data-act="pres-set" data-id="${id}" data-v="applied">已申请保全</button>
        <button class="btn xs ghost" data-act="pres-set" data-id="${id}" data-v="not_applied">未申请</button>
      </div>
    </div>`;
  }
  return '';
}

/** 项目页信息栏里的一行保全状态（已答过时显示，可改）。 */
export function presFact(p) {
  const ps = p?.preservation;
  if (!ps || ps.applied === null || ps.alert) return '';
  const id = esc(p.id);
  return ps.applied
    ? `<dt>保全</dt><dd>已申请 · 在册期限 ${ps.deadlines} 条 <button class="chip-btn" data-act="pres-dl" data-id="${id}">登记</button><button class="chip-btn" data-act="pv-reveal" data-p="${esc(ps.abs_dir)}">裁定文件夹</button><button class="chip-btn" data-act="pres-set" data-id="${id}" data-v="not_applied">改为未申请</button></dd>`
    : `<dt>保全</dt><dd>未申请 <button class="chip-btn" data-act="pres-set" data-id="${id}" data-v="applied">改为已申请</button></dd>`;
}

on({
  'pres-set': (el) => withBtn(el, async () => {
    const r = await call('project_update', { project: el.dataset.id, preservation: el.dataset.v });
    const ps = r.project.preservation;
    toast(ps?.applied ? `已记为申请保全；请登记查封/冻结期限，或把保全裁定放进 ${ps.dir}` : '已记为未申请保全', 4500);
    refresh({ quiet: true, force: true });
  }, { keepOnOk: true }),
  'pres-dl': (el) => openDeadlines(el.dataset.id, { rule: 'R06' }),
  'pres-ai': (el) => {
    const p = findProject(el.dataset.id);
    if (!p?.preservation) return;
    askAI(`请读取项目「${p.name}」（id=${p.id}）保全裁定文件夹里的保全裁定及协助执行回执：${p.preservation.abs_dir}\n` +
      '逐项识别被查封/冻结/扣押的财产，按财产类型（银行存款 / 动产 / 不动产 / 其他财产权）和各自的实施之日（以回执或查封笔录为准，裁定日不等于实施日），' +
      '用 deadline_save（rule=R06，asset=财产类型，event_date=实施之日）逐类登记期限；识别不出实施日的先列给我确认，不要猜。登记完列出清单，并提醒我回原件核对后标记已核验。');
  },
});
