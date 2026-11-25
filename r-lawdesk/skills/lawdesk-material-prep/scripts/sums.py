#!/usr/bin/env python3
"""金额核对：自行加总、与汇总行勾稽、中文大写互核。只做算术，不做法律判断。

用法：
  # 1) 对 CSV 某列求和，并与声称的合计比较（合计行自动排除：该行任一单元格含“合计/小计/总计”）
  python3 sums.py sum 金额表.csv --col 金额 [--total 1234567.89] [--group 单位]
  # 2) 数字转中文大写
  python3 sums.py daxie 1234567.89
  # 3) 大写与小写互核
  python3 sums.py check "壹佰贰拾叁万肆仟伍佰陆拾柒元捌角玖分" 1234567.89
  # 4) 区间利息（单利，按日计）：本金 × 年利率 / 365 × 天数；--inclusive 表示起止日均计
  python3 sums.py interest --principal 1000000 --start 2024-01-01 --end 2024-12-31 --rate 3.45 [--inclusive]
     多段利率：--segments "2024-01-01:3.45,2024-07-22:3.35"（每段自该日起适用；利率须事先从官方来源核实）
"""
from __future__ import annotations

import argparse
import csv
import datetime as dt
import json
import re
from collections import defaultdict
from decimal import ROUND_HALF_UP, Decimal

DIG = "零壹贰叁肆伍陆柒捌玖"
UNIT = ["", "拾", "佰", "仟"]
BIG = ["", "万", "亿", "万亿"]


def to_decimal(s: str) -> Decimal | None:
    s = str(s).strip().replace(",", "").replace("，", "").replace("¥", "").replace("￥", "").replace("元", "")
    if not s or s in ("-", "—"):
        return None
    neg = s.startswith("(") and s.endswith(")")
    s = s.strip("()")
    try:
        v = Decimal(s)
    except Exception:  # noqa: BLE001
        return None
    return -v if neg else v


def _int_daxie(n: int) -> str:
    s, res, zero = str(n), "", False
    L = len(s)
    for i, ch in enumerate(s):
        pos, d = L - 1 - i, int(ch)
        if d == 0:
            zero = True
        else:
            if zero and res:
                res += "零"
            zero = False
            res += DIG[d] + UNIT[pos % 4]
        if pos % 4 == 0 and pos > 0 and int(s[max(0, i - 3):i + 1]) != 0:
            res += BIG[pos // 4]
    return res


def daxie(n: Decimal) -> str:
    n = Decimal(n).quantize(Decimal("0.01"), ROUND_HALF_UP)
    if n < 0:
        return "负" + daxie(-n)
    yuan, frac = divmod(int(n * 100), 100)
    jiao, fen = divmod(frac, 10)
    head = _int_daxie(yuan) + "元" if yuan else ""
    if jiao == 0 and fen == 0:
        return (head or "零元") + "整"
    tail = ""
    if jiao:
        tail += DIG[jiao] + "角"
    elif head:
        tail += "零"
    if fen:
        tail += DIG[fen] + "分"
    return head + tail


def norm(s: str) -> str:
    return s.replace("人民币", "").replace("圆", "元").replace("正", "整").replace("〇", "零").strip()


def cmd_sum(a):
    with open(a.file, encoding="utf-8-sig") as f:
        rows = list(csv.DictReader(f))
    total, groups, skipped, bad = Decimal(0), defaultdict(Decimal), [], []
    for i, r in enumerate(rows, 2):
        if any(re.search(r"合计|小计|总计", str(v or "")) for v in r.values()):
            skipped.append(i)
            continue
        v = to_decimal(r.get(a.col, ""))
        if v is None:
            if str(r.get(a.col, "")).strip():
                bad.append({"row": i, "value": r.get(a.col)})
            continue
        total += v
        if a.group:
            groups[r.get(a.group, "")] += v
    res = {"col": a.col, "rows": len(rows), "sum": str(total), "excluded_total_rows": skipped, "unparsed": bad}
    if a.group:
        res["by_group"] = {k: str(v) for k, v in groups.items()}
        res["group_count"] = len(groups)
    if a.total is not None:
        diff = total - Decimal(str(a.total))
        res["stated_total"] = a.total
        res["diff"] = str(diff)
        res["match"] = diff == 0
    print(json.dumps(res, ensure_ascii=False, indent=2))


def interest(principal, start, end, segments, inclusive):
    days_total, amount, detail = 0, Decimal(0), []
    pts = sorted(segments)
    for i, (s_date, rate) in enumerate(pts):
        seg_start = max(s_date, start)
        seg_end = min(pts[i + 1][0] - dt.timedelta(days=1), end) if i + 1 < len(pts) else end
        if seg_start > seg_end:
            continue
        days = (seg_end - seg_start).days + 1
        if not inclusive and seg_start == start:
            days -= 1
        amt = (principal * rate / Decimal(100) / Decimal(365) * days).quantize(Decimal("0.01"), ROUND_HALF_UP)
        detail.append({"from": str(seg_start), "to": str(seg_end), "days": days, "annual_rate_%": str(rate), "amount": str(amt)})
        days_total += days
        amount += amt
    return {"principal": str(principal), "days": days_total, "interest": str(amount), "segments": detail,
            "method": "本金×年利率÷365×天数，单利" + ("，起止日均计" if inclusive else "，起算日不计、截止日计")}


def main():
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd", required=True)
    s = sub.add_parser("sum"); s.add_argument("file"); s.add_argument("--col", required=True)
    s.add_argument("--total", type=float); s.add_argument("--group")
    s = sub.add_parser("daxie"); s.add_argument("num")
    s = sub.add_parser("check"); s.add_argument("upper"); s.add_argument("num")
    s = sub.add_parser("interest"); s.add_argument("--principal", required=True); s.add_argument("--start", required=True)
    s.add_argument("--end", required=True); s.add_argument("--rate"); s.add_argument("--segments")
    s.add_argument("--inclusive", action="store_true")
    a = ap.parse_args()
    if a.cmd == "sum":
        cmd_sum(a)
    elif a.cmd == "daxie":
        print(daxie(Decimal(a.num)))
    elif a.cmd == "check":
        exp = daxie(Decimal(a.num))
        loose = lambda x: re.sub(r"元零(?=[壹贰叁肆伍陆柒捌玖]角)", "元", norm(x))  # noqa: E731  元位为零时“零”可写可不写
        print(json.dumps({"given": a.upper, "expected": exp, "match": loose(a.upper) == loose(exp)}, ensure_ascii=False))
    else:
        d = lambda x: dt.date.fromisoformat(x)  # noqa: E731
        segs = [(d(x.split(":")[0]), Decimal(x.split(":")[1])) for x in a.segments.split(",")] if a.segments else [(d(a.start), Decimal(a.rate))]
        print(json.dumps(interest(Decimal(a.principal), d(a.start), d(a.end), segs, a.inclusive), ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
