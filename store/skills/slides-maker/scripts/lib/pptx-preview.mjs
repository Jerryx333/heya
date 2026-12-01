import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { load, publishOutputs, readJSON } from "./workdir.mjs";
import { pptx } from "./pptx.mjs";
import { compare } from "./compare.mjs";

/** 用 macOS Quick Look（与 Keynote 同一套 Office 导入引擎）逐页渲染 PPTX，再与浏览器截图并排，
 *  核对 PPTX 版式没乱。Quick Look 只渲染第一页，所以按页拆成单页 PPTX 分别渲染。全程后台，不开 Keynote。 */
export async function pptxPreview(work) {
  const { p } = load(work);
  const dump = readJSON(path.join(p.build, "layout.json"));
  const out = path.join(p.build, "pptx-preview");
  const sheet = path.join(p.build, "pptx-vs-html.png");
  const stage = fs.mkdtempSync(path.join(p.root, ".slides-preview-"));
  try {
    const previews = path.join(stage, "pptx-preview");
    fs.mkdirSync(previews);
    for (let i = 0; i < dump.slides.length; i++) {
      const tmp = fs.mkdtempSync(path.join(previews, ".page-"));
      for (const sub of ["bg", "images"]) fs.symlinkSync(path.join(p.build, sub), path.join(tmp, sub));
      fs.copyFileSync(path.join(p.build, "check.json"), path.join(tmp, "check.json"));
      fs.writeFileSync(path.join(tmp, "layout.json"), JSON.stringify({ ...dump, slides: [dump.slides[i]] }));
      await pptx(work, { out: tmp });
      const name = String(i + 1).padStart(2, "0");
      const one = path.join(tmp, name + ".pptx");
      fs.renameSync(path.join(tmp, "slides.pptx"), one);
      execFileSync("qlmanage", ["-t", "-s", "1920", "-o", tmp, one], { stdio: "ignore" });
      fs.renameSync(one + ".png", path.join(previews, name + ".png"));
      fs.rmSync(tmp, { recursive: true, force: true });
    }
    const stagedSheet = path.join(stage, "pptx-vs-html.png");
    await compare(path.join(p.build, "shots"), previews, stagedSheet, ["网页版", "PPTX（Quick Look 渲染）"]);
    publishOutputs(stage, [[previews, out], [stagedSheet, sheet]]);
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
  return { dir: out, sheet, pages: dump.slides.length };
}
