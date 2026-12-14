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
        corpus = sorted((ROOT / "裁判文书DNA" / "raw").glob("*.md"))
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

    def test_advisor_corpus_stays_clean(self):
        corpus = sorted((ROOT / "法律顾问文书DNA" / "raw").glob("adv-*.md"))
        if len(corpus) < 8:
            self.skipTest("法律顾问语料不在位，跳过")
        scores = []
        for p in corpus:
            text, _ = sg.extract_text(p)
            scores.append(analyse(text, "client")["_score"]["score"])
        clean_rate = sum(1 for s in scores if s <= 32) / len(scores)
        over_mixed = [s for s in scores if s > 55]
        self.assertGreaterEqual(clean_rate, 0.85,
                                "真人顾问文书 clean 比例应 ≥85%%，实测 %.0f%%" % (clean_rate * 100))
        self.assertEqual(len(over_mixed), 0, "真人顾问文书不应进入 mixed 以上：%s" % over_mixed)

    def test_advocacy_corpus_not_over_flagged(self):
        corpus = sorted((ROOT / "裁判文书DNA" / "raw-advocacy").glob("lit-*.md"))
        if len(corpus) < 10:
            self.skipTest("获奖代理词语料不在位，跳过")
        scores = []
        for p in corpus:
            text, _ = sg.extract_text(p)
            scores.append(analyse(text, "litigation")["_score"]["score"])
        over = [s for s in scores if s > 55]
        rate = len(over) / len(scores)
        self.assertLessEqual(rate, 0.10,
                             "获奖代理词判为 mixed 及以上的比例应 ≤10%%，实测 %.0f%%" % (rate * 100))

    def test_zhonglun_corpus_not_over_flagged(self):
        corpus = sorted((ROOT / "中伦视界DNA" / "raw").glob("*.md"))
        if len(corpus) < 10:
            self.skipTest("中伦视界语料不在位，跳过")
        scores = []
        for p in corpus:
            text, _ = sg.extract_text(p)
            if len(sg._HAN.findall(text)) < 500:
                continue
            scores.append(analyse(text, "public")["_score"]["score"])
        over = [s for s in scores if s > 72]
        rate = len(over) / len(scores)
        self.assertLessEqual(rate, 0.10,
                             "中伦视界原创判为 heavy 及以上的比例应 ≤10%%，实测 %.0f%%" % (rate * 100))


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
        self.assertIn("积极采取措施", words)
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
        r = analyse("本方建议积极采取措施，遵循发问铁律以妥善化解争议。")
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


