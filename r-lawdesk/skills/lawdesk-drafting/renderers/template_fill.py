#!/usr/bin/env python3
"""Renderer：template_fill —— 在固定格式的表单母版中替换占位符，不改动版式。
适用：授权委托书、法定代表人身份证明书、证据目录、民事委托代理合同、债券簿记建档意见书等。

fields.json：
{
  "replace": {"[委托人名称]": "湖北某某有限公司", "【金额】": "……"},
  "table_rows": {"table": 0, "keep_header_rows": 1, "rows": [["1", "《施工合同》（编号）", "证明……"], ...]}
}
- replace：跨 run 替换（段落、表格、页眉页脚均处理）；保留该段首个 run 的字体格式。
- table_rows（可选）：以表格最后一行为格式样本，清除原数据行后按 rows 重建。
- 未提供的占位符原样保留，脚本结束时列出，供交付前补齐或向用户确认。

用法：python3 template_fill.py template.docx fields.json output.docx
"""
from __future__ import annotations

import copy
import json
import re
import sys
from pathlib import Path

from docx import Document
from docx.oxml.ns import qn

PH = re.compile(r"(\[[^\]\n]{1,30}\]|【[^】\n]{0,30}】)")


def iter_paragraphs(doc):
    def walk(container):
        for p in container.paragraphs:
            yield p
        for t in getattr(container, "tables", []):
            for row in t.rows:
                for cell in row.cells:
                    yield from walk(cell)
    yield from walk(doc)
    for s in doc.sections:
        for part in (s.header, s.footer, s.first_page_header, s.first_page_footer):
            yield from walk(part)


def replace_paragraph(p, mapping):
    runs = p.runs
    full = "".join(r.text for r in runs)
    if not full or not any(k in full for k in mapping):
        return
    new = full
    for k, v in mapping.items():
        new = new.replace(k, v)
    runs[0].text = new
    for r in runs[1:]:
        r._r.getparent().remove(r._r)


def fill_table(doc, spec):
    t = doc.tables[spec.get("table", 0)]
    keep = spec.get("keep_header_rows", 1)
    sample = copy.deepcopy(t.rows[-1]._tr)
    for row in list(t.rows)[keep:]:
        t._tbl.remove(row._tr)
    for values in spec["rows"]:
        tr = copy.deepcopy(sample)
        # 防跨页腰斩：自动补齐 cantSplit
        trpr = tr.find(qn("w:trPr"))
        if trpr is None:
            from docx.oxml import OxmlElement
            trpr = OxmlElement("w:trPr")
            tr.insert(0, trpr)
        if trpr.find(qn("w:cantSplit")) is None:
            from docx.oxml import OxmlElement
            trpr.append(OxmlElement("w:cantSplit"))
        t._tbl.append(tr)
        row = t.rows[-1]
        for cell, val in zip(row.cells, values):
            p = cell.paragraphs[0]
            if p.runs:
                p.runs[0].text = str(val)
                for r in p.runs[1:]:
                    r._r.getparent().remove(r._r)
            else:
                p.add_run(str(val))
            for extra in cell.paragraphs[1:]:
                extra._p.getparent().remove(extra._p)


def main(template, fields_json, output):
    doc = Document(template)
    fields = json.loads(Path(fields_json).read_text(encoding="utf-8"))
    if "table_rows" in fields:
        fill_table(doc, fields["table_rows"])
    mapping = fields.get("replace", {})
    for p in iter_paragraphs(doc):
        replace_paragraph(p, mapping)
    z = doc.settings.element.find(qn("w:zoom"))
    if z is not None and z.get(qn("w:percent")) is None:
        z.set(qn("w:percent"), "100")
    doc.save(output)
    left = sorted({m for p in iter_paragraphs(Document(output)) for m in PH.findall(p.text)})
    print(json.dumps({"status": "ok", "output": output, "unfilled_placeholders": left}, ensure_ascii=False))


if __name__ == "__main__":
    if len(sys.argv) != 4:
        sys.exit(__doc__)
    main(*sys.argv[1:])
