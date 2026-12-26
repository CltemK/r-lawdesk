// r-lawdesk · WP-01 合同确定性硬核验（Host Check）
// 纯 Node 24 标准库实现，零外部依赖。支持纯文本与 .docx（内存解包 XML，不落临时文件）。
// 校验 6 大确定性维度：
//   (a) 金额提取与汇总核对（amount_sum）
//   (b) 人民币大写与小写一致性（rmb_case）
//   (c) 付款/股权/分配比例加总 == 100%（ratio_sum）
//   (d) 条款号连续性与交叉引用核对（clause_numbering / cross_reference）
//   (e) 正文提及附件与附件清单一致性（attachment_mismatch）
//   (f) 表格小计/合计与行内单价×数量验算（table_total）

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

import { listEntries } from './zip.mjs';

const EPS = 0.015; // 金额/比例浮点容差（允许分位舍入误差）

// ------------------------------------------------------------------ XML / DOCX 内存解包

function decodeXmlEntities(s) {
  return String(s || '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)));
}

function readZipEntryBuffer(zipBuf, entry) {
  const lo = entry.localOff;
  if (lo < 0 || lo + 30 > zipBuf.length || zipBuf.readUInt32LE(lo) !== 0x04034b50) {
    throw new Error(`docx 本地头损坏: ${entry.name}`);
  }
  const start = lo + 30 + zipBuf.readUInt16LE(lo + 26) + zipBuf.readUInt16LE(lo + 28);
  if (start < 0 || start + entry.compSize > zipBuf.length) {
    throw new Error(`docx 压缩数据越界损坏: ${entry.name}`);
  }
  const raw = zipBuf.subarray(start, start + entry.compSize);
  if (entry.method === 0) return raw;
  if (entry.method === 8) return zlib.inflateRawSync(raw, { maxOutputLength: Math.min(64 * 1024 * 1024, Math.max(entry.size, 1024 * 1024)) });
  throw new Error(`不支持的 zip 压缩方式 ${entry.method}`);
}

function extractParagraphText(pXml) {
  // 保留 <w:tab/> 为 \t，<w:br/> 为 \n，拼接所有 <w:t>
  const cleaned = pXml
    .replace(/<w:tab\b[^>]*\/>/g, '\t')
    .replace(/<w:br\b[^>]*\/>/g, '\n');
  const parts = [];
  const re = /<w:t\b[^>]*>([\s\S]*?)<\/w:t>/g;
  let m;
  while ((m = re.exec(cleaned)) !== null) {
    parts.push(decodeXmlEntities(m[1]));
  }
  return parts.join('');
}

function extractTablesFromWordXml(xml) {
  const tables = [];
  const tblRe = /<w:tbl\b[^>]*>([\s\S]*?)<\/w:tbl>/g;
  let tm;
  while ((tm = tblRe.exec(xml)) !== null) {
    const rows = [];
    const trRe = /<w:tr\b[^>]*>([\s\S]*?)<\/w:tr>/g;
    let rm;
    while ((rm = trRe.exec(tm[1])) !== null) {
      const cells = [];
      const tcRe = /<w:tc\b[^>]*>([\s\S]*?)<\/w:tc>/g;
      let cm;
      while ((cm = tcRe.exec(rm[1])) !== null) {
        const pTexts = [];
        const pRe = /<w:p\b[^>]*>([\s\S]*?)<\/w:p>/g;
        let pm;
        while ((pm = pRe.exec(cm[1])) !== null) {
          const t = extractParagraphText(pm[1]).trim();
          if (t) pTexts.push(t);
        }
        cells.push(pTexts.join(' ').trim());
      }
      if (cells.length) rows.push(cells);
    }
    if (rows.length) tables.push(rows);
  }
  return tables;
}

/**
 * 内存解析 .docx 文件，返回纯文本与结构化表格数组。
 * @param {string} filePath
 * @returns {{ text: string, tables: string[][][] }}
 */
export function extractDocxContent(filePath) {
  const buf = fs.readFileSync(filePath);
  const entries = listEntries(buf);
  const docEntry = entries.find((e) => e.name.replace(/\\/g, '/') === 'word/document.xml');
  if (!docEntry) {
    throw new Error('无效的 .docx 文件：缺少 word/document.xml');
  }
  const xml = readZipEntryBuffer(buf, docEntry).toString('utf8');
  const tables = extractTablesFromWordXml(xml);

  // 按文档顺序提取段落文本（表格内的段落也输出为制表符分隔行，便于全文检索）
  const lines = [];
  const tokenRe = /<w:tbl\b[^>]*>[\s\S]*?<\/w:tbl>|<w:p\b[^>]*>[\s\S]*?<\/w:p>/g;
  let m;
  while ((m = tokenRe.exec(xml)) !== null) {
    const chunk = m[0];
    if (chunk.startsWith('<w:tbl')) {
      const subTables = extractTablesFromWordXml(chunk);
      for (const tbl of subTables) {
        for (const row of tbl) {
          lines.push(row.join('\t'));
        }
      }
    } else {
      const t = extractParagraphText(chunk);
      lines.push(t);
    }
  }
  return { text: lines.join('\n'), tables };
}

// ------------------------------------------------------------------ 文本表格解析

function extractMarkdownTables(text) {
  const lines = text.split(/\r?\n/);
  const tables = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i].trim();
    if (line.includes('|') && (line.startsWith('|') || line.split('|').length >= 3)) {
      const block = [];
      while (i < lines.length && lines[i].trim().includes('|')) {
        const raw = lines[i].trim();
        // 跳过 Markdown 分隔线 |---|---|
        if (!/^\|?[\s:|-]+\|?$/.test(raw)) {
          const cells = raw
            .replace(/^\|/, '')
            .replace(/\|$/, '')
            .split('|')
            .map((c) => c.trim());
          if (cells.length >= 2) block.push(cells);
        }
        i++;
      }
      if (block.length >= 2) tables.push(block);
    } else {
      i++;
    }
  }
  return tables;
}

