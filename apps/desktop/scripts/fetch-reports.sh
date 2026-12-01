#!/bin/bash
# Brings the crash reports and feedback Heya for friends sent (decided
#) from the relays that take them, Oracle and the cn node (heya-relay
# docs/deploy.md「崩溃报告和反馈」), to this Mac, and lists the ones not listed before: when, which kind, which
# Heya on which system, and what tells most (feedback's words, the crash's
# first panic, fatal error or exception).
#
#   apps/desktop/scripts/fetch-reports.sh          # the new ones
#   apps/desktop/scripts/fetch-reports.sh --all    # all of them again
#
# HEYA_REPORTS_HOST (SSH hosts separated by spaces;
# empty for a directory here) and HEYA_REPORTS_DIR (default
# /var/lib/heya-relay/reports) say where they are. The relay runs as its own
# user, but its reports are ubuntu's group's to read (heya-relay
# deploy/reports-read-root.sh), so no sudo: a node not set up so fails.
# A host that cannot be reached is said and skipped: the rest are still
# listed, and the script ends with 1.
# HEYA_REPORTS_OUT (default ~/Library/Caches/heya-build/reports) where they go,
# a directory of this user's alone. Nothing is deleted on either side.
set -euo pipefail
umask 077

all=false
case ${1:-} in
--all) all=true ;;
"") ;;
*) echo "用法：$0 [--all]" >&2; exit 2 ;;
esac
hosts=${HEYA_REPORTS_HOST:?Set HEYA_REPORTS_HOST}
remote=${HEYA_REPORTS_DIR:-/var/lib/heya-relay/reports}
out=${HEYA_REPORTS_OUT:-$HOME/Library/Caches/heya-build/reports}
mkdir -p "$out"
chmod 700 "$out"

# Only the reports: their names are the relay's, as writeNew makes them
# (the time and a random tag, so two relays' reports share the directory).
failed=0
fetch() { # <source> [rsync options]
  local from=$1; shift
  rsync -rt -p --chmod=u=rw,go= "$@" --include='*.json' --exclude='*' "$from" "$out/" || { echo "没拉到：$from" >&2; failed=1; }
}
if [ -z "$hosts" ]; then
  fetch "$remote/"
else
  for host in $hosts; do
    fetch "$host:$remote/"
  done
fi
chmod 700 "$out" # rsync -p gives it the remote directory's mode

seen="$out/.listed"
touch "$seen"
$all && : >"$seen"
# The reports are what friends' Macs sent: read as data, by a script of ours.
/usr/bin/python3 -I - "$out" "$seen" <<'PY'
import json, os, re, sys
out, seen_path = sys.argv[1], sys.argv[2]
seen = set(open(seen_path).read().split())
names = sorted(n for n in os.listdir(out) if re.fullmatch(r"\d{8}-\d{6}-(crash|feedback)-[0-9a-f]{8}\.json", n) and n not in seen)
tell = re.compile(r"^(panic: .*|fatal error: .*|SIG[A-Z]+: .*|unexpected signal.*)$", re.M)
def clean(s, n=160):
    s = "".join(ch if ch.isprintable() else " " for ch in s).strip()
    return s if len(s) <= n else s[: n - 1] + "…"
for name in names:
    try:
        with open(os.path.join(out, name), encoding="utf-8", errors="replace") as f:
            r = json.load(f)
    except (OSError, ValueError):
        print(f"{name}: 读不出来")
        continue
    if not isinstance(r, dict):
        continue
    when = f"{name[:4]}-{name[4:6]}-{name[6:8]} {name[9:11]}:{name[11:13]} UTC"
    print(f"{when}  {r.get('kind')}  {clean(str(r.get('app', '')), 60)}  {clean(str(r.get('os', '')), 40)}  {clean(str(r.get('model', '')), 20)}")
    if r.get("kind") == "feedback":
        print("    " + clean(str(r.get("message", "")), 400))
    for f in r.get("files") or []:
        if not isinstance(f, dict):
            continue
        text = str(f.get("text", ""))
        m = tell.search(text)
        if not m and str(f.get("name", "")).endswith(".ips"):
            m = re.search(r'"type"\s*:\s*"(EXC_[A-Z_]+)"', text)
        print(f"    {clean(str(f.get('name', '')), 60)}: {clean(m.group(0)) if m else '（看文件）'}")
    print(f"    {os.path.join(out, name)}")
with open(seen_path, "a") as f:
    for name in names:
        f.write(name + "\n")
if not names:
    print("没有新的报告")
PY
exit $failed
