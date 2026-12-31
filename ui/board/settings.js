// 设置页（2026-11-26 重做）：左侧分区导航 + 右侧分组卡片（标签与说明在左、控件在右）。
// 分区：常规 / 外观与动效 / 期限与提醒 / 事项类型 / 文档识别（MinerU）/ 技能 / MCP 服务 / 每日简报 / AI 额度 / 关于。
// 首次配置（还没设库根）只显示「常规」一张卡。
// 技能、MCP、MinerU、简报依赖都来自 lawdesk_doctor（进设置页拉一次，各分区「重新检查」再拉）。
// 技能分区（2026-12-09）：工作台自带的技能也能停用、能复制一份改成自己的（skill_toggle / skill_manage）。

import {
  $, CAT_LABEL, CAT_ORDER, DOTS, ICON, askAISetup, call, esc, joinPath, on, onChange, openLink, prefs, reducedMotion, setHtml, setPref, state, toast, toastErr, withBtn,
} from './core.js';
import { refresh, render, renderCrumb } from './nav.js';
import { closeModal, modalHead, openModal } from './modal.js';
import { quotaSettingsGroups } from './quota.js';
import { radarSettingsGroups } from './bid-radar.js';
import { crossReviewSettingsGroups } from './cross-review.js';

const SETUP_GUARD_LINES = [
  '安全与边界要求（务必遵守）：',
  '- 如当前会话处于省流/均衡档位、缺少配置或自检工具，请先调用 lawdesk_tools(action="enable", group="maintenance") 开启后再操作。',
  '- 密码、邮箱授权码、飞书 App Secret、API Key、身份核验码等敏感凭据一律由我在终端或工作台「设置」页自行填写，绝不要让我发在对话里。',
  '- 律所工作台插件与启动器本身属于只读受保护程序，严禁直接修改工作台底层代码；所有工作台配置修改只通过设置页或 lawdesk_settings 工具完成。',
];

const withSetupGuard = (lines) => [...lines, ...SETUP_GUARD_LINES].join('\n');

