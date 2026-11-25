# Delivery and Tools

## Use

Read this for Word review, comments, tracked revisions, email delivery, formal legal opinions, final checks, file naming, template use, and legal research.

## Confirm Before Heavy Work

Confirm or infer with stated assumptions:

- client position and negotiation goal;
- whether the task is initial scan, full legal review, direct revision, comments only, or formal opinion;
- whether the user wants Word comments, redline, clean copy, chat summary, or email-ready feedback;
- review depth, deadline, and whether business compromises are acceptable;
- governing law/current law issues needing verification.

If the user only asks for "审一下", default to concise risk comments rather than a full legal memorandum unless the document is high-risk or the user asks for formal analysis.

## Word Review Defaults

Mode selection — 修订模式（tracked changes/redline）is the DEFAULT for reviewing existing legal Word documents:

- 修订模式（default）：在原文件副本上以修订痕迹做出全部修改后交付。用户未另行说明时一律采用本模式。
- 批注模式：仅当用户单独告知时采用（如"用批注模式""只加批注不改文字"），加批注而不做修订。
- 清洁模式：仅当用户单独告知时采用（如"出清洁版""直接改干净"），直接改定、不留修订痕迹。

用户在修订模式之外要求解释重大风险的，可在修订稿上就重大风险追加批注，风险说明放进对话或邮件说明；不要默认把风险解释都写成批注。

无论何种模式：优先在原文件的副本上工作，保留原文，除非用户要求直接重写。

Default comment/tracked-change author is read from the user or matter configuration; if none is configured, ask the user once before starting and remember it for the session.

### Revision and Comment Timestamps

修订、批注的时间戳必须拟真：随机分布于开始处理该文件至处理完毕的区间内，禁止全部使用同一时间（统一时间戳会直接暴露机器批量生成痕迹）。

- **T0＝开始处理文件的时刻**（首次读取/解包原文件时记录），**T1＝处理完毕的时刻**（最终保存前记录）。每条修订（`w:ins`/`w:del` 的 `w:date`）和每条批注（comments.xml 的 `w:date`）都在 `[T0, T1]` 内随机取值。
- 先在区间内为每条编辑生成随机时间，再按编辑顺序（`w:id` 递增）排序赋值，保证时间不倒挂；同一处修改的删除块与插入块 `w:id` 相邻，排序后时间自然接近。
- 时间一律按**本机时区**取值：T0、T1 与每条随机时间先按本机时钟的本地时间生成，并在本机时区校验落在 [T0, T1] 内（不要按 UTC 直接取值，避免与文件系统时间、对方在 Word 里看到的时间错位）；写入时再换算为 UTC ISO 格式（如 `2026-09-11T02:41:00Z`），`w:date` 与 `w16du:dateUtc` 保持一致。
- 保存前统一后处理时间戳即可（此时修订结构已定，逐条替换属性不影响内容）：

```python
# 保存/打包前对 word/document.xml 后处理（批注则同样处理 word/comments.xml）
import re, random, datetime

xml = open('extracted/word/document.xml', encoding='utf-8').read()
pat = re.compile(r'<w:(ins|del)\s+w:id="(\d+)"\s+w:author="[^"]*"\s+w:date="([^"]*)"(?:\s+w16du:dateUtc="([^"]*)")?')
ids = sorted({int(m.group(2)) for m in pat.finditer(xml)})
times = sorted(t0 + (t1 - t0) * random.random() for _ in ids)  # t0/t1 为本机时区的本地时间（naive datetime）
assign = dict(zip(ids, times))
fmt = lambda dt: dt.astimezone(datetime.timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')  # 本地→UTC 再写入，勿给本地时间直接贴 Z

def sub(m):
    s = fmt(assign[int(m.group(2))])
    out = m.group(0)
    out = out[:m.start(3) - m.start(0)] + s + out[m.end(3) - m.start(0):]   # w:date
    if m.group(4):
        out = out.replace(m.group(4), s)                                     # w16du:dateUtc 同步
    return out

xml = pat.sub(sub, xml)
```


Keep comments short, anchored, and actionable:

- state the problem;
- explain the practical risk in one sentence;
- propose the concrete fix or fact to confirm.

Do not put long legal research, statute dumps, or broad drafting lessons into comments. If a risk requires explanation, summarize it separately in the chat/email cover note.

## Chat and Email Feedback

For email-ready feedback, use clause/article numbers and language that can be forwarded:

```text
1. 第X条：目前……，风险是……。建议……
2. 第X条：建议补充……，否则……
```

For chat review, use:

```text
【条款位置】
【问题/风险】
【判断理由】
【修改建议】
【是否必须修改】
【需确认事项】
```

If the document has no clause numbers, identify by heading, page, paragraph, or quoted short phrase. Do not invent clause numbers.

## Formal Legal Opinion

Use conclusion first:

1. conclusion;
2. assumptions and facts reviewed;
3. key legal/risk analysis;
4. recommended revision or negotiation position;
5. matters requiring confirmation;
6. annexed clause comments if needed.

State uncertainty clearly where facts or current law are not verified.

## Final Review Checklist

Before delivery, check:

- comments and edits match the user's requested scope;
- no accidental unrelated edits;
- all comments are useful, concise, and non-duplicative;
- tracked changes are visible if used;
- document title, parties, dates, numbering, cross-references, attachments, blanks, and signing blocks are coherent;
- major risks are repeated in chat/email cover note when they should not be buried in the document;
- file naming distinguishes reviewed copy, redline, clean copy, and memo.

## Legal Research and Current Law

Use legal research when the issue depends on current validity of statutes, judicial interpretations, local policy, model texts, administrative rules, arbitration rules, recent judicial practice, licensing, or regulatory thresholds.

Treat book content as methodology and checklist material. Do not treat it as current law without verification.

## Template and Source Handling

When the user provides a template, preserve its structure and tone unless the template itself causes legal risk. Do not redesign the document simply because a more elegant template exists.

Do not reproduce long passages from books or source materials. Convert them into review questions, risk categories, and drafting suggestions.
