# 通用版式规范（楷体/Arial 律师文书版式）逐项映射

通用版式规范的全部内容在本技能中的落点。版式数值集中在 `tokens/lawdesk-standard.json`，由 `lawdesk_standard.py` 执行，由 `verify.py --spec lawdesk-standard` 逐项审计（113 项）。

## 一、格式规范（第一至六节）

| 原规范条目 | 规范值 | 落点 | 审计 |
|---|---|---|---|
| 1 承办律师信息 | 〔律所名称〕 / 〔承办律师〕，体现于落款（tokens 占位符，使用者按自身信息替换） | tokens `signature.default`；Markdown `@sign-default`；SKILL.md 全局规则 6 | 人工（Judge 格式层） |
| 2.1 DocDefaults 四槽 Arial | ascii/hAnsi/eastAsia/cs = Arial | `_styles()` 整段重写 docDefaults，删除主题字体 | ✓ |
| 2.1 Normal 与各标题 eastAsia 楷体 | 四槽齐全，eastAsia=楷体 | `style_xml()` | ✓ |
| 3 字号 | H1 三号 32；H2/H3/正文 小四 24；sz 与 szCs 同值 | tokens `normal/h1/h2/h3.sz` | ✓ |
| 4.1 Normal | widowControl/adjustRightInd/snapToGrid=0；段前后 0.5 行；1.5 倍行距；首行 2 字符（420/200）；两端对齐；kern 2；lang en-US/zh-CN/ar-SA | tokens `normal`、`lang` | ✓ |
| 4.2 Heading 1 | keepNext+keepLines；段前后 1 行；无缩进；居中；大纲 0；加粗；kern 44；32 | tokens `h1` | ✓ |
| 4.3 Heading 2 | keepNext+keepLines；段前后 0.5 行；**左对齐**；**继承**首行缩进；大纲 1；加粗；24 | tokens `h2`（样式不设 ind） | ✓ |
| 4.4 Heading 3 | keepNext+keepLines；段前后 0.5 行；**不加粗**；继承两端对齐与首行缩进；大纲 2 | tokens `h3`（不设 ind、jc、b） | ✓ |
| 4.5 正文段落 | 直接用 Normal，不另设格式 | 正文段落无 pPr | ✓ |
| 5 间距速查表 | 同上 | 同上 | ✓ |
| 6.1 页面 | A4 11906×16838；上下 1440；左右 1795；页眉页脚 708；网格 linePitch 360、charSpace 0 | tokens `page`；`_section()` | ✓ |
| 6.2 页脚 | 居中“第 X 页 共 Y 页”，PAGE/NUMPAGES 域，9pt，文本框居中于页边距区域 | `_section()`：图文框（framePr，水平居中于页边距）+ 域代码；页脚样式无段距 | ✓ |
| 6.3 落款 | 正文格式、右对齐、无首行缩进；前置 2 个空段（正文行距） | `signature()` | 人工 |
| 6.4 分隔线 | 段落下边框 single/000000/sz6/space1；段前后 120 | `divider()`（同时把 beforeLines/afterLines 清零，否则相对值会覆盖 120） | ✓ |
| 6.5 表格 | 宽度＝内容区（见下注）；居中；autofit；四边及内线 single sz4 auto；表头 D9D9D9、加粗居中、跨页重复；单元格边距上下 80 左右 120；单元格段落无缩进、单倍行距、snapToGrid=0 | `table()` 直接写出全部属性，不依赖 Word 内置表格样式 | ✓ |
| 6.6 典型结构·备忘录/意见书 | 标题→元数据→分隔线→一、→（一）→正文→分隔线→免责声明→空段×2→落款 | `specs/memo.md` | Spec |
| 6.6 典型结构·合同 | 标题→当事人→第一条→（一）/1.→条款→签署页 | `specs/contract-drafting.md` | Spec |
| 适用范围：声明书/承诺书/授权书 | — | `specs/statement.md` | Spec |
| 适用范围：律师函、法律意见书/备忘录、授权委托书 | — | `specs/lawyer-letter.md`、`specs/memo.md`、`specs/filing-forms.md` | Spec |
| 适用范围：尽职调查报告 | — | legal-dd-workflow（保留的专项工具） | — |

