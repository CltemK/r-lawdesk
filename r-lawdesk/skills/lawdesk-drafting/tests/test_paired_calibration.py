#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""paired_calibration 的纯标准库回归测试；合成稿只验证计算，不构成真实校准。"""

from __future__ import annotations

import contextlib
import io
import json
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "scripts"))

import paired_calibration as pc  # noqa: E402


HUMAN = "双方签订的合同约定付款期限。现有送货单与对账函相互印证，买方应按约支付剩余价款。"
AI = "在当今时代，随着交易数字化不断发展，企业应当重视合同管理。这不仅关系付款，更关系合规闭环。"


class TestPairedCalibration(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        for name, text in (("facts.md", "共同事实包"), ("human.md", HUMAN), ("ai.md", AI)):
            (self.root / name).write_text(text, encoding="utf-8")

    def tearDown(self):
        self.tmp.cleanup()

    def row(self, pair_id="p1", matter_id="m1", split="dev"):
        return {
            "pair_id": pair_id, "matter_id": matter_id, "split": split,
            "profile": "client", "doc_type": "备忘录", "facts": "facts.md",
            "human": "human.md", "ai": "ai.md", "same_topic_facts": True,
        }

    def manifest(self, rows):
        path = self.root / "pairs.jsonl"
        path.write_text("\n".join(json.dumps(r, ensure_ascii=False) for r in rows) + "\n", encoding="utf-8")
        return path

    def test_manifest_loads_confirmed_relative_pairs(self):
        path = self.manifest([self.row()])
        rows = pc.load_manifest(path)
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]["human"], self.root / "human.md")

    def test_manifest_rejects_unconfirmed_pairs_and_split_leakage(self):
        bad = self.row()
        bad["same_topic_facts"] = False
        with self.assertRaises(ValueError):
            pc.load_manifest(self.manifest([bad]))
        with self.assertRaises(ValueError):
            pc.load_manifest(self.manifest([
                self.row("p1", "same-matter", "dev"),
                self.row("p2", "same-matter", "holdout"),
            ]))

    def test_manifest_rejects_missing_files_and_duplicate_ids(self):
        missing = self.row()
        missing["ai"] = "missing.md"
        with self.assertRaises(ValueError):
            pc.load_manifest(self.manifest([missing]))
        with self.assertRaises(ValueError):
            pc.load_manifest(self.manifest([self.row(), self.row()]))

    def test_rank_biserial_handles_direction_ties_and_zero(self):
        self.assertEqual(pc.paired_rank_biserial([1, 2, -1]), 0.5)
        self.assertEqual(pc.paired_rank_biserial([0, 0]), None)
        self.assertEqual(pc.paired_rank_biserial([-1, -2]), -1.0)

    def test_synthetic_pairs_produce_reproducible_descriptive_report(self):
        pairs = [
            pc.load_manifest(self.manifest([self.row()]))[0],
            pc.load_manifest(self.manifest([self.row("p2", "m2", "holdout")]))[0],
        ]
        first = pc.calibrate(pairs)
        second = pc.calibrate(pairs)
        self.assertEqual(first, second)
        self.assertEqual(first["pair_count"], 2)
        self.assertEqual(first["splits"], {"dev": 1, "holdout": 1})
        self.assertFalse(first["interpretation"]["auto_apply"])
        for group in first["groups"].values():
            self.assertEqual(group["sample_status"], "insufficient_for_threshold_proposal")
            self.assertIn("ai_tell_score", group["features"])
        markdown = pc.render_markdown(first)
        self.assertIn("不自动修改检测器", markdown)
        self.assertNotIn(AI, markdown)

    def test_require_holdout_fails_closed(self):
        path = self.manifest([self.row()])
        stderr = io.StringIO()
        with contextlib.redirect_stderr(stderr):
            rc = pc.main([str(path), "--require-holdout"])
        self.assertEqual(rc, 2)
        self.assertIn("没有 holdout", stderr.getvalue())


if __name__ == "__main__":
    unittest.main(verbosity=2)
