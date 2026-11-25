# CHANGELOG

## 0.4.0（2026-11-13）
- 新增 `scripts/case_search.py`：案卷本地全文检索（针对案卷量大的诉讼案件），引擎移植自尽调检索模块 rag_index.py（思路源自 SAG-Wiki/SAG2 与 Tencent/WeKnora，均 MIT，只借检索思路不引代码栈）。四个子命令：build（对 `90_转换件/` 建索引，按转换件内容哈希增量，库落 `_检索/case.sqlite`）、query（BM25＋精确串 RRF 融合 → 查询期多跳扩展 → MMR 多样化，带页码/条款/命中片段/原件路径，扩展命中标注 via 来源）、entity（主体/案号/**证据编号**/人名按文件分组追踪）、status。实体规则移植并增强：证据编号（证据三/证据3/证据（四）/乙2 归一为 证据N）、诉讼角色人名（原告/被告/证人/项目经理等）、金额千分位归一（1,250.85 与 1250.85 互相命中）。零依赖可跑（jieba 缺失自动回退字符二元组；建库与查询分词环境不一致时 build 自动重建）。
- 新增 `workflow/06-search.md`：检索环节细则——何时建（M 档质证/证据目录起步，L 档必建）、用法、纪律（命中只用于定位，引用回原件核对页码；与 lawdesk-research-analysis 的分工）。
- `SKILL.md`：规模分档 L 行与第 6 步说明、文件索引补脚本行、description 补触发词；`evals/evals.json` 补 2 条触发用例、2 条质量断言。

## 0.3.0（2026-10-21）
- 新增 `scripts/build_evidence_bundle.py`：证据册（证据材料汇总 PDF）组装与维护，四子命令 build（按清单组装：扫描件可剔空白页、照片页、视频 ffmpeg 抽帧、Excel 重排表格防列拆散）／insert（向用户调整过的册子插页并顺延改号，兼容"第N页"与"第 N 页"两种标签）／strip（按页位删除页码标签，只删文本不动图像，正文交叉引用不受影响）／check（校验标签与页位一致，支持封面偏移）。源自某产品责任纠纷案实践。
- 新增 `references/evidence-bundle.md`：证据册组装方法——纯整合版/正式版取向、按证明对象排序、逐张看图再写证明目的、页码默认不写进 PDF（交用户用 WPS 按视觉方向贴底添加，2026-10-21 用户明确）、与 lawdesk-drafting evidence-catalog 的页码联动。
- `SKILL.md` 文件索引补脚本行；`evals/evals.json` 补 2 条触发用例、2 条质量断言（标签校验一致、证明目的逐张看图）。

## 0.2.1（2026-10-19）
- `workflow/02-convert.md` 新增第 6 步 OCR 量化质检：三判据（页数不一致／整页空文本／乱码占比>1%）不通过页记入 `_清单/转换报告.json` 的 `suspect_pages`，下游引用这些页关键数字必须回看页面图复核；A 级材料每份至少抽 5 处金额/日期/主体/编号与页面图比对。质检落点为本体系的转换报告与页面图机制。
- `evals/evals.json`：新增 2 条质量断言（三判据质检与 suspect_pages 登记、A 级关键数字抽核）。

## 0.2.0（2026-09-28）
- 全盘核查：新增 engagement-materials、consultation-record 两类 Spec；信息提取通用原则；官方文书发文日期识别规则与 scripts/date_prefix.py（默认演练，用户要求才改名）；答辩期计算提示更正；原文存档于 legacy/。
## 0.1.0（2026-09-24）
- 首版。五步流程（盘点→转换→抽取→核数→登记）× 8 类材料 Spec。
- 脚本：inventory.py（盘点、哈希去重、文本层识别、分级初判）、convert.py（带页码锚点的转换件；扫描页转图片待视觉识读或 OCR；Excel 公式无缓存值标注）、sums.py（加总、勾稽、大小写、分段利息）、desensitize.py（可逆脱敏）、text_window.py（沿用 legal-dd-workflow）。
- 吸收：legal-dd-workflow P2 底稿处理与 OCR 核校、legal-case-analysis 事实证据抽取、litigation-case-strategy 数据回核、new-case 官方文书日期识别、CaseBench 材料分级。
