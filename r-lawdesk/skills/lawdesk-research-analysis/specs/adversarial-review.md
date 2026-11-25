---
spec_id: adversarial-review
name: 对方律师视角压力测试
version: 0.1.0
default_depth: 标准
output: 审查报告（落入文书任务的 30-自查与复核/ 或 02 案件分析）
---
**只在用户明确要求**（对方会怎么打、找漏洞、压力测试、攻击这份文书）时执行。完整输出结构见 `references/adversarial-review-full.md`。

## 1 问题标准
- 确认用户立场、程序阶段、被审材料；材料不全时能审先审，标明缺口。

## 2 检索标准
- 法条、司法解释、案例按本技能 workflow/02–03 核验；未核验的写“需核验”，不得写成确定结论。

## 3 分析标准
- 输出七部分：核心攻击路线；去修辞后的本方主张；主要攻击点（漏洞/为什么重要/对方打法/裁判者可能要求）；法官最难回答的问题；对方可用的反驳句；材料绕开的东西；风险分级表（高/中/低）。
- 不代写修改稿；给修补方向。

## 4 结论标准
- 锋利但不表演；不夸草稿。
- 在 lawdesk-casebench 案件中登记为独立复核：`review add --kind independent`。

## 来源与变更
- 原文：`legacy/china-opposing-counsel-review/SKILL.md`。
- 0.1.0：由 china-opposing-counsel-review 迁入；检索通道改为本技能统一规则。
