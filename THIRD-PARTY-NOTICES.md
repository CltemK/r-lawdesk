# 第三方组件与来源说明（THIRD-PARTY NOTICES）

本仓库的插件代码（`lawdesk-pro/`、`r-lawdesk/mcp`、`ui/`、`scripts/`）以 MIT 许可发布（见 LICENSE）。
构建产物中打包了以下第三方组件，各组件许可以其原始许可为准：

- `@modelcontextprotocol/core`、`@modelcontextprotocol/ext-apps` —— MIT
- `@modelcontextprotocol/client` —— Apache-2.0（https://spdx.org/licenses/Apache-2.0.html）
- `zod`、`jose` —— MIT
- `esbuild`（构建工具，不随产物分发）—— MIT
- `Inter Variable`（Latin 子集）与 `JetBrains Mono Variable`（Latin 子集）字体（`ui/fonts/`，构建时内联进 `dist/board.html`）—— SIL Open Font License 1.1（OFL-1.1）
- 面板 UI 的线描图标为 lucide（ISC）风格的自行绘制路径
- 看板视觉参考 open-claude-ui（MIT, Copyright (c) 2026 Caho1），出处见 `ui/board.html` 头注释
- 会话统计条（`lawdesk-pro/src/inject/stats-bar.js`、`lawdesk-pro/src/host/session-stats.mjs`）的统计口径与输入框锚定方法
  参照 zcode-token-bar（MIT, Copyright (c) 2026 Angelholl, https://github.com/Angelholl/zcode-token-bar），
  其胶囊表达又参照 DeepSeek Harness StatsPills（MIT, Copyright (c) 2026 DeepSeek）；代码为重写
- AI 额度各家接口口径参照 zcode-fox-widget（pigeon189）的公开实现，代码为重写

随插件分发的通用版技能（`r-lawdesk/skills/`）各自在其目录内的 `NOTICE.md` 声明方法来源与许可，
其中包括：`lawdesk-drafting/scripts/style_guard.py` 移植自 sloptrim（Apache-2.0）；
Garner 四步写作模型、邹碧华《要件审判九步法》等为方法引用（文本重写、无原文摘录）；
部分参考来源为 MIT 或 CC BY-NC 授权方，按对应 NOTICE 所载口径使用。

若你再分发本仓库，请一并保留本说明文件。
