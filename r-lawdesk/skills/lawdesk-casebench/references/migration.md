# 迁入既有案件

## 1. new-case 旧 12 目录

```
python3 scripts/bench.py adopt --case "<案件目录>" --type litigation          # 演练：显示映射与将新建目录
python3 scripts/bench.py adopt --case "<案件目录>" --type litigation --apply  # 只新增控制文件和缺失目录
```

- 不移动、不改名任何材料；旧 `[案件编号].yaml`、案件信息看板、待办事项继续保留，可由用户决定是否把其中期限和待办用 `deadline add` / `task add` 登记。
- 旧 00_日程管理、09 庭审笔录、10 综合报告、11 参考文件目录保留原地：新增工时记卷根 `00-工时记录.md`，后续新增庭审笔录放 07_法院文件，综合报告放 05_法律文书，参考文件放 03_研究与分析，旧目录不再投入新件。
- 旧目录名含 emoji 或空格的，不改名、不重建；`matter.json.layout.dirs` 按实际名记录，各技能按记录寻址。
- 迁入后 `type/role/stage/case_tier` 为 unknown，由用户补齐，不推断。

## 2. 尽调项目（DD_Handoff）

用 `--type non-litigation` 托管项目根目录（旧 `--type dd` 预设已并入专项：底稿归 02_客户提供，网核与访谈归 03_研究与分析，分章起草归 04_文书与交付，客户意见归 02_客户提供）。DD_Handoff 继续作为 legal-dd-workflow 的专项交接文件；其中的"口径锁定表"条目逐条以 `note --type user_instruction` 登记，"后续工作"以 `task add` 登记，此后以 `_case_state.json` 为准，Handoff 只保留阶段叙述。

## 3. 散乱文件夹

先 `init` 一个新案件，再把散乱文件**复制**（保留时间戳）到对应只读目录，源文件夹保留至用户确认后自行删除。分类拿不准的放 `_待分类/`（诉讼在 `04_客户提供/`、专项在 `02_客户提供/`、常法在 `00_委托与日程/` 下），不替用户判断。常法材料先 `item add` 建事项，再归入事项内 01_客户文件。

## 4. Claude.ai 聊天环境

用户上传压缩包 → 解压到 `/home/claude/` → 按上述方式托管 → 工作完成后整包输出。提醒用户：迁移前先备份原目录。
