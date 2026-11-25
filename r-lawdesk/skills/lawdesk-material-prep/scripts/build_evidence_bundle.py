#!/usr/bin/env python3
"""build_evidence_bundle.py —— 证据册（证据材料汇总 PDF）组装与维护。

源自 2026-10 某产品责任纠纷案实践（材料按序整合、表格重排、视频抽帧、
空白扫描页剔除、用户调整版插页改号）。四个子命令：

  build   <manifest.json> <out.pdf>          按清单从零组装证据册
  insert  <bundle.pdf> <manifest.json> <插入位置页码> <out.pdf>
                                             在既有证据册第 N 页之前插入材料，
                                             并把后续页的文本层"第N页"标签顺延改号
  strip   <bundle.pdf> <out.pdf>             删除各页与其页位一致的"第N页"标签
                                             （只删文本、不动图像；正文交叉引用不动）
  check   <bundle.pdf>                       校验"第N页"标签与实际页位是否一致

页码纪律：默认不给证据册加页码——页码由用户用 WPS 等工具自行添加（能按页面
视觉方向贴底放置、避开内容）。page_labels 仅在用户明确要求时使用；strip 用于
收回他人/历史版本加错的页码。

manifest 结构（items 顺序即册内顺序）：
{
  "items": [
    {"type": "pdf",    "src": "x.pdf", "skip_blank": true},
    {"type": "image",  "src": "x.jpg", "landscape": false},
    {"type": "frames", "video": "x.mp4", "count": 4, "landscape": false},
    {"type": "table",  "src": "x.xlsx", "title": "派工单查询表",
     "columns": [["表头","原列名",宽度], ...],       # 省略则取全部非空列等宽
     "short_names": {"全称": "简称"}}
  ],
  "options": {
    "page_labels": {"enabled": false, "skip_first": 0},  # 每页页脚"第N页"
    "meta": {"title": "证据材料汇总"}
  }
}

依赖：pymupdf、openpyxl；frames 类型另需 ffmpeg 在 PATH。
"""
from __future__ import annotations

import io
import json
import os
import re
import subprocess
import sys
import tempfile
from pathlib import Path

sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding="utf-8")

import pymupdf

F = "china-s"  # pymupdf 内置简体中文字体
A4V = (595, 842)
A4H = (842, 595)
MARGIN = 48


# ---------------------------------------------------------------- 基础工具
def wrap(text: str, size: float, width: float) -> list[str]:
    lines, cur = [], ""
    for ch in str(text):
        if pymupdf.get_text_length(cur + ch, fontname=F, fontsize=size) > width:
            lines.append(cur)
            cur = ch
        else:
            cur += ch
    if cur:
        lines.append(cur)
    return lines or [""]


def is_blank_scan(page) -> bool:
    """无文本层且渲染均值接近全白的扫描页。"""
    if page.get_text().strip():
        return False
    pm = page.get_pixmap(dpi=40)
    return sum(pm.samples) / len(pm.samples) > 252


def extract_frames(video: str, count: int, outdir: Path) -> list[Path]:
    outdir.mkdir(parents=True, exist_ok=True)
    probe = subprocess.run(
        ["ffprobe", "-v", "error", "-show_entries", "format=duration",
         "-of", "default=nw=1:nk=1", video],
        capture_output=True, text=True, check=True)
    dur = float(probe.stdout.strip())
    points = [round(dur * f, 1) for f in [i / (count + 1) for i in range(1, count + 1)]]
    paths = []
    for i, t in enumerate(points, 1):
        dest = outdir / f"frame_{Path(video).stem}_{i}.jpg"
        subprocess.run(["ffmpeg", "-y", "-v", "error", "-ss", str(t), "-i", video,
                        "-frames:v", "1", "-q:v", "2", str(dest)], check=True)
        paths.append(dest)
    return paths


# ---------------------------------------------------------------- 组件页
def add_image(doc, src: str, landscape=False):
    pw, ph = A4H if landscape else A4V
    page = doc.new_page(width=pw, height=ph)
    pm = pymupdf.Pixmap(str(src))
    scale = min((pw - 2 * MARGIN) / pm.width, (ph - 2 * MARGIN) / pm.height)
    w, h = pm.width * scale, pm.height * scale
    page.insert_image(pymupdf.Rect((pw - w) / 2, (ph - h) / 2,
                                   (pw + w) / 2, (ph + h) / 2),
                      filename=str(src))


def add_frames(doc, video: str, count: int, tmpdir: Path, landscape=False):
    pw, ph = A4H if landscape else A4V
    page = doc.new_page(width=pw, height=ph)
    frames = extract_frames(video, count, tmpdir)
    cw, ch = (pw - 2 * MARGIN - 16) / 2, (ph - 2 * MARGIN - 16) / 2
    for k, fp in enumerate(frames[:count]):
        r, c = divmod(k, 2)
        pm = pymupdf.Pixmap(str(fp))
        scale = min(cw / pm.width, ch / pm.height)
        w, h = pm.width * scale, pm.height * scale
        x0 = MARGIN + c * (cw + 16) + (cw - w) / 2
        y0 = MARGIN + r * (ch + 16) + (ch - h) / 2
        page.insert_image(pymupdf.Rect(x0, y0, x0 + w, y0 + h), filename=str(fp))


