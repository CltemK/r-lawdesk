#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""本机法律语料配对校准：只读真人/AI 冻结稿，输出描述统计，不自动调参。

清单为 JSONL，每行一对：
  pair_id, matter_id, split(dev|holdout), profile, doc_type,
  facts, human, ai, same_topic_facts(true)

路径相对于清单所在目录。same_topic_facts 是数据验收声明，脚本不能代替人工
证明两边事实完全一致。holdout 只能用于冻结配置验证；据其结果调参后，不再是留出集。
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import sys
from collections import defaultdict
from pathlib import Path

import style_guard as sg

SCHEMA_VERSION = "paired-calibration/v1"
REQUIRED_FIELDS = {
    "pair_id", "matter_id", "split", "profile", "doc_type",
    "facts", "human", "ai", "same_topic_facts",
}


def _read_jsonl(path: Path) -> list[dict]:
    rows: list[dict] = []
    try:
        lines = path.read_text(encoding="utf-8").splitlines()
    except (OSError, UnicodeError) as exc:
        raise ValueError("无法读取配对清单：%s" % exc) from exc
    for line_no, raw in enumerate(lines, 1):
        if not raw.strip() or raw.lstrip().startswith("#"):
            continue
        try:
            row = json.loads(raw)
        except json.JSONDecodeError as exc:
            raise ValueError("清单第 %d 行不是合法 JSON：%s" % (line_no, exc)) from exc
        if not isinstance(row, dict):
            raise ValueError("清单第 %d 行必须是对象" % line_no)
        row["_line"] = line_no
        rows.append(row)
    if not rows:
        raise ValueError("配对清单为空")
    return rows


def load_manifest(path: Path) -> list[dict]:
    """读取并严格校验配对，不用文件名推断同题同事实。"""
    path = path.resolve()
    rows = _read_jsonl(path)
    pair_ids: set[str] = set()
    matter_split: dict[str, str] = {}
    out: list[dict] = []
    for row in rows:
        line_no = row["_line"]
        missing = sorted(REQUIRED_FIELDS - set(row))
        if missing:
            raise ValueError("清单第 %d 行缺少字段：%s" % (line_no, "、".join(missing)))
        pair_id, matter_id = str(row["pair_id"]), str(row["matter_id"])
        if not pair_id or not matter_id or pair_id in pair_ids:
            raise ValueError("清单第 %d 行 pair_id 为空或重复" % line_no)
        pair_ids.add(pair_id)
        split, profile = row["split"], row["profile"]
        if split not in ("dev", "holdout"):
            raise ValueError("配对 %s 的 split 只能为 dev/holdout" % pair_id)
        if profile not in sg.PROFILES:
            raise ValueError("配对 %s 的 profile 不合法" % pair_id)
        if row["same_topic_facts"] is not True:
            raise ValueError("配对 %s 未明确确认 same_topic_facts=true" % pair_id)
        if matter_id in matter_split and matter_split[matter_id] != split:
            raise ValueError("事项 %s 同时进入 dev/holdout，存在分组泄漏" % matter_id)
        matter_split[matter_id] = split
        resolved = dict(row)
        resolved["pair_id"], resolved["matter_id"] = pair_id, matter_id
        for field in ("facts", "human", "ai"):
            value = Path(str(row[field]))
            resolved[field] = value if value.is_absolute() else path.parent / value
            if not resolved[field].exists():
                raise ValueError("配对 %s 的 %s 文件不存在" % (pair_id, field))
        if resolved["human"].resolve() == resolved["ai"].resolve():
            raise ValueError("配对 %s 的 human/ai 指向同一文件" % pair_id)
        out.append(resolved)
    return out


def _format_for(path: Path) -> str:
    return {
        "md": "markdown", "markdown": "markdown", "txt": "text",
        "docx": "docx", "docm": "docx", "html": "html", "htm": "html",
    }.get(path.suffix.lower().lstrip("."), "text")


