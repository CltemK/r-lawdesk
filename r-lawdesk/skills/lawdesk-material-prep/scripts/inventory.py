#!/usr/bin/env python3
"""材料盘点：逐文件登记，只读不改原件。

输出（默认写入 <案件根>/90 - ⚙️ 转换件/_清单/，非案件目录时写入 --out）：
  材料清单.csv   UTF-8-BOM，Excel 可直接打开
  材料清单.md    摘要：数量、分级、需 OCR/视觉识读的文件、重复件、异常件

每个文件记录：序号、相对路径、类型、大小、SHA-256、页数、文本层（有/无/部分/乱码）、
             建议分级（A/B/C，按文件名关键词初判，须人工确认）、材料类别猜测、首页日期线索、重复于、异常。

用法：
  python3 inventory.py <目录或案件根> [--out 输出目录] [--dirs "04 - 📤 客户提供,05 - 📎 证据材料"]
  若传入的是 lawdesk-casebench 案件根（含 matter.json），默认只盘点 matter.json 中标为只读的原件目录。
"""
from __future__ import annotations

import argparse
import csv
import hashlib
import json
import re
import subprocess
import zipfile
from pathlib import Path

A_HINTS = ["合同", "协议", "结算", "对账", "付款", "凭证", "流水", "发票", "判决", "裁定", "调解书", "决定书", "函",
           "纪要", "签证", "计量", "验收", "竣工", "聊天", "微信", "邮件", "审计", "鉴定", "起诉状", "答辩", "证据"]
B_HINTS = ["身份证", "营业执照", "授权委托", "委托书", "送达", "回证", "法定代表人", "资质", "证明书"]
C_HINTS = ["副本", "copy", "测试", "临时", "~$", "未命名", "新建"]
CATEGORY = [("contract", ["合同", "协议", "补充协议", "订单"]), ("judgment", ["判决", "裁定", "调解书", "决定书", "仲裁"]),
            ("bank-statement", ["流水", "对账单", "回单", "付款凭证"]),
            ("construction-settlement", ["结算", "签证", "计量", "变更", "验收", "竣工", "审计"]),
            ("chat-record", ["聊天", "微信", "短信", "录音", "转写"]),
            ("correspondence", ["函", "通知", "纪要", "邮件", "会议"]),
            ("official-notice", ["传票", "应诉通知", "举证通知", "受理通知", "送达"]),
            ("corporate-registration", ["营业执照", "工商", "章程", "登记", "信用信息"])]
DATE_RE = re.compile(r"(20\d{2})\s*[年\-/.]\s*(\d{1,2})\s*[月\-/.]\s*(\d{1,2})\s*日?|二[〇○零]\S{2}年\S{1,2}月\S{1,3}日")
SKIP = {".DS_Store", "Thumbs.db"}


def sha256(p: Path) -> str:
    h = hashlib.sha256()
    with open(p, "rb") as f:
        for c in iter(lambda: f.read(1 << 20), b""):
            h.update(c)
    return h.hexdigest()


def run(cmd):
    try:
        return subprocess.run(cmd, capture_output=True, text=True, timeout=60).stdout
    except Exception:  # noqa: BLE001
        return ""


def pdf_info(p: Path):
    pages = 0
    m = re.search(r"Pages:\s+(\d+)", run(["pdfinfo", str(p)]))
    if m:
        pages = int(m.group(1))
    text = run(["pdftotext", "-l", str(min(pages or 1, 5)), "-layout", str(p), "-"])
    chars = len(re.sub(r"\s", "", text))
    cjk = len(re.findall(r"[\u4e00-\u9fff]", text))
    bad = text.count("\ufffd") + len(re.findall(r"[\ue000-\uf8ff]", text))
    if chars < 20 * min(pages or 1, 5):
        layer = "无" if chars < 10 else "部分"
    elif bad > chars * 0.05 or (cjk == 0 and chars > 200 and not re.search(r"[A-Za-z]{4,}", text)):
        layer = "乱码"
    else:
        layer = "有"
    return pages, layer, text


def guess(name: str, table):
    for key, words in table:
        if any(w in name for w in words):
            return key
    return ""


