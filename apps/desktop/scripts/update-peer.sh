#!/bin/bash
# Put a Heya.app built on this Mac onto another Mac that runs Heya, and check
# it came up: the owner often reads Heya on the other Mac while the task that
# changed it ran here, and a swap done only here left him on the old build
# (: "换新版默认两台一起换").
#
#   apps/desktop/scripts/update-peer.sh <host> <Heya.app> <commit>
#
# The other Mac does not build: its saved signing certificate was revoked
#. The bundle is copied next to the App first, then the running one is
# quit (killed if it hangs on), the old bundle set aside and the new one moved
# in, and only then opened: copying over the bundle in use let an old process
# start against the new signature and lose its pairing.
# Done means heya.log on that Mac shows msg=start with <commit> from a pid
# still alive and the connection back 在线; otherwise the old bundle returns.
#
# Exit 0 swapped, 2 the host is unreachable or has no Heya (nothing touched),
# 1 the swap failed (the old one is back if it could be).
set -euo pipefail
. "$(dirname "$0")/update-lock.sh"
heya_queue "$0" "$@"

host=$1 built=$2 commit=$3
say() { printf '==> [%s] %s\n' "$host" "$*"; }
[ -d "$built" ] || { say "没有要推的包 ${built}"; exit 1; }

ssh_() { ssh -o ConnectTimeout=8 -o BatchMode=yes "$host" "$@"; }
if ! app=$(ssh_ 'a=${HEYA_APP:-$HOME/Applications/Heya.app}; [ -d "$a" ] && echo "$a"' 2>/dev/null) || [ -z "$app" ]; then
  say "连不上或没装 Heya，没换"
  exit 2
fi
if [ "$(ssh_ hostname)" = "$(hostname)" ]; then
  say "就是本机，跳过"
  exit 2
fi

staged="$(dirname "$app")/.Heya-new-$$.app"
say "拷新包到 ${staged}"
rsync -a --delete -e "ssh -o ConnectTimeout=8 -o BatchMode=yes" "$built/" "$host:$staged/" || {
  ssh_ "rm -rf $(printf %q "$staged")" || true
  say "拷包失败，正在用的没动"
  exit 1
}

# shellcheck disable=SC2016
# ssh joins its arguments into one remote command line: quote each one.
ssh_ "bash -s -- $(printf '%q ' "$app" "$staged" "$commit")" <<'REMOTE'
set -uo pipefail
app=$1 staged=$2 commit=$3
bundle_id=ai.heya.mac
log="$HOME/Library/Application Support/Heya/heya.log"
lsregister=/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister
say() { printf '==> [%s] %s\n' "$(hostname -s)" "$*"; }
pids() { pgrep -f "$app/Contents/MacOS/" || true; }
open_app() { env -u HEYA_UPDATE_LOCKED -u HC_SCOPE -u HC_TERMINAL_ID -u HC_TERMINAL_SOCKET -u HC_SESSION open "$app"; }
stop_all() {
  osascript -e "tell application id \"$bundle_id\" to quit" >/dev/null 2>&1 || true
  for _ in $(seq 1 20); do [ -z "$(pids)" ] && return 0; sleep 0.5; done
  pkill -f "$app/Contents/MacOS/" || true
  for _ in $(seq 1 10); do [ -z "$(pids)" ] && return 0; sleep 0.5; done
  return 1
}
# Waits for a start line of $commit logged at or after $1 (a local time,
# compared as text with heya.log's timestamps, so a log rotated meanwhile is
# fine) from a pid (the build line carries a 7-character hash; git may give
# more) that stays alive until 在线 shows after it.
started() {
  local since="time=$1" line pid
  for _ in $(seq 1 40); do
    line=$(awk -v s="$since" -v c="(${commit:0:7}" '$1 >= s && /msg=start/ && index($0, c) { l = $0 } END { print l }' "$log" 2>/dev/null)
    pid=${line##*pid=}
    if [ -n "$line" ] && kill -0 "$pid" 2>/dev/null; then
      for _ in $(seq 1 30); do
        kill -0 "$pid" 2>/dev/null || break
        if awk -v p="pid=$pid" 'index($0, p) && /msg=start/ { f = 1; next } f && /msg=connection state=在线/ { ok = 1 } END { exit !ok }' "$log" 2>/dev/null &&
          kill -0 "$pid" 2>/dev/null; then
          echo "$pid"
          return 0
        fi
        sleep 1
      done
      say "新版（pid ${pid}）没能稳定连上线" >&2
      return 1
    fi
    sleep 0.5
  done
  return 1
}
now() { date +%Y-%m-%dT%H:%M:%S; }
# Gatekeeper took an App at this path for malware and its prompt is still up,
# unanswered: until it is, every build not opened here before stops before its
# first instruction and logs nothing. Only asked once the swap failed:
# reading a day of the log takes about a minute.
prompt_pending() {
  /usr/bin/log show --last 1d --style compact --predicate 'process == "syspolicyd" AND (eventMessage CONTAINS "Prompt shown" OR eventMessage CONTAINS "error presenting prompt")' 2>/dev/null |
    tail -n 1 | grep -q 'Prompt shown'
}

was_running=false
[ -n "$(pids)" ] && was_running=true
if ! stop_all; then
  rm -rf "$staged"
  say "Heya 退不掉，没有替换"
  exit 1
fi
backup="$(dirname "$app")/.Heya-old-$$.app"
mv "$app" "$backup" && mv "$staged" "$app" || { say "换包失败"; [ -d "$backup" ] && [ ! -d "$app" ] && mv "$backup" "$app"; rm -rf "$staged"; exit 1; }
"$lsregister" -u "$backup" >/dev/null 2>&1 || true
"$lsregister" -f "$app" >/dev/null 2>&1 || true

since=$(now)
open_app
pid=$(started "$since") || {
  # Something may have brought the old build back mid-swap: once more.
  stop_all && since=$(now) && open_app && pid=$(started "$since")
} || {
  # Never swap bundles under a live process: that is what lost pairing.
  if ! stop_all; then
    say "新版没能起来，进程又退不掉，先不换回；旧版留在 ${backup}"
    exit 1
  fi
  say "新版没能起来并连上线，换回旧版"
  prompt_pending && say "这台电脑上有系统的「恶意软件」提示框没人回应，新程序都被它挡在启动前：在这台点掉它（或 killall -9 CoreServicesUIAgent）再换（见 docs/troubleshooting.md）"
  "$lsregister" -u "$app" >/dev/null 2>&1 || true
  if rm -rf "$app" && mv "$backup" "$app"; then
    $was_running && open_app
  else
    say "换回失败，旧版在 ${backup}"
  fi
  exit 1
}
"$lsregister" -u "$backup" >/dev/null 2>&1 || true
rm -rf "$backup"
for stale in "$(dirname "$app")/.Heya-old-"*.app "$(dirname "$app")/.Heya-new-"*.app "$app".*; do
  [ -e "$stale" ] || continue
  "$lsregister" -u "$stale" >/dev/null 2>&1 || true
  rm -rf "$stale"
done
say "完成：Heya 已换成 ${commit}，pid ${pid} 在线"
REMOTE
