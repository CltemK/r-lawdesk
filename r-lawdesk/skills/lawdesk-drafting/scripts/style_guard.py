#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""style_guard v2.5 —— 中文法律写作去 AI 味与体例统一检测引擎。

架构：单一检测引擎（无外部依赖，纯 Python 标准库，不联网、不上传文本）。
四档 profile，与 style/00-目标识别.md 与 style/03-去AI味守则.md 一一对应：
  client     —— T1-B 商业/常法对外文书（意见书、备忘录、方案、报告、审查意见）
                默认档；兼容所有既有 --profile client 调用；分号上限放宽至 8/千字。
  litigation —— T1-A 诉讼文书（起诉状、答辩状、代理词、执行申请）
                严格沿用裁判文书 DNA（分号 ≤4/千字、破折号归零、加粗 ≤0.5）。
  chat       —— T1-C 微信/邮件即时沟通
                不限制「我/你/您」与分号，专检电报式起手、冒号标签体、机械序数、
                作业自证腔与咨询黑话。
  public     —— T2 公众号文章（基准：中伦视界 DNA）

用法：
  python style_guard.py <文件> [--profile client|litigation|chat|public]
  python style_guard.py <文件> --json           # 输出结构化 JSON
  python style_guard.py <文件> --clean          # 字符层清洗输出到 stdout
  python style_guard.py <文件> --quiet          # 精简输出
  python style_guard.py <文件> --gate 40        # 指定分数闸门（默认 40）
  python style_guard.py <文件> --score-only     # 退出码仅判分数，不判纪律项
  python style_guard.py <文件> --rename-candidates  # 只输出称谓/同义重命名候选 JSON
  python style_guard.py <文件> --review review.json --json  # 并入模型复核结果

X = 非 AI 判据（不据此改稿）；F = 模型指纹（仅参照）。二者均不计分，
也不改变 dna_check 的 hard/ref 纪律。语义候选只供模型复核，不自动统一称谓。

