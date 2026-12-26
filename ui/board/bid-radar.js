// 招投标雷达视图（透明双渠道：AlphaLawyer 法律招标 + 东风汽车非招标采购）。
// 雷达页与「设置 → 招投标雷达」共用监控渠道卡片（原始抓取→入库→过滤原因全透明）、关键词过滤、多维筛选与一键刷新。

import { $, ICON, call, esc, on, safeHttpUrl, setHtml, state, timeAgo, toast, withBtn } from './core.js';
import { refresh, render } from './nav.js';

export const DEFAULT_LEGAL_KEYWORDS = ['法律', '律师', '诉讼', '顾问', '合规', '知识产权', '尽调'];

export const RADAR_SOURCES = [
  {
    id: 'alphalawyer',
    name: 'AlphaLawyer 法律招标',
    shortName: 'AlphaLawyer',
    url: 'https://alphalawyer.cn/alpha-tool/#/app/bid-list',
    desc: 'AlphaLawyer「客户 → 法律招标」（复用本机 AlphaLawyer 登录态直连）',
  },
  {
    id: 'dfmc',
    name: '东风汽车非招标采购',
    shortName: '东风汽车',
    url: 'https://etp.dfmc.com.cn/jyxx/004002/trade_info_newf.html',
    desc: '东风汽车采购招投标交易平台 · 非招标采购（真实接口直连）',
  },
];

const ALPHA_REGION_OPTS = [
  ['', '全国（不限地区）'],
  ['湖北省', '湖北省'],
  ['北京市', '北京市'],
  ['上海市', '上海市'],
  ['广东省', '广东省'],
  ['江苏省', '江苏省'],
  ['浙江省', '浙江省'],
  ['四川省', '四川省'],
  ['湖南省', '湖南省'],
  ['河南省', '河南省'],
  ['安徽省', '安徽省'],
  ['重庆市', '重庆市'],
  ['山东省', '山东省'],
];

const DEADLINE_OPTS = [
  ['', '全部截止状态'],
  ['active', '进行中（未截止）'],
  ['soon7', '7 天内截止'],
  ['expired', '已截止'],
];

const PUBLISH_DAYS_OPTS = [
  ['0', '全部发布时间'],
  ['3', '近 3 天'],
  ['7', '近 7 天'],
  ['30', '近 30 天'],
];

const POLL_OPTS = [
  [0, '仅手动刷新'],
  [30, '每 30 分钟'],
  [60, '每 1 小时'],
  [180, '每 3 小时'],
  [360, '每 6 小时'],
  [720, '每 12 小时'],
];

const REASON_LABELS = {
  no_keyword: '未命中关键词',
  region_mismatch: '地域不匹配',
  below_min_budget: '预算低于门槛',
  above_max_budget: '预算高于上限',
  source_mismatch: '渠道不匹配',
  unmatched: '未命中规则',
};

const splitCsv = (v) => [...new Set(String(v || '').split(/[,，、;\n]+/).map((s) => s.trim()).filter(Boolean))];

function formatRejectReasons(reasons) {
  if (!reasons || typeof reasons !== 'object') return '';
  return Object.entries(reasons)
    .filter(([, n]) => Number(n) > 0)
    .map(([k, n]) => `${REASON_LABELS[k] || `排除词「${k}」`} ${n}`)
    .join('、');
}

function cfgRadar() {
  const c = state.data?.config?.bid_radar || {};
  const validIds = new Set(RADAR_SOURCES.map((s) => s.id));
  const rawSources = Array.isArray(c.sources) ? c.sources : null;
  let sources;
  if (!rawSources) {
    sources = ['dfmc', 'alphalawyer'];
  } else {
    const filtered = [...new Set(rawSources.filter((id) => validIds.has(id)))];
    sources = rawSources.length > 0 && filtered.length === 0 ? ['dfmc', 'alphalawyer'] : filtered;
  }
  const keywords = Array.isArray(c.keywords) && c.keywords.length ? c.keywords : DEFAULT_LEGAL_KEYWORDS;
  return {
    enabled: c.enabled !== false,
    sources,
    legal_only: c.legal_only !== false,
    alpha_region: typeof c.alpha_region === 'string' ? c.alpha_region.trim() : '',
    keywords,
    poll_minutes: Number.isFinite(Number(c.poll_minutes)) ? Number(c.poll_minutes) : 60,
  };
}

