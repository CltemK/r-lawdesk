---
spec_id: filing-forms
name: 立案程序文书（授权委托书、法定代表人身份证明书、送达地址确认书）
version: 0.1.0
renderer: template_fill
template: templates/filing/
audience: 立案庭
checkpoints: []
file_name: "{文书名}_{委托人简称}.docx"
---

# 立案程序文书 Spec

本 Spec 允许 Madman 与 Architect 合并为一张字段核对表，但不得跳过 Judge。

## 1 搜集标准
- 授权委托书：委托人全称、统一社会信用代码、对方当事人、案由、适用程序（一审/二审/执行）、承办律师姓名及电话、代理权限。
- 法定代表人身份证明书：单位全称、法定代表人姓名、职务、签署日期（以最新营业执照/公示信息为准）。
- 送达地址确认书：送达地址、收件人、电话、电子送达方式（邮箱/手机号）、是否同意电子送达。
- 信息边界：**特别授权默认不勾选**；只有客户对每一项特别授权事项明确授权时才勾选相应项。

## 2 架构标准
- 授权委托书、法定代表人身份证明书：沿用模板结构，不增删条款。
- 送达地址确认书：无模板时用 lawdesk_standard 排版，结构为标题、案号、受送达人信息、送达地址与方式、确认声明、签章、日期；如受理法院有官方格式，优先用官方格式。

## 3 起草标准
- 照录，不改写；日期统一格式。

## 4 审查标准
- 字段逐项与营业执照、身份证明、委托合同核对。
- 代理权限勾选与委托合同约定一致。
- 盖章、签字位置清楚；无前案残留信息；页脚为空或仅页码。

## 5 渲染说明
- 授权委托书：`templates/filing/civil-power-of-attorney-template.docx`；占位符 `[委托人名称] [统一社会信用代码] [对方当事人名称] [案由] [第一承办律师姓名] [第一承办律师联系电话] [第二承办律师姓名] [第二承办律师联系电话] [签署日期]`。只有一名律师时，删除第二受托人整段（在 fields 中将该段文字替换为空，并检查空行）。
- 代理权限：模板默认“☑ 一般授权 / □ 特别授权”；改为特别授权时，用 replace 调换勾选符号，并删去未授权事项。
- 法定代表人身份证明书：`templates/filing/legal-representative-identity-certificate-template.docx`；占位符 `[法定代表人姓名] [单位名称] [职务] [签署日期]`。

## 6 随附清单（起诉/执行材料包必出）
- 《盖章签字及补充材料清单》：逐份列明需盖章、签字的文书及位置；需客户补充的证据与身份材料（营业执照复印件、法定代表人身份证复印件、律师执业证及所函等）；用 lawdesk_standard 生成，表格列“材料 ｜ 需要的动作 ｜ 份数 ｜ 责任方 ｜ 状态”。

## 来源与变更
- 完整原文：`legacy/china-civil-filing-materials/SKILL.md`（Core Workflow、Litigation/Enforcement Filing Package、Final Checks）。
- 0.1.0：由 china-civil-filing-materials 的 Filing Instrument Templates 迁入。