def add_table(doc, src: str, title: str, columns, short_names, landscape=True):
    import openpyxl
    ws = openpyxl.load_workbook(src, data_only=True).active
    rows = list(ws.iter_rows(values_only=True))
    header = rows[0]
    idx = {h: i for i, h in enumerate(header)}
    if not columns:
        keys = [h for h in header if h is not None]
        width = (A4H[0] - 56) / len(keys)
        columns = [[str(h), str(h), width] for h in keys]
    data = []
    for r in rows[1:]:
        if not any(r):
            continue
        cells = []
        for label, key, w in columns:
            v = r[idx[key]]
            s = "" if v is None else str(v).strip()
            if key in short_names:
                s = short_names[key].get(s, s)
            cells.append(s)
        data.append(cells)

    pw, ph = A4H if landscape else A4V
    x0, y_top, y_bot, fs, lh, pad = 28, 40, ph - 30, 7, 9.2, 2.4
    page = doc.new_page(width=pw, height=ph)
    if title:
        page.insert_text((x0, 28), title, fontname=F, fontsize=11)

    def draw_header(p, y):
        x = x0
        for label, _, w in columns:
            p.draw_rect(pymupdf.Rect(x, y, x + w, y + 14), color=0.2, fill=0.92)
            p.insert_text((x + 3, y + 10), label, fontname=F, fontsize=7.5)
            x += w
        return y + 14

    y = draw_header(page, y_top)
    for cells in data:
        rh = max(max(1, len(wrap(t, fs, w - 2 * pad))) for (l, k, w), t in zip(columns, cells)) * lh + 2 * pad
        if y + rh > y_bot:
            page = doc.new_page(width=pw, height=ph)
            y = draw_header(page, y_top)
        x = x0
        for (label, key, w), t in zip(columns, cells):
            page.draw_rect(pymupdf.Rect(x, y, x + w, y + rh), color=0.55)
            for k, ln in enumerate(wrap(t, fs, w - 2 * pad)):
                page.insert_text((x + pad, y + pad + 6.4 + k * lh), ln, fontname=F, fontsize=fs)
            x += w
        y += rh


# ---------------------------------------------------------------- 子命令
def cmd_build(manifest_path: str, out_path: str):
    man = json.load(open(manifest_path, encoding="utf-8"))
    opts = man.get("options", {})
    doc = pymupdf.open()
    tmpdir = Path(tempfile.mkdtemp(prefix="bundle_frames_"))
    for item in man["items"]:
        t = item["type"]
        if t == "pdf":
            src = pymupdf.open(item["src"])
            for pg in src:
                if item.get("skip_blank") and is_blank_scan(pg):
                    continue
                doc.insert_pdf(src, from_page=pg.number, to_page=pg.number)
            src.close()
        elif t == "image":
            add_image(doc, item["src"], item.get("landscape", False))
        elif t == "frames":
            add_frames(doc, item["video"], item.get("count", 4), tmpdir,
                       item.get("landscape", False))
        elif t == "table":
            add_table(doc, item["src"], item.get("title", ""),
                      item.get("columns"), item.get("short_names", {}))
        else:
            raise SystemExit(f"未知类型: {t}")

    labels = opts.get("page_labels", {})
    if labels.get("enabled"):
        skip = labels.get("skip_first", 0)
        total = len(doc)
        for i, page in enumerate(doc):
            if i < skip:
                continue
            txt = f"第 {i + 1 - skip} 页 共 {total - skip} 页"
            w = pymupdf.get_text_length(txt, fontname=F, fontsize=9)
            page.insert_text(((page.rect.width - w) / 2, page.rect.height - 22),
                             txt, fontname=F, fontsize=9)

    meta = opts.get("meta", {})
    if meta:
        doc.set_metadata(meta)
    n = len(doc)
    _save(doc, out_path)
    print(f"组装完成：{n} 页 -> {out_path}")


