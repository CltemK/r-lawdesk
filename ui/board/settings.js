// 设置 / 初次配置页 + 技能冲突检查（lawdesk_doctor）。

import { $, CAT_LABEL, CAT_ORDER, DOTS, call, esc, joinPath, on, setHtml, state, toast, toastErr } from './core.js';
import { refresh, render, renderCrumb } from './nav.js';

export function renderSetup(force = false) {
  const cfg = state.data?.config || {};
  const first = !state.data?.configured;
  if (!first && !force) return;
  setHtml($('view'), `
    <div class="panel">
      <div class="panel-title">${first ? '先设置案件库根目录' : '设置'}</div>
      <div class="note" style="margin-bottom:10px">四类项目各放各的文件夹（默认在库根下建 诉讼/顾问/专项/其他 子文件夹，可分别改成别的绝对路径）；库根及其下 1–3 层含 matter.json 的目录都会被识别为项目。</div>
      <div class="form">
        <div class="full"><label>案件库根目录（绝对路径）<span class="req">*</span></label>
          <input id="s-root" value="${esc(cfg.library_root || cfg.suggested_root || '')}" placeholder="如 D:\\律所案件库" ${cfg.library_root_source === 'env' ? 'disabled' : ''} /></div>
        ${CAT_ORDER.map((k) => `<div class="full"><label>${CAT_LABEL[k]}类项目文件夹（留空 = 默认库根下的 ${CAT_LABEL[k]}）</label><input id="s-dir-${k}" value="${esc(cfg.category_dirs?.[k] || '')}" placeholder="${esc(joinPath(cfg.library_root, CAT_LABEL[k]))}" /></div>`).join('')}
        <div class="full"><label>默认承办律师</label><input id="s-lawyer" value="${esc(cfg.default_lawyer || '')}" /></div>
        <div class="full"><label class="chk"><input type="checkbox" id="s-cloud-ocr" ${cfg.allow_cloud_ocr ? 'checked' : ''} />允许云端 OCR（MinerU 云端 API）——勾选后原件会整个上传 mineru.net＝材料外发，一次授权长期有效；本机 mineru CLI 解析不上传数据，不受此开关限制</label></div>
        <div class="full"><label>每日简报产物目录（可选）</label><input id="s-digest-dir" value="${esc(typeof cfg.digest_dir === 'string' ? cfg.digest_dir : '')}" placeholder="填简报自动化任务落盘的目录绝对路径后启用；留空＝不启用首页简报" /></div>
      </div>
      ${cfg.library_root_source === 'env' ? '<div class="note">当前由环境变量 LAWDESK_LIBRARY_ROOT 指定，面板内不可改。</div>' : ''}
      <div class="formbar">
        <button class="btn primary" data-act="save-settings">保存</button>
        ${first ? '' : '<button class="btn ghost" data-act="close-settings">返回</button>'}
      </div>
    </div>
    ${first ? '' : digestDepsPanel()}
    ${first ? '' : itemTypesPanel(cfg)}
    <div class="panel">
      <div class="panel-title" style="justify-content:space-between">技能冲突检查<button class="btn xs outline" data-act="doctor">重新检查</button></div>
      <div class="note" style="margin-bottom:8px">工作台自带一套去品牌通用版办案技能（r-lawdesk: 前缀）；这里另检查 ZCode 里已装的其他技能与工作台约定（目录预设、目录中转站人工归集、目录命名、命令名）是否打架；有冲突请改技能。</div>
      <div id="doctor"></div>
    </div>`);
  runDoctorView(false);
}

// ---------------------------------------------------------------- 每日简报依赖（随 lawdesk_doctor 一起检查）
// 工作台不安装、不调用邮件/微信工具：它们由用户自建的「简报」自动化任务 prompt 调用。这里告诉用户要备齐哪几样，
// 并显示本机能看到的就绪情况（产物目录 / 自动化任务 / himalaya / 微信工具）。

function digestDepsPanel() {
  return `<div class="panel" id="digest-deps-panel">
      <div class="panel-title" style="justify-content:space-between">每日简报依赖<button class="btn xs outline" data-act="digest-deps">重新检查</button></div>
      <div class="note dep-guide" style="margin-bottom:8px">首页「昨日简报」是可选功能：工作台只负责展示与每日首开触发，<b>不内置、不自动安装</b>邮件/微信读取工具。要用它需自备：
        <ol>
          <li>ZCode「自动化」里建一个<b>标题带「简报」二字</b>的任务，prompt 写清数据源与产物（<code>caption_MMDD.txt</code>、<code>briefing_MMDDfullday.txt</code>、<code>archive/YYYYMMDD-briefing/</code> 图卡）</li>
          <li>邮件工具 <b>himalaya</b>（命令行邮件客户端，配好工作邮箱）</li>
          <li><b>微信记录读取工具</b>（自选开源方案，仅限本人账号）</li>
          <li>在上方填「每日简报产物目录」并保存</li>
        </ol>详见插件 README「每日简报（可选功能）· 自备工具指南」。</div>
      <div id="digest-deps"></div>
    </div>`;
}

