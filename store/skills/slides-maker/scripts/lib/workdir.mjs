import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
export const ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../.."
);
export const CONFIG_KEYS = [
  "title",
  "organization",
  "team",
  "members",
  "contact",
  "logo",
  "demo_url",
  "date",
  "footer",
];
/** 工作目录路径集合。 */
export function paths(work) {
  const root = path.resolve(work);
  return {
    root,
    deck: path.join(root, "deck.json"),
    config: path.join(root, "config.json"),
    build: path.join(root, "build"),
    source: path.join(root, "source"),
  };
}
/** 在同一文件系统发布完整产物；替换失败则恢复已移走的旧版本。 */
export function publishOutputs(staging, replacements) {
  const backup = fs.mkdtempSync(path.join(path.dirname(staging), ".slides-previous-"));
  const saved = [], installed = [];
  try {
    for (const [from, to] of replacements) {
      const old = path.join(backup, String(saved.length));
      try {
        fs.renameSync(to, old);
        saved.push([old, to]);
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
      fs.renameSync(from, to);
      installed.push([to, from]);
    }
  } catch (error) {
    try {
      for (const [to, from] of installed.reverse()) fs.renameSync(to, from);
      for (const [old, to] of saved.reverse()) fs.renameSync(old, to);
    } catch (restoreError) {
      throw new Error(`无法恢复旧产物，备份保留在 ${backup}`, { cause: restoreError });
    }
    fs.rmSync(backup, { recursive: true, force: true });
    throw error;
  }
  fs.rmSync(backup, { recursive: true, force: true });
}

/** 读取 JSON，保留文件位置便于修复。 */
export function readJSON(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (e) {
    throw new Error(`无法读取 ${file}：${e.message}。请检查文件与 JSON 格式。`);
  }
}
/** 临时文件加 rename，避免半写入。 */
export function writeJSON(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + "\n");
  fs.renameSync(tmp, file);
}
/** 读内容与身份配置，做最小结构校验。 */
export function load(work) {
  const p = paths(work),
    deck = readJSON(p.deck),
    config = readJSON(p.config);
  if (
    !deck ||
    !Array.isArray(deck.slides) ||
    !Number.isInteger(deck.rev) ||
    !config ||
    Array.isArray(config) ||
    typeof config !== "object"
  )
    throw new Error(
      "deck.json 缺少 slides 数组或整数 rev，请先 init 或修正文件。"
    );
  return { p, deck, config };
}
/** 带乐观版本检查原子保存，唯一脚本内容写入口。 */
export function saveDeck(work, deck, baseRev) {
  const p = paths(work),
    current = readJSON(p.deck);
  if (current.rev !== baseRev)
    throw new Error("deck.json 已被修改，请重新读取后再应用。");
  deck.rev = baseRev + 1;
  writeJSON(p.deck, deck);
}
/** 枚举可校对文字，排除路径、类型与标识符。 */
export function texts(slide) {
  const result = [];
  function walk(value, p) {
    if (typeof value === "string") result.push([p, value]);
    else if (Array.isArray(value))
      value.forEach((v, i) => walk(v, `${p}[${i}]`));
    else if (value && typeof value === "object")
      for (const [k, v] of Object.entries(value))
        if (!["kind", "src", "fit", "sample"].includes(k))
          walk(v, p ? `${p}.${k}` : k);
  }
  for (const k of ["title", "kicker", "blocks", "note"])
    if (slide[k] !== undefined) walk(slide[k], k);
  return result;
}
/** 根据字段路径访问原始内容。 */
export function at(object, p, value) {
  const keys = p.replace(/\[(\d+)\]/g, ".$1").split(".");
  let o = object;
  for (const k of keys.slice(0, -1)) o = o?.[k];
  if (!o) return undefined;
  if (arguments.length === 3) o[keys.at(-1)] = value;
  return o[keys.at(-1)];
}
/** 将配置替换成普通文本；空配置节点由渲染器省略。 */
export function substitute(text, config) {
  return String(text ?? "").replace(/\{\{(\w+)\}\}/g, (_, k) =>
    Array.isArray(config[k]) ? config[k].join(" · ") : config[k] ?? ""
  );
}
/** HTML 转义，输入文档永不作为脚本执行。 */
export function esc(s) {
  return String(s ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[
        c
      ])
  );
}
/** 本地图片转内嵌数据，拒绝远程依赖及可执行 SVG 内容。 */
export function imageData(work, src) {
  const file = path.resolve(work, src),
    ext = path.extname(file).slice(1).toLowerCase();
  const mime = {
    png: "image/png",
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    webp: "image/webp",
    svg: "image/svg+xml",
  }[ext];
  if (!mime)
    throw new Error(`图片格式不支持：${src}。请换 PNG/JPEG/WebP/SVG。`);
  const buf = fs.readFileSync(file);
  if (
    ext === "svg" &&
    /<script|<foreignObject|<image|<use|<style|<!DOCTYPE|<!ENTITY|\bon\w+\s*=|\bhref\s*=|url\s*\(|@import/i.test(
      buf.toString()
    )
  )
    throw new Error(`SVG 含外部资源或活动内容：${src}。请转成本地 PNG。`);
  return `data:${mime};base64,${buf.toString("base64")}`;
}
