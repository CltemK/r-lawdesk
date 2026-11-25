// 首页「昨日简报」卡：展示「每日邮件微信简报」自动化任务的产物（昨日微信+邮件工作摘要），
// 与期限日历、近期议程并排。正文统一走结构化渲染（节标题/最急/要点/列表/编号/段落），
// 兼容旧固定格式与新详版；卡体限高，超出部分底部渐隐，点击看排版好的全文弹窗（不再是纯文本堆砌）。

import {
  DOTS, ICON, IN_DRAWER, cnDate, esc, helperToken, on, reveal, state, timeAgo, toast,
} from './core.js';
import { modalHead, openModal } from './modal.js';

/** 昨天（本地时区）。 */
function yesterdayStr() {
  const d = new Date();
  d.setDate(d.getDate() - 1);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

// ---------------------------------------------------------------- 结构化解析与渲染
// 简报是纯文本，但读的时候要按版式读：旧固定格式（【标题】+ 最急：… / 要点：a；b；c。），
// 新详版（【标题】/ 一、二、… 节标题 / - 列表 / 1. 编号长段 / 空行分段），以及自由文本。
// 统一拆成块再渲染，卡内与全文弹窗共用；认不出的行一律按段落，不丢字。
const RE_TITLE = /^【[^】]{1,60}】$/;
const RE_SEC = /^[一二三四五六七八九十]{1,3}[、.．]/;
const RE_BULLET = /^[-•■●·]\s*/;
const RE_NUM = /^\d{1,2}[.、)）]\s*/;

function parseBlocks(raw) {
  const lines = String(raw || '').replace(/\r\n?/g, '\n').split('\n');
  const blocks = [];
  let list = null;
  const flushList = () => { if (list) { blocks.push(list); list = null; } };
  for (const line0 of lines) {
    const line = line0.trim();
    if (!line) { flushList(); continue; }
    let m;
    if (RE_TITLE.test(line)) { flushList(); blocks.push({ t: 'title', text: line.slice(1, -1) }); continue; }
    if (RE_SEC.test(line)) { flushList(); blocks.push({ t: 'h', text: line }); continue; }
    if ((m = /^最急[:：]\s*(.+)$/.exec(line))) { flushList(); blocks.push({ t: 'urgent', text: m[1] }); continue; }
    if ((m = /^要点[:：]\s*(.+)$/.exec(line))) {
      flushList();
      list = { t: 'points', items: m[1].split(/[；;]/).map((s) => s.trim().replace(/。$/, '')).filter(Boolean) };
      continue;
    }
    if (RE_BULLET.test(line)) {
      const text = line.replace(RE_BULLET, '');
      if (!list || list.t !== 'ul') { flushList(); list = { t: 'ul', items: [] }; }
      list.items.push(text);
      continue;
    }
    if ((m = RE_NUM.exec(line))) {
      if (!list || list.t !== 'num') { flushList(); list = { t: 'num', items: [] }; }
      list.items.push({ n: m[0].replace(/[.、)）\s]+$/, ''), text: line.slice(m[0].length) });
      continue;
    }
    flushList();
    blocks.push({ t: 'p', text: line });
  }
  flushList();
  return blocks;
}

/** 块 → HTML。卡内裁剪靠 CSS 作用域（.dg-body 内两三行截断），弹窗内不裁剪。 */
function renderBlocks(blocks, { skipTitle = false } = {}) {
  const out = [];
  for (const b of blocks) {
    if (b.t === 'title') {
      if (!skipTitle) out.push(`<div class="dg-title">${esc(b.text)}</div>`);
    } else if (b.t === 'h') {
      out.push(`<div class="dg-h" title="${esc(b.text)}">${esc(b.text)}</div>`);
    } else if (b.t === 'urgent') {
      out.push(`<div class="dg-urgent"><b>最急</b><span title="${esc(b.text)}">${esc(b.text)}</span></div>`);
    } else if (b.t === 'points' || b.t === 'ul') {
      out.push(`<ul class="dg-list">${b.items.map((p) => `<li title="${esc(p)}">${esc(p)}</li>`).join('')}</ul>`);
    } else if (b.t === 'num') {
      out.push(`<ul class="dg-list dg-num">${b.items.map((it) => `<li title="${esc(it.text)}"><i>${esc(it.n)}</i>${esc(it.text)}</li>`).join('')}</ul>`);
    } else {
      out.push(`<p class="dg-p">${esc(b.text)}</p>`);
    }
  }
  return out.join('');
}

