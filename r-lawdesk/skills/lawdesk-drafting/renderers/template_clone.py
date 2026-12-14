#!/usr/bin/env python3
"""Renderer：template_clone —— 以母版 .docx 为唯一视觉来源，保留页眉、页脚、分节、封面、目录域，
只替换“正文区”并填写封面/落款字段。适用：法律意见书 VI、类案检索报告 VI 等品牌母版。

母版旁须有 template.json：
{
  "body_start": 7,                 # 正文区第一段的段落序号（含）
  "body_end": 26,                  # 正文区结束段落序号（不含；其后为落款等保留段落）
  "samples": {"l1": 7, "l2": 17, "l3": 17, "p": 8},   # 各层级的“样式样本段落”序号（取自母版原文）
  "levels": {"##": "l1", "###": "l2", "####": "l3"}
}

内容 Markdown：## / ### / #### 对应 l1/l2/l3；普通段落用 p；段内 **加粗** 可用；
管道表格（| a | b |）生成细线表格：沿用母版正文字体，表头加粗居中、浅灰底，宽度取页面内容区。
类案检索报告 VI 默认不加表格（其 Spec 规定），法律意见书 VI 可按需使用。
字段 JSON（可选）：{"replace": {"【委托单位全称】": "某某公司"}, "set": {"0": "整段新文字"}}
  replace：在正文区以外的段落（封面、落款）做占位符替换；set：按段落序号整段改写（保留该段格式）。

用法：python3 template_clone.py <母版目录> content.md fields.json output.docx
"""
from __future__ import annotations

import copy
import json
import re
import sys
from pathlib import Path

from docx import Document
from docx.oxml import OxmlElement
from docx.oxml.ns import qn

W_R = qn("w:r")


def run_template(p_el):
    r = p_el.find(W_R)
    return copy.deepcopy(r.find(qn("w:rPr"))) if r is not None and r.find(qn("w:rPr")) is not None else None


def clear_content(p_el):
    for child in list(p_el):
        if child.tag != qn("w:pPr"):
            p_el.remove(child)


def make_run(text, rpr, bold):
    r = OxmlElement("w:r")
    if rpr is not None:
        rp = copy.deepcopy(rpr)
        for b in rp.findall(qn("w:b")) + rp.findall(qn("w:bCs")):
            rp.remove(b)
        if bold:
            rp.insert(0, OxmlElement("w:b"))
        r.append(rp)
    elif bold:
        rp = OxmlElement("w:rPr")
        rp.append(OxmlElement("w:b"))
        r.append(rp)
    t = OxmlElement("w:t")
    t.set(qn("xml:space"), "preserve")
    t.text = text
    r.append(t)
    return r


def set_text(p_el, text, rpr=None, keep_bold=False):
    rpr = rpr if rpr is not None else run_template(p_el)
    base_bold = keep_bold and rpr is not None and rpr.find(qn("w:b")) is not None
    clear_content(p_el)
    lines = text.split("\n")
    for li, line in enumerate(lines):
        for i, part in enumerate(re.split(r"\*\*", line)):
            if part:
                p_el.append(make_run(part, rpr, bold=base_bold or (i % 2 == 1)))
        if li < len(lines) - 1:
            br = OxmlElement("w:r")
            br.append(OxmlElement("w:br"))
            p_el.append(br)


def replace_in_paragraph(p, mapping):
    full = "".join(r.text for r in p.runs)
    if not any(k in full for k in mapping):
        return
    new = full
    for k, v in mapping.items():
        new = new.replace(k, v)
    rpr = run_template(p._p)
    set_text(p._p, new, rpr, keep_bold=True)


