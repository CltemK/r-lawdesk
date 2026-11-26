// 设置页（2026-11-26 重做）：左侧分区导航 + 右侧分组卡片（标签与说明在左、控件在右）。
// 分区：常规 / 外观与动效 / 期限与提醒 / 事项类型 / 文档识别（MinerU）/ 技能 / MCP 服务 / 每日简报 / 关于。
// 首次配置（还没设库根）只显示「常规」一张卡。
// 技能、MCP、MinerU、简报依赖都来自 lawdesk_doctor（进设置页拉一次，各分区「重新检查」再拉）。

import {
  $, CAT_LABEL, CAT_ORDER, DOTS, ICON, askAI, call, esc, joinPath, on, openLink, prefs, setHtml, setPref, state, toast, toastErr,
} from './core.js';
import { refresh, render, renderCrumb } from './nav.js';

const SECTIONS = [
  ['general', '常规', ICON.library, '案件库位置与默认承办律师'],
  ['appearance', '外观与动效', ICON.palette, '深浅色主题与界面动画'],
  ['deadlines', '期限与提醒', ICON.clock, '首页临近提醒的口径与法定期限规则'],
  ['items', '事项类型', ICON.list, '顾问 / 专项项目可选的事项类型'],
  ['ocr', '文档识别', ICON.scan, '扫描件、图片转文字（MinerU）'],
  ['skills', '技能', ICON.scale, '办案技能的启用、停用与冲突检查'],
  ['mcp', 'MCP 服务', ICON.plug, '法规检索、企业信息等外部数据服务'],
  ['digest', '每日简报', ICON.mail, '首页「昨日简报」的数据来源'],
  ['about', '关于', ICON.info, '版本与更新、数据位置与诊断'],
];

// ---------------------------------------------------------------- 小积木

const row = (label, desc, ctl, cls = '') => `<div class="set-row ${cls}">
    <div class="sr-text"><b>${label}</b>${desc ? `<span>${desc}</span>` : ''}</div>
    ${ctl ? `<div class="sr-ctl">${ctl}</div>` : ''}
  </div>`;
const group = (title, body, foot = '', extra = '') => `<section class="set-group">
    ${title ? `<div class="sg-title">${title}${extra}</div>` : ''}
    <div class="sg-card">${body}</div>
    ${foot ? `<div class="sg-foot">${foot}</div>` : ''}
  </section>`;
const pills = (items, value, act) => `<div class="seg sm set-seg" role="radiogroup">${items.map(([k, label]) =>
  `<button role="radio" aria-checked="${value === k}" class="${value === k ? 'on' : ''}" data-act="${act}" data-v="${k}">${label}</button>`).join('')}</div>`;
const stat = (kind, text) => `<span class="st-chip ${kind}"><i></i>${text}</span>`;
const copyBtn = (text, label = '复制') => `<button class="btn xs ghost" data-act="copy-text" data-text="${esc(text)}" title="${esc(text)}">${ICON.copy}${label}</button>`;
const cmd = (text) => `<div class="set-cmd"><code>${esc(text)}</code>${copyBtn(text)}</div>`;
const loading = (what) => `<div class="set-loading">${DOTS}<span>正在检查${what}…</span></div>`;

// ---------------------------------------------------------------- 入口

export function renderSetup(force = false) {
  const cfg = state.data?.config || {};
  const first = !state.data?.configured;
  if (!first && !force) return;
  if (first) {
    setHtml($('view'), `<div class="set-first">
      <div class="set-head"><h3>先告诉工作台，案件放在哪里</h3><p>选一个文件夹作为案件库，诉讼、顾问、专项、其他四类项目会分别放在它下面。以后可以在 设置 → 常规 里修改。</p></div>
      ${generalGroups(cfg, true)}
    </div>`);
    return;
  }
  const tab = SECTIONS.some(([k]) => k === state.setTab) ? state.setTab : 'general';
  state.setTab = tab;
  if (!state.doctor && !state.doctorBusy) loadDoctor(false);
  const d = state.doctor;
  const badge = {
    ocr: d && !d.mineru?.ready ? '<i class="sn-dot warn" title="尚未就绪"></i>' : '',
    skills: d?.counts?.conflict ? `<i class="sn-n">${d.counts.conflict}</i>` : '',
  };
  const [, title, , desc] = SECTIONS.find(([k]) => k === tab);
  const body = ({
    general: () => generalGroups(cfg, false),
    appearance: appearanceGroups,
    deadlines: deadlineGroups,
    items: () => itemTypesGroups(cfg),
    ocr: () => ocrGroups(cfg),
    skills: skillGroups,
    mcp: mcpGroups,
    digest: () => digestGroups(cfg),
    about: () => aboutGroups(cfg),
  })[tab]();
  setHtml($('view'), `<div class="set-wrap">
    <nav class="set-nav" aria-label="设置分区" style="--i:${SECTIONS.findIndex(([k]) => k === tab)}">
      <span class="sn-ind"></span>
      ${SECTIONS.map(([k, label, ico]) => `<button class="sn-btn${k === tab ? ' on' : ''}" data-act="set-tab" data-v="${k}">${ico}<span>${label}</span>${badge[k] || ''}</button>`).join('')}
    </nav>
    <div class="set-body" data-tab="${tab}">
      <div class="set-head"><h3>${title}</h3><p>${desc}</p></div>
      ${body}
    </div>
  </div>`);
  // 切分区时让内容区重播入场（同一分区的轮询重绘不播）
  const b = document.querySelector('.set-body');
  if (b && state._setAnim !== tab) {
    state._setAnim = tab;
    b.classList.remove('set-enter');
    void b.offsetWidth;
    b.classList.add('set-enter');
  }
}

