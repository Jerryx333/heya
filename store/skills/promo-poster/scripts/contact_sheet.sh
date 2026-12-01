#!/usr/bin/env bash
# 多版本对比图：把若干预览图缩到同一高度、底下标名字、按列数拼成一张，给决策人一眼挑。
# 用法：contact_sheet.sh -o 对比图.png [-c 每行张数=5] [-H 单张高度=1800] [-W 总宽上限=3000] [-s 去掉的名字前缀] 图1.png 图2.png ...
# 标签默认是文件名（去扩展名、去 -s 前缀、去 "-预览" 后缀）。每次在临时目录里拼，不删已有文件。需要 ImageMagick 7（magick）。
set -euo pipefail
out=""; cols=5; H=1800; W=3000; strip=""
while getopts "o:c:H:W:s:" o; do case $o in o) out=$OPTARG;; c) cols=$OPTARG;; H) H=$OPTARG;; W) W=$OPTARG;; s) strip=$OPTARG;; *) sed -n '2,4p' "$0"; exit 2;; esac; done
shift $((OPTIND-1))
[[ -n $out && $# -ge 1 ]] || { sed -n '2,4p' "$0"; exit 2; }
font=""
for f in "/System/Library/Fonts/Hiragino Sans GB.ttc" "/System/Library/Fonts/PingFang.ttc" \
         /usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc /usr/share/fonts/noto-cjk/NotoSansCJK-Regular.ttc; do
  [[ -f $f ]] && { font=$f; break; }
done
tmp=$(mktemp -d "${TMPDIR:-/tmp}/sheet.XXXXXX")
pt=$(( H / 32 )); bar=$(( pt * 2 ))
k=0
for img in "$@"; do
  [[ -f $img ]] || { echo "不存在：$img" >&2; exit 1; }
  k=$((k+1)); name=$(basename "${img%.*}"); name=${name#"$strip"}; name=${name%-预览}
  magick "$img" -resize "x$H" -gravity south -background white -splice "0x$bar" ${font:+-font "$font"} \
    -pointsize "$pt" -fill "#222" -annotate "+0+$(( (bar - pt) / 2 ))" "$name" "$tmp/$(printf %03d $k).png"
done
rows=(); i=0; set -- "$tmp"/[0-9][0-9][0-9].png
while (( i < $# )); do
  chunk=("${@:$((i+1)):$cols}")
  magick "${chunk[@]}" -bordercolor white -border 30 +append "$tmp/row$(printf %03d $i).png"
  rows+=("$tmp/row$(printf %03d $i).png"); i=$((i+cols))
done
mkdir -p "$(dirname "$out")"
magick "${rows[@]}" -background white -gravity west -append +repage -resize "${W}x>" "$out"
rm -r "$tmp"
echo "对比图：${out}（${k} 张）"
