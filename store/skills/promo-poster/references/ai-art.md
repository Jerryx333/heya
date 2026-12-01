# AI 角色图、主视觉与版权边界

## 本地出图
- 首选本地开源模型，不花钱、不受平台风控：例如 Z-Image-Turbo（Apache-2.0）在 Apple Silicon 上用 mflux 跑，9 步，一张约 1 分钟。需要登录同意条款才能下载的模型（如部分 FLUX 版本）先别选。
- 量化模型先完整下载、校验后再用；下载损坏就换另一个量化档（q8 坏了用 q4）。
- `scripts/gen_images.sh prompts.tsv 输出目录 [名字...]`：TSV 每行"名字、宽、高、种子列表、英文提示词"，每条 2–3 个种子，已生成的跳过，可断点续跑。
- 提示词固定带：`original character, no text, no letters, no logo, no watermark, fully clothed`；要抠图就加 `plain white background`。中文字一律在 HTML 里排。

## 分辨率要求
- 角色图原生至少 1536 长边（1536×2048、1536×1536）；768–1152 只够当小贴纸。
- 印刷有效 ppi 估算见 specs-and-export.md。原生不够时：
  - 先试 AI 超分（如 Real-ESRGAN 类开源模型）；
  - 没有就 `magick in.png -filter Lanczos -resize 200% -unsharp 0x1.2+0.5+0.01 out.png`，但近看会软，主视觉不要这样做。
- 大幅面主视觉优先用 3D 渲染（Blender Cycles，渲到 ≥ 4800 px 长边）或矢量。

## 抠图
- macOS：`swift scripts/cutout.swift in.png out.png`（系统 Vision 前景分割，离线），再 `magick out.png -trim +repage` 去空边。
- 白底生成 + 抠图最干净；头发丝和半透明雨伞要放大检查边缘。

## 拼豆 / 像素风
- `scripts/beads.py 主体.png 输出.svg --width-mm 800 --height-mm 1800 --pitch-mm 8`：按豆距量化到有限色板，输出矢量豆子，放大不糊。
- 先把主体画好或生成好再转；标题大字单独排，一个汉字至少约 20×20 颗才认得出。

## 对比图
- `scripts/contact_sheet.sh -o 对比.png -c 5 版本*-预览.png`：等高缩放、底部标名字、每行 N 张。前后对比（改前/改后）同样用它，`-c 2`。

## 真人肖像和版权角色的边界
- 人物一律原创：不像任何真人，不用已有动漫、影视、游戏、品牌角色，不复刻某部作品的标志性元素（发型、道具、口头禅、标志动作）。
  - 例：想要"某知名猫型机器人"的感觉 → 原创圆萌机器人，禁止蓝色圆头猫形、口袋、竹蜻蜓这类标志元素。
- 综艺梗、明星梗只玩文字，不放真人照片、肖像或仿画像，不点名真人和节目。
- 现成表情包原图不用，重画原创版。
- 尺度：不性感暴露、不低俗；不碰政治、宗教。
- 生成后自查"撞脸"：发色 + 服装组合是否容易让人联想到某个已知角色，有就换。
- 决策人说"内部用、不需要原创"时：说明比赛有评委、材料可能外传的风险，建议仍用原创，由决策人拍板并记录。
