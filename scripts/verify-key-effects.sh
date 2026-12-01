#!/bin/bash
# 用途：验证两端按键特效，输出 Mac 四样式截图、逐帧序列和 GIF。
# 运行：bash scripts/verify-key-effects.sh [all|mac|ios|static]；可设 HEYA_SHOT、HEYA_IOS_DESTINATION。
# 依赖：Node 26、Go、ffmpeg、Xcode/XcodeGen；iOS 测试需已建好的 HeyaAppTest 模拟器。
set -euo pipefail
repo=$(cd "$(dirname "$0")/.." && pwd)
mode=${1:-all}
shots=${HEYA_SHOT:-/private/tmp/heya-1079-keyfx}
destination=${HEYA_IOS_DESTINATION:-platform=iOS Simulator,name=HeyaAppTest}
case "$mode" in all|mac|ios|static) ;; *) echo '用法：verify-key-effects.sh [all|mac|ios|static]' >&2; exit 2 ;; esac
if [[ "$mode" == all || "$mode" == static ]]; then
  echo '检查 TypeScript、行数、功能边界、功能地图与界面词条'
  (cd "$repo" && PATH=/opt/homebrew/bin:$PATH npm run typecheck)
fi
if [[ "$mode" == all || "$mode" == mac ]]; then
  mkdir -p "$shots"
  export GOCACHE=${GOCACHE:-$shots/go-cache} GOTMPDIR=${GOTMPDIR:-$shots/tmp}
  export CGO_ENABLED=0 GOMAXPROCS=2
  mkdir -p "$GOCACHE" "$GOTMPDIR"
  echo '构建 Mac 并跑 English 功能测试（单并发）'
  (cd "$repo/apps/desktop" && env -u GOROOT go generate ./locales >/dev/null && env -u GOROOT nice -n 10 go build ./...)
  (cd "$repo/apps/desktop" && HEYA_SHOT="$shots" env -u GOROOT nice -n 10 go test -p 1 ./internal/features/english/...)
  for style in shockwave power confetti fireworks; do test -s "$shots/key-effect-$style.png"; done
  (cd "$repo/apps/desktop" && HEYA_KEY_FRAMES="$shots" env -u GOROOT nice -n 10 go test -p 1 -run '^TestKeyEffectFrames$' ./internal/features/english/...)
  bash "$repo/scripts/key-effects-gifs.sh" "$shots"
  echo "截图与 GIF 目录：$shots"
fi
if [[ "$mode" == all || "$mode" == ios ]]; then
  echo '生成 iOS 工程并构建'
  (cd "$repo/apps/ios" && xcodegen generate)
  (cd "$repo/apps/ios" && nice -n 10 xcodebuild build -scheme Heya -jobs 2 -destination 'generic/platform=iOS Simulator')
  echo '跑 EnglishSparkTests 和 EnglishTests（跳过存量 testRound）'
  (cd "$repo/apps/ios" && nice -n 10 xcodebuild test -scheme Heya -jobs 2 -parallel-testing-enabled NO -destination "$destination" \
    -only-testing:HeyaTests/EnglishSparkTests -only-testing:HeyaTests/EnglishTests -skip-testing:HeyaTests/EnglishTests/testRound)
fi
echo '本次所选验收通过'
