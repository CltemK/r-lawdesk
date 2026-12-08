---
name: lawdesk-drafting
description: 文书生成与去 AI 味文风唯一入口（按 L1/L2/L3 分级裁剪流程 × 文书 Spec × 三轨 Renderer × Template）。覆盖诉讼文书（T1-A litigation）、商业/常法文书（T1-B client）、微信/邮件回复（T1-C chat）、公众号文章（T2 public）及合同起草。涉及具体案件或待查依据时先走 lawdesk-casebench / lawdesk-material-prep / lawdesk-research-analysis；已有合同审查走 contract-review（建议先调 workflow_brief 按需读取，不整份预载）。
---

# 文书生成 lawdesk-drafting

**按重量级选路径，专业版式与语言底线不变，机械过程文件归零。**

- **Spec**（`specs/`）管专业标准；**Renderer / Template** 管成品排版；**Style** 管文风与去 AI 味。新增文书按 `specs/_meta-spec.md` 加 Spec，不改 Workflow。

## 一、三档执行路径（先定档，再动手）

| 档位 | 适用载体 | 做法与目录 | 审查与机检 |
|---|---|---|---|
| **L1 极速通道** | 微信回复、日常邮件、短答复（≤600 字）、固定表单 | **不建底稿目录、不写 `00-任务单.md`、不存 `v1/v2/v3`**；主会话一次直出（表单直接填模板） | 按 `style/01-对外沟通.md` 第五节心智自检；**免落盘 `style_guard` 日志** |
| **L2 常规通道** | 常规备忘录、律师函、简式意见书、一般起诉状/答辩状、常规合同（≤3000 字） | 合并搜集与架构（复杂时留 1 页 `构思提纲.md`）；**主会话一次成稿**；只需工作稿 + `定稿/` | **1 轮实质核对** + **定稿前 1 次机检**（`style_guard.py` + `verify.py` + 渲染图抽检） |
| **L3 重案通道** | >3000 字重大意见书、提交法院类案报告、重大应诉/报审方案、长尽调/复杂诉讼 | `底稿/`（蓝图 + 工作稿）+ `定稿/`；仅多条重大路线分歧时停下确认蓝图；超长稿可派 `draft-writer` | **最多 1 轮实质把关**（主会话核对 **或** 1 次隔离审查，**二选一不叠加**）+ **1 轮出厂机检**（`style_guard` + `verify.py` + 首页/表格页/末页渲染图） |

**衔接与版本**：上游依赖未处理材料或未决法律问题时先补上游（L1、表单及依据齐备的改写直接成文）。内部自改直接覆盖工作稿，不拆 `v1/v2/v3`；**已对外发出**或**用户手工改过**的稿件锁定基线，后续修改另存新版本，绝不覆盖。

## 二、开工三步

1. **定目标（T1 / T2）**：按 `style/00-目标识别.md` 选四档（`litigation` / `client` / `chat` / `public`）；合同正文不走文风 DNA，随附审查意见/邮件走 `client` / `chat`。
2. **定 Spec**：grep `specs/_registry.json` 定位并读对应 `specs/<spec_id>.md`；多份打包共用一次素材整理。
3. **定落点**：L1 直接回复或落事项目录单文件；L2/L3 落 `05_法律文书/`（专项 `04_文书与交付/`，常法事项内 `02_律师工作/`，律师函 `05_律师函/`），定稿入 `定稿/`。四步方法见 `workflow/01-madman.md` ~ `04-judge.md`（按档位合并）。

## 三、Renderer 与出厂检查

按 Spec 的 `renderer` 与 `layout_profile` 选：`lawdesk_standard`（`--profile client | litigation | contract`）/ `template_clone`（用户自备品牌母版）/ `template_fill`（固定表单）/ Markdown 直出（三轨版式标准由 `renderers/tokens/yc-*.json` 与 `renderers/LAWDESK-STANDARD-SPEC.md` 控制，详细命令见 `references/manifest.md`）：

