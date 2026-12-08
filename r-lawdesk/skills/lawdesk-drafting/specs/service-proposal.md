---
spec_id: service-proposal
name: 法律服务方案与客户报告（诉讼方案、非诉方案、建议书、咨询报告、客户沟通报告、结案汇报、内部沟通报告、案件分析摘要）
version: 0.1.0
renderer: markdown
template: templates/proposal/
audience: 客户（内部沟通报告、案件分析摘要为团队内部）
checkpoints: [architect]
file_name: "{文档类型}_{客户或项目}.md"
---

# 法律服务方案与客户报告 Spec

## 0 类型选择（先定类型，再用模板）
| 情形 | 类型 | 模板 |
|---|---|---|
| 诉讼/争议案件 + 用户说“方案” | 诉讼服务方案 | `litigation-proposal.md` |
| 非诉项目 + 用户说“方案” | 非诉服务方案 | `non-litigation-proposal.md` |
| 用户**明确说“建议书”** | 法律服务建议书 | `service-proposal.md` |
| 初次咨询后 | 咨询报告 | `consultation-report.md` |
| 多次沟通、复杂案件 | 客户沟通报告 | `communication-report.md` |
| 已结案 | 结案汇报 | `case-closing-report.md` |
| 需同事协助核实 | 内部沟通报告 | `internal-communication-report.md` |
| 刚拿到原始材料 | 案件分析摘要 | `case-analysis-summary.md` |

“方案”不得自动降级为“建议书”。用户明确指定类型时按用户指定。判断因素：案件性质（首要）→ 用户措辞 → 客户阶段 → 呈现目的。各类型的定位、结构要点见 `templates/proposal/doc-types.md`（原文全文），核心模块组合见 `templates/proposal/modules.md`。

## 1 搜集标准
- 客户需求、案件或项目阶段、已掌握事实（带出处）、已形成的分析结论（优先复用 lawdesk-casebench 的 AA- 成果）。
- 对外方案（前三类）需读取 `templates/proposal/team-config.md` 的团队与律所信息；该文件目前为空白示例，**未填写时团队章节保留占位并在交付说明中提示**，不得编造律师履历或律所荣誉。
- 结案汇报：结案方式（判决/调解/和解/撤诉）、履行情况、客户授权条件与最终结果差异，均回结案文书或沟通记录核对。

## 2 架构标准
- 按对应模板结构；删除与本案无关的模板段落，不留空标题。
- 团队章节（仅诉讼方案、非诉方案、建议书）：用户指定主办律师时，从 team-config 提取对应律师的介绍块；律所简介可按项目裁剪。其他五类不设团队章节。

## 3 起草标准
- 段落式叙述为主，少用碎片化小点；事实客观陈述；缺失信息标注“[待确认]”。
- **不预承诺可量化交付物**：取决于对方行为或程序进展的后续工作（反诉、二审、再审、执行异议、追加当事人等），只写“风险提示 + 初步评估 + 如实际发生另行委托、费用另议”，不列具名交付文件清单。

## 4 审查标准
- 类型与用户措辞一致；团队信息无编造。
- 结案汇报如实说明授权条件与结果差异，不淡化。
- 金额、数量、履行状态回原件核对。

## 5 渲染说明
- 默认 Markdown 交付，文件名“文档类型+案件/项目名称”；在案件中放 `10 - 📊 综合报告/`（咨询项目放 `02 - 📝 工作文件/`）。用户要 Word 时，走 **`lawdesk-client` 商业轨**（`@profile client` + `@letterhead` 或长方案 `@cover`/`@toc` + `> [!SUMMARY]` + 无竖线极简表 + `![图注](...)` 插图 + `@sign-default`）渲染并跑 `verify.py --spec lawdesk-client --render 3`。
- 图示：时间轴、主体关系、程序流程、证据链、服务阶段、风险矩阵等，按 `templates/proposal/visualization.md` 的路由规则选可视化技能（默认 legal-visualization），无合适技能时用 Mermaid；图片以案件目录内相对路径插入，紧贴对应段落；外部技能要求的“缺失事实标注”一并保留。

## 来源与变更
- 完整原文：`legacy/legal-proposal-generator/`（SKILL.md、references/modules.md、visualization.md）；原文中原作者本机图片路径规则不适用（见 `legacy/CONFLICTS.md` 第 7 项）。
- 0.1.0：由 legal-proposal-generator 迁入类型选择、模板与写作要求；删除原技能中指向原作者本机路径的图片引用规则。
