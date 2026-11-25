#!/usr/bin/env python3
"""材料转换：把原件转为带页码锚点的 Markdown 转换件，原件只读。

转换优先级：PDF 文本层 > Office 结构化（docx/xlsx）> OCR（本机可用引擎）> 页面图片（交由模型视觉识读）。

每个转换件首部写明溯源信息：
  <!-- source: 原件相对路径 | sha256: … | method: text-layer/pandoc/openpyxl/ocr-tesseract/visual-pending | date: … -->
正文以 `<!-- 第 N 页 -->` 分页（PDF、图片），表格文件以 `## 工作表：名称` 分节。

扫描件处理：
  - 本机有 tesseract 且含 chi_sim 语言包 → OCR，转换件标注“OCR 未经人工核对”；
  - 否则把页面渲染为 PNG 存入 `_pages/<原件名>/`，转换件中标注 `〔待视觉识读：p-001.png〕`，由模型逐页查看后写入，
    写入时逐页注明“视觉识读”。无法识别的页写“〔本页无法识读〕”，不得依据文件名或相邻页补写。
  - 本机装有 MinerU / PaddleOCR 时优先使用，结果按同一格式落盘（method 写引擎名）。

用法：
  python3 convert.py <案件根或目录> [--csv 材料清单.csv] [--only 相对路径关键字] [--dpi 150]
  输出：<案件根>/90_转换件/<原件相对路径>.md（常法：root 传事项文件夹，转换件落事项内 90_转换件）（镜像目录结构）
"""
from __future__ import annotations

import argparse
import csv
import datetime as dt
import hashlib
import json
import shutil
import subprocess
from pathlib import Path


def sha256(p: Path) -> str:
    h = hashlib.sha256()
    with open(p, "rb") as f:
        for c in iter(lambda: f.read(1 << 20), b""):
            h.update(c)
    return h.hexdigest()


def run(cmd, timeout=300):
    try:
        r = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout)
        return r.stdout
    except Exception:  # noqa: BLE001
        return ""


def has_chi_ocr() -> bool:
    return bool(shutil.which("tesseract")) and "chi_sim" in run(["tesseract", "--list-langs"])


def header(rel, digest, method):
    return f"<!-- source: {rel} | sha256: {digest} | method: {method} | date: {dt.date.today()} -->\n\n# {Path(rel).name}\n"


def pdf_pages_text(p: Path, n: int):
    pages = []
    for i in range(1, n + 1):
        pages.append(run(["pdftotext", "-f", str(i), "-l", str(i), "-layout", str(p), "-"]))
    return pages


def render_pages(p: Path, outdir: Path, dpi: int, first=None, last=None):
    outdir.mkdir(parents=True, exist_ok=True)
    cmd = ["pdftoppm", "-r", str(dpi), "-png"]
    if first:
        cmd += ["-f", str(first), "-l", str(last or first)]
    run(cmd + [str(p), str(outdir / "p")], timeout=600)
    return sorted(outdir.glob("p-*.png"))


def ocr_image(img: Path) -> str:
    return run(["tesseract", str(img), "-", "-l", "chi_sim+eng", "--psm", "6"], timeout=300)


def convert_pdf(p, rel, digest, conv_root, dpi, chi):
    m = run(["pdfinfo", str(p)])
    n = int(next((ln.split()[-1] for ln in m.splitlines() if ln.startswith("Pages:")), "1"))
    texts = pdf_pages_text(p, n)
    body, methods, pending = [], set(), []
    page_dir = conv_root / "_pages" / rel
    for i, t in enumerate(texts, 1):
        body.append(f"\n<!-- 第 {i} 页 -->\n")
        if len(t.strip()) >= 30 and t.count("\ufffd") < 5:
            body.append(t.rstrip())
            methods.add("text-layer")
            continue
        imgs = render_pages(p, page_dir, dpi, i, i)
        img = imgs[-1] if imgs else None
        if chi and img:
            body.append("〔OCR 未经人工核对〕\n" + ocr_image(img).rstrip())
            methods.add("ocr-tesseract")
        else:
            name = img.name if img else f"p-{i:03d}.png"
            body.append(f"〔待视觉识读：_pages/{rel}/{name}〕")
            pending.append(i)
            methods.add("visual-pending")
    return header(rel, digest, "+".join(sorted(methods))) + "\n".join(body) + "\n", pending, n


