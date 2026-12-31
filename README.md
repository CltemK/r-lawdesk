# 律所工作台 · ZCode / Antigravity 插件 + 界面增强（Law Desk）

> 当前版本：**v1.6.0** · [版本发布页（Releases）](https://github.com/CltemK/r-lawdesk/releases) · MIT 许可（见 LICENSE）；第三方组件与方法论来源见 THIRD-PARTY-NOTICES.md。

<img src="screenshots/home.png" width="900">

在 **ZCode** 与 **Antigravity** 里办案用的「律所工作台」：聚焦**程序性事务与工作流基础设施**（建档、材料归集与索引、期限与飞书日历同步、收件与法院送达、招投标雷达、本地知识库、项目看板），对话、读文件与法律起草交给宿主本身和办案技能。分两层（做法分别对标 luxi233/ZcodePro 与 duanluan/zcode-pro）：

| 层 | 目录 | 作用 |
|---|---|---|
| **插件** r-lawdesk | `r-lawdesk/` | 官方插件格式：89 个 MCP 工具（分层按需暴露，省 Token）+ 命令 + 侧栏/全页看板 + 钩子。**自带一套去品牌通用版办案技能与 3 个子代理**，同时支持 ZCode 与 Antigravity 双宿主联动 |
| **界面增强** 律所工作台 Pro | `lawdesk-pro/` | 启动器经调试端口向 ZCode 窗口注入脚本（不改 ZCode 文件），在侧栏插入自建独立区块（待查看/运行中行 + 收口行）与输入框统计条 |

视觉：**Hybrid D 桌面工作台**（220px 三组结构化侧栏导航、浅/深双主题、灵动 Atlas 与简约 Claude 双风格、离线内联变量字体 `Inter Variable` + `JetBrains Mono Variable`、单文件零外联）。

> **v1.6.0 最新更新**：新增 **L2/L3 异构模型交叉复核**（`cross_review`）——正式成果交付前交由对向引擎在严格只读的隔离上下文中评审，按文件 SHA-256 签发复核回执；`delivery_check` 升级为交叉复核硬闸门（未复核即拦截，改稿后未重审报 STALE），设置页可自选引擎、模型、档位与闸门模式；两个闸门工具改为任何工具档位常驻，避免省流档下闸门空转。完整变更见 [v1.6.0 Release](https://github.com/CltemK/r-lawdesk/releases/tag/v1.6.0)。

## 和其他台、和技能的关系

- **范围**：客户只作为项目里的文字记录，不做客户库与利益冲突检索。
- **自带通用版技能与子代理**：`r-lawdesk/skills/` 下带案件管理（`lawdesk-casebench`）、材料预处理（`lawdesk-material-prep`）、法律检索分析（`lawdesk-research-analysis`）、文书生成（`lawdesk-drafting`）、合同审查（`contract-review`）五个通用版技能（面板内调用名 `r-lawdesk:<名>`，裸名亦可）与 `legal-research`、`doc-gen`、`draft-writer` 三个子代理，开箱即用。
  - **L1 / L2 / L3 轻重分层减负**（1.4.1）：日常短咨询与 ≤3 份短件走 L1 极速档（靶向核验 1–3 点、免建 RA/底稿目录、收工 `quick-note`）；常规文书与合同审查走 L2 常规档；重大诉讼/意见书/尽调走 L3 重案档（最多 2 份研判文档、最多 1 轮实质把关 + 1 轮出厂机检，不套娃复核）。
  - **三轨排版与去 AI 味**：`lawdesk-drafting` 内置商业常法 / 诉讼递交 / 合同交易三轨排版令牌（`lawdesk_standard.py` + `verify.py`，渲染图进系统 `%TEMP%`）与去 AI 味引擎 `style_guard.py`；`contract-review` 内置 `docx_review_guard.py` 交付时间分布与防泄漏护栏。
  - **按需停用与自定义**（1.4.3）：你另装的同类用户级技能以裸名优先；部署 Antigravity 时自动跳过同名自带技能防重复占用上下文；设置页支持停用/启用自带技能或一键复制到用户级目录自定义改造。
  - 建档目录**照 `lawdesk-casebench` 目录协议**：`NN_名称` 目录、`matter.type` 只用 `litigation` / `counsel` / `non-litigation`、建档同时写 `_case_state.json`、案卷名按「客户简称_类型_事项简称_年度」。
- **设置页（13 个分区）**：常规（案件库、对话工具档位、省 Token 体检与一键优化）/ 外观与动效（灵动·简约双风格、浅色·深色·跟随 ZCode、动效）/ 期限与提醒（临近口径、法定期限规则、飞书日历同步与自动增量同步）/ 事项类型 / 文档识别（PaddleOCR 云端 / MinerU 云端 / 本地 MinerU 三引擎与在线探测）/ 收件（邮箱与飞书 12368 短信群）/ 技能（停用·启用·自定义·冲突检查）/ 数据服务（只读列出已配置 MCP）/ 每日简报 / 招投标雷达 / 个人改稿习惯 / AI 额度 / 关于（版本、新版本检查、完整性检查与诊断）。
- **技能冲突检查**：面板「设置 → 技能」或对话里让 AI 调 `lawdesk_doctor`。它会扫描宿主能发现的技能，列出与工作台约定冲突的位置（文件与行号），支持一键「让 AI 帮我修复」。目前检查目录预设一致性、AI 自行归档冲突、旧收料口/目录命名、「其他」分类提示与命令重名。

<img src="screenshots/settings.png" width="720">

## 核心功能

| 功能 | 说明 |
|---|---|
| **桌面工作台 UI v2（Hybrid D）**（1.4.5–1.5.1） | 左侧 220px 三组导航（**概览看板 / 业务卷宗 / 情报与知识**），支持浅/深双主题与 **灵动（Atlas）/ 简约（Claude）** 双风格切换。首页为极简双排结构（「晨报 + 期限 / 正在处理 \| 接下来处理」），内置离线变量字体 `Inter Variable` + `JetBrains Mono Variable`（零外联）。分类页项目列表为**双向网格表格**，按分类区分默认列、支持列头拖拽调宽（双击还原）与字段显隐/顺序持久化 |
| **双宿主联动（ZCode + Antigravity）**（1.4.0–1.4.4） | 一套案件库、运行态与界面偏好双向互通（`ui.json` 服务端持久化）。`lawdesk_board` 声明 `com.google.antigravity/ui` 双入口（右侧辅助窗 `aux_pane` + 左侧全页视图 `global`）；`hooks/running.mjs` 与 `hooks/plugin-guard.mjs` 支持 `--antigravity` 协议模式；面板内直发新对话、`fileView` / `ui_reveal` 打开文件；Antigravity 下被工具档位收起的工具自动标 `_meta.ui.visibility = ['app']`（模型侧 0 Token，面板全功能直调） |
| **项目分类与增删改** | **诉讼**（含仲裁、行政、执行）/ **顾问**（常法卷）/ **专项** / **其他**（四类可分别指定存放文件夹）。新建/编辑共用专注弹窗（建案不选程序，推进时在「程序」弹窗设置并留存历史）；删除整卷移入 `案件库\99_回收站`（运行中有会话拒绝删除，可恢复、不物理删除）。对话里支持 `project_update` / `project_delete`（需 `confirm: true`） |
| **顾问事项与全路径检索** | 顾问项目下可新建/改名/删除事项（`01_合同审核/YYMMDD_事项名/{01_客户文件, 02_律师工作, 90_转换件}`），专注页按 **待处理 → 最近工作 → 其他事项** 分组。项目页「事项」卡、分类页搜索与全局 `Ctrl/⌘+K` 搜索面板均支持按事项名、类别、日期多词即时检索并直达事项页 |
| **案件会话与状态对账** | 案件 = 项目，案件下多会话；优先通过扩展通道调用 `workbench.startDraft` 在目标工作区开草稿并预填目录（失败时退回三路就绪检测备用路径）。`session_link` 支持在同一项目的事项之间移动会话。`reconcileRunning` 结合 ZCode 回合台账、子智能体状态与进程存续对账，并支持只读索引 Antigravity 对话；自动过滤孤儿未读与无头会话误标，避免会话结束后仍挂「运行中 / 待查看」 |
| **文件归集与公共中转站** | 每类一个公共中转站 `<该类文件夹>/12_<分类>中转站`（`12_诉讼中转站`/`12_顾问中转站`/`12_专项中转站`/`12_其他中转站`）：自动解压 zip、标重复、按文件名预填目标项目与去向（猜不准不预填），支持树状勾选、整夹移动（可选加 `YYMMDD_` 前缀）、批次撤销与回收站；新建/编辑/删除项目或事项后自动静默重扫，常法卷采用两步式（先选单位再选事项） |
| **材料索引与一键前置工作**（1.4.3–1.5.2） | **`material_scan` / `material_update`**：按 SHA-256 指纹增量扫描原件目录，仅处理新增/变更文件，生成 `90_转换件/_清单/材料索引.{json,md}`（与 `lawdesk-material-prep` 互通）。**`prep_start` / `prep_status`**：一键启动前置工作会话衔接材料梳理与初步研究；对话型任务超 12 小时无小结自动判失败，同项目/事项重开自动顶掉旧未完成记录，失败超 14 天不带入看板 |
| **三引擎文档识别（OCR）**（1.5.1） | `/ocr [路径或项目名]` 及材料索引支持三路径切换与顺延回退：**云端 PaddleOCR**（异步任务 API，超长 PDF 自动切片回填）、**云端 MinerU CLI**（`mineru-open-api`）与 **本地 MinerU CLI**（纯离线不上传）；缺失时降级 pdftotext / pdftoppm+tesseract / soffice。设置页提供 `ocr_probe` 在线探测、1 页实测与本地用量估算 |
| **期限、时间轴与飞书日历同步**（1.3.0–1.5.2） | 诉讼类按 13 条规则自动推算（不含节假日顺延）或切换「自定义期限」；非诉讼项目禁止 AI 自动写入期限，仅允许诉讼法院文书自动登记或面板手动登记（`source=manual`）。首页期限卡支持 **日历条 / 时间轴 / 聚合轴** 三种样式。**飞书日历单向同步**（基于本机 `lark-cli`）：严格按 `isScheduleDeadline` 准入并自动撤销误同步事件（附存量清理脚本 `scripts/clean-legacy-deadlines.mjs`）；`+update` 带 `--skip-room-check`（规避 `lark-cli 1.0.101` 404 并兼容旧版回退）；识别 `193003 event is deleted`（活跃重建、已办结/已移除直接清账本）；自带 `owner.json` 心跳互斥锁；开启「期限保存时自动增量同步」后，期限增改删与法院送达归位/撤销（涉及开庭期限）均仅同步当前项目（失败只提示、不阻断保存）；手动同步如实报告失败明细 |
| **本地知识库（Obsidian LLM Wiki）**（1.5.0） | 原位只读优先挂载本地 Obsidian 知识库（遵循 `.wiki-schema.md`，`raw/` 严格只读、`wiki/` 读写），基于 SQLite FTS5 提供中文/2 字短词/别名展开/标签分类检索（结果 ≤8 KB）、`[[双链]]` 跳转、一跳反链与 `kb_capture` 知识沉淀；支持设置页或 `LAWDESK_KB_ROOT` 覆盖根目录 |
| **招投标雷达**（1.5.0） | 接入 **AlphaLawyer 法律招标** 数据源，支持地区限定、关键词筛选、公告去重、中标结果关联、追踪标记与一键转化为项目 |
| **收件箱、法院送达、初稿与回信**（1.2.0–1.3.1） | 首页「收取」或 `/inbox` 收取工作邮箱（himalaya 只读）与飞书「12368 短信」群，弹窗边收边展示分tab明细，支持每 15 分钟自动收取。短信里的 `zxfw.court.gov.cn` 官方链接自动下载到诉讼中转站，案号唯一命中诉讼项目即归入 `07_法院文件` 并从传票登记「开庭」期限（支持批次撤销，跨域重定向剥离核验 Cookie）。确认归入顾问/专项事项可勾选启动「首轮初稿」（须先跑 `node scripts/draft-try.mjs` 验证拦截生效），产出初稿与回信草稿后经「预览令牌（30 分钟/一次有效）→ 发送」完成定稿回信并按线程存档 |
| **昨日简报**（0.4.39 / 1.5.1） | 首页与期限并排的可选简报卡：展示自动化「每日邮件微信简报」产物。**当天写出 `briefing_<覆盖日MMDD>fullday.txt` 即算今日已出**（图卡 PNG 与 `caption_<MMDD>.txt` 均为可选），并自动收口当天遗留异常状态，避免重复触发。每个自然日首次用律所版启动器打开 ZCode 时自动触发（未填目录则整卡隐藏、跳过触发） |
| **AI 额度与会话统计条**（1.3.0） | 首页「AI 额度」卡直连智谱 GLM / Kimi / MiniMax / DeepSeek 查询 Coding Plan 余量与按量余额（Key 经 `vault.mjs` 加密落盘，不回传面板），每 10 分钟刷新；对话可调 `ai_quota`。ZCode 会话输入框下方显示 18px 无底色统计条：实时 tok/s、Token 总量与缓存命中、上下文占用与当前模型订阅余量 |
| **安全护栏、脱敏、习惯与辅助工具**（1.5.0–1.5.2） | 面板专用 `APP_ONLY` 工具（15 个）增加服务端 `__app_token` 硬拦截；`vault.mjs` 对 OCR 令牌、飞书 Secret、送达核验码与 AI 额度 Key 加密落盘（Windows DPAPI / AES-256-GCM）；`draft-guard` 守卫五大 `【只读】` 原件目录并按 `allow_cloud_ocr` 白名单放行已配置 OCR 端点；`plugin-guard` 防范 `~/`、环境变量与相对路径绕过写入，同时剔除 `2>/dev/null` 等重定向并分段解析避免误拦只读/复制命令；另含零外连 HTML 时间轴与关系图沙箱预览、`contract_host_check`、`delivery_check`、按需可逆脱敏、个人改稿习惯学习、快递物流追踪与常见纠纷咨询清单 |
| **异构模型交叉复核与交付硬闸门**（1.6.0） | L2/L3 正式成果交付前调用 `cross_review(files, tier)`，按「设置 → 交叉复核」的公开透明路由把成果（`.docx` 含修订批注 / `.md` / `.txt`）与 `matter.json` 立场摘要发给对向引擎（ZCode 执行 → Antigravity CLI 复核，反向则调 ZCode CLI；预留 Codex 等引擎接口），复核端在 `LAWDESK_CROSS_REVIEW` 严格只读护栏下工作、禁止递归复核与任何写盘，返回结构化阻断项 / 优化建议，并按文件 SHA-256 签发本地回执；`delivery_check(tier)` 据此硬阻断（可配软提示 / 关闭，或经律师明示后 `skipCrossReviewReason` 跳过留痕），改稿后未重审报 STALE。闸门模式、档位、超时与各宿主引擎 / 模型 / 推理强度均可在设置页自选，`cross_review_probe` 探测连通与查最近复核台账 |
| **省 Token 工具分层与 `workflow_brief`**（1.3.4–1.4.3） | 共 89 个注册工具，**默认 `standard`（均衡）档**只向模型展开日常办案与写入工具（较全量约省 62%），**`minimal`（省流）档**仅常驻 10 项核心工具（含交付闸门 `delivery_check` / `cross_review`，任何档位可见，约省 78%），**`full`（全量）档**始终展开 40 项能力；`lawdesk_tools` 按组按需开关，面板直调不受限制。`workflow_brief` 按 L1/L2/L3 返回最小路径与硬规则；设置 → 常规提供「省 Token 体检与一键优化」 |

<img src="screenshots/category.png" width="720">

<img src="screenshots/project.png" width="720">

### 各分类目录

| 分类 | `matter.type` | 目录（【只读】= 原件区） |
|---|---|---|
| 诉讼 | litigation | 01_委托材料 · 02_客户提供【只读】· 03_研究与分析 · 04_我方证据材料 · 05_法律文书 · 06_对方提交【只读】· 07_法院文件【只读】· 90_转换件 |
| 顾问 | counsel | 00_委托与日程 · 01_合同审核 · 02_制度审核 · 03_日常咨询 · 04_专项意见 · 05_律师函 · 06_工作报告（01–05 按事项建子目录） |
| 专项 | non-litigation | 00_日程管理 · 01_委托材料【只读】· 02_客户提供【只读】· 03_研究与分析 · 04_文书与交付 · 90_转换件 |
| 其他 | other | 01_收到材料 · 02_工作文件 · 03_成果 · 90_转换件 |

每个项目另有 `matter.json`、`_case_state.json`、`00-案件笔记.md`、信息卡（诉讼 `00-案件信息.md`，其余 `00-项目信息.md`）。存量案件照样识别，按 `matter.json` 记录的实际目录名寻址，不强制迁移。

## ZCode 侧边栏改了什么（律所工作台 Pro）

在 ZCode 侧栏「新建任务 / 自动化 / 插件市场」与任务列表之间插一个独立区块「律所工作台」。**不移动、不重建 ZCode 自己的节点**；原生项目/任务保持原顺序，避免和 React 虚拟列表抢 DOM。

<img src="screenshots/pro-sidebar.png" width="560">

- **标题行 + 待查看/运行中行 + 收口行**：标题行汇总 `●N 运行中 ●N 待查看 在办 N`（钩子信号 + ZCode 侧栏转圈两路汇总），列出运行中与待查看的案件（行首色点 = 分类：陶土=诉讼 / 绿=顾问 / 蓝=专项 / 土黄=其他；上限 8 行，超出时末行提示）。点击运行中行直切对应会话，点击待查看行直切最新未读会话并同步清 `unread.json`。
- **会话跳转与「＋ 新会话」**：优先走官方扩展通道 `workbench.startDraft`，失败时经注入层代理点击或 `--open-workspace` 兜底，三路信号确认主区就绪后预填项目/事项目录（只填不发送）。
- **抽屉铺满对话区与全屏专注**：左缘贴侧栏右缘、支持 `-webkit-app-region: no-drag`（兜底可在 `ui.json` 设 `"safeTop": true`），点进项目/事项专注页自动全屏，Esc 分层退出；`Alt+L` 开关。
- **专注弹窗**：新建项目 / 程序 / 期限 / 新建事项等均在弹窗内完成（Esc 与点遮罩不关闭，防止误触丢输入）。

<img src="screenshots/pro-drawer.png" width="720">

## 安装前提

- **Node.js（必需）**：v18 及以上，建议 **v22 LTS** 及以上（低版本缺少 `node:sqlite` 会话索引与知识库 FTS5 能力）。到 [nodejs.org](https://nodejs.org) 下载 LTS 安装包并勾选「Add to PATH」。
  - macOS：若使用 nvm / volta / fnm，从程序坞打开的 ZCode 可能找不到 `node`，建议通过 `~/.local/bin/zcode-lawdesk` 启动或安装系统级 Node。
- **Python（可选）**：自带技能里的部分脚本（排版 `lawdesk_standard.py`、去 AI 味 `style_guard.py`、合同审查交付护栏 `docx_review_guard.py`、PDF 分片回退等）需要。
- **外部可选 CLI**：`lark-cli`（飞书日历同步）、`himalaya`（工作邮箱收发）、`mineru` / `mineru-open-api`（本地/云端 OCR）均为按需自备。

## 一键安装（Windows，推荐）

```powershell
git clone https://github.com/CltemK/r-lawdesk.git D:\r-lawdesk   # 或在 GitHub 页面 Code → Download ZIP 解压到 D:\r-lawdesk
cd D:\r-lawdesk
powershell -ExecutionPolicy Bypass -File .\install.ps1 -Desktop
```

脚本会：① 将本目录注册为 ZCode 本地插件市场并安装 `r-lawdesk@r-lawdesk-market`；② 创建开始菜单/桌面快捷方式 **「ZCode 律所版」**；③ 检测到 `~/.gemini/config` 时自动顺带部署 Antigravity 插件副本（亦可单独使用参数 `-Antigravity`、`-AntigravityOnly`、`-SkipBundledSkills`、`-ForceBundledSkills`）。

之后：**完全退出 ZCode（含托盘图标）→ 用「ZCode 律所版」打开**（或在 Antigravity 中重启/刷新 MCP 服务）。首次打开填写案件库根目录即可。

- 更新：在安装目录 `git pull`（或解压新版覆盖）后重跑一次安装脚本（幂等）。
- **新版本提示**：工作台每天最多两次向 GitHub 查询 `CltemK/r-lawdesk` 最新正式 Release，比当前版本新就在首页晨报卡提示，「设置 → 关于 → 更新」可查看说明与手动检查（也可调 `update_check`）；只发一次不含任何案件或身份信息的普通请求。
- 卸载：`-Uninstall`（案件库数据不动）。
- 安全边界：界面增强仅经本机 127.0.0.1 CDP 调试端口注入；不需要侧栏增强时可只装插件、跳过启动器。辅助服务所有接口要求随机 token，「打开文件夹/预览」按白名单校验。启动日志：`~\.zcode\r-lawdesk\lawdesk-pro.log`。
- macOS / Linux：`./install.sh [ZCode.app]`（支持 `--antigravity` / `--antigravity-only`），之后用 `~/.local/bin/zcode-lawdesk` 打开。

## 备选：手动只装插件（ZCode）

1. ZCode → **插件市场 → 添加 → 添加插件市场**，填本仓库绝对路径（如 `D:\r-lawdesk`）。
2. 在「个人」下找到 **r-lawdesk-market** 市场 → **律所工作台（r-lawdesk）→ 安装**。
3. 新建会话输入 `/lawdesk`，或打开侧栏「律所工作台」面板，首次填入**案件库根目录**。

## 可选功能配置说明

### 1. 每日简报（自备数据源）

工作台不内置邮件/微信读取工具，按需自行部署：

1. 在 ZCode 建一个标题含「简报」的自动化任务，提示词说明数据源及落盘目录。
   产物约定：`briefing_<覆盖日MMDD>fullday.txt`（全文，**当天写出即算今日已出**）、`caption_<MMDD>.txt`（卡片正文，可选）、`archive/<YYYYMMDD>-briefing/`（图卡 PNG 等，可选）。
2. 按需自备 [himalaya](https://github.com/pimalaya/himalaya)（邮件）与合规的本机微信记录读取工具（仅限本人账号）。
3. 在 **设置 → 每日简报** 填入「简报文件夹」并保存。不填则整卡隐藏、跳过首开触发。

### 2. 收件与法院送达

1. **邮箱（himalaya）**：安装并运行 `himalaya account configure` 配置工作邮箱（授权码自行在终端输入）。若邮箱需经本机 TLS 桥转发，可在设置高级项填入本地桥启动命令。
2. **飞书「12368 短信」群**：在飞书开放平台创建企业自建应用并开通群消息只读权限（`im:message`），拉入收短信的群后在 **设置 → 收件** 填写 App ID 与 App Secret（密文保存），点「检测群」与「测试连接」。
3. **短信转发进群**：在群里添加自定义机器人，将手机收到的含「12368」短信转发到 webhook；带 `zxfw.court.gov.cn` 链接的消息自动识别为法院送达，其余群消息忽略。
4. **核验码（可选）**：对话里通过 `lawdesk_settings` 设置 `court_verify`（加密存本机）。
5. **首轮初稿**：在安装目录运行一次 `node scripts/draft-try.mjs` 通过实测后，确认弹窗才会开放「确认后开始首轮初稿」。

### 3. 飞书日历单向同步

1. 在本机安装并登录 `lark-cli`（授权日历读写权限）。
2. 在 **设置 → 期限与提醒** 开启飞书日历同步、填写目标日历 ID（默认 `primary`）与办结策略（默认标记 `[已办结]` 留痕，或选择同步删除）。
3. 按需开启「期限保存时自动增量同步」：开启后期限增改删及法院送达归位/撤销（涉及开庭期限）自动只同步当前项目；关闭则仅在手动点击「同步飞书日历」时执行。
4. 若历史账本存在误同步的非诉讼自动期限，可在同步时自动撤销，或先用 `node scripts/clean-legacy-deadlines.mjs` 演练清理。

## 数据放在哪

```
<案件库根>/
  诉讼/ 顾问/ 专项/ 其他/          各类项目（案卷目录；各类文件夹可在设置里改到别处）
    12_诉讼中转站/                 该类公共中转站（顾问/专项/其他类推，含 _staging.json、_回收站）
~/.zcode/r-lawdesk/              本机状态：config.json（敏感凭据由 vault.mjs 密文存储）、running.json / unread.json、ui.json、feishu-calendar-sync.json
  inbox/                         收件箱：每封邮件/每条短信一个目录（meta.json、body.md、attachments/）
```

常用环境变量覆盖：`LAWDESK_LIBRARY_ROOT`（强制指定案件库根）、`LAWDESK_KB_ROOT`（强制指定本地知识库根）、`LAWDESK_TOOL_PROFILE`（覆盖 `minimal` / `standard` / `full` 对话工具档位）。

## 组成

```
r-lawdesk-repo/
  install.ps1 / install.sh          一键安装（ZCode 本地市场 + 启动器 + 可选 Antigravity 部署）
  marketplace.json                  本地市场清单
  r-lawdesk/                        ← 装进 ZCode / Antigravity 的插件
    .zcode-plugin/plugin.json       清单（命令、侧栏/全页看板入口、extension）
    .mcp.json                       MCP 服务 lawdesk（node mcp/server.mjs）
    extension/index.mjs             官方扩展通道（workbench.startDraft）
    mcp/server.mjs                  89 个工具（15 个 APP_ONLY，其余按 minimal / standard / full 分层）
    mcp/lib/                        presets · store · staging · doctor · zip · update · vault
                                    · court · court-intake · mail · mail-format · feishu · inbox · draft · draft-state · headless · reply
                                    · ocr · materials · materials-extra · prep · brief · token-opt · digest · ai-quota · antigravity · zcode-sessions
                                    · feishu-calendar · local-kb · visual-html · bid-radar/ · contract-check · delivery-gate · desensitize · habits · courier · checklists
    hooks/                          running（运行中/未读）· draft-guard（首轮初稿护栏）· plugin-guard（插件目录只读护栏），支持 ZCode 与 --antigravity
    commands/                       /lawdesk /new-matter /intake /ocr /inbox
    agents/                         legal-research · doc-gen · draft-writer
    skills/                         lawdesk-casebench · lawdesk-material-prep · lawdesk-research-analysis · lawdesk-drafting · contract-review
    dist/board.html                 面板构建产物（已内联离线字体，单文件零外联）
    integrity.json                  插件文件完整性校验清单
  lawdesk-pro/                      界面增强启动器
    cli.mjs · start.vbs / start-win.cmd / start.sh
    src/host/                       main · cdp · helper · zcode-index · session-stats · paths · reveal.ps1
    src/inject/                     inject.js（侧栏增强与抽屉）· stats-bar.js（会话统计条）
    src/panel-host.js → dist/panel-host.js
  ui/                               面板源码：board.html + board.js
    board/                          core · modal · nav · home · quota · digest · projects · project-modals · focus · intake
                                    · materials · prep · deadlines · mail · court · preservation · kb · bid-radar · palette · select · settings
  scripts/                          build · selftest · preview · e2e-home · e2e-intake-dialog · e2e-pro
                                    · test-guards · test-audit-fixes · test-feishu-kb · test-feishu-autosync · test-integration-v15 · test-radar-mat
                                    · clean-legacy-deadlines · draft-try · reply-try · court-try · feishu-try · mail-try · subagent-try
```

开发与测试：

```bash
npm install                        # 仅改面板/运行构建与测试时需要（esbuild + ext-apps SDK）
npm run build                      # 构建面板、浮层宿主页与 integrity.json
npm test                           # 自检 89 个工具：建档、常法事项、中转站、期限、法院送达、钩子、看板、技能冲突等
node scripts/test-feishu-kb.mjs    # 飞书日历同步（含锁互斥/193003/--skip-room-check）、本地知识库 FTS5、零外连 HTML
node scripts/test-feishu-autosync.mjs  # 飞书日历自动增量同步 stdio 协议级回归
node scripts/test-guards.mjs       # 合同核验、交付闸门、脱敏、习惯与凭据保险箱
node scripts/test-audit-fixes.mjs  # 安全边界与红队回归
npm run e2e                        # ZCode 侧栏注入 E2E（另有 e2e-home.mjs / e2e-intake-dialog.mjs）
npm run preview                    # http://127.0.0.1:8399/ 演示数据预览（--real 用本机真实数据）
```

## 界面增强的边界

- 依赖 ZCode 侧栏 DOM（3.16.x：`section[data-project-id]`、`[data-task-item-key]`、`svg.lucide-loader`、选中态 `bg-selected`）。ZCode 改版后可能需要调整 `lawdesk-pro/src/inject/inject.js`；失效时仅影响侧栏增强，ZCode 本身与插件功能不受影响。
- 不挪动 React 管理的节点、不写 ZCode 数据库；辅助服务仅监听 127.0.0.1 且接口需随机 token。
