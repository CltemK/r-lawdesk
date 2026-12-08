# Meta-Spec：如何编写一份文书 Spec

Spec 回答“这类文书做到什么程度才算好”。它只写**该类文书特有**的要求；四阶段的通用做法已在 `workflow/` 中，不在 Spec 里重复。

## 一、何时新建 Spec，何时复用

- 新文书与既有 Spec 的**受众、目的、结构**有两项以上不同 → 新建。
- 只是同一文书的变体（如催款型/解除通知型律师函；诉讼方案/非诉方案）→ 在原 Spec 中加“变体”小节。
- 版式能被现有 Template 承载 → 复用 Template；只有出现新的品牌母版或官方表单时才新增 Template。

## 二、文件结构（必须齐全，顺序固定）

```
---
spec_id: 英文小写，连字符
name: 中文名称
version: 0.1.0
renderer: lawdesk_standard | template_clone | template_fill | elements_form_fill | markdown
layout_profile: client | litigation | contract     # renderer 为 lawdesk_standard 时必填
template: renderers/tokens/lawdesk-client.json | renderers/tokens/lawdesk-litigation.json | renderers/tokens/lawdesk-contract.json | templates/xxx/
audience: 读者
checkpoints: [architect]      # 需要用户确认的阶段；表单类可为 []
style_profile: litigation | client | chat | public | none   # 对应 style/00-目标识别.md；合同正文填 none（旧字段 dna: false 等价）
file_name: "{文书名}_{对方或事项}_v{n}.docx"
---

# {名称} Spec

## 0 前置/选型（可选）
- 仅在存在前置排雷或子类型路由时保留。

## 1 搜集标准（Madman）
- 必备事实：……
- 必备证据/材料：……
- 必备依据：……
- 信息边界：不得使用的材料、不得写入的内容

## 2 架构标准（Architect）
- 固定结构：……
- 核心部分与论证路径：……
- 篇幅：……

## 3 起草标准（Carpenter）
- 口吻与称谓：……
- 表达要求：……
- 内容深度：……
- 常用句式与禁用写法（仅限本类特有）

## 4 审查标准（Judge）
- 专项检查项（在 workflow/04-judge.md 通用清单之外）：……
- 常见问题：……

## 5 渲染说明
- Renderer 参数、Markdown/fields 写法、母版字段位置

## 来源与变更
- 来源技能或范本；版本变更记录
```

## 三、写作要求

1. 每条标准都要**可检验**：写“诉讼请求逐项列明金额、计算基数、起止日期”，不写“诉讼请求应当清楚”。
2. 标准来自实务：优先沉淀用户纠正过的错误、法院或客户退回的原因。
3. 不写通用法律知识，不抄法条全文；需要的法条只列名称和条号，由 Judge 回核。
4. 篇幅：Spec 正文一般不超过 120 行；较长的范本、字段表放 `templates/` 并在 Spec 中引用。
5. 文风分工：通用文风、措辞、标点与去 AI 味纪律由 `style/00-目标识别.md` ~ `03-去AI味守则.md` 及对应 DNA 语料（`裁判文书DNA/`、`法律顾问文书DNA/`、`中伦视界DNA/`）承载，Spec 不重复；`style_profile: none`（或 `dna: false`）的合同类 Spec 应在其「起草标准」自行写明条款式文风要求；Spec 只写**本类文书特有**的句式与禁用写法。
6. 章节顺序：`## 1 搜集标准` → `## 2 架构标准` → `## 3 起草标准` → `## 4 审查标准` → `## 5 渲染说明` → `## 来源与变更` 顺序固定（版式参数并入 `## 5 渲染说明`，不得把审查标准挤到 `## 5`）。
7. 新 Spec 完成后：在 `_registry.json` 登记触发词、Renderer、Template；在 `evals/evals.json` 增加至少一条触发用例和一条质量断言；更新 CHANGELOG。

## 四、Spec 修改纪律

- 修改标准时同步修改版本号，并在“来源与变更”写明原因（如“2026-10 某院退回：证据目录未写证明对象”）。
- 删除标准前确认没有其他 Spec 或材料包依赖它。