def convert_xlsx(p, rel, digest):
    import openpyxl
    wb = openpyxl.load_workbook(p, data_only=True)
    wf = openpyxl.load_workbook(p, data_only=False)
    out = [header(rel, digest, "openpyxl(data_only)")]
    for ws in wb.worksheets:
        fs = wf[ws.title]
        out.append(f"\n## 工作表：{ws.title}\n")
        rows = []
        for r_v, r_f in zip(ws.iter_rows(), fs.iter_rows()):
            row = []
            for cv, cf in zip(r_v, r_f):
                v = cv.value
                if v is None and isinstance(cf.value, str) and cf.value.startswith("="):
                    v = f"〔公式 {cf.value}，无缓存值〕"
                row.append("" if v is None else str(v).replace("|", "／").replace("\n", " "))
            rows.append(row)
        rows = [r for r in rows if any(c.strip() for c in r)]
        if not rows:
            out.append("（空表）")
            continue
        w = max(len(r) for r in rows)
        rows = [r + [""] * (w - len(r)) for r in rows]
        out.append("| 行 | " + " | ".join(rows[0]) + " |")
        out.append("|---|" + "---|" * w)
        for i, r in enumerate(rows[1:], 2):
            out.append(f"| {i} | " + " | ".join(r) + " |")
    out.append("\n> 公式单元格取最后一次保存时的计算值；未经 Excel 重算的文件，金额须回原表核对。")
    return "\n".join(out) + "\n"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("root")
    ap.add_argument("--csv")
    ap.add_argument("--only")
    ap.add_argument("--dpi", type=int, default=150)
    a = ap.parse_args()
    root = Path(a.root).expanduser().resolve()
    conv_name = "90_转换件"
    mj = root / "matter.json"
    if mj.exists():
        conv_name = json.loads(mj.read_text(encoding="utf-8")).get("layout", {}).get("dirs", {}).get("converted", conv_name)
    conv_root = root / conv_name
    csv_path = Path(a.csv) if a.csv else conv_root / "_清单" / "材料清单.csv"
    if not csv_path.exists():
        raise SystemExit(f"未找到材料清单：{csv_path}。先运行 inventory.py。")
    chi = has_chi_ocr()
    report = {"converted": [], "visual_pending": [], "skipped": [], "ocr_engine": "tesseract chi_sim" if chi else "无中文 OCR（扫描页转为图片待视觉识读）"}
    with open(csv_path, encoding="utf-8-sig") as f:
        rows = list(csv.DictReader(f))
    for r in rows:
        rel = r["相对路径"]
        if a.only and a.only not in rel:
            continue
        if r.get("重复于") or r.get("异常") or r.get("建议分级") == "C":
            report["skipped"].append({"file": rel, "reason": r.get("异常") or ("重复" if r.get("重复于") else "C 级")})
            continue
        p = root / rel
        ext = p.suffix.lower()
        target = conv_root / (rel + ".md")
        target.parent.mkdir(parents=True, exist_ok=True)
        digest = r.get("SHA256") or sha256(p)
        if target.exists() and digest in target.read_text(encoding="utf-8")[:300]:
            report["skipped"].append({"file": rel, "reason": "已有同哈希转换件，复用"})
            continue
        try:
            if ext == ".pdf":
                text, pending, n = convert_pdf(p, rel, digest, conv_root, a.dpi, chi)
                if pending:
                    report["visual_pending"].append({"file": rel, "pages": pending, "of": n})
            elif ext == ".docx":
                text = header(rel, digest, "pandoc") + run(["pandoc", str(p), "-t", "gfm", "--wrap=none"])
            elif ext in (".xlsx", ".xlsm"):
                text = convert_xlsx(p, rel, digest)
            elif ext in (".txt", ".md", ".csv"):
                raw = p.read_bytes()
                try:
                    body = raw.decode("utf-8")
                except UnicodeDecodeError:
                    body = raw.decode("gb18030", errors="replace")
                text = header(rel, digest, "copy") + body
            elif ext in (".jpg", ".jpeg", ".png", ".tif", ".tiff", ".bmp", ".webp"):
                if chi:
                    text = header(rel, digest, "ocr-tesseract") + "\n<!-- 第 1 页 -->\n〔OCR 未经人工核对〕\n" + ocr_image(p)
                else:
                    text = header(rel, digest, "visual-pending") + f"\n<!-- 第 1 页 -->\n〔待视觉识读：{rel}〕\n"
                    report["visual_pending"].append({"file": rel, "pages": [1], "of": 1})
            elif ext in (".doc", ".xls", ".wps", ".et", ".pptx"):
                tmp = conv_root / "_tmp"
                tmp.mkdir(exist_ok=True)
                run(["soffice", "--headless", "--convert-to", "pdf", "--outdir", str(tmp), str(p)], timeout=300)
                pdf = tmp / (p.stem + ".pdf")
                if not pdf.exists():
                    report["skipped"].append({"file": rel, "reason": "格式转换失败"})
                    continue
                text, pending, n = convert_pdf(pdf, rel, digest, conv_root, a.dpi, chi)
                text = text.replace("method: ", "method: soffice→", 1)
            else:
                report["skipped"].append({"file": rel, "reason": f"不支持的类型 {ext}（音视频需转写）"})
                continue
        except Exception as e:  # noqa: BLE001
            report["skipped"].append({"file": rel, "reason": f"转换出错：{e}"})
            continue
        target.write_text(text, encoding="utf-8")
        report["converted"].append(str(target.relative_to(root)))
    (conv_root / "_清单" / "转换报告.json").write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({"converted": len(report["converted"]), "visual_pending_files": len(report["visual_pending"]),
                      "skipped": len(report["skipped"]), "ocr_engine": report["ocr_engine"]}, ensure_ascii=False))


if __name__ == "__main__":
    main()
