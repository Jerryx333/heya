#!/bin/bash
# Rebuild the Heya Mac App from a commit and swap it for the one in use:
# build in a clean detached worktree, quit the running App, set the old
# bundle aside, put the new one in place and open it, then delete the old
# one and any copy left before (no copies ever kept, owner 2026-10-29).
# Pairing survives (the
# keychain entry follows the identifier). If the new App does not start,
# the old one comes back.
#
# The App is signed with one fixed certificate, not ad hoc: the keychain
# knows an ad-hoc build by its hash, so every rebuild asked for the
# keychain password again; a fixed certificate keeps its "Always Allow".
# HEYA_SIGN names the identity; otherwise the one saved in
# ~/.config/heya/signing-identity, or, the first time, the first valid
# "Apple Development" identity, which is saved there.
#
#   apps/desktop/scripts/update-local.sh [<ref>]    # default: main
#
# HEYA_REPO (default ~/code/ai/heya) and HEYA_APP (default ~/Applications/Heya.app)
# override paths.
#
# The same build then goes to every other Mac in HEYA_PEERS (default the other Mac:
# example-mac-b or example-mac-a; empty for none) through update-peer.sh: the owner often looks at
# Heya on the other Mac. The last line says which Macs got it; a peer
# that was reachable but failed makes the exit status 3.
set -euo pipefail
. "$(dirname "$0")/update-lock.sh"
heya_queue "$0" "$@"

ref=${1:-main}
repo=${HEYA_REPO:-$HOME/code/ai/heya}
app=${HEYA_APP:-$HOME/Applications/Heya.app}
bundle_id=ai.heya.mac
export PATH=/opt/homebrew/bin:$PATH
# In an agent session, put aiw's build gate back in front so the build waits its turn
# for a machine-wide build slot (~/code/ai/aiw/shims).
if [ -n "${AIW_SHIMS-}" ] && [ -d "$AIW_SHIMS" ]; then export PATH="$AIW_SHIMS:$PATH"; fi
unset GOROOT

say() { printf '==> %s\n' "$*"; }
# Deleting here may only move a bundle to a trash folder (heya's rm does), and
# LaunchServices keeps every copy it has seen registered under the same
# identifier: notifications then showed an old copy's icon. Unregister
# a bundle before it goes, and register the one put in place.
lsregister=/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister
unregister() { "$lsregister" -u "$1" >/dev/null 2>&1 || true; }

sign_file=${HEYA_SIGN_FILE:-$HOME/.config/heya/signing-identity}
identity=${HEYA_SIGN:-}
if [ -z "$identity" ] && [ -s "$sign_file" ]; then
  identity=$(head -n 1 "$sign_file")
  # A saved certificate that was revoked or removed is replaced by a valid
  # one, saved in its place: falling back to ad hoc would ask every time.
  if ! security find-identity -v -p codesigning | grep -v CSSMERR | grep -q "$identity"; then
    say "记下的签名证书（${identity}）已不能用，换一张"
    identity=
  fi
fi
if [ -z "$identity" ]; then
  identity=$(security find-identity -v -p codesigning | grep -v CSSMERR | grep '"Apple Development' | head -n 1 | awk '{print $2}')
  if [ -n "$identity" ]; then
    mkdir -p "$(dirname "$sign_file")"
    printf '%s\n' "$identity" >"$sign_file"
    say "签名证书记在 ${sign_file}，以后固定用它"
  fi
fi
if [ -z "$identity" ] || ! security find-identity -v -p codesigning | grep -v CSSMERR | grep -q "$identity"; then
  say "找不到可用的签名证书（${identity:-无}），改用临时签名：钥匙串每次都会问"
  identity=-
fi
running() { pgrep -f "$app/Contents/MacOS/" >/dev/null; }
# `open` hands the App this shell's environment, and hc ends everything that
# carries a terminal's HC_SCOPE when the terminal is killed: run from a task,
# closing that task quit Heya (SIGHUP, then SIGTERM). Open it unscoped.
open_app() { env -u HEYA_UPDATE_LOCKED -u HC_SCOPE -u HC_TERMINAL_ID -u HC_TERMINAL_SOCKET -u HC_SESSION open "$app"; }

git -C "$repo" fetch -q origin 2>/dev/null || true
commit=$(git -C "$repo" rev-parse "$ref^{commit}")
if [ "$ref" = main ] && remote=$(git -C "$repo" rev-parse origin/main 2>/dev/null) && [ "$remote" != "$commit" ]; then
  say "注意：本地 main 是 ${commit}，origin/main 是 ${remote}；按本地 main 打包"
