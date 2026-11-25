# 迁移说明：安装本技能后停用哪些旧技能

安装 lawdesk-drafting 后，下列技能的职能已全部迁入。**建议在宿主设置中停用（不必删除，便于回退）**，否则它们会与本技能抢入口：

| 旧技能 | 迁入位置 |
|---|---|
| lawyer-letter | specs/lawyer-letter.md（版式已统一为 lawdesk-standard） |
| china-civil-filing-materials | specs/complaint、enforcement、evidence-catalog、filing-forms、agency-contract + templates/filing/ |
| legal-proposal-generator | specs/service-proposal.md（配套模板已移除，骨架内嵌） |
| litigation-case-strategy | specs/case-strategy.md（第六、七节并入 workflow/04-judge.md）；研判部分并入 lawdesk-research-analysis |
| 律师文书版式规范类技能 | renderers/tokens/lawdesk-standard.json + renderers/lawdesk_standard.py |
| legal-humanize | workflow/04-judge.md + references/ |

**通用版说明**：原个人版曾吸收法律意见书 VI、类案检索报告 VI、债券簿记建档意见书、公众号文章范文等来源；通用版不携带这些母版与范文，相应文书类型改走 `specs/memo.md`（备忘录体）与 `style/02-公众号文章.md` 文风包。

**全体系停用清单**：如配套使用 lawdesk-casebench 套件，见其 `references/system-map.md`；未配套时以本文件为准。

## 回退
任何一份文书效果不如旧技能时：重新启用该旧技能，并把差异（旧技能做对了什么）写进对应 Spec 的"来源与变更"，修正后再停用。