// ------------------------------------------------------------------ 中文数字 / 人民币大写解析

const CN_UPPER_DIGITS = {
  零: 0, 〇: 0,
  壹: 1, 贰: 2, 叁: 3, 肆: 4, 伍: 5, 陆: 6, 柒: 7, 捌: 8, 玖: 9,
};
const CN_LOWER_DIGITS = {
  零: 0, 〇: 0,
  一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9,
};
const CN_SMALL_UNITS = { 拾: 10, 佰: 100, 仟: 1000, 十: 10, 百: 100, 千: 1000 };
const CN_BIG_UNITS = { 万: 1e4, 萬: 1e4, 亿: 1e8, 億: 1e8 };

/**
 * 解析中文条款编号数字（如 "一" -> 1, "十二" -> 12, "二十三" -> 23, "一百零五" -> 105）。
 */
export function chineseIntToNumber(raw) {
  const s = String(raw || '').trim();
  if (!s) return NaN;
  if (/^\d+$/.test(s)) return parseInt(s, 10);
  let total = 0;
  let current = 0;
  let seenAny = false;
  for (const ch of s) {
    if (ch in CN_LOWER_DIGITS) {
      current = CN_LOWER_DIGITS[ch];
      seenAny = true;
    } else if (ch in CN_UPPER_DIGITS) {
      current = CN_UPPER_DIGITS[ch];
      seenAny = true;
    } else if (ch in CN_SMALL_UNITS) {
      const u = CN_SMALL_UNITS[ch];
      total += (current === 0 && !seenAny ? 1 : current === 0 && u === 10 ? 1 : current) * u;
      current = 0;
      seenAny = true;
    } else {
      return NaN;
    }
  }
  return seenAny ? total + current : NaN;
}

/**
 * 解析人民币大写金额（如 "壹拾贰万叁仟肆佰伍拾陆元柒角捌分" -> 123456.78）。
 * 返回 { value: number, hasNonStandardChar: boolean } 或 null（非合法大写金额）。
 */
export function chineseAmountToNumber(raw) {
  let s = String(raw || '')
    .trim()
    .replace(/^人民币/u, '')
    .replace(/[整正]$/u, '')
    .replace(/\s+/g, '');
  if (!s) return null;

  // 检查是否包含小写汉字数字（合规提示用）
  const hasNonStandardChar = /[一二三四五六七八九十百千]/.test(s);

  // 拆分整数部分（元/圆前）与角分部分
  let intPart = s;
  let fracPart = '';
  const yuanIdx = s.search(/[元圆]/);
  if (yuanIdx !== -1) {
    intPart = s.slice(0, yuanIdx);
    fracPart = s.slice(yuanIdx + 1);
  } else if (/[角分]/.test(s)) {
    intPart = '';
    fracPart = s;
  }

  // 解析整数部分（支持 亿 / 万 两级大单位）
  let total = 0;
  let section = 0;
  let num = 0;
  let hasDigit = false;
  let prevWasBigUnit = false;

  for (const ch of intPart) {
    if (ch in CN_UPPER_DIGITS || ch in CN_LOWER_DIGITS) {
      num = ch in CN_UPPER_DIGITS ? CN_UPPER_DIGITS[ch] : CN_LOWER_DIGITS[ch];
      hasDigit = true;
      prevWasBigUnit = false;
    } else if (ch in CN_SMALL_UNITS) {
      const unit = CN_SMALL_UNITS[ch];
      // 处理 "拾万元"（隐含 1）
      const factor = !hasDigit && unit === 10 ? 1 : num;
      section += factor * unit;
      num = 0;
      hasDigit = false;
      prevWasBigUnit = false;
    } else if (ch in CN_BIG_UNITS) {
      const big = CN_BIG_UNITS[ch];
      section += num;
      if (section === 0 && !prevWasBigUnit) section = 1;
      if (big === 1e8) {
        total = (total + section) * big;
      } else {
        total += section * big;
      }
      section = 0;
      num = 0;
      hasDigit = false;
      prevWasBigUnit = true;
    } else {
      return null;
    }
  }
  total += section + num;

  // 解析角、分、厘
  let frac = 0;
  if (fracPart) {
    const cleanedFrac = fracPart.replace(/[零〇]/g, '');
    let d = null;
    for (const ch of cleanedFrac) {
      if (ch in CN_UPPER_DIGITS || ch in CN_LOWER_DIGITS) {
        d = ch in CN_UPPER_DIGITS ? CN_UPPER_DIGITS[ch] : CN_LOWER_DIGITS[ch];
      } else if (ch === '角' && d !== null) {
        frac += d * 0.1;
        d = null;
      } else if (ch === '分' && d !== null) {
        frac += d * 0.01;
        d = null;
      } else if (ch === '厘' && d !== null) {
        frac += d * 0.001;
        d = null;
      } else if (ch === '整' || ch === '正') {
        continue;
      } else {
        return null;
      }
    }
  }

  const value = Math.round((total + frac) * 1000) / 1000;
  if (!Number.isFinite(value)) return null;
  return { value, hasNonStandardChar };
}

function parseNumericAmount(numStr, unit = '元') {
  const n = parseFloat(String(numStr).replace(/,/g, ''));
  if (!Number.isFinite(n)) return NaN;
  if (unit === '万元' || unit === '万') return Math.round(n * 1e4 * 100) / 100;
  if (unit === '亿元' || unit === '亿') return Math.round(n * 1e8 * 100) / 100;
  return Math.round(n * 100) / 100;
}

