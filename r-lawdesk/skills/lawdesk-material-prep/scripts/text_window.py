#!/usr/bin/env python3
"""长文本导航：先计数定位文件，再按关键词截取上下文窗口。

解决两类实际问题：
  - 全库 grep 超时 / 命中几百个文件 → count 模式按文件名预筛后计数排序，先锁定重点文件；
  - MinerU 长文件（HTML 表格、单行数万字）或 raw 镜像全文一行 → grep -C 失效，
    window 模式按字符窗口截取，并给出行号，便于回原件定位。

用法：
  python text_window.py count "D:/proj/**/MinerU_markdown_300878*.md" -k 反商业贿赂 -k 推广费
  python text_window.py window raw/tongji-dd/004309-*.md -k 控制权 -k 提前归还 --width 300
  python text_window.py window 年报.md -k 在建工程 --strip-html --max 30
"""
import argparse
import glob
import html
import re
import sys


def load(path, strip_html):
    try:
        t = open(path, encoding="utf-8").read()
    except UnicodeDecodeError:
        t = open(path, encoding="gb18030", errors="replace").read()
    if strip_html:
        t = re.sub(r"</t[dh]>", " | ", t)
        t = re.sub(r"</tr>", "\n", t)
        t = html.unescape(re.sub(r"<[^>]+>", "", t))
    return t


def files(patterns):
    out = []
    for p in patterns:
        out += glob.glob(p, recursive=True) or ([p] if not any(c in p for c in "*?[") else [])
    return sorted(set(out))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("mode", choices=["count", "window"])
    ap.add_argument("paths", nargs="+", help="文件或 glob（先按文件名预筛，别对全库裸跑）")
    ap.add_argument("-k", "--kw", action="append", required=True, help="关键词或正则，可多次")
    ap.add_argument("--width", type=int, default=200, help="窗口半宽（字符）")
    ap.add_argument("--max", type=int, default=50, help="window 模式最多输出条数")
    ap.add_argument("--strip-html", action="store_true", help="HTML 表格转为 | 分隔文本")
    a = ap.parse_args()
    fs = files(a.paths)
    if not fs:
        sys.exit("未匹配到文件")
    rx = [re.compile(k) for k in a.kw]
    if a.mode == "count":
        res = []
        for f in fs:
            t = load(f, a.strip_html)
            c = [len(r.findall(t)) for r in rx]
            if sum(c):
                res.append((sum(c), c, f))
        for tot, c, f in sorted(res, reverse=True):
            print(f"{tot:>5}  " + " ".join(f"{k}:{n}" for k, n in zip(a.kw, c)) + f"  {f}")
        print(f"-- {len(res)}/{len(fs)} 个文件有命中")
        return
    n = 0
    for f in fs:
        t = load(f, a.strip_html)
        spans = sorted({m.start(): m for r in rx for m in r.finditer(t)}.items())
        last_end = -1
        for pos, m in spans:
            if pos < last_end:            # 与上一窗口重叠则跳过
                continue
            s, e = max(0, pos - a.width), min(len(t), m.end() + a.width)
            line = t.count("\n", 0, pos) + 1
            snippet = t[s:e].replace("\n", "⏎")
            print(f"\n[{f} 第{line}行 字符{pos}] …{snippet}…")
            last_end = e
            n += 1
            if n >= a.max:
                print(f"\n已达 --max {a.max} 条"); return
    print(f"\n-- 共 {n} 个窗口")


if __name__ == "__main__":
    main()
