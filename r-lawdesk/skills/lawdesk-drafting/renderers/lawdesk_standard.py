#!/usr/bin/env python3
"""Renderer：lawdesk_standard v2.0 —— 通用三轨专业法律文书排版引擎

支持三套轨道令牌（tokens/lawdesk-{profile}.json）：
  - client     ：商业常法与高端客户交付体（思源黑体标题 + 仿宋正文 + 绛红/暗金 VI + 无竖线极简表 + Callout 重点框）
  - litigation ：诉讼与法院递交体（黑体标题 + 仿宋正文 + Times New Roman + 纯黑白严谨网格表 + 防孤页）
  - contract   ：正式合同/协议/章程/声明书体（黑体条标题 + 仿宋正文 + 悬挂缩进 + 双栏签章页）

文书 Markdown 语法（完全向后兼容 v1，并扩展专业排版组件）：
  @profile client|litigation|contract  → 声明默认版式轨道（命令行 --profile / --tokens 优先级更高）
  @letterhead                          → 首页红头（商业体对外短文书专用）
  @runninghead 合同审查法律意见书        → 续页页眉（左 logo + 右中英文标识 + 暗金细线）
  @cover ... (空行结束)                 → 极简高端商务封面（键值：标题/副标题/委托方/文号/日期/承办律师）
  @toc                                 → 自动目录页（含 Word TOC 域与换页）
  # 标题 / ## 一、 / ### （一） / #### 1. → 四级大纲标题
  @to 致：…… / @meta 事项：……           → 抬头区（商业体自动渲染为无竖线元数据信息卡；诉讼/合同体保持原顺序净排）
  > [!SUMMARY] 标题 / > [!RISK] / > [!NOTE] → Callout 重点框（左侧粗色条 + 浅底色 + 防跨页拆碎）
  > 法条或合同原文                       → 引文块（左侧淡竖线 + 浅底缩进）
  @colw 8,16,38,38                     → 为紧随其后的表格显式指定列宽权重（缺省时自动按表头语义+内容宽度计算）
  | 表头 | 表头 |                        → 智能表格（支持 :---/:---:/---: 对齐、<br> 分行、cantSplit、tblHeader、风险色块）
  @note 注：……                         → 表注 / 注释小字（暖灰无缩进）
  - 列表项 / * 列表项                    → 悬挂缩进无序列表
  ![图注](path/to/image.png)           → 高清图片居中插入 + 居中图注（防图文分离）
  ---                                  → 品牌/规范分隔线
  @center 文字 / @right 文字            → 居中 / 右对齐（无缩进）
  @sign ... (空行结束) / @sign-default  → 防孤页落款块（keepLines + keepNext 链）
  @sign-party ... (空行结束)            → 合同/声明书双栏无框签章网格（以 | 分隔左右栏）
  @pagebreak                           → 分页

用法：
  python3 lawdesk_standard.py input.md output.docx [--profile client|litigation|contract] [--tokens path.json]
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import math
import re
from pathlib import Path

from docx import Document
from docx.enum.text import WD_ALIGN_PARAGRAPH, WD_TAB_ALIGNMENT
from docx.oxml import OxmlElement, parse_xml
from docx.oxml.ns import nsdecls, qn
from docx.shared import Cm, Emu, Pt, RGBColor

HERE = Path(__file__).resolve().parent
W = nsdecls("w")

PPR_ORDER = [
    "pStyle", "keepNext", "keepLines", "pageBreakBefore", "framePr", "widowControl", "numPr",
    "suppressLineNumbers", "pBdr", "shd", "tabs", "suppressAutoHyphens", "kinsoku", "wordWrap",
    "overflowPunct", "topLinePunct", "autoSpaceDE", "autoSpaceDN", "bidi", "adjustRightInd", "snapToGrid",
    "spacing", "ind", "contextualSpacing", "mirrorIndents", "suppressOverlap", "jc", "textDirection",
    "textAlignment", "textboxTightWrap", "outlineLvl", "divId", "cnfStyle", "rPr", "sectPr", "pPrChange"
]

RPR_ORDER = [
    "rStyle", "rFonts", "b", "bCs", "i", "iCs", "caps", "smallCaps", "strike", "dstrike",
    "outline", "shadow", "emboss", "imprint", "noProof", "snapToGrid", "vanish", "webHidden",
    "color", "spacing", "w", "kern", "position", "sz", "szCs", "highlight", "u", "effect",
    "bdr", "shd", "fitText", "vertAlign", "rtl", "cs", "em", "lang", "eastAsianLayout", "specVanish", "oMath"
]

SETTINGS_ORDER = [
    "writeProtection", "view", "zoom", "removePersonalInformation", "removeDateAndTime", "doNotDisplayPageBoundaries",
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
    "decimalSymbol", "listSeparator"
]

RISK_HIGH = {"高风险", "高", "重大风险", "极高风险", "必改", "必须修改", "红灯", "不可接受"}
RISK_MID = {"中风险", "中", "较大风险", "中等风险", "建议修改", "重要", "黄灯", "附条件"}
RISK_LOW = {"低风险", "低", "提示关注", "关注", "可选修改", "常规", "绿灯", "可控"}


def sort_children(el, order):
    if el is None:
        return
    kids = list(el)
    for k in kids:
        el.remove(k)
    for k in sorted(kids, key=lambda e: order.index(e.tag.split("}")[-1]) if e.tag.split("}")[-1] in order else 999):
        el.append(k)


def attrs(d: dict) -> str:
    return " ".join(f'w:{k}="{v}"' for k, v in d.items())


def esc(text: str) -> str:
    return text.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")


def visual_len(text: str) -> float:
    clean = re.sub(r"\*\*", "", text.replace("<br>", " "))
    total = 0.0
    for ch in clean:
        total += 2.0 if ord(ch) > 127 else 1.0
    return total


def rfonts_xml(ascii_f: str, ea_f: str, cs=True) -> str:
    return (
        f'<w:rFonts w:ascii="{ascii_f}" w:hAnsi="{ascii_f}" w:eastAsia="{ea_f}"'
        + (f' w:cs="{ascii_f}"' if cs else "") + "/>"
    )


def build_style_xml(t: dict, sid: str, name: str, s: dict, based=True, default=False):
    f = t["font"]
    use_hf = s.get("use_heading_font", False)
    asc = f.get("heading_ascii", f["ascii"]) if use_hf else f["ascii"]
    ea = f.get("heading_eastAsia", f["eastAsia"]) if use_hf else f["eastAsia"]

    ppr = []
    if sid.startswith("Heading"):
        ppr.append("<w:keepNext/><w:keepLines/>")
    if s.get("bottom_border"):
        bb = s["bottom_border"]
        ppr.append(
            f'<w:pBdr><w:bottom w:val="{bb.get("val", "single")}" w:color="{bb["color"]}" '
            f'w:sz="{bb["sz"]}" w:space="{bb.get("space", 3)}"/></w:pBdr>'
        )
    if s.get("micro_typography"):
        ppr.append("<w:kinsoku/><w:overflowPunct/><w:autoSpaceDE/><w:autoSpaceDN/>")
    for flag in s.get("off", []):
        ppr.append(f'<w:{flag} w:val="0"/>')
    ppr.append(f'<w:spacing {attrs(s["spacing"])}/>')
    if "ind" in s:
        ppr.append(f'<w:ind {attrs(s["ind"])}/>')
    if "jc" in s:
        ppr.append(f'<w:jc w:val="{s["jc"]}"/>')
    if "outline" in s:
        ppr.append(f'<w:outlineLvl w:val="{s["outline"]}"/>')

    rpr = [rfonts_xml(asc, ea)]
    if s.get("bold"):
        rpr.append("<w:b/><w:bCs/>")
    if s.get("color"):
        rpr.append(f'<w:color w:val="{s["color"]}"/>')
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
    el = parse_xml(head + "<w:pPr>" + "".join(ppr) + "</w:pPr><w:rPr>" + "".join(rpr) + "</w:rPr></w:style>")
    sort_children(el.find(qn("w:pPr")), PPR_ORDER)
    sort_children(el.find(qn("w:rPr")), RPR_ORDER)
    return el


def replace_style(styles_el, sid, new_el):
    old = next((s for s in styles_el.findall(qn("w:style")) if s.get(qn("w:styleId")) == sid), None)
    if old is not None:
        old.addprevious(new_el)
        styles_el.remove(old)
    else:
        styles_el.append(new_el)


class Renderer:
    NO_IND = '<w:ind w:firstLine="0" w:firstLineChars="0"/>'

    def __init__(self, tokens: dict, base_dir: Path | None = None):
        self.t = tokens
        self.base_dir = base_dir or Path.cwd()
        self.doc = Document()
        self.title = ""
        self._styles()
        self._section()
        self._settings()

    def _font_pair(self, role: str = "body") -> tuple[str, str]:
        f = self.t["font"]
        if role == "heading":
            return f.get("heading_ascii", f["ascii"]), f.get("heading_eastAsia", f["eastAsia"])
        if role == "ui":
            return f.get("ui_ascii", f.get("heading_ascii", f["ascii"])), f.get("ui_eastAsia", f.get("heading_eastAsia", f["eastAsia"]))
        return f["ascii"], f["eastAsia"]

    def _color(self, key: str, fallback: str = "222222") -> str:
        return self.t.get("colors", {}).get(key, fallback)

    def _styles(self):
        t, st = self.t, self.doc.styles.element
        dd = st.find(qn("w:docDefaults"))
        new_dd = parse_xml(
            f'<w:docDefaults {W}><w:rPrDefault><w:rPr>'
            f'{rfonts_xml(t["font"]["ascii"], t["font"]["eastAsia"])}'
            f'<w:color w:val="{t["normal"].get("color", "222222")}"/>'
            f'<w:sz w:val="{t["normal"]["sz"]}"/><w:szCs w:val="{t["normal"]["sz"]}"/>'
            f'<w:lang {attrs(t["lang"])}/>'
            f'</w:rPr></w:rPrDefault><w:pPrDefault><w:pPr/></w:pPrDefault></w:docDefaults>'
        )
        dd.addprevious(new_dd)
        st.remove(dd)
        replace_style(st, "Normal", build_style_xml(t, "Normal", "Normal", t["normal"], based=False, default=True))
        for lvl in (1, 2, 3, 4):
            key = f"h{lvl}"
            if key in t:
                replace_style(st, f"Heading{lvl}", build_style_xml(t, f"Heading{lvl}", f"heading {lvl}", t[key]))
        # Header 样式：绝对无缩进、无段前段后、单倍行距（防止继承 Normal 的 firstLineChars="200"）
        replace_style(st, "Header", parse_xml(
            f'<w:style {W} w:type="paragraph" w:styleId="Header"><w:name w:val="header"/><w:basedOn w:val="Normal"/>'
            f'<w:pPr><w:spacing w:before="0" w:beforeLines="0" w:after="0" w:afterLines="0" w:line="240" w:lineRule="auto"/>'
            f'<w:ind w:left="0" w:right="0" w:firstLine="0" w:firstLineChars="0"/></w:pPr></w:style>'
        ))
        # Footer 样式
        ftr = t["footer"]
        f_asc, f_ea = self._font_pair("ui" if ftr.get("use_ui_font") else "body")
        f_col = ftr.get("color", self._color("muted", "666666"))
        replace_style(st, "Footer", parse_xml(
            f'<w:style {W} w:type="paragraph" w:styleId="Footer"><w:name w:val="footer"/><w:basedOn w:val="Normal"/>'
            f'<w:pPr><w:spacing w:before="0" w:beforeLines="0" w:after="0" w:afterLines="0" w:line="240" w:lineRule="auto"/>'
            f'<w:ind w:firstLine="0" w:firstLineChars="0"/><w:jc w:val="center"/></w:pPr>'
            f'<w:rPr>{rfonts_xml(f_asc, f_ea)}<w:color w:val="{f_col}"/>'
            f'<w:sz w:val="{ftr["sz"]}"/><w:szCs w:val="{ftr["sz"]}"/></w:rPr></w:style>'
        ))
        for sid in ("Heading1Char", "Heading2Char", "Heading3Char", "Heading4Char"):
            el = next((s for s in st.findall(qn("w:style")) if s.get(qn("w:styleId")) == sid), None)
            if el is not None:
                st.remove(el)

    def _section(self):
        pg = self.t["page"]
        sec = self.doc.sections[0]
        sp = sec._sectPr
        for tag in ("w:pgSz", "w:pgMar", "w:docGrid", "w:cols"):
            for el in sp.findall(qn(tag)):
                sp.remove(el)
        sp.append(parse_xml(f'<w:pgSz {W} w:w="{pg["w"]}" w:h="{pg["h"]}"/>'))
        sp.append(parse_xml(
            f'<w:pgMar {W} w:top="{pg["top"]}" w:right="{pg["right"]}" w:bottom="{pg["bottom"]}" '
            f'w:left="{pg["left"]}" w:header="{pg["header"]}" w:footer="{pg["footer"]}" w:gutter="0"/>'
        ))
        sp.append(parse_xml(f'<w:cols {W} w:space="425"/>'))
        sp.append(parse_xml(f'<w:docGrid {W} w:linePitch="{pg["linePitch"]}" w:charSpace="{pg["charSpace"]}"/>'))
        self._footer_into(sec.footer)

    def _footer_into(self, ftr):
        p = ftr.paragraphs[0]._p
        for child in list(p):
            p.remove(child)
        p.append(parse_xml(
            f'<w:pPr {W}><w:pStyle w:val="Footer"/>'
            f'<w:framePr w:wrap="around" w:vAnchor="text" w:hAnchor="margin" w:xAlign="center" w:y="1"/>'
            f'<w:jc w:val="center"/></w:pPr>'
        ))
        ft = self.t["footer"]
        f_asc, f_ea = self._font_pair("ui" if ft.get("use_ui_font") else "body")
        f_col = ft.get("color", self._color("muted", "666666"))
        sz = ft["sz"]
        rpr = f'<w:rPr>{rfonts_xml(f_asc, f_ea)}<w:color w:val="{f_col}"/><w:sz w:val="{sz}"/><w:szCs w:val="{sz}"/></w:rPr>'
        for seg in ft["pattern"]:
            if seg in ("PAGE", "NUMPAGES"):
                for frag in (
                    '<w:fldChar w:fldCharType="begin"/>',
                    f'<w:instrText xml:space="preserve"> {seg} </w:instrText>',
                    '<w:fldChar w:fldCharType="separate"/>',
                    '<w:t>1</w:t>',
                    '<w:fldChar w:fldCharType="end"/>',
                ):
                    p.append(parse_xml(f"<w:r {W}>{rpr}{frag}</w:r>"))
            else:
                p.append(parse_xml(f'<w:r {W}>{rpr}<w:t xml:space="preserve">{seg}</w:t></w:r>'))

    def _letterhead(self):
        lh = self.t.get("letterhead")
        if not lh:
            return
        sec = self.doc.sections[0]
        sec.different_first_page_header_footer = True
        hdr = sec.first_page_header
        for p in list(hdr.paragraphs):
            p._p.getparent().remove(p._p)
        img = HERE / lh["image"]
        if img.exists():
            p = hdr.add_paragraph()
            p.style = self.doc.styles["Header"]
            p.alignment = WD_ALIGN_PARAGRAPH.CENTER
            p.paragraph_format.space_before = Pt(0)
            p.paragraph_format.space_after = Pt(lh.get("image_space_after_pt", 5))
            p._p.get_or_add_pPr().append(parse_xml(f'<w:ind {W} w:left="0" w:right="0" w:firstLine="0" w:firstLineChars="0"/>'))
            sort_children(p._p.find(qn("w:pPr")), PPR_ORDER)
            p.add_run().add_picture(str(img), width=Cm(lh["width_cm"]))
        u_asc, u_ea = self._font_pair("ui")
        line_sz = lh.get("line_sz", 16)
        line_col = lh.get("line_color", self._color("muted", "595959"))
        for line in lh["lines"]:
            p = hdr.add_paragraph()
            p.style = self.doc.styles["Header"]
            p.alignment = WD_ALIGN_PARAGRAPH.CENTER
            p.paragraph_format.space_before = Pt(0)
            p.paragraph_format.space_after = Pt(lh.get("line_space_after_pt", 1.5))
            p.paragraph_format.line_spacing = 1.05
            p._p.get_or_add_pPr().append(parse_xml(f'<w:ind {W} w:left="0" w:right="0" w:firstLine="0" w:firstLineChars="0"/>'))
            sort_children(p._p.find(qn("w:pPr")), PPR_ORDER)
            p._p.append(parse_xml(
                f'<w:r {W}><w:rPr>{rfonts_xml(u_asc, u_ea)}<w:color w:val="{line_col}"/>'
                f'<w:sz w:val="{line_sz}"/><w:szCs w:val="{line_sz}"/></w:rPr>'
                f'<w:t xml:space="preserve">{esc(line)}</w:t></w:r>'
            ))
        for rule in (lh["rule_primary"], lh["rule_accent"]):
            hdr._element.append(parse_xml(
                f'<w:p {W}><w:pPr><w:pStyle w:val="Header"/><w:pBdr><w:bottom w:val="single" w:color="{rule["color"]}" '
                f'w:sz="{rule["sz"]}" w:space="{rule["space"]}"/></w:pBdr>'
                f'<w:spacing w:before="0" w:after="20" w:line="80" w:lineRule="exact"/>'
                f'<w:ind w:left="0" w:right="0" w:firstLine="0" w:firstLineChars="0"/></w:pPr></w:p>'
            ))
        self._footer_into(sec.first_page_footer)

    def _running_head(self, label: str):
        rh = self.t.get("running_head")
        if not rh or not label:
            return
        en = rh.get("labels", {}).get(label, "")
        sec = self.doc.sections[0]
        hdr = sec.header
        for p in list(hdr.paragraphs):
            p._p.getparent().remove(p._p)
        pg = self.t["page"]
        right = pg["w"] - pg["left"] - pg["right"]
        p = hdr.add_paragraph()
        p.style = self.doc.styles["Header"]
        pf = p.paragraph_format
        pf.space_before = Pt(0)
        pf.space_after = Pt(0)
        pf.line_spacing = 1.0
        pf.tab_stops.add_tab_stop(Emu(int(right * 635)), WD_TAB_ALIGNMENT.RIGHT)
        p._p.get_or_add_pPr().append(parse_xml(f'<w:ind {W} w:left="0" w:right="0" w:firstLine="0" w:firstLineChars="0"/>'))
        img = HERE / rh["image"]
        if img.exists():
            p.add_run().add_picture(str(img), width=Cm(rh["width_cm"]))
        p.add_run().add_tab()
        u_asc, u_ea = self._font_pair("ui")

        def add_rh_run(text, color, sz, bold=False):
            b = "<w:b/><w:bCs/>" if bold else ""
            p._p.append(parse_xml(
                f'<w:r {W}><w:rPr>{rfonts_xml(u_asc, u_ea)}{b}<w:color w:val="{color}"/>'
                f'<w:sz w:val="{sz}"/><w:szCs w:val="{sz}"/></w:rPr>'
                f'<w:t xml:space="preserve">{esc(text)}</w:t></w:r>'
            ))

        add_rh_run(label, rh["label_color"], rh["label_sz"], bold=True)
        if en:
            add_rh_run("  " + en, rh["en_color"], rh["en_sz"], bold=False)
        rule = rh["rule"]
        p._p.get_or_add_pPr().append(parse_xml(
            f'<w:pBdr {W}><w:bottom w:val="single" w:color="{rule["color"]}" '
            f'w:sz="{rule["sz"]}" w:space="{rule["space"]}"/></w:pBdr>'
        ))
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
                    cs.set(qn("w:val"), "15")
        # 中文标点压缩（覆盖 python-docx 默认的 doNotCompress）+ 打开自动更新域
        csc = s.find(qn("w:characterSpacingControl"))
        if csc is None:
            csc = OxmlElement("w:characterSpacingControl")
            s.append(csc)
        csc.set(qn("w:val"), "compressPunctuation")
        uf = s.find(qn("w:updateFields"))
        if uf is None:
            uf = OxmlElement("w:updateFields")
            s.append(uf)
        uf.set(qn("w:val"), "true")
        tfl = s.find(qn("w:themeFontLang"))
        if tfl is None:
            tfl = OxmlElement("w:themeFontLang")
            s.append(tfl)
        tfl.set(qn("w:val"), self.t["lang"]["val"])
        tfl.set(qn("w:eastAsia"), self.t["lang"]["eastAsia"])
        sort_children(s, SETTINGS_ORDER)

    def _append_body(self, el):
        body = self.doc.element.body
        if body.sectPr is not None:
            body.sectPr.addprevious(el)
        else:
            body.append(el)
        return el

    def _p(self, style="Normal", extra_ppr=""):
        if style != "Normal":
            p = parse_xml(f'<w:p {W}><w:pPr><w:pStyle w:val="{style}"/>{extra_ppr}</w:pPr></w:p>')
        elif extra_ppr:
            p = parse_xml(f'<w:p {W}><w:pPr>{extra_ppr}</w:pPr></w:p>')
        else:
            p = parse_xml(f'<w:p {W}/>')
        self._append_body(p)
        if p.find(qn("w:pPr")) is not None:
            sort_children(p.find(qn("w:pPr")), PPR_ORDER)
        return p

    def _runs(self, p, text, bold=False, color=None, sz=None, font_role=None):
        f_xml = ""
        if font_role:
            asc, ea = self._font_pair(font_role)
            f_xml = rfonts_xml(asc, ea)
        col_xml = f'<w:color w:val="{color}"/>' if color else ""
        sz_xml = f'<w:sz w:val="{sz}"/><w:szCs w:val="{sz}"/>' if sz else ""
        for i, part in enumerate(re.split(r"\*\*", text)):
            if not part:
                continue
            is_b = bold or (i % 2 == 1)
            b_xml = "<w:b/><w:bCs/>" if is_b else ""
            inner = f_xml + b_xml + col_xml + sz_xml
            rpr = f"<w:rPr>{inner}</w:rPr>" if inner else ""
            p.append(parse_xml(f'<w:r {W}>{rpr}<w:t xml:space="preserve">{esc(part)}</w:t></w:r>'))
        return p

    def para(self, text, style="Normal", jc=None, no_indent=False, bold=False,
             extra_ppr="", color=None, sz=None, font_role=None):
        ex = (self.NO_IND if no_indent else "") + (f'<w:jc w:val="{jc}"/>' if jc else "") + extra_ppr
        p = self._p(style, ex)
        return self._runs(p, text, bold=bold, color=color, sz=sz, font_role=font_role)

    def divider(self):
        d = self.t["divider"]
        self._p(
            "Normal",
            f'<w:pBdr><w:bottom w:val="{d["val"]}" w:color="{d["color"]}" w:sz="{d["sz"]}" w:space="{d["space"]}"/></w:pBdr>'
            f'<w:spacing w:before="{d["before"]}" w:beforeLines="0" w:after="{d["after"]}" w:afterLines="0"/>'
            + self.NO_IND
        )

    def list_item(self, text: str, marker: str = "▪", level: int = 0):
        left = 440 + level * 320
        hanging = 240
        m_color = self._color("primary", "8C3A32") if self.t.get("_profile") == "lawdesk-client" else self._color("text", "000000")
        ex = (
            f'<w:ind w:left="{left}" w:hanging="{hanging}" w:firstLineChars="0"/>'
            f'<w:spacing w:before="0" w:after="60" w:line="{self.t["normal"]["spacing"]["line"]}" w:lineRule="auto"/>'
        )
        p = self._p("Normal", ex)
        u_asc, u_ea = self._font_pair("ui")
        p.append(parse_xml(
            f'<w:r {W}><w:rPr>{rfonts_xml(u_asc, u_ea)}<w:color w:val="{m_color}"/>'
            f'<w:sz w:val="{self.t["normal"]["sz"]}"/><w:szCs w:val="{self.t["normal"]["sz"]}"/></w:rPr>'
            f'<w:t xml:space="preserve">{esc(marker)} </w:t></w:r>'
        ))
        self._runs(p, text)

    def contract_clause(self, prefix: str, body: str, level: int = 0):
        """合同条款悬挂缩进（如 1.1 / 1.1.1 自动对齐不回顶，显式清零 firstLineChars）。"""
        hang = 480 if len(prefix) <= 4 else 640
        left = hang + level * 260
        ex = f'<w:ind w:left="{left}" w:hanging="{hang}" w:firstLineChars="0"/>'
        p = self._p("Normal", ex)
        self._runs(p, f"{prefix} ", bold=(level == 0))
        self._runs(p, body)

    def note_line(self, text: str):
        ex = self.NO_IND + '<w:spacing w:before="40" w:after="120" w:line="260" w:lineRule="auto"/>'
        self.para(text, extra_ppr=ex, color=self._color("muted", "666666"), sz=18, font_role="ui")

    # -- Callout 重点框 / 引文块（1x1 无框卡片表，跨 Word/WPS/LibreOffice 绝对稳定）
    def callout(self, kind: str, title: str | None, body_lines: list[str]):
        co_cfg = self.t.get("callout", {})
        spec = co_cfg.get(kind, co_cfg.get("note", {
            "title_default": "提示说明", "border_color": "B08D57", "border_sz": 18,
            "fill": "F7F6F3", "title_color": "7A5D2E"
        }))
        w = self.t["table"]["width"]
        b_col = spec["border_color"]
        b_sz = spec["border_sz"]
        fill = spec["fill"]
        is_quote = (kind == "quote")
        u_asc, u_ea = self._font_pair("ui")
        b_asc, b_ea = self._font_pair("body")
        body_sz = spec.get("sz", self.t["normal"]["sz"] - 1 if is_quote else self.t["normal"]["sz"])
        body_col = spec.get("text_color", self.t["normal"].get("color", "222222"))

        tbl_xml = (
            f'<w:tbl {W}><w:tblPr>'
            f'<w:tblW w:w="{w}" w:type="dxa"/><w:jc w:val="center"/>'
            f'<w:tblBorders>'
            f'<w:top w:val="none"/><w:right w:val="none"/><w:bottom w:val="none"/>'
            f'<w:insideH w:val="none"/><w:insideV w:val="none"/>'
            f'<w:left w:val="single" w:sz="{b_sz}" w:space="0" w:color="{b_col}"/>'
            f'</w:tblBorders>'
            f'<w:tblCellMar><w:top w:w="110" w:type="dxa"/><w:left w:w="180" w:type="dxa"/>'
            f'<w:bottom w:w="110" w:type="dxa"/><w:right w:w="160" w:type="dxa"/></w:tblCellMar>'
            f'</w:tblPr><w:tblGrid><w:gridCol w:w="{w}"/></w:tblGrid>'
            f'<w:tr><w:trPr><w:cantSplit/></w:trPr>'
            f'<w:tc><w:tcPr><w:tcW w:w="{w}" w:type="dxa"/>'
            f'<w:shd w:val="clear" w:color="auto" w:fill="{fill}"/></w:tcPr></w:tc></w:tr></w:tbl>'
        )
        tbl = parse_xml(tbl_xml)
        tc = tbl.find(qn("w:tr")).find(qn("w:tc"))

        if not is_quote:
            head_title = title or spec.get("title_default", "要点提示")
            tp = parse_xml(
                f'<w:p {W}><w:pPr><w:keepNext/><w:spacing w:before="0" w:after="70" w:line="280" w:lineRule="auto"/>'
                f'{self.NO_IND}</w:pPr></w:p>'
            )
            tp.append(parse_xml(
                f'<w:r {W}><w:rPr>{rfonts_xml(u_asc, u_ea)}<w:b/><w:bCs/>'
                f'<w:color w:val="{spec["title_color"]}"/><w:sz w:val="{self.t["normal"]["sz"]}"/><w:szCs w:val="{self.t["normal"]["sz"]}"/></w:rPr>'
                f'<w:t xml:space="preserve">{esc(head_title)}</w:t></w:r>'
            ))
            tc.append(tp)

        for idx, raw in enumerate(body_lines):
            ln = raw.strip()
            if not ln:
                continue
            after = "0" if idx == len(body_lines) - 1 else "50"
            m_bullet = re.match(r"^[-*•▪]\s+(.*)$", ln)
            if m_bullet:
                p = parse_xml(
                    f'<w:p {W}><w:pPr><w:kinsoku/><w:overflowPunct/><w:autoSpaceDE/><w:autoSpaceDN/>'
                    f'<w:spacing w:before="0" w:after="{after}" w:line="310" w:lineRule="auto"/>'
                    f'<w:ind w:left="260" w:hanging="220" w:firstLineChars="0"/><w:jc w:val="both"/></w:pPr></w:p>'
                )
                p.append(parse_xml(
                    f'<w:r {W}><w:rPr>{rfonts_xml(u_asc, u_ea)}<w:color w:val="{b_col}"/>'
                    f'<w:sz w:val="{body_sz}"/><w:szCs w:val="{body_sz}"/></w:rPr>'
                    f'<w:t xml:space="preserve">▪ </w:t></w:r>'
                ))
                self._runs(p, m_bullet.group(1), color=body_col, sz=body_sz, font_role="body")
            else:
                p = parse_xml(
                    f'<w:p {W}><w:pPr><w:kinsoku/><w:overflowPunct/><w:autoSpaceDE/><w:autoSpaceDN/>'
                    f'<w:spacing w:before="0" w:after="{after}" w:line="310" w:lineRule="auto"/>'
                    f'{self.NO_IND}<w:jc w:val="both"/></w:pPr></w:p>'
                )
                self._runs(p, ln, color=body_col, sz=body_sz, font_role="body")
            tc.append(p)

        self._append_body(tbl)
        # 卡片后留极小呼吸间隔，避免与下文粘连
        self._p("Normal", '<w:spacing w:before="0" w:after="60" w:line="80" w:lineRule="exact"/>' + self.NO_IND)

    # -- 智能语义列宽计算（含短词单行防折字保护）
    @staticmethod
    def _compute_col_widths(rows: list[list[str]], total_w: int, cell_lr: int = 120,
                            font_sz: int = 19, explicit: list[float] | None = None) -> list[int]:
        ncol = len(rows[0])
        if explicit and len(explicit) == ncol and sum(explicit) > 0:
            s = sum(explicit)
            ws = [max(560, int(round(total_w * (x / s)))) for x in explicit]
            ws[-1] += total_w - sum(ws)
            return ws

        headers = [re.sub(r"\*\*", "", c).strip() for c in rows[0]]
        half_char_dxa = font_sz * 5.4  # 1 个半角字符视觉宽（DXA），汉字占 2 倍
        pad = cell_lr * 2 + 120

        weights = []
        min_ws = []
        for ci in range(ncol):
            h = headers[ci]
            h_len = visual_len(h)
            body_lens = [visual_len(r[ci]) for r in rows[1:]] or [h_len]
            p80 = sorted(body_lens)[min(len(body_lens) - 1, int(len(body_lens) * 0.8))]
            avg = sum(body_lens) / len(body_lens)
            max_b = max(body_lens)
            score = max(h_len * 0.9, p80 * 0.65 + avg * 0.35)

            if re.search(r"^(序号|编号|项次|#)$", h):
                w = 4.5
                mw = max(720, int(max(h_len, min(max_b, 6.0)) * half_char_dxa + pad))
            elif re.search(r"(风险等级|评级|是否必改|状态|优先级|审级|性质|期次)", h):
                w = 8.5
                need_len = max(min(h_len, 8.5), min(max_b, 8.5))
                mw = max(1060, int(need_len * half_char_dxa + pad))
            elif re.search(r"(日期|时间|期限|金额|本金|利息|比例|天数|利率|条款位置|条款号|条文|页码|区间)", h):
                w = max(11.0, min(score, 22.0)) * 0.95
                need_len = min(max(h_len, p80), 18.0)
                mw = max(1080, int(min(need_len, 12.0) * half_char_dxa + pad))
            else:
                w = math.sqrt(max(score, 10.0)) * 5.2
                mw = 1200
            weights.append(max(w, 4.0))
            min_ws.append(mw)

        # 若最小保护宽之和不超过总宽，先满足 min_ws，剩余宽度按权重分配
        if sum(min_ws) < total_w:
            rem = total_w - sum(min_ws)
            # 短列（序号/风险等级/是否必改）不额外吃太多剩余空间，把空间让给长文本列
            extra_w = [
                0.0 if re.search(r"^(序号|编号|项次|#|风险等级|评级|是否必改|状态|期次)$", headers[ci]) else weights[ci]
                for ci in range(ncol)
            ]
            if sum(extra_w) <= 0:
                extra_w = weights
            se = sum(extra_w)
            ws = [min_ws[ci] + int(round(rem * (extra_w[ci] / se))) for ci in range(ncol)]
        else:
            sw = sum(weights)
            ws = [max(600, int(round(total_w * (x / sw)))) for x in weights]

        diff = total_w - sum(ws)
        widest = max(range(ncol), key=lambda i: ws[i])
        ws[widest] += diff
        return ws

    @staticmethod
    def _infer_col_aligns(headers: list[str], rows: list[list[str]], md_aligns: list[str | None]) -> list[str]:
        out = []
        for ci, h in enumerate(headers):
            if ci < len(md_aligns) and md_aligns[ci]:
                out.append(md_aligns[ci])
                continue
            hc = re.sub(r"\*\*", "", h).strip()
            if re.search(r"^(序号|编号|项次|风险等级|评级|是否必改|状态|优先级|页码|天数)$", hc):
                out.append("center")
            elif re.search(r"(金额|本金|利息|违约金|总额|合计|小计|价款|费用|比例|利率|占比|元|万元)", hc):
                out.append("right")
            else:
                # 若列内容绝大多数是数字/金额/百分比，则右对齐
                vals = [r[ci].strip() for r in rows[1:] if r[ci].strip()]
                if vals and all(re.match(r"^[¥￥\-+]?[\d,]+(\.\d+)?(%|元|万元|日|天)?$", v) for v in vals):
                    out.append("right")
                else:
                    out.append("left")
        return out

    def _risk_badge_style(self, text: str) -> tuple[str, str] | None:
        if not self.t["table"].get("risk_badges"):
            return None
        key = re.sub(r"[\*\s【】\[\]]+", "", text)
        c = self.t.get("colors", {})
        if key in RISK_HIGH:
            return c.get("risk_high_fg", "A62626"), c.get("risk_high_bg", "FDF2F2")
        if key in RISK_MID:
            return c.get("risk_mid_fg", "9A6700"), c.get("risk_mid_bg", "FFFBEB")
        if key in RISK_LOW:
            return c.get("risk_low_fg", "1E6B4B"), c.get("risk_low_bg", "F0F9F4")
        return None

    def table(self, rows: list[list[str]], md_aligns: list[str | None] | None = None, explicit_widths: list[float] | None = None):
        if not rows:
            return
        tt = self.t["table"]
        ncol = max(len(r) for r in rows)
        rows = [r + [""] * (ncol - len(r)) for r in rows]
        colws = self._compute_col_widths(rows, tt["width"], tt.get("cell_lr", 120), tt.get("body_sz", 19), explicit_widths)
        aligns = self._infer_col_aligns(rows[0], rows, md_aligns or [])
        style = tt.get("style", "grid_formal")

        if style == "borderless_vi":
            borders = (
                f'<w:top w:val="single" w:sz="{tt["border_top_sz"]}" w:space="0" w:color="{tt["border_top_color"]}"/>'
                f'<w:bottom w:val="single" w:sz="{tt["border_bottom_sz"]}" w:space="0" w:color="{tt["border_bottom_color"]}"/>'
                f'<w:insideH w:val="single" w:sz="{tt["border_inside_sz"]}" w:space="0" w:color="{tt["border_inside_color"]}"/>'
                f'<w:left w:val="none"/><w:right w:val="none"/><w:insideV w:val="none"/>'
            )
        else:
            b_top = tt.get("border_top_sz", 6)
            b_in = tt.get("border_inside_sz", 4)
            c_out = tt.get("border_top_color", "000000")
            c_in = tt.get("border_inside_color", c_out)
            borders = (
                f'<w:top w:val="single" w:sz="{b_top}" w:space="0" w:color="{c_out}"/>'
                f'<w:bottom w:val="single" w:sz="{b_top}" w:space="0" w:color="{c_out}"/>'
                f'<w:left w:val="single" w:sz="{b_top}" w:space="0" w:color="{c_out}"/>'
                f'<w:right w:val="single" w:sz="{b_top}" w:space="0" w:color="{c_out}"/>'
                f'<w:insideH w:val="single" w:sz="{b_in}" w:space="0" w:color="{c_in}"/>'
                f'<w:insideV w:val="single" w:sz="{b_in}" w:space="0" w:color="{c_in}"/>'
            )

        u_asc, u_ea = self._font_pair("ui")
        b_asc, b_ea = self._font_pair("body")
        h_sz = tt.get("header_sz", 19)
        b_sz = tt.get("body_sz", 19)
        h_col = tt.get("header_text_color", self._color("text", "222222"))
        t_col = self._color("text", "222222")
        zebra = tt.get("zebra_fill", "")

        xml = [
            f'<w:tbl {W}><w:tblPr><w:tblW w:w="{tt["width"]}" w:type="dxa"/><w:jc w:val="center"/>'
            f'<w:tblBorders>{borders}</w:tblBorders><w:tblLayout w:type="fixed"/>'
            f'<w:tblCellMar><w:top w:w="{tt["cell_tb"]}" w:type="dxa"/><w:left w:w="{tt["cell_lr"]}" w:type="dxa"/>'
            f'<w:bottom w:w="{tt["cell_tb"]}" w:type="dxa"/><w:right w:w="{tt["cell_lr"]}" w:type="dxa"/></w:tblCellMar>'
            f'<w:tblLook w:val="04A0" w:firstRow="1" w:lastRow="0" w:firstColumn="0" w:lastColumn="0" w:noHBand="0" w:noVBand="1"/></w:tblPr>'
            "<w:tblGrid>" + "".join(f'<w:gridCol w:w="{cw}"/>' for cw in colws) + "</w:tblGrid>"
        ]

        for ri, row in enumerate(rows):
            trpr = "<w:trPr><w:cantSplit/>" + ("<w:tblHeader/>" if ri == 0 else "") + "</w:trPr>"
            xml.append(f"<w:tr>{trpr}")
            for ci, cell in enumerate(row):
                raw_text = cell.strip()
                badge = None if ri == 0 else self._risk_badge_style(raw_text)
                if ri == 0:
                    fill = tt["header_fill"]
                    tc_bdr = (
                        f'<w:tcBorders><w:bottom w:val="single" w:sz="{tt.get("border_header_sz", 8)}" '
                        f'w:space="0" w:color="{tt.get("border_header_color", "B08D57")}"/></w:tcBorders>'
                    ) if style == "borderless_vi" else ""
                elif badge:
                    fill = badge[1]
                    tc_bdr = ""
                else:
                    fill = zebra if (zebra and ri % 2 == 0) else ""
                    tc_bdr = ""

                shd = f'<w:shd w:val="clear" w:color="auto" w:fill="{fill}"/>' if fill else ""
                jc_val = "center" if (ri == 0 or badge) else aligns[ci]
                jc_xml = f'<w:jc w:val="{jc_val}"/>'

                # 支持 <br> 单元格内多段
                sub_lines = re.split(r"<br\s*/?>", raw_text) if raw_text else [""]
                ps_xml = []
                for sli, sl in enumerate(sub_lines):
                    runs = []
                    for pi, part in enumerate(re.split(r"\*\*", sl.strip())):
                        if not part:
                            continue
                        is_b = (ri == 0) or bool(badge) or (pi % 2 == 1)
                        rf = rfonts_xml(u_asc, u_ea) if (ri == 0 or badge) else rfonts_xml(b_asc, b_ea)
                        col = h_col if ri == 0 else (badge[0] if badge else t_col)
                        sz = h_sz if ri == 0 else b_sz
                        b_tag = "<w:b/><w:bCs/>" if is_b else ""
                        runs.append(
                            f'<w:r><w:rPr>{rf}{b_tag}<w:color w:val="{col}"/><w:sz w:val="{sz}"/><w:szCs w:val="{sz}"/></w:rPr>'
                            f'<w:t xml:space="preserve">{esc(part)}</w:t></w:r>'
                        )
                    sp_after = "40" if sli < len(sub_lines) - 1 else "0"
                    ps_xml.append(
                        f'<w:p><w:pPr><w:kinsoku/><w:overflowPunct/><w:autoSpaceDE/><w:autoSpaceDN/>'
                        f'<w:snapToGrid w:val="0"/><w:spacing w:before="0" w:beforeLines="0" w:after="{sp_after}" w:afterLines="0" '
                        f'w:line="{tt["cell_line"]}" w:lineRule="auto"/><w:ind w:firstLine="0" w:firstLineChars="0"/>{jc_xml}</w:pPr>'
                        + "".join(runs) + "</w:p>"
                    )
                xml.append(
                    f'<w:tc><w:tcPr><w:tcW w:w="{colws[ci]}" w:type="dxa"/>{tc_bdr}{shd}<w:vAlign w:val="center"/></w:tcPr>'
                    + "".join(ps_xml) + "</w:tc>"
                )
            xml.append("</w:tr>")
        xml.append("</w:tbl>")
        self._append_body(parse_xml("".join(xml)))
        self._p("Normal", '<w:spacing w:before="0" w:after="60" w:line="80" w:lineRule="exact"/>' + self.NO_IND)

    # -- 商务抬头元数据信息卡（商业体专用）
    def _emit_head_card(self, pairs: list[tuple[str, str, bool]]):
        w = self.t["table"]["width"]
        lw = int(w * 0.17)
        rw = w - lw
        u_asc, u_ea = self._font_pair("ui")
        b_asc, b_ea = self._font_pair("body")
        surf = self._color("surface", "F7F4EF")
        prim = self._color("primary", "8C3A32")
        acc = self._color("accent", "B08D57")
        muted = self._color("muted", "666666")
        txt = self._color("text", "222222")
        inner = self._color("border_light", "E2DCD3")

        xml = [
            f'<w:tbl {W}><w:tblPr><w:tblW w:w="{w}" w:type="dxa"/><w:jc w:val="center"/>'
            f'<w:tblBorders>'
            f'<w:top w:val="single" w:sz="10" w:space="0" w:color="{prim}"/>'
            f'<w:bottom w:val="single" w:sz="6" w:space="0" w:color="{acc}"/>'
            f'<w:insideH w:val="single" w:sz="2" w:space="0" w:color="{inner}"/>'
            f'<w:left w:val="none"/><w:right w:val="none"/><w:insideV w:val="none"/>'
            f'</w:tblBorders><w:tblLayout w:type="fixed"/>'
            f'<w:tblCellMar><w:top w:w="65" w:type="dxa"/><w:left w:w="120" w:type="dxa"/>'
            f'<w:bottom w:w="65" w:type="dxa"/><w:right w:w="120" w:type="dxa"/></w:tblCellMar></w:tblPr>'
            f'<w:tblGrid><w:gridCol w:w="{lw}"/><w:gridCol w:w="{rw}"/></w:tblGrid>'
        ]
        for label, val, is_bold in pairs:
            b_tag = "<w:b/><w:bCs/>" if is_bold else ""
            xml.append(
                f'<w:tr><w:trPr><w:cantSplit/></w:trPr>'
                f'<w:tc><w:tcPr><w:tcW w:w="{lw}" w:type="dxa"/><w:shd w:val="clear" w:color="auto" w:fill="{surf}"/><w:vAlign w:val="center"/></w:tcPr>'
                f'<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="260" w:lineRule="auto"/>{self.NO_IND}</w:pPr>'
                f'<w:r><w:rPr>{rfonts_xml(u_asc, u_ea)}<w:b/><w:bCs/><w:color w:val="{muted}"/><w:sz w:val="20"/><w:szCs w:val="20"/></w:rPr>'
                f'<w:t xml:space="preserve">{esc(label)}</w:t></w:r></w:p></w:tc>'
                f'<w:tc><w:tcPr><w:tcW w:w="{rw}" w:type="dxa"/><w:shd w:val="clear" w:color="auto" w:fill="{surf}"/><w:vAlign w:val="center"/></w:tcPr>'
                f'<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="260" w:lineRule="auto"/>{self.NO_IND}</w:pPr>'
                f'<w:r><w:rPr>{rfonts_xml(b_asc, b_ea)}{b_tag}<w:color w:val="{txt}"/><w:sz w:val="21"/><w:szCs w:val="21"/></w:rPr>'
                f'<w:t xml:space="preserve">{esc(val)}</w:t></w:r></w:p></w:tc></w:tr>'
            )
        xml.append("</w:tbl>")
        self._append_body(parse_xml("".join(xml)))
        self._p("Normal", '<w:spacing w:before="0" w:after="100" w:line="80" w:lineRule="exact"/>' + self.NO_IND)

    # -- 商务封面
    def cover(self, kv_lines: list[str]):
        info = {}
        for ln in kv_lines:
            m = re.match(r"^([^：:]+)[：:]\s*(.*)$", ln)
            if m:
                info[m.group(1).strip()] = m.group(2).strip()
        lh = self.t.get("letterhead")
        if lh:
            img = HERE / lh["image"]
            if img.exists():
                p = self.doc.add_paragraph()
                p.alignment = WD_ALIGN_PARAGRAPH.CENTER
                p.paragraph_format.first_line_indent = Pt(0)
                p.paragraph_format.space_before = Pt(18)
                p.paragraph_format.space_after = Pt(12)
                p.add_run().add_picture(str(img), width=Cm(9.0))
        # 中部视觉留白
        self._p("Normal", '<w:spacing w:before="1400" w:after="0" w:line="240" w:lineRule="auto"/>' + self.NO_IND)
        title = info.get("标题", self.title or "法律文件")
        self.title = self.title or title
        self.para(title, jc="center", no_indent=True, bold=True, color=self._color("primary", "8C3A32"), sz=48, font_role="heading",
                  extra_ppr='<w:spacing w:before="0" w:after="180" w:line="320" w:lineRule="auto"/>')
        if info.get("副标题"):
            self.para(info["副标题"], jc="center", no_indent=True, color=self._color("muted", "666666"), sz=26, font_role="ui",
                      extra_ppr='<w:spacing w:before="0" w:after="200" w:line="300" w:lineRule="auto"/>')
        # 居中暗金装饰短线
        self._p("Normal",
                f'<w:pBdr><w:bottom w:val="single" w:color="{self._color("accent", "B08D57")}" w:sz="12" w:space="4"/></w:pBdr>'
                f'<w:spacing w:before="80" w:after="1800" w:line="120" w:lineRule="auto"/>'
                f'<w:ind w:left="2600" w:right="2600" w:firstLine="0" w:firstLineChars="0"/>')
        # 底部信息块
        meta_keys = [k for k in ("文号", "委托方", "承办律师", "出具日期", "日期", "保密等级") if k in info]
        for k in meta_keys:
            self.para(f"{k}：{info[k]}", jc="center", no_indent=True, color=self._color("text", "222222"), sz=22, font_role="ui",
                      extra_ppr='<w:spacing w:before="0" w:after="100" w:line="300" w:lineRule="auto"/>')
        self.para(self.t.get("signature", {}).get("default", ["〔律所名称〕"])[0], jc="center", no_indent=True, bold=True, color=self._color("primary", "8C3A32"), sz=24, font_role="heading",
                  extra_ppr='<w:spacing w:before="360" w:after="0" w:line="280" w:lineRule="auto"/>')
        self.pagebreak()

    # -- 自动目录域
    def toc(self):
        self.para("目  录", jc="center", no_indent=True, bold=True, color=self._color("primary", "8C3A32"), sz=32, font_role="heading",
                  extra_ppr='<w:spacing w:before="120" w:after="200" w:line="300" w:lineRule="auto"/>')
        p = self._p("Normal", self.NO_IND)
        for frag in (
            '<w:fldChar w:fldCharType="begin"/>',
            '<w:instrText xml:space="preserve"> TOC \\o "1-3" \\h \\z \\u </w:instrText>',
            '<w:fldChar w:fldCharType="separate"/>',
            '<w:t>（在 Word 中右键选择“更新域”生成精确目录页码）</w:t>',
            '<w:fldChar w:fldCharType="end"/>',
        ):
            p.append(parse_xml(f"<w:r {W}>{frag}</w:r>"))
        self.pagebreak()

    # -- 图片居中 + 居中图注（防分离）
    def image_block(self, img_path: str, caption: str = "", width_cm: float | None = None):
        p_path = Path(img_path)
        if not p_path.is_absolute():
            p_path = self.base_dir / p_path
        if not p_path.exists():
            self.note_line(f"[图片未找到：{img_path}]")
            return
        max_cm = (self.t["table"]["width"] / 567.0) * 0.96
        w_cm = min(width_cm, max_cm) if width_cm else min(14.5, max_cm)
        p = self.doc.add_paragraph()
        p.alignment = WD_ALIGN_PARAGRAPH.CENTER
        p.paragraph_format.first_line_indent = Pt(0)
        p.paragraph_format.space_before = Pt(8)
        p.paragraph_format.space_after = Pt(4 if caption else 8)
        if caption:
            p.paragraph_format.keep_with_next = True
        p.add_run().add_picture(str(p_path), width=Cm(w_cm))
        if caption:
            self.para(caption, jc="center", no_indent=True, color=self._color("muted", "666666"), sz=18, font_role="ui",
                      extra_ppr='<w:spacing w:before="0" w:after="140" w:line="260" w:lineRule="auto"/>')

    # -- 落款防孤页（修复 v1 缺失 keepLines / keepNext 链 Bug）
    def signature(self, lines: list[str]):
        for bi in range(self.t["signature"]["blank_lines"]):
            kn = "<w:keepNext/>" if bi == self.t["signature"]["blank_lines"] - 1 else ""
            self._p("Normal", kn + self.NO_IND + '<w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/>')
        for idx, ln in enumerate(lines):
            kl = "<w:keepLines/>"
            kn = "<w:keepNext/>" if idx < len(lines) - 1 else ""
            self.para(ln, jc="right", no_indent=True, extra_ppr=kl + kn + '<w:spacing w:before="0" w:after="60" w:line="320" w:lineRule="auto"/>')

    # -- 合同/声明书双栏无框签章网格
    def sign_party(self, lines: list[str]):
        w = self.t["table"]["width"]
        b_asc, b_ea = self._font_pair("body")
        sz = self.t["normal"]["sz"]
        col = self._color("text", "1A1A1A")
        # 检测是否使用 | 分隔双栏；若没有则每 3 行为一组左右配对或单栏输出
        rows_pairs = []
        if any("|" in ln for ln in lines):
            for ln in lines:
                parts = [x.strip() for x in ln.split("|")]
                rows_pairs.append((parts[0], parts[1] if len(parts) > 1 else ""))
        else:
            for ln in lines:
                rows_pairs.append((ln.strip(), ""))
        two_col = any(r[1] for r in rows_pairs)
        cw = w // 2 if two_col else w
        grid = f'<w:gridCol w:w="{cw}"/><w:gridCol w:w="{w - cw}"/>' if two_col else f'<w:gridCol w:w="{w}"/>'
        xml = [
            f'<w:tbl {W}><w:tblPr><w:tblW w:w="{w}" w:type="dxa"/><w:jc w:val="center"/>'
            f'<w:tblBorders><w:top w:val="none"/><w:left w:val="none"/><w:bottom w:val="none"/>'
            f'<w:right w:val="none"/><w:insideH w:val="none"/><w:insideV w:val="none"/></w:tblBorders>'
            f'<w:tblLayout w:type="fixed"/>'
            f'<w:tblCellMar><w:top w:w="140" w:type="dxa"/><w:left w:w="80" w:type="dxa"/>'
            f'<w:bottom w:w="140" w:type="dxa"/><w:right w:w="120" w:type="dxa"/></w:tblCellMar></w:tblPr>'
            f'<w:tblGrid>{grid}</w:tblGrid>'
        ]
        for left_txt, right_txt in rows_pairs:
            cells = [left_txt, right_txt] if two_col else [left_txt]
            xml.append("<w:tr><w:trPr><w:cantSplit/></w:trPr>")
            for ci, txt in enumerate(cells):
                c_w = (cw if ci == 0 else w - cw) if two_col else w
                is_party_head = bool(re.match(r"^(甲|乙|丙|丁|出让|受让|委托|受托|保证|担保|目标|声明|承诺)方", txt))
                b_tag = "<w:b/><w:bCs/>" if is_party_head else ""
                xml.append(
                    f'<w:tc><w:tcPr><w:tcW w:w="{c_w}" w:type="dxa"/></w:tcPr>'
                    f'<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="320" w:lineRule="auto"/>{self.NO_IND}<w:jc w:val="left"/></w:pPr>'
                    f'<w:r><w:rPr>{rfonts_xml(b_asc, b_ea)}{b_tag}<w:color w:val="{col}"/><w:sz w:val="{sz}"/><w:szCs w:val="{sz}"/></w:rPr>'
                    f'<w:t xml:space="preserve">{esc(txt)}</w:t></w:r></w:p></w:tc>'
                )
            xml.append("</w:tr>")
        xml.append("</w:tbl>")
        self._append_body(parse_xml("".join(xml)))

    def pagebreak(self):
        p = self._p("Normal", self.NO_IND)
        p.append(parse_xml(f'<w:r {W}><w:br w:type="page"/></w:r>'))

    # -- 抬头区处理：商业体排卡片并规范四行顺序；诉讼/合同体保持原序
    HEAD_RANK = ("致：", "由：", "事项：", "出具日期：", "日期：", "文号：", "基准日：", "保密等级：")

    @classmethod
    def _head_rank(cls, line: str) -> int:
        if line.startswith("@to "):
            return 0
        body = line[6:] if line.startswith("@meta ") else line
        for k, prefix in enumerate(cls.HEAD_RANK):
            if body.startswith(prefix):
                return k
        return 99

    @staticmethod
    def _head_block(lines: list[str]) -> tuple[int, list[int]] | None:
        idx = [n for n, l in enumerate(lines) if l.strip().startswith(("@to ", "@meta "))]
        if not idx:
            return None
        run = [idx[0]]
        for n in idx[1:]:
            gap = (lines[k].strip() for k in range(run[-1] + 1, n))
            if all(not g or g.startswith(("@letterhead", "@runninghead", "@profile")) for g in gap):
                run.append(n)
            else:
                break
        return (run[0], run)

    def _emit_head(self, lines: list[str], idx: list[int]) -> None:
        raws = [lines[n].strip() for n in idx]
        has_biz_meta = any(
            s.startswith("@to ") or any(s[6:].startswith(p) for p in ("由：", "事项：", "出具日期："))
            for s in raws if s.startswith(("@to ", "@meta "))
        )
        if self.t.get("head_style") == "card" and has_biz_meta:
            ordered = sorted(idx, key=lambda n: (self._head_rank(lines[n].strip()), n))
            pairs = []
            for n in ordered:
                s = lines[n].strip()
                is_to = s.startswith("@to ")
                content = s[4:].strip() if is_to else s[6:].strip()
                m = re.match(r"^([^：:]+[：:])\s*(.*)$", content)
                if m:
                    pairs.append((m.group(1), m.group(2), is_to))
                else:
                    pairs.append(("致：" if is_to else "说明：", content, is_to))
            self._emit_head_card(pairs)
        else:
            # 诉讼主体/合同主体信息：采用首行缩进 2 字符与正文左边界对齐；单行 @to（如律师函“致：”）顶格
            for n in idx:
                s = lines[n].strip()
                if s.startswith("@to "):
                    self.para(s[4:], no_indent=True, bold=True)
                else:
                    body = s[6:].strip()
                    m = re.match(r"^((?:原告|被告|第三人|上诉人|被上诉人|申请人|被申请人|申请执行人|被执行人|答辩人|被答辩人|甲方|乙方|丙方|出让方|受让方)[^：:]*[：:])\s*(.*)$", body)
                    if m:
                        p = self._p("Normal", '<w:spacing w:before="40" w:after="40" w:line="340" w:lineRule="auto"/>')
                        self._runs(p, m.group(1), bold=True)
                        self._runs(p, m.group(2))
                    else:
                        self.para(body, no_indent=False, extra_ppr='<w:spacing w:before="0" w:after="40" w:line="340" w:lineRule="auto"/>')

    # -- 主解析器
    def render(self, md: str):
        lines = md.splitlines()
        head = self._head_block(lines)
        head_at = head[0] if head else -1
        head_set = set(head[1]) if head else set()
        pending_colw: list[float] | None = None
        is_contract = (self.t.get("_profile") == "lawdesk-contract")

        i = 0
        while i < len(lines):
            raw = lines[i]
            s = raw.strip()
            if not s or s.startswith("@profile "):
                i += 1
                continue

            if s == "@letterhead":
                self._letterhead()
                i += 1
                continue
            if s.startswith("@runninghead "):
                self._running_head(s[13:].strip())
                i += 1
                continue

            if i == head_at:
                # 若抬头区中间夹了 @letterhead / @runninghead，先触发它们再渲染抬头块
                for k in range(head[1][0], head[1][-1] + 1):
                    ks = lines[k].strip()
                    if ks == "@letterhead":
                        self._letterhead()
                    elif ks.startswith("@runninghead "):
                        self._running_head(ks[13:].strip())
                self._emit_head(lines, head[1])
                i = head[1][-1] + 1
                continue
            if i in head_set:
                i += 1
                continue

            if s == "@cover":
                block = []
                i += 1
                while i < len(lines) and lines[i].strip() and lines[i].strip() != "---":
                    block.append(lines[i].strip())
                    i += 1
                self.cover(block)
                continue

            if s == "@toc":
                self.toc()
                i += 1
                continue

            if s.startswith("@colw "):
                try:
                    pending_colw = [float(x.strip()) for x in re.split(r"[,，\s]+", s[6:].strip()) if x.strip()]
                except ValueError:
                    pending_colw = None
                i += 1
                continue

            if s.startswith("|"):
                block = []
                while i < len(lines) and lines[i].strip().startswith("|"):
                    block.append(lines[i].strip())
                    i += 1
                md_aligns: list[str | None] = []
                rows = []
                for r in block:
                    if re.match(r"^\|[\s:\-|]+\|$", r):
                        for seg in r.strip("|").split("|"):
                            sg = seg.strip()
                            if sg.startswith(":") and sg.endswith(":"):
                                md_aligns.append("center")
                            elif sg.endswith(":"):
                                md_aligns.append("right")
                            elif sg.startswith(":"):
                                md_aligns.append("left")
                            else:
                                md_aligns.append(None)
                        continue
                    rows.append([c.strip() for c in r.strip("|").split("|")])
                self.table(rows, md_aligns=md_aligns, explicit_widths=pending_colw)
                pending_colw = None
                continue

            if s.startswith(">"):
                q_lines = []
                while i < len(lines) and lines[i].strip().startswith(">"):
                    q_lines.append(re.sub(r"^>\s?", "", lines[i].strip()))
                    i += 1
                m_co = re.match(r"^\[!(SUMMARY|RISK|NOTE|TIP|WARNING|IMPORTANT)\]\s*(.*)$", q_lines[0], re.I)
                if m_co:
                    tag = m_co.group(1).upper()
                    kind = "summary" if tag in ("SUMMARY", "TIP") else ("risk" if tag in ("RISK", "WARNING", "IMPORTANT") else "note")
                    custom_title = m_co.group(2).strip() or None
                    self.callout(kind, custom_title, q_lines[1:])
                else:
                    self.callout("quote", None, q_lines)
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
                i += 1
                continue

            if s == "@sign-party":
                sp_lines = []
                i += 1
                while i < len(lines) and lines[i].strip():
                    sp_lines.append(lines[i].strip())
                    i += 1
                self.sign_party(sp_lines)
                continue

            if s == "@pagebreak":
                self.pagebreak()
            elif s == "---":
                self.divider()
            elif s.startswith("#### "):
                self.para(s[5:], "Heading4" if "h4" in self.t else "Heading3")
            elif s.startswith("### "):
                self.para(s[4:], "Heading3")
            elif s.startswith("## "):
                self.para(s[3:], "Heading2")
            elif s.startswith("# "):
                self.title = self.title or s[2:].replace("**", "")
                self.para(s[2:], "Heading1")
            elif s.startswith("@caption "):
                self.para(s[9:].strip(), no_indent=True, bold=True, extra_ppr='<w:keepNext/><w:spacing w:before="140" w:after="60" w:line="300" w:lineRule="auto"/>')
            elif s.startswith("@note "):
                self.note_line(s[6:].strip())
            elif s.startswith("@meta "):
                meta_txt = s[6:].strip()
                if meta_txt == "此致":
                    # 法院文书“此致”严格首行缩进 2 字符并绑定下一行法院名称
                    self.para("此致", no_indent=False, extra_ppr='<w:keepNext/><w:spacing w:before="120" w:after="40" w:line="340" w:lineRule="auto"/>')
                elif re.search(r"(人民法院|仲裁委员会)$", meta_txt):
                    # 法院/仲裁委名称严格顶格无缩进
                    self.para(meta_txt, no_indent=True, extra_ppr='<w:spacing w:before="0" w:after="80" w:line="340" w:lineRule="auto"/>')
                else:
                    self.para(meta_txt, no_indent=True)
            elif s.startswith("@to "):
                self.para(s[4:], no_indent=True, bold=True)
            elif s.startswith("@center "):
                self.para(s[8:], jc="center", no_indent=True)
            elif s.startswith("@right "):
                self.para(s[7:], jc="right", no_indent=True)
            elif s.startswith("@image "):
                parts = [x.strip() for x in s[7:].split("|")]
                w_cm = float(parts[2]) if len(parts) > 2 and parts[2] else None
                self.image_block(parts[0], parts[1] if len(parts) > 1 else "", w_cm)
            elif re.match(r"^!\[([^\]]*)\]\(([^)]+)\)$", s):
                m_img = re.match(r"^!\[([^\]]*)\]\(([^)]+)\)$", s)
                self.image_block(m_img.group(2).strip(), m_img.group(1).strip())
            elif re.match(r"^(\s*)[-*]\s+(.*)$", raw):
                m_li = re.match(r"^(\s*)[-*]\s+(.*)$", raw)
                lvl = min(2, len(m_li.group(1)) // 2)
                marker = "▪" if self.t.get("_profile") == "lawdesk-client" else "•"
                self.list_item(m_li.group(2).strip(), marker=marker, level=lvl)
            elif is_contract and re.match(r"^(\d+\.\d+(?:\.\d+)?)\s+(.*)$", s):
                m_cl = re.match(r"^(\d+\.\d+(?:\.\d+)?)\s+(.*)$", s)
                lvl = 1 if m_cl.group(1).count(".") >= 2 else 0
                self.contract_clause(m_cl.group(1), m_cl.group(2), level=lvl)
            else:
                # 若紧随其后的下一个非空行是表格或 @colw，自动加 keepNext 防止“附表标题”与表格分居两页
                nxt = next((lines[k].strip() for k in range(i + 1, len(lines)) if lines[k].strip()), "")
                if nxt.startswith(("|", "@colw ")) and (len(s) <= 70 or re.match(r"^(附表|表\s*\d+|附件)", s)):
                    self.para(s, extra_ppr="<w:keepNext/>")
                else:
                    self.para(s)
            i += 1

        body = self.doc.element.body
        if len(body) > 2:
            first = body[0]
            if first.tag == qn("w:p") and not first.findall(qn("w:r")) and first.find(qn("w:pPr")) is None:
                body.remove(first)

        cp = self.doc.core_properties
        cp.author = cp.last_modified_by = self.t.get("author", "")
        cp.title = self.title
        cp.comments = cp.subject = cp.keywords = cp.category = ""
        now = dt.datetime.now()
        cp.created = cp.modified = now
        cp.revision = 1
        return self.doc


def detect_md_profile(md_text: str) -> str | None:
    for ln in md_text.splitlines()[:15]:
        m = re.match(r"^@profile\s+(client|litigation|contract)\s*$", ln.strip())
        if m:
            return m.group(1)
    return None


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("input")
    ap.add_argument("output")
    ap.add_argument("--profile", choices=["client", "litigation", "contract"], help="选择版式轨道")
    ap.add_argument("--tokens", help="显式指定令牌 JSON 路径（覆盖 --profile）")
    a = ap.parse_args()

    in_path = Path(a.input)
    md_text = in_path.read_text(encoding="utf-8")

    if a.tokens:
        tok_path = Path(a.tokens)
    else:
        prof = a.profile or detect_md_profile(md_text) or "client"
        tok_path = HERE / "tokens" / f"lawdesk-{prof}.json"

    tokens = json.loads(tok_path.read_text(encoding="utf-8"))
    doc = Renderer(tokens, base_dir=in_path.parent).render(md_text)
    doc.save(a.output)
    print(json.dumps({
        "status": "ok",
        "output": a.output,
        "profile": tokens.get("_profile", tok_path.stem),
        "tokens": tok_path.name,
    }, ensure_ascii=False))


if __name__ == "__main__":
    main()
