---
description: 打开律所工作台看板（运行中优先，四类分区）。用法：/lawdesk [诉讼|顾问|专项|其他]
argument-hint: "[分类]"
---

调用 `lawdesk_board` 打开律所工作台看板。$ARGUMENTS 若是分类名（诉讼/顾问/专项/其他），作为 category 传入；为空则看全部。
展示后用一两句话概括：在办几个、运行中几个、运行完未读几个、期限最近的是哪个。
若提示未设置案件库根目录：问用户案件库放在哪（给出提示里的建议路径），再用 `lawdesk_settings` 设置，不要自己选目录（这两个管理工具默认收起，先调 `lawdesk_tools` action=enable group=maintenance 打开）。
若提示有技能冲突：先按上条打开管理组，再调用 `lawdesk_doctor` 把冲突列给用户。
