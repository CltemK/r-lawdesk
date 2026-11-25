#!/usr/bin/env python3
"""案卷检索：对 90_转换件 建本地全文索引并提供查询（零外发，纯本地 SQLite）。

引擎移植自尽调检索模块 rag_index.py（思路源自 SAG-Wiki/SAG2 与 Tencent/WeKnora，均 MIT）：
BM25 + 精确串两路 RRF 融合 → 查询期扩展（种子片段抽实体/稀有词再检索，多跳）→ MMR 多样化。
诉讼增强：实体规则补证据编号（证据三/证据3/乙2）与诉讼角色人名；页码/条款/章节在切块时直接落列。

库位置：<转换件目录>/_检索/case.sqlite（增量：按转换件内容哈希，变了重切该文件）。

用法：
  python case_search.py build  <案件根|转换件目录> [--rebuild]
  python case_search.py query  <案件根|转换件目录> <查询词...> [--top N] [--rounds N] [--related N] [--context N] [--json]
  python case_search.py entity <案件根|转换件目录> <名称> [--limit N]
  python case_search.py status <案件根|转换件目录>

查询纪律：命中片段只用于定位；写入事实或对外引用时回原件按页码核对（本技能三条纪律之一）。
"""
from __future__ import annotations

import argparse
import datetime as dt
import hashlib
import json
import math
import re
import sqlite3
import sys
from pathlib import Path

INDEX_VERSION = 1
RRF_K = 60
PAGE_RE = re.compile(r"<!--\s*第\s*(\d+)\s*页\s*-->")
SOURCE_RE = re.compile(r"<!--\s*source:\s*(.+?)\s*\|")
HEAD_RE = re.compile(r"^#{1,6}\s+.+")

if sys.stdout and hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")

try:  # jieba 缺失时退化为字符二元组，检索仍可用
    import jieba
    jieba.setLogLevel(60)
except Exception:  # noqa: BLE001
    jieba = None

# ---------------------------------------------------------------- 归一化与分词
_COMMA_NUM = re.compile(r"(?<=\d),(?=\d{3}(?!\d))")
_DEC_POINT = re.compile(r"(?<=\d)\.(?=\d)")
STOP_WORDS = {"情况", "公司", "什么", "哪些", "如何", "是否", "相关", "资料", "材料", "查询", "目前", "现在",
              "主要", "以及", "及其", "有没有", "是不是", "请问", "文件", "清单", "里面", "有无", "告诉", "一下",
              "还是", "这个", "那个", "怎么", "多少", "时候"}


def norm_text(text: str) -> str:
    """索引与查询共用的归一化：千分位逗号去掉（1,250.85 → 1250.85）、全角标点转半角、小写。"""
    t = _COMMA_NUM.sub("", text or "")
    t = t.translate({ord(a): ord(b) for a, b in zip("（）［］｛｝：；，。！？“”‘’", "()[]{}:;,.!?\"\"''")})
    return t.lower()


def _protect(text: str) -> str:
    """小数点会被 FTS 分词拆开：1250.85 → 1250p85（索引与查询同样处理）。"""
    return _DEC_POINT.sub("p", text)


def tokenize(text: str, for_query: bool = False) -> list[str]:
    t = _protect(norm_text(text))
    if jieba is not None:
        toks = jieba.lcut_for_search(t) if not for_query else jieba.lcut(t)
    else:
        toks = re.findall(r"[a-z0-9]+|[一-鿿]", t)
        toks = toks + [a + b for a, b in zip(toks, toks[1:]) if len(a) == 1 and len(b) == 1 and "一" <= a <= "鿿"]
    out = []
    for tok in toks:
        tok = tok.strip()
        if not tok or re.fullmatch(r"[\W_]+", tok):
            continue
        if len(tok) == 1 and not tok.isdigit() and for_query:
            continue
        if for_query and tok in STOP_WORDS:
            continue
        out.append(tok)
    return out


def query_terms(query: str, limit: int = 12) -> list[str]:
    toks = list(dict.fromkeys(tokenize(query, for_query=True)))
    for m in re.findall(r"[a-z0-9][a-z0-9\-]{5,}", _protect(norm_text(query))):  # 编码类整串（信用代码、案号数字段）
        if m not in toks:
            toks.insert(0, m)
    for _, norm, _ in extract_entities(query):  # 查询里的证据编号/案号/公司名整串优先（只放整串，碎片会污染精确串通道）
        if norm and norm not in toks:
            toks.insert(0, norm)
    return toks[:limit]


