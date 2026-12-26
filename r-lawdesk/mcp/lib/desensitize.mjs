// r-lawdesk · WP-03 可逆脱敏闭环（Desensitize Vault）
// 严格按需调用（STRICTLY OPT-IN / ON-DEMAND）：绝不自动触发，仅在用户显式调用时执行。
// 纯 Node 24 标准库实现，零外部依赖。
// 映射表仅存本机 ~/.zcode/r-lawdesk/desensitize/（或自定义 vaultDir），绝不外传。

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { renameRetry, withFileLock } from './store.mjs';

export function defaultDesensitizeDir() {
  const home = process.env.LAWDESK_HOME || path.join(os.homedir(), '.zcode', 'r-lawdesk');
  return path.join(home, 'desensitize');
}

function sanitizeVaultId(vaultId) {
  const raw = String(vaultId || '').trim();
  if (!raw) return `vault-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
  const clean = raw.replace(/[^A-Za-z0-9_\-\u4e00-\u9fa5]/g, '_');
  if (!clean || clean === '.' || clean === '..') {
    throw new Error(`非法的 vaultId：${vaultId}`);
  }
  return clean;
}

function vaultFilePath(vaultId, vaultDir) {
  const dir = path.resolve(vaultDir || defaultDesensitizeDir());
  const safeId = sanitizeVaultId(vaultId);
  return { dir, safeId, filePath: path.join(dir, `${safeId}.json`) };
}

function writeJsonAtomic(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
  renameRetry(tmp, file);
}

function loadVault(vaultId, vaultDir) {
  const { filePath, safeId } = vaultFilePath(vaultId, vaultDir);
  if (!fs.existsSync(filePath)) return null;
  const raw = fs.readFileSync(filePath, 'utf8');
  return { safeId, filePath, data: JSON.parse(raw) };
}

// ------------------------------------------------------------------ 实体变体/简称派生（用于残留二次扫描）

const PROVINCE_CITY_PREFIX = /^(?:中国|中华人民共和国|北京市?|上海市?|天津市?|重庆市?|湖北省?|武汉市?|广东省?|深圳市?|广州市?|江苏省?|南京市?|苏州市?|浙江省?|杭州市?|四川省?|成都市?|山东省?|河南省?|湖南省?|长沙市?|陕西省?|西安市?|福建省?|安徽省?|河北省?|辽宁省?|江西省?|云南省?|广西|贵州省?|山西省?|黑龙江省?|吉林省?|海南省?|内蒙古|新疆|宁夏|青海省?|甘肃省?|西藏)/;
const COMPANY_SUFFIX = /(?:有限责任公司|股份有限公司|集团有限公司|有限公司|合伙企业（有限合伙）|合伙企业\(有限合伙\)|有限合伙企业|合伙企业|律师事务所|集团|分公司|支行|分行)$/;

function deriveVariants(value, type, explicitAliases = []) {
  const variants = new Set();
  for (const a of explicitAliases) {
    const s = String(a || '').trim();
    if (s && s !== value && s.length >= 2) variants.add(s);
  }

  if (type === 'org' || COMPANY_SUFFIX.test(value)) {
    // 去掉地区前缀与公司后缀，派生常见简称（如 "湖北恒通供应链管理有限公司" -> "恒通供应链管理", "恒通供应链", "恒通公司"）
    const noPrefix = value.replace(PROVINCE_CITY_PREFIX, '');
    const core = noPrefix.replace(COMPANY_SUFFIX, '').trim();
    if (core.length >= 2 && core !== value) {
      variants.add(core);
      variants.add(`${core}公司`);
    }
    // 进一步提取核心商号（前2~4字，去掉常见行业词）
    const brand = core.replace(/(?:科技|信息科技|供应链管理|供应链|贸易|商贸|实业|投资|控股|建设工程|建工|工程|房地产开发|地产|管理|咨询|服务|文化传媒|传媒|网络|电子|物流|医药|新能源|发展)+$/, '');
    if (brand.length >= 2 && brand !== core && brand !== value) {
      variants.add(brand);
      variants.add(`${brand}公司`);
    }
  } else if (type === 'case_no') {
    // 案号核心部分：如 （2026）鄂01民初1234号 -> 鄂01民初1234号、1234号
    const stripped = value.replace(/^[（(]\d{4}[）)]/, '').trim();
    if (stripped.length >= 4 && stripped !== value) variants.add(stripped);
    const numTail = /\d{3,}号$/.exec(value);
    if (numTail) variants.add(numTail[0]);
  } else if (type === 'person') {
    // 自然人姓名（3字名可检查姓+总/女士/先生 等外部常见简称？仅检查显式别名与去空格变体，避免误报普通姓氏）
    const compact = value.replace(/\s+/g, '');
    if (compact !== value && compact.length >= 2) variants.add(compact);
  } else if (type === 'id_card' || type === 'bank_account' || type === 'phone') {
    const digits = value.replace(/[\s-]/g, '');
    if (digits !== value && digits.length >= 8) variants.add(digits);
  }

  variants.delete(value);
  return [...variants];
}

// ------------------------------------------------------------------ 自动识别常见敏感实体（仅在显式调用 desensitizePack 时运行）

const TYPE_LABELS = {
  org: '主体',
  person: '自然人',
  case_no: '案号',
  credit_code: '信用代码',
  id_card: '证件号',
  bank_account: '账号',
  phone: '电话',
  email: '邮箱',
  amount: '金额',
  custom: '实体',
};

function detectSensitiveEntities(text) {
  const found = []; // { value, type }
  const seen = new Set();
  const add = (value, type) => {
    const v = String(value || '').trim();
    if (!v || v.length < 2 || seen.has(v)) return;
    seen.add(v);
    found.push({ value: v, type });
  };

  // 1. 案号：（2026）鄂01民初1234号
  for (const m of text.matchAll(/[（(](?:19|20)\d{2}[）)][\u4e00-\u9fa5]{1,4}\d{0,4}[\u4e00-\u9fa5]{1,6}\d+号/g)) {
    add(m[0], 'case_no');
  }
  // 2. 统一社会信用代码（18位）
  for (const m of text.matchAll(/\b9[1239][0-9A-HJ-NPQRTUWXY]{16}\b/g)) {
    add(m[0], 'credit_code');
  }
  // 3. 身份证号（18位）
  for (const m of text.matchAll(/(?<!\d)[1-9]\d{5}(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx](?!\d)/g)) {
    add(m[0], 'id_card');
  }
  // 4. 银行账号（带上下文关键词的 16-19 位数字）
  for (const m of text.matchAll(/(?:账号|卡号|账户|开户行[^0-9\n]{0,12})[：:\s]*(\d{4}[\s-]?\d{4}[\s-]?\d{4}[\s-]?\d{4,7})/g)) {
    add(m[1].trim(), 'bank_account');
  }
  // 5. 手机号（11位）
  for (const m of text.matchAll(/(?<!\d)1[3-9]\d{9}(?!\d)/g)) {
    add(m[0], 'phone');
  }
  // 6. 邮箱
  for (const m of text.matchAll(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g)) {
    add(m[0], 'email');
  }
  // 7. 机构/公司全称
  for (const m of text.matchAll(/[\u4e00-\u9fa5]{2,20}(?:有限责任公司|股份有限公司|集团有限公司|有限公司|有限合伙企业|合伙企业|律师事务所)/g)) {
    add(m[0], 'org');
  }
  // 8. 带明确角色前缀的自然人姓名
  for (const m of text.matchAll(/(?:法定代表人|自然人|委托代理人|诉讼代理人|联系人|签字人)[：:\s]*([\u4e00-\u9fa5]{2,4})(?=[\s，。,；;）)]|$)/g)) {
    add(m[1], 'person');
  }

  return found;
}

function normalizeUserEntities(entities) {
  const list = [];
  if (!entities) return list;
  if (Array.isArray(entities)) {
    for (const item of entities) {
      if (typeof item === 'string') {
        list.push({ value: item.trim(), type: 'custom', placeholder: null, aliases: [] });
      } else if (item && typeof item === 'object') {
        const value = String(item.value ?? item.name ?? '').trim();
        if (!value) continue;
        list.push({
          value,
          type: String(item.type || 'custom'),
          placeholder: item.placeholder ? String(item.placeholder) : null,
          aliases: Array.isArray(item.aliases) ? item.aliases.map(String) : [],
        });
      }
    }
  } else if (typeof entities === 'object') {
    for (const [value, placeholder] of Object.entries(entities)) {
      if (!value.trim()) continue;
      list.push({
        value: value.trim(),
        type: 'custom',
        placeholder: placeholder ? String(placeholder) : null,
        aliases: [],
      });
    }
  }
  return list;
}

// ------------------------------------------------------------------ 公开 API（全部显式调用）

/**
 * 显式执行可逆脱敏打包，将映射表持久化至本地 vaultDir/<vaultId>.json。
 * 绝不自动运行；仅在用户明确调用时执行。
 */
export function desensitizePack({ text, entities, vaultId, vaultDir, autoDetect = true } = {}) {
  if (typeof text !== 'string') {
    throw new Error('desensitizePack 需要传入字符串 text');
  }
  const { safeId, filePath } = vaultFilePath(vaultId, vaultDir);

  // 加文件锁保护同名 vault 跨进程读改写，保证跨文档占位符一致不丢失更新
  return withFileLock(filePath, () => {
    // 如已存在同名 vault，复用其已有映射，保证跨文档占位符一致
    let vault;
    if (fs.existsSync(filePath)) {
      vault = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    } else {
      vault = {
        schema: 1,
        vaultId: safeId,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        counters: {},
        entries: [], // { value, placeholder, type, variants: string[] }
      };
    }

    const byValue = new Map(vault.entries.map((e) => [e.value, e]));
    const usedPlaceholders = new Set(vault.entries.map((e) => e.placeholder));

    const allocatePlaceholder = (type, preferred) => {
      if (preferred && !usedPlaceholders.has(preferred)) {
        usedPlaceholders.add(preferred);
        return preferred;
      }
      const label = TYPE_LABELS[type] || TYPE_LABELS.custom;
      let n = (vault.counters[label] || 0) + 1;
      let candidate = `[${label}${n}]`;
      while (usedPlaceholders.has(candidate)) {
        n++;
        candidate = `[${label}${n}]`;
      }
      vault.counters[label] = n;
      usedPlaceholders.add(candidate);
      return candidate;
    };

    const registerEntity = ({ value, type, placeholder, aliases }) => {
      if (!value) return;
      if (byValue.has(value)) {
        const existing = byValue.get(value);
        const merged = new Set([...(existing.variants || []), ...deriveVariants(value, existing.type, aliases)]);
        existing.variants = [...merged];
        return;
      }
      const ph = allocatePlaceholder(type, placeholder);
      const entry = {
        value,
        placeholder: ph,
        type,
        variants: deriveVariants(value, type, aliases),
      };
      vault.entries.push(entry);
      byValue.set(value, entry);
    };

    // 先注册用户显式提供的实体（优先级最高）
    for (const ent of normalizeUserEntities(entities)) {
      registerEntity(ent);
    }
    // 再按需自动识别常见敏感信息
    if (autoDetect) {
      for (const ent of detectSensitiveEntities(text)) {
        registerEntity({ ...ent, placeholder: null, aliases: [] });
      }
    }

    // 按原文长度降序替换，防止短词破坏长词
    const sorted = [...vault.entries].sort((a, b) => b.value.length - a.value.length);
    let maskedText = text;
    let replacedCount = 0;
    for (const e of sorted) {
      if (maskedText.includes(e.value)) {
        const parts = maskedText.split(e.value);
        replacedCount += parts.length - 1;
        maskedText = parts.join(e.placeholder);
      }
    }

    vault.updatedAt = new Date().toISOString();
    writeJsonAtomic(filePath, vault);

    // 对脱敏结果立即做一次残留扫描（供调用方检查简称/变体漏网）
    const residualScan = desensitizeScan({ text: maskedText, vaultId: safeId, vaultDir });

    return {
      vaultId: safeId,
      vaultPath: filePath,
      maskedText,
      replacedCount,
      mappingCount: vault.entries.length,
      mappings: vault.entries.map((e) => ({
        placeholder: e.placeholder,
        type: e.type,
        variantCount: (e.variants || []).length,
      })),
      residualScan,
    };
  });
}

/**
 * 残留二次扫描：揪出原文未脱敏残留、简称/变体漏脱敏、以及未处理的敏感正则模式。
 */
export function desensitizeScan({ text, vaultId, vaultDir } = {}) {
  if (typeof text !== 'string') {
    throw new Error('desensitizeScan 需要传入字符串 text');
  }
  const loaded = loadVault(vaultId, vaultDir);
  if (!loaded) {
    throw new Error(`未找到脱敏映射库：${vaultId}`);
  }
  const { data: vault } = loaded;
  const leaks = [];
  const seenKeys = new Set();

  const recordLeak = (leak) => {
    const key = `${leak.kind}:${leak.matched}:${leak.index}`;
    if (seenKeys.has(key)) return;
    seenKeys.add(key);
    leaks.push(leak);
  };

  for (const e of vault.entries) {
    // 1. 原文残留
    let idx = text.indexOf(e.value);
    while (idx !== -1) {
      recordLeak({
        kind: 'exact_leak',
        entity: e.value,
        matched: e.value,
        placeholder: e.placeholder,
        index: idx,
        excerpt: text.slice(Math.max(0, idx - 15), Math.min(text.length, idx + e.value.length + 15)).replace(/\s+/g, ' '),
      });
      idx = text.indexOf(e.value, idx + e.value.length);
    }

    // 2. 简称 / 变体漏脱敏
    for (const v of e.variants || []) {
      if (!v || v.length < 2) continue;
      let vIdx = text.indexOf(v);
      while (vIdx !== -1) {
        recordLeak({
          kind: 'variant_leak',
          entity: e.value,
          matched: v,
          placeholder: e.placeholder,
          index: vIdx,
          excerpt: text.slice(Math.max(0, vIdx - 15), Math.min(text.length, vIdx + v.length + 15)).replace(/\s+/g, ' '),
        });
        vIdx = text.indexOf(v, vIdx + v.length);
      }
    }
  }

  // 3. 通用高危敏感格式残留扫描（身份证、手机号、统一信用代码）
  const rawPatterns = [
    { kind: 'pattern_leak', label: '身份证号', re: /(?<!\d)[1-9]\d{5}(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx](?!\d)/g },
    { kind: 'pattern_leak', label: '手机号', re: /(?<!\d)1[3-9]\d{9}(?!\d)/g },
    { kind: 'pattern_leak', label: '统一社会信用代码', re: /\b9[1239][0-9A-HJ-NPQRTUWXY]{16}\b/g },
  ];
  for (const p of rawPatterns) {
    for (const m of text.matchAll(p.re)) {
      recordLeak({
        kind: p.kind,
        entity: p.label,
        matched: m[0],
        placeholder: null,
        index: m.index,
        excerpt: text.slice(Math.max(0, m.index - 15), Math.min(text.length, m.index + m[0].length + 15)).replace(/\s+/g, ' '),
      });
    }
  }

  return {
    ok: leaks.length === 0,
    clean: leaks.length === 0,
    vaultId: loaded.safeId,
    leakCount: leaks.length,
    leaks,
  };
}

/**
 * 显式执行脱敏还原：将外部返回结果中的占位符无损还原为真实实体。
 */
export function desensitizeRestore({ text, vaultId, vaultDir } = {}) {
  if (typeof text !== 'string') {
    throw new Error('desensitizeRestore 需要传入字符串 text');
  }
  const loaded = loadVault(vaultId, vaultDir);
  if (!loaded) {
    throw new Error(`未找到脱敏映射库：${vaultId}`);
  }
  const { data: vault } = loaded;

  // 按占位符长度降序替换，防止前缀碰撞（如 [主体10] 与 [主体1]）
  const sorted = [...vault.entries].sort((a, b) => b.placeholder.length - a.placeholder.length);
  let restoredText = text;
  let replacedCount = 0;

  for (const e of sorted) {
    if (restoredText.includes(e.placeholder)) {
      const parts = restoredText.split(e.placeholder);
      replacedCount += parts.length - 1;
      restoredText = parts.join(e.value);
    }
  }

  // 检查是否残留未识别的类似占位符
  const unresolvedPlaceholders = [];
  for (const m of restoredText.matchAll(/\[(?:主体|自然人|案号|信用代码|证件号|账号|电话|邮箱|金额|实体|甲方|乙方|丙方)[^\]]{0,10}\]/g)) {
    unresolvedPlaceholders.push(m[0]);
  }

  return {
    vaultId: loaded.safeId,
    restoredText,
    replacedCount,
    unresolvedPlaceholders: [...new Set(unresolvedPlaceholders)],
  };
}
