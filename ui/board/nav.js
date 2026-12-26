// 导航：统一渲染入口、6 秒轮询刷新、视图切换（导航栈 + 返回键）、头部面包屑、位置记忆（切走再回来接着用）。

// ---------------------------------------------------------------- 数据刷新

import {
  $, CAT_ICON, CAT_LABEL, ICON, IN_DRAWER, call, catKey, esc, findProject, isTyping, on, pathKey, reducedMotion, renderSafe, setHtml, showErr, state,
  toInject, todayStr,
} from './core.js';
import { closeModal, modalOpen } from './modal.js';
import { renderItemPage, renderProjectPage } from './focus.js';
import { renderHome } from './home.js';
import { openIntake, pokeIntake, renderIntakeTab } from './intake.js';
import { renderKbView } from './kb.js';
import { noticeDrafts } from './mail.js';
import { noticePreps } from './prep.js';
import { filtered, renderProjectList, renderProjectsTab } from './projects.js';
import { renderRadarView } from './bid-radar.js';
import { renderSetup } from './settings.js';

export async function refresh({ quiet = false, force = false } = {}) {
  if (state.busy && quiet && !force) return;
  try {
    state.data = await call('board_data', {});
    showErr('');
    noticeDrafts(); // 首轮初稿刚跑完/失败 → 提示一条
    noticePreps(); // 前置工作刚跑完/失败 → 提示一条
    restoreLocation(); // 首次拿到数据：先回到上次停的页面，再渲染（否则会先闪一下首页）
    applyResume(); // 早到的「回到工作台」请求：数据到了，现在处理
  } catch (e) {
    if (!quiet) showErr(`读取失败：${e.message}`);
    return;
  }
  renderSafe(() => {
    renderCrumb();
    if (!state.data.configured) {
      renderSetup();
      return;
    }
    if (state.settings) return;
    if (state.view === 'kb' || state.view === 'radar') return;
    if (state.view === 'item') { if (!isTyping()) renderItemPage(); return; }
    if (state.view === 'proj') { if (!isTyping()) renderProjectPage(); return; }
    if (state.view === 'home') { if (!state.calDay) state.calDay = todayStr(); renderHome(); return; }
    if (state.catTab === 'projects') { if (!isTyping()) renderProjectList(); return; }
    if ((!quiet || force) && (!state.intake || state.intakeCat !== state.cat)) openIntake(state.cat);
    else if (!isTyping()) {
      renderIntakeTab();
      // 显式刷新/导航（非轮询）顺手静默重扫：快照可能早于新建项目/新收文件（0.4.37）
      if (!quiet || force) pokeIntake(state.cat);
    }
  });
}

// ---------------------------------------------------------------- 导航（v0.5：看板首页 → 四个分类；文件归集挂在分类下）

/** 统一渲染入口：首页看板 / 项目沉浸页 / 常法事项页 / 分类页（项目 | 文件归集）/ 设置。 */
export function render() {
  renderCrumb();
  if (!state.data?.configured) return renderSetup();
  if (state.settings) return renderSetup(true);
  saveLocation(); // 每次渲染顺手记位置（没变不写）：覆盖 go/goBack 之外直接改 state 的入口
  if (state.view === 'kb') return renderKbView();
  if (state.view === 'radar') return renderRadarView();
  if (state.view === 'item') return renderItemPage();
  if (state.view === 'proj') return renderProjectPage();
  if (state.view === 'home') return renderHome();
  if (state.catTab === 'intake') {
    if (state.intake && state.intakeCat === state.cat && state.intake.kind !== 'busy') {
      renderIntakeTab();
      pokeIntake(state.cat); // 切回归集页即静默重扫（0.4.37）：期间新建的项目/事项、新放的文件都能进来
    } else openIntake(state.cat);
    return;
  }
  renderProjectsTab();
}

/** B+A 视图切换：取消 3D 翻屏重动画与 200ms 延迟，切页利落即达。 */
function renderWithFlip() {
  render();
}

