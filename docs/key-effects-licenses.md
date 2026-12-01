# 按键特效移植与许可

两端代码：`apps/desktop/internal/features/english/key_effect_*.go`、`apps/ios/Features/English/EnglishSparkParticles.swift`、`EnglishKeySpark.swift`；冲击波参数及绘制拆在 `key_shockwave*.go` / `EnglishShockwave*.swift`。

- dsh-power-type：火星、冲击波环、余烬、单个字形残影；保留物理，按 Heya 的 1–5 强度重新映射数量。不引入文本变红、连击计数、输入框震动和声音。v2 保留浅色固定配色、heat ramp、十字、当前行热纹、25 连击爆发；残影使用原生旋转描边与模糊光晕，余烬使用原生阴影发光。热纹尾迹最多 2.4 秒，随最后一次按键衰减；不启动原版独立计数；补余烬按固定 60Hz 预排（计入 500 总量），换行/新键取消旧行尚未出生的余烬，不依赖设备帧率。
- activate-power-mode：3×3 方点、速度、重力、透明度衰减、HSL 色彩；数量与速度按强度放大，页内轻抖保持 75ms。参考副本 package.json 声明 MIT，作者 JongChan Choi；副本无独立 LICENSE 文件，以下保留作者和 MIT 许可文本。
- canvas-confetti：`randomPhysics`、`updateFetti` 纸片四角投影与默认色板；每帧随机 2–3 的微抖改成确定性相位函数，保证按时间取样一致。只使用纸片形状，缩到 scalar 0.55、70 ticks。
- fireworks：仅参考 vscode-power-mode 的观感，原创代码绘制放射光点、拖尾、闪烁和下坠。没有复制任何 GIF 或其他图片素材。

## dsh-power-type — MIT

MIT License

Copyright (c) 2026 huangzhilin

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

## activate-power-mode — MIT

MIT License

Copyright (c) JongChan Choi

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

## canvas-confetti — ISC

ISC License

Copyright (c) 2020, Kiril Vatev

Permission to use, copy, modify, and/or distribute this software for any
purpose with or without fee is hereby granted, provided that the above
copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES
WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF
MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR
ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES
WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN
ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF
OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.
