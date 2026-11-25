# 第五步 成果

## 成果包
- 检索：`python3 scripts/ra_init.py --case <案件根> --kind research --title "……"` 建立 `03_研究与分析/RA-NNNN_标题/`（常法案件落事项 `02_律师工作/` 或 `04_专项意见/`），内含 `问题卡.md`、`检索账本.md`、`结果.md`（入选材料清单）、`原始响应/`（去除账号凭据后的数据库返回，便于复核）。
- 分析：`--kind analysis` 建立 `03_研究与分析/AA-NNNN_标题/`（诉讼：AA 与 RA 同目录），内含 `要件对照表.md`、`结论卡.md`。
- 完成后用 lawdesk-casebench 登记：`bench.py artifact register --kind research|analysis --path <主文件> --title … [--inputs RA-…,PR-…]`；把成果挂到争点：`issue link --issue ISS-… --ref RA-…`，并更新争点立场 `--position`。
- 笔记：`note --type strategy`（形成策略或口径时）或 `qa`，只写结论摘要与成果路径。

## 交付形态（按用户目标选择，不必每次出正式报告）
| 形态 | 模板 |
|---|---|
| 分析底稿（供 lawdesk-drafting 或团队使用） | `legacy/legal-case-analysis/references/analysis-engine-boundary.md` 第四节“法律分析底稿”九部分 |
| 简版咨询答复 | `templates/simple-consultation-answer.md` |
| 内部分析报告 | `templates/legal-analysis-report.md` |
| 客户说明版 | `templates/client-summary.md` |
| 检索任务清单 | `templates/legal-research-query-list.md` |

长期、多轮迭代的案件：按 `legacy/legal-case-analysis/references/iteration-context.md` 的分层与迭代原则，并以 lawdesk-casebench 的笔记与失效检测接续。

## 回复用户
- 结论先行：简要结论、主要依据（标注效力层级与核验状态）、主要风险、需确认事项。
- 标准档以上在末尾附账本摘要（通道、查询组数、入选数、零命中、限制）；用户要求透明过程时给完整账本。
- 正式报告附“审查三问”：对立定性检索了没有；每路查询词与执行中的改动是否可见；被引用材料是原文还是摘要。

## 不在案件中
在 `/home/claude/<事项>/` 按同样结构生成，把结论卡与账本作为交付物。
