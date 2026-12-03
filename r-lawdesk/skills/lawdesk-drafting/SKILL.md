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

## 一、开工

**先定路径（开工前必做）**：

- **快速路径**：固定表单（授权委托书、法代证明书等 template_fill 类）、纯排版或格式调整、已定稿内容的改写、依据已齐备的直接成文——直接走下面 0–4 步。
- **案件全流程路径**：涉及具体案件、未经处理的原始材料或实质法律判断——先查上游成果，缺什么先调用相应 Skill 补齐，再进入起草：原始材料未预处理且影响起草的，先 lawdesk-material-prep；需要新增法律检索或案件研判且无有效 RA/AA 成果的，先 lawdesk-research-analysis；在 lawdesk-casebench 托管案件中的，先运行其 `brief`。已有未失效成果直接复用，不重做；**不得由 Madman 阶段静默包办上游工作**。

0. **定目标（文风的第一步，不可跳过）**：读 `style/00-目标识别.md`，按受众与载体定四档——`T1-A 诉讼文书（litigation）`、`T1-B 商业/常法文书（client）`、`T1-C 即时沟通（chat）`、`T2 公众号文章（public）`。目标决定文风包与检测器 profile，定错后面全错。合同、协议正文不适用本体系（见全局规则 7）。
1. **识别文书类型**：查 `specs/_registry.json` 的 `triggers`，确定 `spec_id`。一次要多份（如立案材料包）时，按 registry 的 `packages` 拆成多个 spec，逐份走流程，共用一次 Madman。拿不准时问一句“这份是 X 还是 Y”，不猜。
2. **读 Spec**：按当前步骤读取对应 `specs/<spec_id>.md` 的对应章节。Spec 与 Workflow 冲突时，以 Spec 为准；用户当次指示与 Spec 冲突时，以用户为准，并在任务单记录偏离。
3. **定位案件**：若处于 lawdesk-casebench 托管的案件中（向上能找到 `matter.json`），先运行其 `brief`，任务目录建在 `05_法律文书/<文书名-NNN>/`（专项在 `04_文书与交付/`，常法在所属事项的 `02_律师工作/`，常法律师函在 `05_律师函/` 的对应事项内）；否则在 `/home/claude/<文书名>/` 建同样结构。
4. **写任务单** `00-任务单.md`：spec_id、**文风目标（T1-A/T1-B/T1-C/T2）**、受众、目的（读者读完要做什么）、我方立场、用户特别指示、可用依据（FACT/RA/AA 编号或文件路径）、交付格式、截止时间。缺关键项时先问，最多一次问清。

```
<文书名-NNN>/
  00-任务单.md
  10-素材与提纲/   素材卡.md（Madman） · 论证蓝图.md（Architect）
  20-过程稿/       {文书名}_v{n}.md 与对应 .docx（Carpenter + Renderer）
  30-自查与复核/   审查记录_v{n}.md（Judge）
```

## 二、四步（细则见 workflow/ 各文件，每步开始前读对应文件和 Spec 的对应章节）

| 步骤 | 读 | 产出 | 通过条件 |
|---|---|---|---|
| **0 定目标** | `style/00-目标识别.md` | 任务单中的“文风目标 T1-A/T1-B/T1-C/T2” | 目标明确；两份内容两个载体时分稿 |
| 1 狂想者 Madman | `workflow/01-madman.md` + Spec「搜集标准」 | `素材卡.md` | Spec 列明的必备事实、证据、依据均已找到或列为缺口 |
| 2 建筑师 Architect | `workflow/02-architect.md` + Spec「架构标准」 | `论证蓝图.md` | 中心命题一句话；每个论点有事实与依据；Spec 要求的检查点已由用户确认 |
| 3 木匠 Carpenter | `workflow/03-carpenter.md` + Spec「起草标准」＋ 对应文风包（`style/01-` 或 `style/02-`） | `{文书名}_v1.md` → Renderer → `.docx` | 按蓝图连续成稿，不边写边改 |
| 4 法官 Judge | `workflow/04-judge.md` + Spec「审查标准」＋ `style/03-去AI味守则.md` | `审查记录_v1.md`，修订后 v2… | 审查清单全部通过或已标明需确认；`renderers/verify.py` 无 error；`style_guard.py` 纪律项无超限 |

**阶段不得合并或跳过。** 简单表单（授权委托书、法定代表人身份证明书）Spec 允许把 Madman 与 Architect 压缩为一张字段表，但仍须经过 Judge。

## 三、Renderer 与 Template

按 Spec 的 `renderer` 字段选：`lawdesk_standard`（从零排版）/ `template_clone`（用户自备品牌母版）/ `template_fill`（固定表单）/ Markdown 直出。命令、模板清单与版式令牌见 `references/manifest.md`。

交付前一律 `python3 renderers/verify.py out.docx --render 3`（lawdesk_standard 另加 `--spec lawdesk-standard`，113 项版式逐项审计须全部通过），只看结论与错误行（`2>&1 | tail -20`），完整输出落盘留路径并查看渲染图；**不得修改 `templates/` 中的母版文件**，只能复制后使用。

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