export function radarState() {
  if (!state.radar) {
    const cfg = cfgRadar();
    state.radar = {
      status: 'all',
      sourceFilter: 'all',
      regionFilter: '',
      methodFilter: '',
      deadlineFilter: '',
      publishDays: 0,
      q: '',
      legalOnly: cfg.legal_only,
      alphaRegion: cfg.alpha_region,
      items: [],
      total: 0,
      unfilteredTotal: 0,
      facets: { regions: [], procurement_methods: [] },
      keywords: [...cfg.keywords],
      loading: false,
      loaded: false,
      loadError: '',
      configOpen: false,
      lastFetchAt: '',
      sourceStatus: {}, // id -> { ok, fetched, hits, rejected, rejectReasons, awards, queryDesc, error, at }
      listSeq: 0,
    };
  }
  return state.radar;
}

function statusLabel(st) {
  return ({ new: '新标', saved: '已收藏', converted: '已转项目', ignored: '已忽略' })[st] || st;
}

function pollLabel(mins) {
  const hit = POLL_OPTS.find(([m]) => m === Number(mins));
  return hit ? hit[1] : mins > 0 ? `每 ${mins} 分钟` : '仅手动';
}

function sourceDisplayName(id) {
  const m = RADAR_SOURCES.find((s) => s.id === id);
  return m ? m.shortName : id || '未知渠道';
}

function syncSourceRuns(rs, runs) {
  if (!Array.isArray(runs)) return;
  let latest = rs.lastFetchAt || '';
  for (const run of runs) {
    if (!run?.source) continue;
    rs.sourceStatus[run.source] = {
      ok: Boolean(run.ok),
      fetched: Number(run.fetched_count ?? run.notices ?? 0) || 0,
      hits: Number(run.hit_count ?? run.notices ?? 0) || 0,
      rejected: Number(run.rejected_count ?? 0) || 0,
      rejectReasons: run.reject_reasons || {},
      awards: Number(run.award_count ?? run.awards ?? 0) || 0,
      queryDesc: String(run.query_desc || ''),
      error: String(run.error || ''),
      at: String(run.fetched_at || ''),
    };
    if (run.fetched_at && run.fetched_at > latest) latest = run.fetched_at;
  }
  if (latest) rs.lastFetchAt = latest;
}

function formatDeadline(dlStr) {
  const s = String(dlStr || '').trim();
  if (!s) return '—';
  return s.length > 16 ? s.slice(0, 16) : s;
}

function hasActiveListFilters(rs) {
  return Boolean(
    rs.q.trim()
    || rs.sourceFilter !== 'all'
    || rs.status !== 'all'
    || rs.regionFilter
    || rs.methodFilter
    || rs.deadlineFilter
    || Number(rs.publishDays) > 0,
  );
}

async function fetchRadarList() {
  const rs = radarState();
  const cfg = cfgRadar();
  const seq = ++rs.listSeq;
  rs.loading = true;
  rs.loaded = true;
  rs.loadError = '';
  if (state.view === 'radar') paintRadar();
  try {
    const r = await call('bid_radar_list', {
      status: rs.status === 'all' ? undefined : rs.status,
      source: rs.sourceFilter === 'all' ? undefined : rs.sourceFilter,
      region: rs.regionFilter || undefined,
      procurementMethod: rs.methodFilter || undefined,
      deadlineState: rs.deadlineFilter || undefined,
      publishDays: Number(rs.publishDays) > 0 ? Number(rs.publishDays) : undefined,
      query: rs.q || undefined,
      legalOnly: rs.legalOnly,
      limit: 150,
    });
    if (seq !== rs.listSeq) return;
    rs.items = r.notices || [];
    rs.total = Number(r.total ?? rs.items.length);
    rs.unfilteredTotal = Number(r.unfiltered_total ?? rs.total);
    if (r.facets) rs.facets = r.facets;
    if (r.alpha_region !== undefined) rs.alphaRegion = String(r.alpha_region || '');
    if (Array.isArray(r.keywords) && r.keywords.length) rs.keywords = r.keywords;
    else if (Array.isArray(r.rules?.keywords) && r.rules.keywords.length) rs.keywords = r.rules.keywords;
    else rs.keywords = [...cfg.keywords];
    if (Array.isArray(r.source_runs)) syncSourceRuns(rs, r.source_runs);
  } catch (e) {
    if (seq !== rs.listSeq) return;
    rs.items = [];
    rs.total = 0;
    rs.loadError = e?.message || '读取招投标雷达数据失败';
  } finally {
    if (seq === rs.listSeq) {
      rs.loading = false;
      if (state.view === 'radar') paintRadar();
      else if (state.settings && state.setTab === 'radar') render();
    }
  }
}

