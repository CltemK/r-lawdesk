// 谈案快线清单加载器（WP-10）。
// 读取 r-lawdesk/assets/checklists/*.md，解析 YAML frontmatter 与分节内容，
// 供看板快线面板与 MCP 工具检索调用。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_CHECKLISTS_DIR = path.resolve(__dirname, '../../assets/checklists');

/** 轻量解析 Markdown 顶部 YAML frontmatter（零外部依赖）。 */
function parseFrontmatter(raw) {
  const text = String(raw || '').replace(/\r\n/g, '\n');
  if (!text.startsWith('---\n')) {
    return { meta: {}, body: text };
  }
  const end = text.indexOf('\n---\n', 4);
  if (end === -1) {
    return { meta: {}, body: text };
  }
  const fmBlock = text.slice(4, end);
  const body = text.slice(end + 5).trim();
  const meta = {};

  for (const line of fmBlock.split('\n')) {
    const m = /^([a-zA-Z0-9_-]+)\s*:\s*(.*)$/.exec(line.trim());
    if (!m) continue;
    const key = m[1].trim();
    const val = m[2].trim();
    if (val.startsWith('[') && val.endsWith(']')) {
      meta[key] = val
        .slice(1, -1)
        .split(/[,，]/)
        .map((s) => s.trim().replace(/^["']|["']$/g, ''))
        .filter(Boolean);
    } else {
      meta[key] = val.replace(/^["']|["']$/g, '');
    }
  }
  return { meta, body };
}

/** 按二级标题（## ）拆分清单各板块。 */
function parseSections(body) {
  const sections = [];
  const matches = [...String(body || '').matchAll(/^##\s+(.+)$/gm)];
  for (let i = 0; i < matches.length; i++) {
    const heading = matches[i][1].trim();
    const start = matches[i].index + matches[i][0].length;
    const end = i + 1 < matches.length ? matches[i + 1].index : body.length;
    const content = body.slice(start, end).trim();
    const items = content
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => /^[-*]\s+/.test(l) || /^\d+\.\s+/.test(l))
      .map((l) => l.replace(/^(?:[-*]|\d+\.)\s+/, '').trim());
    sections.push({ heading, content, items });
  }
  return sections;
}

function loadOneFile(filePath) {
  const raw = fs.readFileSync(filePath, 'utf8');
  const { meta, body } = parseFrontmatter(raw);
  const baseName = path.basename(filePath, '.md');
  const h1Match = /^#\s+(.+)$/m.exec(body);
  const title = meta.title || (h1Match ? h1Match[1].trim() : baseName);
  const id = meta.id || baseName;
  const sections = parseSections(body);

  return {
    id,
    title,
    file: path.basename(filePath),
    path: filePath,
    category: meta.category || '民商事',
    tags: Array.isArray(meta.tags) ? meta.tags : [],
    updated: meta.updated || '',
    sections,
    markdown: body,
  };
}

/**
 * 列出所有可用的谈案快线清单（返回摘要元数据，可选按分类或关键词筛选）。
 */
export function listChecklists({ dir = DEFAULT_CHECKLISTS_DIR, category = '', keyword = '' } = {}) {
  if (!fs.existsSync(dir)) return [];
  const files = fs.readdirSync(dir)
    .filter((f) => f.toLowerCase().endsWith('.md') && !f.startsWith('_'))
    .sort((a, b) => a.localeCompare(b, 'zh'));

  let list = files.map((f) => {
    const doc = loadOneFile(path.join(dir, f));
    return {
      id: doc.id,
      title: doc.title,
      file: doc.file,
      category: doc.category,
      tags: doc.tags,
      updated: doc.updated,
      section_headings: doc.sections.map((s) => s.heading),
    };
  });

  if (category) {
    list = list.filter((c) => c.category.includes(category));
  }
  if (keyword) {
    const kw = String(keyword).trim().toLowerCase();
    list = list.filter((c) =>
      `${c.id} ${c.title} ${c.category} ${c.tags.join(' ')}`.toLowerCase().includes(kw),
    );
  }
  return list;
}

/**
 * 按 id、标题或文件名读取完整谈案清单。
 */
export function getChecklist(idOrTitle, { dir = DEFAULT_CHECKLISTS_DIR } = {}) {
  if (!idOrTitle || !fs.existsSync(dir)) return null;
  const target = String(idOrTitle).trim().toLowerCase().replace(/\.md$/, '');
  const files = fs.readdirSync(dir).filter((f) => f.toLowerCase().endsWith('.md') && !f.startsWith('_'));

  for (const f of files) {
    const doc = loadOneFile(path.join(dir, f));
    const base = path.basename(f, '.md').toLowerCase();
    if (
      doc.id.toLowerCase() === target
      || doc.title.toLowerCase() === target
      || base === target
      || doc.title.toLowerCase().includes(target)
    ) {
      return doc;
    }
  }
  return null;
}

/**
 * 全文搜索谈案清单（标题、标签与条款正文），返回命中的清单及片段。
 */
export function searchChecklists(query, { dir = DEFAULT_CHECKLISTS_DIR } = {}) {
  const q = String(query || '').trim().toLowerCase();
  if (!q || !fs.existsSync(dir)) return [];

  const files = fs.readdirSync(dir).filter((f) => f.toLowerCase().endsWith('.md') && !f.startsWith('_'));
  const results = [];

  for (const f of files) {
    const doc = loadOneFile(path.join(dir, f));
    const haystack = `${doc.title}\n${doc.tags.join(' ')}\n${doc.markdown}`.toLowerCase();
    if (!haystack.includes(q)) continue;

    const matchedLines = doc.markdown
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l && l.toLowerCase().includes(q))
      .slice(0, 5);

    results.push({
      id: doc.id,
      title: doc.title,
      category: doc.category,
      tags: doc.tags,
      snippets: matchedLines,
    });
  }
  return results;
}