# ---------------------------------------------------------------- 实体抽取（确定性规则）
USCC_RE = re.compile(r"(?<![0-9A-Z])[0-9A-HJ-NPQRTUWXY]{2}\d{6}[0-9A-HJ-NPQRTUWXY]{10}(?![0-9A-Z])")
CASE_RE = re.compile(r"[（(]\d{4}[）)][一-龥A-Za-z0-9]{1,10}?\d+号")
ID_RE = re.compile(r"(?:编号|证号|文号|批准文号|登记号|注册号|许可证号)[：:\s]*([A-Za-z0-9一-龥\-]{4,24})(?![A-Za-z0-9])")
ORG_SUFFIX = r"(?:股份有限公司|有限责任公司|有限公司|有限合伙企业|合伙企业|集团(?!有限|股份)|银行(?!股份|有限)|分行|支行|研究院|事务所|基金管理|管理中心)"
ORG_RE = re.compile(r"([一-龥A-Za-z0-9()·]{1,24}?" + ORG_SUFFIX + r")")
ORG_CUT = "给向与和及对被将由为的是系于以并且但则"
ORG_LEAD = ("根据", "依据", "按照", "截至", "通过", "关于", "对于", "其中", "包括", "含", "与", "和", "及", "至", "从", "自", "向", "经")
ORG_GENERIC = {"本公司", "该公司", "贵公司", "我公司", "目标公司", "标的公司", "上述公司", "本集团", "该集团", "本银行", "该银行"}
PERSON_ROLE_RE = re.compile(
    r"(?:控股股东|实际控制人|法定代表人|董事长|总经理|财务负责人|董事|监事|股东|出质人|质权人|受让方|转让方|持有人|发起人"
    r"|原告|被告|上诉人|被上诉人|再审申请人|申请人|被申请人|证人|鉴定人|债权人|债务人|保证人|抵押人|出借人|借款人"
    r"|承包人|分包人|发包人|买受人|出卖人|买方|卖方|出租人|承租人|委托人|受托人|经办人|项目经理)[:：]?\s*"
    r"([一-龥]{2,4}?)(?=[，,。；;、\s（(持占质与和及为担任称说]|$)")
PERSON_BAD = {"公司", "股东", "本公司", "该公司", "发起人", "出质人", "质权人", "持有人", "大会", "会议", "名册", "权益", "出资",
              "协议", "决议", "资格", "权利", "身份", "名单", "变动", "代表", "表决", "情况", "名称", "变更", "登记", "股份",
              "对方", "双方", "一方", "各方", "其他", "该等", "上述", "目标", "标的", "实际", "控股", "持股", "全部", "部分", "合计",
              "证券", "债券", "股票", "股权", "资产", "房产", "土地", "设备", "专利", "商标", "基金", "保险", "债权", "财产",
              "原告", "被告", "上诉人", "被上诉人", "申请人", "被申请人", "证人", "鉴定人", "经手"}
AMOUNT_RE = re.compile(r"(\d+(?:\.\d+)?)\s*(亿元|万元|万股|亿股|元)")
CN_NUM = {"一": 1, "二": 2, "三": 3, "四": 4, "五": 5, "六": 6, "七": 7, "八": 8, "九": 9, "十": 10, "百": 100}
EV_RE = re.compile(r"(?<![0-9一-龥甲乙])证据\s*[（(]?\s*([一二三四五六七八九十百\d]{1,6})\s*[）)]?\s*号?(?![0-9一-龥])")
GRP_RE = re.compile(r"(?<![0-9一-龥])([甲乙])\s*[（(]?\s*([一二三四五六七八九十\d]{1,4})\s*[）)]?\s*号?(?![0-9一-龥])")
EXP_STOP = {"有限公司", "股份有限公司", "有限责任公司", "股份", "有限", "责任", "公司", "集团", "银行", "合同", "协议", "签订",
            "期限", "金额", "有效期", "登记", "股东", "持有", "名称", "编号", "证据"}
TYPE_WEIGHT = {"uscc": 3.0, "case": 3.0, "ev": 2.5, "id": 2.5, "org": 2.0, "person": 1.5, "amt": 1.0}


def cn2int(s: str) -> int | None:
    """中文数字（一～九十九）转阿拉伯；超范围或混排返回 None。"""
    if s.isdigit():
        return int(s)
    if not s or any(ch not in CN_NUM for ch in s):
        return None
    if len(s) == 1:
        return CN_NUM[s]
    if s.startswith("十"):
        return 10 + (CN_NUM[s[1]] if len(s) > 1 else 0)
    for i, ch in enumerate(s):
        if ch == "十":
            left = CN_NUM.get(s[i - 1], 0) if i > 0 else 1
            right = CN_NUM[s[i + 1]] if i + 1 < len(s) else 0
            return left * 10 + right
        if ch == "百":
            left = CN_NUM.get(s[i - 1], 1)
            rest = cn2int(s[i + 1:]) or 0
            return left * 100 + rest
    return None


def _org_clean(raw: str) -> str | None:
    s = raw
    cut = max((s.rfind(c) for c in ORG_CUT), default=-1)
    if cut >= 0:
        s = s[cut + 1:]
    changed = True
    while changed:
        changed = False
        for lead in ORG_LEAD:
            if s.startswith(lead) and len(s) - len(lead) >= 4:
                s = s[len(lead):]
                changed = True
    s = s.strip("()·")
    if len(s) < 4 or s in ORG_GENERIC or re.fullmatch(ORG_SUFFIX, s):
        return None
    if re.match(r"^(本|该|贵|上述|下述|目标|标的)", s) and len(s) <= 6:
        return None
    return s


def extract_entities(text: str) -> list[tuple[str, str, str]]:
    """→ [(type, norm, label)]，同一片段内去重。金额千分位归一（1,250.85 与 1250.85 互相命中）。"""
    out: dict[tuple[str, str], str] = {}
    t = text or ""
    for m in USCC_RE.finditer(t.upper()):
        out[("uscc", m.group(0))] = m.group(0)
    for m in CASE_RE.finditer(t):
        label = m.group(0)
        out[("case", label.translate(str.maketrans("（）", "()")))] = label
    for m in ID_RE.finditer(t):
        label = m.group(1)
        if not re.fullmatch(r"[一-龥]+", label):
            out[("id", label.lower())] = label
    for m in EV_RE.finditer(t):
        n = cn2int(m.group(1))
        if n is not None and 0 < n < 1000:
            out[("ev", f"证据{n}")] = m.group(0).strip()
    for m in GRP_RE.finditer(t):
        n = cn2int(m.group(2))
        if n is not None and 0 < n < 100:
            out[("ev", f"{m.group(1)}{n}")] = m.group(0).strip()
    for m in ORG_RE.finditer(t):
        name = _org_clean(m.group(1))
        if name:
            out[("org", name.translate(str.maketrans("（）", "()")))] = name
    for m in PERSON_ROLE_RE.finditer(t):
        name = m.group(1)
        if name not in PERSON_BAD and not re.search(r"(公司|银行|基金|集团)$", name):
            out[("person", name)] = name
    for m in AMOUNT_RE.finditer(_COMMA_NUM.sub("", t)):
        num, unit = m.group(1), m.group(2)
        v = float(num)
        if unit == "元" and v < 10000:
            continue
        if unit != "元" and v < 1:
            continue
        key = f"{num.rstrip('0').rstrip('.') if '.' in num else num}{unit}"
        out[("amt", key)] = f"{num}{unit}"
    return [(k[0], k[1], v) for k, v in out.items()]


