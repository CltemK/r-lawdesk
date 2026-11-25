#!/usr/bin/env python3
"""可逆脱敏：按映射表把转换件中的当事人名称、身份证号、账号等替换为代号，供外部检索或外部模型使用；
映射表只保存在本机案件目录，不随脱敏文件外发。

映射表 JSON（由律师确认后使用）：
  {"湖北某某路桥有限公司": "甲公司", "张三": "自然人A", "420102199001011234": "〔身份证号1〕"}
另可加 --auto-pii：自动识别 18 位身份证号、11 位手机号、16–19 位银行卡号、统一社会信用代码，按出现顺序编号替换，并追加进映射表。

用法：
  python3 desensitize.py mask   <输入.md或目录> --map 映射.json --out <输出目录> [--auto-pii]
  python3 desensitize.py unmask <输入.md> --map 映射.json --out <输出文件>
说明：本脚本是规则替换，不能保证识别全部敏感信息；外发前人工抽查。专门的本机脱敏软件就绪后，以该软件为准。
"""
import argparse
import json
import re
from pathlib import Path

PII = [("身份证号", re.compile(r"(?<!\d)\d{17}[\dXx](?!\d)")),
       ("统一社会信用代码", re.compile(r"(?<![0-9A-Z])[0-9A-HJ-NPQRTUWXY]{2}\d{6}[0-9A-HJ-NPQRTUWXY]{10}(?![0-9A-Z])")),
       ("银行卡号", re.compile(r"(?<!\d)\d{16,19}(?!\d)")),
       ("手机号", re.compile(r"(?<!\d)1[3-9]\d{9}(?!\d)"))]


def mask_text(t, mapping, auto, counters):
    for k in sorted(mapping, key=len, reverse=True):
        t = t.replace(k, mapping[k])
    if auto:
        for label, rx in PII:
            for m in set(rx.findall(t)):
                if m not in mapping:
                    counters[label] = counters.get(label, 0) + 1
                    mapping[m] = f"〔{label}{counters[label]}〕"
                t = t.replace(m, mapping[m])
    return t


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("mode", choices=["mask", "unmask"])
    ap.add_argument("src")
    ap.add_argument("--map", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--auto-pii", action="store_true")
    a = ap.parse_args()
    mp = Path(a.map)
    mapping = json.loads(mp.read_text(encoding="utf-8")) if mp.exists() else {}
    src = Path(a.src)
    if a.mode == "unmask":
        t = src.read_text(encoding="utf-8")
        for k, v in sorted(mapping.items(), key=lambda kv: len(kv[1]), reverse=True):
            t = t.replace(v, k)
        Path(a.out).write_text(t, encoding="utf-8")
        print(json.dumps({"status": "ok", "out": a.out}, ensure_ascii=False))
        return
    files = [src] if src.is_file() else sorted(src.rglob("*.md"))
    out = Path(a.out)
    counters = {}
    for f in files:
        rel = f.name if src.is_file() else f.relative_to(src)
        target = out / rel
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(mask_text(f.read_text(encoding="utf-8"), mapping, a.auto_pii, counters), encoding="utf-8")
    mp.write_text(json.dumps(mapping, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({"status": "ok", "files": len(files), "mapping_entries": len(mapping), "auto_added": counters}, ensure_ascii=False))


if __name__ == "__main__":
    main()