- **`client`（商业常法，默认）**：首页写 `@profile client`、`@letterhead`、`@runninghead <文书类型>`，抬头固定四行（`致：` → `由：〔律所名称〕` → `事项：` → `出具日期：`），鼓励双栏信息卡 + `> [!SUMMARY]` 结论前置；`template_clone` 母版或 `@cover` 长报告不加 `@letterhead`。红头图与地址在 `renderers/tokens/lawdesk-client.json` 配置（无图时自动跳过）。
- **`litigation`（诉讼递交）**：无红头，保持原被告顺位，复杂金额/利息附表核算，“此致”缩进 2 字符、“XX 人民法院”顶格无缩进。
- **`contract`（合同交易）**：无红头、无律所落款、无四行抬头，保持甲乙方顺位，独立双栏签章网格 `@sign-party`。
- **出厂校验命令**（严禁修改 `templates/` 原母版；渲染预览自动落 `%TEMP%/lawdesk-verify/`，不在案件目录留 `_logs/` 或 `render_v*`）：

```powershell
python3 scripts/style_guard.py out.docx --profile litigation|client|chat|public
python3 renderers/verify.py out.docx --spec lawdesk-client|lawdesk-litigation|lawdesk-contract --render 3
```

检查首页、含表格页与末页渲染图（`verify.py` 内置页眉零缩进、落款防孤页等 XML 审计；`style_guard.py` >55 改稿，>72 重写，纪律项须全过）。

## 四、全局规则（所有 Spec 共同适用）

1. **事实边界**：事实只取自原件与用户确认内容；口头陈述不写进对外事实；推断不写成事实；缺失项标 `[待补充]` 或 `需确认：……`。
2. **依据准确**：法条写全称与准确条号，核现行有效版本；L3 正式引用案例须核全文，写明法院、案号与日期；未核验不编造（内部底稿写“未核验到”，对外正文按 `style/03-去AI味守则.md` 转换）。
3. **数据自算**：金额、日期、主体、统一社会信用代码回原件核对；金额自行加总，不照抄汇总行。
4. **对外净化**：对外文书绝不出现 `FACT-`/`ISS-`/`RA-`/`AA-` 等内部编号、工具名、对话过程及“本次检索未发现/未核验到/核验口径”等作业自证腔。
5. **用户基线优先**：用户在 Word 中改过的稿件是新基线；声称“已修改”前在成稿逐条检索确认。
6. **页脚与落款**：`lawdesk_standard` 页脚只放“第 X 页 共 Y 页”；律所/律师/日期只放落款（`@sign-default`，占位符在令牌 `signature.default` 中替换，以 `keepNext` 链防孤页）；签署类文书用签署页；品牌母版保留原页眉页脚。
7. **文风与去 AI 味**：除合同正文外，以 `style/03-去AI味守则.md` 为唯一判据（守住专业书面法言法语，绝不口语化，禁用“它”指代法人/合同），定稿前用 `scripts/style_guard.py --profile litigation|client|chat|public` 实测。
8. **版式规范**：商业短文书（意见书、备忘录、律师函、短类案报告、处置方案）优先 `client` 轨信息卡与结论速览；页眉绝对零缩进，红头不含电话行。
9. **抬头四行**：商业文书抬头严格按 `致：` → `由：〔律所名称〕` → `事项：` → `出具日期：` 编排，由 `client` 轨渲染器统一裁定双栏排版（律师函例外，仅写 `@to 致：` 一行；诉讼文书不设抬头）。

## 五、收工与交付

- L1：直接输出文本，案件中仅 `bench.py quick-note` 记 1 条笔记。
- L2/L3：交付定稿 `.docx`/`.md` + ≤5 行随文说明（待确认、依据边界、Spec 偏离）；只登记最终交付件（`FN`）+ 1 条笔记 + 简短 `WORKLOG`（≤8 行），不逐条登 `DR-` 与常规 `REV-`。

## 文件索引

完整清单见 `references/manifest.md`；只读当前任务用到的文件。
