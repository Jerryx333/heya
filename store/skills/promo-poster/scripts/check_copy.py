#!/usr/bin/env python3
"""宣传物料文字体检：禁用词 + 每个数字都要有出处。海报、视频字幕、演讲稿、网站文字都能用。

用法：
  check_copy.py 文字1.txt [海报.pdf 字幕.srt 页面.html ...] --sources 数字出处.txt
                [--ban-file 额外禁用词.txt] [--allow 词1,词2] [--no-default-ban]

输入：.txt/.srt/.md 直接读；.html 去标签；.pdf 用 pdftotext 抽字（需 poppler）。
数字出处.txt：每行一个数字，格式自由，但行首必须是那个数字原样（含小数、负号、×、%），后面写含义和出处，例如
  12.5%     转化率     官网报告第 3 节（虚构例）
  42 秒     平均取件时间  试运行记录第 2 页（虚构例）
检查：
  1. 默认禁用词（可增删）：占位/TODO/lorem、
     绝对化用语（100%、彻底、杜绝、零污染、绝对、全面、第一、唯一、最先进）、本机路径和邮箱。
  2. 文字中出现的每个数字（1 位以内的序号和年份除外）都必须能在出处表里找到。
  3. 出处表把模拟值写成「42 模拟……」，每个使用位置的同一行须注明「模拟数据」「示意数字」等。
有问题退出码 1。数字找不到时：要么补出处，要么换成能查到的数，不许凭印象写。
"""
import argparse, os, re, subprocess, sys

DEFAULT_BAN = ["占位", "待定", "TODO", "TBD", "lorem",
               "100%", "百分百", "彻底", "杜绝", "零污染", "绝对", "全面解决", "第一", "唯一", "最先进", "国际领先"]
PATTERNS = [(r"/U[s]ers/|/home/|C:\\\\Users", "本机路径"), (r"[\w.+-]+@[\w-]+\.[\w.]+", "邮箱")]
NUM = re.compile(r"[-−–]?\d+(?:[.,]\d+)*(?:\s*[×x%‰])?")

SIMULATED_SOURCE = re.compile(r"(?:模拟|示意|演示数据|测试数据|simulated|illustrative|mock data|demo data)", re.I)
VISIBLE_LABEL = re.compile(r"(?:模拟数据|示意(?:数字|数据)|演示数据|测试数据|simulated data|illustrative (?:numbers|data)|mock data|demo data)", re.I)

def read(path):
    ext = os.path.splitext(path)[1].lower()
    if ext == ".pdf":
        return subprocess.run(["pdftotext", "-layout", path, "-"], capture_output=True, text=True, check=True).stdout
    txt = open(path, encoding="utf-8", errors="ignore").read()
    if ext in (".html", ".htm"):
        txt = re.sub(r"<(script|style)[\s\S]*?</\1>", " ", txt, flags=re.I)
        txt = re.sub(r"<[^>]+>", " ", txt)
    if ext == ".srt":
        txt = re.sub(r"^\d+\s*$|^\d\d:\d\d:\d\d[,.]\d+ --> .*$", " ", txt, flags=re.M)
    return txt


def norm(n):
    return n.replace("−", "-").replace("–", "-").replace(",", "").replace(" ", "").replace("x", "×")


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("files", nargs="+")
    ap.add_argument("--sources", help="数字出处表")
    ap.add_argument("--ban-file")
    ap.add_argument("--allow", default="", help="逗号分隔，从禁用词里放行")
    ap.add_argument("--no-default-ban", action="store_true")
    ap.add_argument("--min-digits", type=int, default=2, help="少于这么多位且无小数的整数视为序号，不查出处")
    a = ap.parse_args()

    ban = [] if a.no_default_ban else list(DEFAULT_BAN)
    if a.ban_file:
        ban += [l.strip() for l in open(a.ban_file, encoding="utf-8") if l.strip() and not l.startswith("#")]
    allow = {x.strip() for x in a.allow.split(",") if x.strip()}
    ban = [b for b in ban if b not in allow]

    known, simulated = set(), set()
    if a.sources:
        for l in open(a.sources, encoding="utf-8"):
            entry = l.strip()
            m = NUM.match(entry)
            if m:
                n = norm(m.group())
                forms = {n, n.lstrip("-").rstrip("×%‰")}
                known.update(forms)
                if SIMULATED_SOURCE.search(entry[m.end():]):
                    simulated.update(forms)

    bad = 0
    for f in a.files:
        txt = read(f)
        print(f"== {f}")
        for b in ban:
            for m in re.finditer(re.escape(b), txt, flags=re.I):
                bad += 1
                print(f"  ! 禁用词「{b}」：…{txt[max(0, m.start() - 12):m.end() + 12].strip()}…".replace("\n", " "))
        for pat, name in PATTERNS:
            for m in re.finditer(pat, txt):
                bad += 1
                print(f"  ! {name}：{m.group()}")
        if a.sources:
            seen = set()
            for line in txt.splitlines():
                for m in NUM.finditer(line):
                    n = norm(m.group())
                    core = n.lstrip("-").rstrip("×%‰")
                    if (n in simulated or core in simulated) and not VISIBLE_LABEL.search(line):
                        bad += 1
                        print(f"  ! 模拟数字缺少同一行标注：{m.group()}")
                    if "." not in core and len(core) < a.min_digits:
                        continue
                    if re.fullmatch(r"(19|20)\d\d", core) or n in seen:
                        continue
                    seen.add(n)
                    if n not in known and core not in known:
                        bad += 1
                        excerpt = line[max(0, m.start() - 10):m.end() + 10].strip()
                        print(f"  ! 数字无出处：{m.group()}  …{excerpt}…")
    print(f"结论：{'通过' if not bad else f'{bad} 处问题'}")
    sys.exit(1 if bad else 0)


if __name__ == "__main__":
    main()
