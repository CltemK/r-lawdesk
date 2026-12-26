// 首页「AI 额度」卡 + 设置 → AI 额度（账号管理）。
// 数据：ai_quota（服务端缓存 10 分钟，面板也 10 分钟才再拉；「刷新」强制重查）、ai_quota_accounts（账号增删改，Key 不回传）。
// 由 ai-quota-panel 雏形移植：面板经 MCP 工具取数，服务端直接请求各家接口，没有浏览器跨域问题。

import {
  $, DOTS, ICON, askAISetup, call, esc, on, prefs, renderSafe, setPref, state, toast, toastErr, withBtn,
} from './core.js';
import { renderHome } from './home.js';
import { render } from './nav.js';
import { renderSetup } from './settings.js';

const PROV = {
  glm: { label: 'GLM', mark: 'G', tone: 'glm', site: '智谱 bigmodel.cn', hint: 'bigmodel.cn → 个人中心 → API Keys' },
  kimi: { label: 'Kimi', mark: 'K', tone: 'kimi', site: 'Kimi Coding', hint: 'Kimi 会员 → Coding Plan → 复制 sk-kimi- 开头的 Key' },
  deepseek: { label: 'DeepSeek', mark: 'D', tone: 'deepseek', site: 'DeepSeek 开放平台', hint: 'platform.deepseek.com → API keys' },
  minimax: { label: 'MiniMax', mark: 'M', tone: 'minimax', site: 'MiniMax 开放平台', hint: 'platform.minimaxi.com → 账户管理 → 接口密钥' },
};
const PROV_ORDER = ['glm', 'kimi', 'deepseek', 'minimax'];
const REFRESH_MS = 10 * 60000; // 用户 2026-11-30 定：额度 10 分钟刷新一次

