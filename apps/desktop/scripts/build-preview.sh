#!/bin/bash
# Build Heya 预览 from a commit and install it beside Heya (# 2026-11-21「打开新的 app 给我看效果，不要把原本的弄坏」).
#
# The preview is the same code under its own name and identifier
# (ai.heya.mac.preview), so macOS keeps it apart from Heya, and the App, seeing
# that identifier (internal/flavor), keeps its own keychain service,
# ~/.config/heya-preview, ~/Library/Application Support/Heya 预览, takes no global
# shortcut and shows Settings read-only where a change would reach heya.
#
# Heya itself is never quit, replaced or written to: only "Heya 预览.app" is.
#
#   apps/desktop/scripts/build-preview.sh [<ref>]    # default: HEAD of this checkout
#
# HEYA_REPO (default: this checkout) and HEYA_PREVIEW_APP (default
# ~/Applications/Heya 预览.app) override paths. HEYA_PREVIEW_OPEN=0 installs
# without opening it.
set -euo pipefail

here=$(cd "$(dirname "$0")/../../.." && pwd)
ref=${1:-HEAD}
repo=${HEYA_REPO:-$here}
app=${HEYA_PREVIEW_APP:-$HOME/Applications/Heya 预览.app}
bundle_id=ai.heya.mac.preview
export PATH=/opt/homebrew/bin:$PATH
if [ -n "${AIW_SHIMS-}" ] && [ -d "$AIW_SHIMS" ]; then export PATH="$AIW_SHIMS:$PATH"; fi
unset GOROOT

say() { printf '==> %s\n' "$*"; }
case "$app" in
  *"/Heya.app" | *"/Heya.app/") say "不能装到 Heya.app 上"; exit 1 ;;
esac
lsregister=/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister

# The same certificate as Heya's (read, never written: the file is Heya's).
identity=${HEYA_SIGN:-}
if [ -z "$identity" ] && [ -s "$HOME/.config/heya/signing-identity" ]; then
  identity=$(head -n 1 "$HOME/.config/heya/signing-identity")
fi
if [ -z "$identity" ] || ! security find-identity -v -p codesigning | grep -v CSSMERR | grep -q "$identity"; then
  identity=$(security find-identity -v -p codesigning | grep -v CSSMERR | grep '"Apple Development' | head -n 1 | awk '{print $2}')
fi
[ -n "$identity" ] || identity=-

commit=$(git -C "$repo" rev-parse --short "$ref^{commit}")
work=$(mktemp -d "${TMPDIR:-/tmp}/heya-preview.XXXXXX")
cleanup() {
  git -C "$repo" worktree remove --force "$work/src" >/dev/null 2>&1 || true
  rm -rf "$work"
}
trap cleanup EXIT

say "从 ${ref}（${commit}）打包 Heya 预览"
git -C "$repo" worktree add -q --detach "$work/src" "$commit"
src="$work/src/apps/desktop"
# Its own name, identifier and link scheme; no self-update (Heya for friends' feed).
python3 -I - "$src/mygo.json" <<'EOF'
import json, sys
path = sys.argv[1]
c = json.load(open(path, encoding="utf-8"))
c["name"] = "Heya 预览"
c["slug"] = "heya-preview"
c["identifier"] = "ai.heya.mac.preview"
c["urlSchemes"] = ["heya-preview"]
c.pop("updates", None)
json.dump(c, open(path, "w", encoding="utf-8"), ensure_ascii=False, indent=2)
EOF
(cd "$src" && nice -n 10 go tool mygo build -skip-dmg -sign "$identity" >"$work/build.log" 2>&1) || {
  tail -n 20 "$work/build.log"
  say "打包失败，什么都没动"
  exit 1
}
built=$(find "$src/build" -maxdepth 2 -name '*.app' -type d | head -n 1)
[ -n "$built" ] && [ -d "$built" ] || { say "没找到打包结果"; exit 1; }
got=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$built/Contents/Info.plist")
[ "$got" = "$bundle_id" ] || { say "打出来的 bundle id 是 ${got}，不是 ${bundle_id}，没装"; exit 1; }

# Quit only the preview, by its own identifier.
running() { pgrep -f "$app/Contents/MacOS/" >/dev/null; }
if running; then
  say "退出正在运行的 Heya 预览"
  osascript -e "tell application id \"$bundle_id\" to quit" >/dev/null 2>&1 || true
  for _ in $(seq 1 20); do running || break; sleep 0.5; done
  running && { say "Heya 预览 10 秒内没退出，没有替换"; exit 1; }
fi
if [ -d "$app" ]; then
  "$lsregister" -u "$app" >/dev/null 2>&1 || true
  rm -rf "$app"
fi
mkdir -p "$(dirname "$app")"
ditto "$built" "$app"
"$lsregister" -f "$app" >/dev/null 2>&1 || true
say "装好：${app}（$(du -sh "$app" | cut -f1)，${commit}）"
if [ "${HEYA_PREVIEW_OPEN:-1}" != 0 ]; then
  env -u HC_SCOPE -u HC_TERMINAL_ID -u HC_TERMINAL_SOCKET -u HC_SESSION open "$app"
fi
