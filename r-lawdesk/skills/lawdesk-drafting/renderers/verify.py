#!/usr/bin/env python3
"""Judge 阶段的机械检查 v2.0（支持三轨版式审计：lawdesk-client / lawdesk-litigation / lawdesk-contract）。

检查项：
  1. 残留占位符 [..] / 【..】 / [待确认] 等
  2. 内部编号泄漏（FACT- / ISS- / TASK- / RA- / AA- / DR- / PR- / REV-）
  3. 页脚内容：只允许页码及“第/页/共”等前后缀（--footer-rule pages-only）
  4. 字体：Normal 与各级标题的 eastAsia 字体是否与令牌一致
  5. 高风险表达与作业自证腔：复用 references/forbidden-expressions.md
  6. 渲染：转 PDF 并导出高清 PNG（140 DPI），供目视核对（--render N / --render-all）
  7. 版式规范逐项审计（--spec lawdesk-client|lawdesk-litigation|lawdesk-contract|lawdesk-standard）：
     按对应令牌核对双字体槽、字号、色彩、亲密性段距、中文微排版、表格防断行与表头、落款防孤页等

用法：
  python3 verify.py output.docx [--spec lawdesk-client|lawdesk-litigation|lawdesk-contract] [--footer-rule pages-only|any] [--render 3]
"""
from __future__ import annotations

import argparse
import json
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

from docx import Document
from docx.oxml.ns import qn

HERE = Path(__file__).resolve().parent
FORBIDDEN = HERE.parent / "references" / "forbidden-expressions.md"
INTERNAL = re.compile(r"\b(FACT|ISS|TASK|RA|AA|DR|FN|PR|REV|DL)-\d{3,}\b")
PH = re.compile(r"(\[[^\]\n]{1,30}\]|【[^】\n]{0,30}】|待确认|待补充|to be (filled|calculated|verified))")


def all_text(doc):
    out = [p.text for p in doc.paragraphs]
    for t in doc.tables:
        for r in t.rows:
            out += [c.text for c in r.cells]
    return out


def forbidden_terms():
    if not FORBIDDEN.exists():
        return []
    scripts_dir = str(HERE.parent / "scripts")
    if scripts_dir not in sys.path:
        sys.path.insert(0, scripts_dir)
    try:
        import style_guard as sg  # type: ignore
        return sg.load_forbidden(FORBIDDEN)
    except Exception:
        return []


