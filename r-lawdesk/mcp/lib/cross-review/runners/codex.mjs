// r-lawdesk · 交叉复核 Runner 适配器：Codex CLI（二期预留接口）
// 设计契约与 antigravity.mjs / zcode.mjs 保持完全一致：
// 二期只需在此补齐 `codex exec --sandbox read-only --output-schema ...` 即可热插拔上线，无需改动上层编排与设置页框架。

import fs from 'node:fs';
import path from 'node:path';

function findCodexBinary() {
  const envBin = String(process.env.LAWDESK_CODEX_BIN || '').trim();
  if (envBin && fs.existsSync(envBin)) return envBin;
  const exts = process.platform === 'win32' ? ['.exe', '.cmd', ''] : [''];
  for (const dir of String(process.env.PATH || '').split(path.delimiter).filter(Boolean)) {
    for (const ext of exts) {
      const p = path.join(dir, `codex${ext}`);
      if (fs.existsSync(p)) return p;
    }
  }
  return '';
}

export const codexRunner = {
  id: 'codex',
  label: 'Codex CLI (codex · 预留)',
  shortLabel: 'Codex',
  status: 'reserved',
  supportsReasoningFlag: true,
  description: '预留 OpenAI Codex CLI 只读复核适配器接口（一期预留，二期接入 codex exec --sandbox read-only）',

  async probe() {
    const bin = findCodexBinary();
    return {
      id: this.id,
      label: this.label,
      status: this.status,
      installed: Boolean(bin),
      available: false,
      version: '',
      bin,
      models: [],
      recommended: { l2: '', l3: '', fallback: '' },
      reason: bin ? '已检测到 codex 命令，该引擎处于预留接口状态（一期暂启用 Antigravity / ZCode）' : '预留扩展引擎接口（二期接入 Codex CLI 只读复核）',
    };
  },

  async run() {
    return {
      ok: false,
      errorCode: 'RUNNER_RESERVED',
      error: 'Codex CLI 复核适配器目前为预留接口（二期开放），请在「设置 → 交叉复核」中选择 Antigravity CLI 或 ZCode CLI',
      durationMs: 0,
    };
  },

  async ping() {
    return {
      ok: false,
      errorCode: 'RUNNER_RESERVED',
      error: 'Codex CLI 复核适配器处于预留阶段，暂不可测试连通',
      durationMs: 0,
    };
  },
};
