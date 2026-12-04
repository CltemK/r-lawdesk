#!/usr/bin/env python3
"""在 lawdesk-casebench 案件中建立精简研究/分析成果骨架（取消原始响应 JSON 目录与多文件碎片）。

用法：
  # L2 常规档（默认）：仅在研究/分析目录生成单份 研判底稿.md
  python3 ra_init.py --case <案件根> --mode standard --title "付款条件研判"

  # L3 重案档：生成单一目录，内含 检索核验.md + 法律分析.md（共 2 份，不再建 原始响应/）
  python3 ra_init.py --case <案件根> --mode heavy --title "建设工程结算争议"

  # 兼容旧参数 --kind research|analysis
  python3 ra_init.py --case <案件根> --kind research --title "付款条件类案"
"""
import argparse
import datetime as dt
import json
import re
from pathlib import Path


STANDARD_TPL = """# {title} · 研判底稿

- 日期：{today}
- 档位：L2 常规档

## 一、核心问题与前提
- 问题：
- 我方立场与目标：
- 已知事实与缺口：

## 二、简要结论（先结论、附前提）
1. 

## 三、关键依据核验（只列直接支撑或决定口径的条款/类案）
- 检索通道与截止日：AlphaLawyer / 官网（{today}）；限制与零命中：

| 层级 | 名称/案号 | 效力/核验状态 | 方向 | 核心要点与适用判断 |
|---|---|---|---|---|

## 四、法律分析与最坏风险校准


## 五、可执行建议与待确认事项
- 待确认：
- 下一步动作：
"""

HEAVY_RESEARCH_TPL = """# {title} · 检索核验

- 检索截止日：{today}
- 档位：L3 重案/交付档

## 一、研究问题与决定性争点
- 主问题：
- 法律关系与程序阶段：
- 新旧法连接点：
- 决定性争点与核心框架（只检能改变结论的框架）：

## 二、检索简账（通道、核心查询、零命中与限制）
| 组 | 争点 | 通道 | 核心查询/过滤 | 命中/入选 | 备注/零命中 |
|---|---|---|---|---|---|

## 三、入选依据核验清单（法条现行有效；L3 核心引用案例须核全文）
| # | 层级 | 名称/案号 | 核验状态 | 方向（支持/反对/边界） | 核心原文要点 | 与本案可比点与差异 |
|---|---|---|---|---|---|---|
"""

HEAVY_ANALYSIS_TPL = """# {title} · 法律分析

- 基准日：{today}
- 档位：L3 重案/交付档

## 一、简要结论（结论先行、附成立前提）


## 二、核心要件/合规分析与证据映射


## 三、反方抗辩与最坏结果校准


## 四、处置路径、补材清单与下一步动作
"""


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--case", required=True)
    ap.add_argument("--mode", choices=["standard", "heavy"], default=None)
    ap.add_argument("--kind", choices=["research", "analysis"], default=None)
    ap.add_argument("--title", required=True)
    a = ap.parse_args()

    mode = a.mode or ("heavy" if a.kind in ("research", "analysis") else "standard")
    root = Path(a.case).expanduser().resolve()
    dirs = {}
    mj = root / "matter.json"
    if mj.exists():
        dirs = json.loads(mj.read_text(encoding="utf-8")).get("layout", {}).get("dirs", {})

    safe = re.sub(r'[\\/:*?"<>|]', "_", a.title)
    today = dt.date.today().isoformat()

    if mode == "standard":
        base = root / dirs.get("analysis", dirs.get("research", "02 - 📄 案件分析"))
        base.mkdir(parents=True, exist_ok=True)
        out_file = base / f"{safe}_研判底稿.md"
        if not out_file.exists():
            out_file.write_text(STANDARD_TPL.format(title=a.title, today=today), encoding="utf-8")
        print(json.dumps({"status": "ok", "mode": "standard", "main_file": str(out_file.relative_to(root))}, ensure_ascii=False))
        return

    # heavy 模式（同时兼容旧 --kind）
    if a.kind == "analysis":
        base, prefix = root / dirs.get("analysis", dirs.get("research", "02 - 📄 案件分析")), "AA"
    else:
        base, prefix = root / dirs.get("research", "03 - 🔍 法律研究"), "RA"
    base.mkdir(parents=True, exist_ok=True)
    nums = [int(m.group(1)) for p in base.iterdir() if (m := re.match(rf"{prefix}-(\d+)", p.name))]
    seq = max(nums) + 1 if nums else 1
    d = base / f"{prefix}-{seq:04d}_{safe}"
    d.mkdir(parents=True, exist_ok=True)

    f_res = d / "检索核验.md"
    f_ana = d / "法律分析.md"
    if a.kind == "research":
        f_res.write_text(HEAVY_RESEARCH_TPL.format(title=a.title, today=today), encoding="utf-8")
        main_file = f_res
    elif a.kind == "analysis":
        f_ana.write_text(HEAVY_ANALYSIS_TPL.format(title=a.title, today=today), encoding="utf-8")
        main_file = f_ana
    else:
        f_res.write_text(HEAVY_RESEARCH_TPL.format(title=a.title, today=today), encoding="utf-8")
        f_ana.write_text(HEAVY_ANALYSIS_TPL.format(title=a.title, today=today), encoding="utf-8")
        main_file = f_ana

    print(json.dumps({
        "status": "ok",
        "mode": "heavy",
        "path": str(d.relative_to(root)),
        "main_file": str(main_file.relative_to(root)),
    }, ensure_ascii=False))


if __name__ == "__main__":
    main()
