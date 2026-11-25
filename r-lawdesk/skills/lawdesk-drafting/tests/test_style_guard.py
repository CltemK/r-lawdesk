#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""style_guard 回归测试。

锁定的是**校准**，不只是功能。阈值一旦被无意改动，这里会失败——
否则下次有人调 `_EXEMPT` 或 `PROFILES` 时，不会有人发现真人语料又被误判。

运行：python tests/test_style_guard.py   （标准库 unittest，无需 pytest）
"""

from __future__ import annotations

import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "scripts"))

import style_guard as sg  # noqa: E402

FORBIDDEN = ROOT / "references" / "forbidden-expressions.md"

# 通篇套路的对照稿：应当落在 mixed 以上
SLOP = """
在当今这个瞬息万变的时代，随着人工智能技术的不断发展，企业合规管理正迎来深刻变革。
这不仅仅是一次技术升级，更是一场治理理念的深层重塑。
有专家指出，合规数字化能够显著降低企业风险敞口。具体而言，其价值体现在三个方面。
那么，企业应当如何破局？答案就在于锚定底层逻辑、筑牢制度根基、打造协同生态。
首先，企业需要做好顶层设计。其次，要夯实数据底座。最后，通过持续迭代实现精进。
值得注意的是，合规数字化并非一蹴而就。只有坚持长期主义，才能真正解锁全部潜能，
共同书写合规管理的新篇章，为高质量发展注入强劲动能。
让我们携手同行，在不确定中锚定确定，方能赢得未来。
"""

# 正常法律散文：应当落在 clean/light
PLAIN = """
《审计法实施条例》（国务院令第847号，以下简称"新《条例》"）第三十四条规定，
被审计单位应当对其提供的资料的真实性和完整性负责。就本条而言，需要区分两类主体：
被审计单位与有关单位，两者的资料提供义务范围并不相同。
实务中较易混淆的是施工总承包单位。总包方与业主之间成立施工总承包合同关系，
既非业主的子公司，也非其内设部门，故不属于被审计单位，只可能落入"有关单位"那一档。
这一区分直接决定了提供资料的范围与拒绝提供的法律后果，建议在收到取证单时先核对主体身份。
"""


def analyse(text: str, profile: str = "public") -> dict:
    return sg.analyse(text, profile, sg.load_forbidden(FORBIDDEN), "markdown")


class TestCalibration(unittest.TestCase):
    """校准锁定：真人文本低分、套路文本高分。"""

    def test_slop_scores_above_plain(self):
        slop = analyse(SLOP)["_score"]["score"]
        plain = analyse(PLAIN)["_score"]["score"]
        self.assertGreater(slop, plain)
        self.assertGreaterEqual(slop, 56, "套路对照稿应进入 mixed 及以上")

    def test_plain_text_stays_clean(self):
        score = analyse(PLAIN)["_score"]["score"]
        self.assertLessEqual(score, 55, "正常法律散文不应超过 light tells")

    def test_band_boundaries(self):
        self.assertEqual(sg._band(32), "clean")
        self.assertEqual(sg._band(33), "light tells")
        self.assertEqual(sg._band(55), "light tells")
        self.assertEqual(sg._band(56), "mixed")
        self.assertEqual(sg._band(72), "mixed")
        self.assertEqual(sg._band(73), "heavy tells")
        self.assertEqual(sg._band(88), "heavy tells")
        self.assertEqual(sg._band(89), "pervasive tells")


class TestHumanCorpus(unittest.TestCase):
    """真实裁判文书语料（确定为人写）不应被大面积判为 mixed 及以上。

    这是防过度检测的看门测试。语料不在仓库时跳过。
    """

    def test_court_corpus_not_over_flagged(self):
        # 两个真人语料库：42 案旧库 + 53 篇新百篇库（2026-10-24 并入）
        corpus = sorted((ROOT / "裁判文书DNA" / "raw").glob("*.md"))
        corpus += sorted((ROOT / "裁判文书DNA-新百篇" / "raw").glob("*.md"))
        if len(corpus) < 10:
            self.skipTest("裁判文书语料不在位，跳过")
        scores = []
        for p in corpus:
            text, _ = sg.extract_text(p)
            if len(sg._HAN.findall(text)) < 500:
                continue
            scores.append(analyse(text, "client")["_score"]["score"])
        if len(scores) < 10:
            self.skipTest("有效样本不足，跳过")
        over = [s for s in scores if s > 72]      # mixed 以上
        rate = len(over) / len(scores)
        self.assertLessEqual(rate, 0.10,
                             "真人语料判为 mixed 及以上的比例应 ≤10%%，实测 %.0f%%" % (rate * 100))


class TestExemptions(unittest.TestCase):
    """豁免机制：使用者文风指南认可的写法不该被计为 AI 味。

    注意：否定平行结构**不在豁免之列**（2026-10-15 用户指出它是高权重 AI 特征，
    humanize.md 原先推荐该句式属文档缺陷，已改）。下列断言方向不要改回去。
    """

    def test_neg_parallel_is_never_exempted(self):
        text = "该问题不在于审批流程的长短，而在于风险识别的时点。"
        r = analyse(text)
        self.assertIn("neg_parallelism", r["patterns"],
                      "否定平行结构无豁免额，单次出现也应报告")

    def test_neg_parallel_counts_toward_score(self):
        one = analyse("该问题不在于短，而在于风险识别的时点。")["_score"]["score"]
        many = analyse("这不是A，而是B。这不是C，而是D。它并非E，而是F。"
                       "此举不仅是G，更是H。不在于I，而在于J。")["_score"]["score"]
        self.assertGreater(many, one, "成串否定平行应显著抬高分数")

    def test_dna_sanctioned_phrases_not_flagged_as_slop(self):
        # 「值得注意的是」是语言DNA 的标准引导语；「方能」是标题公式认可的文采收尾
        text = ("本条规定了三项义务。值得注意的是，义务主体分为两档。"
                "具体而言，第一档为先手义务。各方须在期限内完成整改，方能取得预期效果。"
                "实践中仍以备案回执为凭。")
        r = analyse(text)
        self.assertNotIn("formulaic_tail", r["patterns"], "「方能」不应触发口号式收尾")
        self.assertNotIn("transition_cluster", r["patterns"], "低密度引导语不应触发过渡语簇")

    def test_rule_of_three_allowance_holds_for_legal_enumeration(self):
        # 法条列举、要件并陈是法律写作常态，豁免 4 次
        text = ("人民法院应当查明当事人的身份关系、诉讼请求、事实理由以及证据材料。"
                "经审查，原告提交的合同文本、付款凭证、往来函件均与本案争议标的相关，"
                "本院予以采信。被告提出的抗辩，缺乏事实与法律依据，不予支持。")
        r = analyse(text)
        self.assertNotIn("rule_of_three", r["patterns"], "少量法律列举不应触发三连排比")


class TestForbiddenList(unittest.TestCase):
    """禁用清单自动解析：往清单加词，检测器即生效。"""

    def test_parses_sections_and_terms(self):
        terms = sg.load_forbidden(FORBIDDEN)
        if not terms:
            self.skipTest("禁用清单不在位，跳过")
        words = [t for t, _, _ in terms]
        self.assertIn("铁律", words)
        self.assertIn("高度重视", words)
        # 「Rewrite Rule」节不应被当作词表
        self.assertNotIn("Bad", words)
        self.assertNotIn("Rewrite Rule", words)

    def test_strips_rewrite_parenthetical(self):
        terms = {t for t, _, _ in sg.load_forbidden(FORBIDDEN)}
        if not terms:
            self.skipTest("禁用清单不在位，跳过")
        for t in terms:
            self.assertNotIn("改写", t, "「（改写：…）」括注应被剥离：%s" % t)

    def test_forbidden_hit_reported(self):
        r = analyse("本方高度重视该证据瑕疵，建议积极采取措施维护合法权益。")
        self.assertIn("forbidden", r["patterns"])


class TestCharacterLayer(unittest.TestCase):
    """字符层：机器痕迹的确定性处理。"""

    def test_invisible_chars_detected_and_cleaned(self):
        text = "正常段落。\u200b这里夹了零宽空格。\ufeff"
        r = analyse(text)
        self.assertIn("invisible_chars", r["patterns"])
        cleaned = sg.clean_text(text)
        self.assertNotIn("\u200b", cleaned)
        self.assertNotIn("\ufeff", cleaned)

    def test_ideographic_space_is_not_a_machine_artifact(self):
        # U+3000 用于中文标题字距（"引　言"），是正当排版
        self.assertNotIn("nonstandard_spaces", analyse("引　言\n\n本文讨论三个问题。"))

    def test_code_spans_protected_in_clean(self):
        text = "说明文字。`code\u200bspan` 之后。"
        cleaned = sg.clean_text(text)
        self.assertIn("code\u200bspan", cleaned, "行内代码里的字符不应被清洗")


class TestReader(unittest.TestCase):
    """读取层：格式支持与保护层。"""

    def test_protect_spans_masks_code_and_urls(self):
        masked = sg.protect_spans("说明见 `inline_code` 与 https://example.com/x 两处。")
        self.assertNotIn("inline_code", masked, "行内代码应从文风统计中屏蔽")
        self.assertNotIn("example.com", masked, "链接应从文风统计中屏蔽")
        # 法条名不屏蔽：它是行文的一部分，屏蔽会削掉句子成分
        self.assertIn("民法典", sg.protect_spans("依据《中华人民共和国民法典》。"))

    def test_clean_preserves_legal_citations(self):
        # 《》引用内的标点具法定含义，字符清洗不得改动
        text = "依据《中华人民共和国民法典》第一百四十三条（以下简称‘该条’）。"
        cleaned = sg.clean_text(text)
        self.assertIn("《中华人民共和国民法典》", cleaned)
        self.assertIn("第一百四十三条", cleaned)

    def test_markdown_furniture_not_a_leak_for_md_source(self):
        text = "# 标题\n\n**要点**：内容。\n\n- 清单项\n"
        self.assertEqual(sg.detect_md_leak(text, "markdown"), {},
                         ".md 源文件不该报 Markdown 残留")
        self.assertGreater(sg.detect_md_leak(text, "docx").get("count", 0), 0,
                           "docx 成品里的 Markdown 构件应报为渲染失败")

    def test_sentence_split_and_counts(self):
        sents = sg.split_sentences("第一句。第二句！第三句？")
        self.assertEqual(len(sents), 3)
        self.assertEqual(sg.han_count("中文abc"), 2)
        self.assertEqual(sg.char_count("中文abc"), 3)   # 2 汉字 + 1 拉丁词


class TestConfidence(unittest.TestCase):
    def test_short_text_gets_no_score_confidence(self):
        self.assertEqual(sg.confidence(50, 2)["confidence"], "none")
        self.assertEqual(sg.confidence(200, 2)["confidence"], "low")
        self.assertEqual(sg.confidence(2000, 3)["confidence"], "high")

    def test_noise_is_flagged_rather_than_scored(self):
        r = analyse("赋能。")
        self.assertLess(r["metrics"]["chars"], 60)
        self.assertEqual(r["metrics"]["confidence"], "none")


if __name__ == "__main__":
    unittest.main(verbosity=2)
