---
spec_id: dispute-assessment
name: 民商事案件研判
version: 0.1.0
default_depth: 标准
output: AA（通常引用 RA）
---
## 1 问题标准
- 我方地位与目标、程序阶段、分析基准日；用户关心的是“能否起诉/应诉怎么打/胜算/上诉价值/执行可行性”中的哪一个。
- 事实来源：lawdesk-material-prep 事实卡或 lawdesk-casebench 已登记事实；只有口头陈述的，研判结论标“以该事实获得证据支持为前提”。

## 2 检索标准
- 围绕请求权基础、关键要件、证明责任分配、主要抗辩生成检索任务；每个关键要件至少一组类案。
- 核心数据（合同台账、结算、付款）必须来自 lawdesk-material-prep 的核数结果，不引用未核对的汇总数。

## 3 分析标准
- 必备：要件对照表（workflow/04 九项）；分层论证；最坏结果推演（按类案实际判项）；证据缺口与补强清单。
- 证据分层：在案书证可作论证基础；己方内部文件评估被对方援引的风险；当事人口头陈述只用于预判与核查任务。
- 建设工程类常见要件（按需）：合同效力与实际施工人、结算依据（审计与结算的关系）、付款条件、工期与索赔、质量与质保、优先受偿权及其期限。

## 4 结论标准
- 胜诉可能性用区间或定性等级并写明决定性因素，不给无依据的百分比。
- 不写超出书证的自认；口头内情通过风险提示呈现。
- 用户要求调低风险而依据不支持时，坚持或改为附条件表述，并说明理由。
- 需要形成管理层文件时，交 lawdesk-drafting 的 case-strategy Spec。

## 来源与变更
- 原文：`legacy/litigation-case-strategy/SKILL.md` 第一至五节。
- 原文：`legacy/legal-case-analysis/`（SKILL.md、references/、templates/、examples/）。
- 0.1.0：吸收 legal-case-analysis（要件式分析、事实证据映射）、litigation-case-strategy 第一至五节。
