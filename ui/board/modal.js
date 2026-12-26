// 专注弹窗：新建项目 / 程序 / 期限 / 新建事项 / 归集去向 / 预览等都由它承载（同一时刻只开一个）。

import { $, on, toast } from './core.js';

/** 打开专注弹窗：html 里用 .modal-head / .modal-body / .modal-foot 三段。
 *  v0.4.19 起只有明确点 ✕ / 取消 / 关闭 才收弹窗——点遮罩空白处、按 Esc 都不关
 *  （新建项目填了一半误点外面/误按 Esc，整表输入全丢；用户定案 2026-11-10）。
 *  渲染异常时自动收掉遮罩——遮罩空挂在页面上会把整块面板的点击全挡死（「按钮点不动」的遮挡态）。 */
/** 首个可输入控件（否则按钮）拿焦点；新开与原位重绘共用。 */
function focusFirst() {
  ($('modal-root').querySelector('input:not([type=checkbox]):not([type=date]), select, textarea') || $('modal-root').querySelector('button'))?.focus();
}
/** 打开专注弹窗：html 里用 .modal-head / .modal-body / .modal-foot 三段。
 *  v0.4.19 起只有明确点 ✕ / 取消 / 关闭 才收弹窗——点遮罩空白处、按 Esc 都不关
 *  （新建项目填了一半误点外面/误按 Esc，整表输入全丢；用户定案 2026-11-10）。
 *  已有弹窗时改走原位换内容：整层重建会把遮罩淡入和卡片的进场动画（模糊+位移+缩放）
 *  重放一遍，新建项目切分类、程序弹窗切类型都会闪一下晃一下（2026-11-14 用户反馈）。
 *  渲染异常时自动收掉遮罩——遮罩空挂在页面上会把整块面板的点击全挡死（「按钮点不动」的遮挡态）。 */
let prevModalFocus = null;
const FOCUSABLE_SEL = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function openModal(html, { width } = {}) {
  if ($('modal-root').querySelector('.modal-card')) { setModalBody(html, { width }); requestAnimationFrame(focusFirst); return; }
  prevModalFocus = document.activeElement;
  try {
    $('modal-root').innerHTML = `<div class="modal-overlay"><div class="modal-card" role="dialog" aria-modal="true" ${width ? `style="max-width:${width}px"` : ''}>${html}</div></div>`;
  } catch (e) {
    closeModal();
    toast(`弹窗打开失败：${e?.message || e}`, 5000);
    return;
  }
  requestAnimationFrame(focusFirst);
}
export function modalOpen() { return !!$('modal-root').querySelector('.modal-overlay'); }
export function closeModal() {
  $('modal-root').replaceChildren();
  const target = prevModalFocus;
  prevModalFocus = null;
  if (target?.isConnected && typeof target.focus === 'function') {
    target.focus({ preventScroll: true });
  }
}

document.addEventListener('keydown', (e) => {
  if (e.key !== 'Tab' || !modalOpen()) return;
  const card = $('modal-root').querySelector('.modal-card');
  if (!card) return;
  const list = [...card.querySelectorAll(FOCUSABLE_SEL)].filter((el) => el.offsetParent !== null || el === document.activeElement);
  if (!list.length) return;
  const first = list[0];
  const last = list[list.length - 1];
  if (e.shiftKey) {
    if (document.activeElement === first || !card.contains(document.activeElement)) {
      last.focus();
      e.preventDefault();
    }
  } else if (document.activeElement === last || !card.contains(document.activeElement)) {
    first.focus();
    e.preventDefault();
  }
}, true);
/** 弹窗内容局部重绘（遮罩与卡片节点不重建，进场动画不重放）；width 传入时改卡宽；异常时收掉遮罩 */
export function setModalBody(html, { width } = {}) {
  const b = $('modal-root').querySelector('.modal-card');
  if (!b) return;
  try {
    if (width !== undefined) b.style.maxWidth = width ? `${width}px` : '';
    b.innerHTML = html;
  } catch (e) { closeModal(); toast(`弹窗打开失败：${e?.message || e}`, 5000); }
}

/** 标准弹窗头：标题（已转义的 HTML）+ 右上角 ✕。 */
export function modalHead(titleHtml) {
  return `<div class="modal-head"><b>${titleHtml}</b><button class="icon-btn" data-act="modal-close" title="关闭">✕</button></div>`;
}

on({
  'modal-close': () => closeModal(),
});