CLAUSE_RE = re.compile(r"第[一二三四五六七八九十百千零〇\d]+条")


def clause_of(text: str, section: str = "") -> str:
    m = CLAUSE_RE.search(text[:120]) or CLAUSE_RE.search(section or "")
    return m.group(0) if m else ""


# ---------------------------------------------------------------- 建库
CHUNK_CHARS, CHUNK_OVERLAP = 620, 80
SENT_RE = re.compile(r"(?<=[。！？；!?;\n])")


def _db_path(conv_root: Path) -> Path:
    return conv_root / "_检索" / "case.sqlite"


def locate(root: Path) -> Path:
    """案件根 → 转换件目录；直接传转换件目录也认。"""
    cand = root / "90_转换件"
    if cand.is_dir():
        return cand
    return root


def sha256(p: Path) -> str:
    h = hashlib.sha256()
    with open(p, "rb") as f:
        for c in iter(lambda: f.read(1 << 20), b""):
            h.update(c)
    return h.hexdigest()


def iter_files(conv_root: Path):
    for p in sorted(conv_root.rglob("*")):
        if p.suffix.lower() not in (".md", ".txt") or not p.is_file():
            continue
        rel = p.relative_to(conv_root)
        if any(part.startswith("_") for part in rel.parts):  # _清单/_pages/_抽取/_检索 等
            continue
        yield p, rel.as_posix()


def make_chunks(text: str) -> list[dict]:
    """按页锚点/标题跟踪，累积到 ~620 字在句子边界切块（重叠 80）。→ [{page, section, text}]"""
    page, section = 0, ""
    para, chunks = [], []

    def flush():
        nonlocal para
        buf = "".join(para)
        para = []
        while len(buf) > CHUNK_CHARS + 200:
            cut = max(buf.rfind("。", 0, CHUNK_CHARS + 100), buf.rfind("；", 0, CHUNK_CHARS + 100),
                      buf.rfind("\n", 0, CHUNK_CHARS + 100))
            cut = cut + 1 if cut > 200 else CHUNK_CHARS
            chunks.append({"page": page, "section": section, "text": buf[:cut].strip()})
            buf = buf[max(0, cut - CHUNK_OVERLAP):]
        if buf.strip():
            chunks.append({"page": page, "section": section, "text": buf.strip()})

    for line in text.splitlines():
        if SOURCE_RE.search(line):  # 溯源注释行不入正文
            continue
        m = PAGE_RE.search(line)
        if m:
            flush()
            page = int(m.group(1))
            line = PAGE_RE.sub("", line)  # 同行若还有正文，剥掉锚点后保留
            if not line.strip():
                continue
        if HEAD_RE.match(line.strip()):
            flush()
            line = line.strip().lstrip("#").strip()
            section = line
            if not line:
                continue
        para.append(line)
    flush()
    return chunks