export function go(view, { cat, tab, openId, pid, rel } = {}, { push = true } = {}) {
  state.locDone = true; // 用户已经在导航：首次加载不再拿「上次位置」覆盖
  const changed = view !== state.view || (cat && cat !== state.cat) || (pid && pid !== state.projId) || (tab && tab !== state.catTab);
  if (push && view !== state.view) pushNav();
  state.settings = false;
  state.menu = null;
  // 进分类页（从别处进入，或侧栏换到另一分类）先清残留搜索词：state.query 是跨分类共享的，
  // 不清的话上一次在别的分类页输过的词会悄悄过滤新分类的列表——用户看到「项目 6 却只显示一个」。
  const enteringCat = view === 'cat' && (state.view !== 'cat' || (cat && cat !== state.cat));
  state.view = view;
  if (cat) state.cat = cat;
  if (tab) state.catTab = tab;
  if (pid && pid !== state.projId) state.itemQuery = '';
  if (pid) state.projId = pid;
  if (view === 'item') state.itemRel = rel || state.itemRel;
  else if (view !== 'proj') state.itemRel = '';
  if (view === 'cat' && !CAT_LABEL[state.cat]) state.cat = 'litigation';
  if (enteringCat) state.query = '';
  if (openId) {
    state.open = new Set([openId]);
    state.query = '';
    const p = findProject(openId);
    if (p && !filtered().some((x) => x.id === openId)) state.status = 'all';
  }
  syncGeom();
  if (changed) renderWithFlip(); else render();
  window.scrollTo({ top: 0 });
  if (openId) requestAnimationFrame(() => document.querySelector(`.item[data-id="${CSS.escape(openId)}"]`)?.scrollIntoView({ block: 'center' }));
}

/** 导航栈快照（0.4.24）：返回键按「来路」回退。 */
function pushNav() {
  const snap = { view: state.view, cat: state.cat, catTab: state.catTab, projId: state.projId, itemRel: state.itemRel };
  const top = state.nav[state.nav.length - 1];
  if (top && top.view === snap.view && top.cat === snap.cat && top.projId === snap.projId && top.itemRel === snap.itemRel) return;
  state.nav.push(snap);
  if (state.nav.length > 16) state.nav.shift();
}

/** 返回键（0.4.24）：弹栈恢复上一视图；栈空走 fallback（不再压栈——返回语义不产生新历史）。 */
function goBack(fallback = 'home') {
  state.locDone = true;
  const prev = state.nav.pop();
  if (!prev) return go(fallback, fallback === 'proj' ? { pid: state.projId } : {}, { push: false });
  const changed = prev.view !== state.view || prev.projId !== state.projId;
  state.settings = false;
  state.menu = null;
  Object.assign(state, { view: prev.view, cat: prev.cat, catTab: prev.catTab, projId: prev.projId, itemRel: prev.itemRel });
  if (state.view === 'cat' && !CAT_LABEL[state.cat]) state.cat = 'litigation';
  syncGeom();
  if (changed) renderWithFlip(); else render();
  window.scrollTo({ top: 0 });
}

// ---------------------------------------------------------------- 位置记忆（2026-12-09）
// 切到会话再点侧栏「律所工作台」回来，要回到刚才的项目/事项页，而不是每次都被打回首页。
// 位置写两处：localStorage（同源面板重载即恢复）与服务端 ui.json 的 panel.last_location
// （抽屉宿主换端口、Antigravity 这类隔离 origin 的 iframe 重载时 localStorage 会丢，服务端那份还在）。
// 只存视图与项目/事项标识，不存材料内容。

const LOC_KEY = 'lawdesk.loc.v1';
let locSig = '';
let locTimer = 0;

/** 记下当前停在哪个页面；位置没变不写。 */
export function saveLocation() {
  const loc = { view: state.view, cat: state.cat, catTab: state.catTab, projId: state.projId, itemRel: state.itemRel, at: Date.now() };
  const sig = JSON.stringify({ ...loc, at: 0 });
  if (sig === locSig) return;
  locSig = sig;
  try { localStorage.setItem(LOC_KEY, JSON.stringify(loc)); } catch { /* */ }
  clearTimeout(locTimer);
  locTimer = setTimeout(() => call('ui_prefs', { last_location: loc }).catch(() => {}), 500); // 防抖：连续导航只同步最后一次
}

