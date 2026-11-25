---
name: lawdesk-material-prep
description: 律所材料预处理（四个超级 Skill 之二）。把原始案件材料变成 AI 可读、可检索、可引用的数据：盘点（哈希、页数、文本层、分级、重复件）→ 转换（带页码锚点的转换件，扫描件 OCR 或逐页视觉识读）→ 抽取（事实卡、时间轴、主体表、金额表）→ 核数（自行加总、汇总行勾稽、大小写互核、利息复算、主体代码核对）→ 登记（写入 lawdesk-casebench 的事实与成果）。案卷量大的可对转换件建本地全文检索索引（case_search.py，查“这句话在哪份证据第几页”、主体/案号/证据编号追踪）。凡用户说“看一下这些材料/通读材料/整理证据/做个时间轴/梳理事实/核一下金额/材料太多先处理一下/OCR/把扫描件转文字/做台账/脱敏后再发/建检索索引/这句话出自哪份证据第几页/某主体在案卷里出现在哪”，或上传多份合同、结算书、流水、判决、聊天记录、函件并要求后续分析或起草时，先使用本技能。尽调底稿的批次盘点与本地 RAG 仍按 legal-dd-workflow，转换与抽取按本技能。不用于：法律检索与研判（lawdesk-research-analysis）、起草文书（lawdesk-drafting）。
---

# 律所材料预处理 lawdesk-material-prep

**Workflow × 材料 Spec**：五步流程所有材料相同；不同类别的材料（合同、判决、流水、工程结算……）各有一份 Spec，规定该类材料**必须抽哪些字段、怎么核、有哪些常见陷阱**。

## 一、三条纪律

1. **原件只读，引用回原件。** 转换件、OCR 结果只用于定位和检索；写入事实、对外引用时，以原件页码为准。关键金额、日期、账号、主体名称回看原件图像。
2. **识别不出就说识别不出。** 扫描件无法识读的页写“〔本页无法识读〕”，不得依据文件名、相邻页或常理补写。OCR 结果未经核对的，标“OCR 未核”。
3. **只处理一次，之后复用。** 已有同哈希转换件直接复用；原件哈希变了，转换件与依赖它的事实、成果一并失效（lawdesk-casebench 的 `stale` 会报出）。

## 二、五步流程（细则见 workflow/）

| 步骤 | 读 | 动作 | 产出（在 `90_转换件/`（常法案件在事项文件夹内，以事项文件夹为 root 运行） 下） |
|---|---|---|---|
| 1 盘点 | `workflow/01-inventory.md` | `scripts/inventory.py <案件根>` | `_清单/材料清单.csv`、`材料清单.md` |
| 2 转换 | `workflow/02-convert.md` | `scripts/convert.py <案件根>`；扫描页逐页视觉识读 | 镜像目录的 `*.md` 转换件、`_pages/` 页面图、`_清单/转换报告.json` |
| 3 抽取 | `workflow/03-extract.md` + 对应材料 Spec | 按 Spec 字段逐份抽取 | `_抽取/事实卡.md`、`时间轴.md`、`主体表.md`、`金额表.csv` |
| 4 核数 | `workflow/04-reconcile.md` | `scripts/sums.py` 加总、勾稽、大小写、利息复算 | `_抽取/核数记录.md` |
| 5 登记 | `workflow/05-register.md` | lawdesk-casebench `fact add` / `artifact register --kind prep` | 事实编号、成果编号、案件笔记 |

**规模分档**（决定做到哪一步）：

| 档 | 情形 | 做法 |
|---|---|---|
| S | ≤ 20 份、文本层良好、只为回答一个问题 | 盘点 + 直接阅读相关材料，只抽与问题有关的字段 |
| M | 20–300 份或有扫描件，将要研判或起草 | 完整五步 |
| L | > 300 份、多批次、多会话 | 完整五步 + 分批处理 + 建案卷检索索引（`workflow/06-search.md`）；尽调项目另按 legal-dd-workflow 建本地 RAG |