async function loadDoctor(force) {
  state.doctorBusy = true;
  try {
    state.doctor = await call('lawdesk_doctor', {});
    if (force) toast('已重新检查');
  } catch (e) {
    state.doctor = { error: e.message };
  }
  state.doctorBusy = false;
  if (state.settings) renderSetup(true);
  renderCrumb();
}

// ---------------------------------------------------------------- 常规

function generalGroups(cfg, first) {
  const envLocked = cfg.library_root_source === 'env';
  const custom = CAT_ORDER.some((k) => cfg.category_dirs?.[k]);
  return `
    ${group('案件库', `
      ${row('案件库文件夹', envLocked ? '由环境变量 LAWDESK_LIBRARY_ROOT 指定，这里不能改' : '所有项目的总文件夹；不存在会自动创建',
        `<input id="s-root" class="set-input wide" value="${esc(cfg.library_root || cfg.suggested_root || '')}" placeholder="如 D:\\律所案件库" ${envLocked ? 'disabled' : ''} />`, 'stack')}
      <details class="set-more"${custom ? ' open' : ''}>
        <summary>四类项目分别放到别处（可选）</summary>
        ${CAT_ORDER.map((k) => row(`${CAT_LABEL[k]}类`, '', `<input id="s-dir-${k}" class="set-input wide" value="${esc(cfg.category_dirs?.[k] || '')}" placeholder="默认：${esc(joinPath(cfg.library_root || '案件库', CAT_LABEL[k]))}" />`)).join('')}
      </details>
    `, '工作台会识别案件库及其下 1–3 层里的项目文件夹（建案时自动生成项目信息文件）。')}
    ${group('新建项目', row('默认承办律师', '新建项目时自动填入，可在项目里改', `<input id="s-lawyer" class="set-input" value="${esc(cfg.default_lawyer || '')}" placeholder="如 张律师" />`))}
    <div class="set-actions"><button class="btn primary" data-act="save-settings">${first ? '开始使用' : '保存'}</button></div>`;
}

// ---------------------------------------------------------------- 外观与动效

function appearanceGroups() {
  const p = prefs();
  const swatch = (k, label) => `<button class="theme-card${p.theme === k ? ' on' : ''}" data-act="set-theme" data-v="${k}" aria-pressed="${p.theme === k}">
      <span class="tc-art ${k}"><i></i><i></i><i></i></span><span class="tc-label">${label}</span></button>`;
  return `
    ${group('主题', `<div class="theme-cards">${swatch('auto', '跟随 ZCode')}${swatch('light', '浅色')}${swatch('dark', '深色')}</div>`,
      '页头右上角的 ◐ 按钮也能随时切换。偏好只保存在这台电脑上。')}
    ${group('动效', `
      ${row('界面动画', '页面切换、卡片入场、按钮按压与悬停反馈', pills([['full', '标准'], ['reduce', '减弱'], ['system', '跟随系统']], p.motion, 'set-motion'))}
    `, '「跟随系统」时，若 Windows 关闭了「显示动画」或在远程桌面中使用，动画会全部停用。')}`;
}

// ---------------------------------------------------------------- 期限与提醒

