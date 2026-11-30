#!/bin/bash
# 用途：将 TestKeyEffectFrames 的 30fps 原生截图合成四种按键特效 GIF。
# 运行：bash scripts/key-effects-gifs.sh [截图目录]；重复运行覆盖本次四个 GIF。
# 依赖：ffmpeg、python3；输入为已裁好题目和格子的 120 帧 PNG。
set -euo pipefail
shots=${1:-/private/tmp/heya-1079-keyfx}
for style in shockwave power confetti fireworks; do
  echo "生成 ${style} GIF"
  test -s "$shots/key-effect-$style-frames/119.png"
  nice -n 10 ffmpeg -hide_banner -loglevel error -y -threads 1 -filter_complex_threads 1 \
    -framerate 30 -i "$shots/key-effect-$style-frames/%03d.png" \
    -filter_complex '[0:v]scale=560:-1:flags=lanczos,split[a][b];[a]palettegen=stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=3' \
    -frames:v 120 -loop 0 "$shots/key-effect-$style.gif"
  python3 -c 'import os,sys; n=os.path.getsize(sys.argv[1]); assert 0<n<=4_000_000,(sys.argv[1],n); print(f"{sys.argv[1]}：{n} 字节")' "$shots/key-effect-$style.gif"
done
