# CHANGELOG

## 0.4.2（2026-10-29）
- **常法事项子目录编号改为日期 YYMMDD**（用户决策）：`bench.py item add` 生成的事项夹由三位自增号（001_）改为建事项当日日期（261029_事项名）；同日同类别同名时加 _2 后缀。文档同步：SKILL.md、directory-protocol、counsel.json、project-info 模板。存量两卷（某客户甲、某客户乙）已迁移并改写状态路径。

## 0.4.1（2026-10-29）
- **诉讼预设再调整**（用户决策）：取消 00_日程管理（工作记录走 WORKLOG，工时记卷根 `00-工时记录.md`，`time add` 与 init 的工时落点同步改为卷根）；委托材料改为可写（可新建、可修改，不覆盖已交付签署版）；案件分析与法律研究合并为 `03_研究与分析`（RA/AA 同放）；证据材料更名 `04_我方证据材料` 且可写；`08_法院送达` 更名 `07_法院文件`，收全部送达材料（传票、通知、庭审笔录、判决书、裁定书、调解书）；目录重排为"委托→客户原始材料→分析→我方证据→文书→对方→法院"，编号 01–07。
- **常法卷新增 `05_律师函`**（按事项建子目录，同三分结构），工作报告改号 `06_工作报告`；`item add` 类别增加律师函。
- 同步：SKILL.md、directory-protocol、classification-guide、migration、system-map、bench.py 示例；lawdesk-drafting / lawdesk-research-analysis / lawdesk-material-prep / AGENTS.md 中的路径引用；目录命名规范更新。

## 0.4.0（2026-10-29）
- **目录命名全面切换为 `NN_名称`（下划线，无 emoji、无空格、无短横线）**，命名纪律定为本技能自有规范。预设 JSON、SKILL.md、references、模板、bench.py 示例同步改写；validate 新增目录名规范检查（含 emoji/空格即 warning）。
- **预设精简为三种**：litigation 诉讼（09 庭审笔录并入 02 案件分析、10 综合报告并入 06 法律文书、11 参考文件并入 03 法律研究）；**新增 counsel 常法预设**（00_委托与日程 + 01 合同审核/02 制度审核/03 日常咨询/04 专项意见按事项建子目录 + 05 工作报告）；non-litigation 更名定位为"专项"（05 往来沟通并入 02 客户提供）。删除 consultation、dd、trademark×2、patent×3 共 7 个预设及其模板（尽调/商标/专利按专项建卷）。
- **常法事项子目录机制**：新增 `bench.py item add/list`，在业务目录下创建 `NNN_事项名/{01_客户文件【只读】,02_律师工作,90_转换件}`；客户文件与律师工作分开，转换件在事项文件夹内（常法卷根不设全局 90_转换件）。
- 案卷命名采用 `[客户简称]_[类型]_[事项简称]_[年度]`（诉讼/常法/专项三类型）；律所编号改由 `--code` 承载，不作目录名。
- 修复：trademark 预设发票归类误指注册证目录（预设已删除，规则不再生效）；`_fill_template` 对无空格目录名的占位符替换失效（改为按前导数字取键）；case-info.md 过期的 YAML 期限源说明。
- 生态同步：lawdesk-material-prep / lawdesk-research-analysis / lawdesk-drafting 的目录名与 fallback 更新（ra_init 在无研究目录的常法卷回落到 drafting 目录）；legal-dd-workflow 由 `--type dd` 改为 `--type non-litigation` 并附目录映射；产出位置约定同步；命名规范升级（类型三分法 + 卷内结构三模板）。

## 0.3.2（2026-10-23）
- 删除 `legacy/`（new-case 原文存档与对应表）：存档内嵌套 SKILL.md 会被技能扫描器识别并告警；其能力已全部吸收，模板与 `templates/` 完全重复。迁移路径见 references/migration.md，吸收明细见 0.3.0 条目。主 SKILL.md 参考表同步移除 `legacy/` 行。

## 0.3.1（2026-10-19）
- 开工新增第 5 步「同步冲突快检」：案件目录在同步盘上时，扫描文件名含 conflict/冲突/的冲突副本/_conflicted_copy 的文件，命中即暂停请用户先解决（适配本机同步盘环境）。
- 收工新增第 2 步「确认结论回流自检」：本轮用户确认过的事实修正、证据取舍、策略选择、对外口径必须当轮落盘（fact add 注明来源与 verified 状态；取舍与口径用 note/task），AI 主动提示不等用户提醒。

## 0.3.0（2026-09-28）
- 全盘核查 new-case 吸收情况并补齐：类型自动检测（detect、init --detect-from）；材料归类（classify：顺序匹配、子目录整体随行、copy2 保留时间戳、待分类兜底）；商标 2 个、专利 3 个子模板预设；全部预设补入 detection 与 classification 规则；案件/项目信息卡与工时记录自动生成；time add；board 待办与期限视图；案件编号规则与参照度编号；classification-guide 全文；new-case 模板与原文存档（legacy/）。

## 0.2.0（2026-09-24）
- 四个超级 Skill 齐备：路由表改指 lawdesk-material-prep、lawdesk-research-analysis、lawdesk-drafting；routing.md 改为交接契约，删除已解决的“依赖缺口”一节。
- 新增 references/system-map.md（体系总图、保留工具、停用清单），替代独立的改造路线图。

## 0.1.1（2026-09-24）
- 文书任务目录对接 lawdesk-drafting 四步写作法：`00-spec.md` 改为 `00-任务单.md`，明确 Spec（通用标准）与任务单（本案实例）的区别。
- 路由表中文书环节统一指向 lawdesk-drafting；Judge 阶段登记为主办自查（可隔离上下文），对抗复核仍须用户触发。

## 0.1.0（2026-09-24）
- 首版。整合 new-case（诉讼 12 目录与分类经验）、legal-dd-workflow（Handoff 会话纪律）与 legal-case-bench（MIT，Matter 身份、四层分离、成果哈希、复核版本绑定、案件笔记）的设计。
- 新增 `scripts/bench.py`：init / adopt / fact / issue / task / deadline / artifact / review / note / brief / stale / validate；仅依赖 Python 标准库。
- 新增四个目录预设：litigation / consultation / non-litigation / dd；新增 90 转换件目录。
- 与 new-case 的差异：不再内置商标、专利预设；原件目录只读，不做自动重命名。