function deadlineGroups() {
  const p = prefs();
  const rules = state.data?.deadline_rules?.rules || [];
  const cats = [...new Set(rules.map((r) => r.category || '其他'))];
  return `
    ${group('首页提醒', row('「临近」口径', '首页晨报与「接下来处理」把多少天内到期的期限算作临近', pills([['3', '3 天'], ['7', '7 天'], ['15', '15 天']], String(p.soonDays), 'set-soon')))}
    ${group(`法定期限规则<span class="sg-n">${rules.length}</span>`, rules.length ? `<div class="rule-list">${cats.map((c) => `<div class="rule-cat">${esc(c)}</div>${rules.filter((r) => (r.category || '其他') === c).map((r) => `<div class="rule-row" title="${esc(r.text || '')}">
        <b>${esc(r.name)}</b><span class="rule-p">${esc(String(r.period || '—'))}</span><span class="rule-from">${r.start_from ? `自${esc(r.start_from)}起算` : ''}</span><span class="rule-basis">${esc(r.basis || '')}</span>
      </div>`).join('')}`).join('')}</div>` : '<div class="set-empty">规则表未加载</div>',
      '诉讼期限登记时按这些规则从起算日自动推算；顾问、专项、其他项目自由填报。推算结果请回原件核对后标记「已核对」。')}`;
}

// ---------------------------------------------------------------- 事项类型（存案件库根 _lawdesk.json，随案件库同步）

const ITEM_TYPE_CATS = [['counsel', '顾问（常法）'], ['special', '专项']];

function itemTypesGroups(cfg) {
  const types = cfg.item_types || {};
  const block = ([cat, title]) => group(title, `
      ${(types[cat] || []).map((t) => `<div class="itype-row">
        <input id="it-${cat}-${esc(t.dir)}" class="set-input" value="${esc(t.label)}" />
        <button class="btn xs ghost" data-act="it-rename" data-cat="${cat}" data-from="${esc(t.label)}" data-dir="${esc(t.dir)}">改名</button>
        <button class="btn xs ghost danger" data-act="it-del" data-cat="${cat}" data-label="${esc(t.label)}" title="不再可选；已有事项与文件夹原样保留">删除</button>
      </div>`).join('')}
      <div class="itype-row add"><input id="it-new-${cat}" class="set-input" placeholder="新增类型，如：合规审查" /><button class="btn xs outline" data-act="it-add" data-cat="${cat}">新增</button></div>
    `, '', `<button class="btn xs ghost sg-act" data-act="it-reset" data-cat="${cat}" title="恢复插件默认类型">恢复默认</button>`);
  return `${ITEM_TYPE_CATS.map(block).join('')}
    <div class="set-note">新增类型会自动建对应的业务文件夹；改名只改显示名，文件夹不动（已挂的会话不受影响）；删除只是不再可选，已有事项原样保留。设置保存在案件库里，换电脑同步案件库即可带走。</div>`;
}

async function itemTypesCall(args, okMsg) {
  try {
    const r = await call('item_types', args);
    if (state.data?.config) state.data.config.item_types = { ...(state.data.config.item_types || {}), [r.category]: r.item_types };
    toast(okMsg);
    renderSetup(true);
    refresh({ quiet: true, force: true });
  } catch (e) { toastErr(e); }
}

// ---------------------------------------------------------------- 文档识别（MinerU）

