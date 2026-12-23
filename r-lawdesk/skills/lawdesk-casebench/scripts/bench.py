#!/usr/bin/env python3
"""lawdesk-casebench 案件工作台状态脚本（仅依赖 Python 标准库）。

文件即事实源：matter.json（身份）+ _case_state.json（结构化状态）+ 00-案件笔记.md（叙事层）。
所有写入经 _commit()：加锁 → SHA-256 预检 → 原子替换。未知字段一律保留。

用法示例：
  python3 bench.py init --root ~/办案 --name "示例客户甲_诉讼_示例客户乙诉我方租赁纠纷_2026" --type litigation --role 被告
  python3 bench.py brief --case <案件根>
  python3 bench.py item add --case <常法卷根> --category 合同审核 --name 租赁合同审查   # 建事项子目录（常法）
  python3 bench.py fact add --case <案件根> --kind material_record --text "..." --source "05/合同.pdf" --locator "第3页第5条"
  python3 bench.py issue add --case <案件根> --title "..." ; python3 bench.py issue link --case <> --issue ISS-0001 --ref FACT-0002
  python3 bench.py task add --case <> --title "..." --due 2026-10-15 [--issue ISS-0001]
  python3 bench.py deadline add --case <> --title "举证期限届满" --date 2026-10-20 --basis "举证通知书"
  python3 bench.py artifact register --case <> --kind research --path "03_研究与分析/RA-0001/报告.md" --title "..." [--inputs RA-0001,FACT-0003]
  python3 bench.py review add --case <> --target <文件相对路径> --kind self|independent --result upheld|weakened|refuted|insufficient_evidence --note "..."
  python3 bench.py note --case <> --type strategy --question "..." --conclusion "..." [--premise --risk --next --artifact]
  python3 bench.py stale --case <> ; python3 bench.py validate --case <>
"""
from __future__ import annotations

import argparse
import datetime as dt
import hashlib
import json
import os
import re
import sys
import tempfile
import time
import uuid
from pathlib import Path

HERE = Path(__file__).resolve().parent
PRESET_DIR = HERE.parent / "assets" / "presets"
MATTER = "matter.json"
STATE = "_case_state.json"
NOTES = "00-案件笔记.md"
LOCK = ".bench.lock"
SCHEMA = 1

FACT_KINDS = {"material_record", "party_statement", "model_inference"}
NOTE_TYPES = {"qa", "user_instruction", "strategy", "fact_lead", "todo", "document", "review", "final"}
ARTIFACT_KINDS = {"research": "RA", "analysis": "AA", "draft": "DR", "final": "FN", "prep": "PR"}
REVIEW_RESULTS = {"upheld", "weakened", "refuted", "insufficient_evidence", "passed", "failed"}
PREFIX_FIELD = {"FACT": "fact_refs", "RA": "research_refs", "AA": "analysis_refs", "DR": "draft_refs",
                "FN": "draft_refs", "PR": "prep_refs", "TASK": "task_refs"}


def now() -> str:
    return dt.datetime.now().astimezone().isoformat(timespec="seconds")


def today() -> str:
    return dt.date.today().isoformat()


def die(msg: str, code: int = 1):
    print(json.dumps({"status": "error", "error": msg}, ensure_ascii=False, indent=2))
    sys.exit(code)


def out(obj):
    print(json.dumps(obj, ensure_ascii=False, indent=2))


