#!/usr/bin/env python3
"""Judge 阶段的机械检查（不替代人工/模型审查）。

检查项：
  1. 残留占位符 [..] / 【..】 / [待确认] 等
  2. 内部编号泄漏（FACT- / ISS- / TASK- / RA- / AA- / DR- / PR- / REV-）
  3. 页脚内容：只允许页码及“第/页/共”等前后缀（--footer-rule pages-only）
  4. 字体：Normal 与各级标题的 eastAsia 字体是否与令牌一致（--expect-eastasia 楷体）
  5. 高风险表达：references/forbidden-expressions.md 中列出的词语出现位置（提示，不自动删）
  6. 渲染：转 PDF 并导出前 N 页 PNG，供目视核对（--render N）
  7. 版式规范逐项审计（--spec lawdesk-standard）：按 tokens/lawdesk-standard.json 逐项核对 docDefaults、Normal、
     Heading 1–3、页面与网格、页脚、兼容模式、语言、分隔线、表格，输出逐项“通过/不符”表

用法：python3 verify.py output.docx [--spec lawdesk-standard] [--expect-eastasia 楷体] [--footer-rule pages-only|any] [--render 3]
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
    """复用 scripts/style_guard.py 的唯一词表解析器，消除双套解析不一致。"""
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
    """逐项核对版式规范；返回 [(项目, 期望, 实际, 通过)]。"""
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
    for k in ("ascii", "hAnsi", "eastAsia", "cs"):
        check(f"docDefaults rFonts {k}", f["ascii"], attr(dd, "rFonts", k))
    check("docDefaults 无主题字体", "否", "是" if "Theme" in re.search(r"<w:rFonts[^>]*>", dd).group(0) else "否")
    check("docDefaults 东亚语言", tokens["lang"]["eastAsia"], attr(dd, "lang", "eastAsia"))
    specs = {"Normal": tokens["normal"], "Heading1": tokens["h1"], "Heading2": tokens["h2"], "Heading3": tokens["h3"]}
    for sid, s in specs.items():
        x = style(sid)
        if not x:
            check(f"{sid} 样式存在", "是", "否")
            continue
        for k in ("ascii", "hAnsi", "eastAsia", "cs"):
            check(f"{sid} rFonts {k}", f["eastAsia"] if k == "eastAsia" else f["ascii"], attr(x, "rFonts", k))
        check(f"{sid} 主题字体覆盖", "否", "是" if re.search(r"<w:rFonts[^>]*Theme", x) else "否")
        check(f"{sid} 字号 sz", s["sz"], attr(x, "sz", "val"))
        check(f"{sid} 字号 szCs", s["sz"], attr(x, "szCs", "val"))
        bold = bool(re.search(r"<w:b/>|<w:b w:val=\"(1|true|on)\"/>", x))
        check(f"{sid} 加粗", s.get("bold", False), bold)
        if s.get("kern"):
            check(f"{sid} kern", s["kern"], attr(x, "kern", "val"))
        for k, v in s["spacing"].items():
            check(f"{sid} spacing {k}", v, attr(x, "spacing", k))
        if "ind" in s:
            for k, v in s["ind"].items():
                check(f"{sid} ind {k}", v, attr(x, "ind", k))
        elif sid != "Normal":
            check(f"{sid} 继承 Normal 首行缩进（样式不另设 ind）", "是", "否" if "<w:ind" in x else "是")
        jc = s.get("jc", "（继承 both）")
        check(f"{sid} 对齐", jc, attr(x, "jc", "val") or "（继承 both）")
        if sid.startswith("Heading"):
            check(f"{sid} keepNext+keepLines", "是", "是" if "<w:keepNext/>" in x and "<w:keepLines/>" in x else "否")
            check(f"{sid} 大纲级别", s["outline"], attr(x, "outlineLvl", "val"))
            check(f"{sid} 无颜色", "是", "否" if "<w:color" in x else "是")
        if sid == "Normal":
            for flag in s["off"]:
                check(f"Normal {flag}=0", "0", attr(x, flag, "val"))
            check("Normal 语言 eastAsia", tokens["lang"]["eastAsia"], attr(x, "lang", "eastAsia"))
    pg = tokens["page"]
    sect = re.findall(r"<w:sectPr.*?</w:sectPr>", doc, re.S)[-1]
    for k, key in (("w", "w"), ("h", "h")):
        check(f"页面 {k}", pg[key], attr(sect, "pgSz", k))
    for k in ("top", "bottom", "left", "right", "header", "footer"):
        check(f"页边距 {k}", pg[k], attr(sect, "pgMar", k))
    check("网格 linePitch", pg["linePitch"], attr(sect, "docGrid", "linePitch"))
    check("网格 charSpace", pg["charSpace"], attr(sect, "docGrid", "charSpace") or "0")
    ftext = re.sub(r"<w:instrText[^>]*>.*?</w:instrText>", "", footers)
    ftext = "".join(re.findall(r"<w:t[^>]*>([^<]*)</w:t>", ftext))
    check("页脚含 PAGE 域", "是", "是" if re.search(r"<w:instrText[^>]*>\s*PAGE\s*<", footers) else "否")
    check("页脚含 NUMPAGES 域", "是", "是" if "NUMPAGES" in footers else "否")
    check("页脚文字仅“第 X 页 共 Y 页”", "是", "是" if not re.sub(r"[第页共\s\d]", "", ftext) else f"否（{ftext}）")
    check("页脚字号", tokens["footer"]["sz"], (re.search(r'<w:sz w:val="(\d+)"', footers) or [None, None])[1])
    check("非兼容模式（compatibilityMode=15）", "15", (re.search(r'compatibilityMode"[^>]*w:val="(\d+)"', settings) or [None, None])[1])
    for m in re.finditer(r"<w:p>(?:(?!</w:p>).)*?<w:pBdr>.*?</w:p>", doc, re.S):
        d = tokens["divider"]
        x = m.group(0)
        check("分隔线 下边框 sz", d["sz"], attr(x, "bottom", "sz"))
        check("分隔线 段前", d["before"], attr(x, "spacing", "before"))
        check("分隔线 段后", d["after"], attr(x, "spacing", "after"))
        check("分隔线 beforeLines 已清零", "0", attr(x, "spacing", "beforeLines"))
        break
    tb = tokens["table"]
    for m in re.finditer(r"<w:tbl>.*?</w:tbl>", doc, re.S):
        x = m.group(0)
        check("表格宽度", tb["width"], attr(x, "tblW", "w"))
        check("表格居中", "center", attr(x, "jc", "val"))
        check("表格 autofit", "autofit", attr(x, "tblLayout", "type"))
        check("表头底色", tb["header_fill"], attr(x, "shd", "fill"))
        check("表头跨页重复", "是", "是" if "<w:tblHeader/>" in x else "否")
        check("单元格上下边距", tb["cell_tb"], attr(re.search(r"<w:tblCellMar>.*?</w:tblCellMar>", x, re.S).group(0), "top", "w"))
        check("单元格左右边距", tb["cell_lr"], attr(re.search(r"<w:tblCellMar>.*?</w:tblCellMar>", x, re.S).group(0), "left", "w"))
        break
    sig_ps = re.findall(r"<w:p>(?:(?!</w:p>).)*?<w:jc w:val=\"right\"/>(?:(?!</w:p>).)*?</w:p>", doc, re.S)
    if sig_ps:
        blk = "".join(sig_ps[-3:])
        nkl = blk.count("<w:keepLines/>")
        nkn = blk.count("<w:keepNext/>")
        check("落款防孤页 keepLines", "是", "是" if nkl >= 3 else f"否（仅{nkl}行）")
        check("落款防拆页 keepNext 链", "是", "是" if nkn >= 2 else f"否（仅{nkn}处）")
    return rows


def _prepare_temp_outdir(stem: str) -> Path:
    """统一放系统临时目录 %TEMP%/lawdesk-verify/，并顺手清理超过 24 小时的旧预览目录，绝不污染案件同步目录。"""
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
    """智能抽页（0-based）：总页数 <= limit 全渲；否则必含首页、次页与末页，避免 Agent 自建 render_v*/ 目录。"""
    if limit <= 0 or total <= limit:
        return list(range(total))
    if limit == 1:
        return [0]
    idxs = list(range(limit - 1)) + [total - 1]
    return sorted(set(idxs))


def _find_soffice():
    """定位 LibreOffice。Windows 上装了也不会在 PATH 里，故按常见安装路径兜底。"""
    for name in ("soffice", "libreoffice"):
        if shutil.which(name):
            return shutil.which(name)
    for p in (r"C:\Program Files\LibreOffice\program\soffice.exe",
              r"C:\Program Files (x86)\LibreOffice\program\soffice.exe",
              "/Applications/LibreOffice.app/Contents/MacOS/soffice",
              "/usr/bin/soffice", "/usr/local/bin/soffice", "/snap/bin/libreoffice"):
        if Path(p).exists():
            return p
    return None


def _pdf_to_png(pdf: Path, outdir: Path, pages: int, render_all: bool = False) -> tuple[list[str], int]:
    """PDF 转 PNG（优先 PyMuPDF 支持精准抽首页+末页，回退 pdftoppm）。返回 (图片路径列表, 总页数)。"""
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
                pix = doc.load_page(n).get_pixmap(dpi=90)
                f = outdir / f"page-{n + 1:02d}.png"
                pix.save(str(f))
                out.append(str(f))
            doc.close()
            return out, total
        except Exception as exc:                              # noqa: BLE001
            print(f"PyMuPDF 转图失败：{exc}", file=sys.stderr)

    if shutil.which("pdftoppm"):
        cmd = ["pdftoppm", "-r", "90", "-png"]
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
    ap.add_argument("--spec", choices=["lawdesk-standard"])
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
            subprocess.run([soffice, "--headless", "--convert-to", "pdf", "--outdir", str(outdir), a.docx],
                           capture_output=True, timeout=180)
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
                report["notes"].append("LibreOffice 无楷体等中文字体时会回退显示；字体以 XML 检查结果为准。"
                                       "目录与页码域在 Word 打开后更新。")
            else:
                report["render"] = {"temp_dir": str(outdir), "pdf": str(pdf), "total_pages": total_pages, "pages": []}
                report["warnings"].append("PDF 已生成但无法转 PNG：装 poppler（pdftoppm）或 PyMuPDF 后可出图")
        else:
            report["warnings"].append("PDF 渲染失败：" + ("未找到 soffice" if not soffice
                                     else "soffice 在 180 秒内未产出 PDF"))
            report["notes"].append("LibreOffice 常见安装路径：C:\\Program Files\\LibreOffice\\program\\soffice.exe")
    if a.spec:
        tok = json.loads((HERE / "tokens" / f"{a.spec}.json").read_text(encoding="utf-8"))
        rows = spec_audit(a.docx, tok)
        fails = [r for r in rows if not r[3]]
        report["spec_audit"] = {"items": len(rows), "failed": len(fails),
                                "failures": [{"项目": r[0], "期望": r[1], "实际": r[2]} for r in fails]}
        if fails:
            report["errors"].append({"spec_audit_failed": len(fails)})
        if a.spec_table:
            lines = ["| 项目 | 期望 | 实际 | 结果 |", "|---|---|---|---|"] + [f"| {r[0]} | {r[1]} | {r[2]} | {'✓' if r[3] else '✗'} |" for r in rows]
            Path(a.spec_table).write_text("\n".join(lines) + "\n", encoding="utf-8")
    report["status"] = "fail" if report["errors"] else "pass"
    print(json.dumps(report, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