def build(root: Path, rebuild: bool = False) -> dict:
    conv_root = locate(root)
    db = _db_path(conv_root)
    db.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(db), timeout=60)
    stats = {"added": 0, "updated": 0, "unchanged": 0, "removed": 0, "chunks": 0, "files": 0}
    try:
        conn.execute("PRAGMA busy_timeout=60000")
        conn.executescript("""
            CREATE TABLE IF NOT EXISTS files(file_id INTEGER PRIMARY KEY, rel TEXT UNIQUE NOT NULL, origin TEXT,
                method TEXT, sha TEXT, mtime REAL, chunk_count INTEGER DEFAULT 0, pages INTEGER DEFAULT 0,
                indexed_at TEXT);
            CREATE TABLE IF NOT EXISTS chunks(chunk_id INTEGER PRIMARY KEY, file_id INTEGER NOT NULL, seq INTEGER,
                page INTEGER, section TEXT, clause TEXT, text TEXT);
            CREATE TABLE IF NOT EXISTS chunk_meta(chunk_id INTEGER PRIMARY KEY, norm_text TEXT NOT NULL);
            CREATE VIRTUAL TABLE IF NOT EXISTS chunk_tok USING fts5(tokens, tokenize='unicode61');
            CREATE TABLE IF NOT EXISTS ent(ent_id INTEGER PRIMARY KEY, type TEXT NOT NULL, norm TEXT NOT NULL,
                label TEXT NOT NULL, df INTEGER NOT NULL DEFAULT 0, UNIQUE(type, norm));
            CREATE TABLE IF NOT EXISTS chunk_ent(chunk_id INTEGER NOT NULL, ent_id INTEGER NOT NULL,
                PRIMARY KEY(chunk_id, ent_id));
            CREATE INDEX IF NOT EXISTS idx_chunks_file ON chunks(file_id, seq);
            CREATE INDEX IF NOT EXISTS idx_chunk_ent_ent ON chunk_ent(ent_id);
        """)
        try:
            conn.execute("CREATE VIRTUAL TABLE IF NOT EXISTS chunk_tok_v USING fts5vocab(chunk_tok, 'row')")
        except sqlite3.OperationalError:
            pass
        conn.execute("CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY, value TEXT)")
        full = conn.execute("SELECT COUNT(*) FROM files").fetchone()[0] == 0  # 首建/刚清库＝全量，tokenizer 才有效
        ver = conn.execute("SELECT value FROM meta WHERE key='index_version'").fetchone()
        tok = conn.execute("SELECT value FROM meta WHERE key='tokenizer'").fetchone()
        # 分词器变了（jieba ↔ bigram）整个 FTS 词表必须重建，否则 BM25 通道失配
        if rebuild or (ver and int(ver[0]) != INDEX_VERSION) or (tok and tok[0] != ("jieba" if jieba else "bigram")):
            for t in ("chunk_tok_v", "chunk_tok", "chunk_meta", "chunk_ent", "chunks", "files", "ent", "meta"):
                conn.execute(f"DROP TABLE IF EXISTS {t}")
            conn.commit()
            return build(root, rebuild=False)

        known = {r[1]: (r[0], r[2]) for r in conn.execute("SELECT file_id, rel, sha FROM files")}
        seen = set()
        for p, rel in iter_files(conv_root):
            seen.add(rel)
            digest = sha256(p)
            if rel in known and known[rel][1] == digest:
                stats["unchanged"] += 1
                continue
            text = p.read_text(encoding="utf-8", errors="replace")
            src = SOURCE_RE.search(text)
            origin, method = "", ""
            if src:
                parts = dict(x.split(":", 1) for x in src.group(1).split("|") if ":" in x)
                origin = parts.get("source", "").strip()
                method = parts.get("method", "").strip()
            if rel in known:
                fid = known[rel][0]
                conn.execute("DELETE FROM chunk_tok WHERE rowid IN (SELECT chunk_id FROM chunks WHERE file_id=?)", (fid,))
                conn.execute("DELETE FROM chunk_meta WHERE chunk_id IN (SELECT chunk_id FROM chunks WHERE file_id=?)", (fid,))
                conn.execute("DELETE FROM chunk_ent WHERE chunk_id IN (SELECT chunk_id FROM chunks WHERE file_id=?)", (fid,))
                conn.execute("DELETE FROM chunks WHERE file_id=?", (fid,))
                conn.execute("UPDATE files SET sha=?, mtime=?, origin=?, method=?, indexed_at=? WHERE file_id=?",
                             (digest, p.stat().st_mtime, origin, method, dt.datetime.now().isoformat(timespec="seconds"), fid))
                stats["updated"] += 1
            else:
                cur = conn.execute("INSERT INTO files(rel, origin, method, sha, mtime, indexed_at) VALUES(?,?,?,?,?,?)",
                                   (rel, origin, method, digest, p.stat().st_mtime,
                                    dt.datetime.now().isoformat(timespec="seconds")))
                fid = cur.lastrowid
                stats["added"] += 1
            pages = 0
            seq = 0
            ent_ids = {(r[1], r[2]): r[0] for r in conn.execute("SELECT ent_id, type, norm FROM ent")}
            for ch in make_chunks(text):
                cur = conn.execute("INSERT INTO chunks(file_id, seq, page, section, clause, text) VALUES(?,?,?,?,?,?)",
                                   (fid, seq, ch["page"], ch["section"], clause_of(ch["text"], ch["section"]), ch["text"]))
                cid = cur.lastrowid
                seq += 1
                pages = max(pages, ch["page"])
                conn.execute("INSERT INTO chunk_meta(chunk_id, norm_text) VALUES(?,?)", (cid, norm_text(ch["text"])))
                toks = " ".join(tokenize(ch["text"]))
                if toks:
                    conn.execute("INSERT INTO chunk_tok(rowid, tokens) VALUES(?,?)", (cid, toks))
                for typ, nrm, label in extract_entities(ch["text"]):
                    eid = ent_ids.get((typ, nrm))
                    if eid is None:
                        cur2 = conn.execute("INSERT INTO ent(type, norm, label) VALUES(?,?,?)", (typ, nrm, label))
                        eid = ent_ids[(typ, nrm)] = cur2.lastrowid
                    conn.execute("INSERT OR IGNORE INTO chunk_ent(chunk_id, ent_id) VALUES(?,?)", (cid, eid))
            conn.execute("UPDATE files SET chunk_count=?, pages=? WHERE file_id=?", (seq, pages, fid))
            stats["chunks"] += seq
        for rel, (fid, _) in known.items():
            if rel not in seen:
                conn.execute("DELETE FROM chunk_tok WHERE rowid IN (SELECT chunk_id FROM chunks WHERE file_id=?)", (fid,))
                conn.execute("DELETE FROM chunk_meta WHERE chunk_id IN (SELECT chunk_id FROM chunks WHERE file_id=?)", (fid,))
                conn.execute("DELETE FROM chunk_ent WHERE chunk_id IN (SELECT chunk_id FROM chunks WHERE file_id=?)", (fid,))
                conn.execute("DELETE FROM chunks WHERE file_id=?", (fid,))
                conn.execute("DELETE FROM files WHERE file_id=?", (fid,))
                stats["removed"] += 1
        conn.execute("UPDATE ent SET df=(SELECT COUNT(*) FROM chunk_ent WHERE chunk_ent.ent_id=ent.ent_id)")
        conn.execute("DELETE FROM ent WHERE df=0")
        conn.execute("INSERT OR REPLACE INTO meta(key, value) VALUES('index_version', ?)", (str(INDEX_VERSION),))
        if full:
            conn.execute("INSERT OR REPLACE INTO meta(key, value) VALUES('tokenizer', ?)", ("jieba" if jieba else "bigram",))
        stats["files"] = conn.execute("SELECT COUNT(*) FROM files").fetchone()[0]
        conn.commit()
    finally:
        conn.close()
    return stats