/** 渠道配置行（含完整拉取漏斗诊断：原始抓取 → 入库 → 过滤原因 → 真实请求条件，杜绝黑箱）。 */
function sourceConfigRow(src, cfg, rs, pfx) {
  const enabled = cfg.sources.includes(src.id);
  const st = rs.sourceStatus[src.id];
  const fetchTime = st?.at ? timeAgo(Date.parse(st.at)) : '尚未拉取';
  const rejText = formatRejectReasons(st?.rejectReasons);

  let statusChip;
  if (!enabled) {
    statusChip = '<span class="rd-src-st off">已停用</span>';
  } else if (st?.error) {
    statusChip = `<span class="rd-src-st err" title="${esc(st.error)}">拉取异常</span>`;
  } else if (st?.ok) {
    const funnel = st.rejected > 0
      ? `抓 ${st.fetched} → 留 ${st.hits}（滤 ${st.rejected}）`
      : `抓 ${st.fetched} → 留 ${st.hits} 条`;
    statusChip = `<span class="rd-src-st ok">${funnel}</span>`;
  } else {
    statusChip = '<span class="rd-src-st idle">已启用 · 尚未拉取</span>';
  }

  const diagParts = [];
  if (st?.at && st?.ok) {
    if (st.awards > 0) diagParts.push(`关联成交/中标公示 ${st.awards} 条`);
    if (st.rejected > 0 && rejText) diagParts.push(`过滤原因：${rejText}`);
    if (st.queryDesc) diagParts.push(st.queryDesc);
  }

  return `
    <div class="rd-src-item${enabled ? '' : ' off'}">
      <div class="rd-src-main">
        <div class="rd-src-top">
          <b>${esc(src.name)}</b>
          ${statusChip}
          <span class="rd-src-time tabular">上次拉取：${esc(fetchTime)}</span>
        </div>
        <div class="rd-src-url mono" title="${esc(src.url)}">${esc(src.url)}</div>
        ${enabled && st?.error
          ? `<div class="rd-src-err">${esc(st.error)}</div>`
          : diagParts.length
            ? `<div class="rd-src-diag">${esc(diagParts.join(' · '))}</div>`
            : `<div class="rd-src-desc">${esc(src.desc)}</div>`}
      </div>
      <label class="switch" title="${enabled ? '停用此渠道' : '启用此渠道'}">
        <input type="checkbox" id="${pfx}-src-${src.id}" ${enabled ? 'checked' : ''} />
        <span></span>
      </label>
    </div>`;
}

