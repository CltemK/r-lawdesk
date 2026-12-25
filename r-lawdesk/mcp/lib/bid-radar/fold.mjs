// 招投标雷达：跨源去重折叠（按项目编号或规范化标题相似度合并同一标讯）。

import crypto from 'node:crypto';

const NOISE_SUFFIXES = [
  '公开招标公告', '竞争性磋商公告', '竞争性谈判公告', '单一来源采购公示',
  '单一来源公告', '询价采购公告', '询价公告', '比选公告', '遴选公告',
  '采购公告', '招标公告', '更正公告', '变更公告', '澄清公告', '补充公告',
  '二次公告', '重新招标公告', '中标结果公告', '中标公告', '成交结果公告',
  '成交公告', '结果公告', '入围结果公告', '采购项目', '招标项目', '项目',
];

/**
 * 规范化标讯标题：去除括号前缀/标签、常见公告后缀、标点与空白。
 */
export function normalizeTitle(title) {
  let s = String(title || '').trim().toLowerCase();
  // 去掉括号标签，如【湖北】、[公开招标]、（二次）
  s = s.replace(/[【\[（(][^】\]）)]{1,18}[】\]）)]/g, '');
  // 去掉常见公告类型后缀
  for (const suf of NOISE_SUFFIXES) {
    if (s.endsWith(suf)) {
      s = s.slice(0, -suf.length);
    }
  }
  // 仅保留中文、字母、数字
  s = s.replace(/[^a-z0-9\u4e00-\u9fff]+/g, '');
  return s;
}

/**
 * 规范化项目编号（去空格与常见分隔符、大写）。
 */
export function normalizeProjectCode(code) {
  return String(code || '')
    .trim()
    .toUpperCase()
    .replace(/[\s\-_—–/\\()（）【】[\]]+/g, '');
}

function bigrams(str) {
  const s = String(str || '');
  if (s.length < 2) return new Set(s ? [s] : []);
  const set = new Set();
  for (let i = 0; i < s.length - 1; i++) {
    set.add(s.slice(i, i + 2));
  }
  return set;
}

/**
 * 基于字符二元组（2-gram）的 Dice 相似度，对中文标题去重效果稳定。
 */
export function titleSimilarity(titleA, titleB) {
  const a = normalizeTitle(titleA);
  const b = normalizeTitle(titleB);
  if (!a || !b) return 0;
  if (a === b) return 1;
  const setA = bigrams(a);
  const setB = bigrams(b);
  let overlap = 0;
  for (const gram of setA) {
    if (setB.has(gram)) overlap++;
  }
  return (2 * overlap) / (setA.size + setB.size);
}

/** 评估单条标讯的信息完整度，用于决定同组内哪一条作为主展示记录。 */
function completenessScore(n) {
  let s = Number(n.score || 0);
  if (n.project_code) s += 15;
  if (n.budget !== null && n.budget !== undefined) s += 12;
  if (n.deadline) s += 10;
  if (n.purchaser) s += 8;
  if (n.url) s += 6;
  if (n.summary && n.summary.length > 20) s += 5;
  return s;
}

function makeGroupId(seed) {
  return `fg-${crypto.createHash('sha1').update(String(seed)).digest('hex').slice(0, 10)}`;
}

/**
 * 对多源标讯列表执行跨源折叠去重。
 * 返回：{ notices: 全部带 fold_group_id / is_primary 的列表, groups: 分组摘要 }
 */
export function foldNotices(notices, { similarityThreshold = 0.72 } = {}) {
  const prepared = (notices || []).map((n) => ({
    ...n,
    normalized_title: n.normalized_title || normalizeTitle(n.title),
    _normCode: normalizeProjectCode(n.project_code),
  }));

  const groups = [];

  for (const item of prepared) {
    let targetGroup = null;

    // 1. 优先按项目编号精确匹配
    if (item._normCode && item._normCode.length >= 4) {
      targetGroup = groups.find((g) => g.code && g.code === item._normCode);
    }

    // 2. 其次按规范化标题相似度匹配
    if (!targetGroup && item.normalized_title) {
      let bestSim = 0;
      for (const g of groups) {
        const sim = titleSimilarity(item.normalized_title, g.normTitle);
        if (sim >= similarityThreshold && sim > bestSim) {
          // 若双方都有项目编号且明确不同，避免误折
          if (item._normCode && g.code && item._normCode !== g.code) continue;
          bestSim = sim;
          targetGroup = g;
        }
      }
    }

    if (targetGroup) {
      targetGroup.items.push(item);
      if (!targetGroup.code && item._normCode) targetGroup.code = item._normCode;
    } else {
      groups.push({
        code: item._normCode || '',
        normTitle: item.normalized_title,
        items: [item],
      });
    }
  }

  const output = [];
  const groupSummaries = [];

  for (const g of groups) {
    // 信息最完整、得分最高者为主记录
    g.items.sort((a, b) => completenessScore(b) - completenessScore(a));
    const primary = g.items[0];
    const groupId = makeGroupId(g.code || primary.normalized_title || primary.title || primary.source_id);

    for (let i = 0; i < g.items.length; i++) {
      const { _normCode, ...clean } = g.items[i];
      output.push({
        ...clean,
        fold_group_id: groupId,
        is_primary: i === 0,
      });
    }

    groupSummaries.push({
      fold_group_id: groupId,
      primary_title: primary.title,
      project_code: g.code,
      count: g.items.length,
      sources: [...new Set(g.items.map((x) => x.source))],
    });
  }

  return { notices: output, groups: groupSummaries };
}
