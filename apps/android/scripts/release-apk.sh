#!/bin/sh
# 用途：构建、验签并导出正式 APK；不生成发布钥匙。
# 运行：sh scripts/release-apk.sh。依赖：JDK 21、现有 SDK 35.0.0、发布钥匙和口令。
set +x
set -eu
cd "$(dirname "$0")/.."
JAVA_HOME=${JAVA_HOME:-/opt/homebrew/opt/openjdk@21}
ANDROID_HOME=${ANDROID_HOME:-"$HOME/Library/Android/sdk"}
export JAVA_HOME ANDROID_HOME
build_tools="$ANDROID_HOME/build-tools/35.0.0"
for tool in apksigner aapt; do
    if [ ! -x "$build_tools/$tool" ]; then
        echo "缺少 Android Build Tools 35.0.0：$tool" >&2
        exit 1
    fi
done
nice -n 10 ./gradlew --no-configuration-cache :app:assembleRelease
apk=app/build/outputs/apk/release/app-release.apk
# Capture before filtering so verification failure cannot be hidden by a pipeline.
if ! certificates=$("$build_tools/apksigner" verify --print-certs "$apk" 2>/dev/null); then
    echo '发布 APK 验签失败，未导出。' >&2
    exit 1
fi
printf '%s\n' "$certificates" | awk '/certificate SHA-256 digest:/ { print }'
metadata=$("$build_tools/aapt" dump badging "$apk")
version=$(printf '%s\n' "$metadata" | sed -n "s/^package: .*versionName='\([^']*\)'.*/\1/p")
case "$version" in
    ''|*[!0-9A-Za-z._-]*) echo 'APK versionName 无效，未导出。' >&2; exit 1 ;;
esac
mkdir -p dist
destination="dist/Heya-$version.apk"
cp "$apk" "$destination"
printf 'APK：%s\n大小：%s 字节\n' "$destination" "$(wc -c < "$destination" | tr -d ' ')"
printf 'SHA-256：'
shasum -a 256 "$destination"
