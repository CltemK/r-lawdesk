# CHANGELOG

## 通用版 0.9.0（去品牌通用版）

- **本副本为去品牌通用版**：不携带 VI 母版、个人文风语料库与真实案例模板；版式一律走 lawdesk-standard 素版（`renderers/tokens/lawdesk-standard.json`），律所/律师信息以〔律所名称〕〔承办律师〕占位符呈现，红头图与 logo 由使用者自备放入 `renderers/assets/`。
- 移除内容：法律意见书 VI、类案检索报告 VI、债券簿记建档意见书、公众号文章四份 Spec 及其对应模板/范文目录；三个文风语料目录（量化基准数值已内置 `style_guard.py` PROFILES）；律所委托代理合同模板（agency-contract 改为无模板直出＋用户自备模板双路径）；`renderers/assets/` 下的律所图。
- 改动：意见书/检索报告一律走 memo（备忘录体）；授权委托书、证据目录两份 docx 模板素版化（去页眉律所图与律所名文字）；`_registry.json`、`evals/evals.json`、style/、workflow/、references/ 同步清理悬空引用并匿名化历史案例信息。

## 0.8.2（2026-11-25）

- **出清第三方授权来源**：删除 `templates/proposal/` 整目录（12 件，CC BY-NC 4.0，NOTICE 对应条目一并移除）；`service-proposal` Spec 升 0.2.0——诉讼服务方案骨架沉淀自一起代位权纠纷案服务方案 v3 定稿的八章结构（自有成果），其余七类改为 Spec 内嵌裁剪指引；`_registry.json` 该条目去 `template` 键。至此本技能内无 CC BY-NC 授权内容。

## 0.8.1（2026-11-13）

- 新增 `jurisdiction-objection`（管辖权异议申请书）Spec、登记触发词与评测用例；覆盖诉请实质、协议条款范围、附随诉请、前案撤诉及法定管辖连接的专项检查。

## 0.8.0（2026-10-24）

**T1 文风基准更新：新增 `裁判文书DNA-新百篇/`（53 篇优秀判决原文库），分层合用架构**
- 新增 `裁判文书DNA-新百篇/`：Writing-DNA 主文档、语言DNA、文书结构模板（L1–L2 现行基准），raw/ 53 篇优秀裁判文书「本院认为」原文（344,196 字，2021–2023 年度获奖文书，AlphaLawyer 平台下载，确定性脚本提取），_meta/ 检索台账／下载映射／提取报告／语言统计／篇目台账。知民终907/910/911/916/917/918 为一份合并判决；7 个案号平台无原判决（晋民再152、粤03民终1549 未收录，苏民终280、浙民终1113、川知民终137、浙03民初423、京0491民初19169 仅新闻稿），已记台账。
- 《裁判说理与认知框架》为**双源合并版**：42 案心得评析元层（五理并举、核心命题、选题逻辑、素材策略）＋53 篇原文反推层（法条引用规范、证据认定分档动词表、盖然性七级阶梯、法解释技术、价值语句落点），冲突以原文层为准。
- 分层架构：新百篇库承载 L1–L2 基准；旧 `裁判文书DNA/` 保留《律师文书移植指南》（现行有效）、心得评析原文与 42 案 raw/ 例查库，旧 Writing-DNA 顶部已加基准更新指针。
- 守则与检测器重标（[。！？]切分统一口径）：T1 参照项 说理句均长 63→81 字、长句占比 54%→70%、逗号 31-37→29-36、顿号 11→10；纪律项阈值不变。`style_guard.py` PROFILES client 同步（mean_sentence 81.0、long_ratio 0.70），标签与 source 指向新库。
- `tests/test_style_guard.py` 看门测试扩至两库共 95 篇真人语料；20 项回归测试全部通过。新库实测 p50=22、p90=34、clean+light 占 98%；最高 82（粤民终4541号数据权益案，判决本身高频使用否定平行与数字经济词汇，真人离群样本，非检测器故障），校准记录已留档。
- 引用路径同步：SKILL.md（全局规则 7、文件索引）、`style/00-目标识别.md`、`style/01-对外沟通.md`（基准指针、句长、标点纪律、第七节量化参照表换新库实测、第八节查询路径）、`workflow/03-carpenter.md`、`workflow/04-judge.md`、`references/ai-tells-cn.md`（来历表、D 层对照、校准记录＋重标记录）、`specs/_meta-spec.md`。

## 0.7.0（2026-10-19）

