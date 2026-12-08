#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Deterministic timestamp & hygiene guard for contract-review Word (.docx) deliverables.

Subcommands:
  stamp   Randomize monotonically non-decreasing local wall-clock timestamps
          (YYYY-MM-DDTHH:MM:SS) in [t0, t1] for revisions/comments by --author
          and strip w16du:dateUtc only on --author's tags. Other authors remain
          byte-identical.
  verify  Audit a reviewed .docx for XML validity, timestamp format,
          absence of w16du:dateUtc on --author comments, timestamp spread,
          monotonicity by w:id, and internal leakage terms.
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import random
import re
import shutil
import sys
import tempfile
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path

TS_FMT = "%Y-%m-%dT%H:%M:%S"
TS_RE = re.compile(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$")

W_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"

INS_DEL_TAG_RE = re.compile(r"<w:(ins|del)\b([^>]*?)(/?)>")
COMMENT_TAG_RE = re.compile(r"<w:comment\b([^>]*?)(/?)>")
ATTR_RE = re.compile(r'([A-Za-z_][\w:.-]*)\s*=\s*"([^"]*)"')
DATE_ATTR_RE = re.compile(r'(\bw:date\s*=\s*)"([^"]*)"')
DATEUTC_ATTR_RE = re.compile(r'\s+\bw16du:dateUtc\s*=\s*"[^"]*"')

LEAKAGE_PATTERNS: list[tuple[str, re.Pattern[str]]] = [
    ("FACT-ID", re.compile(r"\bFACT-\d+")),
    ("ISS-ID", re.compile(r"\bISS-\d+")),
    ("RA-ID", re.compile(r"\bRA-\d+")),
    ("AA-ID", re.compile(r"\bAA-\d+")),
    ("本次检索未发现", re.compile(r"本次检索未发现")),
    ("未核验到", re.compile(r"未核验到")),
    ("核验口径", re.compile(r"核验口径")),
    ("style_guard", re.compile(r"style_guard")),
    ("lawdesk-drafting", re.compile(r"lawdesk-drafting")),
    ("lawdesk-casebench", re.compile(r"lawdesk-casebench")),
]


def _parse_local_ts(raw: str) -> dt.datetime:
    if not TS_RE.match(raw):
        raise ValueError(
            f"Timestamp '{raw}' must match YYYY-MM-DDTHH:MM:SS (local wall-clock, no Z or offset)."
        )
    return dt.datetime.strptime(raw, TS_FMT)


def _extract_attrs(attr_str: str) -> dict[str, str]:
    return {m.group(1): m.group(2) for m in ATTR_RE.finditer(attr_str)}


def _rewrite_tag_attrs(attr_str: str, new_ts: str) -> str:
    updated = DATEUTC_ATTR_RE.sub("", attr_str)
    if DATE_ATTR_RE.search(updated):
        updated = DATE_ATTR_RE.sub(rf'\g<1>"{new_ts}"', updated, count=1)
    else:
        updated = updated.rstrip() + f' w:date="{new_ts}"'
    return updated


def _stamp_xml_part(
    xml_text: str,
    tag_re: re.Pattern[str],
    author: str,
    t0: dt.datetime,
    t1: dt.datetime,
    rng: random.Random,
) -> tuple[str, int]:
    matches: list[tuple[int, int]] = []
    for idx, m in enumerate(tag_re.finditer(xml_text)):
        attr_str = m.group(2) if tag_re is INS_DEL_TAG_RE else m.group(1)
        attrs = _extract_attrs(attr_str)
        if attrs.get("w:author") == author:
            try:
                wid = int(attrs.get("w:id", "0"))
            except ValueError:
                wid = 0
            matches.append((wid, idx))

    if not matches:
        return xml_text, 0

    delta_sec = (t1 - t0).total_seconds()
    raw_times = sorted(
        t0 + dt.timedelta(seconds=rng.random() * delta_sec) for _ in matches
    )
    # Sort match indices by (w:id, occurrence_index) so w:id ascending gets non-decreasing times.
    ordered = sorted(matches, key=lambda pair: (pair[0], pair[1]))
    ts_by_occ_idx = {
        occ_idx: raw_times[rank].strftime(TS_FMT)
        for rank, (_, occ_idx) in enumerate(ordered)
    }

    occ_counter = -1

    def _replace(m: re.Match[str]) -> str:
        nonlocal occ_counter
        occ_counter += 1
        if occ_counter not in ts_by_occ_idx:
            return m.group(0)
        new_ts = ts_by_occ_idx[occ_counter]
        if tag_re is INS_DEL_TAG_RE:
            kind, attr_str, slash = m.group(1), m.group(2), m.group(3)
            return f"<w:{kind}{_rewrite_tag_attrs(attr_str, new_ts)}{slash}>"
        attr_str, slash = m.group(1), m.group(2)
        return f"<w:comment{_rewrite_tag_attrs(attr_str, new_ts)}{slash}>"

    new_xml = tag_re.sub(_replace, xml_text)
    return new_xml, len(matches)


def cmd_stamp(args: argparse.Namespace) -> int:
    src = Path(args.docx)
    if not src.is_file():
        print(f"ERROR: file not found: {src}", file=sys.stderr)
        return 1

    t0 = _parse_local_ts(args.t0)
    t1 = _parse_local_ts(args.t1) if args.t1 else dt.datetime.now().replace(microsecond=0)
    if t1 < t0:
        print(f"ERROR: --t1 ({t1.strftime(TS_FMT)}) is earlier than --t0 ({t0.strftime(TS_FMT)}).", file=sys.stderr)
        return 1

    rng = random.Random(args.seed)
    out_path = Path(args.out) if args.out else src
    out_path.parent.mkdir(parents=True, exist_ok=True)

    rev_count = 0
    cmt_count = 0

    fd, tmp_name = tempfile.mkstemp(prefix="docx_guard_", suffix=".docx", dir=str(out_path.parent))
    os.close(fd)
    tmp_path = Path(tmp_name)
    try:
        with zipfile.ZipFile(src, "r") as zin, zipfile.ZipFile(tmp_path, "w") as zout:
            for item in zin.infolist():
                data = zin.read(item.filename)
                if item.filename == "word/document.xml":
                    text = data.decode("utf-8")
                    text, rev_count = _stamp_xml_part(text, INS_DEL_TAG_RE, args.author, t0, t1, rng)
                    data = text.encode("utf-8")
                elif item.filename == "word/comments.xml":
                    text = data.decode("utf-8")
                    text, cmt_count = _stamp_xml_part(text, COMMENT_TAG_RE, args.author, t0, t1, rng)
                    data = text.encode("utf-8")
                new_info = zipfile.ZipInfo(filename=item.filename, date_time=item.date_time)
                new_info.compress_type = item.compress_type
                new_info.external_attr = item.external_attr
                zout.writestr(new_info, data)
        shutil.move(str(tmp_path), str(out_path))
    finally:
        if tmp_path.exists():
            tmp_path.unlink(missing_ok=True)

    print(
        f"STAMPED: {out_path} | author={args.author} | "
        f"revisions={rev_count} | comments={cmt_count} | "
        f"window=[{t0.strftime(TS_FMT)}, {t1.strftime(TS_FMT)}]"
    )
    return 0


def _local_name(tag: str) -> str:
    return tag.split("}", 1)[1] if "}" in tag else tag


def _w_attr(elem: ET.Element, name: str) -> str | None:
    return elem.attrib.get(f"{{{W_NS}}}{name}") or elem.attrib.get(f"w:{name}")


def _has_date_utc(elem: ET.Element) -> bool:
    return any(_local_name(k) == "dateUtc" for k in elem.attrib)


def _check_monotonic(part_name: str, items: list[tuple[int, str]], warnings: list[str]) -> None:
    if len(items) < 2:
        return
    ordered = sorted(items, key=lambda x: x[0])
    prev_id, prev_ts = ordered[0]
    for wid, ts in ordered[1:]:
        if TS_RE.match(prev_ts) and TS_RE.match(ts) and ts < prev_ts:
            warnings.append(
                f"{part_name}: timestamp decreased from w:id={prev_id} ({prev_ts}) to w:id={wid} ({ts})"
            )
        prev_id, prev_ts = wid, ts


def verify_docx(docx_path: Path, author: str) -> dict:
    errors: list[dict] = []
    warnings: list[str] = []
    stats = {
        "author": author,
        "author_revisions": 0,
        "author_comments": 0,
        "other_author_markup": 0,
    }
    author_timestamps: list[str] = []

    if not docx_path.is_file():
        errors.append({"check": "file_exists", "detail": f"File not found: {docx_path}"})
        return {"ok": False, "errors": errors, "warnings": warnings, "stats": stats}

    try:
        with zipfile.ZipFile(docx_path, "r") as zf:
            names = set(zf.namelist())
            if "word/document.xml" not in names:
                errors.append({"check": "xml_valid", "detail": "Missing word/document.xml"})
                return {"ok": False, "errors": errors, "warnings": warnings, "stats": stats}

            parts_to_parse = ["word/document.xml"]
            if "word/comments.xml" in names:
                parts_to_parse.append("word/comments.xml")

            parsed: dict[str, ET.Element] = {}
            for part in parts_to_parse:
                try:
                    parsed[part] = ET.fromstring(zf.read(part))
                except ET.ParseError as exc:
                    errors.append({"check": "xml_valid", "detail": f"{part} invalid XML: {exc}"})

            if errors:
                return {"ok": False, "errors": errors, "warnings": warnings, "stats": stats}

            # Check document.xml (w:ins / w:del)
            doc_root = parsed["word/document.xml"]
            doc_id_ts: list[tuple[int, str]] = []
            for elem in doc_root.iter():
                lname = _local_name(elem.tag)
                if lname not in ("ins", "del"):
                    continue
                elem_author = _w_attr(elem, "author")
                if elem_author != author:
                    stats["other_author_markup"] += 1
                    continue
                stats["author_revisions"] += 1
                wid_raw = _w_attr(elem, "id") or "0"
                wdate = _w_attr(elem, "date") or ""
                if not TS_RE.match(wdate):
                    errors.append({
                        "check": "timestamp_format",
                        "detail": f"word/document.xml w:{lname} w:id={wid_raw} invalid w:date='{wdate}'",
                    })
                else:
                    author_timestamps.append(wdate)
                    try:
                        doc_id_ts.append((int(wid_raw), wdate))
                    except ValueError:
                        pass
                if lname == "ins":
                    text = "".join(elem.itertext())
                    for label, pat in LEAKAGE_PATTERNS:
                        if pat.search(text):
                            errors.append({
                                "check": "no_internal_leakage",
                                "detail": f"word/document.xml w:ins w:id={wid_raw} contains '{label}'",
                            })
            _check_monotonic("word/document.xml", doc_id_ts, warnings)

            # Check comments.xml (w:comment)
            if "word/comments.xml" in parsed:
                cmt_root = parsed["word/comments.xml"]
                cmt_id_ts: list[tuple[int, str]] = []
                for elem in cmt_root.iter():
                    if _local_name(elem.tag) != "comment":
                        continue
                    elem_author = _w_attr(elem, "author")
                    if elem_author != author:
                        stats["other_author_markup"] += 1
                        continue
                    stats["author_comments"] += 1
                    wid_raw = _w_attr(elem, "id") or "0"
                    wdate = _w_attr(elem, "date") or ""
                    if not TS_RE.match(wdate):
                        errors.append({
                            "check": "timestamp_format",
                            "detail": f"word/comments.xml w:comment w:id={wid_raw} invalid w:date='{wdate}'",
                        })
                    else:
                        author_timestamps.append(wdate)
                        try:
                            cmt_id_ts.append((int(wid_raw), wdate))
                        except ValueError:
                            pass
                    if _has_date_utc(elem):
                        errors.append({
                            "check": "no_dateutc_on_author_comments",
                            "detail": f"word/comments.xml w:comment w:id={wid_raw} has w16du:dateUtc",
                        })
                    text = "".join(elem.itertext())
                    for label, pat in LEAKAGE_PATTERNS:
                        if pat.search(text):
                            errors.append({
                                "check": "no_internal_leakage",
                                "detail": f"word/comments.xml w:comment w:id={wid_raw} contains '{label}'",
                            })
                _check_monotonic("word/comments.xml", cmt_id_ts, warnings)

            total_author_items = stats["author_revisions"] + stats["author_comments"]
            if total_author_items >= 3 and len(author_timestamps) >= 3 and len(set(author_timestamps)) <= 1:
                errors.append({
                    "check": "timestamp_distribution",
                    "detail": (
                        f"All {len(author_timestamps)} author markup items share identical timestamp "
                        f"'{author_timestamps[0]}'."
                    ),
                })

    except zipfile.BadZipFile as exc:
        errors.append({"check": "xml_valid", "detail": f"Invalid .docx zip archive: {exc}"})

    return {
        "ok": len(errors) == 0,
        "errors": errors,
        "warnings": warnings,
        "stats": stats,
    }


def cmd_verify(args: argparse.Namespace) -> int:
    result = verify_docx(Path(args.docx), args.author)
    if args.json:
        print(json.dumps(result, ensure_ascii=False, indent=2))
    else:
        s = result["stats"]
        status = "PASS" if result["ok"] else "FAIL"
        print(
            f"{status}: {args.docx} | author={s['author']} | "
            f"revisions={s['author_revisions']} | comments={s['author_comments']} | "
            f"other_author={s['other_author_markup']}"
        )
        for err in result["errors"]:
            print(f"  [ERROR:{err['check']}] {err['detail']}")
        for warn in result["warnings"]:
            print(f"  [WARN:timestamp_monotonic] {warn}")
    return 0 if result["ok"] else 1


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="Word review timestamp & hygiene guard.")
    sub = parser.add_subparsers(dest="command", required=True)

    p_stamp = sub.add_parser("stamp", help="Assign realistic local timestamps to author revisions/comments.")
    p_stamp.add_argument("docx", help="Path to target .docx file.")
    p_stamp.add_argument("--t0", required=True, help="Start local timestamp (YYYY-MM-DDTHH:MM:SS).")
    p_stamp.add_argument("--t1", default=None, help="End local timestamp (default: now).")
    p_stamp.add_argument("--author", default="Lawyer", help="Target w:author (default: Lawyer).")
    p_stamp.add_argument("--out", default=None, help="Output .docx path (default: replace in-place).")
    p_stamp.add_argument("--seed", type=int, default=None, help="Optional RNG seed for reproducibility.")
    p_stamp.set_defaults(func=cmd_stamp)

    p_verify = sub.add_parser("verify", help="Verify XML validity, timestamps, and internal leakage.")
    p_verify.add_argument("docx", help="Path to .docx file to audit.")
    p_verify.add_argument("--author", default="Lawyer", help="Target w:author (default: Lawyer).")
    p_verify.add_argument("--json", action="store_true", help="Emit JSON report.")
    p_verify.set_defaults(func=cmd_verify)
    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    return args.func(args)


if __name__ == "__main__":
    raise SystemExit(main())
