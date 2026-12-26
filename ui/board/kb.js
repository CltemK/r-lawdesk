// 本地知识库视图（WP-05）：原位挂载 Obsidian LLM Wiki（默认 D:\LawDeskKB\012_知识库）。
// 支持即时检索、分类/标签筛选、Markdown 渲染与 [[双链]] 跳转、一跳反链、以及「插入会话引用」。
// 若后端 kb_* 工具尚未接线，优雅降级为演示只读视图，不报错不阻塞。

import { $, ICON, askAI, call, esc, on, setHtml, state, toast, withBtn } from './core.js';
import { closeModal, modalHead, openModal } from './modal.js';

const KB_CATS = [
  ['all', '全部'],
  ['topics', '专题 topics'],
  ['entities', '主体 entities'],
  ['sources', '来源 sources'],
  ['comparisons', '对比 comparisons'],
  ['synthesis', '综合 synthesis'],
];

const DEMO_PAGES = [
  {
    path: 'wiki/topics/买卖合同违约金酌减裁判规则.md',
    title: '买卖合同违约金酌减裁判规则',
    category: 'topics',
    tags: ['合同纠纷', '违约金', '民法典'],
    updated: '2026-12-18',
    snippet: '约定违约金超过造成损失的 30% 一般可认定为过分高于造成的损失，举证责任由主张调整方初步承担。',
    content: `# 买卖合同违约金酌减裁判规则\n\n## 核心裁判口径\n1. **30% 基准线**：依据《民法典》第585条及合同编通则解释第65条，约定违约金超过实际损失 30% 的，一般认定为「过分高于造成的损失」。\n2. **举证责任分配**：违约方请求调减的，须提供初步证据证明违约金过分高于损失；守约方主张未过高的，需就实际损失及可得利益举证。\n3. **恶意违约考量**：若违约方存在恶意违约情形，法院一般不予支持调减请求。\n\n## 关联词条\n- [[合同编通则司法解释要点]]\n- [[湖北高院买卖合同审理指南]]\n- [[举证责任分配清单]]`,
    outlinks: ['合同编通则司法解释要点', '湖北高院买卖合同审理指南', '举证责任分配清单'],
    backlinks: ['合同编通则司法解释要点'],
  },
  {
    path: 'wiki/sources/合同编通则司法解释要点.md',
    title: '合同编通则司法解释要点',
    category: 'sources',
    tags: ['司法解释', '民法典', '合同'],
    updated: '2026-12-10',
    snippet: '梳理法释〔2023〕13号关于预约合同、越权代表、以物抵债、违约金调整等实务高频条款。',
    content: `# 合同编通则司法解释要点\n\n## 实务高频条文\n- **第21条（越权代表）**：相对人已尽合理审查义务的，构成表见代表。\n- **第27条（以物抵债）**：债务履行期届满后达成的以物抵债协议，原则上为诺成合同。\n- **第65条（违约金调减）**：结合合同主体、交易类型、履行情况与过错程度综合衡量。\n\n## 关联词条\n- [[买卖合同违约金酌减裁判规则]]`,
    outlinks: ['买卖合同违约金酌减裁判规则'],
    backlinks: ['买卖合同违约金酌减裁判规则'],
  },
  {
    path: 'wiki/comparisons/建设工程优先受偿权与抵押权顺位对比.md',
    title: '建设工程优先受偿权与抵押权顺位对比',
    category: 'comparisons',
    tags: ['建设工程', '优先受偿权', '担保'],
    updated: '2026-12-02',
    snippet: '对比商品房消费者物权期待权 > 建设工程价款优先受偿权 > 抵押权 > 普通债权的清偿顺位与除斥期间。',
    content: `# 建设工程优先受偿权与抵押权顺位对比\n\n## 清偿顺位\n1. 符合条件的商品房消费者物权期待权\n2. 建设工程价款优先受偿权（18个月行权期，自应付工程价款之日算）\n3. 建设用地使用权/在建工程抵押权\n4. 普通金钱债权\n\n## 实务核验要点\n- 核查工程是否竣工合格；\n- 核查装饰装修工程发包人是否为建筑物所有权人。\n\n## 关联词条\n- [[湖北高院买卖合同审理指南]]`,
    outlinks: ['湖北高院买卖合同审理指南'],
    backlinks: [],
  },
  {
    path: 'wiki/entities/湖北高院买卖合同审理指南.md',
    title: '湖北高院买卖合同审理指南',
    category: 'entities',
    tags: ['湖北', '地域口径', '买卖合同'],
    updated: '2026-11-28',
    snippet: '汇总湖北地区中基层法院关于增值税发票证明力、对账单效力、质量异议期的常见裁判尺度。',
    content: `# 湖北高院买卖合同审理指南\n\n## 地域裁判尺度\n- **增值税发票**：仅凭发票不足以单独证明交付事实，须结合送货单、签收记录或收货人确认形成证据链。\n- **质量异议期**：未约定检验期间的，买受人应在收到标的物后合理期间内提出，一般不超过收到后 2 年。\n\n## 关联词条\n- [[买卖合同违约金酌减裁判规则]]`,
    outlinks: ['买卖合同违约金酌减裁判规则'],
    backlinks: ['买卖合同违约金酌减裁判规则', '建设工程优先受偿权与抵押权顺位对比'],
  },
];

