---
name: lawdesk-drafting
description: 文书生成与去 AI 味文风唯一入口（第 0 步定档 → Garner 四步 Workflow × Spec × Renderer × Template）。覆盖诉讼文书（T1-A litigation）、商业/常法文书（T1-B client）、微信/邮件回复（T1-C chat）、公众号文章（T2 public）及合同起草。涉及具体案件或待查依据时先走 lawdesk-casebench / lawdesk-material-prep / lawdesk-research-analysis；已有合同审查走 contract-review（建议先调 workflow_brief 按需读取，不整份预载）。
---

# 文书生成 lawdesk-drafting

**Workflow × Spec = 文书；Renderer × Template = 成品。**

- **Workflow**（`workflow/`）管“怎么做”：狂想者 → 建筑师 → 木匠 → 法官，所有文书相同，相对稳定。
- **Spec**（`specs/`）管“做到什么程度才算好”：每类文书一份，分别规定搜集、架构、起草、审查四个阶段的标准。
- **Renderer**（`renderers/`）管“生成文件”；**Template**（`templates/`、`renderers/tokens/`）管“格式”。多个 Spec 可共用一个 Renderer 和 Template。

新增文书只需新增 Spec（必要时加 Template），按 `specs/_meta-spec.md` 编写，不改 Workflow。

## 一、三档执行路径（先定档，再动手）

| 档位 | 适用载体 | 做法与目录 | 审查与机检 |
|---|---|---|---|
| **L1 极速通道** | 微信回复、日常邮件、短答复（≤600 字）、固定表单（授权委托书/法代证明书等） | **不建工作底稿目录、不写 `00-任务单.md`、不存 `v1/v2/v3`**；主会话一次直出（表单直接填模板） | 按 `style/01-对外沟通.md` 第五节心智自检（无 AI 作业腔、无大白话、无“它”指代法人、无内部编号）；**免跑 `style_guard` 日志落盘** |
| **L2 常规通道** | 常规备忘录、律师函、简式意见书、一般起诉状/答辩状、常规合同（通常 ≤3000 字） | 合并搜集与架构（思路清晰直接成稿，复杂时留 1 页 `构思提纲.md`）；**主会话一次成稿**；不建四层嵌套子目录，只需工作稿 + `定稿/` | **1 轮实质核对**（主会话核事实/数据/法条 + 去 AI 味终读）+ **定稿前 1 次机检**（`style_guard.py` + `verify.py` + 渲染图抽检） |
| **L3 重案通道** | >3000 字重大意见书、提交法院的类案检索报告、重大应诉/报审方案、长尽调/复杂诉讼文书 | 精简目录 `底稿/`（蓝图 + 工作稿）+ `定稿/`；仅多条重大路线分歧时停等确认蓝图；>3000 字可按需派 `draft-writer` | **最多 1 轮实质把关**（主会话核对 **或** 1 次隔离审查，**二选一不叠加**）+ **1 轮出厂机检**（`style_guard` + `verify.py` + 首页/表格页/末页渲染图） |

**版本留存原则**：内部自改直接覆盖工作稿，不按每次改错字拆出 `v1/v2/v3`；只有**已对外发出**或**用户手工改过**的稿件锁定基线，再改另存新版本。

**开工三步**：
1. **定目标（T1/T2）**：读 `style/00-目标识别.md`，定四档：`T1-A 诉讼文书（litigation）`、`T1-B 商业/常法文书（client）`、`T1-C 即时沟通（chat）`、`T2 公众号（public）`。合同正文不走文风 DNA。
2. **识别 Spec**：查 `specs/_registry.json`（grep 定位，不通读）并读对应 `specs/<spec_id>.md`。
3. **定位落点**：L1 直接回复或落事项目录单文件；L2/L3 落 `05_法律文书/`（专项 `04_文书与交付/`，常法在事项 `02_律师工作/`，律师函在 `05_律师函/`），定稿入 `定稿/`。

四步细则见 `workflow/01-madman.md` ~ `04-judge.md`（按档位合并裁剪）。

## 三、Renderer 与 Template

按 Spec 的 `renderer` 字段选：`lawdesk_standard`（从零排版）/ `template_clone`（用户自备品牌母版）/ `template_fill`（固定表单）/ Markdown 直出。命令、模板清单与版式令牌见 `references/manifest.md`。

交付前运行 1 次 `python3 renderers/verify.py out.docx --render 3`（`lawdesk_standard` 加 `--spec lawdesk-standard`，全部通过无 error）：渲染预览自动落系统 `%TEMP%/lawdesk-verify/`（自动覆盖首页与末页，24 小时自动清理），终端直接看结论，**严禁在案件目录新建 `_logs/`、`render_v*` 或复制 PNG 预览图**；**不得修改 `templates/` 中的母版文件**。

## 四、全局规则（所有 Spec 共同适用）