function ocrGroups(cfg) {
  const d = state.doctor;
  if (!d) return loading('文档识别能力');
  const m = d.mineru || {};
  const head = {
    local: [stat('ok', '已就绪 · 本机识别'), '本机装有 MinerU，扫描件在这台电脑上识别，不上传。'],
    cloud: [stat('ok', '已就绪 · 云端识别'), 'MinerU 技能与客户端都已安装；识别时原件会上传 mineru.net，受下方授权开关约束。'],
    partial: [stat('warn', '差一步'), m.skill ? '已装 MinerU 技能，但还缺命令行客户端 mineru-open-api。' : '已装 mineru-open-api 客户端，但 AI 还没有 MinerU 技能可用。'],
    none: [stat('warn', '未安装'), '没有 MinerU 时，AI 只能读带文字层的 PDF；扫描件、拍照件、图片里的字读不出来。'],
  }[m.level || 'none'];
  const item = (ok, label, desc) => row(label, desc, ok ? stat('ok', '已安装') : stat('off', '未安装'));
  return `
    <div class="set-hero ${m.ready ? 'ok' : 'warn'}">
      <span class="sh-ico">${ICON.scan}</span>
      <div class="sh-text">${head[0]}<p>${head[1]}</p></div>
      <button class="btn xs outline" data-act="doctor">重新检测</button>
    </div>
    ${group('组件', `
      ${item(!!m.skill, 'MinerU 技能', m.skill ? `${esc(m.skill.scope)} · AI 遇到扫描件会自动调用` : '让 AI 知道怎么调用 MinerU 识别文档')}
      ${item(!!m.cli, '云端客户端 mineru-open-api', m.cli ? esc(m.cli) : '技能靠它把文档交给 MinerU 云端识别')}
      ${item(!!m.local, '本机识别 mineru（可选）', m.local ? esc(m.local) : '装在本机即可离线识别，不上传任何材料；需要 Python 3.10+')}
      ${row('云端 token', '免 token 可识别 20 页 / 10MB 以内的文件；更大的文件需在 mineru.net 申请', m.token ? stat('ok', '已配置') : stat('off', '未配置'))}
    `)}
    ${m.ready ? '' : group('安装', `
      <div class="set-steps">
        <div class="step"><i>1</i><div><b>安装 MinerU 技能</b><span>把 MinerU 官方技能放进 ZCode 的技能文件夹（<code>~/.zcode/skills/mineru</code>）。不熟悉的话，点下面「让 AI 帮我装」。</span></div></div>
        <div class="step"><i>2</i><div><b>安装命令行客户端</b><span>需要 Node.js（工作台本身已依赖）：</span>${cmd('npm install -g mineru-open-api')}</div></div>
        <div class="step"><i>3</i><div><b>（可选）本机识别，不上传</b><span>有 Python 3.10+ 时：</span>${cmd('pip install -U "mineru[all]"')}</div></div>
      </div>
      <div class="set-actions in-card">
        <button class="btn primary" data-act="ocr-ask-install">让 AI 帮我装</button>
        <a class="btn ghost" href="https://github.com/opendatalab/MinerU-Ecosystem" target="_blank" rel="noopener">MinerU 官方说明</a>
      </div>
    `)}
    ${group('材料外发', row('允许云端识别', '开启后，AI 用 MinerU 云端识别时不再逐次询问。原件会整个上传 mineru.net；涉密、刑事材料仍会再确认一次。本机识别不受此开关影响。',
      `<label class="switch"><input type="checkbox" id="s-cloud-ocr" data-act="set-cloud-ocr" ${cfg.allow_cloud_ocr ? 'checked' : ''} /><span></span></label>`))}`;
}

// ---------------------------------------------------------------- 技能

const TOPIC = { legal: ['法律', 'legal'], doc: ['文档', 'doc'], other: ['通用', 'other'] };

function skillGroups() {
  const d = state.doctor;
  if (!d) return loading('技能');
  if (d.error) return `<div class="set-empty err-text">${esc(d.error)}</div>`;
  const all = d.skill_list || [];
  const filter = state.skillFilter || 'law';
  const list = filter === 'all' ? all : all.filter((s) => s.topic !== 'other');
  const byDir = new Map();
  for (const i of d.issues || []) {
    if (!i.skill_dir) continue;
    if (!byDir.has(i.skill_dir)) byDir.set(i.skill_dir, []);
    byDir.get(i.skill_dir).push(i);
  }
  const LV = { conflict: ['err', '冲突'], warn: ['warn', '注意'], info: ['off', '提示'] };
  const skillRow = (s) => {
    const issues = byDir.get(s.dir) || [];
    const worst = issues.find((i) => i.level === 'conflict') || issues.find((i) => i.level === 'warn') || issues[0];
    const [tl, tk] = TOPIC[s.topic] || TOPIC.other;
    return `<div class="sk-row${s.disabled ? ' off' : ''}">
      <div class="sk-main">
        <div class="sk-name"><b>${esc(s.name)}</b><span class="tag ${tk}">${tl}</span>${s.disabled ? '<span class="tag off">已停用</span>' : ''}${worst ? stat(LV[worst.level][0], `${LV[worst.level][1]} ${issues.length}`) : ''}</div>
        ${s.desc ? `<div class="sk-desc">${esc(s.desc)}</div>` : ''}
        ${issues.length ? `<details class="sk-issues"><summary>查看 ${issues.length} 处与工作台约定不一致的地方</summary>${issues.map((i) => `<div class="issue ${i.level}">
            <div class="issue-head"><b>${LV[i.level][1]}</b><span>${esc(i.title)}</span></div>
            <div class="issue-body">${esc(i.detail)}</div>
            <div class="issue-fix">建议：${esc(i.fix)}</div>
            ${(i.hits || []).slice(0, 3).map((h) => `<div class="path" title="点击复制路径" data-act="copy-text" data-text="${esc(h.file)}">${esc(h.file.split(/[\\/]/).slice(-2).join('/'))} 第 ${h.line} 行</div>`).join('')}
          </div>`).join('')}</details>` : ''}
      </div>
      <div class="sk-act">
        ${s.togglable ? `<button class="btn xs ${s.disabled ? 'outline' : 'ghost'}" data-act="skill-toggle" data-dir="${esc(s.dir)}" data-on="${s.disabled ? '1' : ''}" data-name="${esc(s.name)}">${s.disabled ? '启用' : '停用'}</button>` : ''}
        <button class="btn xs ghost icon-only" data-act="copy-text" data-text="${esc(s.dir)}" title="复制所在位置：${esc(s.dir)}">${ICON.copy}</button>
      </div>
    </div>`;
  };
  const scopes = [['工作台自带', '工作台自带', '随插件安装与升级，不能在这里停用'], ['用户', '我装的技能', '放在 ~/.zcode/skills 等用户级文件夹，可停用（挪到同级 skills-disabled，可随时启用）'], ['工作区', '案件库里的技能', '放在案件库的 .zcode/skills 里，只对案件库内的会话生效'], ['插件', '其他插件带的技能', '由各自插件管理']];
  const groups = scopes.map(([key, title, note]) => {
    const rows = list.filter((s) => (key === '插件' ? /插件/.test(s.scope) && s.scope !== '工作台自带' : s.scope === key));
    return rows.length ? group(`${title}<span class="sg-n">${rows.length}</span>`, rows.map(skillRow).join(''), note) : '';
  }).join('');
  const c = d.counts || {};
  return `
    <div class="set-hero ${c.conflict ? 'warn' : 'ok'}">
      <span class="sh-ico">${ICON.scale}</span>
      <div class="sh-text">${c.conflict ? stat('err', `${c.conflict} 处冲突`) : stat('ok', '没有冲突')}<p>已检查 ${all.length} 个技能是否与工作台的目录、材料归集、命名约定一致。停用或启用后，新开的会话生效。</p></div>
      <button class="btn xs outline" data-act="doctor">重新检查</button>
    </div>
    <div class="set-filter">${pills([['law', '法律与文档'], ['all', '全部']], filter, 'skill-filter')}<span class="muted">${filter === 'law' ? `只显示与办案、文档处理相关的 ${list.length} 个` : `共 ${all.length} 个`}</span></div>
    ${groups || '<div class="set-empty">没有找到技能</div>'}
    ${(d.issues || []).some((i) => !i.skill_dir) ? group('命令', (d.issues || []).filter((i) => !i.skill_dir).map((i) => row(esc(i.title), esc(i.detail), '')).join('')) : ''}`;
}