function kbState() {
  if (!state.kb) {
    state.kb = {
      q: '',
      cat: 'all',
      tag: '',
      items: [],
      total: 0,
      selectedPath: '',
      doc: null,
      loading: false,
      reading: false,
      fallback: false,
      rootPath: 'D:\\LawDeskKB\\012_知识库',
      loaded: false,
      listSeq: 0,
      docSeq: 0,
    };
  }
  return state.kb;
}

/** 轻量安全 Markdown 转 HTML，并将 [[wikilinks]] 转为可点击跳转按钮。 */
function renderMarkdown(md, skipTitle = '') {
  const lines = String(md || '').replace(/\r\n?/g, '\n').split('\n');
  const out = [];
  let inList = false;
  let inCode = false;
  const inline = (s) => esc(s)
    .replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_, target, alias) =>
      `<button class="kb-wikilink" data-act="kb-wiki" data-target="${esc(target.trim())}">${esc((alias || target).trim())}</button>`)
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/`([^`]+)`/g, '<code>$1</code>');

  for (const raw of lines) {
    const line = raw.trimEnd();
    if (line.startsWith('```')) {
      if (inList) { out.push('</ul>'); inList = false; }
      if (!inCode) { out.push('<pre class="kb-pre"><code>'); inCode = true; }
      else { out.push('</code></pre>'); inCode = false; }
      continue;
    }
    if (inCode) { out.push(`${esc(line)}\n`); continue; }
    if (!line.trim()) {
      if (inList) { out.push('</ul>'); inList = false; }
      continue;
    }
    const hm = /^(#{1,3})\s+(.+)$/.exec(line);
    if (hm) {
      if (inList) { out.push('</ul>'); inList = false; }
      if (hm[1].length === 1 && skipTitle && hm[2].trim() === skipTitle.trim()) continue;
      const lvl = hm[1].length + 1;
      out.push(`<h${lvl} class="kb-h${hm[1].length}">${inline(hm[2])}</h${lvl}>`);
      continue;
    }
    const lm = /^(?:[-*•]|\d+\.)\s+(.+)$/.exec(line);
    if (lm) {
      if (!inList) { out.push('<ul class="kb-ul">'); inList = true; }
      out.push(`<li>${inline(lm[1])}</li>`);
      continue;
    }
    if (inList) { out.push('</ul>'); inList = false; }
    out.push(`<p class="kb-p">${inline(line)}</p>`);
  }
  if (inList) out.push('</ul>');
  if (inCode) out.push('</code></pre>');
  return out.join('');
}

function demoFilter(q, cat, tag) {
  const ql = q.trim().toLowerCase();
  return DEMO_PAGES.filter((p) => {
    if (cat !== 'all' && p.category !== cat) return false;
    if (tag && !(p.tags || []).includes(tag)) return false;
    if (!ql) return true;
    return `${p.title} ${p.snippet} ${(p.tags || []).join(' ')} ${p.content}`.toLowerCase().includes(ql);
  });
}

async function fetchKbList() {
  const kb = kbState();
  const seq = ++kb.listSeq;
  kb.loading = true;
  kb.loaded = true;
  if (state.view === 'kb') paintKb();
  try {
    const r = await call('kb_search', {
      query: kb.q || undefined,
      category: kb.cat === 'all' ? undefined : kb.cat,
      tag: kb.tag || undefined,
      limit: 40,
    });
    if (seq !== kb.listSeq) return;
    kb.fallback = false;
    kb.items = r.results || r.items || [];
    kb.total = r.total ?? kb.items.length;
    if (r.root) kb.rootPath = r.root;
    if (!kb.selectedPath && kb.items.length) {
      kb.selectedPath = kb.items[0].path;
      fetchKbDoc(kb.selectedPath);
    }
  } catch {
    if (seq !== kb.listSeq) return;
    kb.fallback = true;
    kb.items = demoFilter(kb.q, kb.cat, kb.tag);
    kb.total = kb.items.length;
    if (!kb.selectedPath && kb.items.length) {
      kb.selectedPath = kb.items[0].path;
      kb.doc = kb.items[0];
    } else if (kb.selectedPath) {
      kb.doc = DEMO_PAGES.find((x) => x.path === kb.selectedPath) || kb.items[0] || null;
    }
  } finally {
    if (seq === kb.listSeq) {
      kb.loading = false;
      if (state.view === 'kb') paintKb();
    }
  }
}