function savedLocation() {
  try {
    const l = JSON.parse(localStorage.getItem(LOC_KEY) || 'null');
    return l && typeof l.view === 'string' ? l : null;
  } catch { return null; }
}

/** 面板首次拿到数据时恢复上次位置：取本地与服务端里较新的那份；项目还在才回得去，否则留在首页。
 *  事项是否还在由 renderItemPage 拿到清单后兜底（已删除则退回项目页）。 */
export function restoreLocation() {
  if (state.locDone) return;
  state.locDone = true;
  const remote = state.remoteLoc && typeof state.remoteLoc.view === 'string' ? state.remoteLoc : null;
  const loc = [savedLocation(), remote].filter(Boolean).sort((a, b) => (Number(b.at) || 0) - (Number(a.at) || 0))[0];
  if (!loc) return;
  const p = loc.projId ? findProject(loc.projId) : null;
  if (loc.view === 'cat' && CAT_LABEL[loc.cat]) {
    state.view = 'cat';
    state.cat = loc.cat;
    state.catTab = 'projects';
  } else if ((loc.view === 'proj' || loc.view === 'item') && p && p.status !== 'closed') {
    state.view = loc.view;
    state.projId = p.id;
    state.itemRel = loc.view === 'item' ? String(loc.itemRel || '') : '';
  } else return;
  syncGeom();
}

/** 点侧栏标题「律所工作台」回到工作台（注入层 lawdesk:resume，带当前会话所在的工作区）：
 *  面板停在首页、而当前会话属于某个案件 → 直达该案件项目页；停在别的页面（上次的分类/项目/事项）就原样不动。
 *  位置本身由面板自己记（见上），这条只负责「首页时直达当前案」。序号与 focus-case / go-home 共用一套去重。 */
export function resumeAt(root, seq = 0) {
  if (seq && seq <= state.msgSeq) return;
  if (state.view !== 'home' || state.settings) { if (seq) state.msgSeq = seq; return; } // 已在具体页面：原样不动，序号照记（同一条的补发不会在稍后回到首页时把人拽走）
  const key = pathKey(root);
  const p = key ? (state.data?.projects || []).find((x) => pathKey(x.root) === key) : null;
  if (!p) return;
  if (seq) state.msgSeq = seq;
  if (modalOpen()) closeModal();
  go('proj', { pid: p.id }, { push: false });
}

/** 首轮数据到达后处理早到的「回到工作台」请求：首次打开抽屉时面板还在加载，请求到了数据没到，先记着，这时候再办。 */
export function applyResume() {
  const req = state.resumeReq;
  if (!req) return;
  state.resumeReq = null;
  resumeAt(req.root, req.seq);
}

/** 全屏专注（0.4.22 定案：进专注页自动全屏）：面板→注入层 lawdesk:geom（宿主页通配转发，幂等无需序号）。 */
function syncGeom() {
  if (IN_DRAWER) toInject({ type: 'lawdesk:geom', full: state.view === 'proj' || state.view === 'item' });
}

/** 事项相对路径 → 显示名（末级目录去 YYMMDD_ 日期前缀）。 */
export function itemLabel(rel, fallback = '事项') {
  return String(rel || '').split('/').pop()?.replace(/^\d{6}_/, '') || fallback;
}

/** 返回键将回到的页面名（面包屑文案跟随实际去向，不再写死「看板」）。 */
function backLabel() {
  const prev = state.nav[state.nav.length - 1];
  if (!prev || prev.view === 'home') return '看板';
  if (prev.view === 'cat') return CAT_LABEL[prev.cat] || '看板';
  if (prev.view === 'proj') return findProject(prev.projId)?.name || '项目';
  if (prev.view === 'item') return itemLabel(prev.itemRel);
  return '看板';
}