**表格宽度说明**：原规范写 8532 DXA，但 A4 宽 11906 减去左右页边距各 1795 后，内容区只有 8316 DXA。按 8532 生成的表格两侧各溢出约 0.19 cm，与分隔线、正文边缘不齐。现按规范本意（“A4 页面内容区域”）取 8316。如确需 8532，改 tokens `table.width`。

## 二、生成流程（第七节）
原流程“确认内容 → 生成文本 → docx-js 生成 → 加落款 → 输出”已由四步写作法取代：内容由 Madman/Architect/Carpenter 完成，生成由 `lawdesk_standard.py` 完成（Python，无需安装 docx-js），落款由 `@sign`/`@sign-default` 完成，输出与登记见 SKILL.md 第五节。

## 三、常见错误清单（第八节）→ 自动审计

| 原错误 | 审计项 |
|---|---|
| 中文显示为宋体/黑体 | `* rFonts eastAsia`、`主题字体覆盖` |
| 数字/字母显示为楷体 | `* rFonts ascii/hAnsi` |
| 一级标题有缩进 | `Heading1 ind firstLine/firstLineChars` |
| 行距不是 1.5 倍 | `* spacing line/lineRule` |
| 段间距为 0 / 使用绝对值 | `* spacing beforeLines/afterLines` |
| 落款信息缺失 | Judge 格式层人工检查 |
| 二级标题两端对齐 | `Heading2 对齐` |
| 首行缩进使用固定值 | `Normal ind firstLineChars` |
| 表格使用百分比宽度 | `表格宽度` |
| 缺少页码 | `页脚含 PAGE/NUMPAGES 域` |

## 四、本次复查发现并修正的问题（0.2.0）

| # | 问题 | 后果 | 修正 |
|---|---|---|---|
| 1 | 文档语言东亚为 en-US，Normal 无 lang | 中文标点压缩、行首行尾禁则按英文处理，排版“发怪” | docDefaults 与 Normal 设 zh-CN |
| 2 | 兼容模式 14（Word 2010） | Word 标题栏显示“兼容模式”，部分排版按旧规则 | 改为 15 |
| 3 | Normal 缺 szCs 与 kern；H1 缺 kern 44；H3 缺 szCs | 与规范不符；部分字符按 11pt 回退 | 补齐 |
| 4 | 页脚样式继承 Normal 的段前后 0.5 行、1.5 倍行距 | 页码位置上移、页脚区域变高 | 页脚样式清零段距、单倍行距；页码改为居中图文框 |
| 5 | 页脚域代码挤在一个 run 内 | 部分 Word 版本页码不刷新 | 每个域字符单独成 run |
| 6 | 分隔线未设段距，继承 0.5 行 + 1.5 倍行距 | 分隔线上下空白过大 | 段前后 120，相对值清零 |
| 7 | 表格宽 8532 超出内容区；缺 autofit；依赖内置表格样式 | 表格两侧溢出 | 宽 8316，属性全部显式写出 |
| 8 | 沿用 python-docx 默认模板的段落默认值（段后 200、行距 276）与标题链接字符样式 | 非正文元素间距异常；在 Word 中改样式时可能带入蓝色标题 | docDefaults 段落属性清空，删除标题链接字符样式 |
| 9 | H2/H3 样式自带首行缩进、H3 显式两端对齐 | 与“继承 Normal”的规范写法不一致，改 Normal 时标题不跟随 | 按规范改为继承 |
| 10 | 文档属性作者为 python-docx | 文件属性暴露生成工具 | 作者与最后修改者取 tokens `author`（通用版默认为空，可由使用者配置），标题取文件标题 |
| 11 | 规范覆盖的合同、声明书/承诺书/授权书无对应 Spec | 起草合同时没有结构与签署页规则 | 新增 contract-drafting、statement 两份 Spec |