// ---------------------------------------------------------------- MCP 服务（只读清单 + 推荐）

const MCP_RECO = [
  ['法规与类案检索', /law|legal|alpha|pkulaw|wkinfo|wolters|威科|法宝|wenshu|裁判/i, '查法条、司法解释、类案裁判文书（如 AlphaLawyer、威科先行、北大法宝提供的 MCP）', '帮我在 ZCode 里配置一个法规与类案检索的 MCP 服务（如 AlphaLawyer / 威科先行 / 北大法宝），先告诉我需要哪些账号或密钥，配好后验证能检索到法条。'],
  ['企业工商与涉诉信息', /riskbird|tianyancha|qcc|qichacha|企查|天眼|风鸟|enterprise|company/i, '查对方主体的工商登记、股东、涉诉失信（如风鸟、天眼查、企查查提供的 MCP）', '帮我在 ZCode 里配置一个企业工商信息查询的 MCP 服务（如风鸟 / 天眼查 / 企查查），先告诉我需要什么账号，配好后查一家公司验证。'],
];

function mcpGroups() {
  const d = state.doctor;
  if (!d) return loading('MCP 服务');
  const inv = d.mcp || { servers: [], files: [] };
  const filter = state.mcpFilter || 'law';
  const list = filter === 'all' ? inv.servers : inv.servers.filter((s) => s.topic !== 'other');
  const srvRow = (s) => `<div class="sk-row${s.disabled ? ' off' : ''}">
      <div class="sk-main">
        <div class="sk-name"><b>${esc(s.name)}</b><span class="tag ${(TOPIC[s.topic] || TOPIC.other)[1]}">${(TOPIC[s.topic] || TOPIC.other)[0]}</span><span class="tag off">${esc(s.scope)}</span>${s.disabled ? '<span class="tag off">已停用</span>' : ''}</div>
        <div class="sk-desc mono">${esc(s.target || '')}</div>
      </div>
      <div class="sk-act"><button class="btn xs ghost icon-only" data-act="copy-text" data-text="${esc(s.file)}" title="复制配置文件位置：${esc(s.file)}">${ICON.copy}</button></div>
    </div>`;
  const reco = MCP_RECO.map(([title, re, desc, prompt]) => {
    const hit = inv.servers.find((s) => re.test(`${s.name} ${s.target}`));
    return row(title, desc, hit ? stat('ok', `已配置 · ${esc(hit.name)}`) : `<button class="btn xs outline" data-act="mcp-ask" data-prompt="${esc(prompt)}">让 AI 帮我配置</button>`);
  }).join('');
  return `
    ${group('推荐的法律数据服务', reco, '工作台自身不联网检索；检索与判断由 AI 调用这些服务完成，返回结果仍需回原文核对。')}
    <div class="set-filter">${pills([['law', '法律相关'], ['all', '全部']], filter, 'mcp-filter')}<span class="muted">本机已配置 ${inv.servers.length} 个</span>
      <button class="btn xs ghost" data-act="doctor" style="margin-left:auto">重新读取</button></div>
    ${list.length ? group('已配置', list.map(srvRow).join('')) : '<div class="set-empty">没有读到已配置的 MCP 服务</div>'}
    <div class="set-note">这里只读取、不修改 MCP 配置：添加、停用或删除请在 ZCode 的 设置 → MCP Servers 里操作，或点上面「让 AI 帮我配置」。读取的配置文件：${inv.files.length ? inv.files.map((f) => `<span class="path" data-act="copy-text" data-text="${esc(f.file)}" title="点击复制">${esc(f.file)}</span>`).join(' ') : '未找到'}。</div>`;
}