# ---------------------------------------------------------------- 查询
def _open(conv_root: Path, write: bool = False) -> sqlite3.Connection:
    p = _db_path(locate(conv_root))
    if not p.exists():
        raise SystemExit(f"检索库不存在，先运行 build：{p}")
    conn = sqlite3.connect(f"file:{p.as_posix()}?mode=ro", uri=True, timeout=60) if not write else sqlite3.connect(str(p), timeout=60)
    conn.execute("PRAGMA busy_timeout=60000")
    return conn


def _rrf(rank_lists: list[list[int]], weights: list[float]) -> dict[int, float]:
    score: dict[int, float] = {}
    for ids, w in zip(rank_lists, weights):
        for r, cid in enumerate(ids, 1):
            score[cid] = score.get(cid, 0.0) + w / (RRF_K + r)
    return score


def _bm25_ids(conn, terms: list[str], n: int) -> list[int]:
    if not terms:
        return []
    expr = " OR ".join('"' + _protect(t).replace('"', "") + '"' for t in terms)
    try:
        rows = conn.execute("SELECT rowid FROM chunk_tok WHERE chunk_tok MATCH ? ORDER BY bm25(chunk_tok) LIMIT ?",
                            (expr, n)).fetchall()
    except sqlite3.OperationalError:
        return []
    return [r[0] for r in rows]


def _exact_ids(conn, terms: list[str], query: str, n: int) -> list[int]:
    """精确串通道（案号、金额、证据编号、人名必须字面命中）：全部词命中优先，退化为任一命中；整串命中加分。"""
    if not terms:
        return []
    ts = [t.replace("p", ".") if re.fullmatch(r"\d+p\d+", t) else t for t in terms if len(t) >= 2]  # 短串 LIKE 命中过泛
    rows = []
    for joiner in (" AND ", " OR "):
        where = joiner.join("norm_text LIKE ?" for _ in ts)
        rows = conn.execute(f"SELECT chunk_id, norm_text FROM chunk_meta WHERE {where} LIMIT 1500",
                            [f"%{t}%" for t in ts]).fetchall()
        if rows or len(ts) == 1:
            break
    q_compact = re.sub(r"\s+", "", norm_text(query))
    scored = []
    for cid, text in rows:
        s = 0.0
        for t in ts:
            c = text.count(t)
            if c:
                s += 1.0 + min(c, 5) * 0.15 + min(len(t), 8) * 0.04
        if q_compact and q_compact in re.sub(r"\s+", "", text):
            s += 4.0
        scored.append((cid, s))
    scored.sort(key=lambda x: x[1], reverse=True)
    return [c for c, _ in scored[:n]]


def _phrase_ids(conn, tokens: list[str], n: int) -> list[int]:
    toks = [_protect(x).replace('"', "") for x in tokens if x]
    if not toks:
        return []
    try:
        rows = conn.execute("SELECT rowid FROM chunk_tok WHERE chunk_tok MATCH ? ORDER BY bm25(chunk_tok) LIMIT ?",
                            ('"' + " ".join(toks) + '"', n)).fetchall()
    except sqlite3.OperationalError:
        return []
    return [r[0] for r in rows]


def _token_df(conn, token: str) -> int:
    try:
        r = conn.execute("SELECT doc FROM chunk_tok_v WHERE term=?", (_protect(token),)).fetchone()
    except sqlite3.OperationalError:
        return 0
    return r[0] if r else 0


def _max_df(conn) -> int:
    n = conn.execute("SELECT COUNT(*) FROM chunks").fetchone()[0] or 1
    return max(8, int(n * 0.25))


def pick_expansion(conn, seed_ids: list[int], used: set, q_terms: set, limit: int = 12) -> list[tuple[float, str, str, list[str]]]:
    """查询期扩展：从种子片段挑扩展词。首选实体（证据编号/案号/公司名是证据链线索）；其次词频×稀有度高的词。"""
    if not seed_ids:
        return []
    n = conn.execute("SELECT COUNT(*) FROM chunks").fetchone()[0] or 1
    maxdf = _max_df(conn)
    ph = ",".join("?" * len(seed_ids))
    cands: list[tuple[float, str, str, list[str]]] = []
    for typ, label, df, c in conn.execute(
            f"SELECT e.type, e.label, e.df, COUNT(*) FROM chunk_ent ce JOIN ent e ON e.ent_id=ce.ent_id "
            f"WHERE ce.chunk_id IN ({ph}) AND e.df>=2 AND e.df<=? GROUP BY e.ent_id", [*seed_ids, maxdf]):
        toks = tokenize(label)
        key = "实体:" + label
        if key in used or not toks or label.lower() in q_terms:
            continue
        cands.append((math.log(1 + n / df) * TYPE_WEIGHT.get(typ, 1.0) * (1 + 0.4 * (c - 1)), "实体", label, toks))
    ent_labels = [c[2].lower() for c in cands]
    tf: dict[str, int] = {}
    for (text,) in conn.execute(f"SELECT text FROM chunks WHERE chunk_id IN ({ph})", seed_ids):
        for tok in tokenize(text, for_query=True):
            if len(tok) >= 2 or (tok.isdigit() and len(tok) >= 4):
                tf[tok] = tf.get(tok, 0) + 1
    word_cap = max(5, int(n * 0.10))
    words: list[tuple[float, str, str, list[str]]] = []
    for tok, f in sorted(tf.items(), key=lambda kv: -kv[1])[:60]:
        if ("词:" + tok) in used or tok in q_terms or tok in EXP_STOP or any(tok in lab for lab in ent_labels):
            continue
        df = _token_df(conn, tok)
        if 2 <= df <= word_cap:
            words.append((f * math.log(1 + n / df) * 0.5, "词", tok, [tok]))
    words.sort(key=lambda x: x[0], reverse=True)
    if words:
        words = [w for w in words if w[0] >= 0.4 * words[0][0]][:4]
    cands.sort(key=lambda x: x[0], reverse=True)
    out, seen_tokens = [], set()
    for c in cands[:max(0, limit - len(words))] + words:
        sig = tuple(c[3])
        if sig in seen_tokens:
            continue
        seen_tokens.add(sig)
        out.append(c)
    return out


