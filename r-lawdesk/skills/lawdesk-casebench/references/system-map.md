# 律所案件工作台 Skill 体系总图

## 四个超级 Skill（覆盖案件工作完整生产链）

| # | 超级 Skill | 管什么 | 产出落点 |
|---|---|---|---|
| 01 | **lawdesk-casebench** 案件管理 | 建案与托管、案件身份与状态、笔记、期限、路由、收工交接 | matter.json、_case_state.json、00-案件笔记.md |
| 02 | **lawdesk-material-prep** 材料预处理 | 盘点、转换、抽取、核数、登记；脱敏 | `90_转换件/`（常法在事项文件夹内）（PR-） |
| 03 | **lawdesk-research-analysis** 法律检索与分析 | 问题卡、检索账本、核验、要件分析、风险校准、对抗审查、主体核验 | 诉讼/专项 `03_研究与分析/RA-…与AA-…`（常法落事项 `02_律师工作/` 或 `04_专项意见/`） |
| 04 | **lawdesk-drafting** 文书生成 | Garner 四步 × 文书 Spec × Renderer × 律所母版模板 | `05_法律文书/<文书名-NNN>/` → `定稿/`（专项 `04_文书与交付/`，常法事项内 `02_律师工作/`、律师函事项在 `05_律师函/`）（DR-/FN-） |

每个超级 Skill 内部都是 **Workflow（怎么做，稳定）× Spec（做到什么程度，按类型切换）**；新增能力只加 Spec，不改 Workflow。

## 保留的专项工具（由超级 Skill 按需调用，也可单独使用）

| 技能 | 用途 |
|---|---|
| contract-review | 合同审查批注/修订（批注模式或修订模式） |
| legal-dd-workflow | 尽调项目全流程；材料转换与抽取按 lawdesk-material-prep，项目用 lawdesk-casebench `--type non-litigation` 托管 |
| legal-visualization | 关系图、流程图、时间轴、证据链图 |

## 应停用的旧技能（职能已并入；停用而不删除，便于回退）

| 旧技能 | 并入 |
|---|---|
| new-case | lawdesk-casebench |
| lawyer-letter、china-civil-filing-materials、legal-proposal-generator、vi-case-research-report、artifact-template-vi、bond-bookbuilding-opinion、chinese-legal-doc-template、legal-humanize、cn-legal-wechat | lawdesk-drafting |
| lawmcp-legal-research、legal-case-analysis、hidden-debt-case-analysis、china-opposing-counsel-review | lawdesk-research-analysis |
| litigation-case-strategy | 研判部分 → lawdesk-research-analysis；方案成文与修改自查 → lawdesk-drafting |

回退：某项效果不如旧技能时，重新启用旧技能，把差异写进对应 Spec 的“来源与变更”，修正后再停用。

## 搁置事项
- 服务方案团队配置（lawdesk-drafting `templates/proposal/team-config.md`）：暂保留空白，对外方案的团队章节保留占位。
