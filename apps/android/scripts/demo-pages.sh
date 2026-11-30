#!/bin/sh
# 用途：在 HeyaTest 安装 debug APK，依次打开演示页并保存截图。
# 运行：sh scripts/demo-pages.sh。依赖：Android SDK、已启动的 HeyaTest、已验收的 debug APK。
set -eu
ANDROID_HOME=${ANDROID_HOME:-"$HOME/Library/Android/sdk"}
HEYA_SERIAL=${HEYA_SERIAL:-emulator-5554}
HEYA_OUTPUT=${HEYA_OUTPUT:-.gradle-home/ui-evidence}
HEYA_APK=${HEYA_APK:-app/build/outputs/apk/debug/app-debug.apk}
cd "$(dirname "$0")/.."
ADB="$ANDROID_HOME/platform-tools/adb"
avd_name=$("$ADB" -s "$HEYA_SERIAL" emu avd name)
case "$avd_name" in HeyaTest*) ;; *) echo '目标设备不是 HeyaTest，停止。' >&2; exit 1 ;; esac
mkdir -p "$HEYA_OUTPUT"
"$ADB" -s "$HEYA_SERIAL" install -r "$HEYA_APK"
for page in login home new task closed-task approval question multiple plan cards settings disconnected offline connecting empty error loading failed-message pending; do
    echo "打开演示页：$page"
    # Each capture starts with fresh demo state, including when the previous Activity is on top.
    "$ADB" -s "$HEYA_SERIAL" shell am force-stop ai.heya.android.debug
    "$ADB" -s "$HEYA_SERIAL" shell am start -W -n ai.heya.android.debug/ai.heya.android.MainActivity --es demo "$page"
    "$ADB" -s "$HEYA_SERIAL" shell uiautomator dump /sdcard/heya-demo.xml
    "$ADB" -s "$HEYA_SERIAL" pull /sdcard/heya-demo.xml "$HEYA_OUTPUT/$page.xml"
    "$ADB" -s "$HEYA_SERIAL" shell pidof ai.heya.android.debug > /dev/null
    if ! grep -q 'package="ai.heya.android.debug"' "$HEYA_OUTPUT/$page.xml"; then
        echo "演示页未显示 Heya：$page" >&2
        exit 1
    fi
    "$ADB" -s "$HEYA_SERIAL" exec-out screencap -p > "$HEYA_OUTPUT/$page.png"
done
"$ADB" -s "$HEYA_SERIAL" shell rm /sdcard/heya-demo.xml
