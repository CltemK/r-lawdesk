# CHANGELOG

## 0.3.0（2026-10-19）
- 新增案由级知识底座（方法论参考要件审判与请求权基础体系，全部重写为本技能统一格式）：
  - `references/claim-basis-method.md`：请求权基础检索顺序 11 级；规范性质四分（主要/辅助/抗辩/否认）及使用规则；竞合择优四维（举证难度/时效/赔偿范围/管辖，AI 不代选）；抗辩与否认识别（举证责任分配）；要件库未覆盖案由的降级路径。
  - `references/claim-elements/`：10 份案由要件库（合同 9 子案由、侵权 4、物权与不当得利 4、房产 4、公司股权 4、担保 5、婚家继承 5、劳动 1、知产 1、人格权 4），每个子案由统一四段（请求权基础/构成要件与举证责任/常见抗辩四分/审查提示）；`_index.md` 含文件清单、覆盖边界与 12 处待核条号登记。
  - 建库时已修正参考源三处硬伤：保证方式推定（民法典 686 条已反转为一般保证）、建工合同无效事由、买卖逾期付款违约金口径（LPR 四倍→585 条+通则解释 65 条+买卖合同解释 18 条 4 款）。
- `workflow/04-analyze.md`：新增第 0 步"定方向"（先走请求权基础检索顺序、读案由要件库）；第 7 步抗辩按权利障碍/消灭/阻止/否认定性并据此核对举证安排。仅接线不改五步结构。
- `templates/要件对照表.md`：补填写口径（规范性质标注、否认不转移举证责任、案由库对照）。
- `evals/evals.json`：新增触发用例 1 条（二手房买卖路径分析）、质量断言 1 条（规范性质标注与案由库引用）。

## 0.2.0（2026-09-28）
- 全盘核查 5 个并入技能：原文全文存档于 legacy/（含 legal-case-analysis 全部 references、templates、examples）；新增 criminal-assessment Spec；workflow 各步写明对应原文（问题树、检索衔接、九步法、复杂民商事十步、论证与风险评级、报告深度控制、迭代上下文、分析底稿格式）；新增四个原模板；冲突裁决 CONFLICTS.md。
## 0.1.0（2026-09-24）
- 首版。五步流程（问题→检索→核验→分析→成果）× 8 份研究 Spec。
- 并入：lawmcp-legal-research（通道规范与工具契约原样保留）、legal-case-analysis（要件式分析，重新编写）、litigation-case-strategy 第一至五节、hidden-debt-case-analysis（方法与 57 案案例库原样保留）、china-opposing-counsel-review（完整输出结构保留，检索通道改为统一规则）。
- 统一来源阶梯 A–F、检索账本、三层筛选；删除对未安装的 yuandian-law-search、zhihe-legal-research 的依赖。
- 新增 official-sources.md、四个模板、ra_init.py。