def _quote(text: str, terms: list[str], width: int = 28) -> str:
    low = text.lower()
    best = -1
    for t in sorted(terms, key=len, reverse=True):
        raw = t.replace("p", ".") if re.fullmatch(r"\d+p\d+", t) else t
        i = low.find(raw)
        if i < 0:  # 数字间允许千分位逗号/空格（1,250.85 万元 ↔ 1250.85万元）
            try:
                m = re.search(re.sub(r"(\d)", r"\1[\\s,]{0,2}", re.escape(raw)), low)
                i = m.start() if m else -1
            except re.error:
                i = -1
        if i >= 0:
            best = i
            break
    if best < 0:
        best = 0
    return re.sub(r"\s+", " ", text[best:best + width]).strip()


def _mmr(results: list[dict], k: int, lam: float = 0.8) -> list[dict]:
    if len(results) <= 1:
        return results[:k]
    top = max(r["score"] for r in results) or 1.0
    toks = {id(r): set(tokenize(r["text"], for_query=True)) for r in results}

    def sim(a: dict, b: dict) -> float:
        if a["file_id"] is not None and a["file_id"] == b["file_id"]:
            return 0.9 if abs((a["seq"] or 0) - (b["seq"] or 0)) <= 1 else 0.45
        x, y = toks[id(a)], toks[id(b)]
        return 0.5 * len(x & y) / (len(x | y) or 1)

    pool, sel = list(results), []
    while pool and len(sel) < k:
        best = max(pool, key=lambda r: lam * r["score"] / top - (1 - lam) * max((sim(r, s) for s in sel), default=0.0))
        sel.append(best)
        pool.remove(best)
    return sel


def _context(conn, file_id: int, seq: int, n: int, max_chars: int = 700) -> dict:
    out = {"before": [], "after": []}
    for side, rng in (("before", range(seq - n, seq)), ("after", range(seq + 1, seq + n + 1))):
        for i in rng:
            r = conn.execute("SELECT text FROM chunks WHERE file_id=? AND seq=?", (file_id, i)).fetchone()
            if r:
                out[side].append(r[0][:max_chars])
    return out


def related_chunks(conn, seed_ids: list[int], limit: int = 5, exclude: set | None = None) -> list[dict]:
    """与种子片段共享实体的其他片段（多跳）：得分 = Σ 共享实体 idf × 类型权重，跨文件加成。"""
    if not seed_ids:
        return []
    n = conn.execute("SELECT COUNT(*) FROM chunks").fetchone()[0] or 1
    maxdf = _max_df(conn)
    ph = ",".join("?" * len(seed_ids))
    rows = conn.execute(f"""
        SELECT ce2.chunk_id, e.type, e.label, e.df
        FROM chunk_ent ce1 JOIN ent e ON e.ent_id=ce1.ent_id JOIN chunk_ent ce2 ON ce2.ent_id=ce1.ent_id
        WHERE ce1.chunk_id IN ({ph}) AND e.df<=? AND e.df>=2 AND ce2.chunk_id NOT IN ({ph})""",
                        [*seed_ids, maxdf, *seed_ids]).fetchall()
    skip = exclude or set()
    seed_files = {r[0] for r in conn.execute("SELECT DISTINCT file_id FROM chunks WHERE chunk_id IN (%s)" % ph, seed_ids)}
    cand: dict[int, dict] = {}
    for cid, typ, label, df in rows:
        if cid in skip:
            continue
        c = cand.setdefault(cid, {"score": 0.0, "via": {}})
        w = math.log(1 + n / df) * TYPE_WEIGHT.get(typ, 1.0)
        if label not in c["via"]:
            c["score"] += w
            c["via"][label] = typ
    out = []
    for cid, c in sorted(cand.items(), key=lambda kv: kv[1]["score"], reverse=True)[: limit * 3]:
        row = conn.execute("SELECT file_id, seq, page, section, clause, text FROM chunks WHERE chunk_id=?", (cid,)).fetchone()
        if not row:
            continue
        cross = row[0] not in seed_files
        out.append({"file": _file_info(conn, row[0]), "page": row[2], "clause": row[4],
                    "score": round(c["score"] * (1.3 if cross else 1.0), 3), "cross_document": cross,
                    "via": [{"label": k, "type": v} for k, v in list(c["via"].items())[:4]],
                    "text": row[5][:360]})
    out.sort(key=lambda x: x["score"], reverse=True)
    return out[:limit]