def sha256_file(p: Path) -> str:
    h = hashlib.sha256()
    with open(p, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def sha256_bytes(b: bytes) -> str:
    return hashlib.sha256(b).hexdigest()


# ---------------------------------------------------------------- matter resolution
def resolve_root(start: str) -> Path:
    p = Path(start).expanduser().resolve()
    if p.is_file():
        p = p.parent
    for cand in [p, *p.parents]:
        if (cand / MATTER).exists():
            return cand
    die(f"未找到 {MATTER}：{start} 及其上级目录都不是已登记案件。不得伪造身份；新案用 init，旧案用 adopt。")


def load_json(p: Path):
    try:
        return json.loads(p.read_text(encoding="utf-8"))
    except Exception as e:  # noqa: BLE001
        die(f"无法读取 {p}：{e}")


def load(root: Path):
    matter = load_json(root / MATTER)
    if not (root / STATE).exists():
        die("MatterStateMissing：有 matter.json 但缺 _case_state.json，结构不完整，停止。")
    raw = (root / STATE).read_bytes()
    state = json.loads(raw.decode("utf-8"))
    mid = matter.get("matter", {}).get("id")
    if not mid or state.get("matter_id") != mid:
        die(f"MatterIdConflict：matter.id={mid} 与 state.matter_id={state.get('matter_id')} 不一致，停止，不自动修复。")
    return matter, state, sha256_bytes(raw)


def _atomic_write(p: Path, text: str):
    fd, tmp = tempfile.mkstemp(dir=str(p.parent), prefix=".tmp-", suffix=p.suffix)
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        f.write(text)
    os.replace(tmp, p)


class Lock:
    def __init__(self, root: Path):
        self.p = root / LOCK

    def __enter__(self):
        for _ in range(50):
            try:
                self.fd = os.open(self.p, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
                return self
            except FileExistsError:
                if time.time() - self.p.stat().st_mtime > 120:  # 过期锁
                    self.p.unlink(missing_ok=True)
                time.sleep(0.1)
        die("工作区被锁定（另一会话正在写入）。稍后重试，不强制覆盖。")

    def __exit__(self, *a):
        os.close(self.fd)
        self.p.unlink(missing_ok=True)


def commit(root: Path, state: dict, expected_sha: str, actor: str):
    with Lock(root):
        cur = sha256_bytes((root / STATE).read_bytes())
        if cur != expected_sha:
            die("StateStale：读取后状态已被他处修改。重新读取后再写，不强制覆盖。")
        state["last_writer"] = {"actor": actor, "at": now()}
        _atomic_write(root / STATE, json.dumps(state, ensure_ascii=False, indent=2) + "\n")


def next_id(state: dict, key: str, prefix: str, items: list, field: str) -> str:
    seq = state.setdefault("sequences", {})
    mx = seq.get(key, 0)
    for it in items:
        m = re.match(rf"{prefix}-(\d+)$", str(it.get(field, "")))
        if m:
            mx = max(mx, int(m.group(1)))
    seq[key] = mx + 1
    return f"{prefix}-{mx + 1:04d}"


def rel(root: Path, path: str) -> str:
    p = Path(path)
    if not p.is_absolute():
        p = root / p
    p = p.resolve()
    try:
        return str(p.relative_to(root))
    except ValueError:
        die(f"成果必须位于案件目录内：{path}")


# ---------------------------------------------------------------- presets
def load_preset(kind: str) -> dict:
    f = PRESET_DIR / f"{kind}.json"
    if not f.exists():
        die(f"未知案件类型 {kind}；可用：{', '.join(sorted(x.stem for x in PRESET_DIR.glob('*.json')))}")
    return load_json(f)


# ---------------------------------------------------------------- commands
def cmd_init(a):
    if not a.type:
        det = detect_type(Path(a.detect_from).expanduser().resolve()) if a.detect_from else {"best": None}
        if not det["best"]:
            die("未指定 --type，且无法从 --detect-from 判断案件类型；请用户确认（litigation 诉讼 / counsel 常法 / non-litigation 专项）。")
        a.type = det["best"]
    preset = load_preset(a.type)
    root = Path(a.root).expanduser().resolve() / a.name
    if (root / MATTER).exists():
        die(f"{root} 已是登记案件（matter.json 已存在），不重复建案。")
    root.mkdir(parents=True, exist_ok=True)
    for d in preset["directories"]:
        (root / d["dir"]).mkdir(exist_ok=True)
    mid = str(uuid.uuid4())
    matter = {
        "schema_version": SCHEMA,
        "matter": {"id": mid, "name": a.name, "code": a.code, "type": a.type, "status": "active",
                   "created_at": now()},
        "engagement": {"client": a.client, "role": a.role or "unknown", "opponents": a.opponent or []},
        "procedure": {"cause": a.cause, "court_or_forum": None, "case_number": None, "stage": a.stage or "unknown"},
        "governance": {"case_tier": a.tier, "lead_lawyer": a.lawyer},
        "layout": {"preset": a.type, "readonly_dirs": [d["dir"] for d in preset["directories"] if d.get("readonly")],
                   "dirs": {d["role"]: d["dir"] for d in preset["directories"]}},
    }
    state = {"schema_version": SCHEMA, "matter_id": mid, "case_name": a.name, "facts": [], "issues": [],
             "pending_items": [], "deadlines": [], "artifacts": [], "reviews": [], "sequences": {},
             "last_writer": {"actor": a.actor, "at": now()}, "handoff_history": []}
    _atomic_write(root / MATTER, json.dumps(matter, ensure_ascii=False, indent=2) + "\n")
    _atomic_write(root / STATE, json.dumps(state, ensure_ascii=False, indent=2) + "\n")
    _atomic_write(root / NOTES, f"# {a.name} · 案件笔记\n\n> 按日期追加。记录案情脉络、用户指示、策略取舍、阶段结论、待办和成果路径；不复制整份回答。\n")
    made = _write_management_files(root, matter, preset)
    out({"status": "created", "root": str(root), "matter_id": mid, "type": a.type, "dirs": [d["dir"] for d in preset["directories"]],
         "management_files": made})


def cmd_adopt(a):
    """把已有目录（如 new-case 旧 12 目录）纳入托管：只加控制文件，不移动、不改名任何材料。"""
    root = Path(a.case).expanduser().resolve()
    if (root / MATTER).exists():
        die("已托管，无需 adopt。")
    preset = load_preset(a.type)
    existing = sorted(p.name for p in root.iterdir() if p.is_dir())

    def hit_dir(d):
        ms = d["match"] if isinstance(d["match"], list) else [d["match"]]
        return next((x for x in existing if any(m in x for m in ms)), None)

    dirs, missing = {}, []
    for d in preset["directories"]:
        hit = hit_dir(d)
        if hit:
            dirs[d["role"]] = hit
        else:
            missing.append(d["dir"])
    if not a.apply:
        out({"status": "dry-run", "root": str(root), "mapped": dirs, "would_create": missing,
             "note": "演练未写入。确认后加 --apply。材料一律不移动。"})
        return
    for m in missing:
        (root / m).mkdir(exist_ok=True)
        dirs[next(d["role"] for d in preset["directories"] if d["dir"] == m)] = m
    a.root, a.name = str(root.parent), root.name
    mid = str(uuid.uuid4())
    matter = {"schema_version": SCHEMA,
              "matter": {"id": mid, "name": root.name, "code": None, "type": a.type, "status": "active",
                         "created_at": now(), "adopted": True},
              "engagement": {"client": None, "role": "unknown", "opponents": []},
              "procedure": {"cause": None, "court_or_forum": None, "case_number": None, "stage": "unknown"},
              "governance": {"case_tier": None, "lead_lawyer": None},
              "layout": {"preset": a.type, "dirs": dirs,
                         "readonly_dirs": [dirs[d["role"]] for d in preset["directories"] if d.get("readonly")]}}
    state = {"schema_version": SCHEMA, "matter_id": mid, "case_name": root.name, "facts": [], "issues": [],
             "pending_items": [], "deadlines": [], "artifacts": [], "reviews": [], "sequences": {},
             "last_writer": {"actor": a.actor, "at": now()}, "handoff_history": []}
    _atomic_write(root / MATTER, json.dumps(matter, ensure_ascii=False, indent=2) + "\n")
    _atomic_write(root / STATE, json.dumps(state, ensure_ascii=False, indent=2) + "\n")
    if not (root / NOTES).exists():
        _atomic_write(root / NOTES, f"# {root.name} · 案件笔记\n\n> 由既有目录纳入托管；分类属性（type/role/stage）待用户补齐。\n")
    out({"status": "adopted", "matter_id": mid, "mapped": dirs, "created": missing})


def cmd_fact(a):
    root = resolve_root(a.case)
    _, st, sha = load(root)
    if a.action == "add":
        if a.kind not in FACT_KINDS:
            die(f"kind 须为 {sorted(FACT_KINDS)}")
        if a.kind == "material_record" and not (a.source and a.locator):
            die("material_record 必须同时给出 --source（文件）与 --locator（页码/条款）。无法定位的只能记为 party_statement 或 fact_lead 笔记。")
        fid = next_id(st, "fact", "FACT", st["facts"], "fact_id")
        st["facts"].append({"fact_id": fid, "kind": a.kind, "text": a.text, "source": a.source,
                            "locator": a.locator, "verified": bool(a.verified), "supersedes": a.supersedes,
                            "created_at": now()})
        commit(root, st, sha, a.actor)
        out({"status": "ok", "fact_id": fid})
    else:
        rows = [f for f in st["facts"] if not a.kind or f["kind"] == a.kind]
        out(rows)


def cmd_issue(a):
    root = resolve_root(a.case)
    _, st, sha = load(root)
    if a.action == "add":
        iid = next_id(st, "issue", "ISS", st["issues"], "issue_id")
        st["issues"].append({"issue_id": iid, "title": a.title, "status": "active", "fact_refs": [],
                             "research_refs": [], "analysis_refs": [], "draft_refs": [], "prep_refs": [],
                             "current_position": {"summary": a.position or "", "confidence": "unknown"},
                             "counterarguments": [], "evidence_gaps": [], "created_at": now(), "updated_at": now()})
        commit(root, st, sha, a.actor)
        out({"status": "ok", "issue_id": iid})
    elif a.action == "link":
        iss = next((i for i in st["issues"] if i["issue_id"] == a.issue), None) or die(f"无此争点 {a.issue}")
        for ref in a.ref.split(","):
            ref = ref.strip()
            field = PREFIX_FIELD.get(ref.split("-")[0]) or die(f"无法识别引用前缀：{ref}")
            if field == "task_refs":
                die("待办用 task add --issue 关联")
            if ref not in iss.setdefault(field, []):
                iss[field].append(ref)
        if a.gap:
            iss["evidence_gaps"].append(a.gap)
        if a.counter:
            iss["counterarguments"].append(a.counter)
        if a.position:
            iss["current_position"]["summary"] = a.position
        iss["updated_at"] = now()
        commit(root, st, sha, a.actor)
        out({"status": "ok", "issue": iss})
    else:
        out(st["issues"])


def cmd_task(a):
    root = resolve_root(a.case)
    _, st, sha = load(root)
    if a.action == "add":
        tid = next_id(st, "task", "TASK", st["pending_items"], "item_id")
        st["pending_items"].append({"item_id": tid, "title": a.title, "owner": a.owner, "due": a.due,
                                    "issue_ref": a.issue, "status": "open", "created_at": now()})
        commit(root, st, sha, a.actor)
        out({"status": "ok", "item_id": tid})
    elif a.action == "close":
        t = next((x for x in st["pending_items"] if x["item_id"] == a.id), None) or die(f"无此待办 {a.id}")
        t["status"], t["closed_at"], t["close_note"] = "closed", now(), a.note
        commit(root, st, sha, a.actor)
        out({"status": "ok"})
    else:
        out([t for t in st["pending_items"] if t["status"] == "open"])


def cmd_deadline(a):
    root = resolve_root(a.case)
    mt, st, sha = load(root)
    if a.action == "add":
        mtype = (mt.get("matter") or {}).get("type") or (mt.get("layout") or {}).get("preset") or ""
        if mtype != "litigation" and not getattr(a, "manual", False):
            die("非诉讼项目（顾问/专项等）禁止自动登记日程期限；仅诉讼项目的传票、判决、裁定等法院文书期限可自动入日程。顾问合同核对日期请记入笔记，确需入日程请在面板手动登记。")
        did = next_id(st, "deadline", "DL", st.setdefault("deadlines", []), "deadline_id")
        item = {"deadline_id": did, "title": a.title, "date": a.date, "basis": a.basis,
                "verified": bool(a.verified), "status": "open"}
        if getattr(a, "manual", False):
            item["source"] = "manual"
        st["deadlines"].append(item)
        commit(root, st, sha, a.actor)
        out({"status": "ok", "deadline_id": did})
    else:
        out(sorted([d for d in st.get("deadlines", []) if d["status"] == "open"], key=lambda d: d["date"]))


def cmd_artifact(a):
    root = resolve_root(a.case)
    _, st, sha = load(root)
    if a.kind not in ARTIFACT_KINDS:
        die(f"kind 须为 {sorted(ARTIFACT_KINDS)}")
    r = rel(root, a.path)
    f = root / r
    if not f.exists():
        die(f"文件不存在：{r}")
    prefix = ARTIFACT_KINDS[a.kind]
    aid = next_id(st, f"artifact_{prefix}", prefix, st["artifacts"], "artifact_id")
    inputs = []
    for ref in (a.inputs.split(",") if a.inputs else []):
        ref = ref.strip()
        src = next((x for x in st["artifacts"] if x["artifact_id"] == ref), None)
        inputs.append({"ref": ref, "sha256": src["sha256"] if src else None})
    st["artifacts"].append({"artifact_id": aid, "kind": a.kind, "title": a.title, "path": r,
                            "sha256": sha256_file(f), "inputs": inputs, "applicable_date": a.as_of or today(),
                            "status": "current", "created_at": now(), "harness": a.actor})
    commit(root, st, sha, a.actor)
    out({"status": "ok", "artifact_id": aid, "path": r})


def cmd_review(a):
    root = resolve_root(a.case)
    _, st, sha = load(root)
    r = rel(root, a.target)
    if a.result not in REVIEW_RESULTS:
        die(f"result 须为 {sorted(REVIEW_RESULTS)}")
    rid = next_id(st, "review", "REV", st["reviews"], "review_id")
    st["reviews"].append({"review_id": rid, "kind": a.kind, "target": r, "target_sha256": sha256_file(root / r),
                          "result": a.result, "note": a.note, "at": now(), "by": a.actor})
    commit(root, st, sha, a.actor)
    out({"status": "ok", "review_id": rid,
         "label": "主办自查" if a.kind == "self" else "独立复核（用户触发）"})


def cmd_note(a):
    root = resolve_root(a.case)
    load(root)  # 身份预检
    if a.type not in NOTE_TYPES:
        die(f"type 须为 {sorted(NOTE_TYPES)}")
    notes = root / NOTES
    body = notes.read_text(encoding="utf-8") if notes.exists() else ""
    key = sha256_bytes(f"{today()}|{a.type}|{a.question}|{a.conclusion}|{a.artifact}".encode())[:12]
    if f"<!-- {key} -->" in body:
        out({"status": "duplicate-skipped"})
        return
    label = "线索（未核）" if a.type == "fact_lead" else a.type
    lines = [f"\n[{dt.datetime.now():%Y-%m-%d %H:%M} · {label} · {a.actor}] <!-- {key} -->"]
    for k, v in [("问题", a.question), ("结论", a.conclusion), ("前提", a.premise), ("风险/待核", a.risk),
                 ("后续", a.next), ("关联成果", a.artifact)]:
        if v:
            lines.append(f"- {k}：{v}")
    with Lock(root):
        with open(notes, "a", encoding="utf-8") as f:
            f.write("\n".join(lines) + "\n")
    out({"status": "appended"})


def stale_report(root: Path, st: dict):
    by_id = {x["artifact_id"]: x for x in st["artifacts"]}
    stale_art, stale_rev, missing = [], [], []
    for x in st["artifacts"]:
        f = root / x["path"]
        if not f.exists():
            missing.append(x["artifact_id"])
            continue
        if sha256_file(f) != x["sha256"]:
            stale_art.append({"artifact_id": x["artifact_id"], "reason": "文件在登记后被修改，需重新登记为新版本"})
        for inp in x.get("inputs", []):
            src = by_id.get(inp["ref"])
            if src and inp.get("sha256") and src["sha256"] != inp["sha256"]:
                stale_art.append({"artifact_id": x["artifact_id"], "reason": f"输入 {inp['ref']} 已更新"})
    for rv in st["reviews"]:
        f = root / rv["target"]
        if f.exists() and sha256_file(f) != rv["target_sha256"]:
            stale_rev.append({"review_id": rv["review_id"], "target": rv["target"], "reason": "被核文件已变化，复核失效"})
    return {"stale_artifacts": stale_art, "stale_reviews": stale_rev, "missing_files": missing}


def cmd_stale(a):
    root = resolve_root(a.case)
    _, st, _ = load(root)
    out(stale_report(root, st))


def _trunc(s: str, limit: int = 180) -> str:
    s = str(s or "").strip()
    return s if len(s) <= limit else s[:limit] + "…"


def _match_topic(topic: str, *texts) -> bool:
    if not topic:
        return True
    toks = [t for t in re.split(r"[\s,，、/_-]+", topic.lower()) if t]
    joined = " ".join(str(x or "") for x in texts).lower()
    return any(tok in joined for tok in toks)


def cmd_brief(a):
    root = resolve_root(a.case)
    m, st, _ = load(root)
    notes = (root / NOTES).read_text(encoding="utf-8") if (root / NOTES).exists() else ""
    entries = [e.strip() for e in re.split(r"\n(?=\[\d{4}-\d{2}-\d{2})", notes) if e.strip()]
    t = dt.date.today()
    dls = []
    for d in st.get("deadlines", []):
        if d["status"] != "open":
            continue
        try:
            left = (dt.date.fromisoformat(d["date"]) - t).days
        except ValueError:
            left = None
        dls.append({**d, "days_left": left})
    dls = sorted(dls, key=lambda d: d["date"])

    topic = getattr(a, "topic", None) or ""
    full = bool(getattr(a, "full", False))
    compact = bool(getattr(a, "compact", False)) or (not full and m["matter"].get("type") == "counsel")

    if compact:
        urgent_dls = [d for d in dls if d["days_left"] is None or d["days_left"] <= 7 or not d.get("verified")]
        issues = [
            {"id": i["issue_id"], "title": i["title"], "position": _trunc(i["current_position"]["summary"], 140)}
            for i in st["issues"]
            if i["status"] == "active" and _match_topic(topic, i["title"], i["current_position"]["summary"])
        ]
        tasks = [
            {"id": x["item_id"], "title": _trunc(x["title"], 120), "due": x.get("due")}
            for x in st["pending_items"]
            if x["status"] == "open" and _match_topic(topic, x["title"])
        ]
        matched_notes = [e for e in entries if _match_topic(topic, e)] if topic else entries
        arts = [
            {"id": x["artifact_id"], "title": x["title"], "path": x["path"]}
            for x in st["artifacts"]
            if _match_topic(topic, x["title"], x["path"])
        ][-5:]
        sr = stale_report(root, st)
        out({
            "mode": "compact",
            "topic": topic or None,
            "matter": {"name": m["matter"]["name"], "type": m["matter"].get("type"), "client": m["engagement"].get("client")},
            "urgent_deadlines": urgent_dls,
            "open_deadlines_total": len(dls),
            "open_issues": issues[-5:],
            "open_tasks": tasks[-8:],
            "recent_artifacts": arts,
            "last_notes": [_trunc(e, 260) for e in matched_notes[-3:]],
            "stale_counts": {
                "artifacts": len(sr["stale_artifacts"]),
                "reviews": len(sr["stale_reviews"]),
                "missing": len(sr["missing_files"]),
            },
        })
        return

    out({
        "mode": "full",
        "matter": m["matter"], "engagement": m["engagement"], "procedure": m["procedure"],
        "case_tier": m.get("governance", {}).get("case_tier"),
        "open_issues": [{"id": i["issue_id"], "title": i["title"], "position": i["current_position"]["summary"],
                         "gaps": i.get("evidence_gaps", [])} for i in st["issues"] if i["status"] == "active"],
        "open_tasks": [t_ for t_ in st["pending_items"] if t_["status"] == "open"],
        "deadlines": dls,
        "facts": {k: sum(1 for f in st["facts"] if f["kind"] == k) for k in FACT_KINDS},
        "unverified_facts": [f["fact_id"] for f in st["facts"] if not f.get("verified")],
        "artifacts": [{"id": x["artifact_id"], "title": x["title"], "path": x["path"]} for x in st["artifacts"][-10:]],
        "last_notes": entries[-3:] if len(entries) >= 1 else [],
        **stale_report(root, st),
    })


def cmd_quick_note(a):
    """L1 极速收工：仅追加 1 条精简 qa 笔记到 00-案件笔记.md，不改 _case_state.json。"""
    a.type = "qa"
    if not hasattr(a, "premise"):
        a.premise = None
    if not hasattr(a, "risk"):
        a.risk = None
    cmd_note(a)


def cmd_validate(a):
    root = resolve_root(a.case)
    m, st, _ = load(root)
    errors, warnings = [], []
    for d in m["layout"]["dirs"].values():
        if not (root / d).is_dir():
            warnings.append(f"目录缺失：{d}")
        if re.search(r"[\U0001F000-\U0001FAFF\u2600-\u27BF]", d) or " " in d:
            warnings.append(f"目录名不符合命名规范（应为 NN_名称，不含 emoji 与空格）：{d}")
    seen = set()
    for i in st["issues"]:
        if i["issue_id"] in seen:
            errors.append(f"争点编号重复：{i['issue_id']}")
        seen.add(i["issue_id"])
        if i["title"] == i["issue_id"]:
            errors.append(f"争点标题不得等于编号：{i['issue_id']}")
        known = {f["fact_id"] for f in st["facts"]} | {x["artifact_id"] for x in st["artifacts"]}
        for fld in ("fact_refs", "research_refs", "analysis_refs", "draft_refs", "prep_refs"):
            for r in i.get(fld, []):
                if r not in known:
                    warnings.append(f"{i['issue_id']} 引用尚未登记：{r}")
    for f in st["facts"]:
        if f["kind"] == "material_record" and not f.get("locator"):
            errors.append(f"{f['fact_id']} 为材料记载但无定位")
    s = stale_report(root, st)
    if s["stale_artifacts"]:
        warnings.append(f"{len(s['stale_artifacts'])} 项成果已变化或其输入已更新，需重新登记/复核：" + ", ".join(sorted({x['artifact_id'] for x in s['stale_artifacts']})))
    if s["stale_reviews"]:
        warnings.append(f"{len(s['stale_reviews'])} 条复核已因文件变化失效")
    if s["missing_files"]:
        warnings.append(f"成果文件缺失：{s['missing_files']}")
    out({"status": "valid" if not errors else "invalid", "errors": errors, "warnings": warnings})


# ---------------------------------------------------------------- 类型检测、材料归类、管理文件（吸收 new-case）
def _presets():
    return {f.stem: load_json(f) for f in sorted(PRESET_DIR.glob("*.json"))}


def detect_type(src: Path) -> dict:
    """按各预设 detection 规则打分：路径关键词 + 文件名关键词；出现诉讼材料时优先 litigation。"""
    names = [p.name for p in src.rglob("*")] if src.is_dir() else []
    path = str(src)
    scores = {}
    for pid, p in _presets().items():
        det = p.get("detection", {})
        sc = sum(3 for k in det.get("path_patterns", []) if k and k.lower() in path.lower())
        sc += sum(1 for n in names for k in det.get("material_hints", []) if k and k in n)
        if any(k in n for n in names for k in det.get("negative_hints", []) if k):
            sc -= 5
        scores[pid] = sc
    lit_hints = ["传票", "起诉状", "应诉通知书", "判决书", "裁定书"]
    if any(h in n for n in names for h in lit_hints):
        best = "litigation"
    else:
        best = max(scores, key=scores.get) if scores and max(scores.values()) > 0 else None
    return {"best": best, "scores": dict(sorted(scores.items(), key=lambda kv: -kv[1]))}


def cmd_detect(a):
    out(detect_type(Path(a.src).expanduser().resolve()))


def _classify_name(name: str, rules):
    low = name.lower()
    for r in rules:
        if any(k.lower() in low for k in r["match"]):
            return r["target"]
    return None


def cmd_classify(a):
    """把散乱材料归入案件目录：按预设 classification 顺序匹配，命中即停；用户自建子目录整体随行；
    复制保留时间戳（copy2）；--move 时移动；匹配不到的放 04（或客户材料）目录下的 _待分类/。默认演练。"""
    import shutil
    root = resolve_root(a.case)
    m, _, _ = load(root)
    preset = load_preset(m["layout"]["preset"])
    rules = preset.get("classification", [])
    fallback_role = "client_docs" if "client_docs" in m["layout"]["dirs"] else next(iter(m["layout"]["dirs"]))
    fallback = Path(m["layout"]["dirs"][fallback_role]) / "_待分类"
    src = Path(a.src).expanduser().resolve()
    plan = []
    for item in sorted(src.iterdir()):
        if item.name.startswith(".") or item.name in ("matter.json", STATE, NOTES):
            continue
        target = _classify_name(item.name, rules)
        basis = "名称"
        if target is None and item.is_dir():  # 子目录：按其中文件的多数归类
            votes = {}
            for f in item.rglob("*"):
                if f.is_file():
                    t = _classify_name(f.name, rules)
                    if t:
                        votes[t] = votes.get(t, 0) + 1
            if votes:
                target, basis = max(votes, key=votes.get), "子目录内文件多数"
        dest = root / (target or fallback) / item.name
        plan.append({"from": str(item), "to": str(dest.relative_to(root)), "basis": basis if target else "未匹配→待分类",
                     "conflict": dest.exists()})
    if not a.apply:
        out({"status": "dry-run", "items": plan, "note": "确认后加 --apply（默认复制并保留时间戳；--move 为移动）。同名冲突项不会覆盖。"})
        return
    done = []
    for it in plan:
        if it["conflict"]:
            continue
        s, d = Path(it["from"]), root / it["to"]
        d.parent.mkdir(parents=True, exist_ok=True)
        if a.move:
            shutil.move(str(s), str(d))
        elif s.is_dir():
            shutil.copytree(s, d, copy_function=shutil.copy2)
        else:
            shutil.copy2(s, d)
        done.append(it["to"])
    out({"status": "applied", "count": len(done), "skipped_conflicts": [i["to"] for i in plan if i["conflict"]]})


def _fill_template(text: str, m: dict) -> str:
    code = m["matter"].get("code") or m["matter"]["name"]
    text = text.replace("[案件编号]", code).replace("[项目编号]", code)
    for d in m["layout"]["dirs"].values():
        mnum = re.match(r"(\d+)", d)
        if mnum:
            text = text.replace("{" + mnum.group(1) + "}", d)
    text = text.replace("[案件完整名称，格式：原告+等+诉+被告+等+案由+案]", m["matter"]["name"])
    return text


def _write_management_files(root: Path, m: dict, preset: dict):
    made = []
    base = HERE.parent
    for key, fname in (("info_template", "00-案件信息.md" if m["matter"]["type"] == "litigation" else "00-项目信息.md"),):
        t = preset.get(key)
        if t and (base / t).exists() and not (root / fname).exists():
            (root / fname).write_text(_fill_template((base / t).read_text(encoding="utf-8"), m), encoding="utf-8")
            made.append(fname)
    t = preset.get("timesheet_template")
    if t and (base / t).exists():
        sched_rel = m["layout"]["dirs"].get("schedule")
        f = (root / sched_rel / "工时记录.md") if sched_rel and (root / sched_rel).is_dir() else root / "00-工时记录.md"
        if not f.exists():
            f.write_text(_fill_template((base / t).read_text(encoding="utf-8"), m), encoding="utf-8")
            made.append(str(f.relative_to(root)))
    return made


def cmd_time(a):
    """工时登记：有日程目录写入其 工时记录.md，否则写卷根 00-工时记录.md（无则新建简表）。"""
    root = resolve_root(a.case)
    m, _, _ = load(root)
    sched_rel = m["layout"]["dirs"].get("schedule")
    f = (root / sched_rel / "工时记录.md") if sched_rel and (root / sched_rel).is_dir() else root / "00-工时记录.md"
    if not f.exists():
        f.write_text(f"# {m['matter']['name']} 工时记录\n\n| 日期 | 起止时间 | 工作时长 | 代理人 | 工作内容摘要 | 费率(元/小时) | 费用(元) | 关联文书/工作成果 |\n"
                     "|---|---|---|---|---|---|---|---|\n", encoding="utf-8")
    fee = f"{float(a.hours) * float(a.rate):.2f}" if a.rate else ""
    row = f"| {a.date or today()} | {a.span or ''} | {a.hours}小时 | {a.who or ''} | {a.work} | {a.rate or ''} | {fee} | {a.output or ''} |\n"
    with open(f, "a", encoding="utf-8") as fh:
        fh.write(row)
    out({"status": "ok", "file": str(f.relative_to(root)), "row": row.strip()})


def cmd_item(a):
    """常法事项子目录：在业务目录（如 01_合同审核）下建 YYMMDD_事项名/{01_客户文件,02_律师工作,90_转换件}，编号取建事项当日日期。"""
    root = resolve_root(a.case)
    m, _, _ = load(root)
    preset = load_preset(m["layout"]["preset"])
    struct = preset.get("item_structure", {})
    cats = {d["dir"].split("_", 1)[-1]: d["dir"] for d in preset["directories"] if d.get("items")}
    if not cats:
        die(f"预设 {m['layout']['preset']} 不支持事项子目录（仅常法 counsel 支持）。")
    if a.action == "list":
        rows = []
        for d in cats.values():
            base = root / d
            items = sorted(p.name for p in base.iterdir() if p.is_dir()) if base.is_dir() else []
            rows.append({"category": d, "items": items})
        out(rows)
        return
    cat_dir = next((d for suf, d in cats.items() if a.category in (suf, d)), None)
    if not cat_dir:
        die(f"无此事项类别 {a.category}；可用：{', '.join(sorted(cats.values()))}")
    if not a.name:
        die("缺 --name（事项名，如：租赁合同审查）")
    base = root / cat_dir
    stamp = dt.date.today().strftime("%y%m%d")
    item_dir = f"{stamp}_{a.name}"
    n = 2
    while (base / item_dir).exists():
        item_dir = f"{stamp}_{a.name}_{n}"
        n += 1
    for sub in struct.get("dirs", []):
        (base / item_dir / sub).mkdir(parents=True, exist_ok=True)
    rel_item = str((base / item_dir).relative_to(root))
    out({"status": "ok", "item": rel_item, "subdirs": struct.get("dirs", []),
         "readonly_subdirs": struct.get("readonly", []),
         "note": "客户来件放 01_客户文件（只读）；律师工作与文书任务放 02_律师工作；转换件在事项内 90_转换件。"})


def cmd_board(a):
    """生成人读视图 00-待办与期限.md（以 _case_state.json 为准，本文件可随时重建，不手改）。"""
    root = resolve_root(a.case)
    m, st, _ = load(root)
    t = dt.date.today()
    lines = [f"# {m['matter']['name']} · 待办与期限", "", f"> 由 bench.py board 于 {now()} 生成；以 _case_state.json 为准，请勿手改本文件。", "",
             "## 期限", "| 期限 | 日期 | 剩余天数 | 依据 | 已核原件 |", "|---|---|---|---|---|"]
    for d in sorted([d for d in st.get("deadlines", []) if d["status"] == "open"], key=lambda d: d["date"]):
        try:
            left = (dt.date.fromisoformat(d["date"]) - t).days
        except ValueError:
            left = "?"
        lines.append(f"| {d['title']} | {d['date']} | {left} | {d.get('basis') or ''} | {'✓' if d.get('verified') else '需核'} |")
    lines += ["", "## 待办", "| 编号 | 事项 | 负责人 | 截止 | 关联争点 |", "|---|---|---|---|---|"]
    for x in st["pending_items"]:
        if x["status"] == "open":
            lines.append(f"| {x['item_id']} | {x['title']} | {x.get('owner') or ''} | {x.get('due') or ''} | {x.get('issue_ref') or ''} |")
    lines += ["", "## 争点", "| 编号 | 争点 | 当前立场 | 证据缺口 |", "|---|---|---|---|"]
    for i in st["issues"]:
        if i["status"] == "active":
            lines.append(f"| {i['issue_id']} | {i['title']} | {i['current_position']['summary']} | {'；'.join(i.get('evidence_gaps', []))} |")
    (root / "00-待办与期限.md").write_text("\n".join(lines) + "\n", encoding="utf-8")
    out({"status": "ok", "file": "00-待办与期限.md"})


# ---------------------------------------------------------------- 中间件安全清理
PROTECTED_DIR_NAMES = {
    "01_客户文件", "01_委托材料", "02_客户提供", "06_对方提交", "07_法院文件",
    "01 - 🤝 委托材料", "04 - 📤 客户提供", "05 - 📎 证据材料",
    "07 - 📥 对方提交", "08 - 🏛️ 法院送达",
    "发出文件", "定稿", "案例原文",
}
PROTECTED_FILES = {
    MATTER, STATE, NOTES, "00-案件信息.md", "00-项目信息.md",
    "00-工时记录.md", "00-待办与期限.md", "WORKLOG.md",
}
SAFE_TEMP_DIR_EXACT = {"_logs", "_tmp", "_pages", "_pdf_pages", "_render", "render_png", "原始响应", "__pycache__"}
SAFE_TEMP_DIR_RE = re.compile(r"^(_preview.*|_qa_render.*|render_v\d+.*|render_png.*|_.*解包.*)$", re.I)
IMAGE_ONLY_DUMP_DIR_RE = re.compile(r"(PNG|识读图|页图|页面图)$", re.I)
IMAGE_EXTS = {".png", ".jpg", ".jpeg", ".webp", ".bmp"}
SAFE_TEMP_FILE_RE = re.compile(
    r"^(bench_brief\.txt|validate\.txt|style_guard.*\.(txt|json)|worklog_entry.*\.md|"
    r"dryrun_.*\.docx|~\$.*|"
    r"(extract_|worklog_append|make_v\d+|verify_independent|tmp_).*\.py)$",
    re.I,
)
ARCHIVE_DRAFT_DIR_NAMES = {
    "10-素材与提纲", "20-过程稿", "30-自查与复核",
    "微信答复工作底稿", "批注底稿", "批注工作底稿", "审查底稿",
}


def _is_image_only_dir(p: Path) -> bool:
    files = [f for f in p.rglob("*") if f.is_file()]
    return bool(files) and all(f.suffix.lower() in IMAGE_EXTS for f in files)


def _dir_stats(p: Path) -> tuple[int, int]:
    if p.is_file():
        try:
            return 1, p.stat().st_size
        except OSError:
            return 1, 0
    cnt, total = 0, 0
    for f in p.rglob("*"):
        if f.is_file():
            cnt += 1
            try:
                total += f.stat().st_size
            except OSError:
                pass
    return cnt, total


def _is_protected_path(rel_parts: tuple[str, ...], readonly_roots: set[str]) -> bool:
    if not rel_parts:
        return True
    if rel_parts[0] in readonly_roots:
        return True
    if any(part in PROTECTED_DIR_NAMES for part in rel_parts):
        return True
    if len(rel_parts) == 1 and (rel_parts[0] in PROTECTED_FILES or rel_parts[0].startswith("WORKLOG-archive-")):
        return True
    return False


def _has_final_deliverable(anchor: Path) -> bool:
    """向上两层内是否存在非空的 发出文件/ 或 定稿/ 目录，用于 archive 档二次安全保护。"""
    for cand_base in (anchor.parent, anchor.parent.parent):
        for fname in ("发出文件", "定稿"):
            d = cand_base / fname
            if d.is_dir() and any(x.is_file() for x in d.rglob("*")):
                return True
    return False


def cmd_clean(a):
    """安全清理案件目录中的中间件垃圾。默认 --dry-run 只预览不删除，加 --apply 才执行。"""
    import shutil
    root = resolve_root(a.case)
    m, _, _ = load(root)
    readonly_roots = set(m.get("layout", {}).get("readonly_dirs", []))
    scan_root = (root / a.scope).resolve() if a.scope else root
    try:
        scan_root.relative_to(root)
    except ValueError:
        die(f"--scope 必须位于案件目录内：{a.scope}")
    if not scan_root.exists():
        die(f"扫描目录不存在：{scan_root}")

    cutoff = time.time() - max(0, int(a.days)) * 86400
    targets: list[tuple[str, Path, int, int]] = []
    claimed_dirs: list[Path] = []

    def under_claimed(p: Path) -> bool:
        return any(c == p or c in p.parents for c in claimed_dirs)

    for cur_str, dirnames, filenames in os.walk(scan_root):
        cur = Path(cur_str)
        rel_cur = cur.relative_to(root).parts
        if cur != root and _is_protected_path(rel_cur, readonly_roots):
            dirnames[:] = []
            continue
        if under_claimed(cur):
            dirnames[:] = []
            continue

        keep_dirs = []
        for dname in sorted(dirnames):
            dp = cur / dname
            rel_d = dp.relative_to(root).parts
            if _is_protected_path(rel_d, readonly_roots):
                continue
            cat = None
            if dname in SAFE_TEMP_DIR_EXACT or SAFE_TEMP_DIR_RE.match(dname):
                if dname in ("_pages", "_pdf_pages", "_render", "render_png") or SAFE_TEMP_DIR_RE.match(dname):
                    cat = "render_preview_or_pages"
                elif dname == "原始响应":
                    cat = "raw_json_responses"
                else:
                    cat = "logs_and_tmp_dirs"
            elif IMAGE_ONLY_DUMP_DIR_RE.search(dname) and _is_image_only_dir(dp):
                cat = "render_preview_or_pages"
            elif a.mode == "archive" and dname in ARCHIVE_DRAFT_DIR_NAMES:
                latest_mtime = max((f.stat().st_mtime for f in dp.rglob("*") if f.is_file()), default=dp.stat().st_mtime)
                if latest_mtime <= cutoff and _has_final_deliverable(dp):
                    cat = "archived_process_drafts"
            if cat:
                fc, sz = _dir_stats(dp)
                targets.append((cat, dp, fc, sz))
                claimed_dirs.append(dp)
            else:
                keep_dirs.append(dname)
        dirnames[:] = keep_dirs

        for fname in sorted(filenames):
            fp = cur / fname
            rel_f = fp.relative_to(root).parts
            if _is_protected_path(rel_f, readonly_roots):
                continue
            cat = None
            if ".bak-" in fname:
                cat = "timestamped_bak_files"
            elif SAFE_TEMP_FILE_RE.match(fname):
                cat = "temp_logs_and_scripts"
            elif a.mode == "archive" and fname.endswith(".py"):
                if fp.stat().st_mtime <= cutoff and _has_final_deliverable(fp):
                    cat = "archived_helper_scripts"
            if cat:
                fc, sz = _dir_stats(fp)
                targets.append((cat, fp, fc, sz))

    summary = {}
    total_files, total_bytes = 0, 0
    for cat, p, fc, sz in targets:
        s = summary.setdefault(cat, {"entries": 0, "files": 0, "mb": 0.0})
        s["entries"] += 1
        s["files"] += fc
        s["mb"] = round(s["mb"] + sz / (1024 * 1024), 2)
        total_files += fc
        total_bytes += sz

    deleted = 0
    errors = []
    def _rm_readonly(func, path, _exc):
        try:
            os.chmod(path, 0o666)
            func(path)
        except OSError:
            pass

    if a.apply:
        for _, p, _, _ in targets:
            try:
                if p.is_dir():
                    shutil.rmtree(p, onerror=_rm_readonly)
                elif p.exists():
                    try:
                        p.unlink()
                    except PermissionError:
                        os.chmod(p, 0o666)
                        p.unlink()
                deleted += 1
            except OSError as exc:
                errors.append({"path": str(p.relative_to(root)), "error": str(exc)})

    sample_limit = len(targets) if a.verbose else 35
    out({
        "status": "applied" if a.apply else "dry-run",
        "mode": a.mode,
        "days_threshold": a.days if a.mode == "archive" else None,
        "case": str(root),
        "total_entries": len(targets),
        "total_files": total_files,
        "total_mb": round(total_bytes / (1024 * 1024), 2),
        "by_category": summary,
        "deleted_entries": deleted if a.apply else 0,
        "errors": errors,
        "items": [
            {"category": cat, "type": "dir" if p.is_dir() else "file", "files": fc,
             "mb": round(sz / (1024 * 1024), 2), "path": str(p.relative_to(root))}
            for cat, p, fc, sz in sorted(targets, key=lambda x: -x[3])[:sample_limit]
        ],
        "truncated": max(0, len(targets) - sample_limit),
        "protected_note": "永不触碰只读原件目录、发出文件/定稿、状态文件、案件笔记、WORKLOG 及 90_转换件/*.md 文本件。",
    })


def main():
    p = argparse.ArgumentParser(description="lawdesk-casebench 案件工作台")
    p.add_argument("--actor", default=os.environ.get("BENCH_ACTOR", "claude"))
    sub = p.add_subparsers(dest="cmd", required=True)

    s = sub.add_parser("init"); s.add_argument("--root", required=True); s.add_argument("--name", required=True)
    s.add_argument("--type"); s.add_argument("--detect-from", dest="detect_from"); s.add_argument("--code"); s.add_argument("--client")
    s.add_argument("--role"); s.add_argument("--cause"); s.add_argument("--opponent", action="append")
    s.add_argument("--stage"); s.add_argument("--tier", choices=["routine", "complex", "critical"])
    s.add_argument("--lawyer"); s.set_defaults(fn=cmd_init)

    s = sub.add_parser("adopt"); s.add_argument("--case", required=True); s.add_argument("--type", default="litigation")
    s.add_argument("--apply", action="store_true"); s.set_defaults(fn=cmd_adopt)

    s = sub.add_parser("fact"); s.add_argument("action", choices=["add", "list"]); s.add_argument("--case", required=True)
    s.add_argument("--kind"); s.add_argument("--text"); s.add_argument("--source"); s.add_argument("--locator")
    s.add_argument("--verified", action="store_true"); s.add_argument("--supersedes"); s.set_defaults(fn=cmd_fact)

    s = sub.add_parser("issue"); s.add_argument("action", choices=["add", "link", "list"]); s.add_argument("--case", required=True)
    s.add_argument("--title"); s.add_argument("--issue"); s.add_argument("--ref", default="")
    s.add_argument("--gap"); s.add_argument("--counter"); s.add_argument("--position"); s.set_defaults(fn=cmd_issue)

    s = sub.add_parser("task"); s.add_argument("action", choices=["add", "close", "list"]); s.add_argument("--case", required=True)
    s.add_argument("--title"); s.add_argument("--owner"); s.add_argument("--due"); s.add_argument("--issue")
    s.add_argument("--id"); s.add_argument("--note"); s.set_defaults(fn=cmd_task)

    s = sub.add_parser("deadline"); s.add_argument("action", choices=["add", "list"]); s.add_argument("--case", required=True)
    s.add_argument("--title"); s.add_argument("--date"); s.add_argument("--basis"); s.add_argument("--verified", action="store_true"); s.add_argument("--manual", action="store_true")
    s.set_defaults(fn=cmd_deadline)

    s = sub.add_parser("artifact"); s.add_argument("action", choices=["register"]); s.add_argument("--case", required=True)
    s.add_argument("--kind", required=True); s.add_argument("--path", required=True); s.add_argument("--title", required=True)
    s.add_argument("--inputs"); s.add_argument("--as-of", dest="as_of"); s.set_defaults(fn=cmd_artifact)

    s = sub.add_parser("review"); s.add_argument("action", choices=["add"]); s.add_argument("--case", required=True)
    s.add_argument("--target", required=True); s.add_argument("--kind", choices=["self", "independent"], required=True)
    s.add_argument("--result", required=True); s.add_argument("--note"); s.set_defaults(fn=cmd_review)

    s = sub.add_parser("note"); s.add_argument("--case", required=True); s.add_argument("--type", required=True)
    for k in ("question", "conclusion", "premise", "risk", "next", "artifact"):
        s.add_argument(f"--{k}")
    s.set_defaults(fn=cmd_note)

    s = sub.add_parser("detect"); s.add_argument("--src", required=True); s.set_defaults(fn=cmd_detect)
    s = sub.add_parser("classify"); s.add_argument("--case", required=True); s.add_argument("--src", required=True)
    s.add_argument("--apply", action="store_true"); s.add_argument("--move", action="store_true"); s.set_defaults(fn=cmd_classify)
    s = sub.add_parser("item"); s.add_argument("action", choices=["add", "list"]); s.add_argument("--case", required=True)
    s.add_argument("--category"); s.add_argument("--name"); s.set_defaults(fn=cmd_item)
    s = sub.add_parser("time"); s.add_argument("action", choices=["add"]); s.add_argument("--case", required=True)
    s.add_argument("--date"); s.add_argument("--span"); s.add_argument("--hours", required=True); s.add_argument("--who")
    s.add_argument("--work", required=True); s.add_argument("--rate"); s.add_argument("--output"); s.set_defaults(fn=cmd_time)
    s = sub.add_parser("quick-note"); s.add_argument("--case", required=True)
    s.add_argument("--question", required=True); s.add_argument("--conclusion", required=True)
    s.add_argument("--premise"); s.add_argument("--risk"); s.add_argument("--next"); s.add_argument("--artifact")
    s.set_defaults(fn=cmd_quick_note)

    s = sub.add_parser("brief"); s.add_argument("--case", required=True)
    s.add_argument("--compact", action="store_true"); s.add_argument("--full", action="store_true")
    s.add_argument("--topic"); s.set_defaults(fn=cmd_brief)

    s = sub.add_parser("clean"); s.add_argument("--case", required=True)
    s.add_argument("--mode", choices=["safe", "archive"], default="safe")
    s.add_argument("--days", type=int, default=30, help="archive 档旧过程稿天数门槛（默认 30）")
    s.add_argument("--scope", help="可选：仅清理案件内指定子目录（相对路径）")
    s.add_argument("--apply", action="store_true", help="真正执行删除（默认 dry-run 仅预览）")
    s.add_argument("--verbose", action="store_true", help="列出全部候选条目（默认前 35 条）")
    s.set_defaults(fn=cmd_clean)

    for name, fn in (("stale", cmd_stale), ("validate", cmd_validate), ("board", cmd_board)):
        s = sub.add_parser(name); s.add_argument("--case", required=True); s.set_defaults(fn=fn)

    a = p.parse_args()
    a.fn(a)


if __name__ == "__main__":
    main()