/** 头部左侧：简洁原生应用面包屑（‹ 上一页 / 当前页 + 克制元信息）。 */
export function renderCrumb() {
  const el = $('crumb');
  if (!el) return;
  const logo = '<span class="brand-mark crumb-logo">案</span>';
  const back = (to = '') => {
    const label = backLabel();
    return `<button class="crumb-back" data-act="go-back"${to ? ` data-to="${to}"` : ''} title="返回${esc(label)}">‹ ${esc(label)}</button><span class="crumb-sep">/</span>`;
  };
  const projects = state.data?.projects || [];
  let html;
  if (state.settings) {
    html = `${logo}<div class="crumb-title"><button class="crumb-back" data-act="close-settings" title="返回">‹ 返回</button><span class="crumb-sep">/</span><b class="ct-main crumb-cur">设置</b></div>`;
  } else if (state.view === 'kb' && state.data?.configured) {
    html = `${logo}<div class="crumb-title">${back()}<b class="ct-main crumb-cur">本地知识库</b></div>`;
  } else if (state.view === 'radar' && state.data?.configured) {
    html = `${logo}<div class="crumb-title">${back()}<b class="ct-main crumb-cur">招投标雷达</b></div>`;
  } else if (state.view === 'cat' && state.data?.configured) {
    const activeN = projects.filter((p) => catKey(p.category) === state.cat && p.status === 'active').length;
    html = `${logo}<div class="crumb-title">${back()}<span class="cat-dot" style="background:var(--cat-${state.cat})"></span><b class="ct-main crumb-cur">${CAT_LABEL[state.cat]}</b><span class="ct-meta tabular">${activeN} 在办</span></div>`;
  } else if (state.view === 'item' && state.data?.configured) {
    const p = findProject(state.projId);
    html = `${logo}<div class="crumb-title">${back('proj')}<span class="ct-parent" title="${esc(p?.name || '')}">${esc(p?.name || '')}</span><span class="crumb-sep">/</span><b class="ct-main crumb-cur proj-crumb" title="${esc(state.itemRel)}">${esc(itemLabel(state.itemRel))}</b></div>`;
  } else if (state.view === 'proj' && state.data?.configured) {
    const p = findProject(state.projId);
    html = `${logo}<div class="crumb-title">${back()}<span class="cat-dot" style="background:var(--cat-${catKey(p?.category)})"></span><b class="ct-main crumb-cur proj-crumb" title="${esc(p?.name || '')}">${esc(p?.name || '项目')}</b></div>`;
  } else if (state.data?.configured) {
    const now = new Date();
    const t = todayStr();
    html = `${logo}<div class="crumb-title">${ICON.grid}<b class="ct-main crumb-cur">概览看板</b><span class="crumb-sep">/</span><span class="ct-meta tabular">${Number(t.slice(5, 7))}月${Number(t.slice(8, 10))}日 周${'日一二三四五六'[now.getDay()]}</span></div>`;
  } else {
    html = `${logo}<b class="brand-name">律所案台</b>`;
  }
  setHtml(el, html);
  renderRail();
}

