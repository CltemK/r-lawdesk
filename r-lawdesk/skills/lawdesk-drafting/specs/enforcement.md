---
spec_id: enforcement
name: 强制执行申请书（含要素式）
version: 0.2.0
renderer: lawdesk_standard
layout_profile: litigation
template: renderers/tokens/lawdesk-litigation.json
audience: 执行立案法官
checkpoints: []
style_profile: litigation
file_name: "强制执行申请书_{被执行人简称}_v{n}.docx"
---

# 强制执行申请书 Spec

## 0 前置
- 与起诉材料严格分开；执行阶段不增加生效文书未确定的实体请求。
- 不推断执行法院、生效日期、本金、利息、财产线索，未知项保留可见占位。

## 1 搜集标准
- 必备：生效法律文书（类型、制作机关、文号、生效日期、判项原文）；送达与生效证明；履行情况（已付金额、日期）；利息计算依据；保全情况；财产线索；受理法院要求（是否有官方要素式表格）。
- 信息边界：执行阶段不得增加生效文书未确定的实体请求；文书未写明的事项列为“待确认”，不写入申请事项。

## 2 架构标准
- 固定结构：标题 → 申请人 → 被申请人 → 申请执行事项（逐项）→ 执行依据（文书类型、机关、文号、生效日期、判项）→ 事实与理由（未履行或未全部履行、计算依据、已知保全和财产线索）→ 此致 → 附件清单 → 申请人（盖章）→ 日期。
- 金额项分列：本金、利息（含迟延履行期间加倍部分，按判项和法律规定分别计算）、诉讼费、保全费及其他；写明计算截止日；无依据的金额写 `[待计算]`。
- 要素式：有法院官方表格时用官方表格；无官方表格时按录入结构出草稿，并标注“待按受理法院表格确认”，不得称为法院规定格式。

## 3 起草标准
- 申请事项严格对应判项原文，不改写实体内容。
- 事实与理由简短，重点是履行情况和计算方法。

## 4 审查标准
- 申请事项与判项逐项比对一致；金额计算可复现（公式、区间、利率、天数）。
- 申请执行期间是否届满已核（自生效文书确定的履行期限届满之日起算），有疑问在交付说明中提示。
- 附件清单与实际附件一致。

## 5 渲染说明
- 走 **`lawdesk-litigation` 诉讼轨**（`@profile litigation`，黑体标题 + 仿宋正文 + Times New Roman）；申请主体信息用 `@meta`（自动首行缩进 2 字符）；结尾 `@meta 此致` 首行缩进 2 字符、`@meta XX 人民法院` 顶格无缩进；一般债务利息与迟延履行加倍部分债务利息须附管道表格分项列明区间、基数、利率、天数与金额；出厂跑 `verify.py --spec lawdesk-litigation --render 3`。

## 来源与变更
- 完整原文：`legacy/china-civil-filing-materials/SKILL.md`；统一录入结构 `references/filing-intake-schema.md`。
- 0.1.0：由 china-civil-filing-materials 的 Enforcement Filing Package、Enforcement Application Drafting 迁入。
- 0.2.0（2026-12-05）：切换至 `lawdesk-litigation` 诉讼版式轨，强化利息分段附表核算要求。