def spec_audit(path, tokens):
    """逐项核对三轨版式规范；返回 [(项目, 期望, 实际, 通过)]。"""
    import zipfile
    z = zipfile.ZipFile(path)
    st = z.read("word/styles.xml").decode("utf-8")
    doc = z.read("word/document.xml").decode("utf-8")
    settings = z.read("word/settings.xml").decode("utf-8")
    footers = "".join(z.read(n).decode("utf-8") for n in z.namelist() if n.startswith("word/footer"))
    rows = []

    def style(sid):
        m = re.search(r'<w:style [^>]*w:styleId="' + sid + r'".*?</w:style>', st, re.S)
        return m.group(0) if m else ""

    def attr(xml, tag, name):
        m = re.search(r"<w:" + tag + r"\b([^>]*)/?>", xml)
        if not m:
            return None
        a = re.search(r'w:' + name + r'="([^"]*)"', m.group(1))
        return a.group(1) if a else ""

    def check(item, exp, act):
        rows.append((item, str(exp), str(act), str(exp) == str(act)))

    f = tokens["font"]
    dd = re.search(r"<w:docDefaults>.*?</w:docDefaults>", st, re.S).group(0)
    check("docDefaults rFonts ascii", f["ascii"], attr(dd, "rFonts", "ascii"))
    check("docDefaults rFonts eastAsia", f["eastAsia"], attr(dd, "rFonts", "eastAsia"))
    check("docDefaults 无主题字体", "否", "是" if "Theme" in re.search(r"<w:rFonts[^>]*>", dd).group(0) else "否")
    check("docDefaults 东亚语言", tokens["lang"]["eastAsia"], attr(dd, "lang", "eastAsia"))

    specs = {"Normal": tokens["normal"], "Heading1": tokens["h1"], "Heading2": tokens["h2"], "Heading3": tokens["h3"]}
    if "h4" in tokens:
        specs["Heading4"] = tokens["h4"]

    for sid, s in specs.items():
        x = style(sid)
        if not x:
            check(f"{sid} 样式存在", "是", "否")
            continue
        use_hf = s.get("use_heading_font", False)
        exp_asc = f.get("heading_ascii", f["ascii"]) if use_hf else f["ascii"]
        exp_ea = f.get("heading_eastAsia", f["eastAsia"]) if use_hf else f["eastAsia"]
        check(f"{sid} rFonts ascii", exp_asc, attr(x, "rFonts", "ascii"))
        check(f"{sid} rFonts eastAsia", exp_ea, attr(x, "rFonts", "eastAsia"))
        check(f"{sid} 主题字体覆盖", "否", "是" if re.search(r"<w:rFonts[^>]*Theme", x) else "否")
        check(f"{sid} 字号 sz", s["sz"], attr(x, "sz", "val"))
        check(f"{sid} 字号 szCs", s["sz"], attr(x, "szCs", "val"))
        bold = bool(re.search(r"<w:b/>|<w:b w:val=\"(1|true|on)\"/>", x))
        check(f"{sid} 加粗", s.get("bold", False), bold)
        if s.get("color"):
            check(f"{sid} 色彩", s["color"], attr(x, "color", "val"))
        for k, v in s["spacing"].items():
            check(f"{sid} spacing {k}", v, attr(x, "spacing", k))
        if "ind" in s:
            for k, v in s["ind"].items():
                check(f"{sid} ind {k}", v, attr(x, "ind", k))
        if sid.startswith("Heading"):
            check(f"{sid} keepNext+keepLines", "是", "是" if "<w:keepNext/>" in x and "<w:keepLines/>" in x else "否")
            check(f"{sid} 大纲级别", s["outline"], attr(x, "outlineLvl", "val"))
        if sid == "Normal":
            for flag in s.get("off", []):
                check(f"Normal {flag}=0", "0", attr(x, flag, "val"))
            if s.get("micro_typography"):
                check("Normal 中文微排版（避头尾+中西文间距）", "是",
                      "是" if all(t in x for t in ("<w:kinsoku/>", "<w:overflowPunct/>", "<w:autoSpaceDE/>", "<w:autoSpaceDN/>")) else "否")
            check("Normal 语言 eastAsia", tokens["lang"]["eastAsia"], attr(x, "lang", "eastAsia"))

    pg = tokens["page"]
    sect = re.findall(r"<w:sectPr.*?</w:sectPr>", doc, re.S)[-1]
    check("页面 w", pg["w"], attr(sect, "pgSz", "w"))
    check("页面 h", pg["h"], attr(sect, "pgSz", "h"))
    for k in ("top", "bottom", "left", "right", "header", "footer"):
        check(f"页边距 {k}", pg[k], attr(sect, "pgMar", k))
    check("网格 linePitch", pg["linePitch"], attr(sect, "docGrid", "linePitch"))

    ftext = re.sub(r"<w:instrText[^>]*>.*?</w:instrText>", "", footers)
    ftext = "".join(re.findall(r"<w:t[^>]*>([^<]*)</w:t>", ftext))
    check("页脚含 PAGE 域", "是", "是" if re.search(r"<w:instrText[^>]*>\s*PAGE\s*<", footers) else "否")
    check("页脚含 NUMPAGES 域", "是", "是" if "NUMPAGES" in footers else "否")
    check("页脚文字仅“第 X 页 共 Y 页”", "是", "是" if not re.sub(r"[第页共\s\d]", "", ftext) else f"否（{ftext}）")
    check("页脚字号", tokens["footer"]["sz"], (re.search(r'<w:sz w:val="(\d+)"', footers) or [None, None])[1])

    check("非兼容模式（compatibilityMode=15）", "15", (re.search(r'compatibilityMode"[^>]*w:val="(\d+)"', settings) or [None, None])[1])
    check("中文标点压缩（compressPunctuation）", "compressPunctuation", attr(settings, "characterSpacingControl", "val"))

    # 页眉零缩进硬审计（绝不允许继承 Normal 的 firstLineChars="200"）
    hdr_style = style("Header")
    if hdr_style:
        check("Header 样式首行缩进归零", "0", attr(hdr_style, "ind", "firstLineChars"))
    headers_xml = "".join(z.read(n).decode("utf-8") for n in z.namelist() if n.startswith("word/header"))
    if headers_xml:
        bad_hdr = re.findall(r'w:firstLineChars="(?!0")[^"]+"', headers_xml)
        check("页眉段落零缩进", "是", "是" if not bad_hdr else f"否（{len(bad_hdr)}处缩进）")

    tb = tokens["table"]
    # 定位真实数据表（带 tblHeader 的表格，避开 Callout / 元数据卡 / 无框签章表）
    data_tbls = [m.group(0) for m in re.finditer(r"<w:tbl\b.*?</w:tbl>", doc, re.S) if "<w:tblHeader/>" in m.group(0)]
    if data_tbls:
        x = data_tbls[0]
        check("数据表宽度", tb["width"], attr(x, "tblW", "w"))
        check("数据表居中", "center", attr(x, "jc", "val"))
        check("数据表表头底色", tb["header_fill"], attr(x, "shd", "fill"))
        check("数据表表头跨页重复", "是", "是" if "<w:tblHeader/>" in x else "否")
        check("数据表防跨页断行 cantSplit", "是", "是" if "<w:cantSplit/>" in x else "否")
        if tb.get("style") == "borderless_vi":
            check("商业无竖线极简表（insideV=none）", "none", attr(x, "insideV", "val"))

    # 剔除表格内的右对齐段落（金额/数字列），只检查正文末尾右对齐落款段
    doc_no_tbl = re.sub(r"<w:tbl\b.*?</w:tbl>", "", doc, flags=re.S)
    sig_ps = re.findall(r"<w:p\b[^>]*>(?:(?!</w:p>).)*?<w:jc w:val=\"right\"/>(?:(?!</w:p>).)*?</w:p>", doc_no_tbl, re.S)
    if len(sig_ps) >= 2:
        tail = sig_ps[-3:] if len(sig_ps) >= 3 else sig_ps
        blk = "".join(tail)
        nkl = blk.count("<w:keepLines/>")
        nkn = blk.count("<w:keepNext/>")
        check("落款防孤页 keepLines", "是", "是" if nkl >= len(tail) else f"否（仅{nkl}/{len(tail)}行）")
        check("落款防拆页 keepNext 链", "是", "是" if nkn >= len(tail) - 1 else f"否（仅{nkn}/{len(tail)-1}处）")

    return rows


