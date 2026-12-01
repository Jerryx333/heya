#!/bin/bash
# Purpose: re-sign and reinstall the heya iOS app before the free 7-day provisioning profile expires.
# Run: LaunchAgent every 30 min (scripts/install-autoresign.sh); manual: autoresign.sh [--force] [--dry-run]
# Dependencies: Xcode signed in to the Apple ID, xcodegen, python3, devicectl; phone on the Mac's LAN or USB.
# Config: ~/.config/heya/ios.env (KEY=VALUE, read not executed; template: scripts/ios.env.example):
#   HEYA_IOS_TEAM_ID, HEYA_IOS_DEVICES (space-separated devicectl identifiers), HEYA_IOS_BUNDLE_PREFIX
#   (the app is <prefix>.app), optional HEYA_IOS_APP_DIR (build this checkout, e.g. a dedicated worktree).
# Private values (team, devices, bundle prefix) live only in that file, never in the repository.
set -uo pipefail

CONFIG="${HEYA_IOS_CONFIG:-$HOME/.config/heya/ios.env}"
if [ -f "$CONFIG" ]; then
  legacy_team= legacy_devices= legacy_bundle=
  while IFS= read -r line || [ -n "$line" ]; do
    [[ "$line" =~ ^[[:space:]]*(HEYA_IOS_[A-Z_]+|PAL_IOS_TEAM_ID|PAL_IOS_DEVICES|PAL_IOS_BUNDLE_PREFIX)=(.*)$ ]] || continue
    key="${BASH_REMATCH[1]}"; value="${BASH_REMATCH[2]}"
    if [[ "$value" =~ ^\"(.*)\"$ || "$value" =~ ^\'(.*)\'$ ]]; then value="${BASH_REMATCH[1]}"; fi
    case "$key" in
      PAL_IOS_TEAM_ID) legacy_team="$value" ;;
      PAL_IOS_DEVICES) legacy_devices="$value" ;;
      PAL_IOS_BUNDLE_PREFIX) legacy_bundle="$value" ;;
      *) [ -n "${!key+x}" ] || printf -v "$key" '%s' "$value" ;;
    esac
  done < "$CONFIG"
  HEYA_IOS_TEAM_ID="${HEYA_IOS_TEAM_ID-$legacy_team}"
  HEYA_IOS_DEVICES="${HEYA_IOS_DEVICES-$legacy_devices}"
  HEYA_IOS_BUNDLE_PREFIX="${HEYA_IOS_BUNDLE_PREFIX-$legacy_bundle}"
fi

SCRIPT_ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd -P)
APP_DIR="${HEYA_IOS_APP_DIR:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)}"
TEAM_ID="${HEYA_IOS_TEAM_ID:-}"
DEVICES="${HEYA_IOS_DEVICES:-}"
BUNDLE_PREFIX="${HEYA_IOS_BUNDLE_PREFIX:-}"
STATE="${HEYA_IOS_STATE:-$HOME/.local/state/heya/ios-autoresign}"
LOG="$STATE/autoresign.log"
RELEASES="${HEYA_RELEASES_ROOT:-$HOME/code/ai/heya-releases}"
release_mode=0
# Release mode follows heya-ios-main, which only ios-target turns into a link: a live script that already runs from a
# release keeps renewing from the old worktree until the first deploy has moved the phone build over.
if [ -L "${HEYA_IOS_LINK:-$HOME/code/ai/heya-ios-main}" ]; then release_mode=1; fi
BUILD="$APP_DIR/build/device"
if (( release_mode )); then BUILD="$STATE/device"; fi
APP="$BUILD/Build/Products/Debug-iphoneos/Heya.app"
RENEW_BELOW_HOURS="${HEYA_IOS_RENEW_BELOW_HOURS:-48}"
NOTIFY_BELOW_HOURS="${HEYA_IOS_NOTIFY_BELOW_HOURS:-12}"
NOTIFY_EVERY_SECS=21600
TARGET_SKIP_NOTIFY_AFTER=3
export PATH="${PATH:+$PATH:}/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"

