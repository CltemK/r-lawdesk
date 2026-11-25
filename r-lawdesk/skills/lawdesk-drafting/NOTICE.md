# 来源与许可说明

## 方法论署名（引用方法，未摘录受版权保护文本）

- 四步写作模型：Bryan A. Garner《Legal Writing in Plain English》所述、源自 Betty Sue Flowers 的四角色写作模型（Madman → Architect → Carpenter → Judge）。本技能文本为重新编写。
- 民事审判方法：邹碧华《要件审判九步法》——诉讼文书 Spec（起诉状、答辩状、上诉状、质证意见、代理词、证据目录）中的要件对照与"八个一致"质检思路参考该方法（见 `references/litigation-qc.md`）。
- 中文去 AI 味与律师文书语言纪律：`references/humanize.md`（文书类型校准与检核清单）、`references/forbidden-expressions.md` 与 `references/language-terminology-check.md`（禁用表达与术语清单）——迁自用户自有技能 legal-humanize，本技能文本为重新编写。
- Workflow × Spec 拆分思路参考小红书作者公开分享。

## 代码移植署名

- `scripts/style_guard.py` 移植自 sloptrim（github.com/seyedehsanhadi/sloptrim，Apache-2.0）的引擎架构（模式目录 → 检测器 → 多样性加权打分 → 分档 → 字符层清洗），并在其上按中文法律文风基准重写了模式目录、打分权重与两个 profile。

## 关于本通用版

- 本副本为去品牌通用版：不携带任何律所标识（VI 母版、红头图、logo）、个人文风语料库与真实案例模板；版式一律走 `renderers/tokens/lawdesk-standard.json` 素版配置，律所与律师信息以占位符（〔律所名称〕〔承办律师〕）呈现，由使用者替换。
- 两套文风量化基准（T1 判决说理语料、T2 公众号实务文语料）以实测统计数值的形式内置在 `scripts/style_guard.py` 的 PROFILES 中；对应原始语料库不随本版分发。
