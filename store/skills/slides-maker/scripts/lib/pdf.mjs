import path from "node:path";
import { load, readJSON } from "./workdir.mjs";
import { openHTML } from "./browser.mjs";
/** 同一 HTML 打印模式输出可提取矢量文字。 */
export async function pdf(work, opts = {}) {
  const { p, deck } = load(work),
    out = opts.out ?? p.build;
  const layout = readJSON(path.join(out, "layout.json")),
    report = readJSON(path.join(out, "check.json"));
  if (!report.passed || layout.deck_rev !== deck.rev)
    throw new Error("排版检查未通过或 deck 已变更，请先 build。");
  const { browser, page } = await openHTML(
    path.join(out, "slides.html"),
    layout.canvas
  );
  try {
    await page.emulateMedia({ media: "print" });
    await page.pdf({
      path: path.join(out, "slides.pdf"),
      preferCSSPageSize: true,
      printBackground: true,
      margin: { top: 0, right: 0, bottom: 0, left: 0 },
    });
  } finally {
    await browser.close();
  }
}
