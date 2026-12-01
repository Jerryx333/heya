# 尺寸、出血、字高与导出

## 尺寸和出血
- 先拿到成品尺寸（如竖版 800×1800 mm 易拉宝/展架）和印刷厂的出血要求（常见每边 3 mm，喷绘写真常不要出血）。
- HTML 按"成品 + 两边出血"排版，全部用 mm：`@page { size: 806mm 1806mm; margin: 0 }`，`.poster { width: 806mm; height: 1806mm; overflow: hidden }`。
- 背景和主视觉铺满到出血边；文字、logo 离成品边至少 15 mm（安全区）。
- 默认 RGB 输出。印刷厂要 CMYK 时，问清 ICC 配置，用 Ghostscript 或专业软件转，转完看深色和荧光青有没有发灰，必要时调色后再转。

## 字高（观看距离决定）
- 展架类在 2–5 m 外看：主信息（宣传词、环节名）汉字墨迹高 ≥ 20 mm；宣传词常用 60–80 mm；品牌名 30–40 mm；脚注 ≥ 12 mm。
- `export_poster.mjs --min-ink-mm 20` 会测每段文字的汉字墨迹高度（用"国"字测），小于阈值的列出来；脚注类可以单独放宽。

## 图片分辨率
- 有效 ppi = 图片像素 ÷ 印刷尺寸英寸数。大幅面近看 ≥ 150 ppi，远看展架 ≥ 100 ppi 可接受。
- 例：4800 px 宽的主视觉铺 1000 mm（39.4 in）→ 约 122 ppi，近看会软。要么渲更大，要么缩小铺设区域。
- AI 出图原生分辨率通常只有 1–2 K，印大幅面必须放大，见 ai-art.md。

## 导出
`node scripts/export_poster.mjs --html 海报.html --out 输出/海报-v1 --width-mm 800 --height-mm 1800 --bleed-mm 3 --min-ink-mm 20 --selector .poster`
- 依赖：当前目录 `npm i puppeteer-core`（或 playwright-core）+ 本机 Chrome（`CHROME=` 可指定）。
- 输出：`.pdf`（矢量文字，单页出血尺寸）、`-full.png`（96 px/英寸，可 `--png-dpr 2`）、`-预览.png`（默认 1600 宽，发群用）、`-文字.txt`（校对用）。
- 等 `document.fonts.ready` 后才导出；字体文件放在海报目录内用相对路径引用，别依赖在线字体。
- 导出后用 `pdfinfo` 核对页面尺寸（1 mm = 2.835 pt）、`pdffonts` 看字体都已嵌入。

## 字体授权
- 系统自带字体不一定允许商用印刷嵌入；比赛/商用用开源字体（思源黑体/宋体、站酷系列等）或已购字体。
- 字体来源写进交付说明。

## 交付命名
- `<项目>海报-版本N-<风格名>.pdf` / `-预览.png`；定稿另存 `<项目>海报-最终版-<风格名>.pdf`。
- 多处存放用 sha256 核对一致。
