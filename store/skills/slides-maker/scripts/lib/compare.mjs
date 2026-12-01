import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { esc, imageData } from "./workdir.mjs";
import { openHTML } from "./browser.mjs";
/** PNG 截图按文件名配对，由浏览器生成并排长图。 */
export async function compare(dirA, dirB, out, labels = ["左侧", "右侧"]) {
  const list = (dir) =>
    fs
      .readdirSync(dir)
      .filter((n) => /\.png$/i.test(n))
      .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  const a = list(dirA),
    b = list(dirB);
  if (!a.length || a.length !== b.length)
    throw new Error("左右截图为空或页数不一致，请提供页数相同的 shots 目录。");
  const temp = fs.mkdtempSync(
    path.join(process.env.TMPDIR || os.tmpdir(), "slides-compare-")
  );
  try {
    const html =
      `<!doctype html><meta charset="utf-8"><style>body{margin:0;background:#ddd;font:20px "PingFang SC"}section{padding:16px;display:grid;grid-template-columns:1fr 1fr;gap:12px}h2{margin:0;font-size:20px}img{width:100%;display:block}</style>` +
      a
        .map(
          (n, i) =>
            `<section><h2>第 ${i + 1} 页 · ${esc(labels[0])}</h2><h2>第 ${
              i + 1
            } 页 · ${esc(labels[1])}</h2><img src="${imageData(
              dirA,
              n
            )}"><img src="${imageData(dirB, b[i])}"></section>`
        )
        .join("");
    const file = path.join(temp, "compare.html");
    fs.writeFileSync(file, html);
    const { browser, page } = await openHTML(file, { w: 1920, h: 1080 }, false);
    try {
      fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
      await page.screenshot({
        path: path.resolve(out),
        fullPage: true,
        scale: "css",
      });
    } finally {
      await browser.close();
    }
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}
