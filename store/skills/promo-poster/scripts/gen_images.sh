#!/usr/bin/env bash
# 本地文生图批量出图（默认 mflux 的 Z-Image-Turbo，Apache-2.0，Apple Silicon 本机跑，不花钱；首次没有本地模型时会联网下载）。
# 用法：gen_images.sh <prompts.tsv> <输出目录> [名字...]
#   prompts.tsv 每行：名字<TAB>宽<TAB>高<TAB>种子(空格分隔)<TAB>英文提示词
#   只给名字时只跑这些行；已存在的 <名字>-<种子>.png 跳过（可断点续跑）。
# 环境变量：
#   GEN_CMD   出图命令，默认 mflux-generate-z-image-turbo
#   GEN_MODEL 本地量化模型目录（强烈建议先下好再设；不设时 mflux 会现场下载完整模型，十几 GB）
#   GEN_STEPS 步数，默认 9
# 提示词约定：带 "original character, no text, no letters, no logo, no watermark"；要抠图就加 "plain white background"。
# 分辨率：大幅面印刷主视觉至少 1536 长边起步，再按 references/ai-art.md 估算印刷 ppi。
set -uo pipefail
[[ $# -ge 2 ]] || { sed -n '2,10p' "$0"; exit 2; }
tsv=$1; out=$2; shift 2
CMD=${GEN_CMD:-mflux-generate-z-image-turbo}; STEPS=${GEN_STEPS:-9}
command -v "${CMD%% *}" >/dev/null || { echo "找不到 ${CMD}（pip/uv tool install mflux）" >&2; exit 2; }
mkdir -p "$out"
want=" $* "
while IFS=$'\t' read -r name w h seeds prompt; do
  [[ -z $name || $name == \#* ]] && continue
  [[ $# -gt 0 && $want != *" $name "* ]] && continue
  for s in $seeds; do
    f="$out/$name-$s.png"; [[ -s $f ]] && { echo "跳过 $f"; continue; }
    echo "开始 $name seed=$s ${w}x${h} $(date +%T)"
    $CMD ${GEN_MODEL:+--model "$GEN_MODEL" --base-model z-image-turbo} --prompt "$prompt" \
      --width "$w" --height "$h" --steps "$STEPS" --seed "$s" --output "$f.part.png" 2>&1 | grep -iE "error|saved" | head -3
    [[ -s $f.part.png ]] && mv -f "$f.part.png" "$f" && echo "完成 $f"
  done
done < "$tsv"
