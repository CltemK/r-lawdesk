#!/usr/bin/env python3
"""Renderer：lawdesk_standard —— 按通用版式规范（楷体/Arial，逐项映射见 renderers/LAWDESK-STANDARD-SPEC.md）
把“文书 Markdown”排成 .docx。样式整段按规范重写，不沿用 python-docx 默认模板的任何段落/字体设置。

文书 Markdown 约定（只用这些）：
  # 标题                     → 一级标题（Heading 1：三号加粗居中，段前后 1 行，无缩进）
  ## 一、……                 → 二级标题（Heading 2：小四加粗，左对齐，继承首行缩进 2 字符）
  ### （一）……               → 三级标题（Heading 3：小四不加粗，两端对齐，继承首行缩进）
  普通段落                   → 正文（Normal）；段内 **加粗** 可用
  @meta 事项：……             → 元数据行（Normal，无首行缩进）
  @to 致：……                 → 收件方（加粗、无首行缩进）
  @letterhead                → 首页页眉：红头图（可选）+ 地址行 + 双线（整篇至多一次，写在抬头区）
  @runninghead 法律备忘录      → 续页页眉：左 logo（可选）+ 右文书类型标识 + 细线（不用双线）
                                类型名查 tokens 的 running_head.labels 取英文；表里没有的只排中文
  @center 文字 / @right 文字 → 居中 / 右对齐（无首行缩进）
  ---                        → 分隔线（段落下边框，段前后 120 DXA）
  | 表头 | 表头 |            → 表格（第二行 |---| 分隔行必须有）
  @sign                      → 其后连续非空行为落款（前置 2 个空段，右对齐，无首行缩进）；空行结束
  @sign-default              → 使用标准落款（读 tokens 的 signature.default）：〔律所名称〕 / 承办律师：〔承办律师〕 / ____年____月____日
  @pagebreak                 → 分页

抬头区顺序由渲染器统一裁定：无论 @to / @meta 在源文件中如何排列，一律排成
「致 → 由 → 事项 → 出具日期 → 其他元数据」，与 specs/memo.md 的四行抬头一致。

用法：python3 lawdesk_standard.py input.md output.docx [--tokens tokens/lawdesk-standard.json]
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import re
from pathlib import Path

from docx import Document
from docx.enum.text import WD_BREAK, WD_ALIGN_PARAGRAPH, WD_TAB_ALIGNMENT
from docx.oxml import OxmlElement, parse_xml
from docx.oxml.ns import nsdecls, qn
from docx.shared import Cm, Emu, Pt, RGBColor

HERE = Path(__file__).resolve().parent
W = nsdecls("w")

PPR_ORDER = ["pStyle", "keepNext", "keepLines", "pageBreakBefore", "framePr", "widowControl", "numPr",
             "suppressLineNumbers", "pBdr", "shd", "tabs", "suppressAutoHyphens", "kinsoku", "wordWrap",
             "overflowPunct", "topLinePunct", "autoSpaceDE", "autoSpaceDN", "bidi", "adjustRightInd", "snapToGrid",
             "spacing", "ind", "contextualSpacing", "mirrorIndents", "suppressOverlap", "jc", "textDirection",
             "textAlignment", "textboxTightWrap", "outlineLvl", "divId", "cnfStyle", "rPr", "sectPr", "pPrChange"]


def sort_children(el, order):
    kids = list(el)
    for k in kids:
        el.remove(k)
    for k in sorted(kids, key=lambda e: order.index(e.tag.split("}")[-1]) if e.tag.split("}")[-1] in order else 999):
        el.append(k)


def attrs(d: dict) -> str:
    return " ".join(f'w:{k}="{v}"' for k, v in d.items())


# ------------------------------------------------------------------ 样式 XML（与规范逐字段对应）
def rfonts(t, cs=True):
    f = t["font"]
    return (f'<w:rFonts w:ascii="{f["ascii"]}" w:hAnsi="{f["ascii"]}" w:eastAsia="{f["eastAsia"]}"'
            + (f' w:cs="{f["ascii"]}"' if cs else "") + "/>")


def style_xml(t, sid, name, s, based=True, default=False):
    ppr = ["<w:keepNext/><w:keepLines/>"] if sid.startswith("Heading") else []
    for flag in s.get("off", []):
        ppr.append(f'<w:{flag} w:val="0"/>')
    ppr.append(f'<w:spacing {attrs(s["spacing"])}/>')
    if "ind" in s:
        ppr.append(f'<w:ind {attrs(s["ind"])}/>')
    if "jc" in s:
        ppr.append(f'<w:jc w:val="{s["jc"]}"/>')
    if "outline" in s:
        ppr.append(f'<w:outlineLvl w:val="{s["outline"]}"/>')
    rpr = [rfonts(t)]
    if s.get("bold"):
        rpr.append("<w:b/>")
    if s.get("kern"):
        rpr.append(f'<w:kern w:val="{s["kern"]}"/>')
    rpr.append(f'<w:sz w:val="{s["sz"]}"/><w:szCs w:val="{s["sz"]}"/>')
    if sid == "Normal":
        rpr.append(f'<w:lang {attrs(t["lang"])}/>')
    head = f'<w:style {W} w:type="paragraph"' + (' w:default="1"' if default else "") + f' w:styleId="{sid}">'
    head += f'<w:name w:val="{name}"/>'
    if based:
        head += '<w:basedOn w:val="Normal"/><w:next w:val="Normal"/>'
    head += "<w:qFormat/>"
    return parse_xml(head + "<w:pPr>" + "".join(ppr) + "</w:pPr><w:rPr>" + "".join(rpr) + "</w:rPr></w:style>")


def replace_style(styles_el, sid, new_el):
    old = next((s for s in styles_el.findall(qn("w:style")) if s.get(qn("w:styleId")) == sid), None)
    if old is not None:
        old.addprevious(new_el)
        styles_el.remove(old)
    else:
        styles_el.append(new_el)


class Renderer:
    def __init__(self, tokens: dict):
        self.t = tokens
        self.doc = Document()
        self.title = ""
        self._styles()
        self._section()
        self._settings()

    # -- 样式：docDefaults、Normal、Heading 1–3、Footer 整段重写
    def _styles(self):
        t, st = self.t, self.doc.styles.element
        dd = st.find(qn("w:docDefaults"))
        new_dd = parse_xml(
            f'<w:docDefaults {W}><w:rPrDefault><w:rPr>'
            f'<w:rFonts w:ascii="{t["font"]["ascii"]}" w:hAnsi="{t["font"]["ascii"]}" w:eastAsia="{t["font"]["ascii"]}" w:cs="{t["font"]["ascii"]}"/>'
            f'<w:sz w:val="{t["normal"]["sz"]}"/><w:szCs w:val="{t["normal"]["sz"]}"/><w:lang {attrs(t["lang"])}/>'
            f'</w:rPr></w:rPrDefault><w:pPrDefault><w:pPr/></w:pPrDefault></w:docDefaults>')
        dd.addprevious(new_dd)
        st.remove(dd)
        replace_style(st, "Normal", style_xml(t, "Normal", "Normal", t["normal"], based=False, default=True))
        for lvl in (1, 2, 3):
            replace_style(st, f"Heading{lvl}", style_xml(t, f"Heading{lvl}", f"heading {lvl}", t[f"h{lvl}"]))
        # 页脚样式：无缩进、无段前段后、单倍行距、居中
        replace_style(st, "Footer", parse_xml(
            f'<w:style {W} w:type="paragraph" w:styleId="Footer"><w:name w:val="footer"/><w:basedOn w:val="Normal"/>'
            f'<w:pPr><w:spacing w:before="0" w:beforeLines="0" w:after="0" w:afterLines="0" w:line="240" w:lineRule="auto"/>'
            f'<w:ind w:firstLine="0" w:firstLineChars="0"/><w:jc w:val="center"/></w:pPr>'
            f'<w:rPr><w:sz w:val="{t["footer"]["sz"]}"/><w:szCs w:val="{t["footer"]["sz"]}"/></w:rPr></w:style>'))
        # 删除标题的“链接字符样式”（含主题色、主题字体），避免在 Word 中切换样式时带入蓝色标题
        for sid in ("Heading1Char", "Heading2Char", "Heading3Char"):
            el = next((s for s in st.findall(qn("w:style")) if s.get(qn("w:styleId")) == sid), None)
            if el is not None:
                st.remove(el)

    # -- 页面、网格、页脚
    def _section(self):
        pg = self.t["page"]
        sec = self.doc.sections[0]
        sp = sec._sectPr
        for tag in ("w:pgSz", "w:pgMar", "w:docGrid", "w:cols"):
            for el in sp.findall(qn(tag)):
                sp.remove(el)
        sp.append(parse_xml(f'<w:pgSz {W} w:w="{pg["w"]}" w:h="{pg["h"]}"/>'))
        sp.append(parse_xml(f'<w:pgMar {W} w:top="{pg["top"]}" w:right="{pg["right"]}" w:bottom="{pg["bottom"]}" '
                            f'w:left="{pg["left"]}" w:header="{pg["header"]}" w:footer="{pg["footer"]}" w:gutter="0"/>'))
        sp.append(parse_xml(f'<w:cols {W} w:space="425"/>'))
        sp.append(parse_xml(f'<w:docGrid {W} w:linePitch="{pg["linePitch"]}" w:charSpace="{pg["charSpace"]}"/>'))
        self._footer_into(sec.footer)

    # -- 页脚：图文框（framePr）居中于页边距区域，内含 PAGE / NUMPAGES 域，不占页脚版面
    def _footer_into(self, ftr):
        p = ftr.paragraphs[0]._p
        for child in list(p):
            p.remove(child)
        p.append(parse_xml(f'<w:pPr {W}><w:pStyle w:val="Footer"/>'
                           f'<w:framePr w:wrap="around" w:vAnchor="text" w:hAnchor="margin" w:xAlign="center" w:y="1"/>'
                           f'<w:jc w:val="center"/></w:pPr>'))
        sz = self.t["footer"]["sz"]
        rpr = f'<w:rPr><w:sz w:val="{sz}"/><w:szCs w:val="{sz}"/></w:rPr>'
        for seg in self.t["footer"]["pattern"]:
            if seg in ("PAGE", "NUMPAGES"):
                for frag in (f'<w:fldChar w:fldCharType="begin"/>', f'<w:instrText xml:space="preserve"> {seg} </w:instrText>',
                             f'<w:fldChar w:fldCharType="separate"/>', '<w:t>1</w:t>', f'<w:fldChar w:fldCharType="end"/>'):
                    p.append(parse_xml(f"<w:r {W}>{rpr}{frag}</w:r>"))
            else:
                p.append(parse_xml(f'<w:r {W}>{rpr}<w:t xml:space="preserve">{seg}</w:t></w:r>'))

    # -- 首页页眉：红头（`@letterhead` 触发）
    #
    # 红头图（可选，文件存在才排）居中，其下地址行居中，
    # 再以主色 + 点缀色双线收口；配色、图与地址行全部由 tokens 配置。
    # 启用后须同时设置 titlePg 并把页脚复制到首页，否则首页会缺页码。
    def _letterhead(self):
        lh = self.t.get("letterhead")
        if not lh:
            return
        sec = self.doc.sections[0]
        sec.different_first_page_header_footer = True
        hdr = sec.first_page_header
        for p in list(hdr.paragraphs):          # 清掉默认空段
            p._p.getparent().remove(p._p)
        img = HERE / lh["image"]
        if img.exists():
            p = hdr.add_paragraph()
            p.alignment = WD_ALIGN_PARAGRAPH.CENTER
            p.paragraph_format.space_after = Pt(lh.get("image_space_after_pt", 7))
            p.add_run().add_picture(str(img), width=Cm(lh["width_cm"]))
        for line in lh["lines"]:
            p = hdr.add_paragraph(line)
            p.alignment = WD_ALIGN_PARAGRAPH.CENTER
            p.paragraph_format.space_after = Pt(lh.get("line_space_after_pt", 1.5))
            # 地址行字号显式化：不继承正文 12pt（调小红头区，默认 9pt）
            fs = lh.get("line_font_size_pt")
            if fs:
                for r in p.runs:
                    r.font.size = Pt(fs)
        for rule in (lh["rule_primary"], lh["rule_accent"]):
            hdr._element.append(parse_xml(
                f'<w:p {W}><w:pPr><w:pBdr><w:bottom w:val="single" w:color="{rule["color"]}" '
                f'w:sz="{rule["sz"]}" w:space="{rule["space"]}"/></w:pBdr>'
                f'<w:spacing w:after="20" w:line="120" w:lineRule="auto"/></w:pPr></w:p>'))
        self._footer_into(sec.first_page_footer)   # 首页也要页码

    # -- 续页页眉（`@runninghead <文书类型>` 触发）
    #
    # 左 logo（可选，文件存在才排）+ 右文书类型标识，下压一道细线。**不用双线**——粗线是首页
    # 红头的收口，续页保持简洁。
    # 服务于全部对外短文书，标识随类型变，英文名查 token 的 running_head.labels。
    def _running_head(self, label: str):
        rh = self.t.get("running_head")
        if not rh or not label:
            return
        en = rh["labels"].get(label, "")
        sec = self.doc.sections[0]
        hdr = sec.header
        for p in list(hdr.paragraphs):          # 清掉默认空段
            p._p.getparent().remove(p._p)
        pg = self.t["page"]
        right = pg["w"] - pg["left"] - pg["right"]
        p = hdr.add_paragraph()
        pf = p.paragraph_format
        pf.space_after = Pt(0)
        pf.line_spacing = 1.0
        pf.tab_stops.add_tab_stop(Emu(int(right * 635)), WD_TAB_ALIGNMENT.RIGHT)  # 1 twip = 635 EMU
        img = HERE / rh["image"]
        if img.exists():
            p.add_run().add_picture(str(img), width=Cm(rh["width_cm"]))
        p.add_run().add_tab()

        def run(text, color, sz, bold=False):
            r = p.add_run(text)
            r.bold = bold
            r.font.size = Pt(sz / 2)            # token 里是半点
            r.font.color.rgb = RGBColor.from_string(color)
            r.font.name = "Noto Sans SC"
            return r

        run(label, rh["label_color"], rh["label_sz"], bold=True)
        if en:
            run("  " + en, rh["en_color"], rh["en_sz"])
        rule = rh["rule"]
        p._p.get_or_add_pPr().append(parse_xml(
            f'<w:pBdr {W}><w:bottom w:val="single" w:color="{rule["color"]}" '
            f'w:sz="{rule["sz"]}" w:space="{rule["space"]}"/></w:pBdr>'))
        sort_children(p._p.find(qn("w:pPr")), PPR_ORDER)

    def _settings(self):
        s = self.doc.settings.element
        z = s.find(qn("w:zoom"))
        if z is not None and z.get(qn("w:percent")) is None:
            z.set(qn("w:percent"), "100")
        compat = s.find(qn("w:compat"))
        if compat is not None:
            for cs in compat.findall(qn("w:compatSetting")):
                if cs.get(qn("w:name")) == "compatibilityMode":
                    cs.set(qn("w:val"), "15")  # 非“兼容模式”
        tfl = s.find(qn("w:themeFontLang"))
        if tfl is None:
            tfl = OxmlElement("w:themeFontLang")
            s.append(tfl)
        tfl.set(qn("w:val"), self.t["lang"]["val"])
        tfl.set(qn("w:eastAsia"), self.t["lang"]["eastAsia"])
        order = ["writeProtection", "view", "zoom", "removePersonalInformation", "removeDateAndTime", "doNotDisplayPageBoundaries",
                 "displayBackgroundShape", "printPostScriptOverText", "printFractionalCharacterWidth", "printFormsData",
                 "embedTrueTypeFonts", "embedSystemFonts", "saveSubsetFonts", "saveFormsData", "mirrorMargins",
                 "alignBordersAndEdges", "bordersDoNotSurroundHeader", "bordersDoNotSurroundFooter", "gutterAtTop",
                 "hideSpellingErrors", "hideGrammaticalErrors", "activeWritingStyle", "proofState", "formsDesign",
                 "attachedTemplate", "linkStyles", "stylePaneFormatFilter", "stylePaneSortMethod", "documentType",
                 "mailMerge", "revisionView", "trackRevisions", "doNotTrackMoves", "doNotTrackFormatting", "documentProtection",
                 "autoFormatOverride", "styleLockTheme", "styleLockQFSet", "defaultTabStop", "autoHyphenation",
                 "consecutiveHyphenLimit", "hyphenationZone", "doNotHyphenateCaps", "showEnvelope", "summaryLength",
                 "clickAndTypeStyle", "defaultTableStyle", "evenAndOddHeaders", "bookFoldRevPrinting", "bookFoldPrinting",
                 "bookFoldPrintingSheets", "drawingGridHorizontalSpacing", "drawingGridVerticalSpacing",
                 "displayHorizontalDrawingGridEvery", "displayVerticalDrawingGridEvery", "doNotUseMarginsForDrawingGridOrigin",
                 "drawingGridHorizontalOrigin", "drawingGridVerticalOrigin", "doNotShadeFormData", "noPunctuationKerning",
                 "characterSpacingControl", "printTwoOnOne", "strictFirstAndLastChars", "noLineBreaksAfter", "noLineBreaksBefore",
                 "savePreviewPicture", "doNotValidateAgainstSchema", "saveInvalidXml", "ignoreMixedContent",
                 "alwaysShowPlaceholderText", "doNotDemarcateInvalidXml", "saveXmlDataOnly", "useXSLTWhenSaving",
                 "saveThroughXslt", "showXMLTags", "alwaysMergeEmptyNamespace", "updateFields", "hdrShapeDefaults",
                 "footnotePr", "endnotePr", "compat", "docVars", "rsids", "mathPr", "attachedSchema", "themeFontLang",
                 "clrSchemeMapping", "doNotIncludeSubdocsInStats", "doNotAutoCompressPictures", "forceUpgrade", "captions",
                 "readModeInkLockDown", "smartTagType", "schemaLibrary", "shapeDefaults", "doNotEmbedSmartTags",
                 "decimalSymbol", "listSeparator"]
        sort_children(s, order)

    # -- 段落
    def _p(self, style="Normal", extra_ppr=""):
        p = parse_xml(f'<w:p {W}><w:pPr><w:pStyle w:val="{style}"/>{extra_ppr}</w:pPr></w:p>') if style != "Normal" or extra_ppr \
            else parse_xml(f"<w:p {W}/>")
        self.doc.element.body.sectPr.addprevious(p) if self.doc.element.body.sectPr is not None else self.doc.element.body.append(p)
        if p.find(qn("w:pPr")) is not None:
            sort_children(p.find(qn("w:pPr")), PPR_ORDER)
        return p

    @staticmethod
    def _runs(p, text, bold=False):
        for i, part in enumerate(re.split(r"\*\*", text)):
            if not part:
                continue
            b = "<w:rPr><w:b/><w:bCs/></w:rPr>" if (bold or i % 2 == 1) else ""
            safe = part.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
            p.append(parse_xml(f'<w:r {W}>{b}<w:t xml:space="preserve">{safe}</w:t></w:r>'))
        return p

    NO_IND = '<w:ind w:firstLine="0" w:firstLineChars="0"/>'

    def para(self, text, style="Normal", jc=None, no_indent=False, bold=False):
        extra = (self.NO_IND if no_indent else "") + (f'<w:jc w:val="{jc}"/>' if jc else "")
        if style == "Normal" and not extra:
            p = self._p()
        else:
            p = self._p(style if style != "Normal" else "Normal", extra)
            if style == "Normal":  # 去掉多余的 pStyle=Normal
                ps = p.find(qn("w:pPr")).find(qn("w:pStyle"))
                p.find(qn("w:pPr")).remove(ps)
        return self._runs(p, text, bold)

    def divider(self):
        d = self.t["divider"]
        self._p("Normal", f'<w:pBdr><w:bottom w:val="{d["val"]}" w:color="{d["color"]}" w:sz="{d["sz"]}" w:space="{d["space"]}"/></w:pBdr>'
                          f'<w:spacing w:before="{d["before"]}" w:beforeLines="0" w:after="{d["after"]}" w:afterLines="0"/>' + self.NO_IND)
        # 同上：去掉 pStyle=Normal
        last = self.doc.element.body.sectPr.getprevious()
        ps = last.find(qn("w:pPr")).find(qn("w:pStyle"))
        if ps is not None:
            last.find(qn("w:pPr")).remove(ps)

    def table(self, rows):
        tt = self.t["table"]
        ncol = max(len(r) for r in rows)
        rows = [r + [""] * (ncol - len(r)) for r in rows]
        colw = tt["width"] // ncol
        b = tt["border_sz"]
        borders = "".join(f'<w:{s} w:val="single" w:sz="{b}" w:space="0" w:color="auto"/>'
                          for s in ("top", "left", "bottom", "right", "insideH", "insideV"))
        xml = [f'<w:tbl {W}><w:tblPr><w:tblW w:w="{tt["width"]}" w:type="dxa"/><w:jc w:val="center"/>'
               f'<w:tblBorders>{borders}</w:tblBorders><w:tblLayout w:type="autofit"/>'
               f'<w:tblCellMar><w:top w:w="{tt["cell_tb"]}" w:type="dxa"/><w:left w:w="{tt["cell_lr"]}" w:type="dxa"/>'
               f'<w:bottom w:w="{tt["cell_tb"]}" w:type="dxa"/><w:right w:w="{tt["cell_lr"]}" w:type="dxa"/></w:tblCellMar>'
               f'<w:tblLook w:val="04A0" w:firstRow="1" w:lastRow="0" w:firstColumn="1" w:lastColumn="0" w:noHBand="0" w:noVBand="1"/></w:tblPr>'
               "<w:tblGrid>" + "".join(f'<w:gridCol w:w="{colw}"/>' for _ in range(ncol)) + "</w:tblGrid>"]
        for ri, row in enumerate(rows):
            xml.append("<w:tr>" + ("<w:trPr><w:tblHeader/></w:trPr>" if ri == 0 else ""))
            for cell in row:
                shd = f'<w:shd w:val="clear" w:color="auto" w:fill="{tt["header_fill"]}"/>' if ri == 0 else ""
                jc = '<w:jc w:val="center"/>' if ri == 0 else ""
                runs = []
                for i, part in enumerate(re.split(r"\*\*", cell.strip())):
                    if part:
                        bold = "<w:rPr><w:b/><w:bCs/></w:rPr>" if (ri == 0 or i % 2 == 1) else ""
                        safe = part.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
                        runs.append(f'<w:r>{bold}<w:t xml:space="preserve">{safe}</w:t></w:r>')
                xml.append(f'<w:tc><w:tcPr><w:tcW w:w="{colw}" w:type="dxa"/>{shd}</w:tcPr>'
                           f'<w:p><w:pPr><w:snapToGrid w:val="0"/><w:spacing w:before="0" w:beforeLines="0" w:after="0" w:afterLines="0" '
                           f'w:line="{tt["cell_line"]}" w:lineRule="auto"/><w:ind w:firstLine="0" w:firstLineChars="0"/>{jc}</w:pPr>'
                           + "".join(runs) + "</w:p></w:tc>")
            xml.append("</w:tr>")
        xml.append("</w:tbl>")
        self.doc.element.body.sectPr.addprevious(parse_xml("".join(xml)))

    def signature(self, lines):
        # 防孤页（落款不得单独落在末页，三行之间不得断页）：
        # 把「前方最后一个非空正文段 + 前置空段 + 落款各行」用 keepNext 链成不可分块，
        # 末页排不下时整块后移，落款永远与正文同页。令牌 signature.keep_with_prev=false 关闭。
        keep = self.t.get("signature", {}).get("keep_with_prev", True)
        n = len(lines)
        if keep:
            body = [p for p in self.doc.paragraphs if p.text.strip()]
            if body:  # doc.paragraphs 返回 Paragraph 包装器，可直接设属性
                body[-1].paragraph_format.keep_with_next = True
        for _ in range(self.t["signature"]["blank_lines"]):
            p = self._p("Normal", "<w:keepNext/>" if keep else "")
            if keep:
                p.find(qn("w:pPr")).remove(p.find(qn("w:pPr")).find(qn("w:pStyle")))
        for idx, ln in enumerate(lines):
            ppr = self.NO_IND + '<w:jc w:val="right"/>'
            if keep:
                ppr += "<w:keepLines/>" + ("<w:keepNext/>" if idx < n - 1 else "")
            p = self._p("Normal", ppr)
            p.find(qn("w:pPr")).remove(p.find(qn("w:pPr")).find(qn("w:pStyle")))  # 去掉多余 pStyle，与 para() 同
            self._runs(p, ln)

    def pagebreak(self):
        p = self._p()
        p.append(parse_xml(f'<w:r {W}><w:br w:type="page"/></w:r>'))

    # -- 抬头区：统一裁定顺序
    #
    # 历史问题：抬头顺序原先由源文件的书写顺序决定，同一份文书的抬头可能排成
    # 「事项 → 出具日期 → 致」，与 specs/memo.md 规定的四行抬头
    # 「致 → 由 → 事项 → 出具日期」不一致。改为渲染器裁定顺序，源文件怎么写都一样。
    HEAD_RANK = ("由：", "事项：", "出具日期：", "日期：")

    @classmethod
    def _head_rank(cls, line: str) -> tuple[int, int]:
        if line.startswith("@to "):
            return (0, 0)
        body = line[6:] if line.startswith("@meta ") else line
        for k, prefix in enumerate(cls.HEAD_RANK):
            if body.startswith(prefix):
                return (1 + k, 0)
        return (9, 0)

    @staticmethod
    def _head_block(lines: list[str]) -> tuple[int, list[int]] | None:
        """定位抬头区：文档中第一段连续的 @to / @meta 行，允许中间夹空行与 @letterhead。"""
        idx = [n for n, l in enumerate(lines) if l.strip().startswith(("@to ", "@meta "))]
        if not idx:
            return None
        run = [idx[0]]
        for n in idx[1:]:
            gap = (lines[k].strip() for k in range(run[-1] + 1, n))
            if all(not g or g == "@letterhead" for g in gap):
                run.append(n)
            else:
                break
        return (run[0], run)

    def _emit_head(self, lines: list[str], idx: list[int]) -> None:
        ordered = sorted(idx, key=lambda n: self._head_rank(lines[n].strip()))
        for n in ordered:
            s = lines[n].strip()
            if s.startswith("@to "):
                self.para(s[4:], no_indent=True, bold=True)
            else:
                self.para(s[6:], no_indent=True)

    # -- 解析
    def render(self, md: str):
        lines = md.splitlines()
        head = self._head_block(lines)          # 抬头区行及其首行索引
        head_at = head[0] if head else -1
        i = 0
        while i < len(lines):
            s = lines[i].strip()
            if not s:
                i += 1
                continue
            if i == head_at:                    # 抬头区：按规范顺序一次性输出
                self._emit_head(lines, head[1])
                i = head[1][-1] + 1
                continue
            if s.startswith("|"):
                block = []
                while i < len(lines) and lines[i].strip().startswith("|"):
                    block.append(lines[i].strip())
                    i += 1
                rows = [[c for c in r.strip("|").split("|")] for r in block if not re.match(r"^\|[\s:\-|]+\|$", r)]
                self.table(rows)
                continue
            if s == "@sign":
                sig = []
                i += 1
                while i < len(lines) and lines[i].strip():
                    sig.append(lines[i].strip())
                    i += 1
                self.signature(sig)
                continue
            if s == "@sign-default":
                self.signature(self.t["signature"]["default"])
            elif s == "@pagebreak":
                self.pagebreak()
            elif s == "---":
                self.divider()
            elif s.startswith("### "):
                self.para(s[4:], "Heading3")
            elif s.startswith("## "):
                self.para(s[3:], "Heading2")
            elif s.startswith("# "):
                self.title = self.title or s[2:].replace("**", "")
                self.para(s[2:], "Heading1")
            elif s == "@letterhead":
                self._letterhead()
            elif s.startswith("@runninghead "):
                self._running_head(s[13:].strip())
            elif s.startswith("@meta "):
                self.para(s[6:], no_indent=True)
            elif s.startswith("@to "):
                self.para(s[4:], no_indent=True, bold=True)
            elif s.startswith("@center "):
                self.para(s[8:], jc="center", no_indent=True)
            elif s.startswith("@right "):
                self.para(s[7:], jc="right", no_indent=True)
            else:
                self.para(s)
            i += 1
        # 删除 python-docx 模板自带的首个空段（如有）
        body = self.doc.element.body
        first = body[0]
        if first.tag == qn("w:p") and not first.findall(qn("w:r")) and first.find(qn("w:pPr")) is None and len(body) > 2:
            body.remove(first)
        cp = self.doc.core_properties
        cp.author = cp.last_modified_by = self.t.get("author", "")
        cp.title = self.title
        cp.comments = cp.subject = cp.keywords = cp.category = ""
        now = dt.datetime.now()
        cp.created = cp.modified = now
        cp.revision = 1
        return self.doc


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("input")
    ap.add_argument("output")
    ap.add_argument("--tokens", default=str(HERE / "tokens" / "lawdesk-standard.json"))
    a = ap.parse_args()
    tokens = json.loads(Path(a.tokens).read_text(encoding="utf-8"))
    doc = Renderer(tokens).render(Path(a.input).read_text(encoding="utf-8"))
    doc.save(a.output)
    print(json.dumps({"status": "ok", "output": a.output, "tokens": Path(a.tokens).stem}, ensure_ascii=False))


if __name__ == "__main__":
    main()
