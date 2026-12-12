# -*- coding: utf-8 -*-
"""台账目录生成器：从归档卷 docs/fork-deltas-archive.md 生成 docs/fork-deltas.md 里
<!-- ledger:index:start --> 与 <!-- ledger:index:end --> 之间的目录表。

归档卷结构（手写的只有归档卷，目录不要手改）：
    ## ▌分区名
    ### ▌D<n> · 主题标题           ← 主题条目，编号取该主题第一段的编号
    **D<n>（日期，侧）：标题** …    ← 条目里的一段；也认 `### D<n> · …` 与 `## D<n>（…）：…`
每一段都必须以编号标题开头，否则报错。

用法：
    py -3.11 tools/ledger_index.py          # 重新生成目录表
    py -3.11 tools/ledger_index.py --check  # 只校验：结构不合法，或目录与归档卷对不上 → 退出码 1
"""
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ARC = os.path.join(ROOT, 'docs', 'fork-deltas-archive.md')
IDX = os.path.join(ROOT, 'docs', 'fork-deltas.md')
START, END = '<!-- ledger:index:start -->', '<!-- ledger:index:end -->'

AREA = re.compile(r'^## ▌(.+)$')
TOPIC = re.compile(r'^### ▌D(\d+) · (.+)$')
ENTRY = re.compile(r'^(?:### D(\d+) · |## D(\d+)（|\*\*D(\d+)(?![0-9]))')
DATE = re.compile(r'\d{4}-\d{2}-\d{2}')


def load(p):
    raw = open(p, 'rb').read().decode('utf-8')
    nl = '\r\n' if '\r\n' in raw else '\n'
    return raw.split(nl), nl


def parse(lines):
    """→ [(分区名, [[主题编号, 主题标题, [段编号], [日期]], …]), …]；结构不对直接抛 ValueError。"""
    areas, area, topic, need_heading, owner = [], None, None, False, {}
    for n, line in enumerate(lines, 1):
        if not line.strip():
            continue
        if line.strip() == '---':
            need_heading = True
            continue
        m = AREA.match(line)
        if m:
            area, topic, need_heading = (m.group(1), []), None, True
            areas.append(area)
            continue
        m = TOPIC.match(line)
        if m:
            if area is None:
                raise ValueError('第 %d 行：主题条目出现在第一个分区之前' % n)
            topic = [int(m.group(1)), m.group(2).strip(), [], []]
            area[1].append(topic)
            need_heading = True
            continue
        m = ENTRY.match(line)
        if m:
            if topic is None:
                raise ValueError('第 %d 行：一段改动不在任何主题条目里' % n)
            num = int(next(g for g in m.groups() if g))
            if owner.setdefault(num, topic[0]) != topic[0]:
                raise ValueError('第 %d 行：D%d 同时出现在主题 D%d 和 D%d 里' % (n, num, owner[num], topic[0]))
            topic[2].append(num)
            d = DATE.search(line)
            if d:
                topic[3].append(d.group(0))
            need_heading = False
            continue
        if need_heading and area is not None:
            raise ValueError('第 %d 行：分隔线 / 主题标题之后必须是一段的编号标题，实际是「%s」' % (n, line[:40]))
    for area in areas:
        for topic in area[1]:
            if topic[0] not in topic[2]:
                raise ValueError('主题 D%d 的编号不在它自己的段里' % topic[0])
    return areas


def span(dates):
    ds = sorted(set(dates))
    if not ds:
        return '—'
    lo, hi = ds[0], ds[-1]
    if lo == hi:
        return lo[5:]
    return '%s ~ %s' % (lo[5:], hi[5:] if hi[:4] == lo[:4] else hi)


def nums(values):
    """[27, 42, 45, 51, 52] → 'D27、D42、D45、D51–D52'"""
    s, out, i = sorted(set(values)), [], 0
    while i < len(s):
        j = i
        while j + 1 < len(s) and s[j + 1] == s[j] + 1:
            j += 1
        if j - i >= 2:
            out.append('D%d–%d' % (s[i], s[j]))
        else:
            out += ['D%d' % x for x in s[i:j + 1]]
        i = j + 1
    return '、'.join(out)


def render(areas):
    out, n_topics, n_entries, all_nums = [], 0, 0, set()
    for name, topics in areas:
        out += ['### ' + name, '', '| 编号 | 日期 | 主题 | 包含的编号 | 段数 |', '|---|---|---|---|---|']
        for key, title, ns, ds in topics:
            out.append('| D%d | %s | %s | %s | %d |' % (key, span(ds), title.replace('|', '\\|'), nums(ns), len(ns)))
            n_topics += 1
            n_entries += len(ns)
            all_nums.update(ns)
        out.append('')
    out.append('共 **%d 条**主题、%d 段改动、%d 个编号。' % (n_topics, n_entries, len(all_nums)))
    return out


def main():
    sys.stdout.reconfigure(errors='replace')
    areas = parse(load(ARC)[0])
    block = render(areas)
    idx, nl = load(IDX)
    if START not in idx or END not in idx:
        sys.exit('fork-deltas.md 里找不到 %s / %s 标记' % (START, END))
    s, e = idx.index(START), idx.index(END)
    if idx[s + 1:e] == block:
        print('目录与归档卷一致：%s' % block[-1])
        return 0
    if '--check' in sys.argv:
        print('目录与归档卷不一致：先跑 py -3.11 tools/ledger_index.py 重新生成')
        return 1
    idx[s + 1:e] = block
    open(IDX, 'w', encoding='utf-8', newline='').write(nl.join(idx))
    print('目录已重新生成：%s' % block[-1])
    return 0


if __name__ == '__main__':
    sys.exit(main())