def _prepare_temp_outdir(stem: str) -> Path:
    import time
    base = Path(tempfile.gettempdir()) / "lawdesk-verify"
    base.mkdir(parents=True, exist_ok=True)
    cutoff = time.time() - 86400
    for child in base.iterdir():
        try:
            if child.is_dir() and child.stat().st_mtime < cutoff:
                shutil.rmtree(child, ignore_errors=True)
        except OSError:
            pass
    safe = re.sub(r'[\\/:*?"<>|\s]+', "_", stem)[:32] or "doc"
    return Path(tempfile.mkdtemp(prefix=f"{safe}-", dir=str(base)))


def _pick_page_indices(total: int, limit: int) -> list[int]:
    if limit <= 0 or total <= limit:
        return list(range(total))
    if limit == 1:
        return [0]
    idxs = list(range(limit - 1)) + [total - 1]
    return sorted(set(idxs))


def _find_soffice():
    for name in ("soffice", "libreoffice"):
        if shutil.which(name):
            return shutil.which(name)
    for p in (
        r"C:\Program Files\LibreOffice\program\soffice.exe",
        r"C:\Program Files (x86)\LibreOffice\program\soffice.exe",
        "/Applications/LibreOffice.app/Contents/MacOS/soffice",
        "/usr/bin/soffice", "/usr/local/bin/soffice", "/snap/bin/libreoffice",
    ):
        if Path(p).exists():
            return p
    return None


