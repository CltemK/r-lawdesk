# AlphaLawyer MCP 工具契约

## 工具发现与数据源门槛

除用于发现延迟工具的 `tool_search` 外，第一次法律数据工具调用必须是 `legal_provider_status`，不能先调用任何案例或法规工具。

- `selectionRequired=true`：调用 `select_legal_provider`，让用户在客户端选择；模型不得填写 `provider` 代替用户作决定。
- 已有选择：只使用状态结果所列的对应数据源工具。需要切换时，再调用 `select_legal_provider({ forcePrompt: true })` 让用户选择。
- 工具未出现在当前上下文：用 `tool_search` 按确切名称发现延迟工具。不要调用 `list_mcp_resources` 或 `list_mcp_resource_templates` 代替工具发现。
- 直接调用原生 `tool_search` 和返回的 `mcp__alphalawyer.*` 工具，不通过 `exec`、`wait` 或同类通用入口拼接、转发工具名。
- 用户明确要求 AlphaLawyer 时，MCP 不可用不得静默改用 LawMCP、威科、网页搜索或记忆材料。先报告具体障碍，等待用户授权替代路线。

常用发现词：

`legal_provider_status select_legal_provider search_laws get_law_hit_articles batch_get_law_materials prepare_legal_research batch_search_cases advanced_search_cases search_case_court_opinions batch_get_case_details`

## 普通检索

`search_cases`

- `keywords: string[]`：模型决定关键词，MCP 仅转换为 AlphaLawyer 全文查询。
- `referenceLevel?: "指导性案例" | "入库案例" | "公报案例" | "典型案例" | "优案评析" | "类案参考" | "精选案例" | "仲裁案例"`：限定参照级别；入库案例即人民法院案例库。MCP 自动在表达式末尾追加 `参照级别:数字码` 并在回显 query 中透明展示。
- `filters?: object`：结构化筛选（与表达式为且关系），MCP 拼接为已验证片段并回显。字段：`causes`（具体案由名数组，或关系，`案由_0:A||B`）、`caseCategory`（民事/刑事/行政/执行/国家赔偿，`案由:值`）、`court`（法院精确全名）、`courtLevel`（最高/高级/中级/基层人民法院）、`region`（省级行政区**全称**，如 湖北省、内蒙古自治区）、`trialStage`（一审/二审/再审/执行/死刑复核/破产/督促/公示催告/国家赔偿/特别程序，码1-10）、`documentType`（判决/裁定/调解/决定/通知/公告/仲裁裁决，码1-7）、`judgmentDateFrom+To`（成对 YYYY-MM-DD，`裁判日期:A TO B`）、`claimAmountFrom+To`（成对，元，`标的额:A TO B`，仅匹配文书载明标的额的案例）。对象为 strict：未知键、单边区间均被拒绝。
- `excludeTerms?: string[]`
- `page?: number`，`pageSize?: number`，`order?: string`

`search_laws`

- `keywords: string[]`
- `field: "title" | "fullText"`
- 其他分页参数同案例检索。

普通检索不是自然语言问答。关键词保持短而可检索，不把整段事实描述作为单个关键词。

若当前工具集没有暴露 `search_cases`，使用 `search_case_court_opinions` 获取案例候选。该工具返回的是 AlphaLawyer 已有法院观点片段、元数据和链接，不是完整判决书，也不负责提炼或比较裁判规则。

## 高级检索

`advanced_search_cases`、`advanced_search_laws`

- `query: string`：由模型构造的 AlphaLawyer 高级检索表达式；MCP 原样转发。
- `excludeTerms?: string[]`
- 分页和排序参数同普通检索。

已确认的基础表达式（全部经 2026-10-14 探针验证：上游只认表达式内的筛选，body 参数一律无效；组合为且语义）：

- 案例或法规全文：`全文:关键词`
- 法规标题：`标题_0:法规名称`
- 案例参照级别限定：`参照级别:数字码`。码表：1=公报案例、2=指导性案例、7=优案评析、8=典型案例、9=类案参考、10=精选案例、11=入库案例（人民法院案例库）、12=仲裁案例
- 具体案由：`案由_0:案由名`（精确名称如 民间借贷纠纷；多值 `A||B`）
- 案件大类：`案由:民事|刑事|行政|执行|国家赔偿`
- 法院：`法院:法院精确全名`；法院层级：`法院层级:最高人民法院|高级人民法院|中级人民法院|基层人民法院`；地域：`地域:省级行政区全称`（湖北省可用、湖北不可用）
- 审理程序：`审理程序:码`（1一审 2二审 3再审 4执行 5死刑复核 6破产 7督促 8公示催告 9国家赔偿 10特别程序）
- 文书类型：`文书类型:码`（1判决 2裁定 3调解 4决定 5通知 6公告 7仲裁裁决）
- 裁判日期区间：`裁判日期:YYYY-MM-DD TO YYYY-MM-DD`（年份也可 `年份:YYYY`）
- 标的额区间：`标的额:数值 TO 数值`（元；仅匹配文书载明标的额的案例；区间符号用 TO，用连字符会 HTTP 500）
- 行业筛选不被上游识别，勿用
- 多条件以英文逗号连接。
- 同义或备选词可用 `A||B`，但使用前应以小结果集验证。

对未验证的字段名或过滤语法，不要猜测后直接用于最终报告。先运行小结果查询并检查法院、日期等元数据；不符合时改为宽检索后在模型侧筛选。`page` 从 1 开始，`pageSize` 最多为 20；数量型任务应记录每一页的取回数，并在案号、记录 ID 两个维度去重。

复杂请求按法律要件和事实争点拆组，不写一个超长表达式。例如，建工工资争议可分别检索：

