// r-lawdesk · WP-11 凭据安全保险库（Credential Vault）
// 纯 Node 24 标准库实现，零外部依赖。
// - Windows 优先使用系统 DPAPI（System.Security.Cryptography.ProtectedData, CurrentUser 作用域），
//   经 PowerShell stdin/stdout 传递数据（绝不通过命令行参数暴露明文）。
// - 非 Windows 环境或降级测试模式使用本地 AES-256-GCM（随机 32 字节密钥存 0600 权限文件）。
// - 完全向后兼容旧版明文 JSON：读取时自动识别密文前缀并透明解密，明文原样返回；
//   支持无感迁移（migratePlaintextJson）与前端脱敏展示（maskSecret）。

import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DPAPI_PREFIX = 'enc:dpapi:v1:';
const AES_PREFIX = 'enc:aes256gcm:v1:';

export function defaultVaultKeyPath() {
  const home = process.env.LAWDESK_HOME || path.join(os.homedir(), '.zcode', 'r-lawdesk');
  return path.join(home, '.vault.key');
}

export function isEncryptedValue(value) {
  return typeof value === 'string' && (value.startsWith(DPAPI_PREFIX) || value.startsWith(AES_PREFIX));
}

// ------------------------------------------------------------------ Windows DPAPI 后端

function dpapiProtect(plaintext) {
  const script = [
    '[Console]::InputEncoding = [System.Text.Encoding]::UTF8',
    '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
    'Add-Type -AssemblyName System.Security',
    '$raw = [Console]::In.ReadToEnd()',
    '$bytes = [System.Text.Encoding]::UTF8.GetBytes($raw)',
    '$enc = [System.Security.Cryptography.ProtectedData]::Protect($bytes, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)',
    '[Console]::Out.Write([Convert]::ToBase64String($enc))',
  ].join('; ');

  const out = execFileSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', script],
    {
      input: plaintext,
      encoding: 'utf8',
      windowsHide: true,
      timeout: 15000,
    },
  );
  const b64 = out.trim();
  if (!b64) throw new Error('DPAPI 加密返回空结果');
  return `${DPAPI_PREFIX}${b64}`;
}

function dpapiUnprotect(cipherText) {
  const b64 = cipherText.slice(DPAPI_PREFIX.length).trim();
  const script = [
    '[Console]::InputEncoding = [System.Text.Encoding]::UTF8',
    '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
    'Add-Type -AssemblyName System.Security',
    '$b64 = [Console]::In.ReadToEnd().Trim()',
    '$enc = [Convert]::FromBase64String($b64)',
    '$bytes = [System.Security.Cryptography.ProtectedData]::Unprotect($enc, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)',
    '[Console]::Out.Write([System.Text.Encoding]::UTF8.GetString($bytes))',
  ].join('; ');

  return execFileSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', script],
    {
      input: b64,
      encoding: 'utf8',
      windowsHide: true,
      timeout: 15000,
    },
  );
}

// ------------------------------------------------------------------ 本地 AES-256-GCM 安全降级后端

function loadOrCreateLocalKey(keyPath) {
  const file = path.resolve(keyPath || defaultVaultKeyPath());
  if (fs.existsSync(file)) {
    const buf = Buffer.from(fs.readFileSync(file, 'utf8').trim(), 'hex');
    if (buf.length === 32) return buf;
  }
  const key = crypto.randomBytes(32);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, key.toString('hex'), { encoding: 'utf8', mode: 0o600 });
  return key;
}

