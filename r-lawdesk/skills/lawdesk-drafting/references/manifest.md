# Renderer、Template 与文件清单（按需查，不预读）

## Renderer 与 Template

| Renderer | 用于 | 命令 |
|---|---|---|
| `lawdesk_standard.py` | 按通用版式规范（楷体/Arial，逐项映射见 `renderers/LAWDESK-STANDARD-SPEC.md`）从零排版：含律师函、备忘录、方案、合同 | `python3 renderers/lawdesk_standard.py in.md out.docx` |
| `template_clone.py` | 用户自备品牌母版：保留页眉、分节、封面、目录，只替换正文区（本通用版不自带母版） | `python3 renderers/template_clone.py <母版目录> body.md fields.json out.docx` |
| `template_fill.py` | 固定表单：替换占位符、重建表格行（委托书、证明书、证据目录，及用户自备表单） | `python3 renderers/template_fill.py templates/<x>.docx fields.json out.docx` |
| Markdown 直出 | 服务方案、咨询报告、公众号文章等以 Markdown 交付的文书 | 无需渲染 |

交付前一律运行 `python3 renderers/verify.py out.docx --render 3`，lawdesk_standard 生成的文件另加 `--spec lawdesk-standard`（113 项版式逐项审计，须全部通过），并查看渲染图。**不得修改 `templates/` 中的母版文件**，只能复制后使用。

## 文件清单

| 路径 | 内容 |
|---|---|
| `style/00-目标识别.md` | **第 0 步**：按受众与载体定四档（T1-A 诉讼 / T1-B 商业常法 / T1-C 即时沟通 / T2 公众号） |
| `style/01-对外沟通.md` | **T1 文风包**：诉讼 / 商业常法 / 即时沟通三档边界与写作纪律 |
| `style/02-公众号文章.md` | **T2 文风包**：大众与企业法务向公众号文章结构与语言规则 |
| `style/03-去AI味守则.md` | **去 AI 味唯一判据**：四档纪律项/参照项、内部作业腔转换表、五类高发模式与第二代播客金句腔、语义保真与术语审校（已合并原 `humanize.md` / `ai-tells-cn.md` / `language-terminology-check.md`） |
| `workflow/01-madman.md` … `04-judge.md` | Garner 四阶段通用方法 |
| `specs/_registry.json` | 文书类型、触发词、Renderer、Template、材料包、消歧提示 |
| `specs/_meta-spec.md` | 新增或修改 Spec 的标准 |
| `specs/<spec_id>.md` | 各类文书的四阶段标准 |
| `references/forbidden-expressions.md` | 唯一机读禁用/高风险表达清单（`style_guard.py` 与 `verify.py` 共用，可持续追加；日常工作不预读） |
| `references/filing-intake-schema.md` | 立案/执行材料包的统一录入结构 |
| `references/litigation-qc.md` | 诉讼文书专项质检核对项 |
| `scripts/style_guard.py` | 中文法律 AI 味与体例统一检测引擎，四档 profile：`litigation` / `client` / `chat` / `public` |
| `renderers/lawdesk_standard.py` | 通用版式渲染器；`@letterhead` = 首页红头，抬头区顺序由它统一裁定 |
| `renderers/verify.py` | 交付前出厂检查（含版式审计、占位符/内部编号、禁用词与作业腔泄漏扫描、渲染图） |
| `renderers/tokens/lawdesk-standard.json` | 版式令牌；`letterhead` / `running_head` / `signature` 由使用者按自身标识替换 |
| `renderers/assets/` | 预留目录：使用者可放自备红头图与 logo（通用版不带任何律所标识图） |
| `tests/test_style_guard.py` | 检测器回归测试（33 项；语料看门测试在无本地语料时自动跳过）；改检测规则后必跑 |
| `templates/` | 通用表单母版（授权委托书、法定代表人身份证明书、证据目录） |