const DEP_KIND = { ok: ['ok', '就绪'], warn: ['warn', '缺失'], manual: ['', '需自行确认'] };

function renderDigestDeps(deps) {
  const el = $('digest-deps');
  if (!el) return;
  if (!deps) { setHtml(el, ''); return; }
  setHtml(el, deps.items.map((i) => {
    const [kind, label] = DEP_KIND[i.status] || DEP_KIND.manual;
    return `<div class="issue dep ${i.status}">
        <div class="issue-head"><span class="status-dot" ${kind ? `data-kind="${kind}"` : ''}></span><b>${label}</b><span>${esc(i.title)}</span></div>
        <div class="issue-body">${esc(i.detail)}</div>
        ${i.fix ? `<div class="issue-fix">建议：${esc(i.fix)}</div>` : ''}
        ${i.url ? `<div class="path" title="点击复制链接" data-act="copy-text" data-text="${esc(i.url)}">${esc(i.url)}</div>` : ''}
      </div>`;
  }).join('') + (deps.last_error && !deps.items.some((i) => i.detail === deps.last_error)
    ? `<div class="issue dep warn"><div class="issue-head"><span class="status-dot" data-kind="warn"></span><b>上次触发失败</b><span>${esc(deps.last_error)}</span></div>
        <div class="path" title="点击复制路径" data-act="copy-text" data-text="${esc(deps.log_file)}">运行日志：${esc(deps.log_file)}</div></div>`
    : `<div class="note" style="margin-top:8px">简报没出产物时，原因看运行日志：<span class="path" title="点击复制路径" data-act="copy-text" data-text="${esc(deps.log_file)}">${esc(deps.log_file)}</span></div>`));
}

// ---------------------------------------------------------------- 事项类型（可增删改，2026-11-25）
// 存案件库根 _lawdesk.json（随案件库同步）。改名只改显示名、业务目录不动；删除只是不再可选，既有事项原样保留。

const ITEM_TYPE_CATS = [['counsel', '顾问（常法）'], ['special', '专项']];

function itemTypesPanel(cfg) {
  const types = cfg.item_types || {};
  const block = ([cat, title]) => `<div class="full" style="margin-bottom:12px">
      <label>${title}</label>
      <div class="itype-list">
        ${(types[cat] || []).map((t) => `<div class="itype-row">
          <input id="it-${cat}-${esc(t.dir)}" value="${esc(t.label)}" />
          <code title="业务目录（改名不动目录）">${esc(t.dir)}</code>
          <button class="btn xs ghost" data-act="it-rename" data-cat="${cat}" data-from="${esc(t.label)}" data-dir="${esc(t.dir)}">改名</button>
          <button class="btn xs ghost danger" data-act="it-del" data-cat="${cat}" data-label="${esc(t.label)}" title="不再可选；已有事项与目录原样保留">删除</button>
        </div>`).join('')}
        <div class="itype-row"><input id="it-new-${cat}" placeholder="新增类型，如：合规审查" /><button class="btn xs outline" data-act="it-add" data-cat="${cat}">新增</button>
          <button class="btn xs ghost" data-act="it-reset" data-cat="${cat}" title="恢复插件默认类型">恢复默认</button></div>
      </div>
    </div>`;
  return `<div class="panel">
      <div class="panel-title">事项类型</div>
      <div class="note" style="margin-bottom:10px">顾问 / 专项项目「新建事项」可选的类型。新增＝自动编号建业务目录（新建项目时一并建出，老项目在首次建该类事项时建出）；改名只改显示名，业务目录不动（防断会话挂接）；删除只是不再可选，已有事项与目录原样保留。存在案件库根 <code>_lawdesk.json</code>，随案件库同步到其他电脑。</div>
      ${ITEM_TYPE_CATS.map(block).join('')}
    </div>`;
}

async function itemTypesCall(el, args, okMsg) {
  try {
    const r = await call('item_types', args);
    if (state.data?.config) state.data.config.item_types = { ...(state.data.config.item_types || {}), [r.category]: r.item_types };
    toast(okMsg);
    renderSetup(true);
    refresh({ quiet: true, force: true });
  } catch (e) { toastErr(e); }
}