FORCE=0; DRY_RUN=0
for arg in "$@"; do
  case "$arg" in
    --force) FORCE=1 ;;
    --dry-run) DRY_RUN=1 ;;
    *) printf 'unknown argument: %s\n' "$arg" >&2; exit 2 ;;
  esac
done
if [ -z "$TEAM_ID" ] || [ -z "$DEVICES" ] || [ -z "$BUNDLE_PREFIX" ]; then
  printf 'HEYA_IOS_TEAM_ID, HEYA_IOS_DEVICES and HEYA_IOS_BUNDLE_PREFIX are required (config: %s)\n' "$CONFIG" >&2; exit 2
fi
if ! [[ "$BUNDLE_PREFIX" =~ ^[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$ ]]; then
  printf 'HEYA_IOS_BUNDLE_PREFIX must look like com.example.heya\n' >&2; exit 2
fi
# The app, its share extension and its widget; each has its own 7-day profile.
BUNDLES=("$BUNDLE_PREFIX.app" "$BUNDLE_PREFIX.app.share" "$BUNDLE_PREFIX.app.widget")

mkdir -p "$STATE" && chmod 700 "$STATE" || exit 1
log() { printf '%s %s\n' "$(date '+%F %T')" "$*" >> "$LOG"; }
if [ -f "$LOG" ] && [ "$(wc -c < "$LOG")" -gt 2097152 ]; then
  tail -c 1048576 "$LOG" > "$LOG.tmp" && mv "$LOG.tmp" "$LOG"
fi

if ! mkdir "$STATE/lock.d" 2>/dev/null; then
  if [ -n "$(find "$STATE/lock.d" -maxdepth 0 -mmin +60 2>/dev/null)" ]; then
    rmdir "$STATE/lock.d" 2>/dev/null && mkdir "$STATE/lock.d" 2>/dev/null || exit 0
  else
    exit 0
  fi
fi

PP_DIR="$HOME/Library/Developer/Xcode/UserData/Provisioning Profiles"
BAK="$STATE/profiles-bak"
moved=(); restore_needed=0
restore_profiles() {
  local m failed=0
  for m in ${moved[@]+"${moved[@]}"}; do
    [ -f "$BAK/$m" ] && { mv -f "$BAK/$m" "$PP_DIR/$m" || failed=1; }
  done
  (( failed == 0 )) && restore_needed=0
  return "$failed"
}
cleanup() {
  local rc=$?
  if (( restore_needed )); then restore_profiles || rc=1; fi
  rmdir "$STATE/lock.d" 2>/dev/null || true
  return "$rc"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

notify() {
  local now last=0 stamp="$STATE/${2:-last_notify}"
  (( DRY_RUN )) && { log "would notify: $1"; return 0; }
  now=$(date +%s)
  [ ! -f "$stamp" ] || read -r last < "$stamp"
  [[ "$last" =~ ^[0-9]+$ ]] || last=0
  (( now - last < NOTIFY_EVERY_SECS )) && return 0
  printf '%s\n' "$now" > "$stamp"
  osascript - "$1" >/dev/null 2>&1 <<'APPLESCRIPT'
on run argv
  display notification (item 1 of argv) with title "Heya 签名"
end run
APPLESCRIPT
}

profile_expiry() {
  [ -f "$1" ] || { echo 0; return; }
  security cms -D -i "$1" 2>/dev/null | python3 -I -c '
import datetime, plistlib, sys
try:
    d = plistlib.loads(sys.stdin.buffer.read())["ExpirationDate"]
    if d.tzinfo is None: d = d.replace(tzinfo=datetime.timezone.utc)
    print(int(d.timestamp()))
except Exception: print(0)' 2>/dev/null || echo 0
}

# The app's profile or its extensions', whichever runs out first (0 when either is missing).
bundle_expiry() {
  local min a f
  min=$(profile_expiry "$1/embedded.mobileprovision")
  for f in "$1"/PlugIns/*.appex/embedded.mobileprovision; do
    [ -f "$f" ] || continue
    a=$(profile_expiry "$f"); (( a < min )) && min=$a
  done
  echo "$min"
}

# Device identifiers stay out of the log: it names each phone by a short hash.
key_for() { printf '%s' "$1" | shasum -a 256 | cut -c1-16; }
# One line per phone for `heya deploy status`: <epoch>|<outcome>|<target this run worked towards>.
# Outcomes: offline, tools (Xcode's devicectl missing), signing (keychain, certificate or profile), build,
# install, installed.
record_result() {
  local f
  (( DRY_RUN )) && return 0
  f="$STATE/result-$(key_for "$1")"
  printf '%s|%s|%s\n' "$(date +%s)" "$2" "$wanted" > "$f.tmp" && mv "$f.tmp" "$f" ||
    log "error: could not record result for $(key_for "$1")"
}
installed_expiry() {
  local f v=0
  f="$STATE/installed-$(key_for "$1")"
  [ ! -f "$f" ] || read -r v < "$f"
  [[ "$v" =~ ^[0-9]+$ ]] && echo "$v" || echo 0
}

target=""
if [ -e "$STATE/target" ]; then
  if ! read -r target < "$STATE/target" || ! [[ "$target" =~ ^[0-9a-f]{40}$ ]]; then
    log "target skipped: invalid"; target=""
  fi
fi
wanted=$target
# "<epoch> <target this run read>": bin/deploy-host shows a target no run has read yet as not yet run.
(( DRY_RUN )) || { printf '%s %s\n' "$(date +%s)" "$wanted" > "$STATE/last-run.tmp" && mv "$STATE/last-run.tmp" "$STATE/last-run"; } ||
  log "error: could not record last run"
now=$(date +%s); due=(); soonest=""
for d in $DEVICES; do
  exp=$(installed_expiry "$d"); left=$(( exp > 0 ? exp - now : 0 ))
  installed=$(cat "$STATE/installed-commit-$(key_for "$d")" 2>/dev/null) || installed=""
  if (( FORCE || left < RENEW_BELOW_HOURS * 3600 )) || [[ -n "$target" && "$target" != "$installed" ]]; then
    due+=("$d")
    if [ -z "$soonest" ] || (( left < soonest )); then soonest=$left; fi
  fi
done
(( ${#due[@]} )) || exit 0
left_h=$(( soonest / 3600 ))
log "renewing for ${#due[@]} device(s), soonest ${left_h}h left (force=$FORCE dry-run=$DRY_RUN)"

# Without devicectl every phone would look unreachable; say what is actually wrong.
if ! xcrun --find devicectl >/dev/null 2>&1; then
  for d in "${due[@]}"; do record_result "$d" tools; done
  log "error: xcrun cannot find devicectl (Xcode missing or command line tools selected)"
  exit 1
fi
reachable=()
for d in "${due[@]}"; do
  key=$(key_for "$d")
  offline="$STATE/offline-since-$key"
  if xcrun devicectl device info lockState --device "$d" --timeout 20 >/dev/null 2>&1; then
    reachable+=("$d")
    if (( ! DRY_RUN )); then
      rm -f "$offline" || log "error: could not clear offline state for $key"
    fi
  else
    if (( ! DRY_RUN )) && [ ! -s "$offline" ]; then
      printf '%s\n' "$now" > "$offline" || log "error: could not record offline state for $key"
    fi
    log "skip $key: device not reachable (not on the Mac's Wi-Fi and not plugged in)"
    record_result "$d" offline
  fi
done
if (( ${#reachable[@]} == 0 )); then
  (( soonest < NOTIFY_BELOW_HOURS * 3600 )) && notify "签名约 ${left_h} 小时后到期：请让手机连上和 Mac 同一个 Wi-Fi"
  exit 0
fi

if (( DRY_RUN )); then
  log "would move profiles for ${BUNDLES[*]}, run xcodegen + xcodebuild, install on ${#reachable[@]} device(s)"
  exit 0
fi

skip_target() {
  local prior="" count=0
  if [ -f "$STATE/target-skips" ]; then
    read -r prior count < "$STATE/target-skips" || count=0
  fi
  if [ "$prior" != "$target" ] || ! [[ "$count" =~ ^[0-9]{1,4}$ ]]; then count=0; fi
  if (( count < TARGET_SKIP_NOTIFY_AFTER )); then count=$((count + 1)); fi
  printf '%s %s\n' "$target" "$count" > "$STATE/target-skips"
  if (( count >= TARGET_SKIP_NOTIFY_AFTER )); then
    notify "Heya 目标版本 ${target:0:7} 已连续跳过至少 ${TARGET_SKIP_NOTIFY_AFTER} 次，请检查换版日志" last_target_notify
  fi
  log "target skipped: $1"
  printf '%s|%s\n' "$target" "$1" > "$STATE/target-status.tmp" &&
    mv "$STATE/target-status.tmp" "$STATE/target-status" || log "error: could not record target status"
  return 1
}
switch_legacy_target() {
  local repo changes git_dir
  repo=$(git -C "$APP_DIR" rev-parse --show-toplevel) &&
    repo=$(cd "$repo" && pwd -P) &&
    [ "${repo##*/}" = heya-ios-main ] &&
    [ "$(cd "$APP_DIR" && pwd -P)" = "$repo/apps/ios" ] ||
    { skip_target location; return 1; }
  changes=$(git -C "$repo" status --porcelain --untracked-files=normal) &&
    git_dir=$(git -C "$repo" rev-parse --absolute-git-dir) ||
    { skip_target status; return 1; }
  if [ -n "$changes" ] || [ -e "$git_dir/index.lock" ] || [ -e "$git_dir/MERGE_HEAD" ] ||
    [ -d "$git_dir/rebase-merge" ] || [ -d "$git_dir/rebase-apply" ]; then
    skip_target dirty; return 1
  fi
  [ "$(git -C "$repo" rev-parse HEAD)" = "$target" ] && return 0
  git -C "$repo" fetch -q origin || { skip_target fetch; return 1; }
  git -C "$repo" checkout -q --detach "$target" &&
    [ "$(git -C "$repo" rev-parse HEAD)" = "$target" ] ||
    { skip_target checkout; return 1; }
}
prepare_release_build() (
  local candidate="$1" build_number="$2"
  local dst="$STATE/build/$candidate" temp
  local releases="$RELEASES" live="${HEYA_LIVE:-$HOME/code/ai/heya-live}"
  local HEYA_NODE=/opt/homebrew/bin/node
  . "$SCRIPT_ROOT/bin/deploy-release" || return 1
  fail() { return 1; }
  [[ "$build_number" =~ ^[0-9]+$ ]] || return 1
  release_lock || return 1
  release_metadata quick "$releases/$candidate" "$candidate" "$live" >/dev/null || return 1
  if [ ! -f "$dst/.build-number" ]; then
    temp=$(mktemp -d "$STATE/build/.copy.XXXXXX") || return 1
    trap 'release_flags nouchg "$temp"; chmod -R u+w "$temp"; rm -rf "$temp"' EXIT
    local sounds=apps/desktop/internal/features/english/sounds
    mkdir -p "$temp/apps" "$temp/$sounds" &&
      cp -cR "$releases/$candidate/apps/ios" "$temp/apps/ios" &&
      cp -cR "$releases/$candidate/$sounds/keys" "$temp/$sounds/keys" &&
      release_flags nouchg "$temp" && chmod -R u+w "$temp" || return 1
    local config="$APP_DIR/Config/Local.xcconfig"
    if [ ! -f "$config" ]; then
      config="${HEYA_IOS_LINK:-$HOME/code/ai/heya-ios-main}.legacy/apps/ios/Config/Local.xcconfig"
    fi
    if [ -f "$config" ]; then cp "$config" "$temp/apps/ios/Config/Local.xcconfig" || return 1; fi
    printf '%s\n' "$build_number" > "$temp/.build-number" &&
      mv "$temp" "$dst" || return 1
    trap - EXIT
  fi
)
use_build() {
  APP_DIR="$STATE/build/$1/apps/ios"
  built_commit="$1"
  build_number=$(cat "$STATE/build/$1/.build-number") || return 1
  [[ "$build_number" =~ ^[0-9]+$ ]] && [ -d "$APP_DIR" ]
}
switch_target() {
  if (( ! release_mode )); then switch_legacy_target; return; fi
  mkdir -p "$STATE/build" || return 1
  local number recorded
  # target-version is the one record pairing the commit with its build number (written last by ios-target, by rename).
  if ! read -r recorded number < "$STATE/target-version" 2>/dev/null || [ "$recorded" != "$target" ]; then
    skip_target release-missing; return 1
  fi
  if ! prepare_release_build "$target" "$number"; then skip_target release-missing; return 1; fi
  use_build "$target" || return 1
  printf '%s\n' "$target" > "$STATE/build/current.tmp" &&
    mv "$STATE/build/current.tmp" "$STATE/build/current" || return 1
  # Keep the current checkout and the most recent other checkout.
  local seen=0 dir
  while IFS= read -r dir; do
    [[ "${dir##*/}" =~ ^[a-f0-9]{40}$ ]] || continue
    [ "$dir" != "$STATE/build/$target" ] || continue
    if (( seen == 0 )); then seen=1; else rm -rf "$dir" || return 1; fi
  done < <(ls -td "$STATE/build/"*/ 2>/dev/null | sed 's:/$::')
}
built_commit='' build_number=''
if [ -n "$target" ] && switch_target; then
  rm -f "$STATE/target-status" "$STATE/target-skips" "$STATE/last_target_notify"
elif [ -n "$target" ]; then
  target=""
  # Renew from the existing checkout only for devices which already needed renewal.
  renewal=(); soonest=""
  for d in "${reachable[@]}"; do
    exp=$(installed_expiry "$d"); left=$(( exp > 0 ? exp - now : 0 ))
    if (( FORCE || left < RENEW_BELOW_HOURS * 3600 )); then
      renewal+=("$d")
      if [ -z "$soonest" ] || (( left < soonest )); then soonest=$left; fi
    fi
  done
  if (( ${#renewal[@]} == 0 )); then
    log "目标版本换版待处理，可访问的手机当前无需续签"
    exit 0
  fi
  reachable=("${renewal[@]}")
  left_h=$(( soonest / 3600 ))
fi
if (( release_mode )); then
  if [ -z "$target" ]; then
    prior=$(cat "$STATE/build/current" 2>/dev/null) || prior=''
    if ! [[ "$prior" =~ ^[a-f0-9]{40}$ ]] || ! use_build "$prior"; then
      log "no prepared release to renew"; exit 1
    fi
  fi
else
  built_commit=$(git -C "$APP_DIR" rev-parse HEAD 2>/dev/null) || built_commit=""
  # A dirty checkout cannot attest to the contents of HEAD.
  if [ -z "$target" ]; then
    changes=$(git -C "$APP_DIR" status --porcelain --untracked-files=normal) || changes=unknown
    [ -z "$changes" ] || built_commit=""
  fi
fi

# Xcode reuses a cached profile until it expires; moving the old one aside makes it issue a fresh 7-day one.
mkdir -p "$BAK" || exit 1
restore_needed=1
for f in "$PP_DIR"/*.mobileprovision; do
  [ -f "$f" ] || continue
  appid=$(security cms -D -i "$f" 2>/dev/null | plutil -extract Entitlements.application-identifier raw -o - - 2>/dev/null) || appid=""
  for b in "${BUNDLES[@]}"; do
    if [ "$appid" = "$TEAM_ID.$b" ]; then
      m=$(basename "$f")
      if [ -e "$BAK/$m" ] || ! mv "$f" "$BAK/$m"; then
        log "error: could not back up old profile"; notify "Heya 重签失败：旧描述文件备份失败"; exit 1
      fi
      moved+=("$m")
    fi
  done
done
log "moved ${#moved[@]} old profile(s)"

old=$(bundle_expiry "$APP")
# Name the reachable phones as destinations, as Xcode does when you press Run, so a phone the team has not
# seen yet is registered before the profile is issued.
destinations=()
for d in "${reachable[@]}"; do destinations+=(-destination "id=$d"); done
RUN_LOG="$STATE/build-run.log"
version_args=()
if (( release_mode )); then
  export HEYA_BUILD_COMMIT="$built_commit"
  version_args+=("CURRENT_PROJECT_VERSION=$build_number" "HEYA_BUILD_COMMIT=$built_commit")
fi
(
  cd "$APP_DIR" && xcodegen generate -q &&
  xcodebuild -project Heya.xcodeproj -scheme Heya -sdk iphoneos -configuration Debug \
    "${destinations[@]}" -derivedDataPath "$BUILD" "DEVELOPMENT_TEAM=$TEAM_ID" \
    "HEYA_BUNDLE_ID_PREFIX=$BUNDLE_PREFIX" ${version_args[@]+"${version_args[@]}"} \
    -allowProvisioningUpdates -allowProvisioningDeviceRegistration build
) </dev/null > "$RUN_LOG" 2>&1
rc=$?; new=$(bundle_expiry "$APP")
cat "$RUN_LOG" >> "$LOG"
if (( ! release_mode )) && [ -n "$target" ] && [ "$(git -C "$APP_DIR" rev-parse HEAD 2>/dev/null)" != "$target" ]; then
  log "error: iOS checkout changed during build"; rc=1
fi
if (( rc != 0 || new <= now || (old > 0 && new < old) )); then
  restore_profiles || true
  # Over ssh the login keychain is out of reach (errSecInternalComponent); only the GUI session's job can sign.
  # A build that succeeded without a fresh profile is a signing problem too (Xcode did not issue one).
  kind=build
  if (( rc == 0 )) || grep -Eq 'errSec[A-Za-z]+|Command CodeSign failed|error: (No profiles for|No Account for Team|No signing certificate|Signing for |Provisioning profile|There are no accounts registered|.*requires a provisioning profile|.*doesn.t include signing certificate)' "$RUN_LOG"; then
    kind=signing
  fi
  for d in "${reachable[@]}"; do record_result "$d" "$kind"; done
  log "build failed ($kind) rc=$rc or profile not renewed"
  (( soonest < NOTIFY_BELOW_HOURS * 3600 )) && notify "Heya 重签失败，约 ${left_h} 小时后到期，日志：$LOG"
  exit 1
fi
restore_needed=0
for m in ${moved[@]+"${moved[@]}"}; do rm -f "$BAK/$m"; done

failed=0
for d in "${reachable[@]}"; do
  if xcrun devicectl device install app --device "$d" "$APP" </dev/null >> "$LOG" 2>&1; then
    printf '%s\n' "$new" > "$STATE/installed-$(key_for "$d")"
    f="$STATE/installed-commit-$(key_for "$d")"
    if [ -n "$built_commit" ]; then
      printf '%s\n' "$built_commit" > "$f.tmp" && mv "$f.tmp" "$f" || exit 1
    else
      rm -f "$f" || exit 1
    fi
    record_result "$d" installed
    log "installed on $(key_for "$d") commit ${built_commit:0:7}, profile expires $(date -r "$new" '+%F %T %Z')"
  else
    failed=1; record_result "$d" install; log "error: install failed on $(key_for "$d") (phone locked?)"
  fi
done
if (( failed )); then
  notify "Heya 已重签，但有手机安装失败（可能锁屏），日志：$LOG"; exit 1
fi
rm -f "$STATE/last_notify"
exit 0
