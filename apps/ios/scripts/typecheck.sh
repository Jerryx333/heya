#!/bin/sh
# A quick compile check of the app's sources without building or a simulator running (about 40 s, one process):
# the type checker over App, Core and Features for the simulator SDK. It does not check Tests, the share sheet or
# the widget, and it is no replacement for `xcodebuild test` before a change lands; it is for the many small
# steps in between (moving the interface's words into Core/L10n).
set -eu
cd "$(dirname "$0")/.."
out=$(nice -n 15 xcrun --sdk iphonesimulator swiftc -typecheck -parse-as-library -swift-version 5 -enable-bare-slash-regex \
  -target arm64-apple-ios17.0-simulator -D DEBUG $(find App Core Features -name '*.swift') 2>&1 || true)
errors=$(printf '%s\n' "$out" | grep -E '^[^ ].*: error:' | sort -u || true)
if [ -n "$errors" ]; then
  printf '%s\n' "$errors"
  exit 1
fi
echo "typecheck: ok"