/** 顶部「透明双渠道状态栏 + 可展开配置面板」。 */
function statusBarHtml(rs) {
  const cfg = cfgRadar();
  const kws = rs.keywords?.length ? rs.keywords : cfg.keywords;
  const alphaRegion = rs.alphaRegion || cfg.alpha_region || '';
  const activeCount = cfg.sources.length;

  const sourcePills = RADAR_SOURCES.map((src) => {
    const onSrc = cfg.sources.includes(src.id);
    const st = rs.sourceStatus[src.id];
    const fetchTime = st?.at ? timeAgo(Date.parse(st.at)) : '尚未拉取';
    const dotCls = !onSrc ? 'off' : st?.error ? 'err' : st?.ok ? 'ok' : 'idle';
    const rejText = formatRejectReasons(st?.rejectReasons);

    let countBadge = '关';
    if (onSrc) {
      if (st?.error) countBadge = '异常';
      else if (st?.ok) countBadge = st.rejected > 0 ? `抓 ${st.fetched}→留 ${st.hits}（滤 ${st.rejected}）` : `抓 ${st.fetched}→留 ${st.hits}`;
      else countBadge = '未拉取';
    }

    const tipLines = [
      src.name,
      `地址：${src.url}`,
      `上次拉取：${fetchTime}`,
      !onSrc
        ? '状态：已停用'
        : st?.error
          ? `错误：${st.error}`
          : st?.ok
            ? `漏斗：原始抓取 ${st.fetched} 条 → 入库保留 ${st.hits} 条${st.rejected ? `（过滤 ${st.rejected} 条：${rejText || '未命中'}）` : ''}${st.awards ? `；成交公示 ${st.awards} 条` : ''}`
            : '状态：已启用，点击「一键刷新」开始抓取',
    ];
    if (st?.queryDesc) tipLines.push(st.queryDesc);

    return `<span class="rd-src-pill${onSrc ? '' : ' off'}${onSrc && st?.error ? ' has-err' : ''}" title="${esc(tipLines.join('\n'))}">
      <i class="rd-dot ${dotCls}"></i>
      <span>${esc(src.name)}</span>
      <em class="tabular">${esc(countBadge)}</em>
    </span>`;
  }).join('');

  const activeErrors = RADAR_SOURCES
    .filter((src) => cfg.sources.includes(src.id) && rs.sourceStatus[src.id]?.error)
    .map((src) => `<span><b>${esc(src.name)}：</b>${esc(rs.sourceStatus[src.id].error)}</span>`);

  const lastAt = rs.lastFetchAt ? timeAgo(Date.parse(rs.lastFetchAt)) : '尚未拉取';

  const inlinePanel = rs.configOpen ? `
    <div class="rd-inline-cfg">
      <div class="rd-cfg-grid">
        <div class="rd-cfg-col">
          <div class="eyebrow">监控渠道与拉取明细（${activeCount}/${RADAR_SOURCES.length} 已启用）</div>
          <div class="rd-src-list">
            ${RADAR_SOURCES.map((s) => sourceConfigRow(s, cfg, rs, 'rdc')).join('')}
          </div>
        </div>
        <div class="rd-cfg-col">
          <div class="eyebrow">抓取条件与自动轮询（所见即所得，无隐藏规则）</div>
          <div class="form rd-rule-form">
            <div class="full">
              <label>法律服务关键词（逗号分隔）</label>
              <input id="rdc-kw" value="${esc(kws.join('，'))}" placeholder="法律，律师，诉讼，顾问，合规，知识产权，尽调" />
            </div>
            <div>
              <label>AlphaLawyer 地区限定</label>
              <select id="rdc-alpha-reg">
                ${ALPHA_REGION_OPTS.map(([v, l]) => `<option value="${esc(v)}"${alphaRegion === v ? ' selected' : ''}>${esc(l)}</option>`).join('')}
                ${alphaRegion && !ALPHA_REGION_OPTS.some(([v]) => v === alphaRegion) ? `<option value="${esc(alphaRegion)}" selected>${esc(alphaRegion)}</option>` : ''}
              </select>
            </div>
            <div>
              <label>自动轮询间隔</label>
              <select id="rdc-poll">
                ${POLL_OPTS.map(([m, l]) => `<option value="${m}"${Number(cfg.poll_minutes) === m ? ' selected' : ''}>${l}</option>`).join('')}
              </select>
            </div>
            <div class="full">
              <label class="rd-check-row">
                <input type="checkbox" id="rdc-legal-only" ${rs.legalOnly ? 'checked' : ''} />
                <span>仅看法律相关（取消勾选将拉取并显示全部非招标/法律招标公告）</span>
              </label>
            </div>
          </div>
          <div class="rd-cfg-acts">
            <button class="btn xs primary" data-act="radar-cfg-save" data-pfx="rdc">保存配置</button>
            <button class="btn xs outline" data-act="radar-refresh">${ICON.refresh}一键刷新</button>
            <button class="btn xs ghost" data-act="open-settings" data-tab="radar">在设置页打开</button>
          </div>
        </div>
      </div>
    </div>` : '';

  return `
    <section class="rd-status-bar">
      <div class="rd-sb-top">
        <div class="rd-sb-left">
          <span class="rd-sb-label">监控渠道</span>
          <div class="rd-src-pills">${sourcePills}</div>
        </div>
        <div class="rd-sb-right">
          <span class="rd-sb-meta tabular">上次拉取：${esc(lastAt)} · ${esc(pollLabel(cfg.poll_minutes))}</span>
          <button class="btn xs outline" data-act="radar-cfg-toggle">${rs.configOpen ? '收起明细' : '渠道与抓取规则'}</button>
        </div>
      </div>
      <div class="rd-sb-rules">
        <span class="rd-rule-item"><b>范围</b>${rs.legalOnly ? '仅看法律相关' : '显示全部公告'}</span>
        <span class="rd-rule-item"><b>AlphaLawyer 地区</b>${esc(alphaRegion || '全国')}</span>
        <span class="rd-rule-item"><b>关键词</b>${esc(kws.join(' / '))}</span>
      </div>
      ${activeErrors.length ? `<div class="rd-err-banner">${activeErrors.join('')}</div>` : ''}
      ${inlinePanel}
    </section>`;
}