**诉讼文书线补强（方法论参考要件审判体系，按本技能 Spec 格式编写）**
- 新增 `specs/appeal.md`（民事上诉状 0.1.0）：上诉条件与上诉利益前置确认；错误类型三分（事实/法律/程序）；上诉理由"一审如何认定→为何错误→正确认定→依据"闭环强制；用八个一致反向扫描一审判决找断裂点；与己方一审文书口径一致强制。
- 新增 `specs/cross-examination.md`（质证意见 0.1.0）：双层次框架（三性门槛＋证明力阻击四招）；每份证据标题为加粗论点句；真实性三档/合法性与关联性两档；结论落点强制在要件事实层。
- 新增 `references/litigation-qc.md`（八个一致质检尺）：八项基准＋统一数据口径（要件争点以最新分析成果为准、事实以原件与登记事实为准、法条以已核验检索成果为准）＋六类诉讼文书应用要点。
- `complaint` 0.2.0：反自认边界（删不利非必需表述、保诉请事实基础）；证据括注升级为"（证据N，证据册P_）"，页码只用回填值。
- `defense` 0.2.0：抗辩/否认定性与举证责任归属；狭义抗辩三分（权利障碍/消灭/阻止）；时效抗辩须主动主张、主张后仍如实陈述届期前事实。
- `advocacy` 0.2.0：庭后新增争点对比；论点式标题法（加粗完整句亮结论，禁中性标题）；四件闭环论证。
- `evidence-catalog` 0.3.0：要件分组为诉讼案件默认排序；页码回填为全链路文书定位唯一数据源；孤证检查列入审查。
- `_registry.json`：诉讼文书类登记 appeal、cross-examination；disambiguation 新增"上诉""质证"两条分流（起草走本技能、研判走 lawdesk-research-analysis）。
- `evals/evals.json`：新增 2 条触发用例（上诉状、质证意见）与 3 条质量断言（上诉理由闭环、质证落点要件事实层、八一致核对与页码回填值）。

## 0.6.0（2026-10-15）

**一、文风与去 AI 味收敛为「一个入口 + 两个目标 + 一套守则」**
- 新增 `style/`：`00-目标识别.md`（第 0 步：两问定目标）、`01-对外沟通.md`（T1，含正式文书档／即时沟通档）、`02-公众号文章.md`（T2，含本账号适配）、`03-去AI味守则.md`（**唯一判据**）。
- `03-去AI味守则.md` 终结三套并行规则（裁判文书基准绝对式／公众号基准统计式／refine-legal-chinese 四级制），规则强度统一为**纪律项**（超限必改）与**参照项**（偏离仅提示）两档；优先级：守则 ＞ humanize/文风基准 ＞ ai-tells-cn ＞ 通用英文清单。`kami` 与 `refine-legal-chinese` 的通用写作清单仅适用英文与设计类文档。
- `scripts/style_guard.py` profile 由 4 个（wechat/adjudication/legal-general/plain）**收敛为 2 个**：`client`（T1）／`public`（T2）；20 项回归测试锁定校准（真人裁判语料 clean+light ≥93%）。
- T2 公众号文风基准语料由第三方蒸馏工具技能迁入，与 T1 裁判文书语料并列。
- SKILL.md 新增第 0 步、全局规则 7 改指 `style/`；`04-judge.md`、`03-carpenter.md` 同步；`specs/wechat-article.md` 升至 0.2.0（只管结构与素材）；旧公众号文风技能移入停用目录（第二批停用）。
- 修杂糅：`03-carpenter` 分号 ≤2 与 `04-judge` ≤4 的矛盾（统一为 ≤4，依据 42 案实测中位 1.4／最高 3.9）；`legal-authority-verification.md` 由停用目录迁入 `references/`，并修复 `legal-wechat-case` 的失效引用。

**二、首页红头与续页页眉（VI 服务于全部对外短文书）**
- `lawdesk_standard.py` 新增 `@letterhead`：首页页眉＝律所红头（8.47×3.65cm）＋地址中英文＋绛红 `#8C3A32`／暗金 `#B08D57` 双线，**并同步页脚到首页**（此前会丢首页页码）。
- 新增 `@runninghead <文书类型>`：续页页眉（第 2 页起）＝左 logo（2.49×0.58cm）＋右文书类型标识（中文绛红加粗 9pt＋英文灰褐 7pt）＋**一道暗金细线**。**不用双线**——那道绛红粗线只在首页红头收口处出现。标识随类型变，英文名查 `lawdesk-standard.json` 的 `running_head.labels`（12 个类型名），表里没有的只排中文。
- 配置在 `renderers/tokens/lawdesk-standard.json` 的 `letterhead` 与 `running_head` 两块；红头图入库 `renderers/assets/red-letterhead.png`（1025×442，现行高分辨率版）。
- SKILL.md 全局规则 8 定适用范围：加法律意见书、咨询备忘录、法律分析意见、律师函、短案例检索报告、给客户的方案；不加提交法院的诉讼文书、当事人签署文书、合同表单、有独立封面的长报告。走 `template_clone` 的母版自带页眉，不得再写 `@letterhead`/`@runninghead`。
- SKILL.md 全局规则 9：抬头固定四行 `致：`→`由：`→`事项：`→`出具日期：`，**顺序由渲染器裁定**（源文件里 `@to`/`@meta` 任意排列，输出一致）。此前 `specs/memo.md` 把结构写成"元数据（事项、日期、致送对象）"而渲染器只按源文件顺序输出，导致 2026-10-14 备忘录抬头错序且缺"由"行；memo Spec 升至 0.2.0。
- `templates/opinion-vi/reference.docx` 按用户指示调整：首页页眉**删除电话行**；页脚**删除保密声明与律所地址行、只留"第 X 页 共 Y 页"**（原页脚与 legal-opinion-vi Spec 的页脚规定相左）；续页页眉**删除绛红粗线**，只留细线。原版与改线前版本备份于 `templates/_backup/`。**本 VI 自此定位为「对外短文书」通用母版，不只服务意见书**——续页标识随文书类型调整。

