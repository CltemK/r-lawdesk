# 检索（第 6 步，可选）：案卷本地全文索引

针对 M/L 档案件：材料多、要质证、要写证据目录或代理词引用页码时，对 `90_转换件/` 建一次本地索引，之后随时查「这句话在哪份证据第几页」。全本地 SQLite，零外发。

引擎移植自尽调工作台（思路源自 SAG-Wiki/SAG2 与 Tencent/WeKnora，均 MIT）：BM25＋精确串两路 RRF 融合 → 查询期扩展（从命中片段抽实体/稀有词再检索，多跳）→ MMR 多样化。实体索引含**证据编号**（证据三/证据3/证据（四）/乙2 归一）、案号、公司名、人名、金额（千分位归一，`1,250.85` 与 `1250.85` 互相命中）。

## 1 建库

```
python scripts/case_search.py build <案件根>          # 首建与增量（按转换件内容哈希，改过的自动重切）
python scripts/case_search.py build <案件根> --rebuild  # 全量重建（换了机器/分词环境）
```

- 库落 `<案件根>/90_转换件/_检索/case.sqlite`；`_` 开头目录（清单/页面图/抽取）不入索引。
- 常法案件 root 传事项文件夹（转换件落事项内 `90_转换件/`，同上）。
- 转换件补了视觉识读、重跑了 OCR 之后，重新 build 一次即可，只重切变更文件。
- 本机无 jieba 时自动退化为字符二元组分词，功能可用；建库与查询须在同一分词环境（不一致时 build 会自动重建并提示）。

## 2 查询

```
python scripts/case_search.py query  <案件根> 违约金 怎么约定的 --top 5
python scripts/case_search.py query  <案件根> 买卖合同里质押担保对应的那笔借款 --rounds 2 --related 1
python scripts/case_search.py query  <案件根> 万分之五 --context 1        # 附前后相邻片段
python scripts/case_search.py query  <案件根> 证据三 质证意见 --json      # 程序消费
python scripts/case_search.py entity <案件根> 证据四                      # 证据编号/案号/公司/人名 → 出现在哪些文件哪页
python scripts/case_search.py entity <案件根> 武汉某某银行
python scripts/case_search.py status <案件根>
```

- `--rounds` 扩展轮数（默认 1；证据链追问用 2）——扩展命中的结果带「↳ 经由扩展」标注，是**线索**不是结论。
- `--related N` 附共享实体的跨文件关联片段（质证、对账场景）；`--context N` 附前后相邻片段。
- 输出每条含：转换件路径、页码、条款、命中片段、原件路径（取自转换件 source 头）。

## 3 纪律

1. 命中片段只用于**定位**；写入事实、证据目录、代理词引用时，回到**原件**按页码核对（本技能三条纪律之一）。OCR `suspect_pages` 页上的数字必须回 `_pages/` 页面图复核。
2. 查本案案卷用本工具；查法条、类案、外部合规依据走 lawdesk-research-analysis，两者不要混。
3. 证据编号按本方证据册口径使用；查询结果里的「证据N」是文本抽取，对方册与本方册可能同号不同物，核对时以册目录为准。
4. 检索库与转换件都不出本机；需要把片段发给外部检索或外部模型时，先过 `desensitize.py`。

出口：`_检索/case.sqlite` 建成，首查询返回预期页码；办案过程中转换件有更新后重跑 build。