def grade(name: str) -> str:
    if any(w.lower() in name.lower() for w in C_HINTS):
        return "C"
    if any(w in name for w in B_HINTS):
        return "B"
    if any(w in name for w in A_HINTS):
        return "A"
    return "A?"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("root")
    ap.add_argument("--out")
    ap.add_argument("--dirs")
    a = ap.parse_args()
    root = Path(a.root).expanduser().resolve()
    targets, out = [root], None
    mj = root / "matter.json"
    if mj.exists():
        m = json.loads(mj.read_text(encoding="utf-8"))
        ro = m.get("layout", {}).get("readonly_dirs", [])
        targets = [root / d for d in (a.dirs.split(",") if a.dirs else ro)]
        conv = m.get("layout", {}).get("dirs", {}).get("converted", "90 - ⚙️ 转换件")
        out = root / conv / "_清单"
    out = Path(a.out).expanduser().resolve() if a.out else (out or root / "_清单")
    out.mkdir(parents=True, exist_ok=True)

    rows, seen = [], {}
    copy_mark = re.compile(r"\(\d+\)|（\d+）|副本|copy|_\d$", re.I)
    files = [p for t in targets if t.exists() for p in t.rglob("*") if p.is_file() and p.name not in SKIP
             and "90 - ⚙️ 转换件" not in str(p)]
    files.sort(key=lambda p: (bool(copy_mark.search(p.stem)), str(p)))  # 原名文件排前，副本判为重复
    for i, p in enumerate(files, 1):
        rel = str(p.relative_to(root))
        ext = p.suffix.lower()
        row = {"序号": i, "相对路径": rel, "类型": ext.lstrip(".") or "无扩展名", "大小KB": round(p.stat().st_size / 1024, 1),
               "SHA256": "", "页数": "", "文本层": "", "建议分级": grade(p.name), "类别猜测": guess(p.name, CATEGORY),
               "首页日期线索": "", "重复于": "", "异常": ""}
        if p.stat().st_size == 0:
            row["异常"] = "空文件"
        elif ext in (".lnk", ".url"):
            row["异常"] = "快捷方式，非材料本体"
        else:
            h = sha256(p)
            row["SHA256"] = h
            if h in seen:
                row["重复于"] = seen[h]
                row["建议分级"] = "C"
            else:
                seen[h] = rel
            if ext == ".pdf":
                pages, layer, text = pdf_info(p)
                row["页数"], row["文本层"] = pages, layer
                d = DATE_RE.search(text[:3000])
                row["首页日期线索"] = d.group(0).replace(" ", "") if d else ""
            elif ext in (".jpg", ".jpeg", ".png", ".tif", ".tiff", ".bmp", ".heic", ".webp"):
                row["页数"], row["文本层"] = 1, "无"
            elif ext in (".docx", ".xlsx", ".pptx", ".txt", ".md", ".csv"):
                row["文本层"] = "有"
            elif ext in (".doc", ".xls", ".wps", ".et"):
                row["文本层"] = "需转换"
            elif ext in (".mp3", ".m4a", ".wav", ".amr", ".mp4", ".mov"):
                row["文本层"] = "音视频，需转写"
            elif ext == ".zip":
                try:
                    with zipfile.ZipFile(p) as z:
                        row["异常"] = f"压缩包，内含 {len(z.namelist())} 个成员，需解压后另行盘点"
                except Exception:  # noqa: BLE001
                    row["异常"] = "压缩包损坏或加密"
            elif ext in (".rar", ".7z"):
                row["异常"] = "压缩包，需解压后另行盘点"
        rows.append(row)

    with open(out / "材料清单.csv", "w", encoding="utf-8-sig", newline="") as f:
        w = csv.DictWriter(f, fieldnames=list(rows[0].keys()) if rows else ["序号"])
        w.writeheader()
        w.writerows(rows)

    need_ocr = [r for r in rows if r["文本层"] in ("无", "部分", "乱码")]
    lines = [f"# 材料清单摘要\n", f"- 盘点范围：{', '.join(str(t.relative_to(root)) if t != root else '.' for t in targets)}",
             f"- 文件数：{len(rows)}；重复件：{sum(1 for r in rows if r['重复于'])}；异常：{sum(1 for r in rows if r['异常'])}",
             f"- 建议分级：A {sum(1 for r in rows if r['建议分级'].startswith('A'))} / B {sum(1 for r in rows if r['建议分级']=='B')} / C {sum(1 for r in rows if r['建议分级']=='C')}（按文件名初判，“A?”为无法判断，须人工确认）",
             f"- 需 OCR 或视觉识读：{len(need_ocr)} 个，共 {sum(int(r['页数'] or 0) for r in need_ocr)} 页", ""]
    if need_ocr:
        lines += ["## 需 OCR / 视觉识读", "| 文件 | 页数 | 文本层 |", "|---|---|---|"]
        lines += [f"| {r['相对路径']} | {r['页数']} | {r['文本层']} |" for r in need_ocr]
    abn = [r for r in rows if r["异常"] or r["重复于"]]
    if abn:
        lines += ["", "## 异常与重复", "| 文件 | 情况 |", "|---|---|"]
        lines += [f"| {r['相对路径']} | {r['异常'] or '重复于 ' + r['重复于']} |" for r in abn]
    (out / "材料清单.md").write_text("\n".join(lines) + "\n", encoding="utf-8")
    print(json.dumps({"status": "ok", "files": len(rows), "need_ocr": len(need_ocr), "out": str(out)}, ensure_ascii=False))


if __name__ == "__main__":
    main()