function paintRadar() {
  const rs = radarState();
  const counts = {
    all: rs.items.length,
    new: rs.items.filter((x) => x.status === 'new').length,
    saved: rs.items.filter((x) => x.status === 'saved').length,
    converted: rs.items.filter((x) => x.status === 'converted').length,
    ignored: rs.items.filter((x) => x.status === 'ignored').length,
  };
  const tabs = [
    ['all', '全部', counts.all],
    ['new', '新标', counts.new],
    ['saved', '已收藏', counts.saved],
    ['converted', '已转项目', counts.converted],
    ['ignored', '已忽略', counts.ignored],
  ].map(([k, label, n]) =>
    `<button class="wb-tab${rs.status === k ? ' on' : ''}" data-act="radar-st" data-v="${k}">${label}<span class="n">${n}</span></button>`).join('');

  const srcTabs = [
    ['all', '全部渠道'],
    ['dfmc', '东风汽车非招标'],
    ['alphalawyer', 'AlphaLawyer'],
  ].map(([k, label]) =>
    `<button class="btn xs ${rs.sourceFilter === k ? 'primary' : 'ghost'}" data-act="radar-src-filter" data-v="${k}">${label}</button>`).join('');

  const regionOpts = rs.facets?.regions || [];
  const methodOpts = rs.facets?.procurement_methods || [];
  const filtered = hasActiveListFilters(rs);

  const rowsHtml = rs.loading
    ? '<tr><td colspan="5" class="wb-td-empty">正在加载标讯…</td></tr>'
    : rs.loadError
      ? `<tr><td colspan="5" class="wb-td-empty err-text">${esc(rs.loadError)}</td></tr>`
      : !rs.items.length
        ? `<tr><td colspan="5" class="wb-td-empty">${filtered
            ? `当前筛选条件下无匹配公告（库内共 ${rs.unfilteredTotal} 条）· 可点右侧「重置筛选」查看全部`
            : `暂无标讯记录 · 点击右上角「一键刷新」实时抓取 AlphaLawyer 与东风汽车公告`}</td></tr>`
        : rs.items.map((n) => {
          const dl = n.days_left;
          const dlText = dl === undefined || dl === null ? ''
            : dl < 0 ? '已截止' : dl === 0 ? '今日截止' : `${dl} 天后`;
          const dlCls = dl !== undefined && dl !== null && dl >= 0 && dl <= 7 ? 't-orange' : dl < 0 ? 'muted' : '';
          const kws = Array.isArray(n.matched_keywords) ? n.matched_keywords : [];
          const safeUrl = safeHttpUrl(n.url);
          return `
            <tr class="rd-row${n.status === 'ignored' ? ' dim' : ''}">
              <td class="rd-c-title">
                <div class="rd-title">
                  ${safeUrl
                    ? `<a class="rd-title-link" href="${esc(safeUrl)}" target="_blank" rel="noopener noreferrer">${esc(n.title)}</a>`
                    : esc(n.title)}
                </div>
                <div class="rd-meta">
                  <span class="wb-tag">${esc(sourceDisplayName(n.source))}</span>
                  <span class="wb-tag st-${esc(n.status || 'new')}">${esc(statusLabel(n.status || 'new'))}</span>
                  ${n.region ? `<span class="wb-tag">${esc(n.region)}</span>` : ''}
                  ${n.budget_text ? `<span class="wb-tag">${esc(n.budget_text)}</span>` : ''}
                  ${n.purchaser ? `<span class="rd-purchaser" title="${esc(n.purchaser)}">${esc(n.purchaser)}</span>` : ''}
                  ${kws.slice(0, 3).map((k) => `<span class="wb-tag ok">${esc(k)}</span>`).join('')}
                  ${n.award_count > 0 ? '<span class="wb-tag ok">已关联成交公示</span>' : ''}
                </div>
              </td>
              <td class="rd-c-way">${esc(n.procurement_method || '—')}</td>
              <td class="rd-c-pub tabular">${esc(n.publish_date || '—')}</td>
              <td class="rd-c-dl tabular ${dlCls}"><div>${esc(formatDeadline(n.deadline))}</div>${dlText ? `<span class="muted">${esc(dlText)}</span>` : ''}</td>
              <td class="rd-c-act">
                ${safeUrl ? `<a class="btn xs ghost" href="${esc(safeUrl)}" target="_blank" rel="noopener noreferrer">详情</a>` : ''}
                ${n.status !== 'saved' ? `<button class="btn xs ghost" data-act="radar-mark" data-id="${esc(n.id)}" data-v="saved">收藏</button>` : `<button class="btn xs ghost" data-act="radar-mark" data-id="${esc(n.id)}" data-v="new">取消收藏</button>`}
                ${n.status !== 'converted' ? `<button class="btn xs outline" data-act="radar-convert" data-id="${esc(n.id)}">转项目</button>` : ''}
                ${n.status !== 'ignored' ? `<button class="btn xs ghost" data-act="radar-mark" data-id="${esc(n.id)}" data-v="ignored">忽略</button>` : ''}
              </td>
            </tr>`;
        }).join('');

  const changed = setHtml($('view'), `
    <div class="wb-page radar-page">
      ${statusBarHtml(rs)}
      <div class="wb-toolbar">
        <div class="wb-search">
          ${ICON.search}
          <input id="radar-q" placeholder="筛选标题、采购人、地区、采购方式或项目编号…" value="${esc(rs.q)}" autocomplete="off" />
        </div>
        <div class="wb-toolbar-acts">
          <label class="rd-legal-toggle" title="勾选：仅看命中法律关键词的公告；取消勾选：显示全部公告">
            <input type="checkbox" id="radar-legal-toggle" ${rs.legalOnly ? 'checked' : ''} />
            <span>仅看法律相关</span>
          </label>
          <button class="btn xs primary" data-act="radar-refresh">${ICON.refresh}一键刷新</button>
        </div>
      </div>
      <div class="rd-filter-bar">
        <div class="rd-filter-controls">
          <select id="radar-f-region" class="rd-filter-sel" title="按地区筛选">
            <option value="">全部地区</option>
            ${regionOpts.map((o) => `<option value="${esc(o.value)}"${rs.regionFilter === o.value ? ' selected' : ''}>${esc(o.value)} (${o.count})</option>`).join('')}
            ${rs.regionFilter && !regionOpts.some((o) => o.value === rs.regionFilter) ? `<option value="${esc(rs.regionFilter)}" selected>${esc(rs.regionFilter)}</option>` : ''}
          </select>
          <select id="radar-f-method" class="rd-filter-sel" title="按采购方式筛选">
            <option value="">全部采购方式</option>
            ${methodOpts.map((o) => `<option value="${esc(o.value)}"${rs.methodFilter === o.value ? ' selected' : ''}>${esc(o.value)} (${o.count})</option>`).join('')}
            ${rs.methodFilter && !methodOpts.some((o) => o.value === rs.methodFilter) ? `<option value="${esc(rs.methodFilter)}" selected>${esc(rs.methodFilter)}</option>` : ''}
          </select>
          <select id="radar-f-deadline" class="rd-filter-sel" title="按截止状态筛选">
            ${DEADLINE_OPTS.map(([v, l]) => `<option value="${esc(v)}"${rs.deadlineFilter === v ? ' selected' : ''}>${esc(l)}</option>`).join('')}
          </select>
          <select id="radar-f-days" class="rd-filter-sel" title="按发布时间筛选">
            ${PUBLISH_DAYS_OPTS.map(([v, l]) => `<option value="${esc(v)}"${String(rs.publishDays || 0) === v ? ' selected' : ''}>${esc(l)}</option>`).join('')}
          </select>
        </div>
        <div class="rd-filter-right">
          <span class="rd-filter-count tabular">显示 ${rs.total} / 库内共 ${rs.unfilteredTotal} 条</span>
          ${filtered ? '<button class="btn xs ghost" data-act="radar-filter-reset">重置筛选</button>' : ''}
        </div>
      </div>
      <div class="wb-subbar">
        <div class="wb-tabs">${tabs}</div>
        <div class="rd-src-filters">${srcTabs}</div>
      </div>
      <div class="wb-table-wrap">
        <table class="wb-table rd-table">
          <thead>
            <tr>
              <th>招标公告 / 采购人</th>
              <th style="width:96px">采购方式</th>
              <th style="width:104px">公告日期</th>
              <th style="width:136px">截止日期</th>
              <th style="width:220px;text-align:right">操作</th>
            </tr>
          </thead>
          <tbody>${rowsHtml}</tbody>
        </table>
      </div>
    </div>`);
  if (changed) {
    const qEl = $('radar-q');
    if (qEl) {
      qEl.addEventListener('input', (e) => {
        rs.q = e.target.value;
        fetchRadarList();
      });
    }
    const legEl = $('radar-legal-toggle');
    if (legEl) {
      legEl.addEventListener('change', async (e) => {
        const nextVal = Boolean(e.target.checked);
        rs.legalOnly = nextVal;
        if (state.data?.config?.bid_radar) state.data.config.bid_radar.legal_only = nextVal;
        try {
          await call('lawdesk_settings', { bid_radar: { legal_only: nextVal } });
        } catch { /* ignore */ }
        await fetchRadarList();
      });
    }
    const regEl = $('radar-f-region');
    if (regEl) regEl.addEventListener('change', (e) => { rs.regionFilter = e.target.value; fetchRadarList(); });
    const methEl = $('radar-f-method');
    if (methEl) methEl.addEventListener('change', (e) => { rs.methodFilter = e.target.value; fetchRadarList(); });
    const dlEl = $('radar-f-deadline');
    if (dlEl) dlEl.addEventListener('change', (e) => { rs.deadlineFilter = e.target.value; fetchRadarList(); });
    const daysEl = $('radar-f-days');
    if (daysEl) daysEl.addEventListener('change', (e) => { rs.publishDays = Number(e.target.value || 0); fetchRadarList(); });
  }
}

