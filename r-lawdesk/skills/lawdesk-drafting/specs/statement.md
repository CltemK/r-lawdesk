---
spec_id: statement
name: 声明书、承诺书、授权书（非诉讼）、确认函
version: 0.2.0
renderer: lawdesk_standard
layout_profile: contract
template: renderers/tokens/lawdesk-contract.json
audience: 接收方（交易对方、监管机构、银行等）
checkpoints: []
style_profile: client
file_name: "{文书名称}_{出具方简称}.docx"
---

# 声明书、承诺书、授权书 Spec

诉讼中的授权委托书用 filing-forms。

## 1 搜集标准
- 出具方全称、统一社会信用代码或身份证号；接收方；声明或承诺的具体事项及其依据；有效期；接收方是否有指定格式（有则按其格式）。
- 信息边界：出具方未确认的事实不写入声明；承诺事项以出具方能够控制的行为为限。

## 2 架构标准
- 标题 → 致：接收方（如有）→ 出具方信息 → 声明/承诺/授权事项（逐项编号）→ 有效期与效力范围 → 出具方签章与日期。

## 3 起草标准
- 每项事项具体到对象、范围、期限；授权书写明授权范围、是否可转委托、期限。
- 不写“保证所提供材料真实、准确、完整”之外的泛化保证，除非接收方要求。

## 4 审查标准
- 事项与出具方提供的依据一致；签章主体与出具方一致；日期、有效期明确。

## 5 渲染说明
- 走 **`lawdesk-contract` 合同/声明轨**（`@profile contract`，黑体标题 + 仿宋正文 + Times New Roman，无律所红头、无律所落款）；`# 声明书`；`@to 致：……`；事项用编号段落或 `- ` 悬挂列表；签章用 `@sign`（写出具方名称与日期，自动防孤页）或 `@sign-party`；出厂跑 `verify.py --spec lawdesk-contract --render 3`。

## 来源与变更
- 原文：`legacy/ying-chu-legal-doc/SKILL.md` 适用范围。
- 0.1.0：由 ying-chu-legal-doc 适用范围（声明书、承诺书、授权书）迁入。
- 0.2.0（2026-12-05）：切换至 `lawdesk-contract` 轨。
