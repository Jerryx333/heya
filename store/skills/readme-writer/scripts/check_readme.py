#!/usr/bin/env python3
"""Check a bilingual README pair: heading parity, language switch, local links and anchors, license mention, forbidden terms.

Usage:
  check_readme.py [REPO] [--en README.md] [--zh README.zh-CN.md] [--forbid TERM ...] [--forbid-file FILE] [--no-license]

Pass an empty string to --zh or --en when the repo has only one README.

Exit 0 when clean, 1 when any problem is found, 2 on bad usage.
"""
import argparse
import re
import sys
from pathlib import Path

FENCE = re.compile(r'^\s*(```|~~~)')
HEADING = re.compile(r'^(#{1,6})\s+(.*?)\s*#*\s*$')
LINK = re.compile(r'(?<!!)\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)')


def prose_lines(text):
    """Yield (lineno, line) outside fenced code blocks."""
    in_fence = False
    for no, line in enumerate(text.splitlines(), 1):
        if FENCE.match(line):
            in_fence = not in_fence
            continue
        if not in_fence:
            yield no, line


def slugify(title):
    title = re.sub(r'`([^`]*)`', r'\1', title)
    title = re.sub(r'\[([^\]]*)\]\([^)]*\)', r'\1', title)
    title = title.strip().lower()
    title = re.sub(r'[^\w\- ]', '', title)
    return title.replace(' ', '-')


def anchors(text):
    seen, out = {}, set()
    for _, line in prose_lines(text):
        m = HEADING.match(line)
        if not m:
            continue
        base = slugify(m.group(2))
        n = seen.get(base, 0)
        seen[base] = n + 1
        out.add(base if n == 0 else f'{base}-{n}')
    return out


def h2_count(text):
    return sum(1 for _, line in prose_lines(text) if re.match(r'^##\s', line))


def local_links(path, text):
    for no, line in prose_lines(text):
        for target in LINK.findall(line):
            if re.match(r'^[a-z][a-z0-9+.-]*:', target, re.I):
                continue
            yield no, target


def check_links(repo, path, text, problems, cache):
    linked = []
    for no, target in local_links(path, text):
        file_part, _, frag = target.partition('#')
        dest = path if not file_part else (path.parent / file_part).resolve()
        where = f'{path.relative_to(repo)}:{no}'
        if not dest.exists():
            problems.append(f'{where} 链接目标不存在：{target}')
            continue
        if file_part and dest.suffix.lower() == '.md':
            linked.append(dest)
        if frag and dest.suffix.lower() == '.md':
            if dest not in cache:
                cache[dest] = anchors(dest.read_text(encoding='utf-8'))
            if frag.lower() not in cache[dest]:
                problems.append(f'{where} 锚点不存在：{target}')
    return linked


LICENSES = [
    # (name, markers in LICENSE, names accepted in README)
    ('Apache-2.0', ('apache license', 'version 2.0'), ('apache-2.0', 'apache 2.0', 'apache license 2.0')),
    ('PolyForm Shield 1.0.0', ('polyform shield license 1.0.0',), ('polyform shield',)),
    ('MIT', ('permission is hereby granted, free of charge',), ('mit',)),
]


def check_license(repo, pair, texts, problems):
    lic = repo / 'LICENSE'
    if not lic.exists():
        problems.append('缺少 LICENSE 文件（不打算开源也要在 README 写明）')
        return
    body = lic.read_text(encoding='utf-8', errors='replace')
    low = body.lower()
    kind = next((k for k in LICENSES if all(m in low for m in k[1])), None)
    if not kind:
        return
    name, _, aliases = kind
    if name.startswith('PolyForm') and not body.lstrip().startswith('Required Notice:'):
        problems.append('LICENSE 第一行缺少 Required Notice: Copyright (c) <年份> <版权人>')
    for p in pair:
        t = texts[p].lower()
        if not any(re.search(r'(?<![\w-])' + re.escape(a) + r'(?![\w-])', t) for a in aliases):
            problems.append(f'{p.name} 没有提到 LICENSE 里的许可证 {name}')


def main():
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument('repo', nargs='?', default='.')
    ap.add_argument('--en', default='README.md', help='英文 README（默认 README.md；传空串表示没有英文版）')
    ap.add_argument('--zh', default='README.zh-CN.md', help='中文 README（默认 README.zh-CN.md；传空串表示没有中文版）')
    ap.add_argument('--forbid', action='append', default=[], help='公开文档里不许出现的词，可重复')
    ap.add_argument('--no-license', action='store_true', help='跳过许可证检查')
    ap.add_argument('--forbid-file', help='每行一个禁用词的文件，# 开头为注释')
    args = ap.parse_args()

    repo = Path(args.repo).resolve()
    zh = repo / args.zh if args.zh else None
    en = repo / args.en if args.en else None
    if not zh and not en:
        print('--zh 和 --en 不能同时为空', file=sys.stderr)
        return 2
    terms = list(args.forbid)
    if args.forbid_file:
        for line in Path(args.forbid_file).read_text(encoding='utf-8').splitlines():
            line = line.strip()
            if line and not line.startswith('#'):
                terms.append(line)

    problems = []
    pair = [p for p in (zh, en) if p]
    for p in pair:
        if not p.exists():
            problems.append(f'缺少文件：{p.relative_to(repo)}')
    if problems:
        print('\n'.join(problems))
        return 1

    texts = {p: p.read_text(encoding='utf-8') for p in pair}

    if zh and en:
        counts = [h2_count(texts[zh]), h2_count(texts[en])]
        if counts[0] == 0 or counts[0] != counts[1]:
            problems.append(f'中英二级标题数量不同或为空：{zh.name}={counts[0]} {en.name}={counts[1]}')
        for me, other in ((zh, en), (en, zh)):
            head = '\n'.join(texts[me].splitlines()[:6])
            if f']({other.name})' not in head:
                problems.append(f'{me.name} 前 6 行缺少指向 {other.name} 的语言切换链接')

    if not args.no_license:
        check_license(repo, pair, texts, problems)

    cache, docs = {}, []
    for p in pair:
        docs += check_links(repo, p, texts[p], problems, cache)
    for d in sorted(set(docs) - set(pair)):
        if repo in d.parents:
            check_links(repo, d, d.read_text(encoding='utf-8'), problems, cache)

    scanned = set(pair) | {d for d in docs if repo in d.parents}
    for p in sorted(scanned):
        for no, line in enumerate(p.read_text(encoding='utf-8').splitlines(), 1):
            for t in terms:
                if t.lower() in line.lower():
                    problems.append(f'{p.relative_to(repo)}:{no} 出现禁用词「{t}」')

    if problems:
        print('\n'.join(problems))
        print(f'共 {len(problems)} 个问题')
        return 1
    print(f'通过：检查了 {len(scanned)} 个文件' + (f'，禁用词 {len(terms)} 个' if terms else ''))
    return 0


if __name__ == '__main__':
    sys.exit(main())