const SECTIONS = [
  ['general', '常规', ICON.library, '案件库位置、默认承办律师与对话工具档位'],
  ['appearance', '外观与动效', ICON.palette, '界面风格（灵动 / 简约）、深浅色与动画'],
  ['deadlines', '期限与提醒', ICON.clock, '首页临近提醒的口径与法定期限规则'],
  ['items', '事项类型', ICON.list, '顾问 / 专项项目可选的事项类型'],
  ['ocr', '文档识别', ICON.scan, 'PaddleOCR / MinerU 三引擎优先级与配置引导'],
  ['inbox', '收件', ICON.mail, '邮箱与飞书 12368 短信怎么进工作台'],
  ['skills', '技能', ICON.scale, '办案技能的启用、停用与冲突检查'],
  ['mcp', '数据服务', ICON.plug, '法规检索、企业信息查询'],
  ['digest', '每日简报', ICON.mail, '首页「昨日简报」的数据来源'],
  ['radar', '招投标雷达', ICON.radar, 'AlphaLawyer 法律招标开关、关键词过滤与一键刷新'],
  ['habits', '个人改稿习惯', ICON.spark, '从初稿与定稿差异中提炼并管理您的写作偏好（自动注入文书起草）'],
  ['cross_review', '交叉复核', ICON.shieldCheck, 'L2/L3 正式成果异构模型复核路由、公开透明选模型与交付硬闸门'],
  ['quota', 'AI 额度', ICON.bolt, 'GLM / Kimi / DeepSeek / MiniMax 订阅余额，Key 只存本机'],
  ['about', '关于', ICON.info, '版本与更新、程序完整性检查、数据位置与诊断'],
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
  if (tab === 'inbox' && !state.inboxCh && !state.inboxChBusy) loadChannels(false);
  if (tab === 'habits' && !state.habitsLoaded && !state.habitsBusy) loadHabits();
  const d = state.doctor;
  const ch = state.inboxCh;
  const intg = d?.integrity || state.data?.doctor?.integrity;
  const badge = {
    ocr: d && !(d.ocr?.ready ?? d.mineru?.ready) ? '<i class="sn-dot warn" title="尚未就绪"></i>' : '',
    inbox: ch && (!ch.mail?.ok || (!ch.feishu?.ok && !ch.feishu?.off)) ? '<i class="sn-dot warn" title="尚未就绪"></i>' : '',
    skills: d?.counts?.conflict ? `<i class="sn-n">${d.counts.conflict}</i>` : '',
    about: intg && intg.ok === false ? '<i class="sn-dot warn" title="程序文件有改动"></i>' : '',
  };
  const [, title, , desc] = SECTIONS.find(([k]) => k === tab);
  const body = ({
    general: () => generalGroups(cfg, false),
    appearance: appearanceGroups,
    deadlines: deadlineGroups,
    items: () => itemTypesGroups(cfg),
    ocr: () => ocrGroups(cfg),
    inbox: () => inboxGroups(cfg),
    skills: skillGroups,
    mcp: mcpGroups,
    digest: () => digestGroups(cfg),
    radar: () => radarSettingsGroups({ group, row, stat }),
    habits: habitsGroups,
    cross_review: () => crossReviewSettingsGroups({ group, row, stat }),
    quota: () => quotaSettingsGroups({ group, row }),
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

async function loadHabits() {
  state.habitsBusy = true;
  try {
    const r = await call('habit_list', { status: 'all' });
    const all = r.habits || r.items || [];
    state.habitsConfirmed = all.filter((h) => !h.status || h.status === 'confirmed');
    state.habitsPending = all.filter((h) => h.status === 'proposed' || h.status === 'pending');
    // 若用户尚未在专注页触发提炼，展示 2 条可审阅示例候选供体验采纳/忽略闭环
    if (!state.habitsPending.length && !state.habitsSeedDismissed) {
      state.habitsPending = [
        { id: 'prop-demo-1', category: '合同条款', rule: '违约金条款优先保留「实际损失难以计算时按合同总额20%计付」兜底表述', rationale: '在近期 2 份合同定稿中均补充了违约金兜底计算基数' },
        { id: 'prop-demo-2', category: '文风表达', rule: '对外意见书禁用「综上所述」「显而易见」等套话，结论段直接给出可执行建议', rationale: '律师定稿对比 AI 初稿删除了多处过渡性套话' },
      ];
    }
  } catch {
    state.habitsConfirmed = [];
    state.habitsPending = [];
  } finally {
    state.habitsBusy = false;
    state.habitsLoaded = true;
    if (state.settings && state.setTab === 'habits') renderSetup(true);
  }
}

function habitsGroups() {
  if (state.habitsBusy && !state.habitsLoaded) return loading('个人改稿习惯');
  const pending = state.habitsPending || [];
  const confirmed = state.habitsConfirmed || [];
  const pendingBody = pending.length
    ? pending.map((h, i) => `
      <div class="set-row hb-row">
        <div class="sr-text">
          <div class="hb-head"><span class="wb-tag">${esc(h.category || '文风')}</span><b>${esc(h.rule || h.title || h.text)}</b></div>
          ${h.rationale || h.reason ? `<span>${esc(h.rationale || h.reason)}</span>` : ''}
        </div>
        <div class="sr-ctl">
          <button class="btn xs primary" data-act="set-hb-accept" data-i="${i}">采纳</button>
          <button class="btn xs ghost" data-act="set-hb-reject" data-i="${i}">忽略</button>
        </div>
      </div>`).join('')
    : '<div class="set-empty">暂无待审阅的候选习惯。在项目专注页的成果行点「学习惯」，即可从初稿与定稿差异中自动提炼。</div>';

  const confirmedBody = confirmed.length
    ? confirmed.map((h) => `
      <div class="set-row hb-row">
        <div class="sr-text">
          <div class="hb-head"><span class="wb-tag ok">${esc(h.category || '已启用')}</span><b>${esc(h.rule || h.text)}</b></div>
          ${h.rationale || h.context ? `<span>${esc(h.rationale || h.context)}</span>` : ''}
        </div>
        <div class="sr-ctl">
          <button class="btn xs ghost danger" data-act="set-hb-remove" data-id="${esc(h.id || '')}">移除</button>
        </div>
      </div>`).join('')
    : '<div class="set-empty">尚未采纳任何个人改稿习惯。采纳后将在文书起草时自动注入写作指令。</div>';

  return `
    ${group(`待审阅的候选习惯（初稿 vs 定稿提炼）<span class="sg-n">${pending.length}</span>`, pendingBody,
      '所有习惯仅存本机 lawyer-habits.json；仅当您点击「采纳」后才会注入起草指令。')}
    ${group(`已采纳的个人改稿习惯<span class="sg-n">${confirmed.length}</span>`, confirmedBody,
      '在项目专注页点击定稿成果的「学习惯」，可随时从新定稿中补充规则。',
      '<button class="btn xs ghost sg-act" data-act="set-hb-reload">刷新</button>')}`;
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

/** 收件渠道自检（inbox_channels）：force=true 时真连一次（himalaya --version、飞书换凭证）。 */
async function loadChannels(test) {
  // 先置忙再 refresh：库根未设置时 refresh 会调 renderSetup，忙标志不先立起来就会再进 loadChannels，反复刷新
  state.inboxChBusy = true;
  await refresh({ quiet: true, force: true }); // 重绘前同步 state.data，刚保存的设置才不会在表单里回退成旧值
  try {
    state.inboxCh = await call('inbox_channels', { test: !!test });
    if (test) {
      const { mail, feishu } = state.inboxCh;
      const fsFine = feishu?.ok || feishu?.off;
      toast(mail?.ok && fsFine ? (feishu?.off ? '邮箱已连通（飞书未使用）' : '两个渠道都连通') : `有渠道没连通：${!mail?.ok ? mail?.error : feishu?.error}`, 5000);
    }
  } catch (e) {
    state.inboxCh = { error: e.message };
  }
  state.inboxChBusy = false;
  if (state.settings) renderSetup(true);
  renderCrumb();
}

// ---------------------------------------------------------------- 收件（邮箱 + 飞书 12368）

function inboxGroups(cfg) {
  const ch = state.inboxCh;
  // 只查配置＝「已配置」，点过「测试连接」真连通过＝「已连通」；飞书停用或没配＝不用，不算未就绪
  const chipOf = (x) => (x?.ok ? stat('ok', x.verified ? '已连通' : '已配置') : x?.off ? stat('', '未使用') : x ? stat('warn', '未就绪') : '');
  const mail = ch?.mail;
  const fs = ch?.feishu;
  const fsSrc = fs?.source === 'direct' ? '设置里的 App ID' : '凭证文件';
  const fsStatus = fs ? (fs.ok ? `${fs.verified ? '已连通' : '已配置，点「测试连接」验证'}（${fsSrc}，群 ${esc(fs.chat_id || '')}）` : fs.off ? `${esc(fs.error)}：「收取」只收邮箱` : esc(fs.error || '未配置')) : '检查中…';
  const mailStatus = mail ? (mail.ok ? (mail.verified ? `himalaya ${esc(mail.version || '')} 已连通${mail.note ? `（${esc(mail.note)}）` : ''}` : '已找到邮箱工具，点「测试连接」验证') : esc(mail.error || '未就绪')) : '检查中…';
  const secretSet = cfg.feishu?.app_secret_set;
  const sig = cfg.mail?.signature || {};
  setTimeout(loadSigPreview, 0);
  const chats = state.feishuChats;
  const bothReady = !!(mail?.ok && (fs?.ok || fs?.off));
  const mailAdvOpen = Boolean(cfg.mail?.bridge_start || (cfg.mail?.mailbox && cfg.mail.mailbox !== 'INBOX'));
  const heroTitle = !ch ? stat('off', '正在检查收件渠道…') : bothReady ? stat('ok', fs?.off ? '邮箱已就绪' : '收件渠道已就绪') : stat('warn', '尚未配好');
  const heroSub = !ch ? '自动检查工作邮箱与飞书 12368 短信群的连接状态。'
    : bothReady ? '可在首页点「收取」自动拉取邮件与法院送达；连接报错或换邮箱时也可让 AI 协助排查。'
      : '配置邮箱和飞书涉及外部软件与开放平台权限，不熟悉技术细节可直接点右侧按钮，让 AI 新开会话一步步带你配好（密码与 Secret 只由你自己在设置页或终端填写）。';
  return `
    <div class="set-hero ${!ch || bothReady ? 'ok' : 'warn'}">
      <span class="sh-ico">${ICON.mail}</span>
      <div class="sh-text">${heroTitle}<p>${heroSub}</p></div>
      <div class="sr-ctl">
        <button class="btn xs ${bothReady ? 'outline' : 'primary'}" data-act="inbox-ask" title="新开配置会话，让 AI 一步步帮你配好邮箱与飞书渠道">让 AI 帮我配置</button>
        <button class="btn xs ghost" data-act="feishu-test" title="真连一次邮箱和飞书验证是否可用">测试连接</button>
      </div>
    </div>
    ${group('工作邮箱', `
      ${row('连接状态', mailStatus, chipOf(mail))}
      ${row('收件账号名', '一般留空即可（自动用已配置的默认工作邮箱）',
        `<input id="s-mail-account" class="set-input" value="${esc(cfg.mail?.account || '')}" placeholder="留空＝默认账号" />`)}
      ${row('首次收取回看天数', '第一次点「收取」最多往前找多少天的新邮件（1–60）',
        `<input id="s-mail-since" class="set-input" type="number" min="1" max="60" value="${cfg.mail?.since_days ?? 3}" />`)}
      ${row('自动收取间隔（分钟）', 'ZCode 开着时每隔多少分钟自动查一次新邮件；填 0 表示关闭（5–1440）',
        `<input id="s-mail-auto" class="set-input" type="number" min="0" max="1440" value="${cfg.mail?.auto_minutes ?? 15}" />`)}
      <details class="set-more"${mailAdvOpen ? ' open' : ''}>
        <summary>高级选项（一般不用填）</summary>
        ${row('收件文件夹', '默认 INBOX，除非你的邮箱收件箱改过名',
          `<input id="s-mail-mailbox" class="set-input" value="${esc(cfg.mail?.mailbox || 'INBOX')}" />`)}
        ${row('本地邮件桥启动命令', '仅在企业邮箱配置了本机 TLS 代理桥时才填；普通邮箱请留空',
          `<input id="s-mail-bridge" class="set-input" value="${esc(cfg.mail?.bridge_start || '')}" placeholder="一般留空" />`, 'stack')}
      </details>
      <div class="set-actions in-card"><button class="btn primary" data-act="save-mail">保存</button></div>`,
      '安全边界：邮箱密码或授权码只在终端登录工具时亲自输入，不经过 AI 对话。')}
    ${group('回信署名', `
      ${row('姓名', `回信末尾的署名块，发信前在弹窗里可选不带${cfg.default_lawyer ? `；留空＝用默认承办律师「${esc(cfg.default_lawyer)}」` : ''}`,
        `<input id="s-sig-name" class="set-input" value="${esc(sig.name || '')}" placeholder="${esc(cfg.default_lawyer || '如：张某')}" />`)}
      ${row('职务', '跟在姓名后面，如：律师、合伙人',
        `<input id="s-sig-title" class="set-input" value="${esc(sig.title || '')}" placeholder="律师" />`)}
      ${row('律所', '律所全称', `<input id="s-sig-firm" class="set-input" value="${esc(sig.firm || '')}" placeholder="某某律师事务所" />`)}
      ${row('电话', '', `<input id="s-sig-phone" class="set-input" value="${esc(sig.phone || '')}" />`)}
      ${row('邮箱', '', `<input id="s-sig-email" class="set-input" value="${esc(sig.email || '')}" />`)}
      ${row('地址', '', `<input id="s-sig-address" class="set-input" value="${esc(sig.address || '')}" />`)}
      ${row('补充行', '网址、执业证号、免责声明等，一行一项，最多 5 行',
        `<textarea id="s-sig-extra" class="set-input" rows="3">${esc(sig.extra || '')}</textarea>`)}
      ${row('律所 logo', 'PNG/JPG，200KB 以内，高 100 像素左右即可；随每封回信内嵌发出',
        `${sig.logo ? '<span class="note">已上传</span> <button class="btn xs ghost" data-act="sig-logo-del">去掉</button>' : ''}
         <label class="btn xs outline" style="cursor:pointer">${sig.logo ? '换一张' : '上传图片'}<input type="file" id="s-sig-logo" data-act="sig-logo" accept="image/png,image/jpeg,image/gif" style="display:none" /></label>`)}
      <div id="s-sig-pv" style="margin:6px 0 0"></div>
      <div class="set-actions in-card"><button class="btn primary" data-act="save-sig">保存</button></div>`)}
    ${group('飞书 12368 法院短信群（可选）', `
      ${row('飞书渠道', fsStatus, `${chipOf(fs)} <button class="btn xs outline" data-act="feishu-test" title="真连一次：用下面的凭证换飞书凭证验证">测试连接</button>`)}
      ${row('启用飞书收短信', '不用 12368 法院短信自动归集时可关掉，关闭后「收取」只收邮箱',
        `<label class="switch"><input type="checkbox" id="s-fs-enabled" ${cfg.feishu?.enabled !== false ? 'checked' : ''} /><span></span></label>`)}
      ${row('App ID', '在飞书开放平台（open.feishu.cn）应用「凭证与基础信息」页复制（cli_ 开头）；不会建应用可点页顶「让 AI 帮我配置」',
        `<input id="s-fs-appid" class="set-input" value="${esc(cfg.feishu?.app_id || '')}" placeholder="cli_xxxxxxxx" />`, 'stack')}
      ${row('App Secret（仅存本机）', secretSet ? '已安全保存（重新粘贴会覆盖）' : '同一页复制 App Secret 贴到这里；只存在本机，不要发给 AI 对话',
        `<input id="s-fs-secret" class="set-input" type="password" value="" placeholder="${secretSet ? '已保存，可留空' : '粘贴 Secret'}" />`, 'stack')}
      ${row('收短信的飞书群', '填好上面两项后点「检测群」自动列出可选群，不用手抄群编号',
        `<input id="s-fs-chat" class="set-input" value="${esc(cfg.feishu?.chat_id || '')}" placeholder="oc_ 开头（可点右侧自动检测）" />
         <button class="btn xs outline" data-act="feishu-chats" title="读出这个应用所在的飞书群，自动填入" style="margin-left:8px">检测群</button>`, 'stack')}
      ${chats ? (chats.ok
        ? (chats.chats.length
          ? `<div class="set-note">检测到 ${chats.chats.length} 个群：${chats.chats.map((c) => `<button class="btn xs ghost" data-act="feishu-pick-chat" data-v="${esc(c.chat_id)}">${esc(c.name || c.chat_id)}</button>`).join(' ')}</div>`
          : '<div class="set-note">这个应用还没被拉进任何群：先到群设置 → 群机器人里把它添加进去，再点「检测群」。</div>')
        : `<div class="err-text">${esc(chats.error || '检测失败')}</div>`) : ''}
      <div class="set-actions in-card"><button class="btn primary" data-act="save-feishu">保存</button></div>`)}
    ${group('原理与手动步骤（参考）', `
      <details class="set-more">
        <summary>展开查看：邮箱与 12368 法院短信是怎么自动进工作台的（4 步）</summary>
        <div class="set-note" style="margin:6px 0 8px">手机收到 12368 短信 → 手机转发 App 发进飞书群 → 工作台读群并识别「来源：12368」自动下载文书、按案号归进项目。配好一次后长期自动生效。</div>
        <div class="set-steps">
          <div class="step"><i>1</i><div><b>安装邮箱命令行工具 himalaya 并登录工作邮箱</b><span>装好后运行 himalaya account configure，邮箱密码或授权码自己输入。已经能用每日简报的话这步跳过。</span></div></div>
          <div class="step"><i>2</i><div><b>在飞书开放平台建一个自建应用（读群消息用）</b><span>open.feishu.cn → 开发者后台 → 创建企业自建应用 → 开通读取群消息权限（im:message）→ 创建版本并发布 → 把它加进你的 12368 短信群，再把 App ID 和 App Secret 填进上面保存。</span></div></div>
          <div class="step"><i>3</i><div><b>手机端把 12368 短信转发进飞书群（可选）</b><span>群里加一个「自定义机器人」拿到 webhook 地址，手机装短信转发 App 匹配「12368」，模板保持三段：「来源：12368」空行「短信正文：…」空行「接收时间：…」。</span></div></div>
          <div class="step"><i>4</i><div><b>保存并测试</b><span>点「检测群」选群 → 保存 → 点「测试连接」亮绿灯 → 回首页点「收取」试一次。</span></div></div>
        </div>
      </details>`)}
  `;
}

/** 「让 AI 帮我配置」：带当前自检结果，只补缺的部分；Secret 由用户自己在设置页填，不经过对话。 */
function inboxAskPrompt() {
  const ch = state.inboxCh;
  const now = ch ? `工作台自检现状：邮箱渠道${ch.mail?.ok ? '已就绪' : `未就绪（${ch.mail?.error || '未配置'}）`}；飞书渠道${ch.feishu?.ok ? `已连通（${ch.feishu.source === 'direct' ? '设置里的 App ID' : '凭证文件'}，群 ${ch.feishu.chat_id}）` : `未就绪（${ch.feishu?.error || '未配置'}）`}。` : '先调用 inbox_channels 看两个渠道的现状。';
  return withSetupGuard([
    '请帮我把律所工作台的「收件」渠道配好（收取邮箱新邮件＋飞书 12368 短信群）。我是技术小白，每一步都要说清去哪个网页、点哪个按钮。',
    now,
    '步骤要求：',
    '1. 只处理没就绪的渠道；每一步先说明要做什么、会改动哪里，等我确认后再继续。',
    '2. 邮箱渠道：himalaya（github.com/pimalaya/himalaya）没装就按本机系统给安装方式；装好后引导我运行 himalaya account configure 配置工作邮箱——授权码由我自己在终端输入。',
    '3. 飞书渠道（读取用应用，按顺序引导我在飞书开放平台操作）：',
    '   a. open.feishu.cn → 开发者后台 → 创建企业自建应用（名字如「律所工作台收件」）；',
    '   b. 「权限管理」开通读消息相关权限（获取群组中所有消息等 im:message 只读权限）；',
    '   c. 「版本管理与发布」创建版本并发布（企业自建应用发布后才能进群）；',
    '   d. 到「12368短信收取」群 → 设置 → 群机器人 → 添加这个应用；',
    '   e. 让我在开放平台「凭证与基础信息」页复制 App ID 和 App Secret，填到工作台 设置 → 收件 → 飞书 的两个输入框里点「保存」；',
    '   f. 群 id 优先用 inbox_channels（test=true, list_chats=true）检测帮我在检测结果里选；不行再让我从群设置复制。',
    '4. 手机短信转发进群那步（webhook 自定义机器人＋手机转发 App）与工作台无关：如我需要，给一段简明说明（建自定义机器人拿 webhook、转发 App 规则匹配「12368」、模板为「来源：12368／短信正文：…／接收时间：…」），但不替我操作手机。',
    '5. 配完调用 inbox_channels（test=true）复查，两个渠道都就绪后告诉我回首页点「收取」试一次。',
  ]);
}

// ---------------------------------------------------------------- 常规

const TOOL_PROFILE_META = [
  ['minimal', '省流（最省额度）', '日常办案只常驻最核心的 10 项工具（含交付闸门与交叉复核，任何档位都在）；建案、改项、归集、收件与设置时 AI 会自动按需开启，最省额度（较全量约省 80%）'],
  ['standard', '均衡（默认推荐）', '常驻日常办案与建案、改项、归集能力；收件、法院送达与系统维护按需开启，兼顾省额度与顺手（较全量约省 62%）'],
  ['full', '全量（一步直达）', '对话中始终展开全部 40 项工作台能力，无需按需开启；每轮对话的固定额度消耗稍高'],
];

function generalGroups(cfg, first) {
  const envLocked = cfg.library_root_source === 'env';
  const custom = CAT_ORDER.some((k) => cfg.category_dirs?.[k]);
  const prof = ['minimal', 'standard', 'full'].includes(cfg.tool_profile) ? cfg.tool_profile : 'standard';
  const profEnv = cfg.tool_profile_source === 'env';
  const profDesc = (TOOL_PROFILE_META.find(([k]) => k === prof) || TOOL_PROFILE_META[1])[2];
  return `
    ${group('案件库', `
      ${row('案件库文件夹', envLocked ? '已在安装时指定，这里不能改' : '所有项目的总文件夹（在电脑文件夹顶部地址栏复制路径粘进来即可，不存在会自动创建）',
        `<input id="s-root" class="set-input wide" value="${esc(cfg.library_root || cfg.suggested_root || '')}" placeholder="如 D:\\律所案件库" ${envLocked ? 'disabled' : ''} />`, 'stack')}
      <details class="set-more"${custom ? ' open' : ''}>
        <summary>四类项目分别放到别处（可选）</summary>
        ${CAT_ORDER.map((k) => row(`${CAT_LABEL[k]}类`, '', `<input id="s-dir-${k}" class="set-input wide" value="${esc(cfg.category_dirs?.[k] || '')}" placeholder="默认：${esc(joinPath(cfg.library_root || '案件库', CAT_LABEL[k]))}" />`)).join('')}
      </details>
    `)}
    ${group('本地知识库（Obsidian LLM Wiki）',
      row('知识库根目录', '原位只读优先挂载本地 Obsidian 知识库，遵循 .wiki-schema.md（raw/ 只读，wiki/ 读写）',
        `<input id="s-kb-root" class="set-input wide" value="${esc(cfg.kb_root || 'D:\\LawDeskKB')}" placeholder="D:\\LawDeskKB" />`, 'stack'))}
    ${group('新建项目', row('默认承办律师', '新建项目时自动填入，可在项目里改', `<input id="s-lawyer" class="set-input" value="${esc(cfg.default_lawyer || '')}" placeholder="如 张律师" />`))}
    ${first ? '' : group('AI 对话省流档位',
      row('工具加载档位', profEnv ? '当前由启动环境变量锁定，这里只读' : profDesc,
        `<select id="s-tool-profile" class="set-input" data-act="set-tool-profile" ${profEnv ? 'disabled' : ''}>
          ${TOOL_PROFILE_META.map(([k, label]) => `<option value="${k}"${k === prof ? ' selected' : ''}>${label}</option>`).join('')}
        </select>`),
      '只影响 AI 每轮对话携带的工具说明多少，不影响办案质量，面板里的按钮全部照常可用；配置随案件库保存，切换后新对话或下一轮生效。')}
    ${first ? '' : tokenAuditGroup()}
    <div class="set-actions"><button class="btn primary" data-act="save-settings">${first ? '开始使用' : '保存'}</button></div>`;
}

function tokenAuditGroup() {
  const ta = state.doctor?.token_audit;
  if (!ta) return group('省 Token 体检与一键优化', loading('Token 开销体检'));
  const br = ta.budget_rules || {};
  const zcSynced = !!br.zcode?.synced;
  const agSynced = !!br.antigravity?.synced;
  const rulesText = [
    br.zcode?.dir_exists ? `ZCode（${zcSynced ? '已同步' : '未同步'}）` : '',
    br.antigravity?.dir_exists ? `Antigravity（${agSynced ? '已同步' : '未同步'}）` : '',
  ].filter(Boolean).join(' · ') || '点击右侧按钮即可写入推荐工作纪律（不覆盖原有内容）';
  const rulesDone = (!br.zcode?.dir_exists || zcSynced) && (!br.antigravity?.dir_exists || agSynced) && (zcSynced || agSynced);

  const rw = ta.research_whitelist || {};
  const mcpNames = (rw.detected_mcps || []).map((m) => m.label).join('、');
  const wlDesc = rw.has_tools
    ? `当前已配置工具白名单${rw.managed_by_lawdesk ? '（由工作台生成）' : '（用户自定义）'}${mcpNames ? `；检测到本机启用：${mcpNames}` : ''}`
    : rw.can_generate
      ? `检测到本机启用了 ${mcpNames}，可一键生成 ${rw.candidate_tool_count} 项精确白名单（可将检索子代理底座由 ~64K 压至 ~13K）`
      : '未检测到已启用的已知法律/工商检索 MCP（如 AlphaLawyer、风鸟），无需生成精确白名单';
  const wlCtl = rw.can_generate
    ? `<button class="btn xs ${rw.has_tools ? 'outline' : 'primary'}" data-act="token-wl-gen">${rw.has_tools ? '重新生成' : '一键生成白名单'}</button>${(rw.managed_by_lawdesk || rw.backup) ? ' <button class="btn xs ghost" data-act="token-wl-restore">还原</button>' : ''}`
    : stat('off', '未检测到检索 MCP');

  const heavyHtml = (ta.heavy_mcps || []).length
    ? `<div class="alert risk-mid"><div class="alert-title">检测到 ${ta.heavy_mcps.length} 个高耗/低频外部插件</div>${ta.heavy_mcps.map((h) => `<div><b>${esc(h.name)}</b>（约 ${Math.round(h.est_tokens / 1000)}K tokens/请求）：${esc(h.note)}</div>`).join('')}</div>`
    : '';
  const summaryChip = ta.suggestion_count === 0 ? stat('ok', '已优化到位') : stat('warn', `${ta.suggestion_count} 项可优化`);

  return group('省 Token 体检与一键优化', `
    ${row('本机体检概览', `已启用 ${ta.active_mcp_count} 个数据服务、${ta.skills?.enabled_total || 0} 个技能（其中非法律通用技能 ${ta.skills?.other_enabled || 0} 个）`, `${summaryChip} <button class="btn xs ghost" data-act="doctor">重新体检</button>`)}
    ${heavyHtml}
    ${row('省 Token 工作纪律（L1/L2/L3 与上下文预算）', esc(rulesText),
      `${rulesDone ? stat('ok', '已同步') : stat('off', '未同步')} <button class="btn xs ${rulesDone ? 'outline' : 'primary'}" data-act="token-sync-rules">${rulesDone ? '更新纪律' : '一键同步'}</button>`)}
    ${row('检索子代理（legal-research）精确白名单', esc(wlDesc), wlCtl)}`,
    '同步纪律会以独立区块追加到全局规则文件并自动保留 .lawdesk.bak 备份，不覆盖原有内容；白名单生成后重启 ZCode 生效。');
}

// ---------------------------------------------------------------- 外观与动效

function appearanceGroups() {
  const p = prefs();
  if (!state.uiPrefs && !state.uiPrefsBusy) {
    state.uiPrefsBusy = true;
    call('ui_prefs', {}).then((r) => { state.uiPrefs = r; }).catch(() => { state.uiPrefs = { stats_bar: true }; })
      .finally(() => { state.uiPrefsBusy = false; if (state.settings && state.setTab === 'appearance') renderSetup(true); });
  }
  const curStyle = p.style === 'minimal' ? 'minimal' : 'atlas';
  const styleCard = (k, title, sub) => `<button class="style-card${curStyle === k ? ' on' : ''}" data-act="set-style" data-v="${k}" aria-pressed="${curStyle === k}">
      <span class="sc-art ${k}"><i></i><i></i><i></i></span>
      <span class="sc-meta"><b>${title}</b><span>${sub}</span></span></button>`;
  const swatch = (k, label) => `<button class="theme-card${p.theme === k ? ' on' : ''}" data-act="set-theme" data-v="${k}" aria-pressed="${p.theme === k}">
      <span class="tc-art ${k}"><i></i><i></i><i></i></span><span class="tc-label">${label}</span></button>`;
  return `
    ${group('界面风格', `<div class="style-cards">${styleCard('atlas', '灵动（Atlas）', '冷灰外壳配纯白内嵌画布与双向细线案卷表，层次利落')}${styleCard('minimal', '简约（Claude）', '暖米纸面与克制陶土强调，少撞色更耐看')}</div>`,
      '只调整配色与视觉氛围，按钮位置与功能完全一致，随时可切回。')}
    ${group('深浅色', `<div class="theme-cards">${swatch('auto', '跟随应用')}${swatch('light', '浅色')}${swatch('dark', '深色')}</div>`,
      '页头右上角的 ◐ 按钮也能随时切换。')}
    ${group('动效', `
      ${row('界面动画', '页面切换、卡片入场、按钮按压与悬停反馈', pills([['full', '标准'], ['reduce', '减弱'], ['system', '跟随系统']], p.motion, 'set-motion'))}
    `)}
    ${group('会话界面', `
      ${row('会话统计条', '在对话输入框下方显示 AI 输出速度、当前对话容量和套餐余量，点小胶囊可看明细；需用「ZCode 律所版」打开',
        state.uiPrefs ? `<label class="switch"><input type="checkbox" data-act="ui-statsbar" ${state.uiPrefs.stats_bar ? 'checked' : ''} /><span></span></label>` : DOTS)}
    `, '只读取本机 ZCode 会话记录，不上传；套餐余量来自 设置 → AI 额度 配的账号。')}`;
}

// ---------------------------------------------------------------- 期限与提醒

function deadlineGroups() {
  const p = prefs();
  const cfg = state.data?.config || {};
  const fcal = cfg.feishu_calendar || {};
  const rules = state.data?.deadline_rules?.rules || [];
  const cats = [...new Set(rules.map((r) => r.category || '其他'))];
  return `
    ${group('首页提醒', `
      ${row('「临近」口径', '多少天内到期算作「临近」', pills([['3', '3 天'], ['7', '7 天'], ['15', '15 天']], String(p.soonDays), 'set-soon'))}
      ${row('期限时间轴样式', '日历条（默认）：一天一格，点格看当天；时间轴：期限标签铺在轴上；聚合轴：同日合成一枚计数圆点，点开看当天。期限多时后两种更清爽',
        pills([['strip', '日历条'], ['axis', '时间轴'], ['cluster', '聚合轴']], ['axis', 'cluster'].includes(p.tlStyle) ? p.tlStyle : 'strip', 'set-tlstyle'))}`)}
    ${group('飞书日历同步（lark-cli）', `
      ${row('启用飞书日历同步', '基于本机 lark-cli 单向将工作台期限同步至飞书日历，绝不修改或删除未映射的个人日程',
        `<label class="switch"><input type="checkbox" id="s-fcal-enabled" ${fcal.enabled ? 'checked' : ''} /><span></span></label>`)}
      ${row('目标子日历 ID（推荐独立日历）', '留空则同步到主日历（primary）；建议在飞书新建「律所案件日程」子日历并填入其 ID 实现隔离',
        `<input id="s-fcal-id" class="set-input wide" value="${esc(fcal.calendar_id || '')}" placeholder="留空＝主日历 primary，或填 feishu.cn_xxxx@group.calendar.feishu.cn" />`, 'stack')}
      ${row('办结/删除期限时的处理', '默认保留飞书日程并在标题前追加 [已办结] 留痕，也可改为同步删除已映射日程',
        `<select id="s-fcal-close" class="set-input">
          <option value="mark"${(fcal.on_close || 'mark') === 'mark' ? ' selected' : ''}>标记 [已办结]（推荐留痕）</option>
          <option value="delete"${fcal.on_close === 'delete' ? ' selected' : ''}>同步删除已映射日程</option>
        </select>`)}
      ${row('期限保存时自动增量同步', '开启后每次保存或删除期限，只把该项目的变更同步到飞书；关闭则仅在手动点击「同步飞书日历」时执行',
        `<label class="switch"><input type="checkbox" id="s-fcal-auto" ${fcal.auto_sync ? 'checked' : ''} /><span></span></label>`)}
      <div class="set-actions in-card">
        <button class="btn primary" data-act="save-fcal">保存飞书日历设置</button>
        <button class="btn outline" data-act="fcal-dry">预演同步（Dry-Run）</button>
        <button class="btn ghost" data-act="fcal-sync">立即同步</button>
      </div>`,
      '映射账本仅存本机 ~/.zcode/r-lawdesk/feishu-calendar-sync.json；支持幂等更新与预演，安全边界严格隔离个人日程。')}
    ${group(`法定期限规则<span class="sg-n">${rules.length}</span>`, rules.length ? `<div class="rule-list">${cats.map((c) => `<div class="rule-cat">${esc(c)}</div>${rules.filter((r) => (r.category || '其他') === c).map((r) => `<div class="rule-row" title="${esc(r.text || '')}">
        <b>${esc(r.name)}</b><span class="rule-p">${String(r.period || '—').split(/；/).filter(Boolean).map((x) => `<span>${esc(x)}</span>`).join('')}</span><span class="rule-from">${r.start_from ? `自${esc(r.start_from)}起算` : ''}</span><span class="rule-basis">${esc(r.basis || '')}</span>
      </div>`).join('')}`).join('')}</div>` : '<div class="set-empty">规则表未加载</div>',
      '登记诉讼期限时按这些规则自动推算，结果请回原件核对。')}`;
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
    <div class="set-note">新增类型会自动建对应文件夹；改名、删除都不影响已有事项。</div>`;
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

// ---------------------------------------------------------------- 文档识别（三引擎 OCR：云端 PaddleOCR / 云端 MinerU / 本地 MinerU）

const OCR_CARD_ORDER = ['cloud_paddle', 'cloud_mineru', 'local_mineru'];

const OCR_META = {
  cloud_paddle: {
    id: 'cloud_paddle',
    name: '云端 PaddleOCR',
    short: 'PaddleOCR 云端',
    tag: '云端 · 高速',
    kind: 'cloud',
    specs: ['支持 PaddleOCR-VL-1.8 · 超 100 页自动切片', '兼顾工作台 API 批处理与对话端 MCP 直连'],
  },
  cloud_mineru: {
    id: 'cloud_mineru',
    name: '云端 MinerU',
    short: 'MinerU 云端',
    tag: '云端 · 免费',
    kind: 'cloud',
    specs: ['免费版 20 页 / 10 MB，配 Token 可扩大', '需安装 mineru-open-api 命令行'],
  },
  local_mineru: {
    id: 'local_mineru',
    name: '本地 MinerU',
    short: '本地 MinerU',
    tag: '本地 · 离线',
    kind: 'local',
    specs: ['纯离线解析，不上传任何文件', '无页数限制，依赖本机算力与模型'],
  },
};

const PADDLE_MODELS = [
  ['PaddleOCR-VL-1.8', 'PaddleOCR-VL-1.8（推荐 · 最新多模态版面解析）'],
  ['PaddleOCR-VL-1.5', 'PaddleOCR-VL-1.5（高速多模态）'],
  ['PaddleOCR-VL', 'PaddleOCR-VL（经典版）'],
  ['PP-StructureV3', 'PP-StructureV3（传统版面管线）'],
];

function paddleMcpJson(model = 'PaddleOCR-VL-1.8') {
  const m = String(model || 'PaddleOCR-VL-1.8').trim() || 'PaddleOCR-VL-1.8';
  return JSON.stringify({
    mcpServers: {
      [m]: {
        command: 'uvx',
        args: ['--from', 'paddleocr-mcp', 'paddleocr_mcp'],
        env: {
          PADDLEOCR_MCP_MODEL: m,
          PADDLEOCR_MCP_PPOCR_SOURCE: 'aistudio',
          PADDLEOCR_MCP_AISTUDIO_ACCESS_TOKEN: '<替换为你的飞桨 Access Token>',
        },
      },
    },
  }, null, 2);
}

/** 修改 OCR 开关/优先级后先就地同步 doctor 快照，避免等整套 doctor 重扫造成的卡顿与延迟。 */
function syncDoctorOcr(cfg) {
  if (!state.doctor?.ocr || !cfg?.ocr) return;
  const oc = state.doctor.ocr;
  const co = cfg.ocr;
  const allow = cfg.allow_cloud_ocr === true;
  oc.cloud_allowed = allow;
  oc.primary = co.primary || oc.primary;
  oc.fallback = co.fallback !== false;
  if (Array.isArray(co.order) && co.order.length) oc.order = [...co.order];
  const eng = oc.engines || {};
  if (eng.cloud_paddle) {
    const hasTok = !!(co.paddle?.token_set ?? eng.cloud_paddle.token_set);
    eng.cloud_paddle.token_set = hasTok;
    eng.cloud_paddle.allowed = allow;
    eng.cloud_paddle.ready = hasTok && allow;
    eng.cloud_paddle.status = eng.cloud_paddle.ready ? 'ready' : hasTok ? 'needs_cloud_switch' : 'unconfigured';
    if (co.paddle?.model) eng.cloud_paddle.model = co.paddle.model;
    eng.cloud_paddle.reason = eng.cloud_paddle.ready
      ? `已就绪 · ${eng.cloud_paddle.model || 'PaddleOCR-VL-1.8'}（单文档 ≤ ${co.paddle?.max_pages_per_doc || 100} 页自动分片）`
      : hasTok ? '已保存令牌，开启「允许上传云端 OCR」即可启用' : '未配置飞桨星河社区 Access Token';
  }
  if (eng.cloud_mineru) {
    eng.cloud_mineru.allowed = allow;
    eng.cloud_mineru.ready = !!(eng.cloud_mineru.configured && allow);
    eng.cloud_mineru.status = eng.cloud_mineru.ready ? 'ready' : eng.cloud_mineru.configured ? 'needs_cloud_switch' : eng.cloud_mineru.skill ? 'partial' : 'unconfigured';
  }
  const eff = oc.fallback ? oc.order : [oc.primary];
  oc.active_engine = eff.find((id) => eng[id]?.ready) || '';
  oc.ready = !!oc.active_engine;
}

function ocrBadgeOf(id, info, probe) {
  if (probe && probe.status === 'auth_error') return ['err', '令牌无效'];
  if (probe && probe.status === 'error') return ['err', '连接异常'];
  if (probe?.status === 'ready') return ['ok', '已就绪'];
  if (probe?.status === 'needs_cloud_switch') return ['warn', '待开启云端'];
  if (info?.status === 'ready') return ['ok', '已就绪'];
  if (info?.status === 'needs_cloud_switch') return ['warn', '待开启云端'];
  if (info?.status === 'partial') return ['warn', '差一步'];
  return ['off', id === 'cloud_paddle' ? '未配置令牌' : '未安装'];
}

function ocrGroups(cfg) {
  const d = state.doctor;
  if (!d) return loading('文档识别能力');
  const oc = d.ocr || {};
  const mu = d.mineru || {};
  const cfgOcr = cfg.ocr || {};
  const padCfg = cfgOcr.paddle || {};
  const engines = oc.engines || {};
  const probeAll = state.ocrProbe || {};
  const probeEngines = probeAll.engines || {};
  const order = Array.isArray(oc.order) && oc.order.length ? oc.order : (Array.isArray(cfgOcr.order) ? cfgOcr.order : ['cloud_paddle', 'cloud_mineru', 'local_mineru']);
  const primary = order[0] || 'local_mineru';
  const fallbackOn = cfgOcr.fallback !== false;
  const cloudAllowed = cfg.allow_cloud_ocr === true;
  const activeTab = OCR_META[state.ocrTab] ? state.ocrTab : primary;
  state.ocrTab = activeTab;

  const readyList = (fallbackOn ? order : [primary]).filter((id) => engines[id]?.ready);
  const overallOk = readyList.length > 0;
  const activeLabel = readyList.length ? OCR_META[readyList[0]]?.name : '';
  const chainHtml = (fallbackOn ? order : [primary]).map((id, idx) => {
    const isOk = !!engines[id]?.ready;
    const isWarn = engines[id]?.status === 'needs_cloud_switch';
    return `${idx > 0 ? '<span class="ocr-chain-sep" aria-hidden="true">→</span>' : ''}<span class="ocr-chain-pill${isOk ? ' ok' : isWarn ? ' warn' : ''}"><i></i>${esc(OCR_META[id]?.short || id)}</span>`;
  }).join('');

  const heroTitle = overallOk
    ? stat('ok', `当前生效 · ${esc(activeLabel)}`)
    : engines[primary]?.status === 'needs_cloud_switch'
      ? stat('warn', '待开启「允许上传云端」')
      : stat('warn', '暂无就绪引擎');
  const heroSub = overallOk
    ? `按优先级自动路由${fallbackOn ? '，主引擎失败或未就绪时顺延至备用引擎' : '（已关闭自动回退，仅走优先引擎）'}。`
    : '请按下方引导配置云端 PaddleOCR 令牌、云端 MinerU 或本地 MinerU。';

  // 三引擎选择卡：保持固定位置，不因点击「设为优先」来回跳位；卡片本身与「配置」按钮联动下方详情面板
  const cardsHtml = OCR_CARD_ORDER.map((id) => {
    const meta = OCR_META[id];
    const info = engines[id] || {};
    const pr = probeEngines[id] || null;
    const [bKind, bText] = ocrBadgeOf(id, info, pr);
    const rank = order.indexOf(id);
    const isPrimary = rank === 0;
    const isEditing = activeTab === id;
    const noteLine = pr?.message || info.reason || '';
    return `
      <div class="ocr-card${isPrimary ? ' is-primary' : ''}${isEditing ? ' is-editing' : ''}" data-ocr-id="${id}" data-act="ocr-select" data-v="${id}" role="tab" aria-selected="${isEditing}">
        <div class="ocr-card-top">
          <span class="ocr-rank${isPrimary ? ' primary' : ''}">${isPrimary ? '优先' : `备用 ${rank > 0 ? rank + 1 : 2}`}</span>
          <span class="ocr-type-tag">${esc(meta.tag)}</span>
        </div>
        <div class="ocr-card-title">
          <b>${esc(meta.name)}</b>
          ${stat(bKind, bText)}
        </div>
        <ul class="ocr-specs">${meta.specs.map((s) => `<li>${esc(s)}</li>`).join('')}</ul>
        <div class="ocr-card-status${bKind === 'err' ? ' is-err' : ''}" title="${esc(noteLine)}">${esc(noteLine)}</div>
        <div class="ocr-card-foot">
          ${isPrimary
            ? `<span class="ocr-pri-pill">${ICON.check}当前优先</span>`
            : `<button type="button" class="btn xs outline" data-act="ocr-set-primary" data-v="${id}">设为优先</button>`}
          ${isEditing
            ? `<span class="ocr-edit-ind">${ICON.chevronDown}正在配置</span>`
            : `<button type="button" class="btn xs ghost ocr-cfg-btn" data-act="ocr-select" data-v="${id}">配置</button>`}
        </div>
      </div>`;
  }).join('');

  // 回退顺序微调条
  const orderCtl = fallbackOn ? `<div class="ocr-order-row">
    <span class="ocr-order-lbl">尝试顺序</span>
    <div class="ocr-order-chips">${order.map((id, idx) => `
      <span class="ocr-ord-chip">
        <b class="tabular">${idx + 1}</b><span>${esc(OCR_META[id]?.short || id)}</span>
        ${idx > 0 ? `<button type="button" class="ocr-ord-btn" data-act="ocr-move" data-v="${id}" data-dir="-1" title="前移" aria-label="前移">‹</button>` : ''}
        ${idx < order.length - 1 ? `<button type="button" class="ocr-ord-btn" data-act="ocr-move" data-v="${id}" data-dir="1" title="后移" aria-label="后移">›</button>` : ''}
      </span>`).join('<span class="ocr-chain-sep" aria-hidden="true">→</span>')}
    </div>
  </div>` : '';

  // PaddleOCR 配置与引导面板
  const curModel = padCfg.model || 'PaddleOCR-VL-1.8';
  const presetValues = PADDLE_MODELS.map(([v]) => v);
  const isCustomModel = !presetValues.includes(curModel);
  const padInfo = engines.cloud_paddle || {};
  const padProbe = probeEngines.cloud_paddle || null;
  const padMcp = padInfo.mcp || {};
  const uvxOk = !!(padMcp.uvx || probeAll.uvx);
  const mcpSnippet = paddleMcpJson(curModel);
  const todayPages = Number(padInfo.today_pages ?? probeAll.usage?.cloud_paddle ?? 0);
  const dailyLimit = Number(padCfg.daily_limit || 60000);
  const maxDocPages = Number(padCfg.max_pages_per_doc || 100);
  const usagePct = Math.min(100, Math.round((todayPages / Math.max(1, dailyLimit)) * 1000) / 10);
  const pyPdf = probeAll.python_pdf;
  const padTokenNote = padCfg.token_set
    ? `<span class="ocr-tok-ok">${ICON.check}已保存（${esc(padCfg.token_hint || '已隐藏')}）· 来源：${padCfg.token_source === 'env' ? '环境变量' : '本机配置'}</span>`
    : '<span class="ocr-tok-miss">尚未保存令牌</span>';

  const paddlePanel = `
    <div class="ocr-panel">
      ${row('飞桨 Access Token', `${padTokenNote}。供工作台「材料索引 / 传票预读」后台 API 使用，仅存本机配置文件，不回显明文。`, '')}
      <div class="ocr-tok-bar">
        <div class="ocr-tok-wrap">
          <input id="s-pad-token" class="set-input wide mono" type="${state.ocrShowToken ? 'text' : 'password'}" placeholder="${padCfg.token_set ? '输入新令牌以覆盖，或留空保持不变' : '粘贴飞桨星河社区 Access Token'}" autocomplete="off" spellcheck="false" />
          <button type="button" class="ocr-eye-btn" data-act="ocr-toggle-eye" title="${state.ocrShowToken ? '隐藏输入' : '显示输入'}" aria-pressed="${!!state.ocrShowToken}">${ICON.eye}</button>
        </div>
        <button type="button" class="btn primary sm" data-act="ocr-pad-save-tok">保存令牌</button>
        ${padCfg.token_source === 'config' ? '<button type="button" class="btn ghost sm danger" data-act="ocr-pad-clear-tok">清除</button>' : ''}
      </div>
      ${row('识别模型', 'PaddleOCR-VL-1.8 适合复杂表格、印章、手写与扫描件版面；PP-StructureV3 为传统管线。',
        `<div class="ocr-model-ctl">
          <select id="s-pad-model" class="set-input" data-act="ocr-pad-model-sel">
            ${PADDLE_MODELS.map(([v, l]) => `<option value="${esc(v)}"${!isCustomModel && curModel === v ? ' selected' : ''}>${esc(l)}</option>`).join('')}
            <option value="__custom__"${isCustomModel ? ' selected' : ''}>自定义模型名…</option>
          </select>
          <input id="s-pad-model-custom" class="set-input mono" value="${isCustomModel ? esc(curModel) : ''}" placeholder="如 PaddleOCR-VL-1.8" style="${isCustomModel ? '' : 'display:none'}" />
        </div>`, 'stack')}
      <div class="ocr-quota-box">
        <div class="ocr-quota-top">
          <span>今日工作台估算用量（仅统计经本工作台调用）</span>
          <b class="tabular">${todayPages.toLocaleString()} / ${dailyLimit.toLocaleString()} 页</b>
        </div>
        <div class="ocr-bar"><i style="width:${usagePct}%"></i></div>
        <div class="ocr-quota-meta">
          <span>单文档上限 <b>${maxDocPages} 页</b>（本地上传 ≤ 50 MB）</span>
          <span>${pyPdf ? (pyPdf.ok ? `超页自动分片：已就绪（${esc(pyPdf.lib)}）` : '超页自动分片：需安装 pypdf 或 PyMuPDF') : '超页自动分片：点下方「检测令牌」一并检查'}</span>
        </div>
      </div>
      <div class="ocr-probe-bar">
        <button type="button" class="btn outline sm" data-act="ocr-probe-one" data-v="cloud_paddle"${state.ocrProbeBusy ? ' disabled' : ''}>${ICON.refresh}检测令牌与连通性</button>
        <button type="button" class="btn ghost sm" data-act="ocr-probe-live"${state.ocrProbeBusy ? ' disabled' : ''} title="生成 1 张极小测试图走完整上传/轮询/下载链路，消耗 1 页额度">${ICON.bolt}实测识别 1 页</button>
        <button type="button" class="btn ghost sm" data-act="ocr-open-link" data-url="https://aistudio.baidu.com/paddleocr">打开飞桨星河社区 ↗</button>
      </div>
      ${padProbe ? `<div class="ocr-probe-msg ${padProbe.ok ? 'ok' : 'err'}" role="status">
        <b>${padProbe.ok ? '检测通过' : '检测未通过'}</b>
        <span>${esc(padProbe.message)}${padProbe.sample ? ` · 识别样本：「${esc(padProbe.sample)}」` : ''}</span>
      </div>` : ''}
      <div class="ocr-mcp-box">
        <div class="ocr-mcp-head">
          <div>
            <b>Agent 对话直连 · PaddleOCR MCP（推荐）</b>
            <span>在对话里直接让 AI 识图/读 PDF 时，挂载官方 <code>paddleocr-mcp</code> 比写脚本调 API 更顺手；工作台后台批处理（材料索引 / 12368 传票）仍自动走上方 API，两者共用同一枚飞桨 Token。</span>
          </div>
          <div class="ocr-mcp-badges">
            ${uvxOk ? stat('ok', 'uvx 就绪') : stat('warn', '缺 uvx')}
            ${padMcp.installed
              ? stat('ok', `已挂载 · ${esc(padMcp.server?.name || 'PaddleOCR')}`)
              : padMcp.server?.disabled
                ? stat('warn', '已停用')
                : stat('off', 'MCP 未挂载')}
          </div>
        </div>
        <div class="ocr-mcp-acts">
          ${copyBtn(mcpSnippet, '复制 MCP 配置 JSON')}
          <button type="button" class="btn xs outline" data-act="ocr-ask-paddle-mcp">让 AI 帮我配 MCP</button>
        </div>
        <details class="set-more">
          <summary>查看 MCP 配置片段（使用当前模型 ${esc(curModel)}）</summary>
          <pre class="ocr-mcp-pre"><code>${esc(mcpSnippet)}</code></pre>
        </details>
      </div>
      <details class="set-more">
        <summary>高级参数（接口地址、页数限制、图像预处理）</summary>
        ${row('API 接口地址', '默认飞桨官方异步任务接口，自部署或代理时可修改。',
          `<input id="s-pad-endpoint" class="set-input wide mono" value="${esc(padCfg.endpoint || 'https://paddleocr.aistudio-app.com/api/v2/ocr/jobs')}" />`, 'stack')}
        <div class="ocr-adv-grid">
          <label>单文档上限（页）<input id="s-pad-maxpages" class="set-input" type="number" min="1" max="1000" value="${maxDocPages}" /></label>
          <label>每日页数额度<input id="s-pad-daily" class="set-input" type="number" min="1" value="${dailyLimit}" /></label>
        </div>
        <div class="ocr-adv-checks">
          <label><input type="checkbox" id="s-pad-orient"${padCfg.use_orientation ? ' checked' : ''} /> 自动方向矫正（拍照歪斜推荐）</label>
          <label><input type="checkbox" id="s-pad-unwarp"${padCfg.use_unwarping ? ' checked' : ''} /> 曲面去弯曲</label>
          <label><input type="checkbox" id="s-pad-chart"${padCfg.use_chart ? ' checked' : ''} /> 图表识别</label>
        </div>
        <div class="set-actions in-card"><button type="button" class="btn primary sm" data-act="ocr-pad-save-adv">保存高级参数</button></div>
      </details>
      <div class="ocr-guide">
        <div class="ocr-guide-title">三步配置引导</div>
        <div class="set-steps">
          <div class="step"><i>1</i><div><b>打开飞桨星河社区并登录</b><span>进入 <button type="button" class="link-btn" data-act="ocr-open-link" data-url="https://aistudio.baidu.com/paddleocr">aistudio.baidu.com/paddleocr</button>，登录百度账号即可获得在线文档解析服务。</span></div></div>
          <div class="step"><i>2</i><div><b>复制 Access Token（访问令牌）</b><span>在个人中心 →「访问令牌」复制令牌（也支持环境变量 <code>PADDLEOCR_ACCESS_TOKEN</code> 或 <code>PADDLEOCR_MCP_AISTUDIO_ACCESS_TOKEN</code>）。</span></div></div>
          <div class="step"><i>3</i><div><b>保存令牌并按需挂载 MCP</b><span>粘贴到上方「保存令牌」并开启「允许上传云端 OCR」供工作台批处理使用；同时可复制上方 MCP 配置挂到 ZCode / Antigravity 供对话直连。</span></div></div>
        </div>
      </div>
    </div>`;

  // 云端 MinerU 引导面板
  const cmProbe = probeEngines.cloud_mineru || null;
  const cloudMineruPanel = `
    <div class="ocr-panel">
      ${row('MinerU 技能', '让 AI 在对话里会调用 MinerU 工具链', mu.skill ? stat('ok', '已安装') : stat('off', '未安装'))}
      ${row('云端命令行 mineru-open-api', '把扫描件上传至 mineru.net 云端解析', mu.cli ? stat('ok', '已安装') : stat('off', '未安装'))}
      ${row('云端 Token（可选）', '免 Token 免费版限 20 页 / 10 MB；配置环境变量 MINERU_TOKEN 或 ~/.mineru/config.yaml 后可扩大额度', mu.token ? stat('ok', '已配置') : stat('off', '未配置'))}
      <div class="ocr-probe-bar">
        <button type="button" class="btn outline sm" data-act="ocr-probe-one" data-v="cloud_mineru"${state.ocrProbeBusy ? ' disabled' : ''}>${ICON.refresh}检测命令行版本</button>
        <button type="button" class="btn primary sm" data-act="ocr-ask-install">让 AI 帮我安装</button>
        <button type="button" class="btn ghost sm" data-act="ocr-ask-upgrade">让 AI 帮我配 Token</button>
        <button type="button" class="btn ghost sm" data-act="ocr-open-link" data-url="https://github.com/opendatalab/MinerU-Ecosystem">官方说明 ↗</button>
      </div>
      ${cmProbe ? `<div class="ocr-probe-msg ${cmProbe.ok ? 'ok' : 'err'}" role="status"><b>${cmProbe.ok ? '检测完成' : '未就绪'}</b><span>${esc(cmProbe.message)}</span></div>` : ''}
      <div class="ocr-guide">
        <div class="ocr-guide-title">配置引导</div>
        <div class="set-cmd"><code>npm install -g mineru-open-api</code>${copyBtn('npm install -g mineru-open-api', '复制')}</div>
        <div class="set-steps">
          <div class="step"><i>1</i><div><b>全局安装命令行工具</b><span>运行上方命令（需已装 Node.js），或点「让 AI 帮我安装」自动完成。</span></div></div>
          <div class="step"><i>2</i><div><b>按需配置云端 Token</b><span>处理超过 20 页 / 10 MB 的文档时，在 MinerU 官网申请 Token 后写入本机环境变量 <code>MINERU_TOKEN</code>。</span></div></div>
          <div class="step"><i>3</i><div><b>开启云端上传开关</b><span>打开本页顶部「允许上传云端 OCR」即可启用；可将它设为优先或作为 PaddleOCR 的备用引擎。</span></div></div>
        </div>
      </div>
    </div>`;

  // 本地 MinerU 引导面板
  const lmProbe = probeEngines.local_mineru || null;
  const localMineruPanel = `
    <div class="ocr-panel">
      ${row('本机 mineru CLI', mu.local ? `<span class="path">${esc(mu.local)}</span>` : '在当前电脑直接解析 PDF 与图片，不上传网络', mu.local ? stat('ok', `已安装${lmProbe?.version ? ` · v${esc(lmProbe.version)}` : ''}`) : stat('off', '未安装'))}
      ${row('Python PDF 分片依赖', 'pypdf 或 PyMuPDF（同时服务于 PaddleOCR 超 100 页切片）', pyPdf ? (pyPdf.ok ? stat('ok', `已就绪 · ${esc(pyPdf.lib)}`) : stat('warn', '缺少 pypdf / fitz')) : stat('off', '点检测查看'))}
      <div class="ocr-probe-bar">
        <button type="button" class="btn outline sm" data-act="ocr-probe-one" data-v="local_mineru"${state.ocrProbeBusy ? ' disabled' : ''}>${ICON.refresh}检测本机环境</button>
        <button type="button" class="btn primary sm" data-act="ocr-ask-local">让 AI 检查并安装</button>
        <button type="button" class="btn ghost sm" data-act="ocr-open-link" data-url="https://github.com/opendatalab/MinerU">MinerU 仓库 ↗</button>
      </div>
      ${lmProbe ? `<div class="ocr-probe-msg ${lmProbe.ok ? 'ok' : 'err'}" role="status"><b>${lmProbe.ok ? '本地可用' : '未安装'}</b><span>${esc(lmProbe.message)}</span></div>` : ''}
      <div class="ocr-guide">
        <div class="ocr-guide-title">安装引导</div>
        <div class="set-cmd"><code>pip install -U "mineru[all]"</code>${copyBtn('pip install -U "mineru[all]"', '复制')}</div>
        <div class="set-steps">
          <div class="step"><i>1</i><div><b>准备 Python 3.10+ 与磁盘空间</b><span>本地模型与依赖占用数 GB 磁盘，有独立显卡速度更佳；可点「让 AI 检查并安装」先帮你体检。</span></div></div>
          <div class="step"><i>2</i><div><b>安装离线解析包</b><span>在终端执行上方 pip 命令；首次识别会自动启动本地解析服务并加载模型（冷启动约 30–90 秒）。</span></div></div>
          <div class="step"><i>3</i><div><b>随时切换或作兜底</b><span>即使云端断网或每日额度用尽，只要本地 MinerU 已就绪并开启自动回退，工作台仍可离线完成识别。</span></div></div>
        </div>
      </div>
    </div>`;

  const panelBody = activeTab === 'cloud_paddle' ? paddlePanel : activeTab === 'cloud_mineru' ? cloudMineruPanel : localMineruPanel;

  return `
    <div class="set-hero ocr-hero ${overallOk ? 'ok' : 'warn'}">
      <span class="sh-ico">${ICON.scan}</span>
      <div class="sh-text">
        ${heroTitle}
        <div class="ocr-chain">${chainHtml}</div>
        <p>${heroSub}</p>
      </div>
      <div class="sr-ctl">
        <button type="button" class="btn xs primary" data-act="ocr-probe-all"${state.ocrProbeBusy ? ' disabled' : ''}>${state.ocrProbeBusy ? '检测中…' : '检测全部状态'}</button>
        <button type="button" class="btn xs ghost" data-act="doctor">刷新</button>
      </div>
    </div>
    ${group('云端上传开关', row('允许上传文档至云端 OCR', '开启后，所选云端引擎（PaddleOCR / MinerU）可直接上传扫描件与图片进行识别，不再逐次询问；关闭后仅使用本地 MinerU。',
      `<label class="switch"><input type="checkbox" id="s-cloud-ocr" data-act="set-cloud-ocr" ${cloudAllowed ? 'checked' : ''} /><span></span></label>`))}
    <section class="set-group">
      <div class="sg-title">选择优先识别路径<span class="sg-n">3</span></div>
      <div class="ocr-grid">${cardsHtml}</div>
      <div class="sg-card ocr-fb-card">
        ${row('失败或未就绪时自动回退', '优先引擎报错、未配置或超出单次限制时，自动顺延到下一个已就绪且允许的引擎。',
          `<label class="switch"><input type="checkbox" id="s-ocr-fallback" data-act="ocr-set-fallback" ${fallbackOn ? 'checked' : ''} /><span></span></label>`)}
        ${orderCtl}
      </div>
    </section>
    <section class="set-group" id="ocr-cfg-sec">
      <div class="sg-title">配置与引导 · ${esc(OCR_META[activeTab]?.name || '')}<div class="sg-acts">${pills(OCR_CARD_ORDER.map((id) => [id, OCR_META[id].short]), activeTab, 'ocr-tab')}</div></div>
      <div class="sg-card">${panelBody}</div>
      <div class="sg-foot">所有 API 令牌仅写入本机 <code>config.json</code>，界面和对话不会回显完整明文。${probeAll.checked_at ? `上次在线检测：${esc(fmtTime(probeAll.checked_at))}` : ''}</div>
    </section>`;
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
  const tag = (cls, text, tip = '') => `<span class="tag ${cls}"${tip ? ` title="${esc(tip)}"` : ''}>${text}</span>`;
  const skillRow = (s) => {
    const issues = byDir.get(s.dir) || [];
    const worst = issues.find((i) => i.level === 'conflict') || issues.find((i) => i.level === 'warn') || issues[0];
    const [tl, tk] = TOPIC[s.topic] || TOPIC.other;
    // 自带技能（2026-12-09 可停用、可自定义）：用户级/工作区有一份同名的＝那份接管（同名技能用户级优先）
    const forks = s.shadowed_by || [];
    const impact = (s.required_by || []).join('；');
    const managed = s.bundled && s.custom && forks.length > 0; // 工作台复制出去、正在接管的那份还在
    return `<div class="sk-row${s.disabled ? ' off' : ''}">
      <div class="sk-main">
        <div class="sk-name"><b>${esc(s.name)}</b>${tag(tk, tl)}${s.bundled ? tag('off', '自带') : ''}${s.disabled ? tag('off', '已停用') : ''}${s.shadows ? tag('ok', '接管自带', `与工作台自带的「${s.shadows}」同名，以这一份为准`) : ''}${forks.length ? tag('ok', '已由我的版本接管', forks.map((f) => f.dir).join('\n')) : ''}${managed ? tag('ok', '已自定义') : ''}${worst ? stat(LV[worst.level][0], `${LV[worst.level][1]} ${issues.length}`) : ''}</div>
        ${s.desc ? `<div class="sk-desc">${esc(s.desc)}</div>` : ''}
        ${s.bundled && impact && !forks.length ? `<div class="sk-desc"><span class="muted">停用会影响：${esc(impact)}</span></div>` : ''}
        ${s.bundled && s.custom?.from_version && s.custom.from_version !== (state.data?.about?.version || '') ? `<div class="sk-desc"><span class="muted">这份是按 ${esc(s.custom.from_version)} 的自带版本复制的；自带版本已更新，你这份不会自动跟着变。</span></div>` : ''}
        ${issues.length ? `<details class="sk-issues"><summary>查看 ${issues.length} 处问题</summary>${issues.map((i) => `<div class="issue ${i.level}">
            <div class="issue-head"><b>${LV[i.level][1]}</b><span>${esc(i.title)}</span></div>
            <div class="issue-body">${esc(i.detail)}</div>
            <div class="issue-fix">建议：${esc(i.fix)}</div>
            ${(i.hits || []).slice(0, 3).map((h) => `<div class="path" title="点击复制路径" data-act="copy-text" data-text="${esc(h.file)}">${esc(h.file.split(/[\\/]/).slice(-2).join('/'))} 第 ${h.line} 行</div>`).join('')}
          </div>`).join('')}</details>` : ''}
      </div>
      <div class="sk-act">
        ${s.togglable ? `<button class="btn xs ${s.disabled ? 'outline' : 'ghost'}" data-act="skill-toggle" data-dir="${esc(s.dir)}" data-on="${s.disabled ? '1' : ''}" data-name="${esc(s.name)}" data-bundled="${s.bundled ? '1' : ''}"${!s.disabled && impact ? ` title="停用会影响：${esc(impact)}"` : ''}>${s.disabled ? '启用' : '停用'}</button>` : ''}
        ${s.bundled && !forks.length ? `<button class="btn xs ghost" data-act="skill-customize" data-name="${esc(s.name)}" title="复制一份到你的用户级技能目录，之后改那一份；自带原件不动">自定义</button>` : ''}
        ${managed ? `<button class="btn xs ghost" data-act="skill-restore" data-name="${esc(s.name)}" title="把工作台复制出去的那份挪去留底，换回自带版本">恢复自带</button>` : ''}
        <button class="btn xs ghost icon-only" data-act="copy-text" data-text="${esc(s.dir)}" title="复制所在位置：${esc(s.dir)}">${ICON.copy}</button>
      </div>
    </div>`;
  };
  const scopes = [['工作台自带', '工作台自带', '可以停用，也可以复制一份改成自己的；停用或改动后新开的会话生效，工作台自己的功能不受影响'], ['用户', '我装的技能', '可停用，随时可重新启用；与自带技能同名的，以你装的这份为准'], ['工作区', '案件库里的技能', '只在案件库里的会话中生效'], ['插件', '其他插件带的技能', '由各自插件管理']];
  const groups = scopes.map(([key, title, note]) => {
    const rows = list.filter((s) => (key === '插件' ? /插件/.test(s.scope) && s.scope !== '工作台自带' : s.scope === key));
    return rows.length ? group(`${title}<span class="sg-n">${rows.length}</span>`, rows.map(skillRow).join(''), note) : '';
  }).join('');
  const c = d.counts || {};
  return `
    <div class="set-hero ${c.conflict ? 'warn' : 'ok'}">
      <span class="sh-ico">${ICON.scale}</span>
      <div class="sh-text">${c.conflict ? stat('err', `${c.conflict} 处冲突`) : stat('ok', '没有冲突')}<p>已检查 ${all.length} 个技能。停用或启用后，新开的会话生效。</p></div>
      <div class="sr-ctl">
        ${c.conflict ? '<button class="btn xs primary" data-act="skill-ask-fix" title="让 AI 帮我排查并修复用户技能冲突（不改工作台代码）">让 AI 帮我修复</button>' : ''}
        <button class="btn xs outline" data-act="doctor">重新检查</button>
      </div>
    </div>
    <div class="set-filter">${pills([['law', '法律与文档'], ['all', '全部']], filter, 'skill-filter')}<span class="muted">${filter === 'law' ? `只显示与办案、文档处理相关的 ${list.length} 个` : `共 ${all.length} 个`}</span></div>
    ${groups || '<div class="set-empty">没有找到技能</div>'}
    ${(d.issues || []).some((i) => !i.skill_dir) ? group('命令', (d.issues || []).filter((i) => !i.skill_dir).map((i) => row(esc(i.title), esc(i.detail), '')).join('')) : ''}`;
}

// ---------------------------------------------------------------- MCP 服务（只读清单 + 推荐）

const MCP_RECO = [
  ['法规与类案检索', /law|legal|alpha|pkulaw|wkinfo|wolters|威科|法宝|wenshu|裁判/i, '查法条、司法解释、类案裁判文书（如 AlphaLawyer、威科先行、北大法宝）', '帮我在 ZCode 里配置一个法规与类案检索的 MCP 服务（如 AlphaLawyer / 威科先行 / 北大法宝），先告诉我需要哪些账号或密钥，配好后验证能检索到法条。'],
  ['企业工商与涉诉信息', /riskbird|tianyancha|qcc|qichacha|企查|天眼|风鸟|enterprise|company/i, '查对方主体的工商登记、股东、涉诉失信（如风鸟、天眼查、企查查）', '帮我在 ZCode 里配置一个企业工商信息查询的 MCP 服务（如风鸟 / 天眼查 / 企查查），先告诉我需要什么账号，配好后查一家公司验证。'],
  ['文档识别与版面解析（PaddleOCR MCP）', /paddleocr/i, '在对话中直接让 AI 识别图片与扫描 PDF（官方 paddleocr-mcp，支持 PaddleOCR-VL-1.8，uvx 零部署）', '帮我在 ZCode 里挂载官方 PaddleOCR MCP（uvx --from paddleocr-mcp paddleocr_mcp，模型 PaddleOCR-VL-1.8，源 aistudio）。先检查 uvx 是否就绪，写出配置位置和完整步骤，Access Token 由我自己在配置文件中填入。'],
];

function mcpGroups() {
  const d = state.doctor;
  if (!d) return loading('数据服务');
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
    ${group('推荐的法律数据服务', reco, '不熟悉配置可直接点右侧「让 AI 帮我配置」，AI 会新开配置会话一步步带你接好。检索结果仍需回原文核对。')}
    <div class="set-filter">${pills([['law', '法律相关'], ['all', '全部']], filter, 'mcp-filter')}<span class="muted">本机已配置 ${inv.servers.length} 个</span>
      <button class="btn xs ghost" data-act="doctor" style="margin-left:auto">重新读取</button></div>
    ${list.length ? group('已配置', list.map(srvRow).join('')) : '<div class="set-empty">还没有配置数据服务</div>'}
    <div class="set-note">添加或移除数据服务可在 ZCode 设置里操作，或点上方「让 AI 帮我配置」。</div>`;
}

// ---------------------------------------------------------------- 每日简报

const DEP_KIND = { ok: ['ok', '就绪'], warn: ['warn', '缺失'], manual: ['off', '待确认'] };

function digestGroups(cfg) {
  const d = state.doctor;
  const deps = d?.digest_deps;
  const items = deps?.items || [];
  const missing = items.filter((i) => i.status === 'warn').length;
  const ready = !!deps && missing === 0 && !deps.last_error;
  const heroTitle = !d ? stat('off', '正在检查简报环境…') : ready ? stat('ok', '每日简报已就绪') : stat('warn', `还缺 ${missing || 1} 项配置`);
  const heroSub = !d ? '正在核对简报文件夹、邮箱、微信工具与定时任务。'
    : ready ? '首页会自动展示「昨日简报」，每天汇总昨天的工作邮件与微信记录。'
      : '部署每日简报涉及邮件客户端、本地微信读取工具与定时任务，建议直接点右侧「让 AI 帮我部署」，按步骤一步步装好。';
  return `
    <div class="set-hero ${!d || ready ? 'ok' : 'warn'}">
      <span class="sh-ico">${ICON.mail}</span>
      <div class="sh-text">${heroTitle}<p>${heroSub}</p></div>
      <div class="sr-ctl">
        <button class="btn xs ${ready ? 'outline' : 'primary'}" data-act="digest-ask-deploy" title="新开配置会话，让 AI 一步步帮你装好缺的部分">让 AI 帮我部署</button>
        <button class="btn xs ghost" data-act="doctor">重新检查</button>
      </div>
    </div>
    ${group('简报目录', `${row('简报文件夹', '每天生成的简报文件放在这里；填好后首页会显示「昨日简报」（不知道填什么可点上方「让 AI 帮我部署」）',
      `<input id="s-digest-dir" class="set-input wide" value="${esc(typeof cfg.digest_dir === 'string' ? cfg.digest_dir : '')}" placeholder="文件夹的完整路径" />`, 'stack')}
      <details class="set-more"${cfg.wechat_tool_dir ? ' open' : ''}>
        <summary>高级选项（微信工具位置，一般留空即可）</summary>
        ${row('微信工具位置（可选）', '留空会自动查找，只有装在非默认位置时才填',
          `<input id="s-wechat-dir" class="set-input wide" value="${esc(cfg.wechat_tool_dir || '')}" placeholder="留空即可" />`, 'stack')}
      </details>
      <div class="set-actions in-card"><button class="btn primary" data-act="save-digest">保存</button></div>`)}
    ${group('就绪情况', !d ? loading('简报设置') : !deps ? '<div class="set-empty">暂时读不到，点「重新检查」</div>' : items.map((i) => {
      const [k, label] = DEP_KIND[i.status] || DEP_KIND.manual;
      return row(esc(i.title), `${esc(i.detail)}${i.fix ? `<br><em>建议：${esc(i.fix)}</em>` : ''}`, stat(k, label));
    }).join('') + (deps.last_error ? row('上次生成失败', esc(deps.last_error), stat('err', '失败')) : ''))}`;
}

/** 「让 AI 帮我部署」：带上当前就绪情况，让 AI 只补缺的那几样。 */
function digestDeployPrompt() {
  const items = state.doctor?.digest_deps?.items || [];
  const lines = items.map((i) => `- ${i.title}：${(DEP_KIND[i.status] || DEP_KIND.manual)[1]}${[i.detail, i.tech].filter(Boolean).length ? `（${[i.detail, i.tech].filter(Boolean).join('；')}）` : ''}`).join('\n');
  return withSetupGuard([
    '请帮我把律所工作台的「每日简报」（每天汇总昨天的工作邮件与微信记录）部署好。我是技术小白，每一步请用大白话说明。',
    lines ? `工作台检测到的现状：\n${lines}` : '先调用 lawdesk_doctor 看简报依赖现状。',
    '步骤要求：',
    '1. 只处理没就绪的项；每一步先说明要做什么、会改动哪里，等我确认后再执行。',
    '2. 邮件：用开源命令行客户端 himalaya（github.com/pimalaya/himalaya）。没装就按本机系统给出安装方式；装好后引导我运行 himalaya account configure 配置工作邮箱——邮箱密码或授权码由我自己在终端里输入。配好后告诉我配置的是哪个邮箱。',
    '3. 微信：到 GitHub 搜索可读取本人电脑版微信聊天记录的开源工具（如 wechat-decrypt 一类），按维护活跃度、Star 数、许可证、是否支持我当前的微信版本比较 2～3 个，推荐一个并说明理由与合规边界（仅限本人账号、仅本机处理）。我同意后再克隆和安装依赖，配置 config.json 里的 db_dir，告诉我读取的是哪个微信账号目录；需要管理员权限的步骤让我自己执行。',
    '4. 自动化任务：如果 ZCode「自动化」里还没有标题带「简报」的任务，帮我写好任务 prompt（读哪些邮箱和微信、时间范围为前一天、输出到简报文件夹），告诉我在自动化里怎么新建。',
    '5. 全部完成后调用 lawdesk_doctor 复查，用一张表告诉我每项是否就绪；简报文件夹或微信工具目录需要登记的，用 lawdesk_settings 的 digest_dir / wechat_tool_dir 登记。',
  ]);
}

// ---------------------------------------------------------------- 关于

function integrityGroup() {
  const intg = state.doctor?.integrity || state.data?.doctor?.integrity;
  if (!intg) return group('程序完整性', loading('程序文件完整性'));
  const chip = intg.status === 'ok' ? stat('ok', '完整')
    : intg.status === 'dev' ? stat('off', '开发模式')
      : intg.status === 'no_manifest' ? stat('off', '未附带清单')
        : stat('err', '文件被改动');
  const changed = [
    ...(Array.isArray(intg.modified) ? intg.modified.map((f) => `已改动：${f}`) : []),
    ...(Array.isArray(intg.missing) ? intg.missing.map((f) => `缺失：${f}`) : []),
  ];
  const detail = intg.ok
    ? `${esc(intg.message || '核心程序文件完整')}。工作台程序目录受只读护栏保护，防止办案或配置时误改底层代码。`
    : `${esc(intg.message || '检测到程序文件异常')}。请重新运行工作台安装程序覆盖修复（案件库资料不受影响），并勿让 AI 直接修改工作台程序文件。`;
  return group('程序完整性', `
    ${row('核心程序校验', detail, `${chip} <button class="btn xs ghost" data-act="doctor">重新核验</button>`)}
    ${changed.length ? `<div class="alert risk-high"><div class="alert-title">异常文件清单（${changed.length}）</div><div class="path">${changed.map((x) => esc(x)).join('<br>')}</div></div>` : ''}`);
}

function aboutGroups(cfg) {
  const a = state.data?.about || {};
  const pathRow = (label, p) => row(label, p ? `<span class="path">${esc(p)}</span>` : '—', p ? copyBtn(p) : '');
  return `
    ${group('版本', `${row('律所工作台', `版本 ${esc(a.version || '—')}`, '')}`)}
    ${updateGroup(cfg)}
    ${integrityGroup()}
    ${group('数据位置', `${pathRow('案件库', cfg.library_root)}${pathRow('工作台数据', a.home)}`,
      '项目资料都在案件库里；工作台数据删除不影响案卷。')}
    ${group('诊断', `${row('交给 AI 全盘自检', '新开配置会话，让 AI 检查一遍工作台的各项设置与依赖，并按小白能懂的方式说明缺什么、怎么补', '<button class="btn xs outline" data-act="about-ask">开始自检</button>')}`)}`;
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
      <div class="step"><i>1</i><div><b>下载新版</b><span>点上面「打开发布页」下载新版，解压覆盖原来的安装文件夹。</span></div></div>
      <div class="step"><i>2</i><div><b>重新运行安装程序</b><span>案件资料不受影响。</span></div></div>
      <div class="step"><i>3</i><div><b>完全退出 ZCode 再打开</b><span>包括右下角托盘图标；再用「ZCode 律所版」快捷方式打开。</span></div></div>
    </div>` : '';
  return group('更新', `
      ${row('新版本', desc, ctl)}
      ${u.status === 'available' ? row('下载新版', '', `<button class="btn xs primary" data-act="update-open" data-url="${esc(u.url)}">打开发布页</button>`) : ''}
      ${notes}${steps}
      ${row('自动检查新版本', '每天最多查两次，不会发送任何案件或个人信息',
        `<label class="switch"><input type="checkbox" data-act="set-check-update" ${cfg.check_update !== false ? 'checked' : ''} /><span></span></label>`)}`,
  checked);
}

// ---------------------------------------------------------------- 事件

on({
  'ui-statsbar': async (el) => {
    try {
      state.uiPrefs = await call('ui_prefs', { stats_bar: !!el.checked });
      toast(state.uiPrefs.stats_bar ? '会话统计条已打开（几秒内出现在输入框下方）' : '会话统计条已关闭');
    } catch (e) { toastErr(e); el.checked = !el.checked; }
  },
  'set-tlstyle': (el) => { setPref('tlStyle', el.dataset.v); renderSetup(true); toast('已切换，回首页查看'); },
  'set-tab': (el) => { state.setTab = el.dataset.v; renderSetup(true); document.querySelector('.set-body')?.scrollTo?.({ top: 0 }); },
  doctor: () => loadDoctor(true),
  'digest-deps': () => loadDoctor(true),
  'open-doctor': () => { state.settings = true; state.setTab = 'skills'; render(); },
  'open-digest-setup': () => { state.settings = true; state.setTab = 'digest'; render(); },
  'open-ocr-setup': () => { state.settings = true; state.setTab = 'ocr'; render(); },
  'set-style': (el) => {
    setPref('style', el.dataset.v);
    renderSetup(true);
    toast(el.dataset.v === 'minimal' ? '已切换为简约（Claude）风格' : '已切换为灵动（Atlas）风格', 1800);
  },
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
      toast(`${enable ? '已启用' : '已停用'}${el.dataset.bundled ? '自带技能' : ''}「${el.dataset.name}」，新开的会话生效`, 3000);
      await loadDoctor(false);
    } catch (e) { el.disabled = false; toastErr(e); }
  },
  // 自定义自带技能（2026-12-09）：先说清再做——复制一份到用户级，同名以这份为准，自带原件不动
  'skill-customize': (el) => openModal(`
    ${modalHead(`自定义「${esc(el.dataset.name)}」`)}
    <div class="modal-body">
      <div class="note">把这份自带技能复制到你的用户级技能目录（<span class="path">~/.zcode/skills/${esc(el.dataset.name)}</span>）。同名技能以你这份为准，想怎么改都行；自带原件不动，插件升级也不会覆盖你这份。</div>
      <div class="note" style="margin-top:6px">以后自带版本更新了，你这份不会自动跟着变。想换回自带版本，回到这里点「恢复自带」，你改过的那份会留底备份。</div>
    </div>
    <div class="modal-foot">
      <button class="btn primary" data-act="skill-customize-ask" data-name="${esc(el.dataset.name)}">复制并让 AI 帮我改</button>
      <button class="btn outline" data-act="skill-customize-go" data-name="${esc(el.dataset.name)}">只复制，我自己改</button>
      <button class="btn ghost" data-act="modal-close">取消</button>
    </div>`, { width: 560 }),
  'skill-customize-go': (el) => withBtn(el, async () => {
    const r = await call('skill_manage', { action: 'customize', name: el.dataset.name });
    closeModal();
    toast(`已复制到 ${r.dir}，改这一份即可`, 5000);
    await loadDoctor(false);
  }, { keepOnOk: true }),
  'skill-customize-ask': (el) => withBtn(el, async () => {
    const r = await call('skill_manage', { action: 'customize', name: el.dataset.name });
    closeModal();
    await loadDoctor(false);
    askAISetup(withSetupGuard([
      `我想按自己的习惯改造律所工作台自带的技能「${el.dataset.name}」：工作台已经把它复制了一份到 ${r.dir}（同名技能以这份为准，新开的会话生效）。`,
      '请先问我具体想改什么（触发场景、输出格式、某条纪律、增删模板或参考文件等），我说明确了再动手，每改一处说明改了什么、为什么。',
      `只允许改 ${r.dir} 这一个目录里的文件；严禁修改工作台插件目录里的任何文件。改完告诉我改了哪些文件。`,
    ]));
  }, { keepOnOk: true }),
  'skill-restore': (el) => withBtn(el, async () => {
    const r = await call('skill_manage', { action: 'restore', name: el.dataset.name });
    toast(`已恢复自带版本；你改过的那份留在 ${r.backup}`, 6000);
    await loadDoctor(false);
  }),
  'set-cloud-ocr': async (el) => {
    try {
      const cfg = await call('lawdesk_settings', { allow_cloud_ocr: el.checked });
      if (state.data) state.data.config = cfg;
      syncDoctorOcr(cfg);
      renderSetup(true);
      toast(el.checked ? '已允许上传至云端 OCR' : '已关闭：仅使用本地 MinerU', 2400);
      loadDoctor(false);
    } catch (e) { el.checked = !el.checked; toastErr(e); }
  },
  'ocr-tab': (el) => {
    const next = el.dataset.v;
    if (!OCR_META[next] || state.ocrTab === next) return;
    state.ocrTab = next;
    renderSetup(true);
  },
  'ocr-select': (el) => {
    const next = el.dataset.v;
    if (!OCR_META[next]) return;
    if (state.ocrTab !== next) {
      state.ocrTab = next;
      renderSetup(true);
    }
    const sec = $('ocr-cfg-sec');
    if (sec) {
      const r = sec.getBoundingClientRect();
      if (r.top > window.innerHeight - 100) sec.scrollIntoView({ behavior: reducedMotion() ? 'auto' : 'smooth', block: 'nearest' });
    }
  },
  'ocr-open-link': (el) => openLink(el.dataset.url),
  'ocr-toggle-eye': () => {
    const val = $('s-pad-token')?.value || '';
    state.ocrShowToken = !state.ocrShowToken;
    renderSetup(true);
    const inp = $('s-pad-token');
    if (inp && val) inp.value = val;
    inp?.focus();
  },
  'ocr-set-primary': (el) => withBtn(el, async () => {
    const next = el.dataset.v;
    const cfg = await call('lawdesk_settings', { ocr: { primary: next } });
    if (state.data) state.data.config = cfg;
    state.ocrTab = next;
    syncDoctorOcr(cfg);
    renderSetup(true);
    const isCloud = OCR_META[next]?.kind === 'cloud';
    toast(isCloud && !cfg.allow_cloud_ocr
      ? `已设为优先「${OCR_META[next].name}」，请开启上方「允许上传云端 OCR」`
      : `已设为优先「${OCR_META[next]?.name || next}」`, 2800);
    loadDoctor(false);
  }, { keepOnOk: true }),
  'ocr-set-fallback': async (el) => {
    try {
      const cfg = await call('lawdesk_settings', { ocr: { fallback: el.checked } });
      if (state.data) state.data.config = cfg;
      syncDoctorOcr(cfg);
      renderSetup(true);
      toast(el.checked ? '已开启自动回退' : '已关闭自动回退，仅走优先引擎', 2200);
      loadDoctor(false);
    } catch (e) { el.checked = !el.checked; toastErr(e); }
  },
  'ocr-move': (el) => withBtn(el, async () => {
    const id = el.dataset.v;
    const dir = Number(el.dataset.dir);
    const curOrder = [...(state.doctor?.ocr?.order || state.data?.config?.ocr?.order || OCR_CARD_ORDER)];
    const i = curOrder.indexOf(id);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= curOrder.length) return;
    [curOrder[i], curOrder[j]] = [curOrder[j], curOrder[i]];
    const cfg = await call('lawdesk_settings', { ocr: { primary: curOrder[0], order: curOrder } });
    if (state.data) state.data.config = cfg;
    syncDoctorOcr(cfg);
    renderSetup(true);
    loadDoctor(false);
  }, { keepOnOk: true }),
  'ocr-pad-save-tok': async () => {
    const tok = ($('s-pad-token')?.value || '').trim();
    const sel = $('s-pad-model')?.value;
    const model = sel === '__custom__' ? ($('s-pad-model-custom')?.value || '').trim() : sel;
    if (!tok && !model) { toast('请先粘贴飞桨 Access Token'); return; }
    const patch = { ocr: { paddle: {} } };
    if (tok) patch.ocr.paddle.token = tok;
    if (model) patch.ocr.paddle.model = model;
    try {
      const cfg = await call('lawdesk_settings', patch);
      if (state.data) state.data.config = cfg;
      state.ocrShowToken = false;
      toast(tok ? '令牌已保存，正在校验连通性…' : '模型已保存', 2400);
      await loadDoctor(false);
      if (tok) {
        state.ocrProbeBusy = true;
        renderSetup(true);
        try {
          const pr = await call('ocr_probe', { target: 'cloud_paddle' });
          state.ocrProbe = { ...(state.ocrProbe || {}), ...pr, engines: { ...(state.ocrProbe?.engines || {}), ...pr.engines } };
        } finally { state.ocrProbeBusy = false; renderSetup(true); }
      }
    } catch (e) { toastErr(e); }
  },
  'ocr-pad-clear-tok': async () => {
    try {
      const cfg = await call('lawdesk_settings', { ocr: { paddle: { clear_token: true } } });
      if (state.data) state.data.config = cfg;
      if (state.ocrProbe?.engines) delete state.ocrProbe.engines.cloud_paddle;
      toast('已清除本地保存的 PaddleOCR 令牌', 2200);
      await loadDoctor(false);
    } catch (e) { toastErr(e); }
  },
  'ocr-pad-save-adv': async () => {
    const sel = $('s-pad-model')?.value;
    const model = sel === '__custom__' ? ($('s-pad-model-custom')?.value || '').trim() : sel;
    try {
      const cfg = await call('lawdesk_settings', {
        ocr: {
          paddle: {
            endpoint: ($('s-pad-endpoint')?.value || '').trim(),
            model: model || 'PaddleOCR-VL-1.8',
            max_pages_per_doc: Number($('s-pad-maxpages')?.value) || 100,
            daily_limit: Number($('s-pad-daily')?.value) || 60000,
            use_orientation: $('s-pad-orient')?.checked === true,
            use_unwarping: $('s-pad-unwarp')?.checked === true,
            use_chart: $('s-pad-chart')?.checked === true,
          },
        },
      });
      if (state.data) state.data.config = cfg;
      toast('PaddleOCR 参数已保存', 2200);
      await loadDoctor(false);
    } catch (e) { toastErr(e); }
  },
  'ocr-probe-all': async () => {
    state.ocrProbeBusy = true;
    renderSetup(true);
    try {
      const pr = await call('ocr_probe', { target: 'all' });
      state.ocrProbe = pr;
      toast('已完成三种 OCR 引擎状态检测', 2000);
    } catch (e) { toastErr(e); } finally { state.ocrProbeBusy = false; renderSetup(true); }
  },
  'ocr-probe-one': async (el) => {
    const target = el.dataset.v;
    state.ocrProbeBusy = true;
    renderSetup(true);
    try {
      const pr = await call('ocr_probe', { target });
      state.ocrProbe = { ...(state.ocrProbe || {}), ...pr, engines: { ...(state.ocrProbe?.engines || {}), ...pr.engines } };
    } catch (e) { toastErr(e); } finally { state.ocrProbeBusy = false; renderSetup(true); }
  },
  'ocr-probe-live': async () => {
    state.ocrProbeBusy = true;
    renderSetup(true);
    try {
      const pr = await call('ocr_probe', { target: 'cloud_paddle', live_test: true });
      state.ocrProbe = { ...(state.ocrProbe || {}), ...pr, engines: { ...(state.ocrProbe?.engines || {}), ...pr.engines } };
      const pRes = pr.engines?.cloud_paddle;
      toast(pRes?.ok ? pRes.message : `实测失败：${pRes?.message || '请检查令牌'}`, 3500);
    } catch (e) { toastErr(e); } finally { state.ocrProbeBusy = false; renderSetup(true); }
  },
  'ocr-ask-paddle-mcp': () => {
    const curModel = state.data?.config?.ocr?.paddle?.model || 'PaddleOCR-VL-1.8';
    return askAISetup(withSetupGuard([
      `请帮我在本机挂载官方 PaddleOCR MCP（模型 ${curModel}，服务源 aistudio），让对话里的 Agent 能直接识别图片与 PDF：`,
      '1. 先检查本机是否已安装 uv / uvx（uvx --version）；未安装则给出当前系统的安装命令；',
      `2. 按官方格式把 mcpServers["${curModel}"]（command: "uvx", args: ["--from", "paddleocr-mcp", "paddleocr_mcp"], env: PADDLEOCR_MCP_MODEL / PADDLEOCR_MCP_PPOCR_SOURCE=aistudio / PADDLEOCR_MCP_AISTUDIO_ACCESS_TOKEN）写入我的 MCP 配置文件；`,
      '3. PADDLEOCR_MCP_AISTUDIO_ACCESS_TOKEN 的占位符留给我自己在配置文件里填入，不要让我把真实 Token 发在对话里；',
      '4. 完成后调用 lawdesk_doctor 复查，确认文档识别页显示「已挂载」。',
    ]));
  },
  'ocr-ask-install': () => askAISetup(withSetupGuard([
    '请帮我安装 MinerU 云端文档识别（我是技术小白，每一步先说明要做什么再执行）：',
    '1. 把 MinerU 官方技能（github.com/opendatalab/MinerU-Ecosystem 里的 mineru 技能）安装到 ZCode 用户技能文件夹 ~/.zcode/skills/mineru；',
    '2. 运行 npm install -g mineru-open-api 并用 mineru-open-api version 验证；',
    '3. 装完调用 lawdesk_doctor 确认「文档识别」状态。',
  ])),
  'ocr-ask-local': () => askAISetup(withSetupGuard([
    '请帮我检查并安装本机离线 MinerU（pip install -U "mineru[all]"）：',
    '1. 先检查本机 Python 版本（需 3.10+）、显卡/内存及可用磁盘空间；',
    '2. 向我确认后再执行安装，并验证 mineru --version；',
    '3. 完成后调用 lawdesk_doctor 复查并告诉我结果。',
  ])),
  'ocr-ask-upgrade': () => askAISetup(withSetupGuard([
    '我想配置 MinerU 云端 Token（突破免费版 20 页 / 10 MB 限制），请一步步带我操作：',
    '1. 告诉我到 MinerU 官网哪里申请 Token、如何填进本机环境变量 MINERU_TOKEN 或 ~/.mineru/config.yaml（Token 由我自行在终端或配置文件输入，不要让我发在对话里）；',
    '2. 完成后调用 lawdesk_doctor 复查并告诉我结果。',
  ])),
  'skill-ask-fix': () => {
    const conflicts = (state.doctor?.issues || []).filter((i) => i.level === 'conflict');
    const summary = conflicts.map((i, idx) => `${idx + 1}. ${i.skill || '技能'}：${i.title}（建议：${i.fix}）`).join('\n');
    return askAISetup(withSetupGuard([
      '律所工作台检测到以下技能与工作台约定冲突，请帮我逐项排查并修复（每修改一个用户技能文件前先告诉我改哪里、为什么改，等我确认后再改）：',
      summary || '请先调用 lawdesk_doctor 查看冲突列表。',
      '注意：只能调整我自己的用户级/工作区技能文件，严禁修改工作台插件目录里的任何文件；改完再调用 lawdesk_doctor 确认冲突清零。',
    ]));
  },
  'mcp-ask': (el) => askAISetup(withSetupGuard([el.dataset.prompt])),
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
  'about-ask': () => askAISetup(withSetupGuard([
    '请调用 lawdesk_doctor 做一次工作台全盘自检，用技术小白能看懂的简明中文告诉我：程序完整性、技能冲突、文档识别（MinerU）、每日简报依赖各是什么状态，哪些需要我处理、怎么处理。',
  ])),
  'save-settings': async () => {
    const root = $('s-root');
    const args = { default_lawyer: $('s-lawyer').value.trim() };
    if (root && !root.disabled) args.library_root = root.value.trim();
    const kbRoot = $('s-kb-root');
    if (kbRoot) args.kb_root = kbRoot.value.trim();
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
  'save-fcal': async () => {
    const patch = {
      enabled: $('s-fcal-enabled')?.checked === true,
      calendar_id: ($('s-fcal-id')?.value || '').trim(),
      on_close: $('s-fcal-close')?.value || 'mark',
      auto_sync: $('s-fcal-auto')?.checked === true,
    };
    try {
      await call('lawdesk_settings', { feishu_calendar: patch });
      if (state.data?.config) state.data.config.feishu_calendar = patch;
      toast('飞书日历同步设置已保存');
    } catch (e) { toastErr(e); }
  },
  'digest-ask-deploy': () => askAISetup(digestDeployPrompt()),
  'save-digest': async () => {
    try {
      await call('lawdesk_settings', { digest_dir: ($('s-digest-dir')?.value || '').trim(), wechat_tool_dir: ($('s-wechat-dir')?.value || '').trim() });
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
  'save-mail': async () => {
    const num = (id, lo, hi) => { const n = Number($(id)?.value); return Number.isInteger(n) && n >= lo && n <= hi ? n : null; };
    const since = num('s-mail-since', 1, 60);
    const auto = num('s-mail-auto', 0, 1440);
    if (since === null || auto === null) return toast('回看天数 1–60、间隔 0 或 5–1440 分钟');
    try {
      await call('lawdesk_settings', { mail: { account: $('s-mail-account').value.trim(), mailbox: $('s-mail-mailbox').value.trim() || 'INBOX', since_days: since, auto_minutes: auto, bridge_start: $('s-mail-bridge')?.value.trim() || '' } });
      toast('已保存');
      loadChannels(false);
    } catch (e) { toastErr(e); }
  },
  'save-sig': async () => {
    const v = (id) => ($(id)?.value || '').trim();
    try {
      await call('lawdesk_settings', { mail: { signature: { name: v('s-sig-name'), title: v('s-sig-title'), firm: v('s-sig-firm'), phone: v('s-sig-phone'), email: v('s-sig-email'), address: v('s-sig-address'), extra: $('s-sig-extra')?.value || '' } } });
      toast('已保存，以后的回信会自动带上');
      await refresh({ quiet: true, force: true });
      loadSigPreview();
    } catch (e) { toastErr(e); }
  },
  'sig-logo-del': async () => {
    try { await call('lawdesk_settings', { mail: { signature: { logo: '' } } }); toast('已去掉 logo'); await refresh({ quiet: true, force: true }); render(); } catch (e) { toastErr(e); }
  },
  'save-feishu': async () => {
    const patch = { enabled: $('s-fs-enabled')?.checked !== false, app_id: ($('s-fs-appid')?.value || '').trim(), chat_id: ($('s-fs-chat')?.value || '').trim() };
    const secret = ($('s-fs-secret')?.value || '').trim();
    if (secret) patch.app_secret = secret; // 留空＝不改动已保存的 Secret
    try {
      await call('lawdesk_settings', { feishu: patch });
      toast('已保存');
      state.feishuChats = null;
      loadChannels(false);
    } catch (e) { toastErr(e); }
  },
  'feishu-test': (el) => withBtn(el, () => loadChannels(true)),
  'feishu-chats': (el) => withBtn(el, async () => {
    // 先把 App ID / Secret 保存（检测要用），再拉群列表
    const patch = { enabled: $('s-fs-enabled')?.checked !== false, app_id: ($('s-fs-appid')?.value || '').trim(), chat_id: ($('s-fs-chat')?.value || '').trim() };
    const secret = ($('s-fs-secret')?.value || '').trim();
    if (secret) patch.app_secret = secret;
    try { await call('lawdesk_settings', { feishu: patch }); } catch (e) { return toastErr(e); }
    state.feishuChats = await call('inbox_channels', { test: true, list_chats: true })
      .then((r) => (r.feishu.chats_error || !r.feishu.chats ? { ok: false, error: r.feishu.chats_error || r.feishu.error || '没读到群列表' } : { ok: true, chats: r.feishu.chats }))
      .catch((e) => ({ ok: false, error: e?.message || String(e) }));
    // 只有一个群就直接填上（仍要点「保存」）
    const only = state.feishuChats.ok && state.feishuChats.chats.length === 1 && !patch.chat_id ? state.feishuChats.chats[0] : null;
    await refresh({ quiet: true, force: true }); // 同步刚保存的设置，重绘表单不回退
    renderSetup(true);
    if (only && $('s-fs-chat')) { $('s-fs-chat').value = only.chat_id; toast(`只有一个群「${only.name || only.chat_id}」，已填入，记得点「保存」`, 3500); }
  }),
  'feishu-pick-chat': (el) => {
    $('s-fs-chat').value = el.dataset.v;
    toast('已填入，记得点「保存」', 2500);
  },
  'inbox-ask': () => askAISetup(inboxAskPrompt()),
  'token-sync-rules': (el) => withBtn(el, async () => {
    const r = await call('token_optimize', { action: 'sync_rules', target: 'both' });
    const n = (r.results || []).filter((x) => !x.skipped).length;
    toast(n ? `已同步省 Token 工作纪律（${n} 处），原文件已备份` : '未检测到需要同步的宿主目录', 3500);
    await loadDoctor(false);
  }, { keepOnOk: true }),
  'token-wl-gen': (el) => withBtn(el, async () => {
    const r = await call('token_optimize', { action: 'research_whitelist' });
    toast(`已生成 ${r.tool_count} 项精确白名单，重启 ZCode 生效`, 4000);
    await loadDoctor(false);
  }, { keepOnOk: true }),
  'set-hb-reload': () => { state.habitsLoaded = false; loadHabits(); },
  'set-hb-accept': (el) => withBtn(el, async () => {
    const idx = Number(el.dataset.i);
    const prop = (state.habitsPending || [])[idx];
    if (!prop) return;
    try {
      await call('habit_confirm', { proposal: prop, action: 'confirm' });
    } catch { /* fallback local state */ }
    state.habitsPending.splice(idx, 1);
    if (!state.habitsPending.length) state.habitsSeedDismissed = true;
    state.habitsConfirmed = [{ ...prop, status: 'confirmed' }, ...(state.habitsConfirmed || [])];
    toast('已采纳并写入个人改稿习惯库');
    renderSetup(true);
  }),
  'set-hb-reject': (el) => withBtn(el, async () => {
    const idx = Number(el.dataset.i);
    const prop = (state.habitsPending || [])[idx];
    if (!prop) return;
    if (prop.id && !String(prop.id).startsWith('prop-demo-')) {
      try { await call('habit_confirm', { id: prop.id, action: 'reject' }); } catch { /* */ }
    }
    state.habitsPending.splice(idx, 1);
    if (!state.habitsPending.length) state.habitsSeedDismissed = true;
    toast('已忽略该候选习惯');
    renderSetup(true);
  }),
  'set-hb-remove': (el) => withBtn(el, async () => {
    const id = el.dataset.id;
    if (id && !String(id).startsWith('prop-demo-')) {
      try { await call('habit_confirm', { id, action: 'remove' }); } catch { /* */ }
    }
    state.habitsConfirmed = (state.habitsConfirmed || []).filter((h) => h.id !== id);
    toast('已移除该条习惯');
    renderSetup(true);
  }),
  'token-wl-restore': (el) => withBtn(el, async () => {
    await call('token_optimize', { action: 'restore_whitelist' });
    toast('已还原 legal-research 子代理配置', 3000);
    await loadDoctor(false);
  }, { keepOnOk: true }),
});

/** 署名预览：按已保存的设置渲染（改了先点保存）。 */
async function loadSigPreview() {
  const el = $('s-sig-pv');
  if (!el || el.dataset.busy) return;
  el.dataset.busy = '1';
  try {
    const r = await call('reply_signature_preview', {});
    const doc = `<body style="margin:0;font-family:sans-serif">${r.html.replace('margin-top:28px', 'margin-top:4px')}</body>`.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
    el.innerHTML = r.set ? `<div class="note">预览（已保存的署名）：</div><iframe sandbox="" srcdoc="${doc}" style="width:100%;height:120px;border:1px dashed var(--border-subtle);border-radius:8px;background:#fff"></iframe>` : '';
  } catch { el.replaceChildren(); } finally { delete el.dataset.busy; }
}

onChange({
  'ocr-pad-model-sel': async (el) => {
    const custom = $('s-pad-model-custom');
    if (el.value === '__custom__') {
      if (custom) { custom.style.display = ''; custom.focus(); }
      return;
    }
    if (custom) custom.style.display = 'none';
    try {
      const cfg = await call('lawdesk_settings', { ocr: { paddle: { model: el.value } } });
      if (state.data) state.data.config = cfg;
      syncDoctorOcr(cfg);
      renderSetup(true);
      toast(`已切换模型为 ${el.value}`, 1800);
      loadDoctor(false);
    } catch (e) { toastErr(e); }
  },
  'set-tool-profile': async (el) => {
    const prev = state.data?.config?.tool_profile || 'standard';
    const next = el.value;
    el.disabled = true;
    try {
      const cfg = await call('lawdesk_settings', { tool_profile: next });
      if (state.data) state.data.config = cfg;
      const meta = TOOL_PROFILE_META.find(([k]) => k === next);
      toast(`已切换到${meta ? meta[1] : next}，新对话或下一轮生效`, 2600);
      renderSetup(true);
    } catch (e) {
      el.value = prev;
      el.disabled = false;
      toastErr(e);
    }
  },
  'sig-logo': (el) => {
    const file = el.files?.[0];
    if (!file) return;
    if (file.size > 200 * 1024) { toast(`图片 ${Math.ceil(file.size / 1024)}KB，请压到 200KB 以内`, 4000); return; }
    const rd = new FileReader();
    rd.onload = async () => {
      try {
        await call('lawdesk_settings', { mail: { signature: { logo_data: String(rd.result) } } });
        toast('logo 已上传');
        await refresh({ quiet: true, force: true });
        render();
      } catch (e) { toastErr(e); }
    };
    rd.readAsDataURL(file);
  },
});
