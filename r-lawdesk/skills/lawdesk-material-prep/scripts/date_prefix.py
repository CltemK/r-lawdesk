#!/usr/bin/env python3
"""官方文书发文日期识别；可选给文件名加 YYMMDD 前缀（原 new-case 第三步半）。

默认演练：只输出“文件 → 识别到的发文日期 → 依据”。--apply 才改名（mv 保留时间戳）。
原件目录为只读目录，改名仅在用户明确要求时执行。

用法：python3 date_prefix.py <目录> [--apply] [--min-year 2000]
"""
import argparse, json, re, subprocess
from pathlib import Path

CN = {"〇": 0, "○": 0, "零": 0, "一": 1, "二": 2, "三": 3, "四": 4, "五": 5, "六": 6, "七": 7, "八": 8, "九": 9}
KEY = ["发文日期", "决定日期", "本决定书", "签发", "特此通知", "特此决定", "此复", "年月日"]
IGNORE = ["申请日期", "申请日", "受理日期", "缴费日期", "立案日期", "出生"]
ARAB = re.compile(r"(20\d{2}|19\d{2})\s*[年\-/.]\s*(\d{1,2})\s*[月\-/.]\s*(\d{1,2})\s*日?")
CNR = re.compile(r"([二一][〇○零一二三四五六七八九]{3})年([一二三四五六七八九十]{1,3})月([一二三四五六七八九十]{1,3})日")
PLAIN = re.compile(r"(?<!\d)(20\d{2})(\d{2})(\d{2})(?!\d)")


def cn_num(s):
    if s == "十":
        return 10
    if s.startswith("十"):
        return 10 + CN[s[1]]
    if s.endswith("十"):
        return CN[s[0]] * 10
    if "十" in s:
        a, b = s.split("十")
        return CN[a] * 10 + CN[b]
    return CN[s]


def text_of(p: Path) -> str:
    try:
        return subprocess.run(["pdftotext", "-l", "3", "-layout", str(p), "-"], capture_output=True, text=True, timeout=60).stdout
    except Exception:
        return ""


def candidates(t: str, min_year: int):
    out = []
    for m in ARAB.finditer(t):
        out.append((m.start(), int(m.group(1)), int(m.group(2)), int(m.group(3))))
    for m in CNR.finditer(t):
        y = int("".join(str(CN[c]) for c in m.group(1)))
        out.append((m.start(), y, cn_num(m.group(2)), cn_num(m.group(3))))
    for m in PLAIN.finditer(t):
        out.append((m.start(), int(m.group(1)), int(m.group(2)), int(m.group(3))))
    res = []
    for pos, y, mo, d in out:
        if y < min_year or not (1 <= mo <= 12 and 1 <= d <= 31):
            continue
        ctx = t[max(0, pos - 20):pos]
        if any(k in ctx for k in IGNORE):
            continue
        near = any(k in t[max(0, pos - 40):pos + 40] for k in KEY)
        res.append({"date": f"{y:04d}-{mo:02d}-{d:02d}", "near_keyword": near})
    return res


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("dir"); ap.add_argument("--apply", action="store_true"); ap.add_argument("--min-year", type=int, default=2000)
    a = ap.parse_args()
    rows = []
    for p in sorted(Path(a.dir).rglob("*.pdf")):
        if re.match(r"^\d{6} ", p.name):
            rows.append({"file": str(p), "status": "已有日期前缀，跳过"}); continue
        c = candidates(text_of(p), a.min_year)
        if not c:
            rows.append({"file": str(p), "status": "未识别到日期（扫描件请先经 convert.py 转换后人工确认）"}); continue
        pick = max([x for x in c if x["near_keyword"]] or c, key=lambda x: x["date"])
        new = p.with_name(pick["date"][2:4] + pick["date"][5:7] + pick["date"][8:10] + " " + p.name)
        row = {"file": str(p), "date": pick["date"], "basis": "关键词附近" if pick["near_keyword"] else "全文最晚日期（兜底）", "rename_to": new.name}
        if a.apply:
            if new.exists():
                row["status"] = "目标文件名已存在，未改名"
            else:
                p.rename(new); row["status"] = "已改名"
        rows.append(row)
    print(json.dumps({"mode": "apply" if a.apply else "dry-run", "items": rows}, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
