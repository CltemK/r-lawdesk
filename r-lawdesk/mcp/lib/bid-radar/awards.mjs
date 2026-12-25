// 招投标雷达：中标/成交结果公告回连（award_match）。

import { parseBudget } from './filter.mjs';
import { normalizeProjectCode, titleSimilarity } from './fold.mjs';

/**
 * 从中标公告文本中尝试抽取中标单位（律所/供应商）和中标金额。
 */
export function extractWinnerInfo(text) {
  const s = String(text || '');
  const winnerMatch = /(?:中标(?:人|单位|供应商)|成交供应商|第一中标候选人)[：:\s]*([^\n，,。；;]{2,40})/.exec(s);
  const amountMatch = /(?:中标金额|成交金额|中标价|报价)[：:\s]*([0-9,，.]+(?:亿|万|千)?元?)/.exec(s);
  const winner = winnerMatch ? winnerMatch[1].trim() : '';
  const winAmountText = amountMatch ? amountMatch[1].trim() : '';
  const winAmount = winAmountText ? parseBudget(winAmountText) : null;
  return { winner, win_amount: winAmount, win_amount_text: winAmountText };
}

/**
 * 将中标/结果公告匹配回已追踪的招标公告。
 * 匹配策略：
 *   1. 规范化项目编号完全一致 → 置信度 0.98
 *   2. 规范化标题相似度 >= similarityThreshold（采购人一致时加权） → 置信度 0.65–0.95
 */
export function matchAwards(awards, notices, { similarityThreshold = 0.65 } = {}) {
  const noticeIndex = (notices || []).map((n) => ({
    notice: n,
    code: normalizeProjectCode(n.project_code),
    purchaser: String(n.purchaser || '').trim(),
  }));

  const matched = [];
  const unmatched = [];

  for (const rawAward of awards || []) {
    const extracted = extractWinnerInfo(`${rawAward.title || ''} ${rawAward.summary || ''}`);
    const award = {
      ...rawAward,
      winner: rawAward.winner || extracted.winner,
      win_amount: rawAward.win_amount ?? parseBudget(rawAward.win_amount_text) ?? extracted.win_amount,
      win_amount_text: rawAward.win_amount_text || extracted.win_amount_text,
    };

    const awardCode = normalizeProjectCode(award.project_code);
    let best = null;

    // 1. 优先项目编号匹配
    if (awardCode && awardCode.length >= 4) {
      const codeHit = noticeIndex.find((x) => x.code && x.code === awardCode);
      if (codeHit) {
        best = {
          notice_id: codeHit.notice.id,
          confidence: 0.98,
          reason: 'project_code',
        };
      }
    }

    // 2. 标题相似度 + 采购人匹配
    if (!best) {
      let bestScore = 0;
      for (const cand of noticeIndex) {
        const sim = titleSimilarity(award.title, cand.notice.title);
        if (sim < similarityThreshold) continue;
        const purchaserSame = Boolean(
          award.purchaser && cand.purchaser && (
            award.purchaser.includes(cand.purchaser) || cand.purchaser.includes(award.purchaser)
          ),
        );
        const conf = Math.min(0.95, Math.round((sim + (purchaserSame ? 0.1 : 0)) * 100) / 100);
        if (conf > bestScore) {
          bestScore = conf;
          best = {
            notice_id: cand.notice.id,
            confidence: conf,
            reason: purchaserSame ? 'purchaser+title' : 'title_similarity',
          };
        }
      }
    }

    if (best) {
      matched.push({
        award: {
          ...award,
          matched_notice_id: best.notice_id,
          match_confidence: best.confidence,
          match_reason: best.reason,
        },
        ...best,
      });
    } else {
      unmatched.push(award);
    }
  }

  return { matched, unmatched };
}
