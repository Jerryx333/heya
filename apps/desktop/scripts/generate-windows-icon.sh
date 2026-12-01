#!/usr/bin/env bash
# 从 Mac 应用图标生成 Windows 安装器和 x64 PE 的图标资源。
# 用法：/bin/bash apps/desktop/scripts/generate-windows-icon.sh
# 仅重新生成时需要 ImageMagick 和 LLVM（llvm-rc、llvm-cvtres）。
set -euo pipefail
mac=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
work=$(mktemp -d "${TMPDIR:-/tmp}/heya-icon.XXXXXX")
trap 'rm -rf -- "$work"' EXIT
cd "$work"
magick "$mac/resources/icon.png" -alpha on -background none -define icon:auto-resize=256,128,64,48,32,24,16 Heya.ico
printf '1 ICON "Heya.ico"\n' > Heya.rc
llvm-rc /FO Heya.res Heya.rc
llvm-cvtres /MACHINE:X64 /TIMESTAMP:0 /OUT:heya_windows_amd64.syso Heya.res
cp Heya.ico "$mac/resources/Heya.ico"
cp heya_windows_amd64.syso "$mac/heya_windows_amd64.syso"
cp heya_windows_amd64.syso "$mac/cmd/heyahost/heya_windows_amd64.syso"
