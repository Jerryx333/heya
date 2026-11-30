#!/bin/bash
# Purpose: install (or remove with --remove) the LaunchAgent that runs autoresign.sh every 30 minutes.
# Run: apps/ios/scripts/install-autoresign.sh [--label PREFIX] [--app-dir DIR] [--print | --remove]
#   The label is <PREFIX>.ios-autoresign; PREFIX comes from --label, else HEYA_IOS_LABEL_PREFIX in the config,
#   else the generic "local.heya". The job runs the autoresign.sh next to this file; --app-dir pins the checkout
#   it builds (HEYA_IOS_APP_DIR in the job's environment). --print writes the plist to stdout and touches nothing:
#   bin/deploy-host uses it to point the job at the live checkout's script on every deploy.
#   Loading goes through bin/launchd-safe when it is there, so a reinstall never leaves the job unregistered.
# Dependencies: macOS launchd; ~/.config/heya/ios.env already filled in (see autoresign.sh, ios.env.example).
set -euo pipefail

CONFIG="${HEYA_IOS_CONFIG:-$HOME/.config/heya/ios.env}"
PREFIX=""
REMOVE=0
PRINT=0
APP_DIR=""
while [ $# -gt 0 ]; do
  case "$1" in
    --label)
      [ $# -ge 2 ] || { echo "--label needs a value" >&2; exit 2; }
      PREFIX="$2"; shift 2 ;;
    --app-dir)
      [ $# -ge 2 ] || { echo "--app-dir needs a value" >&2; exit 2; }
      APP_DIR="$2"; shift 2 ;;
    --remove) REMOVE=1; shift ;;
    --print) PRINT=1; shift ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
done
# Same reading as autoresign.sh (environment wins), so both agree on the label and the state directory.
if [ -f "$CONFIG" ]; then
  while IFS= read -r line || [ -n "$line" ]; do
    [[ "$line" =~ ^[[:space:]]*(HEYA_IOS_LABEL_PREFIX|HEYA_IOS_STATE)=(.*)$ ]] || continue
    key="${BASH_REMATCH[1]}"; value="${BASH_REMATCH[2]}"
    if [[ "$value" =~ ^\"(.*)\"$ || "$value" =~ ^\'(.*)\'$ ]]; then value="${BASH_REMATCH[1]}"; fi
    [ -n "${!key+x}" ] || printf -v "$key" '%s' "$value"
  done < "$CONFIG"
fi
PREFIX="${PREFIX:-${HEYA_IOS_LABEL_PREFIX:-local.heya}}"
if ! [[ "$PREFIX" =~ ^[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*$ ]]; then
  echo "label prefix must be reverse-DNS style, e.g. local.heya" >&2; exit 2
fi
LABEL="$PREFIX.ios-autoresign"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SCRIPT="$HERE/autoresign.sh"
SAFE="$HERE/../../../bin/launchd-safe"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
STATE="${HEYA_IOS_STATE:-$HOME/.local/state/heya/ios-autoresign}"
xml() { local v=${1//&/&amp;}; v=${v//</&lt;}; printf '%s' "${v//>/&gt;}"; }

# The job gets the config and state paths this install used, so a custom HEYA_IOS_CONFIG / HEYA_IOS_STATE
# given at install time is also what the job reads, not only what the installer read.
render() {
  local env="  <key>EnvironmentVariables</key><dict>"
  [ -z "$APP_DIR" ] || env+="<key>HEYA_IOS_APP_DIR</key><string>$(xml "$APP_DIR")</string>"
  env+="<key>HEYA_IOS_CONFIG</key><string>$(xml "$CONFIG")</string><key>HEYA_IOS_STATE</key><string>$(xml "$STATE")</string></dict>"$'\n'
  printf '%s\n' '<?xml version="1.0" encoding="UTF-8"?>' \
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">' \
    '<plist version="1.0">' '<dict>'
  printf '  <key>Label</key><string>%s</string>\n' "$LABEL"
  printf '  <key>ProgramArguments</key><array><string>/bin/bash</string><string>%s</string></array>\n' "$(xml "$SCRIPT")"
  printf '%s' "$env"
  printf '%s\n' '  <key>StartInterval</key><integer>1800</integer>' '  <key>RunAtLoad</key><true/>'
  printf '  <key>StandardOutPath</key><string>%s/launchd.out</string>\n' "$(xml "$STATE")"
  printf '  <key>StandardErrorPath</key><string>%s/launchd.err</string>\n' "$(xml "$STATE")"
  printf '%s\n' '</dict>' '</plist>'
}
if (( PRINT )); then render; exit 0; fi

if (( REMOVE )); then
  if [ -x "$SAFE" ]; then "$SAFE" unload "$LABEL"; else launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true; fi
  rm -f "$PLIST"; echo "removed $LABEL"; exit 0
fi

if [ ! -f "$CONFIG" ]; then
  echo "missing $CONFIG (copy $HERE/ios.env.example and fill it in)" >&2; exit 2
fi
mkdir -p "$STATE" "$(dirname "$PLIST")" && chmod 700 "$STATE"
if [ -x "$SAFE" ]; then
  NEW="$PLIST.new.$$"
  render > "$NEW"
  if launchctl print "gui/$(id -u)/$LABEL" >/dev/null 2>&1; then
    "$SAFE" reload "$LABEL" "$PLIST" "$NEW" >/dev/null || { rm -f "$NEW"; exit 1; }
  else
    PREV=""
    if [ -f "$PLIST" ]; then PREV="$PLIST.prev.$$"; cp -p "$PLIST" "$PREV"; fi
    mv -f "$NEW" "$PLIST"
    result=$("$SAFE" ensure "$LABEL" "$PLIST") || true
    case $result in
      started|running) [ -z "$PREV" ] || rm -f "$PREV" ;;
      *)
        # Put the old plist back (or none), so the next login does not load what failed here.
        if [ -n "$PREV" ]; then mv -f "$PREV" "$PLIST"; else rm -f "$PLIST"; fi
        echo "$LABEL not loaded: ${result:-failed} (run this from the Mac's GUI session; a disabled job needs launchctl enable)" >&2; exit 1 ;;
    esac
  fi
else
  launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
  render > "$PLIST"
  launchctl bootstrap "gui/$(id -u)" "$PLIST"
fi
echo "installed $LABEL -> $SCRIPT"