def make_table(rows, width, rpr):
    """升级为律所 VI 无竖线极简商业表：语义列宽 + cantSplit 防腰斩 + 暗金表头底线 + 斑马纹。"""
    import math
    from docx.oxml import parse_xml
    from docx.oxml.ns import nsdecls

    ncol = max(len(r) for r in rows)
    rows = [r + [""] * (ncol - len(r)) for r in rows]

    def vlen(txt):
        return sum(2.0 if ord(c) > 127 else 1.0 for c in re.sub(r"\*\*", "", txt))

    headers = [re.sub(r"\*\*", "", c).strip() for c in rows[0]]
    weights = []
    for ci in range(ncol):
        h = headers[ci]
        bl = [vlen(r[ci]) for r in rows[1:]] or [vlen(h)]
        score = max(vlen(h) * 0.9, sum(bl) / len(bl))
        if re.search(r"^(序号|编号|项次)$", h):
            w = min(score, 8.0) * 0.65
        elif re.search(r"(风险等级|评级|是否必改|状态|页码)", h):
            w = max(10.0, min(score, 15.0)) * 0.95
        else:
            w = math.sqrt(max(score, 8.0)) * 4.5
        weights.append(max(w, 4.0))
    sw = sum(weights)
    colws = [max(520, int(round(width * (x / sw)))) for x in weights]
    colws[max(range(ncol), key=lambda i: colws[i])] += width - sum(colws)

    b = (
        '<w:top w:val="single" w:sz="12" w:space="0" w:color="1A1A1A"/>'
        '<w:bottom w:val="single" w:sz="8" w:space="0" w:color="1A1A1A"/>'
        '<w:insideH w:val="single" w:sz="4" w:space="0" w:color="D9D9D9"/>'
        '<w:left w:val="none"/><w:right w:val="none"/><w:insideV w:val="none"/>'
    )
    xml = [
        f'<w:tbl {nsdecls("w")}><w:tblPr><w:tblW w:w="{width}" w:type="dxa"/><w:jc w:val="center"/><w:tblBorders>{b}</w:tblBorders>'
        '<w:tblLayout w:type="fixed"/><w:tblCellMar><w:top w:w="90" w:type="dxa"/><w:left w:w="120" w:type="dxa"/>'
        '<w:bottom w:w="90" w:type="dxa"/><w:right w:w="120" w:type="dxa"/></w:tblCellMar></w:tblPr><w:tblGrid>'
        + "".join(f'<w:gridCol w:w="{cw}"/>' for cw in colws) + "</w:tblGrid>"
    ]
    for ri, row in enumerate(rows):
        xml.append("<w:tr><w:trPr><w:cantSplit/>" + ("<w:tblHeader/>" if ri == 0 else "") + "</w:trPr>")
        for ci, c in enumerate(row):
            if ri == 0:
                shd = '<w:shd w:val="clear" w:color="auto" w:fill="F0F0F0"/>'
                tcb = '<w:tcBorders><w:bottom w:val="single" w:sz="8" w:space="0" w:color="404040"/></w:tcBorders>'
                jc = '<w:jc w:val="center"/>'
            else:
                shd = '<w:shd w:val="clear" w:color="auto" w:fill="FAFAFA"/>' if ri % 2 == 0 else ""
                tcb = ""
                jc = '<w:jc w:val="center"/>' if re.search(r"^(序号|编号|风险等级|是否必改|状态)$", headers[ci]) else ""
            xml.append(
                f'<w:tc><w:tcPr><w:tcW w:w="{colws[ci]}" w:type="dxa"/>{tcb}{shd}<w:vAlign w:val="center"/></w:tcPr>'
                f'<w:p><w:pPr><w:kinsoku/><w:overflowPunct/><w:spacing w:before="0" w:after="0" '
                f'w:line="276" w:lineRule="auto"/><w:ind w:firstLine="0" w:firstLineChars="0"/>{jc}</w:pPr></w:p></w:tc>'
            )
        xml.append("</w:tr>")
    xml.append("</w:tbl>")
    tbl = parse_xml("".join(xml))
    for ri, tr in enumerate(tbl.findall(qn("w:tr"))):
        for ci, tc in enumerate(tr.findall(qn("w:tc"))):
            set_text(tc.find(qn("w:p")), ("**" + rows[ri][ci] + "**") if ri == 0 and rows[ri][ci] else rows[ri][ci], rpr)
    return tbl


def main(tdir, content_md, fields_json, output):
    tdir = Path(tdir)
    cfg = json.loads((tdir / "template.json").read_text(encoding="utf-8"))
    doc = Document(str(tdir / "reference.docx"))
    paras = doc.paragraphs
    samples = {k: copy.deepcopy(paras[i]._p) for k, i in cfg["samples"].items()}
    start, end = cfg["body_start"], cfg["body_end"]
    anchor = paras[end]._p
    body = [paras[i]._p for i in range(start, end)]
    fields = json.loads(Path(fields_json).read_text(encoding="utf-8")) if fields_json and fields_json != "-" else {}

    # 1) 正文区以外：按序号整段改写 / 占位符替换
    for idx, text in fields.get("set", {}).items():
        i = int(idx)
        if start <= i < end:
            sys.exit(f"set 不得指向正文区段落 {i}")
        set_text(paras[i]._p, text, keep_bold=True)
    mapping = fields.get("replace", {})
    if mapping:
        for i, p in enumerate(paras):
            if not (start <= i < end):
                replace_in_paragraph(p, mapping)

    # 2) 删除母版正文区
    for el in body:
        el.getparent().remove(el)

    # 3) 按 Markdown 生成正文
    levels = cfg.get("levels", {"##": "l1", "###": "l2", "####": "l3"})
    sec = doc.sections[0]
    content_w = int((sec.page_width - sec.left_margin - sec.right_margin) / 635)  # EMU→DXA
    lines = Path(content_md).read_text(encoding="utf-8").splitlines()
    i = 0
    while i < len(lines):
        s = lines[i].strip()
        if not s:
            i += 1
            continue
        if s.startswith("|"):
            block = []
            while i < len(lines) and lines[i].strip().startswith("|"):
                block.append(lines[i].strip())
                i += 1
            rows = [[c.strip() for c in r.strip("|").split("|")] for r in block if not re.match(r"^\|[\s:\-|]+\|$", r)]
            anchor.addprevious(make_table(rows, content_w, run_template(samples["p"])))
            continue
        role, text = "p", s
        m = re.match(r"^(#{2,4})\s+(.*)$", s)
        if m:
            role, text = levels.get(m.group(1), "p"), m.group(2)
        el = copy.deepcopy(samples[role])
        set_text(el, text, run_template(samples[role]), keep_bold=(role != "p"))
        anchor.addprevious(el)
        i += 1

    # 4) 打开时更新目录与页码域
    settings = doc.settings.element
    if settings.find(qn("w:updateFields")) is None:
        uf = OxmlElement("w:updateFields")
        uf.set(qn("w:val"), "true")
        settings.append(uf)
    doc.save(output)

    # 5) 残留占位符检查
    left = sorted(set(re.findall(r"【[^】]{0,30}】", "\n".join(p.text for p in Document(output).paragraphs))))
    print(json.dumps({"status": "ok", "output": output, "unfilled_placeholders": left}, ensure_ascii=False))


if __name__ == "__main__":
    if len(sys.argv) != 5:
        sys.exit(__doc__)
    main(*sys.argv[1:])
