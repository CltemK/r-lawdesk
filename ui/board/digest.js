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

/** 单行晨报条专用渲染：过滤内部抓取口径与章节空壳，把最急项和核心要点顺排成干净的一行（杜绝编号列表竖排叠行）。 */
const RE_META_NOISE = /^(?:[一二三四五六七八九十]{1,3}[、.．]\s*)?(?:口径|抓取口径|统计口径|数据口径|时间窗口|邮件窗口|说明)[:：]/;
function renderStripBlocks(blocks) {
  const out = [];
  const listItems = [];
  let skipMetaSec = false;
  for (const b of blocks) {
    if (b.t === 'title') continue;
    if (b.t === 'h') {
      skipMetaSec = RE_META_NOISE.test(b.text);
      continue;
    }
    if (skipMetaSec) continue;
    if (b.t === 'urgent') {
      out.push(`<div class="dg-urgent"><b>最急</b><span title="${esc(b.text)}">${esc(b.text)}</span></div>`);
      continue;
    }
    if (b.t === 'points' || b.t === 'ul') {
      for (const p of b.items) {
        if (!RE_META_NOISE.test(p)) listItems.push(p);
      }
      continue;
    }
    if (b.t === 'num') {
      for (const it of b.items) {
        if (!RE_META_NOISE.test(it.text)) listItems.push(it.text);
      }
      continue;
    }
    if (b.t === 'p' && !RE_META_NOISE.test(b.text)) {
      listItems.push(b.text);
    }
  }
  if (listItems.length) {
    out.push(`<ul class="dg-list">${listItems.slice(0, 6).map((p) => `<li title="${esc(p)}">${esc(p)}</li>`).join('')}</ul>`);
  }
  return out.join('');
}

/** 晨报卡内嵌的「昨日/最近简报」摘要条（首页精简：晨报与简报合一）。结构沿用 #digest / .dg-body / .dg-status，
 *  单行条只展示核心要点并在右侧渐隐，完整内容走全文弹窗；未启用简报功能时整条不出现。 */
export function digestStripHtml() {
  const d = state.data?.digest;
  if (!d?.enabled) return '';
  const runningToday = d.state?.phase === 'running' && d.state?.last_trigger === d.today;
  const raw = d.available ? (d.caption || d.briefing || '') : '';
  const isStale = Boolean(d.available && d.covers_date && d.covers_date !== yesterdayStr());
  const titleText = isStale ? '最近简报' : '昨日简报';
  const stale = isStale
    ? `<span class="dg-note">${cnDate(d.covers_date)}</span>`
    : (d.available && d.covers_date ? `<span class="dg-date-muted">${cnDate(d.covers_date, false)}</span>` : '');
  const body = d.available ? renderStripBlocks(parseBlocks(raw))
    : `<p class="dg-p dg-none">今日简报还没生成${d.state?.phase === 'timeout' ? '（上次生成超时）' : ''}</p>${
      d.state?.phase === 'error' && d.state?.error ? `<p class="dg-p dg-err" title="${esc(d.state.error)}">上次生成失败：${esc(d.state.error)}</p>` : ''}`;
  const refreshTitle = runningToday ? '简报生成中…' : d.today_done ? '重新生成今日简报' : '立即生成今日简报';
  return `
    <div class="br-digest brief-bar" id="digest">
      <div class="bd-head">
        <span class="bd-t">${titleText}</span>${stale}
        ${statusHtml(d, runningToday)}
      </div>
      <div class="dg-body dg-strip"${raw ? ' data-act="dg-full" title="点击查看全文"' : ''}>${body}</div>
      <span class="dg-tools">
        ${raw ? '<button class="dg-more" data-act="dg-full">全文 ›</button>' : ''}
        ${d.available ? '' : '<button class="dg-more" data-act="open-digest-setup">设置 ›</button>'}
        <button class="icon-btn xs" data-act="dg-run" data-force="${d.today_done ? '1' : ''}" ${runningToday ? 'disabled' : ''} title="${refreshTitle}" aria-label="${refreshTitle}">${ICON.refresh}</button>
      </span>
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
      <div class="modal-body"><div class="dg-fulltext">${renderBlocks(parseBlocks(raw))}${d.briefing_truncated ? '<p class="dg-note-full">…（内容较长，完整版请打开简报文件夹查看）</p>' : ''}</div></div>
      <div class="modal-foot">
        ${IN_DRAWER && d.dir ? `<button class="btn ghost" data-act="dg-folder">打开文件夹</button>` : ''}
        ${d.has_png && IN_DRAWER ? `<button class="btn ghost" data-act="dg-png">图卡</button>` : ''}
        <button class="btn ghost" data-act="modal-close">关闭</button>
      </div>`, { width: 760 });
  },
  'dg-png': () => {
    const d = digest();
    const t = helperToken();
    if (!t || !IN_DRAWER) return toast('请在左侧「律所工作台」里查看图卡', 3200);
    openModal(`
      ${modalHead(`简报图卡${d.covers_date ? ` · ${esc(cnDate(d.covers_date))}` : ''}`)}
      <div class="modal-body dg-png-body"><img src="/api/digest.png?t=${encodeURIComponent(t)}" alt="简报图卡" /></div>
      <div class="modal-foot"><button class="btn ghost" data-act="modal-close">关闭</button></div>`, { width: 920 });
  },
  'dg-folder': () => { const d = digest(); if (d.dir) reveal(d.dir, { what: '简报文件夹', okMsg: '已打开简报文件夹' }); },
  'dg-run': async (el) => {
    const t = helperToken();
    if (!t || !IN_DRAWER) return toast('请在左侧「律所工作台」里生成简报', 3200);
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
        toast(j.reason || j.error || '没有发起', 4000);
      }
    } catch (e) {
      toast(`发起失败：${e?.message || e}`, 4000);
    } finally {
      el.disabled = false;
    }
  },
});