- 总包先行清偿及其适用前提；
- 自然人是否属于农民工、班组长或实际施工人员；
- 请求款项属于劳动报酬、计件工资，还是工程款、机械费或燃油折旧；
- 分包单位欠薪、总包已付款、承揽关系以及程序与时间效力抗辩。

上述分组只是查询起点。应根据首轮误报词调整，不得把示例本身当作裁判规则。

## 详情和条文

- `get_case_detail({ id, focus? })`：返回元数据、裁判段落和链接。`focus` 是 1 至 8 个确定性文本匹配词；研究工作流应传入 2 至 5 个争点词以压缩上下文。若 `truncated=true`，只使用实际返回段落，不推断省略内容。
- `get_law_detail({ id })`：返回法规元数据、简介和链接。
- `get_law_hit_articles({ id, query })`：在本地对法规条文作确定性文本匹配。
- `search_case_court_opinions`：返回上游已有法院观点字段，不做观点比较。

法规检索使用稳定顺序：

1. 先用 `search_laws` 按标题或全文定位法规。
2. 原样复制返回的法规记录 ID。
3. 用 `get_law_hit_articles` 定位条号或关键词；多部法规再用 `batch_get_law_materials`。
4. 核对法规状态、文号、发布日期和施行日期，不从旧报告或记忆补写。

## 批量低消耗工具

- `prepare_legal_research({ lawQueries, caseQueries })`：标准研究的第一步。一次提交模型制定的 1 至 3 组法规查询和 2 至 4 组案例查询；MCP 内部串行检索、按 ID/案号去重，只返回紧凑候选集。
- `batch_search_cases({ queries })`：一次提交 1 至 4 组模型构造的案例表达式，每组最多 5 条。优先于连续调用多个案例检索工具。
- `batch_get_case_details({ cases })`：一次提交 1 至 6 个模型已筛定的案例 ID 和各自 `focus`。数量型正式报告分批核验全部入选案例。
- `batch_get_law_materials({ laws })`：一次提交 1 至 4 个法规 ID；每个 `query` 应合并多个条文匹配词，例如 `真实意思表示 虚假意思 借款合同`。

批量工具只减少模型往返次数。它们在 MCP 内部仍串行访问 AlphaLawyer，不提高并发，也不替模型制定查询、筛选案例或解释材料。

## 输出字段

案例通常包括 `id`、`title`、`caseNumber`、`court`、`judgmentDate`、`cause`、`courtOpinion`、`url`；限定或核对参照级别时可看 `referenceLevelCode`（数字码，同上表）与 `libraryEntryNo`（入库案例的入库编号，普通文书为空）。`batch_search_cases`、`prepare_legal_research` 的每组案例查询同样支持 `referenceLevel` 与 `filters`；核验工具的检索账本会同时回显原始 query、filters 与拼接后的 effectiveQuery。

法规通常包括 `id`、`title`、`status`、`issuer`、`documentNumber`、`publishDate`、`effectiveDate`、`matchedText`、`url`。

`matchedText`、`caseSummary` 和 `courtOpinion` 均为上游字段。引用时保持其证据层级，不把检索摘要冒充裁判文书全文。

`id` 和 `url` 均按不透明标识处理：逐字复制，不自行改写、推导或拼接。报告中区分以下核验层级：

- 原始文书已核验；
- 案例详情已核验；
- 法院观点字段；
- 仅元数据。

## 检索账本

正式报告至少保留：

- 检索日期和所选数据源；
- 每组查询表达式、排除词、页码和排序；
- 上游命中数、实际取回数、去重后数量和入选数量；
- 按案号与记录 ID 的去重结果；
- 主要排除理由、截断情况和未核验边界。

用户要求“至少 20 件”等最低数量时，先取得冗余候选，再确认最终至少有 20 个不同案号或可证明属于不同案件的记录。不得用同一案件的不同程序文书无说明地凑数；确有分析价值时，应按同一案件分组。

## 错误处理

- `TOOL_NOT_FOUND` 或工具未暴露：先用 `tool_search` 查找确切工具名；`legal_provider_status` 仍不可用时停止检索。
- `unsupported custom tool call: execexec`、`unsupported call: waitwait` 或同类重复工具名错误：认定为当前会话的宿主工具路由在进入 MCP 前失败，不属于 AlphaLawyer 登录、鉴权或检索错误。不要继续用通用执行入口反复试错。
- `selectionRequired=true`：调用 `select_legal_provider`，等待用户选择，不能跳过。
- `AUTH_EXPIRED`：请用户重新运行 AlphaLawyer 官方 CLI 登录。
- `PERMISSION_DENIED` 或连接失败：报告工具名、错误原文和发生阶段，不声称已经完成检索。
- `RATE_LIMITED`：停止并稍后重试，不提高并发。
- `INVALID_RESPONSE`：报告具体工具失败，保留已核验结果，不猜测缺失内容。
- `truncated=true`、`omittedResults` 或批量结果缺项：拆分批次或逐件读取，只使用实际返回内容。
- 链接无法打开时保留记录 ID、案号和标题，提示前端路由可能变化。

发生线程级路由错误时，按以下顺序恢复：

1. 用 `/mcp verbose` 或 `codex mcp list` 确认 `alphalawyer` 服务器已启用；不要输出配置中的环境变量值。
2. MCP 已启用但当前会话仍无 `tool_search` 或 `mcp__alphalawyer.*` 时，记录任务 ID 和原始错误，改在更新技能后新开的会话中复测。
3. 新会话仍未接入工具时，待正在运行的任务结束后重启 Codex，再复测一次。
4. 重启后仍出现重复工具名错误时，按 Codex 客户端路由缺陷提交反馈；不得把该错误归因于 AlphaLawyer。