def _pdf_to_png(pdf: Path, outdir: Path, pages: int, render_all: bool = False) -> tuple[list[str], int]:
    out: list[str] = []
    fitz = None
    try:
        import pymupdf as fitz  # type: ignore
    except ImportError:
        try:
            import fitz  # type: ignore
        except ImportError:
            fitz = None

    if fitz is not None:
        try:
            doc = fitz.open(str(pdf))
            total = doc.page_count
            idxs = list(range(total)) if render_all else _pick_page_indices(total, pages)
            for n in idxs:
                pix = doc.load_page(n).get_pixmap(dpi=140)
                f = outdir / f"page-{n + 1:02d}.png"
                pix.save(str(f))
                out.append(str(f))
            doc.close()
            return out, total
        except Exception as exc:
            print(f"PyMuPDF 转图失败：{exc}", file=sys.stderr)

    if shutil.which("pdftoppm"):
        cmd = ["pdftoppm", "-r", "140", "-png"]
        if not render_all:
            cmd += ["-f", "1", "-l", str(pages)]
        cmd += [str(pdf), str(outdir / "page")]
        subprocess.run(cmd, capture_output=True, timeout=120)
        out = sorted(str(p) for p in outdir.glob("page*.png"))
        return out, len(out)
    return [], 0


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("docx")
    ap.add_argument("--expect-eastasia")
    ap.add_argument("--footer-rule", default="pages-only", choices=["pages-only", "any"])
    ap.add_argument("--render", type=int, default=0, help="抽页渲染至系统临时目录 %%TEMP%%/lawdesk-verify/（自动含首页与末页）")
    ap.add_argument("--render-all", action="store_true", help="渲染全部页面至系统临时目录 %%TEMP%%/lawdesk-verify/")
    ap.add_argument("--spec", choices=["lawdesk-client", "lawdesk-litigation", "lawdesk-contract", "lawdesk-standard"])
    ap.add_argument("--spec-table", help="把逐项审计表写入该 Markdown 文件")
    a = ap.parse_args()
    doc = Document(a.docx)
    texts = all_text(doc)
    body = "\n".join(texts)
    report = {"file": a.docx, "errors": [], "warnings": [], "notes": []}

    ph = sorted(set(m.group(0) for m in PH.finditer(body)))
    if ph:
        report["warnings"].append({"unfilled_placeholders": ph})
    sq = body.count('"') + body.count("'")
    if sq:
        report["warnings"].append({"straight_quotes": sq,
                                   "hint": "应使用中文全角引号“”‘’（嵌套外双内单）；逐处核对后替换"})
    ids = sorted(set(m.group(0) for m in INTERNAL.finditer(body)))
    if ids:
        report["errors"].append({"internal_ids_in_document": ids})

    if a.footer_rule == "pages-only":
        for i, s in enumerate(doc.sections):
            for part in (s.footer, s.first_page_footer, s.even_page_footer):
                if part.is_linked_to_previous and i > 0:
                    continue
                txt = "".join(p.text for p in part.paragraphs)
                rest = re.sub(r"[第页共\s\d/\-—－]", "", txt)
                if rest:
                    report["errors"].append({"footer_has_extra_text": txt.strip()[:60]})

    if a.expect_eastasia:
        for name in ("Normal", "Heading 1", "Heading 2", "Heading 3"):
            try:
                st = doc.styles[name]
            except KeyError:
                continue
            rpr = st.element.rPr
            rf = rpr.find(qn("w:rFonts")) if rpr is not None else None
            ea = rf.get(qn("w:eastAsia")) if rf is not None else None
            theme = rf is not None and any(rf.get(qn(k)) for k in ("w:eastAsiaTheme", "w:asciiTheme"))
            if ea != a.expect_eastasia or theme:
                report["errors"].append({"font": name, "eastAsia": ea, "theme_override": theme})

    hits = {}
    process_leaks = {}
    for term, mode, section in forbidden_terms():
        c = len(re.findall(term, body)) if mode == "regex" else body.count(term)
        if c:
            disp = re.sub(r"\\\[\^.*?\\\]\{0,12\}", "…", term) if mode == "regex" else term
            if "作业自证" in section:
                process_leaks[disp] = c
            else:
                hits[disp] = c
    if process_leaks:
        report["warnings"].append({
            "ai_process_leak": process_leaks,
            "hint": "对外正文不得残留内部核验口令，请按 style/03-去AI味守则.md《内转外话术转换表》改写",
        })
    if hits:
        report["notes"].append({"high_risk_expressions": hits,
                                "hint": "逐处判断：空泛、黑话或标签化表述请改写；完整文风与去 AI 味检查请运行 scripts/style_guard.py"})

    if a.render or a.render_all:
        outdir = _prepare_temp_outdir(Path(a.docx).stem)
        soffice = _find_soffice()
        if soffice:
            lo_prof = (outdir / "lo_profile").resolve().as_uri()
            subprocess.run(
                [soffice, f"-env:UserInstallation={lo_prof}", "--headless", "--convert-to", "pdf", "--outdir", str(outdir), a.docx],
                capture_output=True, timeout=180,
            )
        pdf = next(outdir.glob("*.pdf"), None)
        if pdf:
            imgs, total_pages = _pdf_to_png(pdf, outdir, a.render or 3, render_all=bool(a.render_all))
            if imgs:
                report["render"] = {
                    "temp_dir": str(outdir),
                    "pdf": str(pdf),
                    "total_pages": total_pages,
                    "pages": imgs,
                    "cleanup_hint": "渲染预览位于系统临时目录（24 小时自动清理），勿复制到案件同步目录",
                }
            else:
                report["render"] = {"temp_dir": str(outdir), "pdf": str(pdf), "total_pages": total_pages, "pages": []}
                report["warnings"].append("PDF 已生成但无法转 PNG：装 poppler（pdftoppm）或 PyMuPDF 后可出图")
        else:
            report["warnings"].append("PDF 渲染失败：" + ("未找到 soffice" if not soffice else "soffice 在 180 秒内未产出 PDF"))

    if a.spec:
        spec_name = "lawdesk-client" if a.spec == "lawdesk-standard" else a.spec
        tok = json.loads((HERE / "tokens" / f"{spec_name}.json").read_text(encoding="utf-8"))
        rows = spec_audit(a.docx, tok)
        fails = [r for r in rows if not r[3]]
        report["spec_audit"] = {
            "profile": spec_name,
            "items": len(rows),
            "failed": len(fails),
            "failures": [{"项目": r[0], "期望": r[1], "实际": r[2]} for r in fails],
        }
        if fails:
            report["errors"].append({"spec_audit_failed": len(fails)})
        if a.spec_table:
            lines = ["| 项目 | 期望 | 实际 | 结果 |", "|---|---|---|---|"] + [
                f"| {r[0]} | {r[1]} | {r[2]} | {'✓' if r[3] else '✗'} |" for r in rows
            ]
            Path(a.spec_table).write_text("\n".join(lines) + "\n", encoding="utf-8")

    report["status"] = "fail" if report["errors"] else "pass"
    print(json.dumps(report, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