export function renderRadarView() {
  const rs = radarState();
  paintRadar();
  if (!rs.loaded) fetchRadarList();
}

/** 设置页「招投标雷达」分区（被 settings.js 调用）。 */
export function radarSettingsGroups({ group, row }) {
  const cfg = cfgRadar();
  const rs = radarState();
  if (!rs.loaded && !rs.loading) {
    call('bid_radar_list', { legalOnly: cfg.legal_only, limit: 1 }).then((r) => {
      rs.loaded = true;
      if (Array.isArray(r.source_runs)) syncSourceRuns(rs, r.source_runs);
      if (state.settings && state.setTab === 'radar') render();
    }).catch(() => { rs.loaded = true; });
  }
  const kws = rs.keywords?.length ? rs.keywords : cfg.keywords;
  const alphaRegion = cfg.alpha_region || '';
  const activeN = cfg.sources.length;
  return `
    ${group(`监控渠道与拉取诊断<span class="sg-n">${activeN}/${RADAR_SOURCES.length}</span>`, `
      <div class="rd-src-list in-settings">
        ${RADAR_SOURCES.map((s) => sourceConfigRow(s, cfg, rs, 'rds')).join('')}
      </div>`,
      '展示两个渠道各自的开关、上次拉取时间、原始抓取→入库→过滤原因明细与真实报错，杜绝暗箱过滤与演示假数据。')}
    ${group('关键词过滤与刷新', `
      ${row('仅看法律相关', '开启时仅拉取和展示命中下方法律服务关键词的公告；关闭则拉取并显示全部公告',
        `<label class="switch"><input type="checkbox" id="rds-legal-only" ${cfg.legal_only ? 'checked' : ''} /><span></span></label>`)}
      ${row('法律服务关键词', '用于抓取与高亮法律相关标讯（逗号或顿号分隔）',
        `<input id="rds-kw" class="set-input wide" value="${esc(kws.join('，'))}" placeholder="法律，律师，诉讼，顾问，合规，知识产权，尽调" />`, 'stack')}
      ${row('AlphaLawyer 地区限定', '仅作用于 AlphaLawyer 接口（全国日更量大，限定省份可一次抓满本省最新标讯）；不影响东风汽车非招标采购',
        `<select id="rds-alpha-reg" class="set-input">
          ${ALPHA_REGION_OPTS.map(([v, l]) => `<option value="${esc(v)}"${alphaRegion === v ? ' selected' : ''}>${esc(l)}</option>`).join('')}
          ${alphaRegion && !ALPHA_REGION_OPTS.some(([v]) => v === alphaRegion) ? `<option value="${esc(alphaRegion)}" selected>${esc(alphaRegion)}</option>` : ''}
        </select>`)}
      ${row('自动轮询间隔', '后台自动拉取新公告的间隔；选「仅手动刷新」则只在点击一键刷新时抓取',
        `<select id="rds-poll" class="set-input">
          ${POLL_OPTS.map(([m, l]) => `<option value="${m}"${Number(cfg.poll_minutes) === m ? ' selected' : ''}>${l}</option>`).join('')}
        </select>`)}
      <div class="set-actions in-card">
        <button class="btn primary" data-act="radar-cfg-save" data-pfx="rds">保存雷达配置</button>
        <button class="btn outline" data-act="radar-refresh">${ICON.refresh}一键刷新</button>
      </div>`,
      '以上条件即实际生效的全部抓取条件，无其他隐藏规则。')}`;
}