// ---------------------------------------------------------------- 每日简报

const DEP_KIND = { ok: ['ok', '就绪'], warn: ['warn', '缺失'], manual: ['off', '需自行确认'] };

function digestGroups(cfg) {
  const d = state.doctor;
  const deps = d?.digest_deps;
  return `
    ${group('启用', `${row('简报文件夹', '简报自动化任务输出文件的位置；填写并保存后首页显示「昨日简报」，留空则不启用',
      `<input id="s-digest-dir" class="set-input wide" value="${esc(typeof cfg.digest_dir === 'string' ? cfg.digest_dir : '')}" placeholder="文件夹的完整路径" />`, 'stack')}
      <div class="set-actions in-card"><button class="btn primary" data-act="save-digest">保存</button></div>`)}
    ${group('准备工作', `<div class="set-steps">
        <div class="step"><i>1</i><div><b>建一个简报自动化任务</b><span>在 ZCode「自动化」里新建，标题里带「简报」二字，写清读取哪些邮箱与微信、输出到上面的文件夹。</span></div></div>
        <div class="step"><i>2</i><div><b>邮件工具 himalaya</b><span>命令行邮件客户端，配好工作邮箱。</span></div></div>
        <div class="step"><i>3</i><div><b>微信记录读取工具</b><span>自选开源方案，仅限本人账号。</span></div></div>
      </div>`, '工作台只负责展示简报与每天第一次打开时触发任务，不内置、也不会自动安装邮件或微信工具。详见插件 README「每日简报」。')}
    ${group('就绪情况', !d ? loading('简报依赖') : !deps ? '<div class="set-empty">未取到</div>' : deps.items.map((i) => {
      const [k, label] = DEP_KIND[i.status] || DEP_KIND.manual;
      return row(esc(i.title), `${esc(i.detail)}${i.fix ? `<br><em>建议：${esc(i.fix)}</em>` : ''}`, stat(k, label));
    }).join('') + (deps.last_error ? row('上次触发失败', esc(deps.last_error), stat('err', '失败')) : ''),
    deps?.log_file ? `简报没出来时看运行日志：<span class="path" data-act="copy-text" data-text="${esc(deps.log_file)}" title="点击复制">${esc(deps.log_file)}</span>` : '', '<button class="btn xs ghost sg-act" data-act="doctor">重新检查</button>')}`;
}

// ---------------------------------------------------------------- 关于

function aboutGroups(cfg) {
  const a = state.data?.about || {};
  const pathRow = (label, p) => row(label, p ? `<span class="path">${esc(p)}</span>` : '—', p ? copyBtn(p) : '');
  return `
    ${group('版本', `${row('律所工作台', `版本 ${esc(a.version || '—')}`, '')}${row('运行环境', `${esc(a.platform || '')} · Node ${esc(a.node || '')}`, '')}`)}
    ${updateGroup(cfg)}
    ${group('数据位置', `${pathRow('案件库', cfg.library_root)}${pathRow('工作台数据（运行状态、会话挂接、日志）', a.home)}`,
      '项目信息、期限、事项都存在各项目文件夹里，随案件库走；工作台数据只存本机状态，删除不影响案卷。')}
    ${group('诊断', `${row('交给 AI 自检', '让 AI 调用工作台自检，汇总技能冲突、文档识别、简报依赖', '<button class="btn xs outline" data-act="about-ask">开始自检</button>')}`)}`;
}

