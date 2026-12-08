#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Unit tests for contract-review/scripts/docx_review_guard.py."""

from __future__ import annotations

import re
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "scripts"))

import docx_review_guard as guard  # noqa: E402

DOC_TEMPLATE = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
            xmlns:w16du="http://schemas.microsoft.com/office/word/2023/wordml/word16du">
  <w:body>
    <w:p>
      <w:ins w:id="1" w:author="Lawyer" w:date="{yc_ins1_date}">
        <w:r><w:t>{yc_ins1_text}</w:t></w:r>
      </w:ins>
      <w:del w:id="2" w:author="Lawyer" w:date="{yc_del2_date}">
        <w:r><w:delText>旧条款</w:delText></w:r>
      </w:del>
      <w:ins w:id="3" w:author="ClientLegal" w:date="2026-11-01T09:15:30Z" w16du:dateUtc="2026-11-01T01:15:30Z">
        <w:r><w:t>客户保留修订</w:t></w:r>
      </w:ins>
    </w:p>
  </w:body>
</w:document>
"""

CMT_TEMPLATE = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:comments xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
            xmlns:w16du="http://schemas.microsoft.com/office/word/2023/wordml/word16du">
  <w:comment w:id="10" w:author="Lawyer" w:date="{yc_cmt1_date}"{yc_cmt1_utc}>
    <w:p><w:r><w:t>{yc_cmt1_text}</w:t></w:r></w:p>
  </w:comment>
  <w:comment w:id="11" w:author="ClientLegal" w:date="2026-11-01T09:20:00Z" w16du:dateUtc="2026-11-01T01:20:00Z">
    <w:p><w:r><w:t>客户既有批注</w:t></w:r></w:p>
  </w:comment>
</w:comments>
"""


def _build_docx(
    path: Path,
    yc_ins1_date: str = "2026-12-07T10:00:00Z",
    yc_del2_date: str = "2026-12-07T10:00:00Z",
    yc_cmt1_date: str = "2026-12-07T10:00:00Z",
    yc_cmt1_utc: str = ' w16du:dateUtc="2026-12-07T02:00:00Z"',
    yc_ins1_text: str = "新增违约责任上限条款。",
    yc_cmt1_text: str = "建议明确违约金比例。",
) -> Path:
    doc_xml = DOC_TEMPLATE.format(
        yc_ins1_date=yc_ins1_date,
        yc_del2_date=yc_del2_date,
        yc_ins1_text=yc_ins1_text,
    )
    cmt_xml = CMT_TEMPLATE.format(
        yc_cmt1_date=yc_cmt1_date,
        yc_cmt1_utc=yc_cmt1_utc,
        yc_cmt1_text=yc_cmt1_text,
    )
    with zipfile.ZipFile(path, "w") as zf:
        zf.writestr("word/document.xml", doc_xml.encode("utf-8"))
        zf.writestr("word/comments.xml", cmt_xml.encode("utf-8"))
    return path


class TestDocxReviewGuard(unittest.TestCase):
    def test_stamp_randomizes_author_only_and_preserves_other_authors(self):
        with tempfile.TemporaryDirectory() as td:
            docx = _build_docx(Path(td) / "sample.docx")
            rc = guard.main([
                "stamp",
                str(docx),
                "--t0", "2026-12-07T10:00:00",
                "--t1", "2026-12-07T10:30:00",
                "--seed", "42",
            ])
            self.assertEqual(rc, 0)

            with zipfile.ZipFile(docx, "r") as zf:
                doc_xml = zf.read("word/document.xml").decode("utf-8")
                cmt_xml = zf.read("word/comments.xml").decode("utf-8")

            # ClientLegal markup must stay byte-identical (both w:date and w16du:dateUtc)
            self.assertIn(
                '<w:ins w:id="3" w:author="ClientLegal" w:date="2026-11-01T09:15:30Z" w16du:dateUtc="2026-11-01T01:15:30Z">',
                doc_xml,
            )
            self.assertIn(
                '<w:comment w:id="11" w:author="ClientLegal" w:date="2026-11-01T09:20:00Z" w16du:dateUtc="2026-11-01T01:20:00Z">',
                cmt_xml,
            )

            # Lawyer comment must have local timestamp (no Z) and no w16du:dateUtc
            m_cmt = re.search(r'<w:comment w:id="10" w:author="Lawyer"([^>]*)>', cmt_xml)
            self.assertIsNotNone(m_cmt)
            self.assertNotIn("dateUtc", m_cmt.group(1))
            m_date = re.search(r'w:date="([^"]*)"', m_cmt.group(1))
            self.assertIsNotNone(m_date)
            self.assertRegex(m_date.group(1), r"^2026-12-07T10:[0-2]\d:\d\d$")

            # Lawyer revisions must be monotonically non-decreasing in [t0, t1]
            d1 = re.search(r'<w:ins w:id="1" w:author="Lawyer" w:date="([^"]*)"', doc_xml).group(1)
            d2 = re.search(r'<w:del w:id="2" w:author="Lawyer" w:date="([^"]*)"', doc_xml).group(1)
            self.assertRegex(d1, r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$")
            self.assertRegex(d2, r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$")
            self.assertLessEqual(d1, d2)

            # Verify must pass
            self.assertEqual(guard.main(["verify", str(docx)]), 0)

    def test_verify_fails_on_utc_z_or_dateutc_on_author_comment(self):
        with tempfile.TemporaryDirectory() as td:
            docx = _build_docx(
                Path(td) / "bad_utc.docx",
                yc_ins1_date="2026-12-07T10:01:00",
                yc_del2_date="2026-12-07T10:02:00",
                yc_cmt1_date="2026-12-07T10:03:00Z",
                yc_cmt1_utc=' w16du:dateUtc="2026-12-07T02:03:00Z"',
            )
            res = guard.verify_docx(docx, "Lawyer")
            self.assertFalse(res["ok"])
            checks = {e["check"] for e in res["errors"]}
            self.assertIn("timestamp_format", checks)
            self.assertIn("no_dateutc_on_author_comments", checks)
            self.assertEqual(guard.main(["verify", str(docx)]), 1)

    def test_verify_fails_on_identical_timestamps(self):
        with tempfile.TemporaryDirectory() as td:
            same = "2026-12-07T10:05:00"
            docx = _build_docx(
                Path(td) / "identical.docx",
                yc_ins1_date=same,
                yc_del2_date=same,
                yc_cmt1_date=same,
                yc_cmt1_utc="",
            )
            res = guard.verify_docx(docx, "Lawyer")
            self.assertFalse(res["ok"])
            checks = {e["check"] for e in res["errors"]}
            self.assertIn("timestamp_distribution", checks)
            self.assertEqual(guard.main(["verify", str(docx)]), 1)

    def test_verify_fails_on_internal_leakage(self):
        with tempfile.TemporaryDirectory() as td:
            docx1 = _build_docx(
                Path(td) / "leak_fact.docx",
                yc_ins1_date="2026-12-07T10:01:00",
                yc_del2_date="2026-12-07T10:02:00",
                yc_cmt1_date="2026-12-07T10:03:00",
                yc_cmt1_utc="",
                yc_cmt1_text="详见 FACT-01，另本次检索未发现反向规定。",
            )
            res = guard.verify_docx(docx1, "Lawyer")
            self.assertFalse(res["ok"])
            leak_errors = [e for e in res["errors"] if e["check"] == "no_internal_leakage"]
            self.assertGreaterEqual(len(leak_errors), 2)
            self.assertEqual(guard.main(["verify", str(docx1)]), 1)


if __name__ == "__main__":
    unittest.main(verbosity=2)