def measure_document(path: Path, profile: str, forbidden: list) -> dict:
    text, note, meta = sg.extract_text_with_meta(path)
    if not text:
        raise ValueError("无法读取 %s：%s" % (path, note))
    result = sg.analyse(text, profile, forbidden, _format_for(path), meta=meta)
    metrics = result["metrics"]
    features: dict[str, float] = {}
    for key in (
        "ai_tell_score", "mean_sentence", "short_ratio", "long_ratio",
        "semicolon_per_1k", "em_dash_per_1k", "bold_per_1k", "transition_per_1k",
    ):
        value = metrics.get(key)
        if isinstance(value, (int, float)):
            features[key] = float(value)
    chars = max(float(metrics.get("chars", 0)), 1.0)
    for key, pattern in result["patterns"].items():
        if key.startswith("_") or pattern.get("grade") in ("X", "F"):
            continue
        count = pattern.get("count")
        if isinstance(count, (int, float)):
            features["pattern:" + key] = float(count) / chars * 1000
    return {
        "features": features,
        "chars": int(metrics.get("chars", 0)),
        "score": int(metrics["ai_tell_score"]),
        "band": metrics["ai_tell_band"],
        "hard_failures": len(result["_dna"]["hard_failures"]),
    }


def percentile(values: list[float], p: float) -> float | None:
    if not values:
        return None
    values = sorted(values)
    if len(values) == 1:
        return round(values[0], 4)
    pos = (len(values) - 1) * p
    lo, hi = math.floor(pos), math.ceil(pos)
    value = values[lo] + (values[hi] - values[lo]) * (pos - lo)
    return round(value, 4)


def paired_rank_biserial(differences: list[float]) -> float | None:
    """配对 Wilcoxon 秩和对应的秩双列效应量；正数表示 AI 侧更高。"""
    nonzero = [abs(x) for x in differences if x != 0]
    if not nonzero:
        return None
    ordered = sorted(nonzero)
    ranks: dict[float, float] = {}
    i = 0
    while i < len(ordered):
        j = i + 1
        while j < len(ordered) and ordered[j] == ordered[i]:
            j += 1
        ranks[ordered[i]] = (i + 1 + j) / 2
        i = j
    positive = sum(ranks[abs(x)] for x in differences if x > 0)
    negative = sum(ranks[abs(x)] for x in differences if x < 0)
    return round((positive - negative) / (positive + negative), 4)


def _feature_summary(pairs: list[dict]) -> dict:
    keys = sorted(set().union(*(set(p["human"]["features"]) | set(p["ai"]["features"]) for p in pairs)))
    out: dict[str, dict] = {}
    for key in keys:
        human = [p["human"]["features"].get(key, 0.0) for p in pairs]
        ai = [p["ai"]["features"].get(key, 0.0) for p in pairs]
        differences = [a - h for h, a in zip(human, ai)]
        nonzero = [d for d in differences if d != 0]
        out[key] = {
            "human_median": percentile(human, 0.5),
            "ai_median": percentile(ai, 0.5),
            "paired_difference_median": percentile(differences, 0.5),
            "ai_higher_pair_rate": round(sum(d > 0 for d in differences) / len(differences), 4),
            "nonzero_pairs": len(nonzero),
            "paired_rank_biserial": paired_rank_biserial(differences),
        }
    return out


def summarize_group(pairs: list[dict]) -> dict:
    human_scores = [float(p["human"]["score"]) for p in pairs]
    ai_scores = [float(p["ai"]["score"]) for p in pairs]
    n = len(pairs)
    return {
        "pairs": n,
        "sample_status": "insufficient_for_threshold_proposal" if n < 20 else "descriptive_only",
        "human_score_p50": percentile(human_scores, 0.5),
        "human_score_p90": percentile(human_scores, 0.9),
        "ai_score_p50": percentile(ai_scores, 0.5),
        "ai_score_p90": percentile(ai_scores, 0.9),
        "score_difference_median": percentile([a - h for h, a in zip(human_scores, ai_scores)], 0.5),
        "ai_score_higher_pair_rate": round(sum(a > h for h, a in zip(human_scores, ai_scores)) / n, 4),
        "human_over_55_rate": round(sum(s > 55 for s in human_scores) / n, 4),
        "human_over_72_rate": round(sum(s > 72 for s in human_scores) / n, 4),
        "human_hard_failure_rate": round(sum(p["human"]["hard_failures"] > 0 for p in pairs) / n, 4),
        "features": _feature_summary(pairs),
    }


