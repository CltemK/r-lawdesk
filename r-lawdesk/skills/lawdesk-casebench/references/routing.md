# 路由与交接契约

四个超级 Skill 之间只通过“案件目录 + 编号成果”交接。体系总图见 `system-map.md`。

## 1. 数据流

```
原件（只读目录）
  └─ lawdesk-material-prep ──→ 转换件、事实卡、时间轴、主体表、金额表（PR-）；关键事实 FACT-
        └─ lawdesk-research-analysis ──→ 检索成果包（RA-）、分析成果（AA-）；争点立场 ISS-
              └─ lawdesk-drafting ──→ 过程稿（DR-）→ 定稿（FN-）；审查记录（REV-）
lawdesk-casebench：贯穿始终——身份、状态、期限、笔记、失效检测
```

## 2. 交接规则

- **复合任务强制串联**：最终交付物是文书、但依赖未处理材料或新增检索研判的，按 预处理 → 检索分析 → 起草 依次调用，不得由 lawdesk-drafting 的 Madman 阶段静默替代上游（其开工门控与本条对应）。固定表单、纯排版改写、依据已齐备的直接成文任务不受此限。
- 下游引用上游成果写 `artifact_id`，不只写路径；分析成果登记 `--inputs`，上游更新后 `stale` 自动标记失效。
- 事实只从 lawdesk-material-prep 的事实卡或已登记 FACT 进入研判与文书；研判和检索结论不得登记为事实。
- 任何环节发现的新事实线索，交回本工作台登记为 `party_statement` 或 `fact_lead` 笔记，回原件核对后才升为 `material_record`。
- 对外文书只引用原件（证据编号、页码），不出现 FACT-/RA- 等内部编号（lawdesk-drafting 的 verify.py 会拦截）。

## 3. 各超级 Skill 的入口文件

| 超级 Skill | 先读 |
|---|---|
| lawdesk-material-prep | SKILL.md → workflow/01-inventory.md |
| lawdesk-research-analysis | SKILL.md → workflow/01-question.md → 对应 specs/ |
| lawdesk-drafting | SKILL.md → specs/_registry.json → 对应 specs/ → workflow/01-madman.md |

检索来源阶梯、检索账本和核验标准以 lawdesk-research-analysis 为准，本工作台不再重复。
