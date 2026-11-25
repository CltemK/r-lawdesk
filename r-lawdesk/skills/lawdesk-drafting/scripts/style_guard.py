#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""style_guard —— 中文 AI 味检测器（文风 DNA 守门）。

融合自三处：
  1. sloptrim（github.com/seyedehsanhadi/sloptrim, Apache-2.0）的引擎架构：
     模式目录 → 检测器 → 多样性加权打分 → 分档 → 字符层清洗。
  2. 两套文风基准的量化参数（mean sentence length、标点纪律、加粗密度等），
     经 `style/00-目标识别.md` 收敛为两个目标（数值内置在本脚本 PROFILES，语料库不随通用版分发）：
     T1 对外沟通（说理句均长 81 字、分号 ≤4/千字、破折号归零；按 53 篇判决说理原文重标）
     T2 公众号（句均长 58 字、加粗 4.67/千字、破折号≈0；按 35 篇公众号实务文实测）
  3. `references/forbidden-expressions.md` 禁用/高风险表达清单（可持续追加，本脚本自动读取）。

与 sloptrim 的差别：**AI 味以使用者的文风基准为坐标系**。同一个特征在通用英文清单里
是 AI 味、在基准语料里可能是风格特征（例如"值得注意的是"是 T2 基准语料的标准引导语），
这类词按基准设高阈值，只在密度显著超标时才提示。

仅用标准库，不联网，不上传文本。

用法：
  python style_guard.py <文件> [--profile client|public]
     client —— T1 对外沟通（文书/微信/邮件），基准=判决说理语料实测值
     public —— T2 公众号文章，基准=公众号实务文语料实测值
  两个 profile 与 style/00-目标识别.md 的两个目标一一对应，不设其他档。
  python style_guard.py <文件> --json           # 只出 JSON
  python style_guard.py <文件> --clean          # 输出清洗后的文本到 stdout
  python style_guard.py <文件> --quiet          # 静默模式：只输出分数与命中模式名
  python style_guard.py <文件> --no-forbidden   # 不加载禁用清单