async function fetchKbDoc(docPath) {
  const kb = kbState();
  const seq = ++kb.docSeq;
  kb.selectedPath = docPath;
  if (kb.fallback) {
    kb.doc = DEMO_PAGES.find((x) => x.path === docPath || x.title === docPath) || null;
    if (state.view === 'kb') paintKb();
    return;
  }
  kb.reading = true;
  if (state.view === 'kb') paintKb();
  try {
    const r = await call('kb_read', { path: docPath });
    if (seq !== kb.docSeq) return;
    kb.doc = r.page || r;
  } catch (e) {
    if (seq !== kb.docSeq) return;
    toast(`读取知识页失败：${e?.message || e}`, 3600);
  } finally {
    if (seq === kb.docSeq) {
      kb.reading = false;
      if (state.view === 'kb') paintKb();
    }
  }
}

let searchTimer = 0;

function paintKb() {
  const kb = kbState();
  const allTags = [...new Set(kb.items.flatMap((x) => x.tags || []))].slice(0, 12);
  const catTabs = KB_CATS.map(([k, label]) =>
    `<button class="wb-tab${kb.cat === k ? ' on' : ''}" data-act="kb-cat" data-v="${k}">${esc(label)}</button>`).join('');
  const tagChips = allTags.length
    ? `<div class="kb-tags">${kb.tag ? `<button class="wb-pill on" data-act="kb-tag" data-v="">#${esc(kb.tag)} ×</button>` : ''}${allTags.filter((t) => t !== kb.tag).map((t) => `<button class="wb-pill" data-act="kb-tag" data-v="${esc(t)}">#${esc(t)}</button>`).join('')}</div>`
    : '';
  const listHtml = kb.loading
    ? '<div class="wb-empty">正在检索知识库…</div>'
    : !kb.items.length
      ? '<div class="wb-empty">没有匹配的知识条目</div>'
      : kb.items.map((it) => `
          <button class="kb-row${it.path === kb.selectedPath ? ' on' : ''}" data-act="kb-pick" data-path="${esc(it.path)}">
            <div class="kb-row-top">
              <span class="kb-row-title">${esc(it.title || it.path)}</span>
              <span class="wb-tag">${esc(it.category || 'wiki')}</span>
            </div>
            ${it.snippet ? `<div class="kb-row-snip">${esc(it.snippet)}</div>` : ''}
            <div class="kb-row-meta">
              ${(it.tags || []).slice(0, 3).map((t) => `<span>#${esc(t)}</span>`).join('')}
              ${it.updated ? `<span class="kb-row-date">${esc(it.updated)}</span>` : ''}
            </div>
          </button>`).join('');

  const doc = kb.doc;
  const readerHtml = kb.reading
    ? '<div class="wb-empty">正在读取页面…</div>'
    : !doc
      ? '<div class="wb-empty">在左侧选择一篇知识条目查看正文与双链</div>'
      : `
        <div class="kb-doc-head">
          <div class="kb-doc-title-wrap">
            <h2 class="kb-doc-title">${esc(doc.title || doc.path)}</h2>
            <div class="kb-doc-sub">
              <span class="wb-tag">${esc(doc.category || 'wiki')}</span>
              <span class="mono muted">${esc(doc.path || '')}</span>
              ${doc.updated ? `<span class="muted tabular">更新 ${esc(doc.updated)}</span>` : ''}
            </div>
          </div>
          <div class="kb-doc-acts">
            <button class="btn xs primary" data-act="kb-cite">插入会话引用</button>
          </div>
        </div>
        <div class="kb-doc-body">${renderMarkdown(doc.content || doc.body || doc.snippet || '', doc.title || '')}</div>
        ${(doc.outlinks?.length || doc.backlinks?.length) ? `
          <div class="kb-links">
            ${doc.outlinks?.length ? `<div class="kb-link-grp"><span class="eyebrow">出链</span><div>${doc.outlinks.map((l) => `<button class="kb-wikilink" data-act="kb-wiki" data-target="${esc(l)}">[[${esc(l)}]]</button>`).join('')}</div></div>` : ''}
            ${doc.backlinks?.length ? `<div class="kb-link-grp"><span class="eyebrow">反链</span><div>${doc.backlinks.map((l) => `<button class="kb-wikilink" data-act="kb-wiki" data-target="${esc(l)}">[[${esc(l)}]]</button>`).join('')}</div></div>` : ''}
          </div>` : ''}`;

  const changed = setHtml($('view'), `
    <div class="wb-page kb-page">
      <div class="wb-toolbar">
        <div class="wb-search">
          ${ICON.search}
          <input id="kb-q" placeholder="检索本地知识库标题、正文、标签或 [[双链]]…" value="${esc(kb.q)}" autocomplete="off" />
        </div>
        <div class="wb-toolbar-acts">
          ${kb.fallback ? '<span class="wb-status warn">预览示例（后端 kb_search 待接入）</span>' : `<span class="wb-status ok tabular">${kb.total} 篇已索引</span>`}
          <button class="btn xs outline" data-act="kb-capture">＋ 沉淀笔记</button>
          <button class="btn xs ghost" data-act="kb-reindex">${ICON.refresh}重建索引</button>
        </div>
      </div>
      <div class="wb-subbar">
        <div class="wb-tabs">${catTabs}</div>
        ${tagChips}
      </div>
      <div class="kb-split">
        <div class="kb-list">${listHtml}</div>
        <div class="kb-reader">${readerHtml}</div>
      </div>
    </div>`);
  if (changed) {
    const qEl = $('kb-q');
    if (qEl) {
      qEl.addEventListener('input', (e) => {
        kb.q = e.target.value;
        clearTimeout(searchTimer);
        searchTimer = setTimeout(() => fetchKbList(), 180);
      });
    }
  }
}

export function renderKbView() {
  const kb = kbState();
  paintKb();
  if (!kb.loaded) fetchKbList();
}

function openCaptureModal() {
  openModal(`
    ${modalHead('沉淀笔记到本地知识库')}
    <div class="modal-body">
      <div class="form">
        <div class="full"><label>标题<span class="req">*</span></label><input id="kbc-title" placeholder="如：担保人追偿权诉讼时效起算规则" /></div>
        <div><label>写入目录</label>
          <select id="kbc-cat"><option value="topics">wiki/topics（专题）</option><option value="sources">wiki/sources（来源摘要）</option><option value="entities">wiki/entities（主体/法院口径）</option><option value="comparisons">wiki/comparisons（对比）</option></select>
        </div>
        <div><label>标签（逗号分隔）</label><input id="kbc-tags" placeholder="担保, 时效, 实务要点" /></div>
        <div class="full"><label>正文（Markdown，支持 [[双链]]）<span class="req">*</span></label><textarea id="kbc-body" rows="7" placeholder="记录核心裁判规则、法条依据与办案提示…"></textarea></div>
      </div>
      <div class="note" style="margin-top:8px">将按 .wiki-schema.md 写入 wiki/ 并追加 index.md 与 log.md，绝不修改 raw/ 目录。</div>
    </div>
    <div class="modal-foot">
      <button class="btn primary" data-act="kb-capture-save">写入知识库</button>
      <button class="btn ghost" data-act="modal-close">取消</button>
    </div>`, { width: 640 });
}

on({
  'kb-cat': (el) => { kbState().cat = el.dataset.v; fetchKbList(); },
  'kb-tag': (el) => { kbState().tag = el.dataset.v; fetchKbList(); },
  'kb-pick': (el) => fetchKbDoc(el.dataset.path),
  'kb-wiki': (el) => {
    const target = el.dataset.target;
    const kb = kbState();
    const hit = kb.items.find((x) => x.title === target || x.path?.includes(target));
    if (hit) return fetchKbDoc(hit.path);
    kb.q = target;
    kb.cat = 'all';
    fetchKbList();
  },
  'kb-cite': () => {
    const doc = kbState().doc;
    if (!doc) return;
    const snippet = (doc.snippet || doc.content || '').replace(/\s+/g, ' ').slice(0, 220);
    askAI(`请参考本地知识库词条「${doc.title}」（路径：${doc.path}）：\n${snippet}`);
  },
  'kb-reindex': (el) => withBtn(el, async () => {
    try {
      const r = await call('kb_index', {});
      toast(`索引已更新（共 ${r.indexed ?? r.total ?? 0} 篇）`);
      await fetchKbList();
    } catch {
      toast('后端 kb_index 尚未接入，当前显示预览示例', 3000);
    }
  }),
  'kb-capture': () => openCaptureModal(),
  'kb-capture-save': (el) => withBtn(el, async () => {
    const title = ($('kbc-title')?.value || '').trim();
    const content = ($('kbc-body')?.value || '').trim();
    const category = $('kbc-cat')?.value || 'topics';
    const tags = ($('kbc-tags')?.value || '').split(/[,，、]+/).map((s) => s.trim()).filter(Boolean);
    if (!title || !content) return toast('请填写标题和正文');
    try {
      await call('kb_capture', { title, content, category, tags });
      closeModal();
      toast(`已写入知识库：${title}`);
      await fetchKbList();
    } catch (e) {
      toast(`写入暂不可用（后端 kb_capture 待接入）：${e?.message || ''}`, 4000);
    }
  }),
});
