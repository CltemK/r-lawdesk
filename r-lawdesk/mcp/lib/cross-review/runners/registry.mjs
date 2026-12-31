// r-lawdesk · 交叉复核 Runner 注册表
// 统一管理内置与未来扩展的异构复核引擎（Antigravity / ZCode / 预留 Codex 及自定义注册）。

import { antigravityRunner } from './antigravity.mjs';
import { zcodeRunner } from './zcode.mjs';
import { codexRunner } from './codex.mjs';

const RUNNERS = new Map([
  [antigravityRunner.id, antigravityRunner],
  [zcodeRunner.id, zcodeRunner],
  [codexRunner.id, codexRunner],
]);

/** 注册或覆盖一个复核引擎适配器（供二期扩展或单测注入 mock runner）。 */
export function registerRunner(runner) {
  if (!runner || !runner.id || typeof runner.run !== 'function' || typeof runner.probe !== 'function') {
    throw new Error('无效的交叉复核 Runner：必须实现 id / probe() / run()');
  }
  RUNNERS.set(String(runner.id), runner);
}

export function getRunner(id) {
  return RUNNERS.get(String(id || '').trim().toLowerCase()) || null;
}

export function listRunners() {
  return [...RUNNERS.values()];
}

export function runnerIds() {
  return [...RUNNERS.keys()];
}