function aesProtect(plaintext, keyPath) {
  const key = loadOrCreateLocalKey(keyPath);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${AES_PREFIX}${iv.toString('base64')}:${tag.toString('base64')}:${enc.toString('base64')}`;
}

function aesUnprotect(cipherText, keyPath) {
  const body = cipherText.slice(AES_PREFIX.length);
  const parts = body.split(':');
  if (parts.length !== 3) throw new Error('AES 凭据密文格式损坏');
  const [ivB64, tagB64, ctB64] = parts;
  const key = loadOrCreateLocalKey(keyPath);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(ivB64, 'base64'));
  decipher.setAuthTag(Buffer.from(tagB64, 'base64'));
  const dec = Buffer.concat([decipher.update(Buffer.from(ctB64, 'base64')), decipher.final()]);
  return dec.toString('utf8');
}

// ------------------------------------------------------------------ 公开 API

/**
 * 加密敏感字符串。
 * @param {string} plaintext
 * @param {{ backend?: 'auto' | 'dpapi' | 'fallback', keyPath?: string }} [options]
 */
export function encryptSecret(plaintext, { backend = 'auto', keyPath } = {}) {
  if (plaintext === null || plaintext === undefined) return plaintext;
  const str = String(plaintext);
  if (!str) return '';
  if (isEncryptedValue(str)) return str; // 幂等：已加密则不二次加密

  const useDpapi = backend === 'dpapi' || (backend === 'auto' && process.platform === 'win32');
  if (useDpapi) {
    try {
      return dpapiProtect(str);
    } catch (err) {
      if (backend === 'dpapi') throw err;
      // auto 模式下 DPAPI 不可用时安全降级到本地 AES-256-GCM
    }
  }
  return aesProtect(str, keyPath);
}

/**
 * 解密凭据字符串；若传入为旧版明文字符串则原样透传（向后兼容）。
 * @param {string} value
 * @param {{ keyPath?: string }} [options]
 */
export function decryptSecret(value, { keyPath } = {}) {
  if (typeof value !== 'string' || !value) return value;
  if (value.startsWith(DPAPI_PREFIX)) {
    return dpapiUnprotect(value);
  }
  if (value.startsWith(AES_PREFIX)) {
    return aesUnprotect(value, keyPath);
  }
  // 明文兼容
  return value;
}

/**
 * 返回脱敏尾号供前端设置页展示，绝不暴露完整凭据。
 */
export function maskSecret(value, { keyPath } = {}) {
  if (!value) return '';
  let plain = String(value);
  if (isEncryptedValue(plain)) {
    try {
      plain = decryptSecret(plain, { keyPath });
    } catch {
      return '****（已加密）';
    }
  }
  if (plain.length <= 4) return '****';
  if (plain.length <= 8) return `${'*'.repeat(plain.length - 2)}${plain.slice(-2)}`;
  return `${plain.slice(0, 2)}****${plain.slice(-4)}`;
}

/**
 * 递归加密对象中指定敏感字段（支持顶层键名或点分路径如 "feishu.app_secret"）。
 * 返回新对象，不修改入参。
 */
export function protectObject(obj, sensitiveKeys = [], options = {}) {
  if (!obj || typeof obj !== 'object') return obj;
  const keySet = new Set(sensitiveKeys);
  const walk = (node, prefix = '') => {
    if (Array.isArray(node)) return node.map((item) => walk(item, prefix));
    if (!node || typeof node !== 'object') return node;
    const out = {};
    for (const [k, v] of Object.entries(node)) {
      const fullPath = prefix ? `${prefix}.${k}` : k;
      if (typeof v === 'string' && v.length > 0 && (keySet.has(k) || keySet.has(fullPath))) {
        out[k] = encryptSecret(v, options);
      } else if (v && typeof v === 'object') {
        out[k] = walk(v, fullPath);
      } else {
        out[k] = v;
      }
    }
    return out;
  };
  return walk(obj);
}

/**
 * 递归解密对象中的所有密文值（或指定敏感字段）；旧版明文字段保持原样可读。
 */
export function unprotectObject(obj, options = {}) {
  if (!obj || typeof obj !== 'object') return obj;
  const walk = (node) => {
    if (Array.isArray(node)) return node.map(walk);
    if (!node || typeof node !== 'object') return node;
    const out = {};
    for (const [k, v] of Object.entries(node)) {
      if (typeof v === 'string' && isEncryptedValue(v)) {
        out[k] = decryptSecret(v, options);
      } else if (v && typeof v === 'object') {
        out[k] = walk(v);
      } else {
        out[k] = v;
      }
    }
    return out;
  };
  return walk(obj);
}

/**
 * 将旧版明文 JSON 配置文件中的敏感字段无感原地迁移为密文。
 */
export function migratePlaintextJson(filePath, sensitiveKeys = [], options = {}) {
  const file = path.resolve(filePath);
  if (!fs.existsSync(file)) {
    return { migrated: false, fieldsMigrated: [], filePath: file };
  }
  let raw = fs.readFileSync(file, 'utf8');
  if (raw.charCodeAt(0) === 0xfeff) raw = raw.slice(1);
  const original = JSON.parse(raw);

  const fieldsMigrated = [];
  const keySet = new Set(sensitiveKeys);
  const scanPlain = (node, prefix = '') => {
    if (!node || typeof node !== 'object' || Array.isArray(node)) return;
    for (const [k, v] of Object.entries(node)) {
      const fullPath = prefix ? `${prefix}.${k}` : k;
      if (typeof v === 'string' && v.length > 0 && !isEncryptedValue(v) && (keySet.has(k) || keySet.has(fullPath))) {
        fieldsMigrated.push(fullPath);
      } else if (v && typeof v === 'object') {
        scanPlain(v, fullPath);
      }
    }
  };
  scanPlain(original);

  if (fieldsMigrated.length === 0) {
    return { migrated: false, fieldsMigrated: [], filePath: file };
  }

  const protectedData = protectObject(original, sensitiveKeys, options);
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(protectedData, null, 2)}\n`, 'utf8');
  fs.renameSync(tmp, file);

  return { migrated: true, fieldsMigrated, filePath: file };
}
