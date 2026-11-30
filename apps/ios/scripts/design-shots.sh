#!/bin/bash
set -euo pipefail
# Only HeyaDesign is touched. Build configuration is public and simulator-only.
cd "$(dirname "$0")/.."
out="${1:-.design-shots}"
mkdir -p "$out"
out="$(cd "$out" && pwd)"
derived="${TMPDIR:-/tmp}/heya-design-build"
nice -n 10 xcodegen generate
sim="$(nice -n 10 xcrun simctl list devices available | sed -nE 's/^[[:space:]]*HeyaDesign \(([A-F0-9-]+)\).*/\1/p' | head -1)"
if [ -z "$sim" ]; then
    sim="$(nice -n 10 xcrun simctl create HeyaDesign com.apple.CoreSimulator.SimDeviceType.iPhone-17-Pro)"
fi
state="$(nice -n 10 xcrun simctl list devices | sed -n "/$sim/p")"
if [[ "$state" != *Booted* ]]; then nice -n 10 xcrun simctl boot "$sim"; fi
nice -n 10 xcrun simctl bootstatus "$sim" -b
nice -n 10 xcodebuild build -scheme Heya -configuration Debug -destination "platform=iOS Simulator,id=$sim" -derivedDataPath "$derived" HEYA_BUNDLE_ID_PREFIX=com.example.heya CODE_SIGNING_ALLOWED=NO -quiet
nice -n 10 xcrun simctl install "$sim" "$derived/Build/Products/Debug-iphonesimulator/Heya.app"
restore() {
    nice -n 10 xcrun simctl ui "$sim" content_size large
    nice -n 10 xcrun simctl ui "$sim" increase_contrast disabled
}
trap restore EXIT
restore
shot() {
    local page="$1" suffix="${2:-}"
    nice -n 10 xcrun simctl terminate "$sim" com.example.heya.app >/dev/null 2>&1 || true
    nice -n 10 xcrun simctl launch "$sim" com.example.heya.app -HeyaDesignDemo "$page"
    sleep 3
    nice -n 10 xcrun simctl io "$sim" screenshot "$out/$page$suffix.png"
}
for page in tabs home tasks task newtask seats chat settings theme; do shot "$page"; done
nice -n 10 xcrun simctl ui "$sim" content_size accessibility-medium
for page in tabs task chat home newtask seats; do shot "$page" -ax; done
nice -n 10 xcrun simctl ui "$sim" content_size large
nice -n 10 xcrun simctl ui "$sim" increase_contrast enabled
for page in task chat home seats; do shot "$page" -contrast; done