def cmd_insert(bundle: str, manifest_path: str, position: int, out_path: str):
    """在第 position 页（1 起）之前插入材料；后续页文本层"第N页"标签顺延。"""
    man = json.load(open(manifest_path, encoding="utf-8"))
    add_labels = man.get("options", {}).get("page_labels", {}).get("enabled", False)
    doc = pymupdf.open(bundle)
    old_count = len(doc)
    if not (1 <= position <= old_count + 1):
        raise SystemExit(f"插入位置越界：1..{old_count + 1}")

    # 样式参考：取既有标签
    ref = None
    for pg in doc:
        hits = pg.search_for(f"第{pg.number + 1}页")
        if hits:
            ref = hits[0]
            break
    fs = max(7, (ref.y1 - ref.y0) * 0.9) if ref else 8.1

    start = len(doc)  # 新页先追加到末尾
    tmpdir = Path(tempfile.mkdtemp(prefix="bundle_frames_"))
    for item in man["items"]:
        t = item["type"]
        if t == "pdf":
            src = pymupdf.open(item["src"])
            for pg in src:
                if item.get("skip_blank") and is_blank_scan(pg):
                    continue
                doc.insert_pdf(src, from_page=pg.number, to_page=pg.number)
            src.close()
        elif t == "image":
            add_image(doc, item["src"], item.get("landscape", False))
        elif t == "frames":
            add_frames(doc, item["video"], item.get("count", 4), tmpdir,
                       item.get("landscape", False))
        elif t == "table":
            add_table(doc, item["src"], item.get("title", ""),
                      item.get("columns"), item.get("short_names", {}))
    k = len(doc) - old_count

    # 末尾的新页移到插入位（逐页前移，保持相对顺序）
    for j in range(k):
        doc.move_page(old_count + j, position - 1 + j)

    # 旧页标签顺延：老第 m 页（m >= position）现位于 m + k，标签 第m页 -> 第m+k页
    def find_label(page, num):
        """兼容"第N页"与"第 N 页"两种标签写法，返回 (rect, 变体文本)。"""
        for variant in (f"第{num}页", f"第 {num} 页"):
            hits = page.search_for(variant)
            if hits:
                return hits[0], variant
        return None, None

    warn = 0
    for m in range(position, old_count + 1):
        page = doc[m + k - 1]
        rect, variant = find_label(page, m)
        if not rect:
            warn += 1
            continue
        page.add_redact_annot(rect)
        page.apply_redactions()
        new_text = variant.replace(str(m), str(m + k))
        page.insert_text((rect.x0, rect.y1 - (rect.y1 - rect.y0) * 0.12),
                         new_text, fontname=F, fontsize=fs)

    # 新页按既有样式补标签
    if add_labels:
        for j in range(k):
            page = doc[position - 1 + j]
            num = position + j
            tw = pymupdf.get_text_length(f"第{num}页", fontname=F, fontsize=fs)
            if ref is not None:
                page.insert_text(((page.rect.width - tw) / 2,
                                  ref.y1 - (ref.y1 - ref.y0) * 0.12),
                                 f"第{num}页", fontname=F, fontsize=fs)

    n = len(doc)
    _save(doc, out_path)
    print(f"插入完成：{k} 页于第 {position} 页前，共 {n} 页（标签改号警告 {warn}）-> {out_path}")


def cmd_strip(bundle: str, out_path: str):
    """删除各页与其页位一致的"第N页/第 N 页"标签（含旋转页视觉底部）；只删文本。"""
    doc = pymupdf.open(bundle)
    removed = 0
    for i, page in enumerate(doc):
        pos = i + 1
        for variant in (f"第{pos}页", f"第 {pos} 页"):
            for rect in page.search_for(variant):
                page.add_redact_annot(rect, fill=False)
                removed += 1
        page.apply_redactions(images=pymupdf.PDF_REDACT_IMAGE_NONE)
    n = len(doc)
    _save(doc, out_path)
    print(f"已删除标签 {removed} 处，共 {n} 页 -> {out_path}")


def cmd_check(bundle: str, offset: int = 0):
    """offset：册首不编号的页数（如封面），其后标签应为 页位-offset。"""
    doc = pymupdf.open(bundle)
    bad = []
    for i, page in enumerate(doc):
        text = page.get_text()
        hits = re.findall(r"第\s*(\d+)\s*页", text)
        if not hits:
            continue
        # 页脚标签通常是页面文本的最后一个"第N页"
        expect = str(i + 1 - offset)
        if i + 1 <= offset:
            continue
        if hits[-1] != expect:
            bad.append((i + 1, hits))
    n = len(doc)
    doc.close()
    if bad:
        for p, hits in bad:
            print(f"[不一致] 第{p}页 标签命中 {hits}")
        raise SystemExit(1)
    print(f"标签校验通过：{n} 页全部与页位一致（偏移 {offset}）")


def _save(doc, out_path: str):
    tmp = Path(out_path).with_suffix(".tmp.pdf")
    doc.save(str(tmp), garbage=3, deflate=True)
    doc.close()
    os.replace(tmp, out_path)


def main():
    if len(sys.argv) < 2:
        print(__doc__)
        raise SystemExit(2)
    cmd = sys.argv[1]
    if cmd == "build" and len(sys.argv) == 4:
        cmd_build(sys.argv[2], sys.argv[3])
    elif cmd == "insert" and len(sys.argv) == 6:
        cmd_insert(sys.argv[2], sys.argv[3], int(sys.argv[4]), sys.argv[5])
    elif cmd == "strip" and len(sys.argv) == 4:
        cmd_strip(sys.argv[2], sys.argv[3])
    elif cmd == "check" and sys.argv[2] == "--offset":
        cmd_check(sys.argv[4], int(sys.argv[3]))
    elif cmd == "check" and len(sys.argv) == 3:
        cmd_check(sys.argv[2])
    else:
        print(__doc__)
        raise SystemExit(2)


if __name__ == "__main__":
    main()
