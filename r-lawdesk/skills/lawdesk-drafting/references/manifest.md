# Renderer、Template 与文件清单（按需查，不预读）

## Renderer 与 Template

| Renderer | 用于 | 命令 |
|---|---|---|
| `lawdesk_standard.py` | 按通用三轨视觉规范（详见 `renderers/LAWDESK-STANDARD-SPEC.md`）从零排版：`client`（商业常法：思源黑体+仿宋）/ `litigation`（诉讼递交：黑体+仿宋+Times New Roman）/ `contract`（合同交易：黑体条标题+仿宋+双栏签章页） | `python3 renderers/lawdesk_standard.py in.md out.docx --profile client\|litigation\|contract` |
| `template_clone.py` | 用户自备品牌母版：保留页眉、分节、封面、目录，替换正文区并同步无竖线极简表（本通用版不自带母版） | `python3 renderers/template_clone.py <母版目录> body.md fields.json out.docx` |
| `template_fill.py` | 固定表单：替换占位符、重建表格行并自动防跨页断行（委托书、证明书、证据目录，及用户自备表单） | `python3 renderers/template_fill.py templates/<x>.docx fields.json out.docx` |
| Markdown 直出 | 服务方案、咨询报告、公众号文章等以 Markdown 交付的文书 | 无需渲染 |

交付前一律运行 `python3 renderers/verify.py out.docx --spec lawdesk-client|lawdesk-litigation|lawdesk-contract --render 3`（逾百项 XML 级版式与微排版审计，须全部通过；渲染图自动落系统 `%TEMP%/lawdesk-verify/`），并查看首页/表格页/末页渲染图。**不得修改 `templates/` 中的母版文件**，只能复制后使用。

## 文件清单

| 路径 | 内容 |
|---|---|
| `style/00-目标识别.md` | **第 0 步**：按受众与载体定四档（T1-A 诉讼 / T1-B 商业常法 / T1-C 即时沟通 / T2 公众号） |
| `style/01-对外沟通.md` | **T1 文风包**：诉讼 / 商业常法 / 即时沟通三档边界与写作纪律 |
| `style/02-公众号文章.md` | **T2 文风包**：大众与企业法务向公众号文章结构与语言规则 |
| `style/03-去AI味守则.md` | **去 AI 味唯一判据**：四档纪律项/参照项、内部作业腔转换表、高发模式与强迫命令腔/风控黑话纪律、语义保真与术语审校 |
| `workflow/01-madman.md` … `04-judge.md` | Garner 四阶段通用方法 |
| `specs/_registry.json` | 文书类型、触发词、Renderer、layout_profile、Template、材料包、消歧提示 |
| `specs/_meta-spec.md` | 新增或修改 Spec 的标准 |
| `specs/<spec_id>.md` | 各类文书的四阶段标准 |
| `references/forbidden-expressions.md` | 唯一机读禁用/高风险表达清单（按章节分流至 `style_guard.py` 检测器，`verify.py` 同步复用；日常不预读） |
| `references/filing-intake-schema.md` | 立案/执行材料包的统一录入结构 |
| `references/litigation-qc.md` | 诉讼文书专项质检核对项 |
| `scripts/style_guard.py` | 中文法律 AI 味与体例统一检测引擎，四档 profile：`litigation` / `client` / `chat` / `public` |
| `renderers/lawdesk_standard.py` | 通用三轨版式渲染引擎（支持 `@profile`、`@cover`、`@toc`、信息卡、Callout 框、智能列宽表格、风险色块与 `@sign-party` 双栏签章） |
| `renderers/verify.py` | 交付前出厂检查（含三轨版式审计、落款防孤页、占位符/内部编号、禁用词与作业腔泄漏扫描、临时目录渲染图） |
| `renderers/tokens/yc-*.json` | 三轨版式令牌：`lawdesk-client.json`（商业常法）、`lawdesk-litigation.json`（诉讼递交）、`lawdesk-contract.json`（合同交易）；`lawdesk-standard.json` 为向后兼容别名；`letterhead`/`running_head`/`signature` 由使用者按自身标识替换 |
| `renderers/assets/` | 预留目录：使用者可放自备红头图与 logo（通用版不带任何律所标识图） |
| `tests/test_style_guard.py` | 检测器回归测试（语料看门测试在无本地语料时自动跳过）；改检测规则后必跑 |
| `templates/` | 通用表单母版（授权委托书、法定代表人身份证明书、证据目录） |