五步之外可选第 6 步**检索**：对 `90_转换件/` 建本地全文索引（`scripts/case_search.py`，全本地零外发），查「某句话在哪份证据第几页」、按主体/案号/证据编号/金额追踪跨文件出现位置；M 档要质证或写证据目录时也值得建。细则见 `workflow/06-search.md`。

## 三、材料 Spec（`specs/`）

| 类别 | Spec | 典型文件 |
|---|---|---|
| 合同与协议 | `contract.md` | 施工/分包/买卖/借款合同、补充协议、订单 |
| 工程结算与过程资料 | `construction-settlement.md` | 结算书、审计报告、签证单、计量单、工程联系单、验收与竣工文件 |
| 银行流水与付款凭证 | `bank-statement.md` | 流水、回单、对账单、发票 |
| 裁判与仲裁文书 | `judgment.md` | 判决书、裁定书、调解书、仲裁裁决 |
| 函件与会议纪要 | `correspondence.md` | 催告函、工作联系函、会议纪要、邮件 |
| 聊天记录与录音转写 | `chat-record.md` | 微信、短信截图、录音转写稿 |
| 程序与官方文书 | `official-notice.md` | 传票、应诉/举证通知书、受理通知、送达回证、行政决定 |
| 主体与登记资料 | `corporate-registration.md` | 营业执照、工商公示、章程、资质证书 |
| 委托材料 | `engagement-materials.md` | 委托代理合同、授权委托书、所函、费用确认 |
| 咨询记录 | `consultation-record.md` | 咨询录音及转写、电话记录、情况说明 |

信息提取通用原则（原 new-case）：只填材料中明确出现的信息；不确定标 `[待确认]`；同一信息多来源时以权威来源为准（法院文书 > 合同 > 聊天记录）；日期统一 `YYYY-MM-DD`。

类别由盘点清单的“类别猜测”初定，读到内容后以实际为准；一份文件属于多类时，按主要用途选一份 Spec，必要时兼用。新增类别按 `specs/_meta-spec.md`。

## 四、运行环境

- 本机（Claude Code / Cowork）：有 MinerU、PaddleOCR 或含 `chi_sim` 的 tesseract 时，convert.py 自动或按说明调用；大量扫描件时可分给子代理逐批视觉识读。
- Claude.ai 聊天：容器内无中文 OCR 语言包，扫描页由 convert.py 渲染为图片，再**逐页查看图片**识读后写回转换件，注明“视觉识读”。页数较多时分批进行，每批写盘后再继续。
- 外发前脱敏：需要把材料内容发给外部检索或外部模型时，先用 `scripts/desensitize.py` 按映射表替换当事人名称、身份证号、账号等，映射表只留本机。

## 五、交付

- 在 lawdesk-casebench 案件中：产出全部落 `90_转换件/`（常法案件在事项文件夹内，以事项文件夹为 root 运行），按第 5 步登记；回复里只给摘要（份数、需人工核对项、发现的矛盾与缺口），不整段贴转换件。
- 不在案件中：在 `/home/claude/<事项>/` 按同样结构处理，最后把 `_抽取/` 下的表格与核数记录打包交付。

## 文件索引

| 路径 | 内容 |
|---|---|
| `workflow/01…05` | 五步细则（06 为可选的检索环节） |
| `specs/` | 10 类材料 Spec、`_meta-spec.md`、`_registry.json` |
| `references/output-tables.md` | 事实卡、时间轴、主体表、金额表、核数记录的格式 |
| `scripts/inventory.py` `convert.py` | 盘点、转换 |
| `scripts/sums.py` | 加总、勾稽、大小写、利息复算 |
| `scripts/text_window.py` | 长文件计数定位与窗口截取 |
| `scripts/case_search.py` | 案卷本地全文检索：build 建索引（增量）、query 多跳查询、entity 主体/案号/证据编号追踪（`workflow/06-search.md`） |
| `scripts/desensitize.py` | 可逆脱敏 |
| `scripts/build_evidence_bundle.py` | 证据册组装、插页改号、标签校验（`references/evidence-bundle.md`） |
