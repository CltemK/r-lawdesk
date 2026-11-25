---
name: lawdesk-research-analysis
description: 律所法律检索与分析（四个超级 Skill 之三）。深入研究法律问题、找到可靠依据并形成有边界的判断：问题卡与定性矩阵 → 按来源阶梯检索法规与类案（LawMCP：AlphaLawyer/威科先行；官方网站；网络）并记检索账本 → 三层筛选与全文核验 → 要件式分析、证明责任、抗辩与分层、最坏结果校准 → 检索成果包（RA）与分析成果（AA）。凡用户问“这个案子怎么看/能不能起诉/胜算如何/对方这样主张站得住吗/查一下法条/找类案/新司法解释对本案有什么影响/这样操作算不算隐性债务/这个方案合规吗/站在对方律师角度挑毛病/查一下这家公司涉诉失信情况”时使用。正式对外报告（备忘录、类案检索报告 VI、应诉方案）先由本技能完成检索研判、形成 RA/AA 成果，再交 lawdesk-drafting 成文——是先后衔接，不是二选一；材料的转换与事实抽取交给 lawdesk-material-prep。
---

# 律所法律检索与分析 lawdesk-research-analysis

**Workflow × 研究 Spec**：五步流程所有研究任务相同；不同任务类型各有一份 Spec，规定这类任务**检索到什么程度、分析用什么框架、结论写到什么边界**。

## 一、三条纪律

1. **只用一手依据。** 法条读现行有效原文并核对条号、施行日、溯及力；案例读裁判全文，不用数据库摘要、AI 摘要或转载标题做论证。未核验写“未核验到”，不写“没有”。
2. **支持、反对、边界三类材料都要找。** 未找到反向材料写“本次检索未发现”，不写“没有相反裁判”。
3. **结论有边界。** 每个判断写明依据的事实、前提和支撑强度；事实不清时按不同假设分别给结论；风险按“法院最坏会怎么判”校准，不按“理由在法理上成不成立”。

## 二、五步流程（细则见 workflow/）

| 步骤 | 读 | 产出 |
|---|---|---|
| 1 问题 | `workflow/01-question.md` | 问题卡（可裁判的一句话、法律关系、程序阶段、新旧法连接点、检索截止日）；标准及以上任务加定性矩阵 |
| 2 检索 | `workflow/02-search.md` + Spec | 检索计划与检索账本（通道、查询式、命中数、取回数、零命中） |
| 3 核验 | `workflow/03-verify.md` | 入选材料清单（效力标签、全文核验状态、支持/反对/边界） |
| 4 分析 | `workflow/04-analyze.md` + Spec | 要件对照表、分层论证、风险校准、结论卡 |
| 5 成果 | `workflow/05-deliver.md` | RA-/AA- 成果包，登记到案件；需要成文时交 lawdesk-drafting |

**深度分档**（先定档，再动手；细则见 `legacy/legal-case-analysis/references/report-depth-control.md`）：

| 档 | 何时 | 做法 |
|---|---|---|
| 简答 | 单一问题、事实清楚、内部参考 | 问题卡压缩为一句；核验关键条文；结论 + 依据 + 前提，Spec：`quick-answer` |
| 标准 | 案件研判、类案检索、合规判断 | 完整五步；检索计划执行前展示给用户 |
| 交付级 | 结论将写入对外文书、提交法院或报审 | 标准档 + 查询计划经用户确认 + 抽样复现一两条引用 + 独立来源交叉验证 |

## 三、研究 Spec（`specs/`）

| 任务 | Spec |
|---|---|
| 法规检索与条文核验（含新法、司法解释对本案影响） | `law-verification.md` |
| 类案检索与裁判规则归纳 | `case-search.md` |
| 民商事案件研判（起诉/应诉/上诉评估、胜诉风险、证据缺口） | `dispute-assessment.md` |
| 非诉、交易与合规风险判断（含数据合规） | `transaction-compliance.md` |
| 政府隐性债务认定（财政部 57 个问责典型案例） | `hidden-debt.md` |
| 对方律师视角压力测试 | `adversarial-review.md`（**仅用户明确要求时**） |
| 主体公开信息核验（登记、涉诉、失信、处罚） | `entity-check.md` |
| 简版咨询答复 | `quick-answer.md` |
| 刑事案件研判 | `criminal-assessment.md` |

一个问题涉及多个 Spec 时（如研判中需要类案），以主任务的 Spec 为准，按需调用其他 Spec 的检索或核验标准。

## 四、检索通道

1. **LawMCP**（AlphaLawyer / 威科先行）：首次调用前读 `references/channels/lawmcp.md` 与 `lawmcp-tool-contract.md`；数据源由用户选择，不得代选；**下载原始裁判文书会消耗平台额度，须当次征得用户同意后再执行（不使用任何常备授权），并在检索账本中登记**。
2. **官方网站**：`references/channels/official-sources.md` 列出的立法、司法、监管与登记网站，用于核对条文效力、案例身份与主体信息。
3. **网络检索**：只作线索，须回溯到 1 或 2 的原始来源。

当前环境未连接的通道，在检索账本中写 `not_available` 及替代方式，不得声称已查询。材料内容需外发检索时，先经 lawdesk-material-prep 的 `desensitize.py` 脱敏，只发检索所需的最小信息。

## 五、与其他超级 Skill 的衔接

- **输入**：lawdesk-casebench 的 `brief`（争点、已登记事实、已有成果）；lawdesk-material-prep 的事实卡、时间轴、金额表。已有有效的 RA/AA 成果先复用，失效的说明后重做。
- **输出**：诉讼与专项：检索成果包（RA）与分析成果（AA）均放 `03_研究与分析/`；常法无研究目录，成果落所服务事项的 `02_律师工作/` 或 `04_专项意见/`，用 `scripts/ra_init.py` 建包、lawdesk-casebench `artifact register` 登记；分析成果以 `--inputs` 写明所依据的 RA/PR 成果。
- **成文**：用户要正式文件时，先完成本技能五步流程并登记 RA/AA 成果，再把结论卡与要件对照表交给 lawdesk-drafting 成文（备忘录、类案检索报告 VI、应诉/处置方案、法律意见书 VI），在其任务单中引用成果编号。检索研判未完成的，不以“直接让 lawdesk-drafting 写”替代本步骤。

## 文件索引

| 路径 | 内容 |
|---|---|
| `workflow/01…05` | 五步细则 |
| `specs/` | 9 份研究 Spec、`_meta-spec.md`、`_registry.json` |
| `templates/` | 问题卡、检索账本、要件对照表、结论卡 |
| `references/channels/` | LawMCP 使用规范与工具契约、官方来源清单 |
| `references/domain/hidden-debt/` | 隐债认定方法、57 案索引与全文 |
| `references/adversarial-review-full.md` | 对方律师审查的完整输出结构 |
| `scripts/ra_init.py` | 在案件中建立 RA/AA 成果包骨架 |