退出码：0 = 通过；1 = 分数超过闸门 或 纪律项存在超限（--score-only 时仅判分数）；2 = 读取/复核文件失败。
"""

from __future__ import annotations

import argparse
import html as _html
import json
import re
import sys
import unicodedata
import xml.etree.ElementTree as ET
import zipfile
from collections import Counter
from pathlib import Path

if sys.version_info < (3, 9):
    sys.exit("需要 Python 3.9 或更高版本")

HERE = Path(__file__).resolve().parent
DEFAULT_FORBIDDEN = HERE.parent / "references" / "forbidden-expressions.md"

_SCAN_CAP = 400_000          # 最多扫描 40 万字符
_MAX_SAMPLES = 4
_SCORE_MIN_CHARS = 120       # 低于此字数不给高置信分
_CONFIDENCE_FLOOR = 400
_CONFIDENCE_SOLID = 1200
_CONTENT_CAP = 80.0
_RHYTHM_CAP = 24.0
_VOCAB_CAP = 18.0
_VOCAB_FLOOR = 3.0
_VOCAB_SLOPE = 0.6

_RENAME_SCHEMA = "style-guard-rename-candidates/v1"
_REVIEW_SCHEMA = "style-guard-review/v1"
_MAX_RENAME_CANDIDATES = 50
_MAX_RENAME_OCCURRENCES = 5
_RENAME_VERDICTS = {"same_entity", "same_concept", "distinct", "uncertain"}
_RENAME_ACTIONS = {"keep", "align", "manual"}
_MODEL_FINGERPRINT_KEYS = {"model_dialect"}
_X_REVIEWABLE_KEYS = {"rule_of_three", "self_qa", "formulaic_headings", "transition_cluster"}

_HAN = re.compile(r"[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]")
_LATIN_WORD = re.compile(r"[A-Za-z][A-Za-z'\-]*")

_W_NS = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"


# ============================================================================
# 一、文本读取与保护层（含 .docx 正文真实加粗统计）
# ============================================================================

def _extract_docx_with_meta(path: Path) -> tuple[str, str, dict]:
    """解析 docx：提取段落文本，同时准确统计正文（非标题）中的真实 <w:b/> 加粗次数。"""
    meta = {"docx_bold_runs": 0, "docx_headings": 0}
    try:
        with zipfile.ZipFile(path) as zf:
            xml_bytes = zf.read("word/document.xml")
        root = ET.fromstring(xml_bytes)
        body = root.find(f"{_W_NS}body")
        if body is None:
            return "", "docx 无 body 节点", meta

        para_lines: list[str] = []

        def process_p(p_elem: ET.Element, in_table: bool = False) -> None:
            ppr = p_elem.find(f"{_W_NS}pPr")
            style_val = ""
            if ppr is not None:
                ps = ppr.find(f"{_W_NS}pStyle")
                if ps is not None:
                    style_val = (ps.attrib.get(f"{_W_NS}val") or "").lower()
            is_heading = (
                "heading" in style_val
                or "title" in style_val
                or "标题" in style_val
                or style_val in ("1", "2", "3", "4")
            )
            if is_heading:
                meta["docx_headings"] += 1

            parts: list[str] = []
            prev_bold = False
            bold_spans_in_p = 0
            p_han = 0
            for r in p_elem.iter(f"{_W_NS}r"):
                t_buf = []
                for child in r:
                    if child.tag == f"{_W_NS}t" and child.text:
                        t_buf.append(child.text)
                    elif child.tag == f"{_W_NS}tab":
                        t_buf.append("\t")
                    elif child.tag == f"{_W_NS}br":
                        t_buf.append("\n")
                r_text = "".join(t_buf)
                if not r_text:
                    continue
                parts.append(r_text)
                if not is_heading and not in_table:
                    rpr = r.find(f"{_W_NS}rPr")
                    is_bold = False
                    if rpr is not None:
                        b = rpr.find(f"{_W_NS}b")
                        if b is not None:
                            val = (b.attrib.get(f"{_W_NS}val") or "1").lower()
                            is_bold = val not in ("0", "false", "off", "none")
                    if is_bold and r_text.strip():
                        if not prev_bold:
                            bold_spans_in_p += 1
                        prev_bold = True
                    elif r_text.strip():
                        prev_bold = False
                    p_han += len(_HAN.findall(r_text))

            line = "".join(parts).strip()
            if line:
                para_lines.append(line)
                # 整段加粗的短行（如未套 Heading 样式的小标题、抬头）不计为正文行内加粗
                if not is_heading and not in_table and bold_spans_in_p > 0:
                    if not (bold_spans_in_p == 1 and p_han <= 22):
                        meta["docx_bold_runs"] += bold_spans_in_p

        for child in body:
            if child.tag == f"{_W_NS}p":
                process_p(child, in_table=False)
            elif child.tag == f"{_W_NS}tbl":
                for p in child.iter(f"{_W_NS}p"):
                    process_p(p, in_table=True)

        return "\n".join(para_lines), "docx(document.xml)", meta
    except Exception as exc:  # noqa: BLE001
        return "", f"无法读取 docx：{exc}", meta


def extract_text_with_meta(path: Path) -> tuple[str, str, dict]:
    """返回 (正文, 读取说明, 格式元数据)。"""
    suffix = path.suffix.lower()
    if suffix in (".docx", ".docm"):
        return _extract_docx_with_meta(path)
    if suffix in (".html", ".htm"):
        raw = path.read_text(encoding="utf-8", errors="replace")
        raw = re.sub(r"(?is)<(script|style)[^>]*>.*?</\1>", " ", raw)
        bold_n = len(re.findall(r"(?is)<(?:strong|b)\b[^>]*>.*?</(?:strong|b)>", raw))
        raw = re.sub(r"(?i)</(p|div|h[1-6]|li|tr|br)>", "\n", raw)
        raw = re.sub(r"<[^>]+>", "", raw)
        return _html.unescape(raw), "html", {"html_bold_tags": bold_n}
    if suffix in (".pdf", ".rtf", ".doc"):
        return "", f"不支持直接读取 {suffix}（先转为 .md/.docx）", {}
    try:
        return path.read_text(encoding="utf-8", errors="replace"), "text", {}
    except Exception as exc:  # noqa: BLE001
        return "", f"无法读取：{exc}", {}


def extract_text(path: Path) -> tuple[str, str]:
    """向后兼容接口：返回 (正文, 读取说明)。"""
    txt, note, _ = extract_text_with_meta(path)
    return txt, note


_CODE_FENCE = re.compile(r"```.*?```|~~~.*?~~~", re.S)
_INLINE_CODE = re.compile(r"`[^`\n]+`")
_URL = re.compile(r"https?://\S+")
_VERBATIM = re.compile(
    r"《[^》]{2,60}》"
    r"|[（(]\s*\d{4}\s*[）)][^，。；\s]{0,20}号"
    r"|\d{4}\s*年\s*第?\s*\d+\s*号"
)
# Markdown 表格与渲染器指令行（@letterhead/@meta/@to/@sign）不作为散文句式统计
_DIRECTIVE_LINE = re.compile(r"(?m)^\s*@(?:letterhead|runninghead|to|meta|sign(?:-default)?)\b.*$")
_MD_TABLE_SEP = re.compile(r"(?m)^\s*\|?(?:\s*:?-+:?\s*\|)+\s*:?-+:?\s*\|?\s*$")


def protect_spans(text: str) -> str:
    """把代码、链接替换为等长占位，避免污染句式统计。"""
    def blank(m: re.Match[str]) -> str:
        s = m.group(0)
        return "\u3000" * len(s) if _HAN.search(s) else " " * len(s)
    text = _CODE_FENCE.sub(blank, text)
    text = _INLINE_CODE.sub(blank, text)
    text = _URL.sub(blank, text)
    return text


def strip_markup(text: str) -> str:
    """去 Markdown 构件与渲染器控制行，保留文字。"""
    text = _DIRECTIVE_LINE.sub("", text)
    text = _MD_TABLE_SEP.sub("", text)
    text = re.sub(r"(?m)^\s{0,3}#{1,6}\s*", "", text)
    text = re.sub(r"(?m)^\s{0,3}>\s?", "", text)
    text = re.sub(r"(?m)^\s{0,3}[-*+]\s+", "", text)
    text = re.sub(r"(?m)^\s{0,3}\d+[.、]\s+", "", text)
    text = re.sub(r"(?m)^\s*[-=*_]{3,}\s*$", "", text)
    text = re.sub(r"!\[[^\]]*\]\([^)]*\)", " ", text)
    text = re.sub(r"\[([^\]]*)\]\([^)]*\)", r"\1", text)
    return text


def split_sentences(text: str) -> list[str]:
    parts: list[str] = []
    for line in text.split("\n"):
        line = line.strip()
        if not line:
            continue
        buf = ""
        for ch in line:
            buf += ch
            if ch in "。！？；!?;":
                parts.append(buf)
                buf = ""
        if buf.strip():
            parts.append(buf)
    return [p for p in parts if han_count(p) >= 2 or _LATIN_WORD.search(p)]


def han_count(s: str) -> int:
    return len(_HAN.findall(s))


def char_count(s: str) -> int:
    return han_count(s) + len(_LATIN_WORD.findall(s))


def paragraphs(text: str) -> list[str]:
    out = []
    for block in re.split(r"\n\s*\n|\n", text):
        b = block.strip()
        if b and char_count(b) >= 8:
            out.append(b)
    return out


# ============================================================================
# 称谓变化候选与人工/模型复核（只提候选，不在本地作语义归并）
# ============================================================================

_ALIAS_DEF_RE = re.compile(
    r"(?P<full>[\u3400-\u9fffA-Za-z0-9·\-]{2,50}?"
    r"(?:有限责任公司|股份有限公司|有限公司|公司|集团|人民法院|仲裁委员会|律师事务所|合同|协议|项目))"
    r"[（(]\s*(?:以下简称|下称|简称|以下称)\s*[“\"「]?"
    r"(?P<alias>[\u3400-\u9fffA-Za-z0-9·\-]{1,30}?)[”\"」]?\s*[）)]"
)
_TITLE_ALIAS_RE = re.compile(
    r"《(?P<full>[^》\n]{2,60})》\s*[（(]\s*(?:以下简称|下称|简称|以下称)\s*"
    r"[“\"「]?(?P<alias>[\u3400-\u9fffA-Za-z0-9·\-]{1,30}?)[”\"」]?\s*[）)]"
)
_RENAME_RE = re.compile(
    r"(?P<old>[^，。；：\n（）()“”\"]{2,40}?)(?:更名为|改称|现名为|现称为)"
    r"[“\"「]?(?P<new>[\u3400-\u9fffA-Za-z0-9·\-]{1,40}?)[”\"」]?(?=[，。；：\n]|$)"
)
_ENTITY_RE = re.compile(
    r"[\u3400-\u9fffA-Za-z0-9·\-]{2,40}?"
    r"(?:有限责任公司|股份有限公司|有限公司|公司|集团|人民法院|仲裁委员会|律师事务所)"
)
_ENTITY_SUFFIX_RE = re.compile(
    r"(?:有限责任公司|股份有限公司|有限公司|公司|集团|人民法院|仲裁委员会|律师事务所)$"
)
_PARTY_PREFIX_RE = re.compile(
    r"^(?:原告|被告|第三人|申请人|被申请人|上诉人|被上诉人|答辩人|委托人|受托人)[与和及]?"
)


def _clean_candidate_term(term: str) -> str:
    term = term.strip(" \t，。；：、（）()《》“”\"'")
    term = _PARTY_PREFIX_RE.sub("", term)
    term = re.sub(r"(?:随后|后来|嗣后)$", "", term)
    for sep in ("依据", "根据", "由"):
        if sep in term:
            term = term.rsplit(sep, 1)[-1]
    return term.strip(" \t，。；：、（）()《》“”\"'")


def _entity_core(term: str) -> str:
    return _ENTITY_SUFFIX_RE.sub("", term).strip()


def _rename_occurrences(paras: list[str], term_a: str, term_b: str) -> list[dict]:
    occurrences: list[dict] = []
    for p_no, para in enumerate(paras, 1):
        if term_a not in para and term_b not in para:
            continue
        sentence_no = 0
        for s_no, sent in enumerate(split_sentences(para), 1):
            if term_a in sent or term_b in sent:
                sentence_no = s_no
                break
        occurrences.append({
            "paragraph": p_no,
            "sentence": sentence_no or None,
            "context": para[:260],
        })
        if len(occurrences) >= _MAX_RENAME_OCCURRENCES:
            break
    return occurrences


def extract_rename_candidates(text: str, fmt: str = "text") -> dict:
    """抽取可能的同义重命名/称谓变化，不断言候选双方指向同一对象。"""
    raw = strip_page_furniture(text[:_SCAN_CAP])
    prose = strip_markup(protect_spans(raw))
    paras = paragraphs(prose)
    pairs: list[tuple[str, str, str, str]] = []
    seen: set[tuple[str, str]] = set()

    def add(a: str, b: str, rule: str, direction: str = "undetermined") -> None:
        a, b = _clean_candidate_term(a), _clean_candidate_term(b)
        if not (2 <= len(a) <= 60 and 1 <= len(b) <= 40) or a == b:
            return
        key = (a, b)
        if key in seen or (b, a) in seen:
            return
        seen.add(key)
        pairs.append((a, b, rule, direction))

    for match in _ALIAS_DEF_RE.finditer(prose):
        add(match.group("full"), match.group("alias"), "explicit_defined_alias", "a_to_b")
    for match in _TITLE_ALIAS_RE.finditer(prose):
        add(match.group("full"), match.group("alias"), "explicit_defined_alias", "a_to_b")
    for match in _RENAME_RE.finditer(prose):
        add(match.group("old"), match.group("new"), "explicit_rename", "a_to_b")

    # 未明示定义的全称变体只作为候选。核心名称过短或互相不包含时不配对。
    entities = list(dict.fromkeys(_clean_candidate_term(m.group(0)) for m in _ENTITY_RE.finditer(prose)))
    entities = [e for e in entities if len(e) >= 4]
    for i, a in enumerate(entities):
        core_a = _entity_core(a)
        for b in entities[i + 1:]:
            core_b = _entity_core(b)
            if min(len(core_a), len(core_b)) < 2 or core_a == core_b:
                continue
            if core_a in core_b or core_b in core_a:
                add(a, b, "possible_entity_name_variant")

    candidates: list[dict] = []
    for a, b, rule, direction in pairs[:_MAX_RENAME_CANDIDATES]:
        candidates.append({
            "candidate_id": "RC%04d" % (len(candidates) + 1),
            "candidate_type": "unknown",
            "term_a": a,
            "term_b": b,
            "detection_rule": rule,
            "direction": direction,
            "occurrences": _rename_occurrences(paras, a, b),
            "needs_model_review": True,
        })
    return {
        "schema_version": _RENAME_SCHEMA,
        "format": fmt,
        "candidates": candidates,
        "truncated": len(pairs) > _MAX_RENAME_CANDIDATES,
        "review_protocol": {
            "verdict": sorted(_RENAME_VERDICTS),
            "action": sorted(_RENAME_ACTIONS),
            "rule": "只按上下文判断；distinct=keep，uncertain=manual；align 时 canonical 只能是原候选词。",
        },
    }


def load_review(path: Path) -> dict:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, UnicodeError, json.JSONDecodeError) as exc:
        raise ValueError("无法读取复核文件：%s" % exc) from exc
    if not isinstance(data, dict):
        raise ValueError("复核文件必须是 JSON 对象")
    schema = data.get("schema_version")
    if schema is not None and schema != _REVIEW_SCHEMA:
        raise ValueError("不支持的复核文件 schema_version：%s" % schema)
    for key in ("rename_reviews", "pattern_reviews"):
        if key in data and not isinstance(data[key], list):
            raise ValueError("%s 必须是数组" % key)
    return data


def apply_rename_review(candidates: dict, review: dict) -> dict:
    """校验并合并模型复核；不改写正文，也不接受候选词之外的新规范称谓。"""
    if candidates.get("schema_version") != _RENAME_SCHEMA:
        raise ValueError("候选文件 schema_version 不正确")
    entries = (review or {}).get("rename_reviews", [])
    by_id = {c["candidate_id"]: c for c in candidates.get("candidates", [])}
    if len(by_id) != len(candidates.get("candidates", [])):
        raise ValueError("候选 ID 重复")
    out = json.loads(json.dumps(candidates, ensure_ascii=False))
    out_by_id = {c["candidate_id"]: c for c in out["candidates"]}
    seen: set[str] = set()
    for entry in entries:
        if not isinstance(entry, dict):
            raise ValueError("rename_reviews 的每一项必须是对象")
        cid = entry.get("candidate_id")
        if cid not in by_id or cid in seen:
            raise ValueError("未知或重复的候选 ID：%s" % cid)
        seen.add(cid)
        verdict, action = entry.get("verdict"), entry.get("action")
        reason = str(entry.get("reason") or "").strip()
        if verdict not in _RENAME_VERDICTS or action not in _RENAME_ACTIONS:
            raise ValueError("候选 %s 的 verdict/action 不合法" % cid)
        if not reason:
            raise ValueError("候选 %s 缺少复核理由" % cid)
        if verdict == "distinct" and action != "keep":
            raise ValueError("候选 %s 判为 distinct 时只能 keep" % cid)
        if verdict == "uncertain" and action != "manual":
            raise ValueError("候选 %s 判为 uncertain 时必须 manual" % cid)
        if action == "align" and verdict not in ("same_entity", "same_concept"):
            raise ValueError("候选 %s 只有同一对象/概念才可 align" % cid)
        canonical = entry.get("canonical")
        candidate = by_id[cid]
        if action == "align" and canonical not in (candidate["term_a"], candidate["term_b"]):
            raise ValueError("候选 %s 的 canonical 必须取自原候选词" % cid)
        out_by_id[cid]["review"] = {
            "verdict": verdict,
            "action": action,
            "canonical": canonical if action == "align" else None,
            "reason": reason,
        }
    findings: list[dict] = []
    for candidate in out["candidates"]:
        result = candidate.get("review")
        if not result or result["action"] == "keep":
            continue
        findings.append({
            "candidate_id": candidate["candidate_id"],
            "grade": "B" if result["action"] == "align" else "H",
            "term_a": candidate["term_a"],
            "term_b": candidate["term_b"],
            "occurrences": candidate["occurrences"],
            **result,
        })
    out["findings"] = findings
    out["reviewed_count"] = len(seen)
    return out


def apply_pattern_grades(patterns: dict, review_entries: list[dict]) -> dict:
    """X/F 只改变 AI 味评分证据属性，不触碰 DNA hard/ref。"""
    seen: set[str] = set()
    for entry in review_entries:
        if not isinstance(entry, dict):
            raise ValueError("pattern_reviews 的每一项必须是对象")
        key, grade = entry.get("key"), entry.get("grade")
        reason = str(entry.get("reason") or "").strip()
        if key in seen or key not in patterns:
            raise ValueError("未知或重复的模式键：%s" % key)
        seen.add(key)
        if not reason:
            raise ValueError("模式 %s 缺少分级理由" % key)
        if grade == "F" and key not in _MODEL_FINGERPRINT_KEYS:
            raise ValueError("模式 %s 不属于可标 F 的模型指纹" % key)
        if grade == "X" and key not in _X_REVIEWABLE_KEYS:
            raise ValueError("模式 %s 不允许以 X 排除；请逐条修改规则而非绕过" % key)
        if grade not in ("X", "F"):
            raise ValueError("模式 %s 的 grade 只能为 X 或 F" % key)
        patterns[key]["grade"] = grade
        patterns[key]["review_reason"] = reason
    return patterns


def detect_non_signals(raw: str) -> dict:
    """X：这些表面形式自身不是 AI 证据，且不进入 patterns/评分。"""
    ordinal = len(re.findall(r"(?m)^\s*(?:#{1,6}\s*)?(?:[一二三四五六七八九十]+、|（[一二三四五六七八九十]+）)", raw))
    questions = len(re.findall(r"[^。！？\n]{2,80}？", raw))
    out: dict[str, dict] = {}
    if ordinal:
        out["ordinal_headings"] = {
            "label": "序数标题（X：非 AI 判据）", "grade": "X", "count": ordinal,
            "reason": "标题编号只受体例和清晰度约束，不据此判断作者或改稿。",
        }
    if questions:
        out["question_sentences"] = {
            "label": "设问/疑问句（X：非 AI 判据）", "grade": "X", "count": questions,
            "reason": "问句本身不计分；只有另命中具体机械模式时才按该模式评价。",
        }
    return out


def _ratio(n: float, d: float) -> float:
    return round(n / d, 3) if d else 0.0


def _cv(values: list[float]) -> float | None:
    if len(values) < 3:
        return None
    mean = sum(values) / len(values)
    if mean <= 0:
        return None
    var = sum((v - mean) ** 2 for v in values) / len(values)
    return round((var ** 0.5) / mean, 3)


def _first_two(s: str) -> str:
    return "".join(_HAN.findall(s)[:2]) or s[:2]


def match_spans(text: str, patterns: tuple[str, ...], literals: tuple[str, ...] = ()) -> list[str]:
    """收集所有命中并按位置区间去重合并，防止同一短语双计。"""
    spans: list[tuple[int, int]] = []
    for lit in literals:
        for m in re.finditer(re.escape(lit), text):
            spans.append((m.start(), m.end()))
    for p in patterns:
        for m in re.finditer(p, text):
            spans.append((m.start(), m.end()))
    spans.sort()
    merged: list[tuple[int, int]] = []
    for a, b in spans:
        if merged and a <= merged[-1][1]:
            merged[-1] = (merged[-1][0], max(merged[-1][1], b))
        else:
            merged.append((a, b))
    return [text[a:b].replace("\n", " ") for a, b in merged]


# ============================================================================
# 二、文风基准（四档 profile，兼容旧 --profile client / public）
# ============================================================================

PROFILES: dict[str, dict] = {
    "client": {
        "label": "T1-B 商业/常法文书（法律顾问文书DNA）",
        "source": "法律顾问文书DNA/Writing-DNA.md；style/01-对外沟通.md",
        "mean_sentence": 52.0,        # 14 篇真人顾问语料纯散文 49.1 字、核心意见/备忘录 55.9 字
        "short_max": 15,
        "long_min": 50,
        "long_ratio": 0.42,           # 实测全品类 40.2%、核心 8 篇 47.9%
        "semicolon_per_1k": 8.0,      # 实测 p50=2.85、p90=7.24，上限 8.0/千字
        "em_dash_per_1k": 0.5,        # 纪律项：正文不用破折号（容忍单篇极偶发 1 处）
        "bold_per_1k": 0.5,           # 纪律项：正式文书不用行内加粗
        "banned_pronouns": ["我", "你", "您"],
        "forbid_colloquial": True,
        "forbid_net_jargon": True,
        "forbid_imperative": True,
        "allow_phrases": ["值得注意的是", "需要指出的是", "需要强调的是", "综上所述", "综上", "换言之"],
    },
    "litigation": {
        "label": "T1-A 诉讼文书（双百裁判文书 × 31 篇获奖代理词DNA）",
        "source": "裁判文书DNA/Writing-DNA.md；裁判文书DNA/律师文书移植指南.md",
        "mean_sentence": 59.0,        # 31 篇获奖代理词 58.6 字、42 篇裁判说理 63.0 字
        "short_max": 15,
        "long_min": 50,
        "long_ratio": 0.50,           # 实测代理词 50.5%、裁判文书 54.0%
        "semicolon_per_1k": 4.0,      # 实测代理词 p50=1.08/p90=3.59，裁判中位 1.40
        "em_dash_per_1k": 0.5,
        "bold_per_1k": 0.5,
        "banned_pronouns": ["我", "你", "您"],
        "forbid_colloquial": True,
        "forbid_net_jargon": True,
        "allow_phrases": ["值得注意的是", "需要指出的是", "需要强调的是", "综上所述", "综上", "换言之"],
    },
    "chat": {
        "label": "T1-C 微信/邮件即时沟通",
        "source": "style/01-对外沟通.md（即时沟通档）；style/03-去AI味守则.md",
        "mean_sentence": None,
        "short_max": 15,
        "long_min": 50,
        "long_ratio": None,
        "semicolon_per_1k": None,
        "em_dash_per_1k": 0.5,
        "bold_per_1k": 0.5,
        "banned_pronouns": [],
        "forbid_colloquial": True,
        "allow_phrases": ["综上", "综上所述"],
    },
    "public": {
        "label": "T2 公众号文章（中伦视界DNA · 去噪重训版）",
        "source": "中伦视界DNA/Writing-DNA.md；style/02-公众号文章.md",
        "mean_sentence": 56.0,        # 35 篇纯散文实测 56.3 字
        "short_max": 15,
        "long_min": 50,
        "long_ratio": 0.52,           # 实测 51.9%
        "short_ratio": 0.051,
        "semicolon_per_1k": None,
        "em_dash_per_1k": 0.5,
        "bold_per_1k": 8.5,           # 35 篇真人语料多篇落在 6.3–8.5/千字
        "banned_pronouns": ["我", "你", "您"],
        "forbid_colloquial": False,
        "allow_phrases": ["值得注意的是", "需要指出的是", "具体而言", "本文", "综上所述", "综上"],
    },
}

# 去除引号内原文引述，避免当事人原话/合同原文中的“我/你/您”误触发人称禁令
_QUOTED_SPAN = re.compile(r"“[^”\n]{1,200}”|「[^」\n]{1,200}」|\"[^\"\n]{1,200}\"")

# 精准单字人称检测：放行合法中文复词（我们/我方/我司/我所/自我/敌我/你方/你们等）
_PRONOUN_PATTERNS: dict[str, re.Pattern[str]] = {
    "我": re.compile(r"(?<![自你他她它敌无忘故大])我(?![们方司所院局军国省市])"),
    "你": re.compile(r"(?<![迷])你(?![们方司])"),
    "您": re.compile(r"您"),
}


def count_banned_pronoun(text: str, pronoun: str) -> int:
    clean = _QUOTED_SPAN.sub("", text)
    pat = _PRONOUN_PATTERNS.get(pronoun)
    if pat is None:
        return clean.count(pronoun)
    return len(pat.findall(clean))


def dna_check(text: str, metrics: dict, profile_key: str) -> dict:
    """把实测值与体例基准逐项对比，分「纪律项(hard)」与「参照项(ref)」。"""
    prof = PROFILES[profile_key]
    checks: list[dict] = []

    def add(item: str, actual, baseline, ok: bool, advice: str, kind: str) -> None:
        checks.append({
            "item": item, "actual": actual, "baseline": baseline, "kind": kind,
            "pass": ok, "advice": "" if ok else advice,
        })

    if prof["mean_sentence"] is not None:
        actual = metrics["mean_sentence"]
        lo_factor = 0.78 if profile_key in ("client", "litigation") else 0.70
        lo, hi = prof["mean_sentence"] * lo_factor, prof["mean_sentence"] * 1.45
        add("平均句长（字）", actual, prof["mean_sentence"], lo <= actual <= hi,
            "统计参照。过碎（<%d字）呈电报感，建议合并承载同一事项的碎短句；过长则晦涩" % round(lo), "ref")

    if prof["long_ratio"] is not None:
        actual = metrics["long_ratio"]
        add("长句（≥%d字）占比" % prof["long_min"], actual, prof["long_ratio"],
            actual >= prof["long_ratio"] * 0.5,
            "统计参照。长句占比偏低说明论述被切碎，可合并承载多要素的句子", "ref")

    if prof.get("short_ratio") is not None:
        actual = metrics["short_ratio"]
        add("短句（≤%d字）占比" % prof["short_max"], actual, prof["short_ratio"],
            actual <= max(prof["short_ratio"] * 4, 0.15),
            "统计参照。公众号短句只用于段首论点句与结尾判断句", "ref")

    for name, key, unit in (("分号", "semicolon_per_1k", "次/千字"),
                            ("破折号", "em_dash_per_1k", "次/千字"),
                            ("加粗", "bold_per_1k", "次/千字")):
        cap = prof.get(key)
        if cap is None:
            continue
        actual = metrics[key]
        add("%s密度（%s）" % (name, unit), actual, cap, actual <= cap,
            "超出体例上限：%s" % {
                "分号": "并列要件可改用（1）（2）（3）或拆句",
                "破折号": "补充说明一律用全角括号；引注式「——《法规名》」不计",
                "加粗": "正式文书正文不用加粗；公众号仅限简称界说／核心结论整句／功能引导词",
            }[name], "hard")

    for p in prof.get("banned_pronouns", []):
        n = count_banned_pronoun(text, p)
        add("人称「%s」" % p, n, 0, n == 0,
            "正式文书/公众号不用单字「我/你/您」，改用「本所/我们/贵司/代理人」（引号内原文已自动排除）",
            "hard")

    if metrics.get("straight_quotes", 0):
        n = metrics["straight_quotes"]
        add("半角直引号", n, 0, n == 0,
            "中文引号一律全角「“”‘’」，禁用半角直引号", "hard")

    if metrics.get("ai_process_leak_count", 0):
        n = metrics["ai_process_leak_count"]
        add("AI 作业自证腔", n, 0, False,
            "对外正文严禁出现「本次检索未发现/未核验到/核验口径/本轮核验」等内部作业口令，"
            "按《内转外话术转换表》改写为自然法律表述", "hard")

    if prof.get("forbid_colloquial") and metrics.get("colloquial_count", 0):
        n = metrics["colloquial_count"]
        add("口语失格（大白话/“它”代法人）", n, 0, False,
            "去 AI 味不等于口语化：严禁用「它」指代法人/协议（改用「其」或主体简称），"
            "并将口语正反问（能不能/有没有）、V+不了（证明不了/解决不了）及大白话断言（走不通/也不行/难讲/待查）改写为规范书面法言法语", "hard")

    if prof.get("forbid_net_jargon") and metrics.get("net_jargon_count", 0):
        n = metrics["net_jargon_count"]
        add("网感/江湖风控黑话", n, 0, False,
            "禁用锁死/活口/刚性(兑付除外)/反弹/置顶/切换/控减/实化/修改模块等网感压缩黑话，以及坚决/务必/强力/绝不/倒逼/硬性等暴露情绪的表态词，改用理性审慎的书面法言法语", "hard")

    if prof.get("forbid_imperative") and metrics.get("imperative_count", 0):
        n = metrics["imperative_count"]
        add("命令式说教腔（必须/严禁/坚决/务必超限）", n, "≤1.5/千字且标题<3处", False,
            "商业顾问文书向客户提意见宜用「建议……」「宜……」「应予明确……」，避免高频堆叠「必须/严禁/坚决/务必」及连续命令式小标题", "hard")

    hard_fail = [c for c in checks if c["kind"] == "hard" and not c["pass"]]
    ref_fail = [c for c in checks if c["kind"] == "ref" and not c["pass"]]
    return {
        "profile": profile_key,
        "profile_label": prof["label"],
        "source": prof["source"],
        "checks": checks,
        "pass": not hard_fail,
        "hard_failures": hard_fail,
        "ref_deviations": ref_fail,
        "failures": hard_fail + ref_fail,
    }


# ============================================================================
# 三、模式检测器
# ============================================================================

# --- 词汇层 ---------------------------------------------------------------

HOLLOW_VERBS = (
    "赋能", "助力", "打造", "织就", "谱写", "勾勒", "筑牢",
    "夯实", "护航", "焕新", "破局", "锚定", "深耕", "激活", "重塑",
    "解锁", "引爆", "颠覆", "托举", "擦亮", "跑出", "开出",
)
HOLLOW_NOUNS = (
    "底色", "篇章", "答卷", "引擎", "抓手", "闭环", "生态圈", "组合拳",
    "先手棋", "压舱石", "定盘星", "护城河", "天花板", "方法论",
    "底层逻辑", "顶层设计", "颗粒度", "向心力", "新动能", "强磁场", "风向标",
)
_AI_VOCAB = tuple(HOLLOW_VERBS) + tuple(HOLLOW_NOUNS)

# 2025–2026 中文法律文本高发「咨询/金融伪专业黑话」
_CONSULT_JARGON_LIT = (
    "合规链条", "传导路径", "违约金传导",
    "违约金敞口", "净头寸", "分配池", "最后窗口", "时间窗口",
    "合规承载", "沉淀为", "权属格局",
    "口径账", "三层叠加", "支付端", "回收端", "实际通道", "可施行性",
)
_CONSULT_JARGON_PAT = (
    r"风险[^，。；\n]{0,6}已?消解",
    r"窗口同样在",
    r"(?:付款保障|解除权|登记|操作|执行|合同|制度)层面[：:]",
)

# AI 作业自证腔（把内部防幻觉/审计指令直接带进客户正文）
_AI_PROCESS_LEAK_LIT = (
    "本次检索未发现", "本次检索未核验到", "未核验到", "本轮核验",
    "核验口径", "核验范围", "待核验", "按公开政策通例",
    "唯一在文本上完全顺畅的路径", "应如实表述为", "未在本轮",
)
_AI_PROCESS_LEAK_PAT = (
    r"（待核）|\(待核\)",
    r"正文已逐项标明未核验",
    r"公开检索未发现记录的[，,]应",
)

# 仅报告、不计分的正式语域词（裁判文书语料实测覆盖高）
_AI_FORMAL = (
    "彰显", "至关重要", "举足轻重", "不可或缺", "重中之重", "诠释",
    "全方位", "多维度", "深层次", "系统性地", "全方位地",
)

_DIALECT_CLAUDE = (
    "诚然", "颇具", "耐人寻味", "值得玩味", "某种意义上", "恰恰说明",
    "真正重要的是", "更像是一种", "与其说", "不禁让人", "令人深思",
    "细腻", "微妙地", "颇为", "恰好",
)
_DIALECT_GPT = (
    "赋能", "助力", "解锁", "引爆", "颠覆式", "超级", "一站式", "全链路",
    "深入探讨", "进一步思考", "让我们", "想象一下", "试想", "不难想象",
)

_PROMO = (
    "重磅", "炸裂", "干货满满", "不容错过", "干货", "史上最", "最强",
    "天花板级", "yyds", "绝绝子", "宝藏", "封神",
)

# --- 修辞填充 -------------------------------------------------------------

_SIGNIFICANCE = (
    "具有重要意义", "具有重要价值", "产生深远影响", "产生深刻影响",
    "开启新篇章", "迈上新台阶", "注入新动能", "提供有力支撑", "注入强劲动力",
    "写下生动注脚", "交出优异答卷", "具有里程碑意义", "具有划时代意义",
    "取得显著成效", "发挥重要作用", "发挥积极作用", "具有重要意义和深远影响",
)
_SIGNIFICANCE_PAT = (
    r"具有[^。，；]{0,12}(?:重要|重大|深远|深刻|非凡)[^。，；]{0,8}(?:意义|影响|价值)",
    r"具有[^。，；]{0,8}突破性[^。，；]{0,6}意义",
    r"(?:开启|翻开)[^。，；]{0,10}(?:新篇章|新的一页)",
    r"为[^。，；]{0,16}(?:奠定|提供)[^。，；]{0,8}(?:基础|支撑|保障)",
)

_VAGUE_ATTR = (
    "有专家指出", "有专家认为", "业内人士认为", "业内人士指出", "据了解",
    "相关研究表明", "研究显示", "有观点认为", "有一种观点认为", "不少观点认为",
    "普遍认为", "众所周知", "分析人士指出", "多方观点认为",
)

# 否定平行结构（维持 _DECISIVE 零豁免；移除「，而非／，而不是」避免误杀常规法律定性区分）
_NEG_PARALLEL = (
    r"不是[^，。；]{1,30}?，?而是",
    r"并非[^，。；]{1,30}?，?而是",
    r"不仅仅是[^，。；]{1,30}?，?更是",
    r"不仅[^，。；]{1,30}?，?更是",
    r"不只是[^，。；]{1,30}?，?更是",
    r"与其说[^，。；]{1,30}?，?不如说",
    r"不在于[^，。；]{1,30}?，?而在于",
    r"不能[只仅][^，。；]{1,28}?[，,]?而应",
    r"仅是[^，。；]{1,24}?[，,]?并非",
)

_TRANSITION = (
    "综上所述", "总而言之", "由此可见", "不难看出", "换句话说", "换言之",
    "值得一提的是", "需要强调的是", "需要注意的是", "需要指出的是",
    "值得注意的是", "由此可见一斑", "一言以蔽之", "综上所述可知",
)
_ALLOWED_PER_1K = 0.6

_SIGNPOST = (
    r"本文将从[^。]{0,40}?(?:展开|分析|梳理|探讨|论述|阐述)",
    r"本文(?:旨在|试图|希望)(?:从|通过)",
    r"接下来[，,]\s*让我们",
    r"下面[，,]?\s*(?:将|我们来)",
    r"我们(?:将|会)从以下[^。]{0,20}(?:方面|维度|角度)",
    r"首先[^。\n]{0,120}?其次[^。\n]{0,120}?(?:最后|再次)",
    r"(?:需要|应当|要)把握以下[^。]{0,10}(?:方面|维度|要点|几点)",
    r"以下几个(?:方面|维度|要点|层面)",
    r"既要[^。]{0,30}又要[^。]{0,30}(?:还要|也要)",
    r"从[^。]{0,10}到[^。]{0,10}[，,][^。]{0,6}从[^。]{0,10}到[^。]{0,10}",
)

# 即时沟通 / 机械序数播报腔
_ROBOTIC_CADENCE_PAT = (
    r"先说结论[：:]",
    r"最直接的一处[^。]{0,120}另一处[^。]{0,120}(?:还有一处|最后一处)",
    r"同时备一手[。，]",
    r"有利事实有[两三四\d]点[：:]",
    r"应对上建议[：:]",
)

# 第二代 AI 味：极简克制·播客金句腔（“反 AI 味的 AI 味”，常见于 Claude / 培训 PPT / 去公文腔过矫）
_MINIMALIST_APHORISM_PAT = (
    r"[^，。；\n]{2,14}的正是[：:，,]?",
    r"(?:能|可以)?从[^，。；\n]{2,18}看清楚的[，,]?就是这些",
    r"(?:能说的|能看到的|能确定的)[，,]?就是这些",
    r"不只是[“\"「][^”\"」]{1,4}[”\"」][，,]?(?:还|更)要(?:会)?[“\"「]?",
    r"要[^，。；\n]{2,12}[，,]?更要[^，。；\n]{2,12}",
    r"事实就是这样[，,]?但",
    r"到了法院[，,]?事实需要证据来证明",
    r"该[^，。；\n]{2,8}没[^，。；\n]{1,6}[，,、]该[^，。；\n]{2,8}没[^，。；\n]{1,6}",
    r"[^，。；\n]{1,8}怎么[^，。；\n]{1,6}[，,、][^，。；\n]{1,8}怎么[^，。；\n]{1,6}[，,、][^，。；\n]{1,8}怎么[^，。；\n]{1,6}",
    r"没有[^，。；\n]{1,8}[、，,]没有[^，。；\n]{1,8}[、，,]没有[^，。；\n]{1,8}[，,]?不等于",
    r"对应[两三四五\d]个[^，。；\n]{2,10}[：:]",
)
_PSEUDO_COLLOQUIAL_HEAD_PAT = (
    r"案子是怎么回事",
    r"对方告了什么",
    r"一审怎么判的",
    r"回头看[，,]",
    r"回到[^，。；\n]{2,10}本身",
    r"为什么只能[^，。；\n]{2,10}",
    r"怎么开[、，,]怎么签[、，,]怎么留",
)

# 去 AI 味矫枉过正：大白话、通用口语语法与用「它」指代法人/协议（T1 全档硬拦截，引号内原文自动排除）
_COLLOQUIAL_PAT = (
    r"(?<!其)它(?:的|们|持有|目前|名下|自己|本身|那一方|在|是|也|已|曾|可以|应当|需要|没有|不|将|会|能|就|把|被|向|对|与|和)",
    # 通用口语语法：正反问、V+不了、口语否定断言、口语等价、碎尾审计/清单断句
    r"(?:能不能|有没有|是不是|算不算|行不行|合不合法|要不要|值不值|对不对|成不成立)",
    r"(?:证明|解决|认定|办理|办|处理|执行|扣|追|退|避|逃|免|推|抵|消|过|走|谈|签|改|管|保|兜)不了",
    r"(?:也|都|并|还)?不行(?=[，。；\n])",
    r"等于(?:让|把|变相)",
    r"(?:施行|核实|确认|查明|提供|履行|生效|发生)待查(?=[，。；\n])",
    r"也要(?:一并)?(?:查明|写明|说明|核实|明确|看过)(?=[，。；\n])",
    # 具体高频大白话断言与核查表达
    r"(?:这条路|这路|路径[一二三四五\d]?|方案|办法)[^，。；\n]{0,4}(?:走得通|走不通|行得通|行不通)",
    r"(?:还|现在|目前)?不能(?:这样|这么|就这么)下结论",
    r"(?:章程|合同|协议|文件|材料|凭证|证据|批复|原件)[^，。；\n]{0,8}(?:本所|我们)?(?:没有|没)看到",
    r"(?:本所|我们)(?:没有|没)看到",
    r"(?:看过|查过|问过|核过)才能定",
    r"(?:先补|要补|补上)[一两三四五\d]件事",
    r"要走[^，。；\n]{2,14}的程序",
    r"要等[^，。；\n]{1,12}(?:以后|之后)?再定",
    r"(?:认定|审批|通过|过)不了就",
    r"得另行(?:起诉|提起|诉讼|申请|办理|补)",
    r"(?:没有|并无|并没有)把握",
    r"(?:难讲|说不准|说不好)了?(?=[，。；\n])",
    r"眼下(?:风险|情况|来看|看)",
    r"真到[^，。；\n]{1,8}(?:时|的时候)",
    r"协商(?:无用|挡不住|解决不了)",
    r"(?:站不住|立不住)(?:脚)?(?=[，。；\n])",
    r"按理说|照理说|多半(?:在|是|会)",
    r"把钱和[^，。；\n]{1,8}分开了|先付钱的是|没有期限的那一天",
    r"行不行得通",
)

_FORMULAIC_TAIL = (
    "只有[^。]{1,40}才能[^。]{1,40}",
    "让我们[^。]{1,30}",
    "共同[^。]{1,20}(?:书写|开创|迎接|谱写)",
    "为[^。]{1,20}(?:贡献|注入)[^。]{1,20}力量",
)

_OPENER_CLICHE = (
    r"^随着[^，。]{2,30}(?:的|不断|快速)(?:发展|推进|深入|演变)",
    r"^在(?:当今|如今|当)今?(?:社会|时代|背景下)",
    r"^在[^，。]{0,20}的(?:大|背景|时代|今天)",
    r"^(?:近年来|近些年)[，,]?随着",
    r"^众所周知",
    r"日益受到[^。]{0,10}(?:关注|重视|瞩目)",
    r"越来越受到[^。]{0,10}(?:关注|重视|瞩目)",
    r"备受[^。]{0,6}(?:关注|瞩目)",
)

_SELF_QA = r"[^。！？\n]{4,40}？\s*(?:答案|原因|理由)?(?:是|就在于|在于|如下)[^。]{0,60}"

_HEDGE = (
    "可能", "或许", "也许", "大致", "大概", "似乎", "看上去", "应该说",
    "某种程度上", "在某种意义上", "一般来说", "通常而言", "大体上",
)

_ASSISTANT = (
    "希望对您有帮助", "希望能帮到你", "希望对你有帮助", "如需.*请随时",
    "如果您有任何", "如有任何疑问", "欢迎随时", "以下是一些", "以下是几点",
    "我们可以看出", "以上就是", "让我们开始",
)
_SYCOPHANTIC = (
    "这是一个很好的问题", "这是个好问题", "您提出了一个重要的", "非常好的问题",
    "您的观点很有", "说得非常",
)
_DISCLAIMER = (
    r"由于我(?:的)?(?:知识|训练)截止",
    r"作为(?:一个)?(?:AI|人工智能|语言模型)",
    r"我(?:无法|不能)(?:提供|给出)[^。]{0,20}(?:法律|专业)(?:意见|建议)",
    r"建议(?:您)?(?:咨询|请教)[^。]{0,10}(?:专业|执业)",
)

_FORMULAIC_HEADING = (
    "概述", "分析", "总结", "小结", "展望", "写在最后", "延伸思考",
    "背景介绍", "问题提出", "研究背景", "核心要点", "关键要点", "补充说明",
    "几点思考", "一点总结", "写在开头", "序言",
)

# 合法的抬头/签署/实务领起词，不计入冒号微标签滥用
_COLON_LABEL_ALLOW = (
    "致", "由", "事项", "日期", "出具日期", "审查日期", "主题", "报告单位",
    "答辩人", "被答辩人", "原告", "被告", "上诉人", "被上诉人", "申请人", "被申请人",
    "法定代表人", "委托诉讼代理人", "住所地", "统一社会信用代码", "答辩请求", "诉讼请求",
    "承诺人", "受托人", "委托人", "甲方", "乙方", "丙方", "承办律师", "建议", "注",
    "附", "附件", "说明", "另需提示", "另需说明", "需要提示", "需确认",
)


def detect_ai_vocab(text: str) -> dict:
    hits = {w: text.count(w) for w in _AI_VOCAB if w in text}
    total = sum(hits.values())
    if not total:
        return {}
    return {
        "label": "AI 空心大词（赋能/助力/抓手/底色/织就…）",
        "count": total,
        "samples": ["、".join(f"{w}×{n}" for w, n in sorted(hits.items(), key=lambda x: -x[1])[:8])],
    }


def detect_ai_process_leak(text: str, extra_lits: tuple[str, ...] = ()) -> dict:
    lits = tuple(dict.fromkeys(_AI_PROCESS_LEAK_LIT + extra_lits))
    hits = match_spans(text, _AI_PROCESS_LEAK_PAT, lits)
    if not hits:
        return {}
    return {
        "label": "AI 作业自证腔（本次检索未发现/未核验到/核验口径…）",
        "count": len(hits),
        "samples": [h[:48] for h in hits[:_MAX_SAMPLES]],
    }


def detect_consult_jargon(text: str, extra_lits: tuple[str, ...] = ()) -> dict:
    lits = tuple(dict.fromkeys(_CONSULT_JARGON_LIT + extra_lits))
    hits = match_spans(text, _CONSULT_JARGON_PAT, lits)
    if not hits:
        return {}
    counts = Counter(hits)
    return {
        "label": "咨询/金融伪专业黑话（合规链条/传导路径/净头寸/窗口…）",
        "count": len(hits),
        "samples": ["、".join(f"{w}×{n}" if n > 1 else w for w, n in counts.most_common(6))],
    }


def detect_robotic_cadence(text: str) -> dict:
    hits = match_spans(text, _ROBOTIC_CADENCE_PAT)
    if not hits:
        return {}
    return {
        "label": "机械电报起手／播报节拍（先说结论／最直接的一处…另一处…）",
        "count": len(hits),
        "samples": [h[:46] for h in hits[:_MAX_SAMPLES]],
    }


def detect_minimalist_aphorism(text: str) -> dict:
    """检测第二代 AI 味：极简克制·播客金句腔（反 AI 味的 AI 味）。"""
    hits = match_spans(text, _MINIMALIST_APHORISM_PAT)
    colloq = match_spans(text, _PSEUDO_COLLOQUIAL_HEAD_PAT)
    # 伪口语播报标题单次属正常，同篇出现 ≥3 次即构成模板流水线
    if len(colloq) >= 3:
        hits.extend(colloq[:4])
    if not hits:
        return {}
    return {
        "label": "极简金句／伪克制播客腔（…的正是／就是这些／三连对称短句／拆字金句）",
        "count": len(hits),
        "samples": [h[:46] for h in hits[:_MAX_SAMPLES]],
    }


def detect_colloquial_register(text: str, extra_lits: tuple[str, ...] = ()) -> dict:
    """检测去 AI 味矫枉过正导致的过度口语化与用「它」指代法人/协议（排除引号内原文）。"""
    clean = _QUOTED_SPAN.sub("", text)
    hits = match_spans(clean, _COLLOQUIAL_PAT, extra_lits)
    if not hits:
        return {}
    counts = Counter(hits)
    return {
        "label": "口语失格（大白话断言／用「它」指代法人或协议）",
        "count": len(hits),
        "samples": ["、".join(f"{w}×{n}" if n > 1 else w for w, n in counts.most_common(6))],
    }


_NET_RISK_JARGON_LIT = (
    "锁死", "活口", "置顶", "切换为", "切换至", "控减", "实化", "修改模块",
    "赔付敞口", "资金敞口", "高危定性", "高危表述", "封堵", "焊死", "打穿",
    "金额反弹", "反弹至", "反弹风险", "明确切割", "切割质保金", "切割即期",
    "票款衔接", "双轨安排", "双轨兜底", "双轨设计", "算术偏差", "凭证缺口",
    "坚决", "务必", "强力", "绝不", "倒逼", "硬性", "严防死守", "寸步不让",
    "彻底删除", "彻底消除", "彻底解决", "彻底杜绝", "彻底封堵",
)
_NET_RISK_JARGON_PAT = (
    r"刚性(?!兑付)",
)


def detect_net_risk_jargon(text: str, extra_lits: tuple[str, ...] = ()) -> dict:
    """检测第三代 AI 味：网感/江湖风控黑话与情绪化表态词（排除引号内原文）。"""
    clean = _QUOTED_SPAN.sub("", text)
    lits = tuple(dict.fromkeys(_NET_RISK_JARGON_LIT + extra_lits))
    hits = match_spans(clean, _NET_RISK_JARGON_PAT, lits)
    if not hits:
        return {}
    counts = Counter(hits)
    return {
        "label": "网感风控黑话／情绪化表态词（锁死/活口/刚性/坚决/务必/反弹/置顶…）",
        "count": len(hits),
        "samples": ["、".join(f"{w}×{n}" if n > 1 else w for w, n in counts.most_common(6))],
    }


def detect_imperative_tone(text: str, raw: str, chars: int) -> dict:
    """检测商业/常法文书中的强迫命令说教腔（高频堆叠必须/严禁/坚决/务必或连续命令式小标题）。"""
    clean = _QUOTED_SPAN.sub("", text)
    cmd_words = ("必须", "严禁", "坚决", "务必")
    counts = {w: clean.count(w) for w in cmd_words if w in clean}
    n = sum(counts.values())
    per_1k = n / max(chars, 1) * 1000
    head_pat = re.compile(
        r"(?m)^\s*(?:#{2,4}\s*)?(?:（[一二三四五六七八九十\d]+）|\(\d+\)|\d+[.、])?\s*(?:必须|务必|坚决|严禁)"
    )
    head_cmd = len(head_pat.findall(raw))
    if not ((n >= 4 and per_1k > 1.5) or head_cmd >= 3):
        return {}
    samples = ["、".join(f"{w}×{c}" for w, c in sorted(counts.items(), key=lambda x: -x[1]))]
    if head_cmd >= 3:
        samples.append(f"命令式小标题/条首 {head_cmd} 处")
    return {
        "label": "命令式说教腔（商业意见书高频堆叠「必须/严禁/坚决/务必」）",
        "count": n,
        "per_1k": round(per_1k, 2),
        "head_cmd": head_cmd,
        "samples": samples,
    }


def detect_heading_template_echo(raw: str) -> dict:
    """检测同级小标题连续 ≥3 个以同一前两字领起（流水线同构标题）。"""
    headings = re.findall(r"(?m)^#{3}\s+(.+)$", raw)
    if len(headings) < 3:
        headings = re.findall(r"(?m)^（[一二三四五六七八九十]+）(.+)$", raw)
    if len(headings) < 3:
        return {}
    prefixes: list[str] = []
    for h in headings:
        body = re.sub(r"^(?:（[一二三四五六七八九十\d]+）|\(\d+\)|\d+[.、])\s*", "", h.strip())
        han = "".join(_HAN.findall(body))
        prefixes.append(han[:2] if len(han) >= 2 else "")
    runs: list[tuple[str, int]] = []
    cur, run_len = "", 0
    for p in prefixes:
        if p and p == cur:
            run_len += 1
        else:
            if run_len >= 3:
                runs.append((cur, run_len))
            cur, run_len = p, 1
    if run_len >= 3:
        runs.append((cur, run_len))
    if not runs:
        return {}
    return {
        "label": "小标题同构复读（连续≥3个同级标题以同一词领起）",
        "count": sum(r[1] for r in runs),
        "samples": ["、".join(f"「{p}…」连续{c}个" for p, c in runs)],
    }


def detect_colon_label_abuse(prose: str, paras: list[str]) -> dict:
    """检测「短语 + 冒号」卡片式领起句滥用。

    排除合法文书抬头（致/由/事项）、诉讼主体栏、签署栏与常规单句「建议：」。
    """
    if len(paras) < 6:
        return {}
    pat = re.compile(r"^(?:（[一二三四五六七八九十\d]+）|\(\d+\)|\d+[.、])?\s*([\u4e00-\u9fff（）()A-Za-z0-9]{2,14})[：:]")
    flagged: list[str] = []
    for p in paras:
        m = pat.match(p.strip())
        if not m:
            continue
        lead = m.group(1).strip()
        if any(lead == a or lead.startswith(a) for a in _COLON_LABEL_ALLOW):
            continue
        # 冒号后还有实质正文才算“卡片领起”，单独一行小标题不计
        rest = p.strip()[m.end():].strip()
        if char_count(rest) < 12:
            continue
        flagged.append(p.strip()[:26])
    ratio = len(flagged) / max(len(paras), 1)
    if len(flagged) < 4 or ratio < 0.18:
        return {}
    return {
        "label": "冒号领起微标签体（以「XX路径：/XX层面：」代替自然成段）",
        "count": len(flagged),
        "ratio": round(ratio, 3),
        "samples": [f"共 {len(flagged)}/{len(paras)} 段（{ratio:.0%}）"] + flagged[:3],
    }


def detect_template_echo(text: str) -> dict:
    """检测同一官话/模板评语在单篇文书中反复套用（如「相衔接」出现 8 次）。"""
    watch = ("相衔接", "相匹配", "边界清晰", "权责明确", "框架完整")
    over = {w: text.count(w) for w in watch if text.count(w) >= 4}
    if not over:
        return {}
    return {
        "label": "模板评语高频复读（单篇同构套话 ≥4 次）",
        "count": sum(over.values()),
        "samples": ["、".join(f"{w}×{n}" for w, n in sorted(over.items(), key=lambda x: -x[1]))],
    }


def detect_cross_section_repetition(raw: str) -> dict:
    """检测跨一级章节的事实/法条机械复述（总—分—总车轱辘话）。"""
    # 按 ## 一级章节切分；无 Markdown 标题时按「一、二、三、」切分
    sections = re.split(r"(?m)^##\s+.+$", raw)
    if len(sections) < 3:
        sections = re.split(r"(?m)^[一二三四五六七八九十]+、.+$", raw)
    if len(sections) < 3:
        return {}

    # 排除文书首部/书名号内长专名
    quoted_titles = set(re.findall(r"《([^》]{8,60})》", raw))

    n = 16
    sec_grams: list[set[str]] = []
    for sec in sections:
        clean = strip_markup(protect_spans(sec))
        for qt in quoted_titles:
            clean = clean.replace(qt, "")
        han = "".join(_HAN.findall(clean))
        if len(han) < 45:
            continue
        grams = {han[i:i + n] for i in range(0, len(han) - n + 1, 2)}
        sec_grams.append(grams)

    if len(sec_grams) < 3:
        return {}

    # 统计在 ≥3 个不同一级章节中同时出现的 16 字片段
    gram_sec_count: Counter[str] = Counter()
    for gs in sec_grams:
        for g in gs:
            gram_sec_count[g] += 1

    repeated = [g for g, c in gram_sec_count.items() if c >= 3]
    if len(repeated) < 4:
        return {}
    # 合并相邻重叠片段以给出可读样本
    samples: list[str] = []
    for g in repeated:
        if not any(g[:8] in s or g[-8:] in s for s in samples):
            samples.append(g)
        if len(samples) >= 3:
            break
    return {
        "label": "跨章节机械复述（同一事实/法条在 3 个以上章节反复抄写）",
        "count": len(samples),
        "samples": [f"「{s}…」跨≥3章复现" for s in samples],
    }


def detect_formal_register(text: str) -> dict:
    hits = {w: text.count(w) for w in _AI_FORMAL if w in text}
    if not hits:
        return {}
    return {"label": "正式语域词（仅报告，不计分）", "count": sum(hits.values()),
            "samples": ["、".join(f"{w}×{n}" for w, n in sorted(hits.items(), key=lambda x: -x[1])[:8])]}


def detect_model_dialect(text: str) -> dict:
    c = [w for w in _DIALECT_CLAUDE if w in text]
    g = [w for w in _DIALECT_GPT if w in text]
    if len(c) + len(g) < 2:
        return {}
    s = []
    if c:
        s.append("claude-系：" + "、".join(c[:8]))
    if g:
        s.append("gpt-系：" + "、".join(g[:8]))
    return {"label": "模型方言词聚类", "count": len(c) + len(g), "samples": s}


def detect_promotional(text: str) -> dict:
    hits = [w for w in _PROMO if w in text]
    if not hits:
        return {}
    return {"label": "宣传腔/营销词", "count": len(hits), "samples": ["、".join(hits)]}


def detect_significance(text: str) -> dict:
    hits = match_spans(text, _SIGNIFICANCE_PAT, _SIGNIFICANCE)
    if not hits:
        return {}
    return {"label": "意义夸大（具有重要意义/注入新动能…）", "count": len(hits),
            "samples": [h[:46] for h in hits[:6]]}


def detect_vague_attribution(text: str) -> dict:
    hits = [w for w in _VAGUE_ATTR if w in text]
    if not hits:
        return {}
    return {"label": "模糊归因（有专家指出/据了解…）", "count": len(hits),
            "samples": ["、".join(hits[:6])]}


def detect_neg_parallel(text: str) -> dict:
    found = match_spans(text, _NEG_PARALLEL)
    if not found:
        return {}
    return {"label": "否定平行结构（不是…而是…／并非…而是…／不能只…而应…）", "count": len(found),
            "samples": [s[:46] for s in found[:_MAX_SAMPLES]]}


def detect_rule_of_three(text: str) -> dict:
    pat = re.compile(r"(?:[\u4e00-\u9fff]{4,8}[、，,]){2}[\u4e00-\u9fff]{4,8}(?=[，。；、])")
    official = re.compile(r"责令|不得|应当|可以|给予|予以|处[以罚]|依照|本条|前款")
    org_suffix = re.compile(r"局|委|院|所|厅|部|办|公司|中心|集团|银行|协会|机关|政府|部门|裁定|判决")
    out = []
    for m in pat.finditer(text):
        s = m.group(0)
        if re.search(r"的|或者|以及|及|与|其中|和", s) or org_suffix.search(s):
            continue
        ctx = text[max(0, m.start() - 25):m.end() + 10]
        if "《" in ctx or "》" in ctx or official.search(ctx):
            continue
        out.append(s)
    if len(out) < 2:
        return {}
    return {"label": "三连排比（抽象短语并列，非序号）", "count": len(out),
            "samples": out[:_MAX_SAMPLES]}


def detect_transition(text: str, chars: int) -> dict:
    hits = {w: text.count(w) for w in _TRANSITION if w in text}
    if not hits:
        return {}
    per_1k = sum(hits.values()) / max(chars, 1) * 1000
    return {"label": "空洞过渡语密度", "count": sum(hits.values()),
            "hits": hits,
            "per_1k": round(per_1k, 2),
            "samples": ["、".join(f"{w}×{n}" for w, n in sorted(hits.items(), key=lambda x: -x[1])[:6])]}


def detect_signpost(text: str) -> dict:
    found = match_spans(text, _SIGNPOST)
    if not found:
        return {}
    return {"label": "结构宣告／机械骨架（本文将…／首先其次最后）", "count": len(found),
            "samples": [s[:46] for s in found[:_MAX_SAMPLES]]}


def detect_formulaic_tail(text: str) -> dict:
    found = match_spans(text, _FORMULAIC_TAIL)
    if not found:
        return {}
    return {"label": "格言式/口号式收尾（只有…才能…／让我们…）", "count": len(found),
            "samples": [s[:46] for s in found[:_MAX_SAMPLES]]}


def detect_opener_cliche(text: str) -> dict:
    found = match_spans(text, _OPENER_CLICHE)
    if not found:
        return {}
    return {"label": "套话开头（随着…的不断发展／在当今时代）", "count": len(found),
            "samples": [s[:40] for s in found[:_MAX_SAMPLES]]}


def detect_self_qa(text: str) -> dict:
    found = [m.group(0) for m in re.finditer(_SELF_QA, text)]
    if len(found) < 2:
        return {}
    return {"label": "自问自答（设问后紧跟答案）", "count": len(found),
            "samples": [s[:46] for s in found[:_MAX_SAMPLES]]}


def detect_hedge_stack(text: str) -> dict:
    out = []
    for s in split_sentences(text):
        n = sum(s.count(w) for w in _HEDGE)
        if n >= 2:
            out.append(s.strip()[:60])
    if not out:
        return {}
    return {"label": "过度对冲（一句内 2 个以上模糊限定）", "count": len(out),
            "samples": out[:_MAX_SAMPLES]}


def detect_assistant_register(text: str) -> dict:
    hits = [w for w in _ASSISTANT if re.search(w, text)]
    if not hits:
        return {}
    return {"label": "助手腔（希望对您有帮助／以下是一些…）", "count": len(hits),
            "samples": ["、".join(hits[:6])]}


def detect_sycophantic(text: str) -> dict:
    hits = [w for w in _SYCOPHANTIC if w in text]
    if not hits:
        return {}
    return {"label": "谄媚腔", "count": len(hits), "samples": ["、".join(hits)]}


def detect_disclaimer(text: str) -> dict:
    hits = [m.group(0) for p in _DISCLAIMER for m in re.finditer(p, text)]
    if not hits:
        return {}
    return {"label": "模型免责声明／知识截止提示", "count": len(hits),
            "samples": [h[:46] for h in hits[:_MAX_SAMPLES]]}


def detect_formulaic_headings(text: str) -> dict:
    hits = []
    for m in re.finditer(r"(?m)^\s{0,3}#{1,6}\s*(.+)$", text):
        h = m.group(1).strip().strip("*# ").rstrip("：:")
        if h in _FORMULAIC_HEADING:
            hits.append(h)
    if not hits:
        return {}
    return {"label": "空洞小标题（概述／分析／总结／写在最后）", "count": len(hits),
            "samples": ["、".join(sorted(set(hits)))]}


def detect_bullet_abuse(text: str, prose_paras: int) -> dict:
    bullet_paras = len(re.findall(r"(?m)^\s{0,3}(?:[-*+]|\d+[.、])\s+", text))
    if bullet_paras < 6 or prose_paras == 0:
        return {}
    ratio = bullet_paras / (bullet_paras + prose_paras)
    if ratio < 0.5:
        return {}
    return {"label": "清单滥用（以 bullet 代替成段论述）", "count": bullet_paras,
            "samples": [f"{bullet_paras} 个清单项 / {prose_paras} 个散文段（占比 {ratio:.0%}）"]}


def detect_degenerate_repetition(text: str, raw: str = "") -> dict:
    """检测模型退化循环。先剥除标题、项目全称、书名号长名，防止真人定稿专名误报。"""
    cleaned = text
    # 剥除书名号内的长合同/法规/项目名
    cleaned = re.sub(r"《[^》]{6,80}》", "", cleaned)
    # 剥除文书首行标题里的主体/项目名片段
    first_lines = [ln.strip() for ln in (raw or text).splitlines()[:8] if ln.strip()]
    for fl in first_lines:
        fl_han = "".join(_HAN.findall(fl))
        if len(fl_han) >= 12:
            # 去掉“关于…的法律意见书”壳，留核心项目名
            core = re.sub(r"^关于|的?(?:法律意见书|法律咨询备忘录|备忘录|工作报告|服务方案|审查意见书|律师函|民事起诉状|民事答辩状)$", "", fl_han)
            if len(core) >= 8:
                cleaned = cleaned.replace(core, "")

    # 剥除常见长专名（公司/项目/政府机构/法院名称），防止长文书反复出现案涉主体误报退化循环
    cleaned = re.sub(
        r"[\u4e00-\u9fff]{4,24}(?:有限责任公司|股份有限公司|集团有限公司|公司|集团|委员会|管理局|人民法院|仲裁委员会|商务区|项目部|项目)",
        "",
        cleaned,
    )

    han = _HAN.findall(cleaned)
    if len(han) < 600:
        return {}
    n = 12
    grams: dict[str, int] = {}
    for i in range(len(han) - n + 1):
        g = "".join(han[i:i + n])
        grams[g] = grams.get(g, 0) + 1
    total = max(len(han) - n + 1, 1)
    repeated = sum((c - 1) * n for g, c in grams.items() if c >= 6)
    rate = repeated / total
    if rate <= 0.18:
        return {}
    top = sorted(((g, c) for g, c in grams.items() if c >= 6),
                 key=lambda x: -x[1])[:2]
    return {"label": "退化重复（模型循环）", "count": repeated,
            "samples": ["%s ×%d" % (g, c) for g, c in top]}


# --- 节奏层 ---------------------------------------------------------------

def detect_burstiness(sents: list[str]) -> dict:
    lens = [char_count(s) for s in sents]
    cv = _cv([float(x) for x in lens])
    return {
        "sentences": len(sents),
        "length_cv": cv,
        "has_short": any(x <= 15 for x in lens),
        "monotonous": cv is not None and cv < 0.35,
    }


def detect_para_monotony(paras: list[str]) -> dict:
    lens = [float(char_count(p)) for p in paras]
    cv = _cv(lens)
    return {"paragraphs": len(paras), "cv": cv, "monotonous": cv is not None and cv < 0.30}


def detect_opener_repetition(paras: list[str]) -> dict:
    firsts = [_first_two(p) for p in paras]
    counts: dict[str, int] = {}
    for f in firsts:
        counts[f] = counts.get(f, 0) + 1
    dup = {k: v for k, v in counts.items() if v >= 3}
    if not dup:
        return {}
    return {"label": "段首重复（仅报告，不计分）", "count": len(dup),
            "samples": ["、".join(f"「{k}…」×{v}" for k, v in dup.items())]}


# --- 格式与标点层 ---------------------------------------------------------

def detect_em_dash(text: str, chars: int) -> dict:
    """破折号准确计数（修复双倍计数）。引注式「——《法规名》」与署名副题「——XX律师事务所」不计。"""
    total = len(re.findall(r"——|—", text))
    citation = len(re.findall(r"(?:——|—)\s*(?:《|[^，。\n]{0,18}律师事务所)", text))
    n = max(total - citation, 0)
    per_1k = n / max(chars, 1) * 1000
    return {"count": n, "per_1k": round(per_1k, 3), "citation_dashes": citation}


def detect_semicolon(text: str, chars: int) -> dict:
    n = text.count("；") + text.count(";")
    per_1k = n / max(chars, 1) * 1000
    return {"count": n, "per_1k": round(per_1k, 3)}


def detect_bold(text: str, chars: int, headings: int, meta: dict | None = None) -> dict:
    """加粗密度：Markdown 统计 **…**（跳过标题），docx/html 统计真实富文本加粗。"""
    meta = meta or {}
    if "docx_bold_runs" in meta:
        n = meta["docx_bold_runs"]
        headings = max(headings, meta.get("docx_headings", 0))
    elif "html_bold_tags" in meta:
        n = meta["html_bold_tags"]
    else:
        body = re.sub(r"(?m)^\s{0,3}#{1,6}\s*.*$", "", text)
        n = len(re.findall(r"\*\*[^*\n]+\*\*", body))
    per_1k = n / max(chars, 1) * 1000
    return {"count": n, "per_1k": round(per_1k, 2), "headings": headings}


def detect_halfwidth_punct(text: str) -> dict:
    pat = re.compile(r"[\u4e00-\u9fff]\s*([,;:!?])\s*[\u4e00-\u9fff]")
    found = [m.group(0) for m in pat.finditer(text)]
    if not found:
        return {}
    return {"label": "中文语境半角标点混排（仅报告，不计分）", "count": len(found),
            "samples": [s[:30] for s in found[:_MAX_SAMPLES]]}


def detect_straight_quotes(text: str) -> dict:
    found = re.findall(r'[\u4e00-\u9fff]["\']|["\'][\u4e00-\u9fff]', text)
    if not found:
        return {}
    return {"label": "直引号替代中文引号", "count": len(found),
            "samples": [s[:20] for s in found[:_MAX_SAMPLES]]}


def detect_md_leak(text: str, fmt: str) -> dict:
    if fmt == "markdown":
        return {}
    leaks = re.findall(r"(?m)^\s{0,3}#{1,6}\s+\S", text) if text.count("#") else []
    leaks += re.findall(r"\*\*[^*\n]+\*\*", text)
    leaks += re.findall(r"(?m)^\s*[-*+]\s+\S", text)
    return {"count": len(leaks)}


# --- 字符层（机器痕迹） ---------------------------------------------------

_INVISIBLE = {
    0x200B, 0x200C, 0x200D, 0x200E, 0x200F, 0x2060, 0x2061, 0x2062, 0x2063,
    0x2064, 0xFEFF, 0x00AD, 0x180E, 0x034F, 0x061C,
}
_NONSTD_SPACES = {0x00A0, 0x2000, 0x2001, 0x2002, 0x2003, 0x2004, 0x2005,
                  0x2006, 0x2007, 0x2008, 0x2009, 0x200A, 0x202F, 0x205F,
                  0x1680}
_FULLWIDTH_LATIN = {cp: chr(cp - 0xFEE0) for cp in range(0xFF01, 0xFF5F)}


def strip_page_furniture(text: str) -> str:
    text = re.sub(r"(?s)<!--.*?-->", "\n", text)
    lines = text.split("\n")
    counts: dict[str, int] = {}
    for ln in lines:
        s = ln.strip()
        if len(s) >= 8:
            counts[s] = counts.get(s, 0) + 1
    furniture = {s for s, n in counts.items()
                 if (n >= 2 and len(s) >= 20) or n >= 3}
    if not furniture:
        return text
    return "\n".join("" if ln.strip() in furniture else ln for ln in lines)


def detect_invisible(text: str) -> dict:
    counts: dict[str, int] = {}
    for ch in text:
        cp = ord(ch)
        if cp in _INVISIBLE or 0xE0000 <= cp <= 0xE007F or 0xFFF9 <= cp <= 0xFFFB:
            name = unicodedata.name(ch, "U+%04X" % cp)
            counts[name] = counts.get(name, 0) + 1
    return counts


def detect_nonstd_spaces(text: str) -> dict:
    counts: dict[str, int] = {}
    for ch in text:
        cp = ord(ch)
        if cp in _NONSTD_SPACES:
            name = unicodedata.name(ch, "U+%04X" % cp)
            counts[name] = counts.get(name, 0) + 1
    return counts


def detect_trailing_ws(text: str) -> dict:
    lines = text.split("\n")
    return {
        "eol": sum(1 for ln in lines if ln != ln.rstrip()),
        "blanks": len(re.findall(r"[ \t]+\n", text)),
    }


# --- 用户禁用清单 ---------------------------------------------------------

def load_forbidden(path: Path) -> list[tuple[str, str, str]]:
    """解析 forbidden-expressions.md → [(词, 模式, 章节)]。支持自动剥离「（改写：…）」。"""
    if not path.exists():
        return []
    terms: list[tuple[str, str, str]] = []
    section = ""
    for raw in path.read_text(encoding="utf-8", errors="replace").splitlines():
        line = raw.strip()
        if line.startswith("## "):
            section = line[3:].strip()
            if section.lower().startswith("rewrite"):
                section = ""
            continue
        if not section or not line.startswith("- "):
            continue
        t = line[2:].strip()
        t = re.split(r"[（(]改写[:：]", t)[0].strip()
        t = t.strip("`").strip()
        if not t or t.startswith("|") or len(t) > 30:
            continue
        if t.endswith("...") or t.endswith("……"):
            terms.append((t.rstrip(".…"), "prefix", section))
        elif "……" in t or "..." in t:
            # 含省略号中间占位，转为正则片段
            pat = re.escape(t).replace(re.escape("……"), r"[^，。；\n]{0,12}").replace(re.escape("..."), r"[^，。；\n]{0,12}")
            terms.append((pat, "regex", section))
        else:
            terms.append((t, "literal", section))
    seen: dict[str, tuple[str, str, str]] = {}
    for t, mode, sec in terms:
        if t not in seen:
            seen[t] = (t, mode, sec)
    return sorted(seen.values(), key=lambda x: -len(x[0]))


def detect_forbidden(text: str, terms: list[tuple[str, str, str]]) -> dict:
    if not terms:
        return {}
    by_section: dict[str, list[str]] = {}
    total = 0
    for term, mode, section in terms:
        if mode == "regex":
            n = len(re.findall(term, text))
            disp = re.sub(r"\\\[\^.*?\\\]\{0,12\}", "…", term)
        else:
            n = text.count(term)
            disp = term
        if n:
            total += n
            by_section.setdefault(section, []).append(f"{disp}×{n}" if n > 1 else disp)
    if not total:
        return {}
    return {
        "label": "禁用/高风险表达（references/forbidden-expressions.md）",
        "count": total,
        "samples": ["【%s】%s" % (sec, "、".join(ts[:5])) for sec, ts in by_section.items()],
        "by_section": {k: v for k, v in by_section.items()},
    }


# ============================================================================
# 四、打分（多样性加权模型 + 新一代法律 AI 味信号）
# ============================================================================

_DECISIVE = {
    "invisible_chars", "ai_process_leak", "neg_parallelism", "self_qa",
    "assistant_register", "disclaimer",
}
_STRONG = {
    "significance", "hollow_nouns", "formulaic_tail", "signpost",
    "opener_cliche", "forbidden", "sycophantic", "degenerate_repetition",
    "vague_attribution", "ai_vocab",
    "consult_jargon", "colon_label_abuse", "robotic_cadence",
    "cross_section_repetition", "template_echo", "minimalist_aphorism",
    "colloquial_register", "net_risk_jargon", "imperative_tone",
    "heading_template_echo",
}
_SOFT = {"formulaic_headings"}

# 只报告、不计分（唯一定义，修复旧版第 979 行重复覆盖 Bug）
_STYLE_ONLY = {
    "md_leak", "bullet_abuse", "bold_overuse", "straight_quotes",
    "halfwidth_punct", "opener_repetition", "formal_register",
    "trailing_whitespace",
}

_EXEMPT = {
    "rule_of_three": 4,
    "hedge_stack": 2,
    "formulaic_tail": 1,
    "model_dialect": 1,
    "transition_cluster": 1,
}

_SOFT_LOAD = 0.4
_RHYTHM = {"sentence_monotony", "para_monotony", "readability_uniform"}
_ESCALATORS = _DECISIVE | _STRONG


def _band(score: int) -> str:
    if score <= 32:
        return "clean"
    if score <= 55:
        return "light tells"
    if score <= 72:
        return "mixed"
    if score <= 88:
        return "heavy tells"
    return "pervasive tells"


def confidence(chars: int, families: int) -> dict:
    if chars < 60:
        return {"confidence": "none", "reason": "%d 字：太短，不足以给分" % chars}
    if chars < _CONFIDENCE_FLOOR:
        return {"confidence": "low",
                "reason": "%d 字：低于 %d 字下限，一句话即可跨档" % (chars, _CONFIDENCE_FLOOR)}
    if chars < _CONFIDENCE_SOLID and families <= 1:
        return {"confidence": "low",
                "reason": "%d 字且仅 %d 个模式族命中：证据不独立" % (chars, families)}
    if chars < _CONFIDENCE_SOLID:
        return {"confidence": "moderate",
                "reason": "%d 字：可用，%d 字以上更稳定" % (chars, _CONFIDENCE_SOLID)}
    return {"confidence": "high", "reason": ""}


def score(result: dict, chars: int, burst: dict, promono: dict) -> dict:
    eff = max(chars, _SCORE_MIN_CHARS)
    diversity = 0.0
    load = 0.0
    rhythm_flags = 0
    singletons = 0
    families: set[str] = set()

    for key, val in result.items():
        if key.startswith("_") or not isinstance(val, dict):
            continue
        if key in _STYLE_ONLY or val.get("grade") in ("X", "F"):
            continue
        if key in _RHYTHM:
            rhythm_flags += 1
            continue
        count = min(val.get("count", 1), 6)
        if key in _DECISIVE:
            weight = 3.2
        elif key in _STRONG:
            weight = 2.0
        elif key in _SOFT:
            weight = _SOFT_LOAD
        else:
            weight = 1.0
        load += weight * count
        if key in families:
            continue
        families.add(key)
        # ai_process_leak 与 invisible_chars 单次即决定性证据
        if key in ("invisible_chars", "ai_process_leak"):
            diversity += 18.0
        elif count < 2:
            singletons += 1
            diversity += min(5.0 + 3.0 * (singletons - 1), 11.0)
        elif key in _DECISIVE:
            diversity += 18.0
        elif key in _STRONG:
            diversity += 11.0
        elif key in _SOFT:
            diversity += 2.5
        else:
            diversity += 5.0

    density_bonus = min(12.0, load / eff * 1000 * 0.95)
    content_term = min(_CONTENT_CAP, diversity + density_bonus)

    cv = burst.get("length_cv")
    burst_term = 0.0 if cv is None else max(0.0, min(1.0, (0.42 - cv) / 0.42)) * 10.0
    pcv = promono.get("cv")
    mono_term = 0.0 if pcv is None else max(0.0, min(1.0, (0.35 - pcv) / 0.35)) * 7.0
    rhythm_term = min(_RHYTHM_CAP, rhythm_flags * 4.5 + burst_term + mono_term)

    vocab_rate = result.get("ai_vocab", {}).get("count", 0) / eff * 1000
    vocab_term = min(_VOCAB_CAP, max(0.0, vocab_rate - _VOCAB_FLOOR) * _VOCAB_SLOPE)

    total = round(min(100.0, content_term + rhythm_term + vocab_term))

    strong_decisive = {
        k for k in result
        if k in _DECISIVE
        and (k in ("invisible_chars", "ai_process_leak") or (result[k].get("count") or 0) >= 2)
    }
    thin = confidence(chars, len(families))["confidence"] in ("none", "low")
    if len(strong_decisive) >= 2:
        total = max(total, 62)
    elif len(strong_decisive) == 1 and not thin:
        total = max(total, 38)

    if chars < _SCORE_MIN_CHARS:
        esc = families & _ESCALATORS
        if len(esc) >= 3:
            total = max(total, 45)
        elif len(esc) >= 2:
            total = max(total, 25)
    elif chars >= 1500:
        if len(families) >= 7:
            total = max(total, 48)
        elif len(families) >= 6:
            total = max(total, 30)

    return {"score": total, "band": _band(total),
            "families": len(families), "decisive": len(strong_decisive)}


# ============================================================================
# 五、字符层清洗
# ============================================================================

def clean_text(text: str) -> str:
    spans: list[tuple[int, int]] = []
    for m in _CODE_FENCE.finditer(text):
        spans.append((m.start(), m.end()))
    for m in _INLINE_CODE.finditer(text):
        spans.append((m.start(), m.end()))
    for m in _VERBATIM.finditer(text):
        spans.append((m.start(), m.end()))

    def protected(i: int) -> bool:
        return any(a <= i < b for a, b in spans)

    out: list[str] = []
    for i, ch in enumerate(text):
        if protected(i):
            out.append(ch)
            continue
        cp = ord(ch)
        if cp in _INVISIBLE or 0xE0000 <= cp <= 0xE007F or 0xFFF9 <= cp <= 0xFFFB:
            continue
        if cp in _NONSTD_SPACES:
            out.append(" ")
            continue
        if cp in _FULLWIDTH_LATIN and _HAN.search(text[max(0, i - 1):i]):
            out.append(_FULLWIDTH_LATIN[cp])
            continue
        out.append(ch)
    text = "".join(out)
    text = re.sub(r"[ \t]+\n", "\n", text)
    text = re.sub(r"\n{4,}", "\n\n\n", text)
    return text.strip() + "\n"


# ============================================================================
# 六、主流程
# ============================================================================

def _split_forbidden_buckets(
    terms: list[tuple[str, str, str]]
) -> tuple[tuple[str, ...], tuple[str, ...], tuple[str, ...], tuple[str, ...], list[tuple[str, str, str]]]:
    """按章节把 forbidden-expressions.md 分流到专属检测器，消除同一词双计。"""
    leak_lits: list[str] = []
    jargon_lits: list[str] = []
    colloq_lits: list[str] = []
    net_jargon_lits: list[str] = []
    general: list[tuple[str, str, str]] = []
    for term, mode, section in terms:
        if "作业自证" in section and mode != "regex":
            leak_lits.append(term)
        elif "网感风控黑话" in section and mode != "regex":
            net_jargon_lits.append(term)
        elif "伪专业黑话" in section and mode != "regex":
            jargon_lits.append(term)
        elif "过度口语化" in section and mode != "regex":
            colloq_lits.append(term)
        else:
            general.append((term, mode, section))
    return tuple(leak_lits), tuple(jargon_lits), tuple(colloq_lits), tuple(net_jargon_lits), general


def analyse(text: str, profile_key: str, forbidden: list[tuple[str, str, str]],
            fmt: str = "text", meta: dict | None = None, review: dict | None = None) -> dict:
    raw = strip_page_furniture(text[:_SCAN_CAP])
    prose = strip_markup(protect_spans(raw))
    sents = split_sentences(prose)
    paras = paragraphs(prose)
    chars = char_count(prose)
    headings = len(re.findall(r"(?m)^\s{0,3}#{1,6}\s+\S", raw))

    leak_extra, jargon_extra, colloq_extra, net_jargon_extra, general_forbidden = _split_forbidden_buckets(forbidden)

    sents_len = [char_count(s) for s in sents]
    burst = detect_burstiness(sents)
    promono = detect_para_monotony(paras)
    emd = detect_em_dash(prose, chars)
    semi = detect_semicolon(prose, chars)
    bold = detect_bold(raw, chars, headings, meta)
    leak = detect_ai_process_leak(prose, leak_extra)
    colloq = (
        detect_colloquial_register(prose, colloq_extra)
        if PROFILES[profile_key].get("forbid_colloquial")
        else {}
    )
    net_jargon = (
        detect_net_risk_jargon(prose, net_jargon_extra)
        if PROFILES[profile_key].get("forbid_net_jargon")
        else {}
    )
    imperative = (
        detect_imperative_tone(prose, raw, chars)
        if PROFILES[profile_key].get("forbid_imperative")
        else {}
    )

    metrics = {
        "chars": chars,
        "sentences": len(sents),
        "mean_sentence": round(sum(sents_len) / len(sents_len), 1) if sents_len else 0.0,
        "short_ratio": _ratio(sum(1 for x in sents_len if x <= 15), len(sents_len)),
        "long_ratio": _ratio(sum(1 for x in sents_len if x >= 50), len(sents_len)),
        "length_cv": burst["length_cv"],
        "paragraphs": len(paras),
        "paragraph_cv": promono["cv"],
        "semicolon_per_1k": semi["per_1k"],
        "em_dash_per_1k": emd["per_1k"],
        "em_dash_count": emd["count"],
        "bold_per_1k": bold["per_1k"],
        "bold_count": bold["count"],
        "headings": bold["headings"],
        "straight_quotes": len(re.findall(r'[\u4e00-\u9fff]["\']|["\'][\u4e00-\u9fff]', prose)),
        "citation_dashes": emd["citation_dashes"],
        "ai_process_leak_count": leak.get("count", 0),
        "colloquial_count": colloq.get("count", 0),
        "net_jargon_count": net_jargon.get("count", 0),
        "imperative_count": imperative.get("count", 0),
    }

    result: dict = {}

    def put(key: str, val: dict, label: str) -> None:
        if val:
            val = dict(val)
            val.setdefault("label", label)
            result[key] = val

    put("ai_process_leak", leak, "AI 作业自证腔")
    put("colloquial_register", colloq, "口语失格（大白话断言／用「它」指代法人或协议）")
    put("net_risk_jargon", net_jargon, "网感/江湖风控黑话")
    put("imperative_tone", imperative, "命令式说教腔")
    put("heading_template_echo", detect_heading_template_echo(raw), "小标题同构复读")
    put("consult_jargon", detect_consult_jargon(prose, jargon_extra), "咨询/金融伪专业黑话")
    put("colon_label_abuse", detect_colon_label_abuse(prose, paras), "冒号领起微标签体")
    put("robotic_cadence", detect_robotic_cadence(prose), "机械电报起手／播报节拍")
    put("minimalist_aphorism", detect_minimalist_aphorism(prose), "极简金句／伪克制播客腔")
    put("template_echo", detect_template_echo(prose), "模板评语高频复读")
    put("cross_section_repetition", detect_cross_section_repetition(raw), "跨章节机械复述")

    put("ai_vocab", detect_ai_vocab(prose), "AI 空心大词")
    put("formal_register", detect_formal_register(prose), "正式语域词（仅报告）")
    put("model_dialect", detect_model_dialect(prose), "模型方言词聚类")
    if "model_dialect" in result:
        result["model_dialect"]["grade"] = "F"
        result["model_dialect"]["review_reason"] = "只作模型语言指纹参照，不据此反推作者或模型，不计入 AI 味评分。"
    put("promotional", detect_promotional(prose), "宣传腔/营销词")
    put("significance", detect_significance(prose), "意义夸大")
    put("vague_attribution", detect_vague_attribution(prose), "模糊归因")
    put("neg_parallelism", detect_neg_parallel(prose), "否定平行结构")
    put("rule_of_three", detect_rule_of_three(prose), "三连排比")
    put("signpost", detect_signpost(prose), "结构宣告／机械骨架")
    put("formulaic_tail", detect_formulaic_tail(prose), "格言式/口号式收尾")
    put("opener_cliche", detect_opener_cliche(prose), "套话开头")
    put("self_qa", detect_self_qa(prose), "自问自答")
    put("hedge_stack", detect_hedge_stack(prose), "过度对冲")
    put("assistant_register", detect_assistant_register(prose), "助手腔")
    put("sycophantic", detect_sycophantic(prose), "谄媚腔")
    put("disclaimer", detect_disclaimer(prose), "模型免责声明")
    put("formulaic_headings", detect_formulaic_headings(raw), "空洞小标题")
    put("halfwidth_punct", detect_halfwidth_punct(prose), "半角标点混排")
    put("straight_quotes", detect_straight_quotes(prose), "直引号")
    put("degenerate_repetition", detect_degenerate_repetition(prose, raw), "退化重复")
    put("bullet_abuse", detect_bullet_abuse(raw, len(paras)), "清单滥用")
    put("forbidden", detect_forbidden(prose, general_forbidden), "禁用/高风险表达")

    if review and review.get("pattern_reviews"):
        apply_pattern_grades(result, review["pattern_reviews"])

    # 应用豁免额
    for key, allowance in _EXEMPT.items():
        v = result.get(key)
        if not v:
            continue
        net = (v.get("count") or 0) - allowance
        if net <= 0:
            del result[key]
        else:
            v["count"] = net
            v["exempted"] = allowance

    # 过渡语：从原文精确扣除 DNA 允许词的实际次数（修复旧版从 samples 计数的 Bug）
    trans = detect_transition(prose, chars)
    if trans:
        hits_map = trans.get("hits", {})
        allowed_hits = sum(hits_map.get(w, 0) for w in PROFILES[profile_key]["allow_phrases"])
        net_count = max(trans["count"] - allowed_hits, 0)
        net_per_1k = net_count / max(chars, 1) * 1000
        if net_count > 0 and net_per_1k > _ALLOWED_PER_1K:
            t_out = {k: v for k, v in trans.items() if k != "hits"}
            t_out["count"] = net_count
            t_out["per_1k"] = round(net_per_1k, 2)
            result["transition_cluster"] = t_out
        metrics["transition_per_1k"] = trans["per_1k"]

    inv = detect_invisible(prose)
    if inv:
        result["invisible_chars"] = {
            "label": "不可见字符（零宽/BOM/控制符）",
            "count": sum(inv.values()),
            "samples": ["、".join(f"{k}×{v}" for k, v in list(inv.items())[:5])],
        }
    nsp = detect_nonstd_spaces(prose)
    if nsp:
        result["nonstandard_spaces"] = {
            "label": "非标准空白字符",
            "count": sum(nsp.values()),
            "samples": ["、".join(f"{k}×{v}" for k, v in list(nsp.items())[:5])],
        }
    if burst["monotonous"]:
        result["sentence_monotony"] = {
            "label": "句长单调",
            "count": 1, "samples": ["句长变异系数 cv=%s（低于 0.35）" % burst["length_cv"]]}
    if promono["monotonous"]:
        result["para_monotony"] = {
            "label": "段长均一",
            "count": 1, "samples": ["段长变异系数 cv=%s（低于 0.30）" % promono["cv"]]}
    put("opener_repetition", detect_opener_repetition(paras), "段首重复")

    tws = detect_trailing_ws(raw)
    if tws["eol"] or tws["blanks"]:
        result["trailing_whitespace"] = {
            "label": "行尾多余空白（仅报告，不计分）",
            "count": tws["eol"] + tws["blanks"],
            "samples": ["%d 行行尾空格 / %d 处行尾空白" % (tws["eol"], tws["blanks"])],
        }
    bold_cap = PROFILES[profile_key].get("bold_per_1k")
    if bold_cap is not None and bold["per_1k"] > bold_cap:
        result["bold_overuse"] = {
            "label": "加粗过密（由体例纪律专检）",
            "count": bold["count"],
            "samples": ["加粗 %d 次，密度 %.2f/千字（上限 %.1f）"
                        % (bold["count"], bold["per_1k"], bold_cap)],
        }
    md = detect_md_leak(raw, fmt)
    if md.get("count"):
        result["md_leak"] = {"label": "Markdown 构件残留", "count": md["count"],
                             "samples": [f"Markdown 构件残留 {md['count']} 处"]}

    sc = score(result, chars, burst, promono)
    sc["excluded"] = {
        grade: sorted(k for k, v in result.items() if isinstance(v, dict) and v.get("grade") == grade)
        for grade in ("X", "F")
    }
    metrics["ai_tell_score"] = sc["score"]
    metrics["ai_tell_band"] = sc["band"]
    metrics["patterns_flagged"] = len([k for k in result if not k.startswith("_")])
    metrics.update(confidence(chars, sc["families"]))

    output = {
        "patterns": result,
        "metrics": metrics,
        "_dna": dna_check(prose, metrics, profile_key),
        "_score": sc,
        "non_signals": detect_non_signals(raw),
    }
    if review and review.get("rename_reviews"):
        reviewed = apply_rename_review(extract_rename_candidates(text, fmt), review)
        output["semantic_findings"] = reviewed["findings"]
        output["rename_review_summary"] = {
            "reviewed": reviewed["reviewed_count"],
            "findings": len(reviewed["findings"]),
            "candidates": len(reviewed["candidates"]),
        }
    return output


def render(result: dict, quiet: bool = False) -> str:
    m = result["metrics"]
    sc = result["_score"]
    lines: list[str] = []
    lines.append("AI 味评分：%d/100（%s）" % (sc["score"], sc["band"]))
    lines.append("置信度：%s%s" % (m["confidence"],
                                "（%s）" % m["reason"] if m.get("reason") else ""))
    lines.append("篇幅：%d 字 / %d 句 / %d 段；平均句长 %.1f 字"
                 % (m["chars"], m["sentences"], m["paragraphs"], m["mean_sentence"]))
    lines.append("")

    pats = {k: v for k, v in result["patterns"].items() if not k.startswith("_")}
    if pats:
        lines.append("命中模式（%d）：" % len(pats))
        for k, v in sorted(pats.items(),
                           key=lambda x: -(x[1].get("count") or 0)):
            grade = v.get("grade")
            tag = " [X 非AI判据]" if grade == "X" else (" [F 模型指纹仅参照]" if grade == "F" else (" [仅报告]" if k in _STYLE_ONLY else ""))
            lines.append("  · %s%s｜%s 处" % (v.get("label", k), tag, v.get("count")))
            if not quiet and v.get("review_reason"):
                lines.append("      %s" % v["review_reason"])
            if not quiet:
                for s in (v.get("samples") or [])[:3]:
                    lines.append("      %s" % s)
    else:
        lines.append("命中模式：无")
    lines.append("")

    non_signals = result.get("non_signals", {})
    if non_signals:
        summary = "；".join("%s %d 处" % (v["label"], v["count"]) for v in non_signals.values())
        lines.append("X 非 AI 判据（不计分、不单独作为改稿依据）：%s" % summary)
        lines.append("")

    findings = result.get("semantic_findings", [])
    if findings:
        lines.append("称谓/同义重命名语义复核（%d 项，不自动改正文）：" % len(findings))
        for item in findings[:5]:
            lines.append("  · [%s] %s ↔ %s：%s" % (
                item["grade"], item["term_a"], item["term_b"], item["reason"]))
            if not quiet and item.get("canonical"):
                lines.append("      建议统一为：%s（须经律师确认）" % item["canonical"])
        if len(findings) > 5:
            lines.append("  · 其余 %d 项见 JSON" % (len(findings) - 5))
        lines.append("")

    dna = result["_dna"]
    hard, ref = dna["hard_failures"], dna["ref_deviations"]
    state = "纪律项全部通过" if not hard else "纪律项 %d 项超限" % len(hard)
    if ref:
        state += "；统计参照 %d 项偏离" % len(ref)
    lines.append("体例与文风检核（%s，基准见 %s）：%s"
                 % (dna["profile_label"], dna["source"], state))
    if not quiet:
        for c in dna["checks"]:
            mark = "✓" if c["pass"] else ("✗" if c["kind"] == "hard" else "△")
            tag = "纪律" if c["kind"] == "hard" else "参照"
            lines.append("  %s [%s] %s：实测 %s ／ 基准 %s"
                         % (mark, tag, c["item"], c["actual"], c["baseline"]))
            if not c["pass"]:
                lines.append("      → %s" % c["advice"])
    else:
        for c in hard + ref:
            lines.append("  %s %s：%s" % ("✗" if c["kind"] == "hard" else "△",
                                         c["item"], c["actual"]))
    return "\n".join(lines)


def main(argv: list[str] | None = None) -> int:
    try:
        sys.stdout.reconfigure(encoding="utf-8")
    except Exception:  # noqa: BLE001
        pass

    ap = argparse.ArgumentParser(description="中文法律写作去 AI 味与体例统一检测引擎 v2.5")
    ap.add_argument("path", help="待检文件（.md/.txt/.docx/.html）")
    ap.add_argument("--profile", default="client",
                    choices=sorted(PROFILES),
                    help="文风档：client=商业常法文书 / litigation=诉讼文书 / chat=微信邮件 / public=公众号")
    ap.add_argument("--json", action="store_true", help="输出 JSON")
    ap.add_argument("--quiet", action="store_true", help="精简输出")
    ap.add_argument("--clean", action="store_true", help="输出清洗后文本")
    ap.add_argument("--forbidden", default=str(DEFAULT_FORBIDDEN), help="禁用清单路径")
    ap.add_argument("--no-forbidden", action="store_true", help="不加载禁用清单")
    ap.add_argument("--gate", type=int, default=40,
                    help="分数闸门：超过此值返回 1（默认 40）")
    ap.add_argument("--score-only", action="store_true",
                    help="退出码仅判分数，不因体例纪律项超限返回 1")
    ap.add_argument("--rename-candidates", action="store_true",
                    help="只输出称谓/同义重命名候选 JSON，不执行评分")
    ap.add_argument("--review", metavar="FILE",
                    help="读取模型复核 JSON（rename_reviews / pattern_reviews）")
    args = ap.parse_args(argv)

    path = Path(args.path)
    if not path.exists():
        print("文件不存在：%s" % path, file=sys.stderr)
        return 2
    text, note, meta = extract_text_with_meta(path)
    if not text:
        print("读取失败：%s" % note, file=sys.stderr)
        return 2

    if args.clean:
        sys.stdout.write(clean_text(text))
        return 0

    try:
        review = load_review(Path(args.review)) if args.review else None
        fmt = {"md": "markdown", "markdown": "markdown",
               "txt": "text", "docx": "docx", "docm": "docx",
               "html": "html", "htm": "html"}.get(path.suffix.lower().lstrip("."), "text")
        if args.rename_candidates:
            candidates = extract_rename_candidates(text, fmt=fmt)
            if review:
                candidates = apply_rename_review(candidates, review)
            print(json.dumps(candidates, ensure_ascii=False, indent=2))
            return 0

        forbidden = [] if args.no_forbidden else load_forbidden(Path(args.forbidden))
        result = analyse(text, args.profile, forbidden, fmt, meta=meta, review=review)
    except ValueError as exc:
        print(str(exc), file=sys.stderr)
        return 2
    if args.json:
        print(json.dumps(result, ensure_ascii=False, indent=2))
    else:
        print(render(result, quiet=args.quiet))

    score_fail = result["_score"]["score"] > args.gate
    hard_fail = bool(result["_dna"]["hard_failures"]) and not args.score_only
    return 1 if (score_fail or hard_fail) else 0


if __name__ == "__main__":
    sys.exit(main())
