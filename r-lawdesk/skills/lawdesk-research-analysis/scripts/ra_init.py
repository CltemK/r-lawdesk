#!/usr/bin/env python3
"""在 lawdesk-casebench 案件中建立检索(RA)或分析(AA)成果包骨架，并复制模板。
编号按目录中已有 RA-/AA- 最大号 +1；正式登记仍用 lawdesk-casebench 的 artifact register（其编号为权威编号，二者不一致时以登记为准并改目录名）。

用法：python3 ra_init.py --case <案件根> --kind research|analysis --title "付款条件类案"
"""
import argparse, json, re, shutil
from pathlib import Path

HERE = Path(__file__).resolve().parent
T = HERE.parent / "templates"

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--case", required=True); ap.add_argument("--kind", choices=["research", "analysis"], required=True)
    ap.add_argument("--title", required=True)
    a = ap.parse_args()
    root = Path(a.case).expanduser().resolve()
    dirs = {}
    mj = root / "matter.json"
    if mj.exists():
        dirs = json.loads(mj.read_text(encoding="utf-8")).get("layout", {}).get("dirs", {})
    if a.kind == "research":
        base, prefix, files = root / dirs.get("research", dirs.get("drafting", "03_研究与分析")), "RA", ["问题卡.md", "检索账本.md"]
    else:
        base, prefix, files = root / dirs.get("analysis", dirs.get("research", dirs.get("drafting", "03_研究与分析"))), "AA", ["要件对照表.md", "结论卡.md"]
    base.mkdir(parents=True, exist_ok=True)
    nums = [int(m.group(1)) for p in base.iterdir() if re.match(rf"{prefix}-(\d+)", p.name) for m in [re.match(rf"{prefix}-(\d+)", p.name)]]
    safe = re.sub(r'[\\/:*?"<>|]', "_", a.title)
    seq = max(nums) + 1 if nums else 1
    name = f"{prefix}-{seq:04d}_{safe}"
    d = base / name
    d.mkdir()
    for f in files:
        shutil.copy(T / f, d / f)
    if a.kind == "research":
        (d / "结果.md").write_text("# 入选材料清单\n| # | 层级 | 名称/案号 | 核验状态 | 方向 | 要点（原文位置） | 可比点与差异 |\n|---|---|---|---|---|---|---|\n", encoding="utf-8")
        (d / "原始响应").mkdir()
    print(json.dumps({"status": "ok", "path": str(d.relative_to(root)), "main_file": str((d / ("结果.md" if a.kind == "research" else "结论卡.md")).relative_to(root))}, ensure_ascii=False))

if __name__ == "__main__":
    main()