def calibrate(pairs: list[dict], forbidden: list | None = None) -> dict:
    forbidden = forbidden or []
    groups: dict[tuple[str, str, str], list[dict]] = defaultdict(list)
    for pair in pairs:
        measured = {
            "pair_id": pair["pair_id"],
            "human": measure_document(Path(pair["human"]), pair["profile"], forbidden),
            "ai": measure_document(Path(pair["ai"]), pair["profile"], forbidden),
        }
        groups[(pair["profile"], pair["doc_type"], pair["split"])].append(measured)
    result_groups = {
        "|".join(key): summarize_group(group_pairs)
        for key, group_pairs in sorted(groups.items())
    }
    return {
        "schema_version": SCHEMA_VERSION,
        "pair_count": len(pairs),
        "splits": {split: sum(p["split"] == split for p in pairs) for split in ("dev", "holdout")},
        "groups": result_groups,
        "interpretation": {
            "effect_size": "paired_rank_biserial 正数表示 AI 侧更高；不提供单篇作者识别或统计显著性结论。",
            "dev": "只用于提出候选规则/阈值。",
            "holdout": "只用于冻结配置验证；据其结果调参后不再是留出集。",
            "auto_apply": False,
        },
    }


def _sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def render_markdown(report: dict) -> str:
    lines = [
        "# 本机法律语料配对校准报告",
        "",
        "配对数：%d（dev %d / holdout %d）。本报告只作描述统计，不自动修改检测器。" % (
            report["pair_count"], report["splits"]["dev"], report["splits"]["holdout"]),
        "",
        "| 分组（profile|文书|split） | 对数 | 真人P50 | AI P50 | 配对差中位 | AI更高占比 | 样本状态 |",
        "|---|---:|---:|---:|---:|---:|---|",
    ]
    for name, group in report["groups"].items():
        lines.append("| %s | %d | %s | %s | %s | %.1f%% | %s |" % (
            name, group["pairs"], group["human_score_p50"], group["ai_score_p50"],
            group["score_difference_median"], group["ai_score_higher_pair_rate"] * 100,
            group["sample_status"]))
    lines.extend(["", "## 指标明细", ""])
    for name, group in report["groups"].items():
        lines.extend([
            "### %s" % name,
            "",
            "| 指标 | 真人中位 | AI中位 | 配对差中位 | AI更高占比 | 秩双列效应量 |",
            "|---|---:|---:|---:|---:|---:|",
        ])
        for feature, values in group["features"].items():
            lines.append("| %s | %s | %s | %s | %.1f%% | %s |" % (
                feature, values["human_median"], values["ai_median"],
                values["paired_difference_median"], values["ai_higher_pair_rate"] * 100,
                values["paired_rank_biserial"]))
        lines.append("")
    lines.extend([
        "## 边界",
        "",
        "- 同题同事实由数据验收确认，脚本无法自行证明。",
        "- 样本不足时不得提出新阈值；任何阈值变更仍须通过真人语料看门测试。",
        "- holdout 一经用于调参即失去独立留出性质。",
        "- 分数与效应量不等于法律质量，也不用于识别单篇作者。",
    ])
    return "\n".join(lines) + "\n"


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="本机法律语料配对校准（只读，不自动调参）")
    ap.add_argument("manifest", help="JSONL 配对清单")
    ap.add_argument("--format", choices=("json", "markdown"), default="json")
    ap.add_argument("--out", help="输出文件；缺省写 stdout")
    ap.add_argument("--require-holdout", action="store_true", help="没有 holdout 配对时返回 2")
    args = ap.parse_args(argv)
    try:
        manifest_path = Path(args.manifest).resolve()
        pairs = load_manifest(manifest_path)
        if args.require_holdout and not any(p["split"] == "holdout" for p in pairs):
            raise ValueError("清单没有 holdout 配对")
        forbidden = sg.load_forbidden(sg.DEFAULT_FORBIDDEN)
        report = calibrate(pairs, forbidden)
        report["provenance"] = {
            "manifest_sha256": _sha256(manifest_path),
            "detector_sha256": _sha256(Path(sg.__file__).resolve()),
            "forbidden_sha256": _sha256(sg.DEFAULT_FORBIDDEN) if sg.DEFAULT_FORBIDDEN.exists() else None,
        }
        output = (json.dumps(report, ensure_ascii=False, indent=2) + "\n") if args.format == "json" else render_markdown(report)
        if args.out:
            out = Path(args.out)
            if out.resolve() == manifest_path:
                raise ValueError("输出文件不得覆盖配对清单")
            out.write_text(output, encoding="utf-8")
        else:
            sys.stdout.write(output)
        return 0
    except (ValueError, OSError) as exc:
        print(str(exc), file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
