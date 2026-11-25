# 第五步 登记（lawdesk-casebench 案件）

1. 成果登记：`python3 <lawdesk-casebench>/scripts/bench.py artifact register --case <案件根> --kind prep --path "90_转换件/_抽取/事实卡.md" --title "事实卡"`；时间轴、主体表、金额表、核数记录同样登记。
2. 关键事实入账：对后续论证必需的事实逐条 `fact add`：
   - 原件记载且已回原件核对：`--kind material_record --source <原件相对路径> --locator <第x页/第x条> --verified`
   - 当事人陈述：`--kind party_statement`
   - 推断：`--kind model_inference`
   不必把事实卡全部入账；入账的是会被争点、文书引用的事实。
3. 疑点与缺口：`task add` 登记需要客户补充或核实的事项；影响争点的用 `issue link --gap` 挂到争点上。
4. 笔记：追加一条 `document` 类型笔记：处理了哪些材料、主要发现、疑点数量、成果路径。

不在案件中时：跳过登记，把四张表和核数记录作为交付物。