const pad2 = (n) => String(n).padStart(2, '0');
const hm = (ms) => { const d = new Date(ms); return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`; };
const pctText = (x) => (Math.round(x * 10) / 10).toString();

/** 重置倒计时：「2时10分后重置」「3天后重置」。 */
function resetIn(ms) {
  if (!ms) return '';
  const left = ms - Date.now();
  if (left <= 0) return '即将重置';
  const mins = Math.round(left / 60000);
  if (mins < 60) return `${mins} 分后重置`;
  const h = Math.floor(mins / 60);
  if (h >= 48) return `${Math.round(h / 24)} 天后重置`;
  return `${h} 时 ${pad2(mins % 60)} 分后重置`;
}
const toneOf = (left) => (left < 15 ? 'red' : left < 35 ? 'orange' : 'ok');
const money = (b) => `${b.currency === 'USD' ? '$' : '¥'}${Number(b.amount).toFixed(2)}`;

// ---------------------------------------------------------------- 取数

/** 首页渲染时调用：没数据或超过 10 分钟就后台拉一次（不阻塞渲染）；force＝刷新按钮。 */
export function ensureQuota(force = false) {
  if (state.quotaBusy) return state.quotaBusy;
  if (!force && state.quota && Date.now() - (state.quotaAt || 0) < REFRESH_MS) return null;
  state.quotaBusy = call('ai_quota', { force })
    .then((r) => { state.quota = r; })
    .catch((e) => { state.quota = { error: e.message, accounts: [], configured: 0 }; })
    .finally(() => {
      state.quotaBusy = null;
      state.quotaAt = Date.now();
      if (state.view === 'home' && !state.settings) renderSafe(renderHome);
    });
  return state.quotaBusy;
}

const cardHidden = () => prefs().quotaCard === false;

// ---------------------------------------------------------------- 首页卡

/** 首页右轨底部极简 4 行 AI 额度条（B 风格：去大彩块、去虚线红框，只留圆点+细条+等宽读数）。 */
function railQuotaRow(a, i) {
  const p = PROV[a.provider] || { label: a.provider, tone: 'other' };
  const name = a.label || p.label;
  if (!a.ok) {
    const keyIssue = /Key|HTTP 40[13]/.test(a.error || '');
    const msg = /HTTP 401|无效|过期/.test(a.error || '') ? 'Key 过期 (401)' : /HTTP 403/.test(a.error || '') ? '鉴权失败 (403)' : String(a.error || '异常').slice(0, 12);
    return `<div class="qr-row is-bad" style="--k:${i}" title="${esc(a.error || '查询失败')}">
      <span class="qr-name"><i class="qr-dot t-red"></i><span>${esc(name)}</span></span>
      <span class="qr-err">${esc(msg)}</span>
      ${keyIssue ? '<button class="qr-act" data-act="quota-manage">检查</button>' : '<span class="qr-val">异常</span>'}
    </div>`;
  }
  if (a.balance) {
    const tone = a.available === false ? 'red' : 'ok';
    return `<div class="qr-row" style="--k:${i}" title="${esc(`${name}：${a.note || '按量计费余额'}${a.balance.granted ? `（含赠送 ${money({ ...a.balance, amount: a.balance.granted })}）` : ''}`)}">
      <span class="qr-name"><i class="qr-dot t-${tone}"></i><span>${esc(name)}</span></span>
      <span class="qr-sub">${a.available === false ? '余额不足' : '按量余额'}</span>
      <span class="qr-val tabular${a.available === false ? ' t-red' : ''}">${esc(money(a.balance))}</span>
    </div>`;
  }
  const wins = a.windows || [];
  // 取剩余最紧的一格展示在细轨里，悬浮看全部窗口与重置时间
  const tight = wins.reduce((min, w) => (!min || w.percentUsed > min.percentUsed ? w : min), null);
  const left = tight ? Math.max(0, 100 - tight.percentUsed) : 100;
  const tone = toneOf(left);
  const tip = wins.map((w) => `${w.label} 剩 ${pctText(Math.max(0, 100 - w.percentUsed))}%${w.resetAt ? `（${resetIn(w.resetAt)}）` : ''}`).join('\n');
  return `<div class="qr-row" style="--k:${i}" title="${esc(tip || name)}">
    <span class="qr-name"><i class="qr-dot t-${tone}"></i><span>${esc(name)}</span></span>
    <span class="qr-bar t-${tone}"><i style="--w:${left.toFixed(1)}%"></i></span>
    <span class="qr-val tabular${tone === 'red' ? ' t-red' : tone === 'orange' ? ' t-orange' : ''}">${pctText(left)}%</span>
  </div>`;
}

/** 首页卡 HTML（停靠右轨底部）；不显示（用户关了）返回空串。 */
export function quotaCardHtml() {
  if (cardHidden()) return '';
  ensureQuota(false);
  const q = state.quota;
  const refreshBtn = `<button class="icon-btn xs qt-refresh${state.quotaBusy ? ' spin' : ''}" data-act="quota-refresh" title="刷新剩余额度" aria-label="刷新剩余额度">${ICON.refresh}</button>`;
  const head = (sub, acts = '') => `<div class="qr-head"><div class="qr-title">AI 剩余额度${sub ? `<span class="qr-meta tabular">${sub}</span>` : ''}</div>
      <div class="qt-acts">${acts}<button class="qr-link" data-act="quota-manage">管理</button></div></div>`;
  if (!q) {
    return `<section class="bx-quota quota-rail">${head('')}
      <div class="qr-list">${[0, 1, 2].map(() => '<div class="qr-row sk"><i></i><i></i><i></i></div>').join('')}</div></section>`;
  }
  if (!q.configured) {
    return `<section class="bx-quota quota-rail empty">${head('')}
      <div class="qr-empty"><span>未配置账号</span><button class="qr-link" data-act="quota-manage">添加账号</button><button class="qr-link" data-act="quota-hide">隐藏</button></div></section>`;
  }
  const list = q.accounts || [];
  const bad = list.filter((a) => !a.ok).length;
  const sub = q.error ? `<span class="t-red">异常</span>`
    : !list.length ? '已停用'
      : bad ? `<span class="t-red">· ${bad} 异常</span>` : (q.fetched_at ? `更新于 ${hm(q.fetched_at)}` : '');
  return `<section class="bx-quota quota-rail">${head(sub, refreshBtn)}
    ${list.length ? `<div class="qr-list">${list.map(railQuotaRow).join('')}</div>` : '<div class="qr-empty">在设置中启用账号</div>'}
  </section>`;
}

// ---------------------------------------------------------------- 设置 → AI 额度

async function loadAccounts() {
  state.quotaAcctBusy = true;
  try {
    const r = await call('ai_quota_accounts', {});
    state.quotaAcct = r.accounts;
  } catch (e) {
    state.quotaAcct = { error: e.message };
  }
  state.quotaAcctBusy = false;
  rerenderSettings();
}

function rerenderSettings() {
  if (state.settings) renderSetup(true);
}

/** 设置分区正文（settings.js 的 SECTIONS 里登记 'quota'）。group/row 由 settings.js 传入，保持同一套积木。 */
export function quotaSettingsGroups({ group, row }) {
  if (!state.quotaAcct && !state.quotaAcctBusy) loadAccounts();
  const list = state.quotaAcct;
  const draft = state.quotaDraft; // 正在编辑的整表草稿（点「添加」或改了字段后生成；保存后清掉）
  const rows = draft || (Array.isArray(list) ? list : null);
  let body;
  if (!rows) {
    body = list?.error ? `<div class="err-text">${esc(list.error)}</div>` : `<div class="set-loading">${DOTS}<span>正在读取账号…</span></div>`;
  } else if (!rows.length) {
    body = '<div class="set-empty">还没有账号。点下面的服务商按钮添加。</div>';
  } else {
    body = rows.map((a, i) => {
      const p = PROV[a.provider];
      return `<div class="qa-row" data-i="${i}">
        <span class="qt-mark p-${p.tone}" title="${esc(p.site)}">${p.mark}</span>
        <input class="set-input qa-label" data-qa="label" data-i="${i}" value="${esc(a.label)}" placeholder="${esc(p.label)}" aria-label="名称" />
        <input class="set-input qa-key" data-qa="key" data-i="${i}" type="password" autocomplete="off" value="${esc(a.key || '')}"
          placeholder="${a.key_set && !a.clear_key ? `已保存 ${esc(a.key_hint || '')}，可留空` : `粘贴 Key（${esc(p.hint)}）`}" aria-label="Key" />
        <label class="switch" title="启用"><input type="checkbox" data-qa="enabled" data-i="${i}" ${a.enabled !== false ? 'checked' : ''} /><span></span></label>
        <button class="icon-btn xs" data-act="qa-del" data-i="${i}" title="删除这个账号" aria-label="删除">${ICON.x}</button>
      </div>`;
    }).join('');
  }
  const adders = PROV_ORDER.map((k) => `<button class="btn xs outline" data-act="qa-add" data-v="${k}"><span class="qt-mark sm p-${PROV[k].tone}">${PROV[k].mark}</span>${PROV[k].label}</button>`).join('');
  const shown = !cardHidden();
  return `
    ${group('首页显示', row('「AI 额度」卡', '首页最下方一张卡，显示各账号剩余额度与重置时间',
      `<label class="switch"><input type="checkbox" id="s-quota-card" data-act="quota-card-toggle" ${shown ? 'checked' : ''} /><span></span></label>`))}
    ${group(`账号${Array.isArray(rows) ? `<span class="sg-n">${rows.length}</span>` : ''}`, `
      <div class="qa-list">${body}</div>
      <div class="qa-add"><span class="note">添加：</span>${adders}</div>
      <div class="set-actions in-card">
        ${draft ? '<button class="btn ghost" data-act="qa-cancel">放弃修改</button>' : ''}
        <button class="btn primary" data-act="qa-save">保存并查询</button>
        <button class="btn ghost" data-act="qa-ask-help" title="不知道去哪找各家 API Key？让 AI 一步步指路">不知道去哪找 Key？让 AI 指路</button>
      </div>
      <details class="set-more">
        <summary>从旧版独立额度工具导入（可选）</summary>
        ${row('旧版 config.json 路径', '如果以前单独用过额度面板并存有 config.json，填路径即可一键导入（相同 Key 不重复）',
          `<input id="s-quota-import" class="set-input" placeholder="如：原 config.json 的完整路径" />
           <button class="btn xs outline" data-act="qa-import" style="margin-left:8px">导入</button>`, 'stack')}
      </details>`, '安全边界：各家 API Key 只保存在本机工作台配置里，不进案件库、不经过 AI 对话；保存后面板只显示尾号。同一服务商可添加多个账号。')}
    ${group('各家口径', `<div class="set-note">
      <b>GLM / Kimi / MiniMax</b>（套餐类）：显示 5 小时窗口与本周窗口<b>还剩</b>多少百分比与重置时间；GLM 另列联网搜索等工具的月度余量。<br>
      <b>DeepSeek</b>（按量计费）：显示账户余额。<br>
      对话输入框下方的统计条会自动匹配当前模型对应的账号并显示最紧的一格（需用「ZCode 律所版」打开）。</div>`)}`;
}

/** 草稿：第一次改动时从已保存清单复制一份。 */
function draftRows() {
  if (!state.quotaDraft) state.quotaDraft = (Array.isArray(state.quotaAcct) ? state.quotaAcct : []).map((a) => ({ ...a, key: '' }));
  return state.quotaDraft;
}
/** 把输入框里的当前值收进草稿（重绘前调用，免得打的字被重绘冲掉）。 */
function syncDraftFromDom() {
  const inputs = document.querySelectorAll('[data-qa]');
  if (!inputs.length) return;
  const rows = draftRows();
  for (const el of inputs) {
    const r = rows[Number(el.dataset.i)];
    if (!r) continue;
    if (el.dataset.qa === 'enabled') r.enabled = el.checked;
    else r[el.dataset.qa] = el.value;
  }
}

on({
  'quota-refresh': (el) => withBtn(el, async () => {
    el.classList.add('busy');
    await ensureQuota(true);
    el.classList.remove('busy');
    toast('额度已刷新');
  }),
  'quota-manage': () => {
    state.settings = true;
    state.setTab = 'quota';
    render();
  },
  'quota-hide': () => {
    setPref('quotaCard', false);
    toast('首页不再显示 AI 额度卡；可在 设置 → AI 额度 打开', 3000);
    renderHome();
  },
  'quota-card-toggle': (el) => {
    setPref('quotaCard', !!el.checked);
    toast(el.checked ? '首页显示 AI 额度卡' : '首页不再显示 AI 额度卡');
  },
  'qa-add': (el) => {
    syncDraftFromDom();
    const k = el.dataset.v;
    const rows = draftRows();
    const n = rows.filter((r) => r.provider === k).length;
    rows.push({ id: '', provider: k, label: n ? `${PROV[k].label} ${n + 1}` : PROV[k].label, key: '', enabled: true, key_set: false });
    rerenderSettings();
    document.querySelector(`.qa-key[data-i="${rows.length - 1}"]`)?.focus();
  },
  'qa-del': (el) => {
    syncDraftFromDom();
    draftRows().splice(Number(el.dataset.i), 1);
    rerenderSettings();
  },
  'qa-cancel': () => { state.quotaDraft = null; rerenderSettings(); },
  'qa-save': (el) => withBtn(el, async () => {
    syncDraftFromDom();
    const rows = state.quotaDraft || (Array.isArray(state.quotaAcct) ? state.quotaAcct : []);
    const missing = rows.find((r) => r.enabled !== false && !r.key_set && !String(r.key || '').trim());
    if (missing) { toast(`「${missing.label || PROV[missing.provider].label}」还没填 Key`, 3000); return; }
    try {
      const r = await call('ai_quota_accounts', { accounts: rows.map((a) => ({ id: a.id, label: a.label, provider: a.provider, enabled: a.enabled !== false, key: String(a.key || '').trim() || undefined })) });
      state.quotaAcct = r.accounts;
      state.quotaDraft = null;
      state.quota = null;
      toast('已保存，正在查询…');
      rerenderSettings();
      await ensureQuota(true);
      const q = state.quota;
      const bad = (q?.accounts || []).filter((a) => !a.ok);
      toast(bad.length ? `${bad.length} 个账号查询失败：${bad.map((a) => `${a.label}（${a.error}）`).join('；')}` : `全部 ${q?.accounts?.length || 0} 个账号查询正常`, bad.length ? 6000 : 2600);
    } catch (e) { toastErr(e); }
  }),
  'qa-ask-help': () => askAISetup([
    '我想在律所工作台的「设置 → AI 额度」里添加 AI 订阅或 API 账号，请按技术小白能看懂的方式，分步骤告诉我怎么获取各家的 API Key（GLM 智谱 / Kimi / DeepSeek / MiniMax）：去哪个网址、登录后点哪里复制。',
    '边界要求：',
    '1. 只做指引，绝不要让我把 API Key 发在对话里；我复制后会自己粘回工作台 设置 → AI 额度。',
    '2. 严禁修改工作台插件或启动器的底层代码。',
  ].join('\n')),
  'qa-import': (el) => withBtn(el, async () => {
    const p = ($('s-quota-import')?.value || '').trim();
    try {
      const r = await call('ai_quota_accounts', { import_from: p });
      state.quotaAcct = r.accounts;
      state.quotaDraft = null;
      state.quota = null;
      toast(r.added ? `导入 ${r.added} 个账号${r.skipped ? `，跳过 ${r.skipped} 个` : ''}` : `没有可导入的新账号${r.skipped ? `（跳过 ${r.skipped} 个）` : ''}`, 3200);
      rerenderSettings();
      ensureQuota(true);
    } catch (e) { toastErr(e); }
  }),
});