def _file_info(conn, file_id: int) -> dict:
    r = conn.execute("SELECT rel, origin, method FROM files WHERE file_id=?", (file_id,)).fetchone()
    return {"rel": r[0], "origin": r[1], "method": r[2]} if r else {"rel": "?", "origin": "", "method": ""}


def search(root: Path, query: str, top_k: int = 8, rounds: int = 1, related: int = 0, context: int = 0) -> list[dict]:
    conn = _open(root)
    try:
        terms = query_terms(query)
        cand = max(60, top_k * 12)
        lists = [_bm25_ids(conn, terms, cand), _exact_ids(conn, terms, query, cand)]
        weights, names = [1.0, 1.3], ["BM25", "精确串"]
        fused = _rrf(lists, weights)
        via: dict[int, list[str]] = {}
        exp_score: dict[int, float] = {}
        base_top = max(fused.values(), default=0.0)
        used: set = set()
        qset = set(terms) | {query.lower().strip()}
        for rd in range(max(0, int(rounds))):
            seeds = sorted({c: fused[c] + min(exp_score.get(c, 0.0), 0.5 * base_top) for c in fused}.items(),
                           key=lambda kv: kv[1], reverse=True)
            seeds = [c for c, _ in seeds[:8]]
            exps = pick_expansion(conn, seeds, used, qset, limit=12 if rd == 0 else 8)
            if not exps:
                break
            for _, kind, label, toks in exps:
                w = (0.55 if rd == 0 else 0.35) * (1.0 if kind == "实体" else 0.5)
                used.add(("实体:" if kind == "实体" else "词:") + label)
                ids = _phrase_ids(conn, toks, 20)
                for r, cid in enumerate(ids, 1):
                    exp_score[cid] = exp_score.get(cid, 0.0) + w / (RRF_K + r)
                    if cid not in seeds and len(via.setdefault(cid, [])) < 3 and label not in via[cid]:
                        via[cid].append(label)
        cap = 0.5 * base_top  # 扩展只做补充：封顶为最佳直接命中的一半，直接命中始终在前
        for cid, s in exp_score.items():
            fused[cid] = fused.get(cid, 0.0) + min(s, cap)
        ranked = sorted(fused, key=fused.get, reverse=True)[: max(40, top_k * 4)]
        top_score = (sum(weights) / (RRF_K + 1)) or 1.0
        results = []
        for cid in ranked:
            row = conn.execute("SELECT file_id, seq, page, section, clause, text FROM chunks WHERE chunk_id=?", (cid,)).fetchone()
            if not row:
                continue
            hit = [n for n, l in zip(names, lists) if cid in set(l)]
            r = {"chunk_id": cid, "file_id": row[0], "seq": row[1], "page": row[2], "section": row[3], "clause": row[4],
                 "text": row[5], "file": _file_info(conn, row[0]),
                 "channels": hit or ["扩展"], "score": round(fused[cid] / top_score, 6),
                 "quote": _quote(row[5], terms + via.get(cid, []))}
            if via.get(cid):
                r["via_expansion"] = via[cid]
            results.append(r)
        results.sort(key=lambda x: x["score"], reverse=True)
        results = _mmr(results[: top_k * 3], top_k)
        for i, r in enumerate(results, 1):
            r["rank"] = i
            if context:
                r["context"] = _context(conn, r["file_id"], r["seq"], int(context))
        if related:
            seen = {r["chunk_id"] for r in results}
            for r in results:
                r["related"] = related_chunks(conn, [r["chunk_id"]], limit=int(related), exclude=seen)
        return results
    finally:
        conn.close()


def find_entity(root: Path, name: str, limit_docs: int = 20) -> dict:
    """某主体/案号/证据编号/人名在案卷里的出现位置，按文件分组。"""
    conn = _open(root)
    try:
        key = norm_text(name).strip()
        norms = {norm for _, norm, _ in extract_entities(name)}  # 「证据三」→ 证据3，直接对上实体表
        norms.add(key)
        ents, seen = [], set()
        for nm in list(norms) + [""]:  # 精确优先；末轮 LIKE 补全（短名查「武汉某某银行」要能带出「…银行股份有限公司汉口支行」）
            rows = conn.execute("SELECT ent_id, type, norm, label, df FROM ent WHERE " +
                                ("norm LIKE ?" if nm == "" else "norm=?") + " ORDER BY df DESC LIMIT 12",
                                (f"%{key}%",) if nm == "" else (nm,)).fetchall()
            for r in rows:
                if r[0] not in seen:
                    seen.add(r[0])
                    ents.append(r)
            if len(ents) >= 12:
                break
        by_doc: dict[str, dict] = {}
        if ents:
            ids = [e[0] for e in ents]
            ph = ",".join("?" * len(ids))
            cids = [r[0] for r in conn.execute(f"SELECT DISTINCT chunk_id FROM chunk_ent WHERE ent_id IN ({ph})", ids)]
        else:
            cids = _exact_ids(conn, [norm_text(name)], name, 200)
        for cid in cids:
            row = conn.execute("SELECT file_id, seq, page, section, clause, text FROM chunks WHERE chunk_id=?", (cid,)).fetchone()
            if not row:
                continue
            info = _file_info(conn, row[0])
            d = by_doc.setdefault(info["rel"], {"file": info, "chunks": []})
            d["chunks"].append({"page": row[2], "clause": row[4], "section": row[3],
                                "snippet": re.sub(r"\s+", " ", row[5][:160])})
        docs = sorted(by_doc.values(), key=lambda d: -len(d["chunks"]))[:limit_docs]
        return {"matched_entities": [{"type": e[1], "label": e[3], "chunks": e[4]} for e in ents[:6]],
                "documents": docs, "documents_total": len(by_doc), "by": "实体索引" if ents else "字面精确串"}
    finally:
        conn.close()