async function saveRadarConfig(pfx) {
  const rs = radarState();
  const sources = RADAR_SOURCES.filter((s) => $(`${pfx}-src-${s.id}`)?.checked).map((s) => s.id);
  const kwInput = splitCsv($(`${pfx}-kw`)?.value);
  const keywords = kwInput.length ? kwInput : [...DEFAULT_LEGAL_KEYWORDS];
  const legalOnlyEl = $(`${pfx}-legal-only`);
  const legalOnly = legalOnlyEl ? Boolean(legalOnlyEl.checked) : rs.legalOnly;
  const alphaRegEl = $(`${pfx}-alpha-reg`);
  const alphaRegion = alphaRegEl ? String(alphaRegEl.value || '').trim() : rs.alphaRegion;
  const pollMinutes = Number($(`${pfx}-poll`)?.value ?? 60);

  rs.keywords = keywords;
  rs.legalOnly = legalOnly;
  rs.alphaRegion = alphaRegion;
  if (state.data?.config) {
    state.data.config.bid_radar = {
      ...(state.data.config.bid_radar || {}),
      enabled: sources.length > 0,
      sources,
      legal_only: legalOnly,
      alpha_region: alphaRegion,
      keywords,
      poll_minutes: pollMinutes,
    };
  }
  await call('lawdesk_settings', {
    bid_radar: { enabled: sources.length > 0, sources, legal_only: legalOnly, alpha_region: alphaRegion, keywords, poll_minutes: pollMinutes },
  });
  await call('bid_radar_rules', { keywords, regions: [], minBudget: 0, excludeWords: [] });
  toast('招投标雷达配置已保存');
  await refresh({ quiet: true, force: true });
  if (state.view === 'radar') await fetchRadarList();
  else if (state.settings) render();
}