function formatMoney(v) {
  return Number(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function getLineNumber(text, index) {
  let line = 1;
  for (let i = 0; i < index && i < text.length; i++) {
    if (text.charCodeAt(i) === 10) line++;
  }
  return line;
}

function getExcerpt(text, index, len = 60) {
  const start = Math.max(0, index - 20);
  const end = Math.min(text.length, index + len);
  return text.slice(start, end).replace(/\s+/g, ' ').trim();
}

// ------------------------------------------------------------------ (b) 人民币大小写核对

function checkRmbCase(text, issues) {
  let checked = 0;
  const cnCharClass = '[零〇壹贰叁肆伍陆柒捌玖拾佰仟万萬亿億一二三四五六七八九十百千元圆角分整正]';

  // 模式1：小写在前，大写在括号内：如 100,000.00元（大写：人民币壹拾万元整） 或 人民币50万元（伍拾万元整）
  const reNumThenCn = new RegExp(
    `(?:人民币|RMB|￥|¥)?\\s*(\\d{1,3}(?:,\\d{3})*(?:\\.\\d{1,4})?|\\d+(?:\\.\\d{1,4})?)\\s*(亿元|万元|元)\\s*[（(]\\s*(?:大写[：:]?\\s*)?(?:人民币\\s*)?(${cnCharClass}{2,})\\s*[）)]`,
    'g',
  );
  let m;
  while ((m = reNumThenCn.exec(text)) !== null) {
    const numVal = parseNumericAmount(m[1], m[2]);
    const cnRes = chineseAmountToNumber(m[3]);
    if (!Number.isFinite(numVal) || !cnRes) continue;
    checked++;
    const line = getLineNumber(text, m.index);
    if (Math.abs(numVal - cnRes.value) > EPS) {
      issues.push({
        code: 'RMB_CASE_MISMATCH',
        category: 'rmb_case',
        severity: 'error',
        message: `人民币大小写不一致：小写为 ${formatMoney(numVal)} 元，大写「${m[3]}」解析为 ${formatMoney(cnRes.value)} 元`,
        location: `第 ${line} 行`,
        excerpt: m[0].replace(/\s+/g, ' ').trim(),
        expected: numVal,
        actual: cnRes.value,
        suggestion: `请核对并统一该处小写（${m[1]}${m[2]}）与大写（${m[3]}）金额`,
      });
    } else if (cnRes.hasNonStandardChar) {
      issues.push({
        code: 'RMB_CASE_NONSTANDARD',
        category: 'rmb_case',
        severity: 'warning',
        message: `人民币大写金额「${m[3]}」混用了简体小写汉字数字`,
        location: `第 ${line} 行`,
        excerpt: m[0].replace(/\s+/g, ' ').trim(),
        expected: '标准大写汉字（壹贰叁肆伍陆柒捌玖拾佰仟）',
        actual: m[3],
        suggestion: '建议替换为标准财务大写汉字',
      });
    }
  }

  // 模式2：大写在前，小写在括号内：如 大写：人民币壹拾万元整（小写：¥100,000.00元）
  const reCnThenNum = new RegExp(
    `(?:大写[：:]?\\s*)?(?:人民币\\s*)?(${cnCharClass}{2,}[元圆角分整正])\\s*[（(]\\s*(?:小写[：:]?\\s*)?(?:人民币|RMB|￥|¥)?\\s*(\\d{1,3}(?:,\\d{3})*(?:\\.\\d{1,4})?|\\d+(?:\\.\\d{1,4})?)\\s*(亿元|万元|元)?\\s*[）)]`,
    'g',
  );
  while ((m = reCnThenNum.exec(text)) !== null) {
    const cnRes = chineseAmountToNumber(m[1]);
    const numVal = parseNumericAmount(m[2], m[3] || '元');
    if (!Number.isFinite(numVal) || !cnRes) continue;
    checked++;
    const line = getLineNumber(text, m.index);
    if (Math.abs(numVal - cnRes.value) > EPS) {
      issues.push({
        code: 'RMB_CASE_MISMATCH',
        category: 'rmb_case',
        severity: 'error',
        message: `人民币大小写不一致：大写「${m[1]}」解析为 ${formatMoney(cnRes.value)} 元，小写为 ${formatMoney(numVal)} 元`,
        location: `第 ${line} 行`,
        excerpt: m[0].replace(/\s+/g, ' ').trim(),
        expected: cnRes.value,
        actual: numVal,
        suggestion: `请核对并统一该处大写（${m[1]}）与小写（${m[2]}${m[3] || '元'}）金额`,
      });
    }
  }

  return checked;
}

// ------------------------------------------------------------------ (a) 金额提取与汇总核对

function extractAmountsInSegment(seg) {
  const out = [];
  const re = /(?:人民币|RMB|￥|¥)?\s*(\d{1,3}(?:,\d{3})*(?:\.\d{1,4})?|\d+(?:\.\d{1,4})?)\s*(亿元|万元|元)/g;
  let m;
  while ((m = re.exec(seg)) !== null) {
    const val = parseNumericAmount(m[1], m[2]);
    if (Number.isFinite(val)) {
      out.push({ raw: m[0].trim(), value: val, index: m.index });
    }
  }
  return out;
}

function checkAmountSummation(text, issues) {
  const allAmounts = extractAmountsInSegment(text);
  const lines = text.split(/\r?\n/);

  // 策略1：扫描"总价/合同总金额/总金额/共计/合计"声明行，若其后紧跟分项/分期明细（其中：/第一期.../1. ...），核验分项之和
  const totalKeywordRe = /(?:合同总价|合同总金额|总价款|总金额|总费用|总计|合计|共计)(?:为|人民币|[：:])?\s*(?:人民币|RMB|￥|¥)?\s*(\d{1,3}(?:,\d{3})*(?:\.\d{1,4})?|\d+(?:\.\d{1,4})?)\s*(亿元|万元|元)/;
  const itemLineRe = /^(?:\s*(?:第[一二三四五六七八九十\d]+[期笔项步]|[\(（]?[一二三四五六七八九十\d]+[\)）、.．]|[-•*])\s*)/;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const tm = totalKeywordRe.exec(line);
    if (!tm) continue;
    const statedTotal = parseNumericAmount(tm[1], tm[2]);
    if (!Number.isFinite(statedTotal) || statedTotal <= 0) continue;

    // 向后收集紧跟的分项行（最多连续 15 行，遇空行或新条款标题停止）
    const subItems = [];
    let j = i + 1;
    // 允许跳过一句引导行如 "具体分期支付如下：" / "其中："
    if (j < lines.length && /(?:其中|明细|如下|分期|包括)[：:]*\s*$/.test(lines[j].trim())) {
      j++;
    }
    for (; j < Math.min(lines.length, i + 16); j++) {
      const ln = lines[j].trim();
      if (!ln) {
        if (subItems.length > 0) break;
        continue;
      }
      if (/^第[一二三四五六七八九十百\d]+条/.test(ln)) break;
      if (totalKeywordRe.test(ln)) break;
      if (!itemLineRe.test(ln) && !/(?:第一期|第二期|第三期|第四期|首期|尾款|质保金|预付款|进度款)/.test(ln)) {
        if (subItems.length > 0) break;
        continue;
      }
      const amts = extractAmountsInSegment(ln);
      if (amts.length >= 1) {
        // 每条分项取该行主金额（通常为最后一个或唯一金额）
        subItems.push({ line: j + 1, value: amts[amts.length - 1].value, raw: amts[amts.length - 1].raw });
      }
    }

    if (subItems.length >= 2) {
      const sum = Math.round(subItems.reduce((acc, x) => acc + x.value, 0) * 100) / 100;
      if (Math.abs(sum - statedTotal) > EPS) {
        issues.push({
          code: 'AMOUNT_SUM_MISMATCH',
          category: 'amount_sum',
          severity: 'error',
          message: `分项金额汇总（${formatMoney(sum)} 元）与声明总额（${formatMoney(statedTotal)} 元）不一致，差额 ${formatMoney(sum - statedTotal)} 元`,
          location: `第 ${i + 1} 行及第 ${subItems[0].line}–${subItems[subItems.length - 1].line} 行`,
          excerpt: line.trim().slice(0, 80),
          expected: statedTotal,
          actual: sum,
          suggestion: `请核对各分项金额（${subItems.map((x) => x.raw).join(' + ')} = ${formatMoney(sum)} 元）与总额`,
        });
      }
    }
  }

  // 策略2：单行内 "总价/总额...其中：...元...元" 内联明细核验
  for (let i = 0; i < lines.length; i++) {
    const ln = lines[i];
    const whereIdx = ln.search(/其中[：:]/);
    if (whereIdx === -1) continue;
    const before = ln.slice(0, whereIdx);
    const after = ln.slice(whereIdx + 3);
    const beforeAmts = extractAmountsInSegment(before);
    const afterAmts = extractAmountsInSegment(after);
    if (beforeAmts.length >= 1 && afterAmts.length >= 2) {
      const statedTotal = beforeAmts[beforeAmts.length - 1].value;
      const sum = Math.round(afterAmts.reduce((acc, x) => acc + x.value, 0) * 100) / 100;
      if (Math.abs(sum - statedTotal) > EPS) {
        issues.push({
          code: 'AMOUNT_SUM_MISMATCH',
          category: 'amount_sum',
          severity: 'error',
          message: `内联分项金额汇总（${formatMoney(sum)} 元）与总额（${formatMoney(statedTotal)} 元）不一致`,
          location: `第 ${i + 1} 行`,
          excerpt: ln.trim().slice(0, 90),
          expected: statedTotal,
          actual: sum,
          suggestion: `请核对“其中”后的分项之和（${formatMoney(sum)} 元）与总金额（${formatMoney(statedTotal)} 元）`,
        });
      }
    }
  }

  return allAmounts.length;
}

// ------------------------------------------------------------------ (c) 比例加总 == 100%

const EXCLUDED_RATIO_CTX = /(?:税率|利率|违约金|滞纳金|罚息|年化|日息|月息|折旧|浮动|上浮|下浮|不超过|不低于|低于|高于|超过|按日|每日|万分之|千分之|增幅|降幅|折扣)/;
const SHARE_RATIO_CTX = /(?:持股|股权|出资|份额|占比|比例|分配|利润|付款|支付|第一期|第二期|第三期|首付|尾款|质保金|进度款|分期|甲方|乙方|丙方|股东)/;

function checkRatioSum(text, tables, issues) {
  let groupsChecked = 0;
  const lines = text.split(/\r?\n/);

  // 1. 按连续相关行或单段落分组检查百分比
  let group = [];
  let groupStartLine = 0;

  const flushGroup = () => {
    if (group.length >= 2) {
      groupsChecked++;
      const sum = Math.round(group.reduce((s, x) => s + x.value, 0) * 1000) / 1000;
      if (Math.abs(sum - 100) > EPS) {
        issues.push({
          code: 'RATIO_SUM_MISMATCH',
          category: 'ratio_sum',
          severity: 'error',
          message: `比例加总为 ${sum}%，不等于 100%（${group.map((x) => `${x.value}%`).join(' + ')}）`,
          location: `第 ${groupStartLine}–${group[group.length - 1].line} 行`,
          excerpt: group.map((x) => x.excerpt).slice(0, 3).join('；').slice(0, 100),
          expected: 100,
          actual: sum,
          suggestion: `请核对各比例项使其加总严格等于 100%（当前差额 ${Math.round((sum - 100) * 100) / 100}%）`,
        });
      }
    }
    group = [];
    groupStartLine = 0;
  };

  for (let i = 0; i < lines.length; i++) {
    const ln = lines[i].trim();
    if (!ln) {
      flushGroup();
      continue;
    }
    if (/^第[一二三四五六七八九十百\d]+条/.test(ln)) {
      flushGroup();
    }
    // 表格行（含 | 或多 \t）交由表格检查器单独处理，避免重复误报
    if (ln.includes('|') || ln.split('\t').length >= 3) {
      flushGroup();
      continue;
    }
    const pctRe = /(\d+(?:\.\d+)?)\s*%/g;
    const matches = [];
    let m;
    while ((m = pctRe.exec(ln)) !== null) {
      const ctxStart = Math.max(0, m.index - 16);
      const ctxEnd = Math.min(ln.length, m.index + m[0].length + 8);
      const ctx = ln.slice(ctxStart, ctxEnd);
      if (EXCLUDED_RATIO_CTX.test(ctx)) continue;
      if (!SHARE_RATIO_CTX.test(ln)) continue;
      const val = parseFloat(m[1]);
      if (val > 0 && val <= 100) {
        matches.push({ value: val, line: i + 1, excerpt: ctx.trim() });
      }
    }
    if (matches.length >= 2) {
      // 同行多个比例：先 flush 之前的组，再把本行作为独立组检查
      flushGroup();
      group = matches;
      groupStartLine = i + 1;
      flushGroup();
    } else if (matches.length === 1) {
      if (group.length === 0) groupStartLine = i + 1;
      group.push(matches[0]);
    } else {
      // 允许中间隔1行说明文字不立即断组，但超过1行无比例则断组
      if (group.length > 0 && i + 1 - group[group.length - 1].line > 1) {
        flushGroup();
      }
    }
  }
  flushGroup();

  // 2. 表格内的比例列检查
  for (let tIdx = 0; tIdx < tables.length; tIdx++) {
    const tbl = tables[tIdx];
    if (tbl.length < 3) continue;
    const header = tbl[0];
    for (let c = 0; c < header.length; c++) {
      if (!/(?:比例|占比|持股|份额|%)/.test(header[c])) continue;
      const vals = [];
      let statedTotal = null;
      for (let r = 1; r < tbl.length; r++) {
        const label = (tbl[r][0] || '').trim();
        const cell = (tbl[r][c] || '').trim();
        const pm = /(\d+(?:\.\d+)?)\s*%/.exec(cell);
        if (!pm) continue;
        const v = parseFloat(pm[1]);
        if (/^(?:合计|总计|共计)/.test(label)) {
          statedTotal = v;
        } else {
          vals.push(v);
        }
      }
      if (vals.length >= 2) {
        groupsChecked++;
        const sum = Math.round(vals.reduce((a, b) => a + b, 0) * 1000) / 1000;
        if (Math.abs(sum - 100) > EPS) {
          issues.push({
            code: 'RATIO_SUM_MISMATCH',
            category: 'ratio_sum',
            severity: 'error',
            message: `表格 #${tIdx + 1}「${header[c]}」列比例之和为 ${sum}%，不等于 100%${statedTotal !== null ? `（表格合计栏写为 ${statedTotal}%）` : ''}`,
            location: `表格 #${tIdx + 1} 列「${header[c]}」`,
            excerpt: vals.map((v) => `${v}%`).join(' + '),
            expected: 100,
            actual: sum,
            suggestion: `请修正表格 #${tIdx + 1} 中「${header[c]}」列各行比例使其加总为 100%`,
          });
        }
      }
    }
  }

  return groupsChecked;
}

// ------------------------------------------------------------------ (d) 条款号连续性与交叉引用核对

function checkClausesAndCrossRefs(text, issues) {
  const lines = text.split(/\r?\n/);
  const articles = []; // { num, raw, line }
  const subClauses = new Map(); // parentNum -> [{ sub, raw, line }]
  const knownArticles = new Set();
  const knownSubClauses = new Set();

  const articleHeadingRe = /^\s*第([一二三四五六七八九十百千万\d]+)条(?:\s|$|[：:、.．\u4e00-\u9fa5])/;
  const subClauseHeadingRe = /^\s*(\d+)\.(\d+)(?:\s|$|[、.．\u4e00-\u9fa5（(])/;

  for (let i = 0; i < lines.length; i++) {
    const ln = lines[i];
    const am = articleHeadingRe.exec(ln);
    if (am) {
      const n = chineseIntToNumber(am[1]);
      if (Number.isFinite(n) && n > 0) {
        articles.push({ num: n, raw: `第${am[1]}条`, line: i + 1, text: ln.trim() });
        knownArticles.add(n);
      }
      continue;
    }
    const sm = subClauseHeadingRe.exec(ln);
    if (sm) {
      const parent = parseInt(sm[1], 10);
      const sub = parseInt(sm[2], 10);
      if (parent > 0 && sub > 0 && parent < 200 && sub < 200) {
        if (!subClauses.has(parent)) subClauses.set(parent, []);
        subClauses.get(parent).push({ sub, raw: `${parent}.${sub}`, line: i + 1, text: ln.trim() });
        knownSubClauses.add(`${parent}.${sub}`);
        knownArticles.add(parent);
      }
    }
  }

  // 检查一级条款（第X条）连续性
  const seenArt = new Map();
  for (let i = 0; i < articles.length; i++) {
    const cur = articles[i];
    if (seenArt.has(cur.num)) {
      issues.push({
        code: 'CLAUSE_NUMBER_DUPLICATE',
        category: 'clause_numbering',
        severity: 'error',
        message: `条款编号重复：${cur.raw} 在第 ${seenArt.get(cur.num)} 行与第 ${cur.line} 行重复出现`,
        location: `第 ${cur.line} 行`,
        excerpt: cur.text.slice(0, 60),
        expected: `唯一编号`,
        actual: cur.raw,
        suggestion: `请重排重复的 ${cur.raw} 并同步更新后续条款号与交叉引用`,
      });
    } else {
      seenArt.set(cur.num, cur.line);
    }

    if (i > 0) {
      const prev = articles[i - 1];
      if (cur.num > prev.num + 1) {
        const missing = [];
        for (let k = prev.num + 1; k < cur.num; k++) missing.push(`第${k}条`);
        issues.push({
          code: 'CLAUSE_NUMBER_GAP',
          category: 'clause_numbering',
          severity: 'error',
          message: `条款编号断号：${prev.raw} 后直接跳至 ${cur.raw}（缺失 ${missing.join('、')}）`,
          location: `第 ${cur.line} 行`,
          excerpt: cur.text.slice(0, 60),
          expected: `第${prev.num + 1}条`,
          actual: cur.raw,
          suggestion: `请补齐缺失条款或顺延重排条款编号`,
        });
      } else if (cur.num < prev.num) {
        issues.push({
          code: 'CLAUSE_NUMBER_ORDER',
          category: 'clause_numbering',
          severity: 'error',
          message: `条款编号倒置：${cur.raw} 出现在 ${prev.raw} 之后`,
          location: `第 ${cur.line} 行`,
          excerpt: cur.text.slice(0, 60),
          expected: `第${prev.num + 1}条`,
          actual: cur.raw,
          suggestion: `请调整条款顺序或重排编号`,
        });
      }
    }
  }

  // 检查子条款（X.Y）连续性
  for (const [parent, list] of subClauses.entries()) {
    const seenSub = new Map();
    for (let i = 0; i < list.length; i++) {
      const cur = list[i];
      if (seenSub.has(cur.sub)) {
        issues.push({
          code: 'CLAUSE_NUMBER_DUPLICATE',
          category: 'clause_numbering',
          severity: 'error',
          message: `子条款编号重复：${cur.raw} 在第 ${seenSub.get(cur.sub)} 行与第 ${cur.line} 行重复出现`,
          location: `第 ${cur.line} 行`,
          excerpt: cur.text.slice(0, 60),
          expected: '唯一子条款号',
          actual: cur.raw,
          suggestion: `请重排 ${parent}.* 子条款编号`,
        });
      } else {
        seenSub.set(cur.sub, cur.line);
      }
      if (i > 0) {
        const prev = list[i - 1];
        if (cur.sub > prev.sub + 1) {
          issues.push({
            code: 'CLAUSE_NUMBER_GAP',
            category: 'clause_numbering',
            severity: 'error',
            message: `子条款断号：${prev.raw} 后直接跳至 ${cur.raw}（缺失 ${parent}.${prev.sub + 1}）`,
            location: `第 ${cur.line} 行`,
            excerpt: cur.text.slice(0, 60),
            expected: `${parent}.${prev.sub + 1}`,
            actual: cur.raw,
            suggestion: `请补齐或顺延重排 ${parent}.* 子条款编号`,
          });
        }
      }
    }
  }

  // 检查交叉引用（排除条款标题行自身以及外部法律法规如《民法典》第X条）
  let crossRefsChecked = 0;
  const refRe = /(?:本合同|本协议|上述|前款|前述|依照|依据|按照|根据|详见|见|违反|符合|适用)?\s*第([一二三四五六七八九十百\d]+(?:\.\d+)?)[条款]/g;

  if (knownArticles.size > 0 || knownSubClauses.size > 0) {
    for (let i = 0; i < lines.length; i++) {
      const ln = lines[i];
      // 跳过条款标题本身的位置（只跳过行首定义，保留行内后半句引用）
      const headingMatch = articleHeadingRe.exec(ln);
      const startPos = headingMatch ? headingMatch[0].length : 0;
      refRe.lastIndex = startPos;
      let m;
      while ((m = refRe.exec(ln)) !== null) {
        // 排除外部法律法规引用（紧邻前文含 》或 法/条例/规定/办法）
        const before = ln.slice(Math.max(0, m.index - 12), m.index);
        if (/(?:》|法|条例|规定|办法|司法解释)\s*$/.test(before)) continue;

        const targetRaw = m[1];
        crossRefsChecked++;
        if (targetRaw.includes('.')) {
          if (knownSubClauses.size > 0 && !knownSubClauses.has(targetRaw)) {
            issues.push({
              code: 'CROSS_REF_BROKEN',
              category: 'cross_reference',
              severity: 'error',
              message: `交叉引用断链：正文引用「第${targetRaw}条/款」，但合同中不存在子条款 ${targetRaw}`,
              location: `第 ${i + 1} 行`,
              excerpt: ln.trim().slice(0, 80),
              expected: `存在的子条款号`,
              actual: `第${targetRaw}条/款`,
              suggestion: `请核实引用的正确子条款编号并更新`,
            });
          }
        } else {
          // 仅当引用“第X条”时校对一级条款号（“第X款”常指本条内自然段，不强行对一级条号报错）
          if (!m[0].endsWith('条')) continue;
          const n = chineseIntToNumber(targetRaw);
          if (Number.isFinite(n) && knownArticles.size > 0 && !knownArticles.has(n)) {
            issues.push({
              code: 'CROSS_REF_BROKEN',
              category: 'cross_reference',
              severity: 'error',
              message: `交叉引用断链：正文引用「第${targetRaw}条」，但合同中不存在第${n}条`,
              location: `第 ${i + 1} 行`,
              excerpt: ln.trim().slice(0, 80),
              expected: `已有条款（1–${Math.max(...knownArticles)}）`,
              actual: `第${targetRaw}条`,
              suggestion: `请核实是否存在条款删减/重排导致的断号引用`,
            });
          }
        }
      }
    }
  }

  return { clausesFound: articles.length + knownSubClauses.size, crossRefsChecked };
}

// ------------------------------------------------------------------ (e) 附件提及与清单一致性

function normAttachmentKey(raw) {
  const s = String(raw || '').trim();
  const m = /附件\s*([一二三四五六七八九十\dA-Za-z]+)/.exec(s);
  if (!m) return null;
  const id = m[1];
  if (/^[A-Za-z]+$/.test(id)) return `附件${id.toUpperCase()}`;
  const n = chineseIntToNumber(id);
  return Number.isFinite(n) ? `附件${n}` : `附件${id}`;
}

function checkAttachments(text, explicitAttachments, issues) {
  const lines = text.split(/\r?\n/);

  // 定位文末"附件清单"/"附件："起始行
  let listStartLine = -1;
  for (let i = 0; i < lines.length; i++) {
    if (/^\s*(?:附件清单|本合同附件|合同附件|附件列表|附件目录|附\s*件)[：:]*\s*$/.test(lines[i])) {
      listStartLine = i;
    }
  }

  const bodyLines = listStartLine >= 0 ? lines.slice(0, listStartLine) : lines;
  const listLines = listStartLine >= 0 ? lines.slice(listStartLine + 1) : [];

  // 1. 提取正文提及的附件
  const mentioned = new Map(); // normKey -> { raw, line, excerpt }
  const mentionRe = /附件\s*([一二三四五六七八九十\d]+|[A-Z])(?!\s*[清单列表目录])/g;
  for (let i = 0; i < bodyLines.length; i++) {
    const ln = bodyLines[i];
    let m;
    while ((m = mentionRe.exec(ln)) !== null) {
      const key = normAttachmentKey(m[0]);
      if (key && !mentioned.has(key)) {
        mentioned.set(key, { raw: m[0], line: i + 1, excerpt: ln.trim().slice(0, 70) });
      }
    }
  }

  // 2. 提取实际附件清单（显式入参 + 文末附件清单段）
  const listed = new Map(); // normKey -> raw
  if (Array.isArray(explicitAttachments)) {
    for (const item of explicitAttachments) {
      const key = normAttachmentKey(item);
      if (key) listed.set(key, String(item).trim());
    }
  }
  for (const ln of listLines) {
    const trimmed = ln.trim();
    if (!trimmed) continue;
    const key = normAttachmentKey(trimmed);
    if (key) {
      listed.set(key, trimmed);
    } else if (/^(\d+)[、.．]\s*\S/.test(trimmed)) {
      const idx = parseInt(RegExp.$1, 10);
      listed.set(`附件${idx}`, trimmed);
    }
  }

  // 3. 比对差异（仅当存在附件清单或显式 attachments 入参时检查缺失；若正文提及附件但完全无清单也提示）
  if (mentioned.size > 0 && listed.size === 0 && explicitAttachments !== undefined) {
    for (const [key, info] of mentioned.entries()) {
      issues.push({
        code: 'ATTACHMENT_MISSING',
        category: 'attachment_mismatch',
        severity: 'error',
        message: `正文提及「${info.raw}」，但附件清单为空`,
        location: `第 ${info.line} 行`,
        excerpt: info.excerpt,
        expected: key,
        actual: '无',
        suggestion: `请在附件清单及交付包中补充「${info.raw}」`,
      });
    }
  } else if (listed.size > 0) {
    for (const [key, info] of mentioned.entries()) {
      if (!listed.has(key)) {
        issues.push({
          code: 'ATTACHMENT_MISSING',
          category: 'attachment_mismatch',
          severity: 'error',
          message: `正文提及「${info.raw}」（${key}），但附件清单中未列出`,
          location: `第 ${info.line} 行`,
          excerpt: info.excerpt,
          expected: key,
          actual: [...listed.keys()].join('、'),
          suggestion: `请补充「${info.raw}」至附件清单，或删除正文多余引用`,
        });
      }
    }
    for (const [key, raw] of listed.entries()) {
      if (!mentioned.has(key)) {
        issues.push({
          code: 'ATTACHMENT_UNREFERENCED',
          category: 'attachment_mismatch',
          severity: 'warning',
          message: `附件清单包含「${raw}」（${key}），但合同正文未提及`,
          location: '附件清单',
          excerpt: raw.slice(0, 70),
          expected: `正文引用 ${key}`,
          actual: '未提及',
          suggestion: `请确认是否需要在正文补充对「${key}」的引用或移除冗余附件`,
        });
      }
    }
  }

  return { attachmentsMentioned: mentioned.size, attachmentsListed: listed.size };
}

// ------------------------------------------------------------------ (f) 表格小计/合计与行内验算

function parseCellNumber(cell) {
  const s = String(cell || '').trim();
  if (!s || /%/.test(s)) return null; // 百分比列由 ratio_sum 处理
  // 排除日期、编号如 2026-01-01 或 001
  if (/^\d{4}[-/年]\d{1,2}/.test(s)) return null;
  const cleaned = s.replace(/^(?:人民币|RMB|￥|¥)\s*/, '').replace(/\s*(?:元|万元|件|台|套|个|人|天|月|项)$/, '').replace(/,/g, '');
  if (!/^-?\d+(?:\.\d+)?$/.test(cleaned)) return null;
  const multiplier = /万元$/.test(s) ? 1e4 : 1;
  return Math.round(parseFloat(cleaned) * multiplier * 100) / 100;
}

function checkTables(tables, issues) {
  for (let tIdx = 0; tIdx < tables.length; tIdx++) {
    const tbl = tables[tIdx];
    if (tbl.length < 2) continue;
    const header = tbl[0];

    // 1. 行内 单价 × 数量 = 金额/小计 验算
    const priceCol = header.findIndex((h) => /单价/.test(h));
    const qtyCol = header.findIndex((h) => /数量/.test(h));
    const amtCol = header.findIndex((h) => /(?:金额|总价|小计|价款)/.test(h) && !/单价/.test(h));

    if (priceCol !== -1 && qtyCol !== -1 && amtCol !== -1) {
      for (let r = 1; r < tbl.length; r++) {
        const label = (tbl[r][0] || '').trim();
        if (/^(?:小计|合计|总计|共计|总金额)/.test(label)) continue;
        const p = parseCellNumber(tbl[r][priceCol]);
        const q = parseCellNumber(tbl[r][qtyCol]);
        const a = parseCellNumber(tbl[r][amtCol]);
        if (p !== null && q !== null && a !== null) {
          const expected = Math.round(p * q * 100) / 100;
          if (Math.abs(expected - a) > EPS) {
            issues.push({
              code: 'TABLE_ROW_CALC_MISMATCH',
              category: 'table_total',
              severity: 'error',
              message: `表格 #${tIdx + 1} 第 ${r + 1} 行「${label || '明细'}」计算错误：${p} × ${q} = ${formatMoney(expected)}，表格填为 ${formatMoney(a)}`,
              location: `表格 #${tIdx + 1} 第 ${r + 1} 行`,
              excerpt: tbl[r].join(' | ').slice(0, 90),
              expected,
              actual: a,
              suggestion: `请将该行「${header[amtCol]}」修正为 ${formatMoney(expected)}`,
            });
          }
        }
      }
    }

    // 2. 列级小计 / 合计验算
    const colCount = Math.max(...tbl.map((r) => r.length));
    for (let c = 1; c < colCount; c++) {
      const colName = header[c] || `第${c + 1}列`;
      // 单价列不做求和验算
      if (/单价|序号|编号|税率/.test(colName)) continue;

      let runningSubtotal = 0;
      let subtotalCount = 0;
      let runningGrand = 0;
      let grandCount = 0;
      const subtotalsSeen = [];

      for (let r = 1; r < tbl.length; r++) {
        const rowText = (tbl[r][0] || '').trim();
        const val = parseCellNumber(tbl[r][c]);
        const isSubtotal = /^(?:小计|分计)/.test(rowText);
        const isGrand = /^(?:合计|总计|共计|总金额)/.test(rowText);

        if (isSubtotal) {
          if (val !== null && subtotalCount > 0) {
            const exp = Math.round(runningSubtotal * 100) / 100;
            if (Math.abs(exp - val) > EPS) {
              issues.push({
                code: 'TABLE_SUBTOTAL_MISMATCH',
                category: 'table_total',
                severity: 'error',
                message: `表格 #${tIdx + 1}「${colName}」列小计错误：明细相加为 ${formatMoney(exp)}，小计栏填为 ${formatMoney(val)}`,
                location: `表格 #${tIdx + 1} 第 ${r + 1} 行 列「${colName}」`,
                excerpt: tbl[r].join(' | ').slice(0, 90),
                expected: exp,
                actual: val,
                suggestion: `请将该小计栏修正为 ${formatMoney(exp)}`,
              });
            }
            subtotalsSeen.push(val);
          }
          runningSubtotal = 0;
          subtotalCount = 0;
        } else if (isGrand) {
          if (val !== null && grandCount > 0) {
            const exp = Math.round(runningGrand * 100) / 100;
            if (Math.abs(exp - val) > EPS) {
              issues.push({
                code: 'TABLE_TOTAL_MISMATCH',
                category: 'table_total',
                severity: 'error',
                message: `表格 #${tIdx + 1}「${colName}」列合计错误：明细总和为 ${formatMoney(exp)}，合计栏填为 ${formatMoney(val)}`,
                location: `表格 #${tIdx + 1} 第 ${r + 1} 行 列「${colName}」`,
                excerpt: tbl[r].join(' | ').slice(0, 90),
                expected: exp,
                actual: val,
                suggestion: `请将该合计栏修正为 ${formatMoney(exp)}`,
              });
            }
          }
        } else if (val !== null) {
          runningSubtotal += val;
          subtotalCount++;
          runningGrand += val;
          grandCount++;
        }
      }
    }
  }
  return tables.length;
}

// ------------------------------------------------------------------ 主入口

/**
 * 合同确定性硬核验主入口。
 * @param {{ text?: string, filePath?: string, attachments?: string[] }} options
 */
export function checkContract({ text, filePath, attachments } = {}) {
  let content = typeof text === 'string' ? text : '';
  let tables = [];

  if (filePath) {
    const ext = path.extname(filePath).toLowerCase();
    if (!fs.existsSync(filePath)) {
      throw new Error(`合同文件不存在：${filePath}`);
    }
    if (ext === '.docx') {
      const parsed = extractDocxContent(filePath);
      if (!content) content = parsed.text;
      tables = parsed.tables;
    } else {
      if (!content) content = fs.readFileSync(filePath, 'utf8');
    }
  }

  // 同时解析纯文本中的 Markdown 表格
  const mdTables = extractMarkdownTables(content);
  if (mdTables.length) {
    tables = tables.concat(mdTables);
  }

  const issues = [];
  const amountsFound = checkAmountSummation(content, issues);
  const rmbPairsChecked = checkRmbCase(content, issues);
  const ratioGroupsChecked = checkRatioSum(content, tables, issues);
  const { clausesFound, crossRefsChecked } = checkClausesAndCrossRefs(content, issues);
  const { attachmentsMentioned, attachmentsListed } = checkAttachments(content, attachments, issues);
  const tablesChecked = checkTables(tables, issues);

  const errorCount = issues.filter((i) => i.severity === 'error').length;
  const warningCount = issues.filter((i) => i.severity === 'warning').length;

  return {
    ok: errorCount === 0,
    summary: {
      errorCount,
      warningCount,
      totalIssues: issues.length,
      checksRun: [
        'amount_sum',
        'rmb_case',
        'ratio_sum',
        'clause_numbering',
        'cross_reference',
        'attachment_mismatch',
        'table_total',
      ],
      stats: {
        amountsFound,
        rmbPairsChecked,
        ratioGroupsChecked,
        clausesFound,
        crossRefsChecked,
        attachmentsMentioned,
        attachmentsListed,
        tablesChecked,
      },
    },
    issues,
  };
}
