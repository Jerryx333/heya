import path from "node:path";
import fs from "node:fs";
import { requireDependency } from "./dependencies.mjs";
const PptxGenJS = requireDependency("pptxgenjs");
import { load, readJSON, substitute } from "./workdir.mjs";
/** 浏览器背景、独立图片与富文本 runs 导出原生 PPTX 文本框。 */
export async function pptx(work, opts = {}) {
  const { p, deck, config } = load(work),
    out = opts.out ?? p.build,
    dump = readJSON(path.join(out, "layout.json"));
  if (dump.deck_rev !== deck.rev)
    throw new Error(
      "layout.json 的 deck_rev 与 deck.json 不一致，请先 build 再导出 PPTX。"
    );
  if (!readJSON(path.join(out, "check.json")).passed)
    throw new Error("check 未通过，请先 build 修复排版。");
  const ppt = new PptxGenJS(),
    wide = deck.aspect === "24:9",
    w = wide ? 20 : 13.333,
    h = 7.5,
    xScale = w / dump.canvas.w,
    yScale = h / dump.canvas.h;
  ppt.defineLayout({ name: "CUSTOM", width: w, height: h });
  ppt.layout = "CUSTOM";
  ppt.author = config.team || "";
  ppt.subject = config.title || "";
  ppt.title = config.title || "演示稿";
  ppt.lang = "zh-CN";
  for (const s of dump.slides) {
    const slide = ppt.addSlide();
    slide.addImage({ path: path.join(out, s.bg), x: 0, y: 0, w, h });
    for (const im of s.images) {
      const raster = path.join(
        out,
        "images",
        `${s.id}-${s.images.indexOf(im)}.png`
      );
      // build/images 里是浏览器按显示尺寸截好的图（已含 contain/cover 效果），按原位置原大小放
      const src = fs.existsSync(raster) ? raster : path.resolve(work, im.src);
      slide.addImage({ path: src, x: im.x * xScale, y: im.y * yScale, w: im.w * xScale, h: im.h * yScale });
    }
    for (const b of s.boxes) {
      const runs = b.runs.map((r) => ({
        text: r.text,
        options: {
          bold: r.bold ?? b.bold,
          color: r.color ?? b.color,
          breakLine: r.breakLine ?? false,
        },
      }));
      slide.addText(runs, {
        x: b.x * xScale,
        y: b.y * yScale,
        w: Math.min(b.w * 1.03 * xScale, w - b.x * xScale),
        h: b.h * yScale,
        fontFace: b.fontFamily,
        // 画布 1 像素 = xScale 英寸 = xScale*72 磅（16:9 约 0.5 磅，24:9 约 0.75 磅）
        fontSize: +(b.fontSize * xScale * 72).toFixed(1),
        bold: b.bold,
        color: b.color,
        align: b.align,
        valign: b.valign === "middle" ? "mid" : b.valign,
        margin: 0,
        autoFit: false,
        breakLine: false,
        lineSpacingMultiple: b.lineHeight / b.fontSize,
        paraSpaceAfter: 0,
        transparency: 0,
      });
    }
    slide.addNotes(substitute(s.note, config));
  }
  await ppt.writeFile({ fileName: path.join(out, "slides.pptx") });
}