on({
  'radar-st': (el) => { radarState().status = el.dataset.v; fetchRadarList(); },
  'radar-src-filter': (el) => { radarState().sourceFilter = el.dataset.v; fetchRadarList(); },
  'radar-filter-reset': () => {
    const rs = radarState();
    rs.status = 'all';
    rs.sourceFilter = 'all';
    rs.regionFilter = '';
    rs.methodFilter = '';
    rs.deadlineFilter = '';
    rs.publishDays = 0;
    rs.q = '';
    fetchRadarList();
  },
  'radar-cfg-toggle': () => {
    const rs = radarState();
    rs.configOpen = !rs.configOpen;
    paintRadar();
  },
  'radar-cfg-save': (el) => withBtn(el, () => saveRadarConfig(el.dataset.pfx || 'rdc')),
  'radar-refresh': (el) => withBtn(el, async () => {
    const rs = radarState();
    const cfg = cfgRadar();
    try {
      const r = await call('bid_radar_refresh', {
        sources: cfg.sources,
        keywords: rs.keywords?.length ? rs.keywords : cfg.keywords,
        legalOnly: rs.legalOnly,
        alphaRegion: rs.alphaRegion || cfg.alpha_region || '',
      });
      rs.lastFetchAt = r.refreshed_at || new Date().toISOString();
      if (Array.isArray(r.source_runs)) {
        syncSourceRuns(rs, r.source_runs);
      } else {
        for (const s of r.sources_status || []) {
          rs.sourceStatus[s.source] = {
            ok: !!s.ok,
            fetched: s.notices ?? 0,
            hits: s.hit_count ?? s.notices ?? 0,
            rejected: s.rejected_count ?? 0,
            rejectReasons: s.reject_reasons || {},
            awards: s.awards ?? 0,
            queryDesc: s.query_desc || '',
            error: s.error || '',
            at: rs.lastFetchAt,
          };
        }
      }
      const errSrcs = (r.sources_status || []).filter((s) => !s.ok);
      const summary = `刷新完成：抓取 ${r.fetched_notices ?? 0} 条 → 保留 ${r.kept_notices ?? 0} 条${r.rejected_notices ? `（过滤 ${r.rejected_notices} 条）` : ''}${errSrcs.length ? ` · ${errSrcs.map((s) => `${s.name}异常`).join('、')}` : ''}`;
      toast(summary, errSrcs.length ? 4500 : 3200);
      if (state.view === 'radar') await fetchRadarList();
      else if (state.settings) render();
    } catch (e) {
      toast(e?.message || '拉取失败，请检查网络连接或渠道配置', 3800);
    }
  }),
  'radar-mark': (el) => withBtn(el, async () => {
    const id = el.dataset.id;
    const status = el.dataset.v;
    try {
      await call('bid_radar_mark', { id, status });
      toast(`已标记为「${statusLabel(status)}」`);
      await fetchRadarList();
    } catch (e) { toast(e?.message || '操作失败', 3500); }
  }),
  'radar-convert': (el) => withBtn(el, async () => {
    const id = el.dataset.id;
    try {
      const r = await call('bid_radar_to_project', { id });
      toast(`已转为投标项目：${r.project?.name || r.folder || '完成'}`);
      await fetchRadarList();
      refresh({ quiet: true, force: true });
    } catch (e) { toast(e?.message || '转换失败', 3800); }
  }),
});