**三、出厂检查修复**
- `renderers/verify.py --render` 此前在本机不可用（`soffice` 不在 PATH、无 poppler）。新增 `_find_soffice()`（PATH → Windows／macOS／Linux 常见安装路径）与 `_pdf_to_png()`（pdftoppm → PyMuPDF 兜底），PDF 渲染失败时给可诊断的 warning 而非抛异常。

## 0.5.0（2026-10-13）
- 证据目录模板升级为五列开庭版（源自一宗中贸仲开庭定稿件）：序号（Word自动编号，首列留空）｜证据名称｜证据来源｜证明目的｜页码；新增案号/提交人（含诉讼地位）/提交日期文头与"提交人（签名/盖章）"落款。specs/evidence-catalog.md 同步至 0.2.0：证明目的改"分点事实＋（对应诉讼请求第X项）"句式，补【原件待补充】【待调取】标注法与页码留空规则；旧三列模板备份于案例工作区。

## 0.4.0（2026-09-29）
- 裁判文书DNA 接线为全技能文风基准（除合同类）：SKILL.md 新增全局规则7并同步四步表与文件索引；workflow/03-carpenter.md 新增第2条（起草前重读 Writing-DNA 与律师文书移植指南，推论链、句式四件套、标点词汇纪律、综上收束）；workflow/04-judge.md 第5层新增文风DNA六项检核（破折号零、分号≤2/千字、简称首现、概念定义、AI味判据等，量化项脚本实测）；specs/_meta-spec.md frontmatter 新增 dna 字段（合同类 false，其余省略视为 true）。合同类（contract-drafting、agency-contract）不适用；用户当次指定其他文风的以用户为准。

## 0.3.0（2026-09-28）
- 全盘核查 10 个并入技能：原文全文存档于 legacy/（附对应表与冲突裁决 CONFLICTS.md）；各 Spec 写明原文位置。
- 补入：律师函信息收集与引导句；起诉/执行前置规则与《盖章签字及补充材料清单》；类案报告 VI 的下载文书打包、不虚构承办信息、母版失效先修复；意见书 VI 的母版优先原则并支持表格（template_clone 表格渲染）；债券意见书的交付位置与打开检查；服务方案的类型判断因素、团队章节、可视化路由（原文 doc-types、modules、visualization 入 templates/proposal/）；公号文章恢复原选型原则并以原文全文为细则。

## 0.2.0（2026-09-28）
- 全面复查原版式规范技能的吸收情况，重写 lawdesk_standard 渲染器：样式整段按规范重写；修正中文语言标记、兼容模式、kern/szCs、页脚段距与图文框、域代码、分隔线段距、表格宽度与属性、默认模板残留、文档属性等 11 项问题（详见 renderers/LAWDESK-STANDARD-SPEC.md 第四节）。
- 新增 verify.py `--spec lawdesk-standard`：113 项版式逐项审计。
- 新增 Spec：contract-drafting（合同与协议起草）、statement（声明书/承诺书/授权书），补齐原规范适用范围；文书 Spec 增至 17 份。
- 新增 `@sign-default` 标准落款。

## 0.1.3（2026-09-24）
- 补全 legal-humanize 迁入：新增 references/humanize.md（原技能正文全文），Judge 第 5 层改为完整读取。此前仅迁入两份清单，正文规则只有摘要。

## 0.1.2（2026-09-24）
- 与 lawdesk-material-prep、lawdesk-research-analysis 衔接：Madman 读转换件与事实卡、复用 RA/AA；对抗复核改指 adversarial-review Spec。

## 0.1.1（2026-09-24）
- 律师函版式统一为通用版式（楷体/Arial，lawdesk-standard）；删除 lawdesk-letter 令牌。

## 0.1.0（2026-09-24）
- 首版。以 Garner 四步写作法（Madman → Architect → Carpenter → Judge）为唯一 Workflow；文书差异拆为 Spec × Renderer × Template。
- 15 份 Spec，四大类：诉讼文书（起诉状、答辩状、代理词、执行申请书）；立案与程序文书（证据目录、授权委托书/法代证明/送达地址确认、委托代理合同）；意见与报告（备忘录、法律意见书 VI、类案检索报告 VI、应诉/处置方案、债券簿记建档意见书）；函件与客户文件（律师函、服务方案与客户报告 8 类、公众号文章）。
- 3 个 Renderer：lawdesk_standard（版式令牌排版，已通过 OOXML 校验）、template_clone（品牌母版替换正文区）、template_fill（表单占位符与表格行）；verify.py 做 Judge 阶段机械检查。
- 2 套版式令牌：lawdesk-standard（楷体/Arial，源自原版式规范技能）、lawdesk-letter（仿宋/Times New Roman，源自 lawyer-letter，待统一决定）。
- Meta-Spec：新增 Spec 的标准与登记流程。
- 与 lawdesk-casebench 对接：任务目录、成果登记、审查登记。