# ---------------------------------------------------------------- 输出
def fmt_query(results: list[dict]) -> str:
    lines = []
    for r in results:
        loc = f"第 {r['page']} 页" if r["page"] else "无页码"
        if r["clause"]:
            loc += f" · {r['clause']}"
        if r["section"]:
            loc += f" · {r['section'][:30]}"
        lines.append(f"[{r['rank']}] {r['file']['rel']}  {loc}  ({'+'.join(r['channels'])})")
        lines.append(f"    「{r['quote']}」")
        origin = r["file"]["origin"]
        if origin:
            lines.append(f"    原件: {origin}")
        if r.get("via_expansion"):
            lines.append(f"    ↳ 经由扩展: {'、'.join(r['via_expansion'])}")
        for c in (r.get("context") or {}).get("before", []):
            lines.append(f"    〔前文〕…{c[-120:]}")
        for c in (r.get("context") or {}).get("after", []):
            lines.append(f"    〔后文〕{c[:120]}…")
        for x in r.get("related") or []:
            pg = f"第 {x['page']} 页" if x["page"] else "无页码"
            via = "、".join(v["label"] for v in x["via"])
            cross = "跨文件" if x["cross_document"] else "同文件"
            lines.append(f"    ↳ 关联[{cross}] {x['file']['rel']} {pg}（共享: {via}）「{x['text'][:60]}」")
    return "\n".join(lines) or "（无命中）"


def fmt_entity(res: dict) -> str:
    ents = "、".join(f"{e['label']}({e['type']}, {e['chunks']}处)" for e in res["matched_entities"]) or "（实体表未收录）"
    lines = [f"匹配实体: {ents}  [检索方式: {res['by']}]  共 {res['documents_total']} 个文件"]
    for d in res["documents"]:
        f = d["file"]
        head = f"- {f['rel']}" + (f"  （原件: {f['origin']}）" if f["origin"] else "")
        lines.append(head)
        for c in d["chunks"][:6]:
            pg = f"第 {c['page']} 页" if c["page"] else "无页码"
            extra = f" · {c['clause']}" if c["clause"] else ""
            lines.append(f"    {pg}{extra}  {c['snippet']}")
        if len(d["chunks"]) > 6:
            lines.append(f"    …另有 {len(d['chunks']) - 6} 处")
    return "\n".join(lines)


def main():
    ap = argparse.ArgumentParser(description="案卷本地检索（90_转换件）")
    sub = ap.add_subparsers(dest="cmd", required=True)
    b = sub.add_parser("build", help="建/更新检索索引")
    b.add_argument("root")
    b.add_argument("--rebuild", action="store_true")
    q = sub.add_parser("query", help="全文检索（支持多跳扩展）")
    q.add_argument("root")
    q.add_argument("query", nargs="+")
    q.add_argument("--top", type=int, default=8)
    q.add_argument("--rounds", type=int, default=1)
    q.add_argument("--related", type=int, default=0)
    q.add_argument("--context", type=int, default=0)
    q.add_argument("--json", action="store_true")
    e = sub.add_parser("entity", help="主体/案号/证据编号/人名 追踪")
    e.add_argument("root")
    e.add_argument("name")
    e.add_argument("--limit", type=int, default=20)
    s = sub.add_parser("status", help="索引状态")
    s.add_argument("root")
    a = ap.parse_args()
    root = Path(a.root).resolve()

    if a.cmd == "build":
        st = build(root, rebuild=a.rebuild)
        print(f"建库完成: 新增 {st['added']}、更新 {st['updated']}、未变 {st['unchanged']}、移除 {st['removed']}；"
              f"本次切 {st['chunks']} 块，库内共 {st['files']} 个文件")
    elif a.cmd == "query":
        res = search(root, " ".join(a.query), top_k=a.top, rounds=a.rounds, related=a.related, context=a.context)
        print(json.dumps(res, ensure_ascii=False, indent=1) if a.json else fmt_query(res))
    elif a.cmd == "entity":
        print(fmt_entity(find_entity(root, a.name, limit_docs=a.limit)))
    elif a.cmd == "status":
        conn = _open(root)
        try:
            files, chunks = conn.execute("SELECT COUNT(*), (SELECT COUNT(*) FROM chunks) FROM files").fetchone()
            ents = conn.execute("SELECT COUNT(*) FROM ent").fetchone()[0]
            by = dict(conn.execute("SELECT type, COUNT(*) FROM ent GROUP BY type").fetchall())
            built_tok = conn.execute("SELECT value FROM meta WHERE key='tokenizer'").fetchone()
        finally:
            conn.close()
        print(f"文件 {files}  片段 {chunks}  实体 {ents}  分词 {'jieba' if jieba else 'bigram'}")
        if built_tok and built_tok[0] != ("jieba" if jieba else "bigram"):
            print(f"提示: 库以 {built_tok[0]} 分词建立，当前环境为 {'jieba' if jieba else 'bigram'}，BM25 质量会降级，请重新 build")
        print("实体分布: " + ("、".join(f"{k}×{v}" for k, v in sorted(by.items())) or "无"))


if __name__ == "__main__":
    main()