退出码：0 = clean/light tells；1 = mixed 及以上（可用作流水线闸门）。
"""

from __future__ import annotations

import argparse
import json
import re
import sys
import unicodedata
import zipfile
from pathlib import Path

if sys.version_info < (3, 9):
    sys.exit("需要 Python 3.9 或更高版本")

HERE = Path(__file__).resolve().parent
DEFAULT_FORBIDDEN = HERE.parent / "references" / "forbidden-expressions.md"

_SCAN_CAP = 400_000          # 最多扫描 40 万字符（约 40 万汉字）
_MAX_SAMPLES = 4
_SCORE_MIN_CHARS = 120       # 低于此字数不给分（噪音）
_CONFIDENCE_FLOOR = 400      # 400 字以下置信度低
_CONFIDENCE_SOLID = 1200    # 1200 字以上置信度高
_CONTENT_CAP = 78.0
_RHYTHM_CAP = 26.0
_VOCAB_CAP = 18.0
_VOCAB_FLOOR = 3.0          # 每千字允许的 AI 词基础量（真人语料实测远低于此）
_VOCAB_SLOPE = 0.6          # 空心词密度是最可靠的中文 AI 信号，权重给陡一些

_HAN = re.compile(r"[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]")
_SENT_END = re.compile(r"[。！？；!?;]+[”’）」』】〕]*")
_LATIN_WORD = re.compile(r"[A-Za-z][A-Za-z'\-]*")


# ============================================================================
# 一、文本读取与保护层
# ============================================================================

def extract_text(path: Path) -> tuple[str, str]:
    """返回 (正文, 读取说明)。支持 .md/.txt/.docx/.html；其余按纯文本尝试。"""
    suffix = path.suffix.lower()
    if suffix in (".docx", ".docm"):
        try:
            with zipfile.ZipFile(path) as zf:
                xml = zf.read("word/document.xml").decode("utf-8", "replace")
            # 段落级换行，其余标签剥除
            xml = re.sub(r"</w:p>", "\n", xml)
            xml = re.sub(r"<w:tab[^>]*/>", "\t", xml)
            xml = re.sub(r"<[^>]+>", "", xml)
            import html as _html
            return _html.unescape(xml), "docx(document.xml)"
        except Exception as exc:                      # noqa: BLE001
            return "", f"无法读取 docx：{exc}"
    if suffix in (".html", ".htm"):
        raw = path.read_text(encoding="utf-8", errors="replace")
        raw = re.sub(r"(?is)<(script|style)[^>]*>.*?</\1>", " ", raw)
        raw = re.sub(r"(?i)</(p|div|h[1-6]|li|tr|br)>", "\n", raw)
        raw = re.sub(r"<[^>]+>", "", raw)
        import html as _html
        return _html.unescape(raw), "html"
    if suffix in (".pdf", ".rtf", ".doc"):
        return "", f"不支持直接读取 {suffix}（先转为 .md/.docx）"
    try:
        return path.read_text(encoding="utf-8", errors="replace"), "text"
    except Exception as exc:                          # noqa: BLE001
        return "", f"无法读取：{exc}"


_CODE_FENCE = re.compile(r"```.*?```|~~~.*?~~~", re.S)
_INLINE_CODE = re.compile(r"`[^`\n]+`")
_URL = re.compile(r"https?://\S+")
# 法条/案号/文书名等verbatim引用：不作为文风统计对象
_VERBATIM = re.compile(
    r"《[^》]{2,60}》"
    r"|[（(]\s*\d{4}\s*[）)][^，。；\s]{0,20}号"
    r"|\d{4}\s*年\s*第?\s*\d+\s*号"
)


def protect_spans(text: str) -> str:
    """把代码、链接、法条名替换为等长占位，避免污染句式统计。"""
    def blank(m: re.Match[str]) -> str:
        s = m.group(0)
        return "\u3000" * len(s) if _HAN.search(s) else " " * len(s)
    text = _CODE_FENCE.sub(blank, text)
    text = _INLINE_CODE.sub(blank, text)
    text = _URL.sub(blank, text)
    return text


def strip_markup(text: str) -> str:
    """去 Markdown 构件，保留文字（加粗标记单独统计，故此处不剥星号）。"""
    text = re.sub(r"(?m)^\s{0,3}#{1,6}\s*", "", text)
    text = re.sub(r"(?m)^\s{0,3}>\s?", "", text)
    text = re.sub(r"(?m)^\s{0,3}[-*+]\s+", "", text)
    text = re.sub(r"(?m)^\s{0,3}\d+[.、]\s+", "", text)
    text = re.sub(r"(?m)^\s*[-=*_]{3,}\s*$", "", text)
    text = re.sub(r"!\[[^\]]*\]\([^)]*\)", " ", text)
    text = re.sub(r"\[([^\]]*)\]\([^)]*\)", r"\1", text)
    return text


def split_sentences(text: str) -> list[str]:
    """中文断句：。！？；及换行。引号内的句号不切（简化处理：按标点切后回并短残片）。"""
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
    """有效字数：汉字 + 拉丁词。"""
    return han_count(s) + len(_LATIN_WORD.findall(s))


def paragraphs(text: str) -> list[str]:
    out = []
    for block in re.split(r"\n\s*\n|\n", text):
        b = block.strip()
        if b and char_count(b) >= 8:
            out.append(b)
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


def _samples(text: str, pattern: re.Pattern[str], k: int = _MAX_SAMPLES) -> list[str]:
    out = []
    for m in pattern.finditer(text):
        a = max(0, m.start() - 12)
        b = min(len(text), m.end() + 12)
        out.append(text[a:b].replace("\n", " "))
        if len(out) >= k:
            break
    return out


def match_spans(text: str, patterns: tuple[str, ...], literals: tuple[str, ...] = ()) -> list[str]:
    """收集所有命中，**按位置去重**。

    同一条文本常被多条式样覆盖（"具有重要的突破性意义"同时命中
    「具有…重要意义」与「具有…突破性意义」两条式样），不去重会把一处
    问题记成两处，凭空抬高分数。
    """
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
# 二、文风基准（两个目标，两个 profile，与 style/00-目标识别.md 一一对应）
#
#   client —— T1 对外沟通（客户/对方/法院/机构）：文书、微信、邮件
#             基准 = 判决说理语料实测值（53 篇优秀判决「本院认为」原文，语料库不随通用版分发）
#   public —— T2 公众号文章（大众）：基准 = 公众号实务文语料实测值（35 篇原创，18.9 万字）
#
# 参照项是语料统计值，不是上限；纪律项是体例规则，超限必须改。
# 两档划分见 style/03-去AI味守则.md 第一、二、三节。
# ============================================================================

PROFILES: dict[str, dict] = {
    "client": {
        "label": "T1 对外沟通（判决说理语料基准）",
        "source": "scripts/style_guard.py 内置基准；style/01-对外沟通.md",
        "mean_sentence": 81.0,        # 53 篇判决原文实测 p50=81.2（[。！？]切分；旧42案转述层为 63）
        "short_max": 15,
        "long_min": 50,
        "long_ratio": 0.70,           # 53 篇原文实测 p50=0.696（p25-p75=0.65-0.74）
        "semicolon_per_1k": 4.0,      # 纪律项上限；53 篇原文实测 p25-p75=1.0-2.1（中位 1.6）
        "em_dash_per_1k": 0.3,        # 纪律项，取要旨/说理层纪律（归零）
        "bold_per_1k": 0.5,           # 纪律项，正式文书不用加粗
        "banned_pronouns": ["我", "你", "您"],
        "allow_phrases": ["值得注意的是", "综上"],
    },
    "public": {
        "label": "T2 公众号文章（公众号实务文基准）",
        "source": "scripts/style_guard.py 内置基准；style/02-公众号文章.md",
        "mean_sentence": 58.0,
        "short_max": 15,
        "long_min": 50,
        "long_ratio": 0.541,
        "short_ratio": 0.051,
        "semicolon_per_1k": None,     # 公众号不限分号
        "em_dash_per_1k": 0.3,        # 纪律项；全库 46 次 / 18.9 万字
        "bold_per_1k": 6.0,           # 纪律项；基准 4.67，上限放宽到 6
        "banned_pronouns": ["我", "你", "您"],
        "allow_phrases": ["值得注意的是", "需要指出的是", "具体而言", "本文"],
    },
}


def dna_check(text: str, metrics: dict, profile_key: str) -> dict:
    """把实测值与 DNA 基准逐项对比，输出偏差清单。不参与 AI 味打分。

    两类检核项：
      hard —— 纪律项。DNA 明令禁止或设限（破折号为零、分号上限、加粗位置、
              人称体系、引号体例），超限即为不合格。
      ref  —— 统计参照。DNA 的语料统计值（平均句长、长短句占比），随体裁浮动，
              偏离只作提示，不判定不合格。
    """
    prof = PROFILES[profile_key]
    checks: list[dict] = []

    def add(item: str, actual, baseline, ok: bool, advice: str, kind: str) -> None:
        checks.append({
            "item": item, "actual": actual, "baseline": baseline, "kind": kind,
            "pass": ok, "advice": "" if ok else advice,
        })

    if prof["mean_sentence"] is not None:
        actual = metrics["mean_sentence"]
        lo, hi = prof["mean_sentence"] * 0.55, prof["mean_sentence"] * 1.45
        add("平均句长（字）", actual, prof["mean_sentence"], lo <= actual <= hi,
            "统计参照。DNA 以长句承载「条件＋主体＋行为＋目的」，但短篇实务文可偏短；"
            "仅当通篇读来呈资讯播报感时才需调整", "ref")

    if prof["long_ratio"] is not None:
        actual = metrics["long_ratio"]
        add("长句（≥%d字）占比" % prof["long_min"], actual, prof["long_ratio"],
            actual >= prof["long_ratio"] * 0.5,
            "统计参照。长句占比偏低说明论述被切碎，可合并承载多要素的句子", "ref")

    if prof.get("short_ratio") is not None:
        actual = metrics["short_ratio"]
        add("短句（≤%d字）占比" % prof["short_max"], actual, prof["short_ratio"],
            actual <= max(prof["short_ratio"] * 4, 0.15),
            "统计参照。DNA 中短句只用于段首论点句与结尾判断句；过多会失于零碎", "ref")

    for name, key, unit in (("分号", "semicolon_per_1k", "次/千字"),
                            ("破折号", "em_dash_per_1k", "次/千字"),
                            ("加粗", "bold_per_1k", "次/千字")):
        cap = prof.get(key)
        if cap is None:
            continue
        actual = metrics[key]
        add("%s密度（%s）" % (name, unit), actual, cap, actual <= cap,
            "超出 DNA 上限：%s" % {
                "分号": "并列要件用（1）（2）（3），不用分号串联",
                "破折号": "补充说明一律用全角括号；引注式「——《法规名》」不计",
                "加粗": "加粗仅限简称界说／核心结论整句／功能引导词三类位置",
            }[name], "hard")

    for p in prof.get("banned_pronouns", []):
        n = len(re.findall(r"(?<![\u4e00-\u9fff])%s(?![\u4e00-\u9fff])" % p, text))
        add("人称「%s」" % p, n, 0, n == 0,
            "DNA 的人称体系：团队文用「我们」，单人深度文用「笔者」，自称用「本文」"
            "（引号内的原文引用不计，请人工复核）", "hard")

    if metrics.get("straight_quotes", 0):
        n = metrics["straight_quotes"]
        add("半角直引号", n, 0, n == 0,
            "中文引号一律全角「“”」，禁用半角直引号——这是 DNA 的标点纪律，不因体裁放宽", "hard")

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

# 「空心大词」：宣传/营销语体的套话动词与抽象名词，成串出现才是 AI 味。
# 注意与下方 _AI_FORMAL 不得有交集——同一个词进了两张表会被记两次账。
HOLLOW_VERBS = (
    "赋能", "助力", "打造", "织就", "谱写", "勾勒", "筑牢",
    "夯实", "护航", "焕新", "破局", "锚定", "深耕", "激活", "释放", "重塑",
    "解锁", "引爆", "颠覆", "托举", "擦亮", "跑出", "开出", "写下", "交出",
)
HOLLOW_NOUNS = (
    "底色", "篇章", "答卷", "密码", "引擎", "抓手", "闭环", "生态圈", "组合拳",
    "先手棋", "压舱石", "定盘星", "护城河", "天花板", "方法论",
    "底层逻辑", "顶层设计", "颗粒度", "向心力", "新动能", "强磁场", "风向标",
)

# 计分的空心词：宣传腔的实心标志，成串出现即在替内容说话。
_AI_VOCAB = tuple(HOLLOW_VERBS) + tuple(HOLLOW_NOUNS)

# 仅报告、不计分的正式语域词。42 案真实裁判文书语料实测覆盖率偏高
# （彰显 24%、至关重要 17%、诠释 7%、全方位 7%），它们标记的是正式书面语域
# 而非机器作者。这与 sloptrim 的同一发现一致——该项目的处理是把这类词
# "reported as writing advice and count for nothing"。词表可按语料实测调整。
_AI_FORMAL = (
    "彰显", "至关重要", "举足轻重", "不可或缺", "重中之重", "诠释",
    "全方位", "多维度", "深层次", "系统性地", "全方位地",
)

# 模型方言：Claude 系与 GPT 系的中文习惯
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
# 「具有……重要意义／深远影响」的变体极多，用式样覆盖
_SIGNIFICANCE_PAT = (
    r"具有[^。，；]{0,12}(重要|重大|深远|深刻|非凡)[^。，；]{0,8}(意义|影响|价值)",
    r"具有[^。，；]{0,8}突破性[^。，；]{0,6}意义",
    r"(开启|翻开)[^。，；]{0,10}(新篇章|新的一页)",
    r"为[^。，；]{0,16}(奠定|提供)[^。，；]{0,8}(基础|支撑|保障)",
)

_VAGUE_ATTR = (
    "有专家指出", "有专家认为", "业内人士认为", "业内人士指出", "据了解",
    "相关研究表明", "研究显示", "有观点认为", "有一种观点认为", "不少观点认为",
    "普遍认为", "众所周知", "分析人士指出", "多方观点认为",
)

_NEG_PARALLEL = (
    r"不是[^，。；]{1,30}?，?而是",
    r"并非[^，。；]{1,30}?，?而是",
    r"不仅仅是[^，。；]{1,30}?，?更是",
    r"不仅[^，。；]{1,30}?，?更是",
    r"不只是[^，。；]{1,30}?，?更是",
    r"与其说[^，。；]{1,30}?，?不如说",
    r"不在于[^，。；]{1,30}?，?而在于",
)

_TRANSITION = (
    "综上所述", "总而言之", "由此可见", "不难看出", "换句话说", "换言之",
    "值得一提的是", "需要强调的是", "需要注意的是", "需要指出的是",
    "值得注意的是", "由此可见一斑", "一言以蔽之", "综上所述可知",
)
# 这些在用户 DNA 中是允许的标准引导语，按每千字高阈值计数
_ALLOWED_PER_1K = 0.6

_SIGNPOST = (
    r"本文将从[^。]{0,40}?(展开|分析|梳理|探讨|论述|阐述)",
    r"本文(旨在|试图|希望)(从|通过)",
    r"接下来[，,]\s*让我们",
    r"下面[，,]?\s*(将|我们来)",
    r"我们(将|会)从以下[^。]{0,20}(方面|维度|角度)",
    r"首先[^。]{0,40}?其次[^。]{0,60}?(最后|再次)",
    r"第一[^。]{0,40}?第二[^。]{0,60}?第三",
    r"从[^。]{0,12}(维度|层面|角度)(来看|出发)",
    r"(需要|应当|要)把握以下[^。]{0,10}(方面|维度|要点|几点)",
    r"以下几个(方面|维度|要点|层面)",
    r"既要[^。]{0,30}又要[^。]{0,30}(还要|也要)",
    r"从[^。]{0,10}到[^。]{0,10}[，,][^。]{0,6}从[^。]{0,10}到[^。]{0,10}",
)

_FORMULAIC_TAIL = (
    "只有[^。]{1,40}才能[^。]{1,40}",
    "让我们[^。]{1,30}",
    "共同[^。]{1,20}(书写|开创|迎接|谱写)",
    "为[^。]{1,20}(贡献|注入)[^。]{1,20}力量",
)
# 注：「方能……」不在此列。T2 基准语料的标题公式第 5 条就是「文采化双关收尾」
# （"方能实现'借势'而不'失势'"），是受认可的风格手段。

_OPENER_CLICHE = (
    r"^随着[^，。]{2,30}(的|不断|快速)(发展|推进|深入|演变)",
    r"^在(当今|如今|当)今?(社会|时代|背景下)",
    r"^在[^，。]{0,20}的(大|背景|时代|今天)",
    r"^(近年来|近些年)[，,]?随着",
    r"^众所周知",
    r"日益受到[^。]{0,10}(关注|重视|瞩目)",
    r"越来越受到[^。]{0,10}(关注|重视|瞩目)",
    r"备受[^。]{0,6}(关注|瞩目)",
)

_META_DISCOURSE = (
    "具体而言", "简而言之", "总的来说", "总的来说", "综上", "值得注意的是",
    "在笔者看来", "我们需要认识到", "很多人会问", "那么问题来了",
)

_SELF_QA = r"[^。！？\n]{4,40}？\s*(答案|原因|理由)?(是|就在于|在于|如下)[^。]{0,60}"

_HEDGE = (
    "可能", "或许", "也许", "大致", "大概", "似乎", "看上去", "应该说",
    "某种程度上", "在某种意义上", "一般来说", "通常而言", "大体上",
)

_ASSISTANT = (
    "希望对您有帮助", "希望能帮到你", "希望对你有帮助", "如需.*请随时",
    "如果您有任何", "如有任何疑问", "欢迎随时", "以下是一些", "以下是几点",
    "总结如下", "我们可以看出", "以上就是", "让我们开始",
)
_SYCOPHANTIC = (
    "这是一个很好的问题", "这是个好问题", "您提出了一个重要的", "非常好的问题",
    "您的观点很有", "说得非常",
)
_DISCLAIMER = (
    r"由于我(的)?(知识|训练)截止",
    r"作为(一个)?(AI|人工智能|语言模型)",
    r"我(无法|不能)(提供|给出)[^。]{0,20}(法律|专业)(意见|建议)",
    r"建议(您)?(咨询|请教)[^。]{0,10}(专业|执业)",
)

_FORMULAIC_HEADING = (
    "概述", "分析", "总结", "小结", "展望", "写在最后", "延伸思考",
    "背景介绍", "问题提出", "研究背景", "核心要点", "关键要点", "补充说明",
    "几点思考", "一点总结", "写在开头", "序言",
)


def detect_ai_vocab(text: str) -> dict:
    hits: dict[str, int] = {}
    for w in _AI_VOCAB:
        n = text.count(w)
        if n:
            hits[w] = n
    total = sum(hits.values())
    if total == 0:
        return {}
    return {
        "label": "AI 空心大词（赋能/助力/抓手/底色/织就…）",
        "count": total,
        "samples": ["、".join(f"{w}×{n}" for w, n in sorted(hits.items(), key=lambda x: -x[1])[:8])],
    }


def detect_formal_register(text: str) -> dict:
    """正式语域词：只报告，不计分。见 _AI_FORMAL 的说明。"""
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
    return {"label": "否定平行结构（不是…而是…／不仅…更是…）", "count": len(found),
            "samples": [s[:46] for s in found[:_MAX_SAMPLES]]}


def detect_rule_of_three(text: str) -> dict:
    """三个并列短语连用，如「分清义务档位、盯住关联边界、预留沟通空间」。

    法条原文列举（"拒绝、拖延、谎报""责令改正、通报批评、警告"）与含连词的
    名词并列（"财务、会计及业务、管理资料"）是合法公文用语，全部排除；
    只保留抽象动宾短语的三连排比——那才是 AI 味的排比腔。
    """
    pat = re.compile(r"(?:[\u4e00-\u9fff]{4,8}[、，,]){2}[\u4e00-\u9fff]{4,8}(?=[，。；、])")
    official = re.compile(r"责令|不得|应当|可以|给予|予以|处[以罚]|依照|本条|前款")
    out = []
    for m in pat.finditer(text):
        s = m.group(0)
        if re.search(r"的|或者|以及|及|与|其中|和", s):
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
    hits: dict[str, int] = {}
    for w in _TRANSITION:
        n = text.count(w)
        if n:
            hits[w] = n
    if not hits:
        return {}
    per_1k = sum(hits.values()) / max(chars, 1) * 1000
    return {"label": "空洞过渡语密度", "count": sum(hits.values()),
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


def detect_degenerate_repetition(text: str) -> dict:
    """模型循环的标志是长片段整体复读。

    裁判文书天然重复当事人姓名与"不法侵害行为""超过必要限度"这类固定表述，
    6-8 字片段阈值会把合法重复全部误判（实测 42 案语料 910 处假阳性），
    故取 12 字片段且只认 ≥3 次复现。
    """
    han = _HAN.findall(text)
    if len(han) < 600:
        return {}
    n = 12
    grams: dict[str, int] = {}
    for i in range(len(han) - n + 1):
        g = "".join(han[i:i + n])
        grams[g] = grams.get(g, 0) + 1
    total = max(len(han) - n + 1, 1)
    repeated = sum((c - 1) * n for g, c in grams.items() if c >= 3)
    rate = repeated / total
    if rate <= 0.08:
        return {}
    top = sorted(((g, c) for g, c in grams.items() if c >= 3),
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
    return {"label": "段首重复", "count": len(dup),
            "samples": ["、".join(f"「{k}…」×{v}" for k, v in dup.items())]}


# --- 格式与标点层 ---------------------------------------------------------

def detect_em_dash(text: str, chars: int) -> dict:
    """破折号。引用式「——《审计法》第三十四条」是引注体例，不计入。"""
    total = text.count("——") + text.count("—") // 2
    citation = len(re.findall(r"—{1,2}\s*《", text))
    n = max(total - citation, 0)
    per_1k = n / max(chars, 1) * 1000
    return {"count": n, "per_1k": round(per_1k, 3), "citation_dashes": citation}


def detect_semicolon(text: str, chars: int) -> dict:
    n = text.count("；") + text.count(";")
    per_1k = n / max(chars, 1) * 1000
    return {"count": n, "per_1k": round(per_1k, 3)}


def detect_bold(text: str, chars: int, headings: int) -> dict:
    """加粗密度。**…** 计一次；标题里的星号不计。"""
    body = re.sub(r"(?m)^\s{0,3}#{1,6}\s*.*$", "", text)
    n = len(re.findall(r"\*\*[^*\n]+\*\*", body))
    per_1k = n / max(chars, 1) * 1000
    return {"count": n, "per_1k": round(per_1k, 2), "headings": headings}


def detect_halfwidth_punct(text: str) -> dict:
    """中文语境中的半角标点混排（排除数字、英文、URL 上下文）。"""
    pat = re.compile(r"[\u4e00-\u9fff]\s*([,;:!?])\s*[\u4e00-\u9fff]")
    found = [m.group(0) for m in pat.finditer(text)]
    if not found:
        return {}
    return {"label": "中文语境半角标点混排", "count": len(found),
            "samples": [s[:30] for s in found[:_MAX_SAMPLES]]}


def detect_straight_quotes(text: str) -> dict:
    found = re.findall(r'[\u4e00-\u9fff]["\']|["\'][\u4e00-\u9fff]', text)
    if not found:
        return {}
    return {"label": "直引号替代中文引号", "count": len(found),
            "samples": [s[:20] for s in found[:_MAX_SAMPLES]]}


def detect_md_leak(text: str, fmt: str) -> dict:
    """Markdown 构件残留。`.md` 源文件本身就以 Markdown 为载体，不计泄漏；
    只有渲染成品（docx/html）里出现星号、井号才算渲染失败。"""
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
# 注：U+3000（全角空格）不在列。中文排版用全角空格做标题字距（"引　言"）与缩进，
# 是正当排版手段，不是机器痕迹。

_FULLWIDTH_LATIN = {cp: chr(cp - 0xFEE0) for cp in range(0xFF01, 0xFF5F)}


def strip_page_furniture(text: str) -> str:
    """剥离扫描件/网页转来的页面装饰：HTML 注释、重复出现的页眉页脚。

    裁判文书 raw 语料带有重复书名页眉（"双百优秀裁判文书的形与神——裁判思路与
    说理技巧"），若不剥离，会把 1.26/千字的破折号误记成文风问题。
    """
    text = re.sub(r"(?s)<!--.*?-->", "\n", text)
    lines = text.split("\n")
    counts: dict[str, int] = {}
    for ln in lines:
        s = ln.strip()
        if len(s) >= 20:
            # 长行重复两次即可判为页眉页脚：正文里不会有整行重复 20 字以上
            counts[s] = counts.get(s, 0) + 1
        elif len(s) >= 8:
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
    """解析 forbidden-expressions.md → [(词, 模式, 章节)]。模式：literal / prefix。"""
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
        else:
            terms.append((t, "literal", section))
    # 去重，长词优先（避免短词先命中遮蔽长词）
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
    for term, _mode, section in terms:
        if term in text:
            total += 1
            by_section.setdefault(section, []).append(term)
    if not total:
        return {}
    return {
        "label": "禁用/高风险表达（references/forbidden-expressions.md）",
        "count": total,
        "samples": ["【%s】%s" % (sec, "、".join(ts[:5])) for sec, ts in by_section.items()],
        "by_section": {k: v for k, v in by_section.items()},
    }


# ============================================================================
# 四、打分（移植 sloptrim 的多样性加权模型）
# ============================================================================

_DECISIVE = {
    "invisible_chars", "neg_parallelism", "self_qa", "assistant_register",
    "disclaimer",
}
_STRONG = {
    "significance", "hollow_nouns", "formulaic_tail", "signpost",
    "opener_cliche", "forbidden", "sycophantic", "degenerate_repetition",
    "vague_attribution", "model_dialect", "ai_vocab",
}
_SOFT = {"halfwidth_punct", "formulaic_headings"}
# 只报告、不计分：
#   md_leak / bullet_abuse / bold_overuse —— 版式问题，由 verify.py 与 DNA 检核管
#   straight_quotes —— 标点纪律，已在 dna_check 硬指标专检
#   halfwidth_punct —— 42 案真实裁判文书语料覆盖率 100%，是源件转换瑕疵而非机器痕迹
#   opener_repetition —— 判决书以"关于……""本案……""经查……"起段是体裁特征，
#                        42 案覆盖率 93%
#   formal_register —— 正式语域词，见 _AI_FORMAL
_STYLE_ONLY = {"md_leak", "bullet_abuse", "bold_overuse", "straight_quotes",
               "halfwidth_punct", "opener_repetition", "formal_register"}

# ---------------------------------------------------------------------------
# 豁免额：使用者自己的文风指南明确认可的写法，超过豁免额才算 AI 味。
#
# 「否定平行结构」（不是…而是…／不仅…更是…）**不在此列**。
# 2026-10-15 用户指出：该句式是高权重 AI 特征，`humanize.md` 原先把它列为
# 推荐表达是文档自身的缺陷（一份去 AI 味指南不该推荐模型高频句式），已改。
# 本检测器原先据该表述设了 2 次豁免额，依据既已撤销，豁免一并删除。
#
# 其余豁免额仍以下列依据为准（均出自使用者自己的语料实测或 DNA 明文）：
#   · 三连排比 —— 法条列举、要件并陈，及裁判文书 DNA「五理并举」的并列修辞；
#                 42 案语料覆盖率 69%。
#   · 过度对冲 —— 概率化措辞是 DNA 的风险表达纪律（"存在被认定……的可能"）。
#   · 格言式收尾 —— DNA 标题公式认可文采化收尾。
#   · 段首重复 —— 围绕同一主体的文章（"审计……""我们……"）本就同头。
# ---------------------------------------------------------------------------
_EXEMPT = {
    "rule_of_three": 4,
    "hedge_stack": 2,
    "formulaic_tail": 1,
    "opener_repetition": 1,
    "model_dialect": 1,
    "transition_cluster": 1,
}
# rule_of_three 豁免 4 次的依据：裁判文书 DNA「五理并举」与「以裁判树规则」本身就是
# 并列修辞（"把情理说通、把事理说清、把法理说透"），42 案语料覆盖率 69%。
# 豁免额给足，只把成串排比（第 5 次起）留给 AI 味判据。

# 软模式的密度权重：它们指出的多是偏好而非机器痕迹，不该凭次数堆积推高分数。
_SOFT_LOAD = 0.4
_RHYTHM = {"sentence_monotony", "para_monotony", "opener_repetition",
           "readability_uniform"}
_STYLE_ONLY = {"md_leak", "bullet_abuse", "bold_overuse", "straight_quotes"}
_ESCALATORS = _DECISIVE | _STRONG


def _band(score: int) -> str:
    """分档。阈值按中文语料实测重标定，不沿用英文基准（clean ≤20）。

    参照系（本机实测，2026-10）：
      42 篇真实裁判文书（《双百优秀裁判文书》，确定为人写）
          分位：p50=31  p75=44  p90=51  p95=55  最高 63
      本地编写的 AI 味对照稿：中等 56 ／ 强化 90
    取 clean ≤32、light ≤55，使 97% 的真人优秀法律文本落在 clean/light，
    中等 AI 味文本进入 mixed。
    """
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
    # Density counts every hit; diversity counts each catalogue family once.
    families: set[str] = set()

    for key, val in result.items():
        if key.startswith("_") or not isinstance(val, dict):
            continue
        if key in _STYLE_ONLY:
            continue
        if key in _RHYTHM:
            rhythm_flags += 1
            continue
        count = min(val.get("count", 1), 5)
        if key in _DECISIVE:
            weight = 3.0
        elif key in _STRONG:
            weight = 2.0
        elif key in _SOFT:
            weight = _SOFT_LOAD
        else:
            weight = 1.0
        load += weight * count
        fam = key
        if fam in families:
            continue
        families.add(fam)
        # 模式要有复现才算模式。孤立出现一次是措辞，不是习惯：首次只记 5 分，
        # 但孤立命中本身会累积——不同套路的堆叠正是 AI 文本的特征（多样性高于密度），
        # 所以第 2、3 个孤立命中分别记 8、11 分，第 3 个起与整族权重持平。
        if count < 2:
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

    density_bonus = min(10.0, load / eff * 1000 * 0.9)
    content_term = min(_CONTENT_CAP, diversity + density_bonus)

    cv = burst.get("length_cv")
    burst_term = 0.0 if cv is None else max(0.0, min(1.0, (0.42 - cv) / 0.42)) * 10.0
    pcv = promono.get("cv")
    mono_term = 0.0 if pcv is None else max(0.0, min(1.0, (0.35 - pcv) / 0.35)) * 7.0
    rhythm_term = min(_RHYTHM_CAP, rhythm_flags * 4.5 + burst_term + mono_term)

    vocab_rate = result.get("ai_vocab", {}).get("count", 0) / eff * 1000
    vocab_term = min(_VOCAB_CAP, max(0.0, vocab_rate - _VOCAB_FLOOR) * _VOCAB_SLOPE)

    total = round(min(100.0, content_term + rhythm_term + vocab_term))
    # 决定性证据要有分量才算数：一次孤立的「闭环」不构成机器痕迹，
    # 不可见字符例外——一个零宽字符就足以说明文本被机器处理过。
    strong_decisive = {
        k for k in result
        if k in _DECISIVE
        and (k == "invisible_chars" or (result[k].get("count") or 0) >= 2)
    }
    thin = confidence(chars, len(families))["confidence"] in ("none", "low")
    if len(strong_decisive) >= 2:
        # 两个以上决定性证据互相印证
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
            total = max(total, 45)
        elif len(families) >= 6:
            total = max(total, 25)

    return {"score": total, "band": _band(total),
            "families": len(families), "decisive": len(strong_decisive)}


# ============================================================================
# 五、字符层清洗
# ============================================================================

def clean_text(text: str) -> str:
    """清洗不可见字符、同形码、非标准空格与行尾空格。代码块与法条引用保护。"""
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

def analyse(text: str, profile_key: str, forbidden: list[tuple[str, str, str]],
            fmt: str = "text") -> dict:
    raw = strip_page_furniture(text[:_SCAN_CAP])
    prose = strip_markup(protect_spans(raw))
    sents = split_sentences(prose)
    paras = paragraphs(prose)
    chars = char_count(prose)
    headings = len(re.findall(r"(?m)^\s{0,3}#{1,6}\s+\S", raw))

    sents_len = [char_count(s) for s in sents]
    burst = detect_burstiness(sents)
    promono = detect_para_monotony(paras)
    emd = detect_em_dash(prose, chars)
    semi = detect_semicolon(prose, chars)
    bold = detect_bold(raw, chars, headings)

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
        "headings": headings,
        "straight_quotes": len(re.findall(r'[\u4e00-\u9fff]["\']|["\'][\u4e00-\u9fff]', prose)),
        "citation_dashes": emd["citation_dashes"],
    }

    result: dict = {}

    def put(key: str, val: dict, label: str) -> None:
        if val:
            val = dict(val)
            val.setdefault("label", label)
            result[key] = val

    put("ai_vocab", detect_ai_vocab(prose), "AI 空心大词")
    put("formal_register", detect_formal_register(prose), "正式语域词（仅报告）")
    put("model_dialect", detect_model_dialect(prose), "模型方言词聚类")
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
    put("degenerate_repetition", detect_degenerate_repetition(prose), "退化重复")
    put("bullet_abuse", detect_bullet_abuse(raw, len(paras)), "清单滥用")
    put("forbidden", detect_forbidden(prose, forbidden), "禁用/高风险表达")

    # 应用豁免额：使用者文风指南认可的写法，扣除豁免额后仍有剩余才算 AI 味。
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

    # 过渡语：DNA 允许的标准引导语按高阈值计
    trans = detect_transition(prose, chars)
    if trans:
        allowed_hits = sum(trans.get("samples", [""])[0].count(w) for w in PROFILES[profile_key]["allow_phrases"])
        net = trans["per_1k"] - allowed_hits / max(chars, 1) * 1000
        if net > _ALLOWED_PER_1K:
            result["transition_cluster"] = trans
        metrics["transition_per_1k"] = trans["per_1k"]

    if detect_invisible(prose):
        inv = detect_invisible(prose)
        result["invisible_chars"] = {
            "count": sum(inv.values()),
            "samples": ["、".join(f"{k}×{v}" for k, v in list(inv.items())[:5])],
        }
    nsp = detect_nonstd_spaces(prose)
    if nsp:
        result["nonstandard_spaces"] = {
            "count": sum(nsp.values()),
            "samples": ["、".join(f"{k}×{v}" for k, v in list(nsp.items())[:5])],
        }
    if burst["monotonous"]:
        result["sentence_monotony"] = {
            "count": 1, "samples": ["句长变异系数 cv=%s（低于 0.35）" % burst["length_cv"]]}
    if promono["monotonous"]:
        result["para_monotony"] = {
            "count": 1, "samples": ["段长变异系数 cv=%s（低于 0.30）" % promono["cv"]]}
    put("opener_repetition", detect_opener_repetition(paras), "段首重复")

    tws = detect_trailing_ws(raw)
    if tws["eol"] or tws["blanks"]:
        result["trailing_whitespace"] = {
            "count": tws["eol"] + tws["blanks"],
            "samples": ["%d 行行尾空格 / %d 处行尾空白" % (tws["eol"], tws["blanks"])],
        }
    if bold["per_1k"] > PROFILES[profile_key]["bold_per_1k"]:
        result["bold_overuse"] = {
            "count": bold["count"],
            "samples": ["加粗 %d 次，密度 %.2f/千字（DNA 上限 %.1f）"
                        % (bold["count"], bold["per_1k"], PROFILES[profile_key]["bold_per_1k"])],
        }
    md = detect_md_leak(raw, fmt)
    if md.get("count"):
        result["md_leak"] = {"count": md["count"], "samples": [f"Markdown 构件残留 {md['count']} 处"]}

    sc = score(result, chars, burst, promono)
    metrics["ai_tell_score"] = sc["score"]
    metrics["ai_tell_band"] = sc["band"]
    metrics["patterns_flagged"] = len([k for k in result if not k.startswith("_")])
    metrics.update(confidence(chars, sc["families"]))

    return {
        "patterns": result,
        "metrics": metrics,
        "_dna": dna_check(prose, metrics, profile_key),
        "_score": sc,
    }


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
            lines.append("  · %s｜%s 处" % (v.get("label", k), v.get("count")))
            if not quiet:
                for s in (v.get("samples") or [])[:3]:
                    lines.append("      %s" % s)
    else:
        lines.append("命中模式：无")
    lines.append("")

    dna = result["_dna"]
    hard, ref = dna["hard_failures"], dna["ref_deviations"]
    state = "纪律项全部通过" if not hard else "纪律项 %d 项超限" % len(hard)
    if ref:
        state += "；统计参照 %d 项偏离" % len(ref)
    lines.append("文风 DNA 检核（%s，基准见 %s）：%s"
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


def main() -> int:
    try:
        sys.stdout.reconfigure(encoding="utf-8")     # Windows 控制台
    except Exception:                                # noqa: BLE001
        pass

    ap = argparse.ArgumentParser(description="中文 AI 味检测器（文风 DNA 守门）")
    ap.add_argument("path", help="待检文件（.md/.txt/.docx/.html）")
    ap.add_argument("--profile", default="client",
                    choices=sorted(PROFILES),
                    help="文风目标：client=T1 对外沟通 / public=T2 公众号文章")
    ap.add_argument("--json", action="store_true", help="输出 JSON")
    ap.add_argument("--quiet", action="store_true", help="精简输出")
    ap.add_argument("--clean", action="store_true", help="输出清洗后文本")
    ap.add_argument("--forbidden", default=str(DEFAULT_FORBIDDEN), help="禁用清单路径")
    ap.add_argument("--no-forbidden", action="store_true", help="不加载禁用清单")
    ap.add_argument("--gate", type=int, default=None,
                    help="闸门：分数超过此值时退出码为 1")
    args = ap.parse_args()

    path = Path(args.path)
    if not path.exists():
        print("文件不存在：%s" % path, file=sys.stderr)
        return 2
    text, note = extract_text(path)
    if not text:
        print("读取失败：%s" % note, file=sys.stderr)
        return 2

    if args.clean:
        sys.stdout.write(clean_text(text))
        return 0

    fmt = {"md": "markdown", "markdown": "markdown",
           "txt": "text", "docx": "docx", "docm": "docx",
           "html": "html", "htm": "html"}.get(path.suffix.lower().lstrip("."), "text")
    forbidden = [] if args.no_forbidden else load_forbidden(Path(args.forbidden))
    result = analyse(text, args.profile, forbidden, fmt)
    if args.json:
        print(json.dumps(result, ensure_ascii=False, indent=2))
    else:
        print(render(result, quiet=args.quiet))

    limit = args.gate if args.gate is not None else 40
    return 1 if result["_score"]["score"] > limit else 0


if __name__ == "__main__":
    sys.exit(main())