// 新版本检查（2026-11-26）：状态来自 board_data.update（服务端缓存），「检查更新」走 update_check 立即查一次
const UP_STAT = {
  available: ['warn', '有新版本'], latest: ['ok', '已是最新'], error: ['err', '检查失败'], unknown: ['', '尚未检查'], off: ['', '已关闭'],
};
function fmtTime(iso) {
  const t = Date.parse(iso || '');
  if (!t) return '';
  const d = new Date(t);
  return `${d.getMonth() + 1}月${d.getDate()}日 ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}
function updateGroup(cfg) {
  const u = state.data?.update;
  if (!u || u.status === 'off-build') return '';
  const [k, label] = UP_STAT[u.status] || UP_STAT.unknown;
  const desc = u.status === 'available' ? `最新版本 ${esc(u.latest)}${u.published_at ? `，发布于 ${esc(fmtTime(u.published_at))}` : ''}`
    : u.status === 'latest' ? `最新版本 ${esc(u.latest)}`
      : u.status === 'error' ? esc(u.error)
        : u.status === 'off' ? '不会联网查询新版本' : '打开面板后会在后台查询一次';
  const checked = u.checked_at ? `上次检查：${esc(fmtTime(u.checked_at))}` : '';
  const ctl = `${stat(k, label)}${u.status !== 'off' ? `<button class="btn xs outline" data-act="update-check"${u.checking ? ' disabled' : ''}>${ICON.refresh}检查更新</button>` : ''}`;
  const notes = u.status === 'available' && u.notes ? `<details class="set-more"><summary>更新说明</summary><div class="set-notes">${esc(u.notes)}</div></details>` : '';
  const steps = u.status === 'available' ? `<div class="set-steps">
      <div class="step"><i>1</i><div><b>取得新版</b><span>原来用 git 下载的，在安装目录运行 <code>git pull</code>；原来下载压缩包的，从发布页下载新版，解压覆盖原安装目录。</span></div></div>
      <div class="step"><i>2</i><div><b>重跑安装脚本</b><span>Windows 运行 <code>install.ps1</code>，macOS / Linux 运行 <code>./install.sh</code>。案件库与工作台数据不受影响。</span></div></div>
      <div class="step"><i>3</i><div><b>完全退出 ZCode 再打开</b><span>含托盘图标；用「ZCode 律所版」快捷方式打开，新开会话生效。</span></div></div>
    </div>` : '';
  return group('更新', `
      ${row('新版本', desc, ctl)}
      ${u.status === 'available' ? row('更新说明与下载', esc(u.url), `<button class="btn xs primary" data-act="update-open" data-url="${esc(u.url)}">打开发布页</button>`) : ''}
      ${notes}${steps}
      ${row('自动检查新版本', '每天最多查询两次 GitHub 上的发布版本号；只发送一次普通网页请求，不带任何案件或个人信息',
        `<label class="switch"><input type="checkbox" data-act="set-check-update" ${cfg.check_update !== false ? 'checked' : ''} /><span></span></label>`)}`,
  [checked, u.repo ? `发布仓库：${esc(u.repo)}` : ''].filter(Boolean).join(' · '));
}

// ---------------------------------------------------------------- 事件

on({
  'set-tab': (el) => { state.setTab = el.dataset.v; renderSetup(true); document.querySelector('.set-body')?.scrollTo?.({ top: 0 }); },
  doctor: () => loadDoctor(true),
  'digest-deps': () => loadDoctor(true),
  'open-doctor': () => { state.settings = true; state.setTab = 'skills'; render(); },
  'open-digest-setup': () => { state.settings = true; state.setTab = 'digest'; render(); },
  'open-ocr-setup': () => { state.settings = true; state.setTab = 'ocr'; render(); },
  'set-theme': (el) => { setPref('theme', el.dataset.v); renderSetup(true); },
  'set-motion': (el) => { setPref('motion', el.dataset.v); renderSetup(true); toast(el.dataset.v === 'reduce' ? '已减弱动效' : el.dataset.v === 'system' ? '动效跟随系统设置' : '已开启标准动效', 1600); },
  'set-soon': (el) => { setPref('soonDays', Number(el.dataset.v)); renderSetup(true); toast(`首页按 ${el.dataset.v} 天内算临近`, 1600); },
  'skill-filter': (el) => { state.skillFilter = el.dataset.v; renderSetup(true); },
  'mcp-filter': (el) => { state.mcpFilter = el.dataset.v; renderSetup(true); },
  'skill-toggle': async (el) => {
    const enable = !!el.dataset.on;
    el.disabled = true;
    try {
      await call('skill_toggle', { dir: el.dataset.dir, enable });
      toast(`${enable ? '已启用' : '已停用'}「${el.dataset.name}」，新开的会话生效`, 3000);
      await loadDoctor(false);
    } catch (e) { el.disabled = false; toastErr(e); }
  },
  'set-cloud-ocr': async (el) => {
    try {
      await call('lawdesk_settings', { allow_cloud_ocr: el.checked });
      if (state.data?.config) state.data.config.allow_cloud_ocr = el.checked;
      toast(el.checked ? '已允许云端识别' : '已关闭：云端识别前会先征求同意', 2400);
    } catch (e) { el.checked = !el.checked; toastErr(e); }
  },
  'ocr-ask-install': () => askAI('请帮我安装 MinerU 文档识别：① 把 MinerU 官方技能（github.com/opendatalab/MinerU-Ecosystem 里的 mineru 技能）安装到 ZCode 用户技能文件夹 ~/.zcode/skills/mineru；② 运行 npm install -g mineru-open-api 并用 mineru-open-api version 验证；③ 如果本机有 Python 3.10+，问我是否还要装本机识别 pip install -U "mineru[all]"。每一步先说明要做什么，装完调用 lawdesk_doctor 确认「文档识别」已就绪。'),
  'mcp-ask': (el) => askAI(el.dataset.prompt),
  'update-open': (el) => openLink(el.dataset.url),
  'update-check': async (el) => {
    el.disabled = true;
    try {
      const u = await call('update_check', {});
      if (state.data) state.data.update = u;
      toast(u.status === 'available' ? `有新版本 ${u.latest}` : u.status === 'latest' ? '已是最新版本' : u.status === 'error' ? `检查失败：${u.error}` : '已检查', 2600);
      renderSetup(true);
    } catch (e) { el.disabled = false; toastErr(e); }
  },
  'set-check-update': async (el) => {
    try {
      await call('lawdesk_settings', { check_update: el.checked });
      if (state.data?.config) state.data.config.check_update = el.checked;
      if (state.data?.update) state.data.update.status = el.checked ? 'unknown' : 'off';
      toast(el.checked ? '已开启新版本检查' : '已关闭新版本检查', 2000);
      renderSetup(true);
    } catch (e) { el.checked = !el.checked; toastErr(e); }
  },
  'about-ask': () => askAI('请调用 lawdesk_doctor 做一次工作台自检，用简明的中文告诉我：技能冲突、文档识别（MinerU）、每日简报依赖各是什么状态，哪些需要我处理、怎么处理。'),
  'save-settings': async () => {
    const root = $('s-root');
    const args = { default_lawyer: $('s-lawyer').value.trim() };
    if (root && !root.disabled) args.library_root = root.value.trim();
    const dirs = {};
    for (const k of CAT_ORDER) {
      const el = $(`s-dir-${k}`);
      if (el) dirs[k] = el.value.trim();
    }
    if (Object.keys(dirs).length) args.category_dirs = dirs;
    try {
      const first = !state.data?.configured;
      await call('lawdesk_settings', args);
      toast('已保存');
      if (first) state.settings = false;
      await refresh();
      render();
    } catch (e) { toastErr(e); }
  },
  'save-digest': async () => {
    try {
      await call('lawdesk_settings', { digest_dir: ($('s-digest-dir')?.value || '').trim() });
      toast('已保存');
      await refresh({ quiet: true, force: true });
      loadDoctor(false);
    } catch (e) { toastErr(e); }
  },
  'close-settings': () => { state.settings = false; render(); },
  'it-add': (el) => {
    const label = ($(`it-new-${el.dataset.cat}`)?.value || '').trim();
    if (!label) return toast('先填类型名');
    return itemTypesCall({ category: el.dataset.cat, action: 'add', label }, `已新增「${label}」`);
  },
  'it-rename': (el) => {
    const to = ($(`it-${el.dataset.cat}-${el.dataset.dir}`)?.value || '').trim();
    if (!to || to === el.dataset.from) return toast('先在左边改好名字');
    return itemTypesCall({ category: el.dataset.cat, action: 'rename', from: el.dataset.from, to }, `已改名为「${to}」`);
  },
  'it-del': (el) => itemTypesCall({ category: el.dataset.cat, action: 'remove', label: el.dataset.label }, `已删除「${el.dataset.label}」（已有事项不受影响）`),
  'it-reset': (el) => itemTypesCall({ category: el.dataset.cat, action: 'reset' }, '已恢复默认'),
});