1. 事实只取自原件和用户确认的内容；当事人口头陈述不写成对外事实；推断不写成事实。缺失项用 `[待补充]` 或 `需确认：……` 明示，不补猜。
2. 法条写全称和条号，逐条回核现行有效版本；案例写法院、案号、日期，须读过全文；未核验写“未核验到”（仅限内部底稿/检索账本，对外正文按 `style/03-去AI味守则.md` 转换）。
3. 金额、日期、主体、统一社会信用代码回原件核对；金额自行加总，不照抄汇总行。
4. 对外文书不出现 FACT-/ISS-/RA- 等内部编号、工具名称、对话过程。
5. 用户在 Word 中改过的稿件是新基线；再修改时另存新版本，不用旧稿覆盖。声称“已修改”前在成稿中逐条检索确认。
6. 页脚：`lawdesk_standard` 生成的文书页脚只放“第 X 页 共 Y 页”；律所、律师、日期只放落款（标准落款 `@sign-default`：〔律所名称〕 / 承办律师：〔承办律师〕 / 日期，占位符在 `renderers/tokens/lawdesk-standard.json` 的 `signature.default` 中按使用者替换）。落款不得单独落在末页、落款各行不得断页——渲染器按令牌 `signature.keep_with_prev` 以 keepNext 链与前方正文绑定，verify 有对应审计项。合同、声明书等由当事人签署的文书用签署页，不用律所落款。用户自备母版时保留母版自带页眉页脚。
7. 文风与去 AI 味：**除合同正文外，全部走 `style/`**——第 0 步按 `style/00-目标识别.md` 定四档：`T1-A 诉讼文书（litigation）`、`T1-B 商业/常法文书（client）`、`T1-C 即时沟通（chat）`、`T2 公众号（public）`。起草读 `style/01-对外沟通.md` 或 `style/02-公众号文章.md`；交付前统一以 `style/03-去AI味守则.md` 为唯一判据，并用 `scripts/style_guard.py --profile litigation|client|chat|public` 实测（词表自动读取 `references/forbidden-expressions.md`，内置四档量化基准），再做一次“客户视角脱 AI 味终读”。**合同与协议正文（`contract-drafting`、`agency-contract`）不适用文风体系**，但随附的合同审查意见、发客邮件适用 T1-B/T1-C；用户当次指定其他规范的，以用户指定为准并在任务单记录偏离。

   **`style/03-去AI味守则.md` 是中文法律写作与去 AI 味的唯一判据**（已合并原 `humanize.md`、`ai-tells-cn.md`、`language-terminology-check.md`），与其他技能通用写作清单冲突时，以守则为准。

8. **首页页眉（红头）**：**出具给客户的短文书**加首页红头——法律意见书、法律咨询备忘录、法律分析意见、律师函、短案例检索报告、给客户的处置/应诉方案。
   **不加**：提交法院的诉讼文书（起诉状、答辩状、代理词、执行申请）、当事人签署的文书（声明书、承诺书、授权书、委托代理合同）、合同与协议、表单类（证据目录、法代证明书、送达地址确认书），以及**有独立封面的长报告**（长检索报告、尽调报告）。

   - 走 `lawdesk_standard` 的（备忘录、律师函、方案）：在文书 Markdown 抬头区写**一行** `@letterhead`（整篇一次，写在 `# 标题` 之后 `@to/@meta` 之前或之间均可）；**再写一行 `@runninghead <文书类型>`** 指定续页页眉的标识。
   - 走 `template_clone` 且使用用户自备母版的：**母版自带页眉，不要再写 `@letterhead`/`@runninghead`**，否则重复。
   - 续页页眉（第 2 页起）：左 logo（可选）+ 右文书类型标识 + 一道细线。**不用双线**——粗线只在首页红头收口处出现。标识必须随类型变，服务于**全部对外短文书**，不只意见书。`@runninghead` 的类型名查 `lawdesk-standard.json` 的 `running_head.labels` 取英文（法律意见书／法律分析意见／法律备忘录／法律咨询备忘录／类案检索报告／法律检索报告／律师函／法律服务方案…），表里没有的只排中文。
   - 红头与续页页眉的内容、配色、图全部由 `renderers/tokens/lawdesk-standard.json` 的 `letterhead` 与 `running_head` 两块配置（通用版为无品牌中性配色；使用者可把自己的红头图放 `renderers/assets/`、地址写进 `letterhead.lines`，改配置即全局生效，不要改渲染器；图文件不存在时渲染器自动跳过图片，只排文字与线条）。
   - 红头**不含电话行**，页脚**只放页码**（不放保密声明与律所地址）。

9. **抬头四行**：出具给客户的文书抬头固定为 **`致：` → `由：〔律所名称〕` → `事项：` → `出具日期：`**（`specs/memo.md` 的四行抬头）。**顺序由渲染器统一裁定**——源文件里 `@to`/`@meta` 怎么写都一样，但四行内容要写全。提交法院的诉讼文书不设抬头。**律师函例外**：只写 `@to 致：` 一行，不排四行抬头（specs/lawyer-letter.md §5）。

## 五、收工

- 在 lawdesk-casebench 案件中：过程稿以 `artifact register --kind draft` 登记，定稿复制到 `定稿/` 并以 `--kind final` 登记，Judge 结果以 `review add --kind self` 登记，追加一条 `document` 类型笔记。
- 交付：定稿 .docx（或 .md）+ 一段不超过五行的说明：需用户补充或确认的事项、未核验的依据、与 Spec 的偏离。

## 文件索引

完整清单（各目录用途、renderer、模板、脚本）见 `references/manifest.md`；只读当前任务用到的文件。