class TestV2UpgradesAndBugFixes(unittest.TestCase):
    """锁定 v2.0 修复的 6 处源码缺陷与新增的中文法律 AI 味检测器。"""

    def test_em_dash_not_double_counted(self):
        r = sg.detect_em_dash("甲公司——即原告——未履行义务。", 20)
        self.assertEqual(r["count"], 2, "两处双破折号应计 2 次，不得双倍计为 4 次")

    def test_pronoun_detection_catches_continuous_chinese_and_allows_compounds(self):
        # 合法复词与引号内原文不应误判；正文单字我/您必须抓到
        text = '我们认为我方主张成立，本所已核实对方所述“我已付款、您放心”。但我仍建议您核对。'
        self.assertEqual(sg.count_banned_pronoun(text, "我"), 1)
        self.assertEqual(sg.count_banned_pronoun(text, "您"), 1)
        # chat 档不禁用人称
        r_chat = analyse("严总，判决我看了，建议您先发签收日期。", "chat")
        self.assertEqual(r_chat["_dna"]["hard_failures"], [])

    def test_style_only_items_not_scored(self):
        self.assertIn("formal_register", sg._STYLE_ONLY)
        self.assertIn("halfwidth_punct", sg._STYLE_ONLY)
        self.assertIn("opener_repetition", sg._STYLE_ONLY)
        self.assertIn("trailing_whitespace", sg._STYLE_ONLY)
        r = analyse("本案事实清楚，彰显司法公正。   \n\n合同履行过程至关重要。   \n")
        self.assertEqual(r["_score"]["score"], 0, "仅含正式语域词与行尾空格不应计入 AI 味分")

    def test_ai_process_leak_is_hard_failure_and_decisive(self):
        text = "本次检索未发现现行规则要求异地开展业务必须设立分公司，开户流程未核验到明确规定。"
        r = analyse(text, "client")
        self.assertIn("ai_process_leak", r["patterns"])
        hard_items = [c["item"] for c in r["_dna"]["hard_failures"]]
        self.assertIn("AI 作业自证腔", hard_items)
        # 不应在 general forbidden 里重复双计同一短语
        self.assertNotIn("forbidden", r["patterns"])

    def test_consult_jargon_and_no_double_count(self):
        text = "三条传导路径均有应对办法，目前净头寸为正，须在最后窗口前避免进入分配池，否则风险难以消解。"
        r = analyse(text, "client")
        self.assertIn("consult_jargon", r["patterns"])
        self.assertGreaterEqual(r["patterns"]["consult_jargon"]["count"], 4)
        self.assertNotIn("forbidden", r["patterns"], "咨询黑话由专属检测器计分，不应在 forbidden 重复计分")

    def test_neg_parallel_variants_caught(self):
        # 不是…而是 / 并非…而是 / 不能只…而应 / 仅是…并非 维持 _DECISIVE 零豁免
        text = "本案并非一般违约，而是根本违约。不能只强调义务，而应核查履行。该文件仅是意向，并非正式要约。"
        r = analyse(text, "client")
        self.assertIn("neg_parallelism", r["patterns"])
        self.assertGreaterEqual(r["patterns"]["neg_parallelism"]["count"], 3)
        self.assertIn("neg_parallelism", sg._DECISIVE)
        # 常规单句定性区分「，而非」「，而不是」不应误杀
        distinction = "涉案法律关系属于借款合同，而非股权投资；当事人应提起民事诉讼，而不是行政诉讼。"
        r_ok = analyse(distinction, "client")
        self.assertNotIn("neg_parallelism", r_ok["patterns"])

    def test_standard_legal_terms_not_over_flagged(self):
        # 核验已移除误杀项：标准法言法语、证据三性、常规术语与过渡语均 0 告警
        text = (
            "综上所述，依照相关法律法规，原告提交的关键证据存在真实性、合法性、关联性问题，"
            "不能简单认定为已履行交付义务，亦不当然构成违约，否则当事人须依法承担不利后果。"
            "需要指出的是，项目全生命周期中的风险敞口及兜底安排，现将核查意见总结如下："
            "原告未能提供银行卡密码或释放担保的书面凭证，现行证据足以证明其主张缺乏事实基础。"
        )
        r = analyse(text, "client")
        self.assertEqual(r["_score"]["score"], 0, "标准法言法语不应被误判为 AI 味：%s" % r["patterns"])
        self.assertEqual(r["_dna"]["hard_failures"], [])

    def test_colon_label_and_robotic_cadence(self):
        text = (
            "先说结论：建议上诉。\n\n"
            "分公司路径：由分公司直接签约并在广州参保，全部流程按属地办理。\n\n"
            "总部路径：由武汉总部签约并在武汉参保，工伤认定需跨省协查。\n\n"
            "付款保障层面：协议未约定工程款支付担保，依赖发包人资本金到位。\n\n"
            "解除权层面：擅自更换项目经理约定单方终止，与通用条款程序不衔接。\n\n"
            "常规段落说明协议签署后的履行节点与归档安排。\n"
        )
        r = analyse(text, "client")
        self.assertIn("colon_label_abuse", r["patterns"])
        self.assertIn("robotic_cadence", r["patterns"])

    def test_cross_section_repetition(self):
        chunk = "贵公司已完成全部公告检验并上传工信部系统用于产品公告与环保信息公开且对方未提异议"
        text = (
            f"## 一、基本事实\n\n{chunk}。此后双方持续沟通费用结算事宜，期间共发送两次费用清单与往来函件。\n\n"
            f"## 二、法律分析\n\n依民法典规定，{chunk}，合同已经成立并生效，对方应当按约支付相应检测服务费用。\n\n"
            f"## 三、结论性意见\n\n综上，{chunk}，贵公司实体法上享有明确请求权基础，建议先固定时效中断证据。\n"
        )
        r = analyse(text, "client")
        self.assertIn("cross_section_repetition", r["patterns"])

    def test_docx_real_bold_detection(self):
        import tempfile, zipfile
        doc_xml = (
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>'
            '<w:p><w:r><w:rPr><w:b/></w:rPr><w:t>核心结论一：</w:t></w:r><w:r><w:t>本案合同已经合法成立并生效，双方应当全面履行合同约定的各项义务，不得擅自变更。</w:t></w:r></w:p>'
            '<w:p><w:r><w:rPr><w:b/></w:rPr><w:t>核心结论二：</w:t></w:r><w:r><w:t>发包人未按约定节点支付进度款构成违约，承包人有权催告并主张逾期付款利息损失。</w:t></w:r></w:p>'
            '</w:body></w:document>'
        )
        with tempfile.NamedTemporaryFile(suffix=".docx", delete=False) as tf:
            tmp_path = Path(tf.name)
        try:
            with zipfile.ZipFile(tmp_path, "w") as zf:
                zf.writestr("word/document.xml", doc_xml)
            txt, _, meta = sg.extract_text_with_meta(tmp_path)
            self.assertEqual(meta["docx_bold_runs"], 2)
            r = sg.analyse(txt, "client", [], "docx", meta=meta)
            self.assertGreater(r["metrics"]["bold_per_1k"], 0.5)
            hard_items = [c["item"] for c in r["_dna"]["hard_failures"]]
            self.assertIn("加粗密度（次/千字）", hard_items)
        finally:
            tmp_path.unlink(missing_ok=True)

    def test_second_gen_minimalist_aphorism_caught(self):
        # 模拟“反 AI 味的 AI 味”：0 赋能/抓手/破折号，但满篇播客金句与对称短句
        text = (
            "该签的单据没签，该对的账没对，该确认的没确认。到了法院，事实需要证据来证明。\n\n"
            "今天的重点：合同怎么签，事怎么做，证据怎么留。\n\n"
            "公司考虑的正是：补开单据风险过大，因此选择和解。泽鸣公司案缺少的正是这一步。\n\n"
            "这个案子目前能从合同和履行层面看清楚的，就是这些。\n\n"
            "证据不只是“留”，还要会“取”。供应商配合义务要写进合同，更要有人落实。\n"
        )
        r = analyse(text, "client")
        self.assertIn("minimalist_aphorism", r["patterns"])
        self.assertGreaterEqual(r["patterns"]["minimalist_aphorism"]["count"], 6)
        self.assertGreaterEqual(r["_score"]["score"], 25)

    def test_colloquial_register_caught_across_t1_profiles_and_exempt_in_public(self):
        colloq_text = (
            "路径三走得通，但路径一这条路走不通。还不能这样下结论，章程本所没有看到，也要看过才能定。"
            "路径三要先补两件事：这次转让要走国有资产交易的程序，对价要等评估以后再定，认定不了就进场挂牌。"
            "它的债权人可以申请冻结，得另行起诉，结果没有把握，眼下风险不大，时间一长就难讲了，真到执行时协商无用。"
        )
        for prof in ("client", "litigation", "chat"):
            r = analyse(colloq_text, prof)
            self.assertIn("colloquial_register", r["patterns"], f"{prof} 档应检出口语失格")
            self.assertGreaterEqual(r["patterns"]["colloquial_register"]["count"], 10)
            hard_items = [c["item"] for c in r["_dna"]["hard_failures"]]
            self.assertIn("口语失格（大白话/“它”代法人）", hard_items, f"{prof} 档口语失格应为硬纪律拦截")
            self.assertNotIn("forbidden", r["patterns"], "口语失格词表应分流至专属检测器，不得双计")

        # 引号内原话自动排除，不得误伤
        quoted_only = "当事人来函称“这条路走不通，它的债权人难讲了”，本所认为该主张缺乏事实与法律依据。"
        r_q = analyse(quoted_only, "client")
        self.assertNotIn("colloquial_register", r_q["patterns"])
        self.assertEqual(r_q["_dna"]["hard_failures"], [])

        # 正常简洁书面微信回复应通过 chat 档
        clean_chat = "严总，一审判决已审阅，本案建议提起上诉，上诉期限为签收判决之日起15日内，烦请先告知签收日期。"
        r_chat = analyse(clean_chat, "chat")
        self.assertNotIn("colloquial_register", r_chat["patterns"])
        self.assertEqual(r_chat["_dna"]["hard_failures"], [])

        # public 公众号档不对口语失格设硬拦截
        r_pub = analyse("这条路走得通，但时间一长难讲了。", "public")
        self.assertNotIn("colloquial_register", r_pub["patterns"])
        self.assertEqual(r_pub["_dna"]["hard_failures"], [])

    def test_colloquial_grammar_patterns_and_sentence_floor(self):
        # 来自真实备忘录对照样本的通用口语语法模式
        memo_slop = (
            "晟安公司能不能处理这9个人，取决于用人单位。改称违约金也不行。"
            "集团制度没有这样的规定，等于让9人负担全部额度。无论哪种读法都要公示。"
            "公司如果证明不了主体依据，第九条也解决不了适用问题。事故前是否已施行待查。"
            "制度材料也要一并查明。考核期和计算方式也要写明。"
        )
        r = analyse(memo_slop, "client")
        self.assertIn("colloquial_register", r["patterns"])
        self.assertGreaterEqual(r["patterns"]["colloquial_register"]["count"], 8)
        hard_items = [c["item"] for c in r["_dna"]["hard_failures"]]
        self.assertIn("口语失格（大白话/“它”代法人）", hard_items)
        # 碎短句电报体（均句长 <40字）应在参照项报偏离
        ref_items = [c["item"] for c in r["_dna"]["ref_deviations"]]
        self.assertIn("平均句长（字）", ref_items)

        # 正常散文中的“在……层面”不应被冒号卡片体黑话规则误杀
        normal_prose = (
            "经审查，将全部扣减总额转由九名人员承担，在集团制度层面缺乏明确依据，"
            "相当于由其余人员负担已受行政处罚人员的相应份额，被处理人员可以据此提出抗辩。"
            "最终决定执行之前，建议先查明各人员的劳动合同用人单位及制度民主公示材料。"
        )
        r_ok = analyse(normal_prose, "client")
        self.assertNotIn("colloquial_register", r_ok["patterns"])
        self.assertNotIn("consult_jargon", r_ok["patterns"])
        self.assertEqual(r_ok["_dna"]["hard_failures"], [])

    def test_third_gen_command_and_net_jargon_caught(self):
        bad_text = (
            "### （一）必须删除相关表述。\n\n"
            "置顶保留声明，并切换为诉讼内调解程序。\n\n"
            "### （二）必须锁死未决活口。\n\n"
            "签约前须刚性核减多计金额，并锁死未决活口，防范金额反弹，修改模块已列明。\n\n"
            "### （三）必须明确切割质保金。\n\n"
            "须刚性预留质保金，严禁全部转为即期支付，坚决删除模糊表述。\n\n"
            "### （四）必须设立刚性前置条件。\n\n"
            "首先，应当补齐全部授权；其次，确保票款衔接；最后，同步解除财产保全。\n"
        )
        r = analyse(bad_text, "client")
        for key in ("net_risk_jargon", "imperative_tone", "heading_template_echo", "signpost"):
            self.assertIn(key, r["patterns"], f"应检出 {key}")
        self.assertNotIn("forbidden", r["patterns"], "网感风控黑话应分流至专属检测器，不得双计")
        hard_items = [c["item"] for c in r["_dna"]["hard_failures"]]
        self.assertIn("网感/江湖风控黑话", hard_items)
        self.assertIn("命令式说教腔（必须/严禁/坚决/务必超限）", hard_items)
        self.assertGreater(r["_score"]["score"], 40)

        # 金融法专名“刚性兑付”及正常顾问建言口吻不应误杀
        good_text = (
            "### （一）建议删除存在争议的表述。\n\n"
            "本案信托计划不得承诺刚性兑付。就协议文本中的未决结算事项，建议在签字前明确约定具体数额，"
            "避免日后应付金额增加。\n\n"
            "### （二）宜单独列明质保金与应付节点。\n\n"
            "对于尚未届满的质量保证金，建议按照合同约定予以预留；涉案多计的受理费与代发工资净额应予核减。\n\n"
            "### （三）建议转向法院诉讼调解程序。\n\n"
            "宜由代理律师向合议庭申请暂缓宣判，争取在诉讼程序中直接制作民事调解书。\n"
        )
        r_ok = analyse(good_text, "client")
        self.assertNotIn("net_risk_jargon", r_ok["patterns"])
        self.assertNotIn("imperative_tone", r_ok["patterns"])
        self.assertNotIn("heading_template_echo", r_ok["patterns"])
        self.assertEqual(r_ok["_dna"]["hard_failures"], [])