/** 状态：安静的行动内点标（与侧栏/看板的状态语言一致），不做胶囊。 */
function statusHtml(d, runningToday) {
  if (d.today_done) return '<span class="dg-status ok"><span class="status-dot" data-kind="ok"></span>今日已出</span>';
  if (runningToday) return `<span class="dg-status run">${DOTS} 生成中${d.state?.started_at ? ` · ${timeAgo(d.state.started_at)}` : ''}</span>`;
  return '<span class="dg-status warn"><span class="status-dot" data-kind="warn"></span>今日未生成</span>';
}

/** 未出产物时的原因提示：上轮失败原因（触发器写入 state.error）＋「检查依赖」入口（进设置页简报依赖面板）。 */
function whyNoneHtml(d) {
  const err = d.state?.phase === 'error' && d.state?.error ? esc(d.state.error) : '';
  return `<span class="dg-why">${err ? `<span class="dg-err" title="${err}">${err}</span>` : ''}<button class="dg-more" data-act="open-digest-setup" title="查看简报需要的自动化任务、himalaya 邮件与微信工具是否就绪">检查依赖 ›</button></span>`;
}

/** 简报卡（无 digest 配置时整卡隐藏，首页零污染）。卡体限高＋底部渐隐，点击看全文。 */
export function digestCardHtml() {
  const d = state.data?.digest;
  if (!d?.enabled) return '';
  const runningToday = d.state?.phase === 'running' && d.state?.last_trigger === d.today;
  const raw = d.available ? (d.caption || d.briefing || '') : '';
  const stale = d.available && d.covers_date && d.covers_date !== yesterdayStr()
    ? `<div class="dg-note">简报截至 ${cnDate(d.covers_date)}，未覆盖昨日</div>` : '';

  let body;
  if (!d.available) {
    body = `<div class="dg-empty">${ICON.inbox}
      <p>今日简报还没生成${d.state?.phase === 'timeout' ? '<br/>（上轮超时未出产物）' : ''}</p>${whyNoneHtml(d)}</div>`;
  } else {
    body = renderBlocks(parseBlocks(raw), { skipTitle: true });
  }

  const refreshTitle = runningToday ? '简报生成中…' : d.today_done ? '重新生成今日简报' : '立即生成今日简报';
  const foot = `
    <div class="dg-foot">
      ${raw ? '<button class="dg-more" data-act="dg-full">查看全文 ›</button>' : ''}
      <span class="dg-tools">
        ${IN_DRAWER && d.dir ? `<button class="icon-btn xs" data-act="dg-folder" title="打开简报产物文件夹">${ICON.folder}</button>` : ''}
        ${d.has_png && IN_DRAWER ? `<button class="icon-btn xs" data-act="dg-png" title="查看图卡">${ICON.image}</button>` : ''}
        <button class="icon-btn xs" data-act="dg-run" data-force="${d.today_done ? '1' : ''}" ${runningToday ? 'disabled' : ''} title="${refreshTitle}">${ICON.refresh}</button>
      </span>
    </div>`;
  return `
    <section class="card digest" id="digest">
      <div class="card-title">昨日简报<span class="muted">${d.covers_date ? cnDate(d.covers_date) : '微信 · 邮件'}</span>${statusHtml(d, runningToday)}</div>
      ${stale}
      <div class="dg-body"${raw ? ' data-act="dg-full" title="点击查看全文"' : ''}>${body}</div>
      ${foot}
    </section>`;
}

/** 晨报卡内嵌的「昨日简报」摘要条（首页精简：晨报与简报合一）。结构沿用 #digest / .dg-body / .dg-status，
 *  卡内只露前两三行（底部渐隐），完整内容走全文弹窗；未启用简报功能时整条不出现。 */
