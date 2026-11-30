#!/bin/sh
# 用途：重复运行第三阶段规定的编译、JVM、Compose UI 与演示页验收。
# 运行：JAVA_HOME=<JDK21目录> sh scripts/verify-ui.sh。依赖：已有 SDK 35、已启动的 HeyaTest。
set -eu
: "${JAVA_HOME:?请设置 JAVA_HOME 为 JDK 21 目录}"
ANDROID_HOME=${ANDROID_HOME:-"$HOME/Library/Android/sdk"}
export JAVA_HOME ANDROID_HOME
cd "$(dirname "$0")/.."
python3 scripts/check-ui.py
./gradlew :protocol:test :contracts:test :engine:testDebugUnitTest :app:assembleDebug
./gradlew :screens:connectedDebugAndroidTest
sh scripts/demo-pages.sh