class TestSemanticReviewAndEvidenceGrades(unittest.TestCase):
    """称谓候选、封闭复核与 X/F 证据分级。"""

    ALIAS_TEXT = (
        "湖北甲有限公司（以下简称“甲公司”）与乙公司签订采购合同。"
        "甲公司随后更名为丙公司，双方对合同履行情况存在争议。"
    )

    def test_alias_and_rename_candidates_are_deterministic(self):
        first = sg.extract_rename_candidates(self.ALIAS_TEXT, "markdown")
        second = sg.extract_rename_candidates(self.ALIAS_TEXT, "markdown")
        self.assertEqual(first, second)
        pairs = {(c["term_a"], c["term_b"]): c for c in first["candidates"]}
        self.assertIn(("湖北甲有限公司", "甲公司"), pairs)
        self.assertIn(("甲公司", "丙公司"), pairs)
        self.assertTrue(all(c["needs_model_review"] for c in first["candidates"]))
        self.assertTrue(all(c["candidate_type"] == "unknown" for c in first["candidates"]))

    def test_distinct_legal_terms_and_protected_code_do_not_create_candidates(self):
        text = "合同解除与合同终止具有不同法律效果，撤回与撤销亦应区分。"
        self.assertEqual(sg.extract_rename_candidates(text)["candidates"], [])
        code = '```\n湖北甲有限公司（以下简称“甲公司”）\n```'
        self.assertEqual(sg.extract_rename_candidates(code)["candidates"], [])

    def test_review_aligns_only_original_terms_and_does_not_change_score(self):
        candidates = sg.extract_rename_candidates(self.ALIAS_TEXT)
        cid = candidates["candidates"][0]["candidate_id"]
        canonical = candidates["candidates"][0]["term_b"]
        review = {"rename_reviews": [{
            "candidate_id": cid, "verdict": "same_entity", "action": "align",
            "canonical": canonical, "reason": "同段明示简称，且后文指同一签约主体。",
        }]}
        merged = sg.apply_rename_review(candidates, review)
        self.assertEqual(merged["reviewed_count"], 1)
        self.assertEqual(merged["findings"][0]["grade"], "B")
        plain = analyse(self.ALIAS_TEXT, "client")
        reviewed = sg.analyse(self.ALIAS_TEXT, "client", sg.load_forbidden(FORBIDDEN), "markdown", review=review)
        self.assertEqual(plain["_score"]["score"], reviewed["_score"]["score"])
        self.assertEqual(len(reviewed["semantic_findings"]), 1)
        self.assertNotIn("semantic_findings", plain)

    def test_review_rejects_unknown_ids_uncertain_alignment_and_new_canonical(self):
        candidates = sg.extract_rename_candidates(self.ALIAS_TEXT)
        cid = candidates["candidates"][0]["candidate_id"]
        base = {"candidate_id": cid, "verdict": "same_entity", "action": "align",
                "canonical": "新造主体", "reason": "测试"}
        with self.assertRaises(ValueError):
            sg.apply_rename_review(candidates, {"rename_reviews": [base]})
        base.update(verdict="uncertain", canonical=candidates["candidates"][0]["term_a"])
        with self.assertRaises(ValueError):
            sg.apply_rename_review(candidates, {"rename_reviews": [base]})
        base.update(candidate_id="RC9999", verdict="distinct", action="keep", canonical=None)
        with self.assertRaises(ValueError):
            sg.apply_rename_review(candidates, {"rename_reviews": [base]})

    def test_model_dialect_is_fingerprint_and_does_not_score(self):
        result = analyse("诚然，这一处理思路颇具争议，具体措辞仍应结合合同文本判断。", "client")
        self.assertIn("model_dialect", result["patterns"])
        self.assertEqual(result["patterns"]["model_dialect"]["grade"], "F")
        self.assertIn("model_dialect", result["_score"]["excluded"]["F"])
        self.assertEqual(result["_score"]["score"], 0)

    def test_x_review_excludes_soft_pattern_without_touching_hard_rules(self):
        text = "# 概述\n\n双方对合同履行节点存在争议，应依据已提交的证据分别认定。"
        plain = analyse(text, "client")
        self.assertIn("formulaic_headings", plain["patterns"])
        review = {"pattern_reviews": [{
            "key": "formulaic_headings", "grade": "X",
            "reason": "该标题是文首真实内容分类，不作为本篇 AI 证据。",
        }]}
        reviewed = sg.analyse(text, "client", sg.load_forbidden(FORBIDDEN), "markdown", review=review)
        self.assertEqual(reviewed["patterns"]["formulaic_headings"]["grade"], "X")
        self.assertEqual(reviewed["_score"]["score"], 0)
        with self.assertRaises(ValueError):
            sg.analyse("本次检索未发现明确规则。", "client", [], "text", review={
                "pattern_reviews": [{"key": "ai_process_leak", "grade": "X", "reason": "试图绕过"}]
            })

    def test_non_signals_stay_outside_patterns_and_scores(self):
        text = "一、合同效力\n\n双方合同是否成立？\n\n二、履行情况\n\n付款义务是否已经履行？"
        result = analyse(text, "client")
        self.assertIn("ordinal_headings", result["non_signals"])
        self.assertIn("question_sentences", result["non_signals"])
        self.assertNotIn("ordinal_headings", result["patterns"])
        self.assertNotIn("question_sentences", result["patterns"])

    def test_candidate_cli_outputs_single_json_and_preserves_old_contract(self):
        import contextlib
        import io
        import json
        import tempfile
        with tempfile.TemporaryDirectory() as td:
            path = Path(td) / "sample.md"
            path.write_text(self.ALIAS_TEXT, encoding="utf-8")
            stdout = io.StringIO()
            with contextlib.redirect_stdout(stdout):
                rc = sg.main([str(path), "--rename-candidates"])
            self.assertEqual(rc, 0)
            payload = json.loads(stdout.getvalue())
            self.assertEqual(payload["schema_version"], "style-guard-rename-candidates/v1")
            self.assertNotIn("_score", payload)
        result = analyse(self.ALIAS_TEXT, "client")
        for key in ("patterns", "metrics", "_dna", "_score"):
            self.assertIn(key, result)
        self.assertIsInstance(sg.extract_text(Path(__file__)), tuple)
        self.assertEqual(len(sg.extract_text(Path(__file__))), 2)

    def test_cli_review_round_trip_outputs_semantic_findings_as_pure_json(self):
        import contextlib
        import io
        import json
        import tempfile
        candidates = sg.extract_rename_candidates(self.ALIAS_TEXT)
        candidate = candidates["candidates"][0]
        review_data = {
            "schema_version": "style-guard-review/v1",
            "rename_reviews": [{
                "candidate_id": candidate["candidate_id"], "verdict": "same_entity",
                "action": "align", "canonical": candidate["term_b"],
                "reason": "原文明示简称，复核后建议统一。",
            }],
        }
        with tempfile.TemporaryDirectory() as td:
            source = Path(td) / "source.md"
            review = Path(td) / "review.json"
            source.write_text(self.ALIAS_TEXT, encoding="utf-8")
            review.write_text(json.dumps(review_data, ensure_ascii=False), encoding="utf-8")
            stdout = io.StringIO()
            with contextlib.redirect_stdout(stdout):
                rc = sg.main([str(source), "--profile", "client", "--review", str(review), "--json"])
            self.assertIn(rc, (0, 1))
            payload = json.loads(stdout.getvalue())
            self.assertEqual(len(payload["semantic_findings"]), 1)
            self.assertEqual(payload["rename_review_summary"]["reviewed"], 1)
            rendered = sg.render(payload)
            self.assertIn("不自动改正文", rendered)


if __name__ == "__main__":
    unittest.main(verbosity=2)