fi

work=$(mktemp -d "${TMPDIR:-/tmp}/heya-build.XXXXXX")
cleanup() {
  git -C "$repo" worktree remove --force "$work/src" >/dev/null 2>&1 || true
  rm -rf "$work"
}
trap cleanup EXIT

say "从 ${ref}（${commit}）打包"
git -C "$repo" worktree add -q --detach "$work/src" "$commit"
(cd "$work/src/apps/desktop" && nice -n 10 go tool mygo build -skip-dmg -sign "$identity" >"$work/build.log" 2>&1) || {
  tail -n 20 "$work/build.log"
  say "打包失败，正在用的 App 没动"
  exit 1
}
built="$work/src/apps/desktop/build/darwin-arm64/Heya.app"
[ -d "${built}" ] || { say "没找到打包结果 ${built}"; exit 1; }
# The keychain can still list a certificate Apple has revoked; macOS then
# calls the App malware on opening and moves it to the Trash (on
# example-mac-b). Ask Gatekeeper, which checks online, before swapping.
if spctl -a -vv "$built" 2>&1 | grep -q CERT_REVOKED; then
  say "签名证书已被吊销，打出来的包会被当恶意软件扔进废纸篓；正在用的 App 没动（在另一台电脑上跑这个脚本）"
  exit 1
fi

was_running=false
if running; then
  was_running=true
  say "退出正在运行的 Heya"
  osascript -e "tell application id \"$bundle_id\" to quit" >/dev/null 2>&1 || true
  for _ in $(seq 1 20); do running || break; sleep 0.5; done
  if running; then
    say "Heya 10 秒内没退出（可能有弹窗在等你），没有替换"
    exit 1
  fi
fi

backup=""
if [ -d "$app" ]; then
  backup="$(dirname "$app")/.Heya-old-$$.app"
  rm -rf "$backup"
  mv "$app" "$backup"
fi
mkdir -p "$(dirname "$app")"
ditto "$built" "$app"

say "打开新版"
# open fails outright when launchd will not spawn it (a revoked certificate the
# check above missed): under set -e that skipped the swap back and left no App.
open_app || true
for _ in $(seq 1 20); do running && break; sleep 0.5; done
if ! running; then
  say "新版没能启动，换回旧版"
  unregister "$app"
  rm -rf "$app"
  if [ -n "$backup" ]; then
    mv "$backup" "$app"
    if $was_running; then open_app || true; fi
  fi
  exit 1
fi

if [ -n "$backup" ]; then
  unregister "$backup"
  rm -rf "$backup"
fi
unregister "$built"
"$lsregister" -f "$app" >/dev/null 2>&1 || true
# No copy of the App is ever kept (owner 2026-10-29「副本永远都不要留」):
# also clear what earlier runs or hand swaps left, the bundle aside from an
# interrupted run, copies named like Heya.app.old / Heya.app.prev, and the
# backups directory the script once kept.
name=$(basename "$app")
for stale in "$(dirname "$app")/.${name%.app}-old-"*.app "$app".* "$HOME/.local/state/heya-app-backups"; do
  [ -e "$stale" ] || continue
  say "删掉旧副本 ${stale}"
  unregister "$stale"
  rm -rf "$stale"
done
say "完成：Heya 已换成 ${commit}"

done_on=$(hostname -s) missed=() failed=false
# The other Mac's ssh name depends on which Mac this is: example-mac-a reaches the
# owner's own Mac as example-mac-b, the owner's Mac reaches it as example-mac-a.
case $(hostname -s) in ExampleMacBook-Pro) default_peers=example-mac-b ;; *) default_peers=example-mac-a ;; esac
for peer in ${HEYA_PEERS-$default_peers}; do
  rc=0
  bash "$(dirname "$0")/update-peer.sh" "$peer" "$app" "$commit" || rc=$?
  case $rc in
    0) done_on="${done_on}、${peer}" ;;
    2) missed+=("${peer}（连不上或没装）") ;;
    *) missed+=("${peer}（换失败）"); failed=true ;;
  esac
done
say "已换成 ${commit} 的：${done_on}"
[ ${#missed[@]} -eq 0 ] || say "没换上的：${missed[*]}"
$failed && exit 3
exit 0
