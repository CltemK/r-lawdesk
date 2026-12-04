#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""WORKLOG 归档：把较早的条目搬到 WORKLOG-archive-YYYY.md，主文件只留最近 N 条。

只搬不删；搬前生成 .bak 备份；不改条目内容与顺序。
用法：
  python worklog_archive.py --case <案件目录> [--keep 50] [--dry-run]
"""
import argparse
import datetime
import os
import re
import shutil
import sys

ENTRY = re.compile(r'^###\s+\[')


def split_log(text):
    """返回 (header, entries)。header = 第一个条目前的全部内容（含 ## 日志 标题）。"""
    lines = text.splitlines(keepends=True)
    idx = next((i for i, l in enumerate(lines) if ENTRY.match(l)), None)
    if idx is None:
        return text, []
    header = ''.join(lines[:idx])
    body = ''.join(lines[idx:])
    parts = []
    cur = []
    for line in body.splitlines(keepends=True):
        if ENTRY.match(line) and cur:
            parts.append(''.join(cur))
            cur = [line]
        else:
            cur.append(line)
    if cur:
        parts.append(''.join(cur))
    return header, parts


def entry_year(entry):
    m = re.search(r'\[(\d{4})-\d{2}-\d{2}', entry)
    return m.group(1) if m else str(datetime.date.today().year)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--case', required=True, help='案件目录（含 WORKLOG.md）')
    ap.add_argument('--keep', type=int, default=50, help='主文件保留的最近条目数，默认 50')
    ap.add_argument('--dry-run', action='store_true')
    args = ap.parse_args()

    path = os.path.join(args.case, 'WORKLOG.md')
    if not os.path.isfile(path):
        print(f'没有 {path}')
        return 1
    text = open(path, encoding='utf-8').read()
    header, entries = split_log(text)
    total = len(entries)
    if total <= args.keep:
        print(f'条目 {total} 条，未超过 {args.keep}，无需归档')
        return 0

    keep = entries[:args.keep]
    move = entries[args.keep:]
    year = entry_year(move[-1]) if move else str(datetime.date.today().year)
    archive = os.path.join(args.case, f'WORKLOG-archive-{year}.md')
    pointer = f'> 更早条目见 {os.path.basename(archive)}（{len(move)} 条，{year}）\n'

    print(f'{path}: 共 {total} 条，保留最近 {len(keep)} 条，归档 {len(move)} 条 → {os.path.basename(archive)}')
    if args.dry_run:
        print('dry-run：不改文件')
        return 0

    bak_path = f'{path}.bak'
    shutil.copy2(path, bak_path)

    old = ''
    if os.path.isfile(archive):
        old = open(archive, encoding='utf-8').read()
        if not old.endswith('\n'):
            old += '\n'
    with open(archive, 'w', encoding='utf-8') as f:
        f.write(old)
        f.write(f'\n<!-- 归档于 {datetime.date.today()}，自 WORKLOG.md 搬入 -->\n\n')
        for e in move:
            f.write(e)
            if not e.endswith('\n'):
                f.write('\n')

    # 主文件：header + 指针 + 保留条目（指针不重复插）
    header = re.sub(r'^> 更早条目见 .*\n', '', header, flags=re.M)
    with open(path, 'w', encoding='utf-8') as f:
        f.write(header.rstrip('\n') + '\n\n')
        f.write(pointer)
        f.write('\n')
        for e in keep:
            f.write(e)
            if not e.endswith('\n'):
                f.write('\n')

    print(f'完成：主文件 {len(keep)} 条，归档文件 {len(move)} 条；备份 {os.path.basename(bak_path)}')
    return 0


if __name__ == '__main__':
    sys.exit(main())