// （0.4.21：设置页「左侧栏显示」面板随注入 0.5.15 未读专属行一并移除——侧栏已无可调项；
//   helper 的 /api/prefs 端点保留，旧 ui.json 里的键由注入层忽略。）

// ---------------------------------------------------------------- 技能冲突检查

const LEVEL = { conflict: ['error', '冲突'], warn: ['warn', '注意'], info: ['', '提示'] };

async function runDoctorView(force) {
  const el = $('doctor');
  if (!el) return;
  // #doctor 在 #view 里面：同样经 setHtml 写，不留直写 innerHTML 的口子（setHtml 契约见 core.js）
  setHtml(el, `<div class="note">${DOTS} 正在检查 ZCode 里装的技能…</div>`);
  if ($('digest-deps')) setHtml($('digest-deps'), `<div class="note">${DOTS} 正在检查简报依赖…</div>`);
  try {
    const d = await call('lawdesk_doctor', {});
    state.doctor = d;
    renderDigestDeps(d.digest_deps);
    if (!d.issues.length) {
      setHtml(el, `<div class="note ok-line"><span class="status-dot" data-kind="ok"></span>已检查 ${d.skills.length} 个技能，没有发现与工作台冲突的地方。</div>`);
    } else {
      setHtml(el, `<div class="note" style="margin-bottom:6px">已检查 ${d.skills.length} 个技能：冲突 ${d.counts.conflict}、注意 ${d.counts.warn}、提示 ${d.counts.info}。改技能后点「重新检查」。</div>` +
        d.issues.map((i) => `<div class="issue ${i.level}">
          <div class="issue-head"><span class="status-dot" ${LEVEL[i.level][0] ? `data-kind="${LEVEL[i.level][0]}"` : ''}></span><b>${LEVEL[i.level][1]}</b><span>${esc(i.title)}</span></div>
          <div class="issue-meta">${esc(i.skill)}（${esc(i.scope)}）</div>
          <div class="issue-body">${esc(i.detail)}</div>
          <div class="issue-fix">建议：${esc(i.fix)}</div>
          ${(i.hits || []).map((h) => `<div class="path" title="点击复制路径" data-act="copy-text" data-text="${esc(h.file)}">${esc(h.file)}:${h.line}${h.text ? `<br><span class="hit">${esc(h.text)}</span>` : ''}</div>`).join('')}
        </div>`).join(''));
    }
    renderCrumb();
  } catch (e) {
    setHtml(el, `<div class="err-text">${esc(e.message)}</div>`);
    renderDigestDeps(null);
  }
  if (force) toast('已重新检查');
}

on({
  doctor: () => runDoctorView(true),
  'digest-deps': () => runDoctorView(true),
  'open-doctor': () => { state.settings = true; render(); },
  // 简报卡「怎么配置」：进设置页并滚到简报依赖面板
  'open-digest-setup': () => {
    state.settings = true;
    render();
    requestAnimationFrame(() => document.getElementById('digest-deps-panel')?.scrollIntoView({ block: 'start', behavior: 'smooth' }));
  },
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
    const cloud = $('s-cloud-ocr');
    if (cloud) args.allow_cloud_ocr = cloud.checked;
    const dd = $('s-digest-dir');
    if (dd) args.digest_dir = dd.value.trim();
    try {
      await call('lawdesk_settings', args);
      state.settings = false;
      toast('已保存');
      await refresh();
      render();
    } catch (e) { toastErr(e); }
  },
  'close-settings': () => { state.settings = false; render(); },
  'it-add': (el) => {
    const label = ($(`it-new-${el.dataset.cat}`)?.value || '').trim();
    if (!label) return toast('先填类型名');
    return itemTypesCall(el, { category: el.dataset.cat, action: 'add', label }, `已新增「${label}」`);
  },
  'it-rename': (el) => {
    const to = ($(`it-${el.dataset.cat}-${el.dataset.dir}`)?.value || '').trim();
    if (!to || to === el.dataset.from) return toast('先在左边改好名字');
    return itemTypesCall(el, { category: el.dataset.cat, action: 'rename', from: el.dataset.from, to }, `已改名为「${to}」`);
  },
  'it-del': (el) => itemTypesCall(el, { category: el.dataset.cat, action: 'remove', label: el.dataset.label }, `已删除「${el.dataset.label}」（已有事项不受影响）`),
  'it-reset': (el) => itemTypesCall(el, { category: el.dataset.cat, action: 'reset' }, '已恢复默认'),
});
