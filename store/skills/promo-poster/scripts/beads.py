#!/usr/bin/env python3
"""图片 → 拼豆（像素豆）风格矢量 SVG：按豆距把画面量化成网格，每格映射到有限色板，输出放大不糊的矢量豆子。

用法（需要 numpy、pillow：`uv run --with numpy --with pillow python3 beads.py ...`）：
  beads.py 输入.png 输出.svg --width-mm 800 --height-mm 1800 [--pitch-mm 8] [--palette 色板.txt]
           [--max-colors 24] [--no-board] [--preview 预览.png]

  - 网格数 = 尺寸 / 豆距（800×1800 mm、8 mm → 100×225 颗）。输入图先按比例居中裁切再缩到网格大小。
  - 色板：每行一个 #RRGGBB（可带名字），不给就用内置 24 色常见拼豆色；--max-colors 先把画面聚到 N 色再映射。
  - 每颗豆 = 径向渐变 + 中孔 + 高光，底下画拼豆板网点；SVG 尺寸以 mm 标注，可直接放进 HTML 海报。
做法建议：主体（角色、建筑、图表）先用正常方式画好或生成好，再转拼豆；标题大字仍在 HTML 里排矢量字，
或者把标题先渲成高对比度黑白图单独转，避免小字被量化糊掉（一个汉字至少 20×20 颗才认得出）。
"""
import argparse

import numpy as np
from PIL import Image

DEFAULT = ["#FFFFFF", "#F2EDE4", "#C9C4BD", "#8A8680", "#3C3A38", "#111111", "#FFE34D", "#FFB000", "#FF7A1A",
           "#E8342B", "#B5122B", "#FF8FB1", "#D6488E", "#8E4FC9", "#3F3FB7", "#1E6FE0", "#57B8FF", "#26C6C6",
           "#0E8F7E", "#4CC152", "#1F7A3A", "#B98552", "#7A4A28", "#F4C7A1"]


def hex2rgb(h):
    h = h.strip().lstrip("#")[:6]
    return tuple(int(h[i:i + 2], 16) for i in (0, 2, 4))


def shade(rgb, f):
    return "#%02X%02X%02X" % tuple(max(0, min(255, int(v * f))) for v in rgb)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("src"); ap.add_argument("dst")
    ap.add_argument("--width-mm", type=float, required=True)
    ap.add_argument("--height-mm", type=float, required=True)
    ap.add_argument("--pitch-mm", type=float, default=8.0)
    ap.add_argument("--palette")
    ap.add_argument("--max-colors", type=int, default=0)
    ap.add_argument("--no-board", action="store_true")
    ap.add_argument("--preview")
    a = ap.parse_args()

    W, H, P = int(a.width_mm // a.pitch_mm), int(a.height_mm // a.pitch_mm), a.pitch_mm
    im = Image.open(a.src).convert("RGBA")
    bg = Image.new("RGBA", im.size, (255, 255, 255, 255)); bg.alpha_composite(im); im = bg.convert("RGB")
    r_t, r_i = W / H, im.width / im.height
    if r_i > r_t:
        nw = int(im.height * r_t); im = im.crop(((im.width - nw) // 2, 0, (im.width + nw) // 2, im.height))
    else:
        nh = int(im.width / r_t); im = im.crop((0, (im.height - nh) // 2, im.width, (im.height + nh) // 2))
    small = im.resize((W, H), Image.BOX)
    if a.max_colors:
        small = small.quantize(colors=a.max_colors, method=Image.MEDIANCUT, dither=Image.NONE).convert("RGB")
    palette = [hex2rgb(l.split()[0]) for l in open(a.palette, encoding="utf-8") if l.strip() and not l.startswith("#!")] \
        if a.palette else [hex2rgb(h) for h in DEFAULT]
    pa = np.array(palette, dtype=np.float32)
    px = np.asarray(small, dtype=np.float32).reshape(-1, 3)
    # 近似感知距离（红均值加权）
    rm = (px[:, None, 0] + pa[None, :, 0]) / 2
    d = (2 + rm / 256) * (px[:, None, 0] - pa[None, :, 0]) ** 2 + 4 * (px[:, None, 1] - pa[None, :, 1]) ** 2 \
        + (2 + (255 - rm) / 256) * (px[:, None, 2] - pa[None, :, 2]) ** 2
    idx = d.argmin(1).reshape(H, W)

    used = sorted(set(idx.flatten().tolist()))
    out = [f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {W * P} {H * P}" width="{W * P}mm" height="{H * P}mm">', "<defs>",
           f'<pattern id="peg" width="{P}" height="{P}" patternUnits="userSpaceOnUse"><rect width="{P}" height="{P}" fill="#E7E1EE"/>'
           f'<circle cx="{P / 2}" cy="{P / 2}" r="{P * 0.09:.2f}" fill="#CFC6DB"/></pattern>']
    for k in used:
        c = palette[k]
        out.append(f'<radialGradient id="g{k}" cx="35%" cy="30%" r="75%"><stop offset="0" stop-color="{shade(c, 1.12)}"/>'
                   f'<stop offset=".55" stop-color="{shade(c, 1)}"/><stop offset="1" stop-color="{shade(c, .86)}"/></radialGradient>')
        out.append(f'<g id="b{k}"><circle r="{P * .47:.2f}" fill="url(#g{k})"/><circle r="{P * .17:.2f}" fill="{shade(c, .62)}"/>'
                   f'<circle cx="{-P * .16:.2f}" cy="{-P * .2:.2f}" r="{P * .11:.2f}" fill="#fff" opacity=".55"/></g>')
    out.append("</defs>")
    if not a.no_board:
        out.append(f'<rect width="{W * P}" height="{H * P}" fill="url(#peg)"/>')
    for y in range(H):
        for x in range(W):
            out.append(f'<use href="#b{idx[y, x]}" x="{x * P + P / 2}" y="{y * P + P / 2}"/>')
    out.append("</svg>")
    open(a.dst, "w").write("\n".join(out))
    if a.preview:
        Image.fromarray(pa[idx].astype(np.uint8)).resize((W * 8, H * 8), Image.NEAREST).save(a.preview)
    print(f"{W}×{H} = {W * H} 颗，用色 {len(used)} 种 → {a.dst}")


if __name__ == "__main__":
    main()
