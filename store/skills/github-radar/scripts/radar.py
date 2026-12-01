#!/usr/bin/env python3
"""Rank public GitHub Trending repositories with an explanation for every score."""

import argparse
import html
import json
from pathlib import Path
import re
import urllib.request

DEFAULT_CONFIG = Path(__file__).resolve().parents[1] / "config.example.json"
ROW = re.compile(r'<article\b[^>]*class="[^"]*\bBox-row\b[^"]*"[^>]*>(.*?)</article>', re.S)
REPO = re.compile(r'<h2\b[^>]*>\s*<a\b[^>]*href="/([\w.-]+/[\w.-]+)"', re.S)


def parse_trending(page, period):
    rows = []
    label = {"today": "today", "week": "this week"}[period]
    for article in ROW.findall(page):
        repo = REPO.search(article)
        if not repo:
            continue
        desc = re.search(r'<p class="col-9[^"]*"[^>]*>(.*?)</p>', article, re.S)
        stars = re.search(rf"([\d,]+) stars?\s+{label}\b", article)
        row = {
            "repo": repo[1],
            "description": html.unescape(re.sub(r"<[^>]*>", "", desc[1])).strip() if desc else "",
            period: int(stars[1].replace(",", "")) if stars else 0,
        }
        rows.append(row)
    return rows


def fetch_period(period, since):
    url = f"https://github.com/trending?since={since}"
    request = urllib.request.Request(
        url, headers={"User-Agent": "Heya-GitHub-Radar/1", "Accept-Language": "en"}
    )
    with urllib.request.urlopen(request, timeout=20) as response:
        page = response.read().decode("utf-8", errors="replace")
    rows = parse_trending(page, period)
    if not rows:
        raise ValueError(f"GitHub Trending ({since}) returned no recognizable repositories")
    return rows


def merge_rows(rows):
    merged = {}
    for row in rows:
        repo = row["repo"]
        if not re.fullmatch(r"[\w.-]+/[\w.-]+", repo):
            raise ValueError(f"Invalid repository name: {repo!r}")
        description = row.get("description", "")
        if not isinstance(description, str):
            raise ValueError("Repository descriptions must be strings")
        current = merged.setdefault(repo.casefold(), {"repo": repo, "description": "", "today": 0, "week": 0})
        current["description"] = current["description"] or description
        for period in ("today", "week"):
            count = row.get(period, 0)
            if type(count) is not int or count < 0:
                raise ValueError(f"{period} stars must be a non-negative integer")
            current[period] = max(current[period], count)
    return merged.values()


def tier_points(count, tiers):
    eligible = [(threshold, points) for threshold, points in tiers if count >= threshold]
    return max(eligible, default=(0, 0))[1]


def score(row, config):
    parts = []
    for period in ("today", "week"):
        count = row[period]
        parts.append((tier_points(count, config["heat"][period]), f"{period} {count} stars"))
    name = re.sub(r"[-_/.]", " ", row["repo"])
    text = f'{name} {row["description"]}'
    matches = []
    for rule in config["topics"]:
        hits = [
            word for word in rule["keywords"]
            if re.search(rf"(?<!\w){re.escape(word)}(?!\w)", text, re.IGNORECASE)
        ]
        if hits:
            matches.append((rule["points"], f'{rule["label"]} (matched {", ".join(hits)})'))
    positives = sorted((item for item in matches if item[0] > 0), reverse=True)
    penalties = [item for item in matches if item[0] < 0]
    for i, (points, reason) in enumerate(positives):
        if i > 0:
            parts.append((points // 5, f"{reason[:-1]}; secondary topic, 1/5 of {points})"))
        else:
            parts.append((points, reason))
    parts.extend(penalties)
    if not positives and not penalties:
        parts.append((0, "no topic matches"))
    return {
        "repo": row["repo"],
        "score": sum(points for points, _ in parts),
        "reasons": [f"{reason}: {points:+d}" for points, reason in parts],
    }


def read_json(path):
    return json.loads(path.read_text(encoding="utf-8"))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--config", type=Path, default=DEFAULT_CONFIG)
    parser.add_argument("--offline", type=Path, metavar="FIXTURE")
    args = parser.parse_args()
    try:
        config = read_json(args.config)
        if args.offline:
            rows = read_json(args.offline)["candidates"]
        else:
            rows = fetch_period("today", "daily") + fetch_period("week", "weekly")
        ranked = sorted(
            (score(row, config) for row in merge_rows(rows)),
            key=lambda row: (-row["score"], row["repo"].casefold()),
        )
    except (OSError, ValueError, TypeError, KeyError) as exc:
        parser.exit(1, f"radar: {exc}\n")
    for rank, row in enumerate(ranked, 1):
        print(f'{rank:>2}. {row["repo"]}  {row["score"]:+d}  {"; ".join(row["reasons"])}')


if __name__ == "__main__":
    main()