export function digestStripHtml() {
  const d = state.data?.digest;
  if (!d?.enabled) return '';
  const runningToday = d.state?.phase === 'running' && d.state?.last_trigger === d.today;
  const raw = d.available ? (d.caption || d.briefing || '') : '';
  const stale = d.available && d.covers_date && d.covers_date !== yesterdayStr()
    ? `<span class="dg-note">截至 ${cnDate(d.covers_date)}</span>` : '';
  const body = d.available ? renderBlocks(parseBlocks(raw), { skipTitle: true })
    : `<p class="dg-p dg-none">今日简报还没生成${d.state?.phase === 'timeout' ? '（上轮超时未出产物）' : ''}</p>${
      d.state?.phase === 'error' && d.state?.error ? `<p class="dg-p dg-err" title="${esc(d.state.error)}">上次触发失败：${esc(d.state.error)}</p>` : ''}`;
  const refreshTitle = runningToday ? '简报生成中…' : d.today_done ? '重新生成今日简报' : '立即生成今日简报';
  return `
    <div class="br-digest" id="digest">
      <div class="bd-head">
        <span class="bd-t">昨日简报</span><span class="bd-date">${d.covers_date ? cnDate(d.covers_date) : '微信 · 邮件'}</span>${stale}
        ${statusHtml(d, runningToday)}
        <span class="dg-tools">
          ${raw ? '<button class="dg-more" data-act="dg-full">全文 ›</button>' : ''}
          ${d.available ? '' : '<button class="dg-more" data-act="open-digest-setup" title="查看简报需要的自动化任务、himalaya 邮件与微信工具是否就绪">检查依赖 ›</button>'}
          ${IN_DRAWER && d.dir ? `<button class="icon-btn xs" data-act="dg-folder" title="打开简报产物文件夹">${ICON.folder}</button>` : ''}
          ${d.has_png && IN_DRAWER ? `<button class="icon-btn xs" data-act="dg-png" title="查看图卡">${ICON.image}</button>` : ''}
          <button class="icon-btn xs" data-act="dg-run" data-force="${d.today_done ? '1' : ''}" ${runningToday ? 'disabled' : ''} title="${refreshTitle}">${ICON.refresh}</button>
        </span>
      </div>
      <div class="dg-body dg-strip"${raw ? ' data-act="dg-full" title="点击查看全文"' : ''}>${body}</div>
    </div>`;
}

/** home 渲染后量一次卡体：内容超过限高就挂 dg-clipped（底部渐隐提示有更多）。 */
export function digestAfterRender() {
  const el = document.querySelector('#digest .dg-body');
  if (!el) return;
  requestAnimationFrame(() => {
    if (!el.isConnected) return;
    el.classList.toggle('dg-clipped', el.scrollHeight > el.clientHeight + 2);
  });
}

function digest() { return state.data?.digest || {}; }

on({
  'dg-full': () => {
    const d = digest();
    const raw = d.briefing || d.caption;
    if (!raw) return;
    openModal(`
      ${modalHead(`昨日简报全文${d.covers_date ? ` · ${esc(cnDate(d.covers_date))}` : ''}`)}
      <div class="modal-body"><div class="dg-fulltext">${renderBlocks(parseBlocks(raw))}${d.briefing_truncated ? '<p class="dg-note-full">…（超长截断，完整版见产物文件）</p>' : ''}</div></div>
      <div class="modal-foot"><button class="btn ghost" data-act="modal-close">关闭</button></div>`, { width: 760 });
  },
  'dg-png': () => {
    const d = digest();
    const t = helperToken();
    if (!t || !IN_DRAWER) return toast('图卡只在工作台抽屉里查看', 3200);
    openModal(`
      ${modalHead(`简报图卡${d.covers_date ? ` · ${esc(cnDate(d.covers_date))}` : ''}`)}
      <div class="modal-body dg-png-body"><img src="/api/digest.png?t=${encodeURIComponent(t)}" alt="简报图卡" /></div>
      <div class="modal-foot"><button class="btn ghost" data-act="modal-close">关闭</button></div>`, { width: 920 });
  },
  'dg-folder': () => { const d = digest(); if (d.dir) reveal(d.dir, { what: '简报文件夹', okMsg: '已打开简报产物文件夹' }); },
  'dg-run': async (el) => {
    const t = helperToken();
    if (!t || !IN_DRAWER) return toast('生成只在工作台抽屉里发起', 3200);
    el.disabled = true;
    try {
      const r = await fetch('/api/digest-run', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-lawdesk-token': t },
        body: JSON.stringify({ force: el.dataset.force === '1' }),
      });
      const j = await r.json().catch(() => ({}));
      if (j.action === 'triggered') {
        toast('已发起简报生成，完成后自动刷新', 4000);
        // 乐观置为生成中，正式状态等 6 秒轮询带回
        const d = digest();
        d.state = { ...(d.state || {}), phase: 'running', last_trigger: d.today };
      } else if (j.reason === 'dry-run') {
        toast('dry-run', 3000);
      } else {
        toast(j.reason || j.error || '没有触发', 4000);
      }
    } catch (e) {
      toast(`发起失败：${e?.message || e}`, 4000);
    } finally {
      el.disabled = false;
    }
  },
});
