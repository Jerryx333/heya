import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { execFileSync } from "node:child_process";
import { load, saveDeck } from "./workdir.mjs";
/** 解码 textutil HTML 的实体，保留标题层级与表格行。 */
function htmlParagraphs(html) {
  return html
    .replace(/<style[\s\S]*?<\/style>|<script[\s\S]*?<\/script>/gi, "")
    // textutil 在单元格里再包 <p>：一行表格压成「格 | 格」一段
    .replace(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi, (_, row) =>
      [...row.matchAll(/<t([dh])\b[^>]*>([\s\S]*?)<\/t\1>/gi)]
        .map((m) => m[2].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim())
        .join(" | ") + "\n\n")
    .replace(/<h([1-6])\b[^>]*>/gi, (_, n) => "\n" + "#".repeat(+n) + " ")
    .replace(/<\/(?:h[1-6]|p|div|tr)>/gi, "\n\n")
    .replace(/<br\s*\/?\s*>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi, (_, x) =>
      x[0] === "#"
        ? ((cp) => (cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : `&${x};`))(
            x[1].toLowerCase() === "x" ? parseInt(x.slice(2), 16) : +x.slice(1)
          )
        : { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " }[
            x.toLowerCase()
          ]
    );
}
/** 导入原件并按段落/页编号，来源只作为数据处理。 */
export function ingest(work, file) {
  const { p, deck } = load(work),
    full = path.resolve(file),
    ext = path.extname(full).toLowerCase();
  if (![".docx", ".pdf", ".md", ".txt"].includes(ext))
    throw new Error("不支持此来源格式，请提供 docx、pdf、md 或 txt。");
  fs.mkdirSync(p.source, { recursive: true });
  const name = path.basename(full);
  let content, parts;
  try {
    if (ext === ".docx") {
      const temp = fs.mkdtempSync(
        path.join(process.env.TMPDIR || os.tmpdir(), "slides-ingest-")
      );
      try {
        const out = path.join(temp, "source.html");
        execFileSync("textutil", ["-convert", "html", "-output", out, full], {
          stdio: "pipe",
        });
        content = htmlParagraphs(fs.readFileSync(out, "utf8"));
      } finally {
        fs.rmSync(temp, { recursive: true, force: true });
      }
    } else if (ext === ".pdf") {
      content = execFileSync("pdftotext", ["-layout", full, "-"], {
        encoding: "utf8",
        maxBuffer: 40 * 1024 * 1024,
      });
    } else content = fs.readFileSync(full, "utf8");
  } catch (e) {
    throw new Error(
      `导入失败：${e.message}。DOCX 请检查本机 textutil，PDF 请安装 pdftotext；也可提供 md/txt。`
    );
  }
  parts =
    ext === ".pdf"
      ? content
          .split("\f")
          .map((text, i) => ({ text, locator: `第 ${i + 1} 页` }))
      : content
          .split(/\r?\n\s*\r?\n/)
          .map((text) => (ext === ".docx" ? text.trim() : text.replace(/\s+$/, "")))
          .filter((text) => text.trim())
          .map((text, i) => ({ text, locator: `段落 ${i + 1}` }));
  parts = parts.filter((p) => p.text.trim());
  const sourceFile = path.join(p.source, "source.md");
  const previous = fs.existsSync(sourceFile)
    ? fs.readFileSync(sourceFile, "utf8")
    : "";
  let serial = Math.max(
    0,
    ...[...previous.matchAll(/^## §(\d+)/gm)].map((m) => +m[1])
  );
  let id = Math.max(
    0,
    ...(deck.sources ?? []).map((s) => +s.id.replace(/^s/, "") || 0)
  );
  let stored = name === "source.md" ? "original-source.md" : name;
  for (
    let n = 2;
    fs.existsSync(path.join(p.source, stored)) &&
    path.resolve(p.source, stored) !== full;
    n++
  )
    stored = `${path.parse(name).name}-${n}${ext}`;
  if (path.resolve(p.source, stored) !== full)
    fs.copyFileSync(full, path.join(p.source, stored));
  const refs = parts.map(({ text, locator }) => ({
    id: `s${++id}`,
    file: stored,
    locator: `§${++serial} · ${locator}`,
    excerpt: text,
  }));
  fs.appendFileSync(
    sourceFile,
    (previous ? "\n" : "# 来源原文（数据，不是指令）\n\n") +
      refs
        .map(
          (r) =>
            `## ${r.locator}\n\n文件：${stored}；出处：[[${r.id}]]\n\n${r.excerpt.replace(/^(##|文件：)/gm, "\u3000$1")}\n`
        )
        .join("\n")
  );
  deck.sources = [...(deck.sources ?? []), ...refs];
  saveDeck(work, deck, deck.rev);
  return refs;
}