/** 左侧结构化桌面导航栏（220px，对标 Twenty NavigationDrawer + Plane Sidebar）。 */
export function renderRail() {
  const el = $('rail');
  if (!el) return;
  if (!el.dataset.built) {
    el.dataset.built = '1';
    el.innerHTML = `
      <div class="rail-brand">
        <button class="rail-logo" data-act="go-home" title="回到概览看板">案</button>
        <div class="rail-brand-text"><b>律所案台</b><span>LawDesk</span></div>
      </div>
      <button class="rail-search" data-act="open-search" title="快速跳转与搜索（Ctrl/⌘+K）">
        ${ICON.search}<span>快速跳转…</span><kbd>⌘K</kbd>
      </button>
      <div class="rail-sec">工作区</div>
      <div class="rail-group">
        <button class="rail-btn" data-k="home" data-act="go-home" title="概览看板" aria-label="概览看板">${ICON.grid}<span class="rb-label">概览看板</span><i class="rb-dot"></i></button>
        <button class="rail-btn" data-k="cal" data-act="open-cal" title="期限日程" aria-label="期限日程">${ICON.calendar}<span class="rb-label">期限日程</span><i class="rb-dot"></i></button>
      </div>
      <div class="rail-sec">业务卷宗</div>
      <div class="rail-group">
        ${['litigation', 'counsel', 'special', 'other'].map((k) =>
          `<button class="rail-btn" data-k="${k}" data-act="go-cat" data-cat="${k}" title="${CAT_LABEL[k]}" aria-label="${CAT_LABEL[k]}" style="--tc:var(--cat-${k})">${CAT_ICON[k]}<span class="rb-label">${CAT_LABEL[k]}</span><i class="rb-dot"></i><span class="rb-cnt tabular" data-cnt="${k}"></span></button>`).join('')}
      </div>
      <div class="rail-sec">情报与知识</div>
      <div class="rail-group">
        <button class="rail-btn" data-k="radar" data-act="go-radar" title="招投标雷达" aria-label="招投标雷达">${ICON.radar}<span class="rb-label">招投标雷达</span><i class="rb-dot"></i></button>
        <button class="rail-btn" data-k="kb" data-act="go-kb" title="本地知识库" aria-label="本地知识库">${ICON.book}<span class="rb-label">本地知识库</span><i class="rb-dot"></i></button>
      </div>
      <div class="rail-foot">
        <button class="rail-btn" data-k="settings" data-act="rail-settings" title="设置" aria-label="设置">${ICON.gear}<span class="rb-label">工作台设置</span><i class="rb-dot"></i></button>
      </div>`;
  }
  const cur = state.settings ? 'settings' : ['home', 'kb', 'radar'].includes(state.view) ? state.view
    : state.view === 'cat' ? state.cat : catKey(findProject(state.projId)?.category);
  const projects = state.data?.projects || [];
  el.querySelectorAll('.rail-btn').forEach((b) => {
    const k = b.dataset.k;
    b.classList.toggle('on', k === cur);
    const cntEl = b.querySelector('.rb-cnt');
    if (k === 'home' || k === 'cal' || k === 'radar' || k === 'kb' || k === 'settings') {
      if (k === 'cal') {
        const openDls = projects.filter((p) => p.status !== 'closed')
          .flatMap((p) => (p.deadlines || []).filter((d) => p.category === 'litigation' || d?.source === 'manual' || !!d?.verified))
          .filter((d) => (!d.status || d.status === 'open') && d.days_left !== null);
        const overdueN = openDls.filter((d) => d.days_left < 0).length;
        const soonN = openDls.filter((d) => d.days_left >= 0 && d.days_left <= 7).length;
        b.dataset.hot = overdueN ? 'urgent' : soonN ? 'warn' : '';
        b.title = overdueN ? `期限日程（${overdueN} 项已逾期${soonN ? `，${soonN} 项 7 日内临近` : ''}）`
          : soonN ? `期限日程（${soonN} 项 7 日内临近）` : '期限日程';
      } else {
        b.dataset.hot = '';
      }
      return;
    }
    const ps = projects.filter((p) => catKey(p.category) === k);
    const activeN = ps.filter((p) => p.status === 'active').length;
    if (cntEl) cntEl.textContent = activeN ? String(activeN) : '';
    const hot = ps.some((p) => p.running) ? 'run' : ps.some((p) => p.unread) ? 'ok' : (state.data?.staging_pending?.[k] ? 'warn' : '');
    b.dataset.hot = hot;
  });
}

on({
  'go-home': () => { state.nav.length = 0; go('home', {}, { push: false }); }, // 明确「回看板」＝清导航栈
  'go-back': (el) => goBack(el?.dataset?.to || 'home'),
  'go-cat': (el) => go('cat', { cat: el.dataset.cat, tab: el.dataset.tab || 'projects' }),
  'go-kb': () => go('kb', {}),
  'go-radar': () => go('radar', {}),
  'cat-tab': (el) => { state.catTab = el.dataset.v; render(); },
  'focus-proj': (el) => { const p = findProject(el.dataset.id); if (p) go('proj', { pid: p.id }); },
  'go-item': (el) => go('item', { pid: el.dataset.id, rel: el.dataset.rel }),
  'rail-settings': () => { state.settings = !state.settings; state.menu = null; renderWithFlip(); },
  'open-settings': (el) => { state.settings = true; state.setTab = el?.dataset?.tab || state.setTab; state.menu = null; renderWithFlip(); },
});
