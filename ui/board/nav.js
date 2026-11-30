// 导航：统一渲染入口、6 秒轮询刷新、视图切换（导航栈 + 返回键）、头部面包屑。

// ---------------------------------------------------------------- 数据刷新

import {
  $, CAT_ICON, CAT_LABEL, ICON, IN_DRAWER, call, catKey, esc, findProject, isTyping, on, reducedMotion, renderSafe, setHtml, showErr, state,
  toInject, todayStr,
} from './core.js';
import { renderItemPage, renderProjectPage } from './focus.js';
import { renderHome } from './home.js';
import { openIntake, pokeIntake, renderIntakeTab } from './intake.js';
import { noticeDrafts } from './mail.js';
import { filtered, renderProjectList, renderProjectsTab } from './projects.js';
import { renderSetup } from './settings.js';

export async function refresh({ quiet = false, force = false } = {}) {
  if (state.busy && quiet && !force) return;
  try {
    state.data = await call('board_data', {});
    showErr('');
    noticeDrafts(); // 首轮初稿刚跑完/失败 → 提示一条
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

/** Atlas 3D 翻屏（2026-11-25 落地）：视图切换时白板旋出→换内容→旋入；轮询刷新不触发。
 *  快速连点由 flipTimer 收敛（只保留最后一次），reduced-motion 直接渲染。 */
let flipTimer = 0;
function renderWithFlip() {
  const sheet = document.querySelector('.atlas-sheet');
  if (!sheet || reducedMotion()) return render();
  clearTimeout(flipTimer);
  sheet.classList.remove('atlas-flip-in');
  sheet.classList.add('atlas-flip-out');
  flipTimer = setTimeout(() => {
    render();
    sheet.classList.remove('atlas-flip-out');
    sheet.classList.add('atlas-flip-in');
    flipTimer = setTimeout(() => sheet.classList.remove('atlas-flip-in'), 620);
  }, 200);
}

export function go(view, { cat, tab, openId, pid, rel } = {}, { push = true } = {}) {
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

/** 头部左侧：首页＝品牌；分类/项目/事项页＝面包屑「‹ 上一页 / 当前页」（0.4.24 起按导航栈回退，
 *  文案跟随实际去向）；设置页＝「‹ 返回 / 设置」（叠加态不走栈）。diff 渲染保节点稳定。 */
export function renderCrumb() {
  const el = $('crumb');
  if (!el) return;
  // Atlas v2 页头：左＝小灰字说明行（含返回）+ 大号细体标题；窄屏（无图标栏）时左侧补品牌方块
  const logo = '<span class="brand-mark crumb-logo">R</span>';
  const title = (meta, main, tip = '') => `${logo}<div class="crumb-title"><span class="ct-meta">${meta}</span><b class="ct-main crumb-cur${tip ? ' proj-crumb' : ''}"${tip ? ` title="${esc(tip)}"` : ''}>${main}</b></div>`;
  const back = (to = '') => {
    const label = backLabel();
    return `<button class="crumb-back" data-act="go-back"${to ? ` data-to="${to}"` : ''} title="返回${esc(label)}">‹ ${esc(label)}</button>`;
  };
  const projects = state.data?.projects || [];
  let html;
  if (state.settings) {
    html = title('<button class="crumb-back" data-act="close-settings" title="返回">‹ 返回</button><span>偏好与诊断</span>', '设置');
  } else if (state.view === 'cat' && state.data?.configured) {
    const ps = projects.filter((p) => catKey(p.category) === state.cat);
    const act = ps.filter((p) => p.status === 'active').length;
    html = title(`${back()}<span class="cat-dot" style="background:var(--cat-${state.cat})"></span><span>案件分类 · ${act} 个在办 · 共 ${ps.length}</span>`, CAT_LABEL[state.cat]);
  } else if (state.view === 'item' && state.data?.configured) {
    const p = findProject(state.projId);
    const cat = catKey(p?.category); // 事项圆点随项目分类（0.4.45 常法/专项同构）
    html = title(`${back('proj')}<span class="cat-dot" style="background:var(--cat-${cat})"></span><span>${esc(p?.name || '项目')} · 事项</span>`, esc(itemLabel(state.itemRel)), state.itemRel);
  } else if (state.view === 'proj' && state.data?.configured) {
    const p = findProject(state.projId);
    const cat = catKey(p?.category);
    html = title(`${back()}<span class="cat-dot" style="background:var(--cat-${cat})"></span><span>${esc(CAT_LABEL[cat] || '其他')}${p?.client ? ` · ${esc(p.client)}` : ''}</span>`, esc(p?.name || '项目'), p?.name || '');
  } else if (state.data?.configured) {
    const now = new Date();
    const h = now.getHours();
    const hello = h < 5 ? '夜深了' : h < 11 ? '早上好' : h < 13 ? '中午好' : h < 18 ? '下午好' : '晚上好';
    const t = todayStr();
    html = title(`<span>${Number(t.slice(5, 7))}月${Number(t.slice(8, 10))}日 星期${'日一二三四五六'[now.getDay()]} · 律所工作台</span>`, `${hello}`);
  } else {
    html = `${logo}<b class="brand-name">律所工作台</b>`;
  }
  setHtml(el, html);
  renderRail();
}

/** 左侧图标栏（宽屏）：看板 / 四分类 / 设置。节点只建一次，之后只切类名——激活态过渡不被重建打断。 */
const RAIL_ITEMS = [['home', '看板'], ['litigation'], ['counsel'], ['special'], ['other']];
export function renderRail() {
  const el = $('rail');
  if (!el) return;
  if (!el.dataset.built) {
    el.dataset.built = '1';
    el.innerHTML = `<button class="rail-logo" data-act="go-home" title="回看板">R</button>
      <div class="rail-group">${RAIL_ITEMS.map(([k, label]) => k === 'home'
        ? `<button class="rail-btn" data-k="home" data-act="go-home" title="${label}" aria-label="${label}">${ICON.grid}<i class="rb-dot"></i></button>`
        : `<button class="rail-btn" data-k="${k}" data-act="go-cat" data-cat="${k}" title="${CAT_LABEL[k]}" aria-label="${CAT_LABEL[k]}" style="--tc:var(--cat-${k})">${CAT_ICON[k]}<i class="rb-dot"></i></button>`).join('')}
        <span class="rail-ind"></span></div>
      <div class="rail-foot"><button class="rail-btn" data-k="settings" data-act="rail-settings" title="设置" aria-label="设置">${ICON.gear}<i class="rb-dot"></i></button></div>`;
  }
  const cur = state.settings ? 'settings' : state.view === 'home' ? 'home'
    : state.view === 'cat' ? state.cat : catKey(findProject(state.projId)?.category);
  const projects = state.data?.projects || [];
  el.querySelectorAll('.rail-btn').forEach((b) => {
    const k = b.dataset.k;
    b.classList.toggle('on', k === cur);
    const ps = projects.filter((p) => catKey(p.category) === k);
    const hot = ps.some((p) => p.running) ? 'run' : ps.some((p) => p.unread) ? 'ok' : (state.data?.staging_pending?.[k] ? 'warn' : '');
    b.dataset.hot = hot;
  });
  const idx = RAIL_ITEMS.findIndex(([k]) => k === cur);
  const ind = el.querySelector('.rail-ind');
  if (ind) { ind.style.setProperty('--i', String(Math.max(idx, 0))); ind.classList.toggle('show', idx >= 0); }
}

on({
  'go-home': () => { state.nav.length = 0; go('home', {}, { push: false }); }, // 明确「回看板」＝清导航栈
  'go-back': (el) => goBack(el?.dataset?.to || 'home'),
  'go-cat': (el) => go('cat', { cat: el.dataset.cat, tab: el.dataset.tab || 'projects' }),
  'cat-tab': (el) => { state.catTab = el.dataset.v; render(); },
  'focus-proj': (el) => { const p = findProject(el.dataset.id); if (p) go('proj', { pid: p.id }); },
  'go-item': (el) => go('item', { pid: el.dataset.id, rel: el.dataset.rel }),
  'rail-settings': () => { state.settings = !state.settings; state.menu = null; renderWithFlip(); },
  'open-settings': (el) => { state.settings = true; state.setTab = el?.dataset?.tab || state.setTab; state.menu = null; renderWithFlip(); },
});
