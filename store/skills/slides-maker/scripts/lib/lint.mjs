import fs from "node:fs";
import path from "node:path";
import {
  ROOT,
  load,
  readJSON,
  texts,
  CONFIG_KEYS,
  substitute,
} from "./workdir.mjs";
/** 验证联合块类型及每个嵌套字段。 */
function blockValid(b) {
  const s = (v) => typeof v === "string",
    list = (v) => Array.isArray(v) && v.length > 0 && v.every(s),
    col = (v) => v && s(v.title) && list(v.items);
  if (!b || typeof b !== "object") return false;
  switch (b.kind) {
    case "text":
      return s(b.body);
    case "bullets":
      return list(b.items);
    case "stat":
      return (
        Array.isArray(b.items) &&
        b.items.length > 0 &&
        b.items.every((i) => i && s(i.value) && s(i.label))
      );
    case "steps":
      return (
        Array.isArray(b.items) &&
        b.items.length > 0 &&
        b.items.every(
          (i) => i && s(i.title) && (i.body === undefined || s(i.body))
        )
      );
    case "compare":
      return col(b.left) && col(b.right);
    case "image":
      return (
        s(b.src) &&
        (b.caption === undefined || s(b.caption)) &&
        (b.fit === undefined || ["cover", "contain"].includes(b.fit)) &&
        (b.sample === undefined || typeof b.sample === "boolean")
      );
    case "quote":
      return s(b.body) && (b.by === undefined || s(b.by));
    case "table":
      return (
        list(b.head) &&
        Array.isArray(b.rows) &&
        b.rows.length > 0 &&
        b.rows.every((r) => list(r) && r.length === b.head.length)
      );
    default:
      return false;
  }
}
/** 按槽位顺序分配 blocks；可选槽可以跳过。 */
export function assignSlots(blocks, slots) {
  function match(i, j, out) {
    if (j === slots.length) return i === blocks.length ? out : null;
    const slot = slots[j];
    for (
      let count = Math.min(slot.max, blocks.length - i);
      count >= slot.min;
      count--
    ) {
      if (
        blocks.slice(i, i + count).every((b) => slot.accepts.includes(b.kind))
      ) {
        const found = match(i + count, j + 1, [
          ...out,
          ...Array(count).fill(slot),
        ]);
        if (found) return found;
      }
    }
    return null;
  }
  return match(0, 0, []);
}
/** schema、槽位、配置、资源、数字来源及预算检查。 */
export function lint(work) {
  const { deck, config, p } = load(work),
    errors = [],
    warnings = [],
    placeholders = [];
  const err = (m) => errors.push(m);
  if (
    deck.schema !== 1 ||
    deck.lang !== "zh-CN" ||
    deck.rev < 0 ||
    !["16:9", "24:9"].includes(deck.aspect) ||
    !deck.slides.length
  )
    err("deck schema/lang/rev/aspect/slides 不符合 types.d.ts");
  if (deck.pages_fixed !== undefined && typeof deck.pages_fixed !== "boolean")
    err("pages_fixed 必须是布尔值");
  if (deck.cite !== undefined && !["footer", "notes"].includes(deck.cite))
    err("cite 只能是 footer（页脚显示出处）或 notes（出处只进演讲备注）");
  if (
    !/^[\w-]+$/.test(deck.theme) ||
    !fs.existsSync(path.join(ROOT, "themes", deck.theme, "theme.json"))
  )
    err("theme 不存在，请选择 dark-tech、warm-paper、bold-block 或 eco-blueprint");
  for (const [k, v] of Object.entries(config)) {
    if (!CONFIG_KEYS.includes(k)) err(`未知配置键 config.${k}`);
    else if (
      k === "members"
        ? !(Array.isArray(v) && v.every((x) => typeof x === "string"))
        : typeof v !== "string"
    )
      err(`config.${k} 类型错误`);
  }
  if (config.logo && !fs.existsSync(path.resolve(work, config.logo)))
    err(`logo 不存在：${config.logo}`);
  const sources = deck.sources ?? [];
  if (
    !Array.isArray(sources) ||
    sources.some(
      (s) =>
        !s ||
        ["id", "file", "locator", "excerpt"].some(
          (k) => typeof s[k] !== "string"
        )
    )
  )
    err("sources 必须是 SourceRef[]");
  const sourceList = Array.isArray(sources) ? sources.filter(Boolean) : [];
  const sourceIds = new Set(sourceList.map((s) => s.id));
  if (sourceIds.size !== sourceList.length) err("sources id 重复");
  const sourceFile = path.join(p.source, "source.md");
  const source = fs.existsSync(sourceFile)
    ? fs.readFileSync(sourceFile, "utf8")
    : "";
  const sourceNumbers = new Set(
    source
      .replace(/^## §[^\n]*|^文件：[^\n]*/gm, "")
      .replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
      .match(/\d+(?:[,.]\d+)*(?:%|％)?/g) ?? []
  );
  const ids = new Set();
  for (const slide of deck.slides) {
    if (
      !slide ||
      typeof slide.id !== "string" ||
      !/^[-\w]+$/.test(slide.id) ||
      ids.has(slide.id)
    ) {
      err("slide.id 缺失或重复");
      continue;
    }
    ids.add(slide.id);
    const label = slide.id;
    if (
      ["title", "kicker", "note"].some(
        (k) => slide[k] !== undefined && typeof slide[k] !== "string"
      ) ||
      !Array.isArray(slide.blocks) ||
      !slide.blocks.every(blockValid) ||
      (slide.sample_data !== undefined &&
        typeof slide.sample_data !== "boolean") ||
      (slide.refs !== undefined &&
        (!Array.isArray(slide.refs) ||
          !slide.refs.every((x) => typeof x === "string")))
    ) {
      err(`${label} 字段或 blocks 类型错误，请对照 types.d.ts`);
      continue;
    }
    const file = path.join(ROOT, "layouts", `${slide.layout}.json`);
    if (!/^[a-z-]+$/.test(slide.layout) || !fs.existsSync(file)) {
      err(`${label} 未知版式 ${slide.layout}`);
      continue;
    }
    const spec = readJSON(file);
    if (!assignSlots(slide.blocks, spec.slots))
      err(`${label} blocks 数量/类型不符合 ${slide.layout} 槽位`);
    for (const ref of slide.refs ?? [])
      if (!sourceIds.has(ref)) err(`${label} 未知出处 ${ref}`);
    for (const b of slide.blocks)
      if (b.kind === "image" && !fs.existsSync(path.resolve(work, b.src)))
        err(`${label} 图片不存在：${b.src}`);
    const budget = spec.budget[deck.aspect] ?? spec.budget["16:9"];
    const entries = [
      ...texts(slide),
      ...Object.entries(config)
        .filter(
          ([key, value]) =>
            key !== "logo" && (Array.isArray(value) ? value.length : !!value)
        )
        .map(([key, value]) => [
          `config.${key}`,
          Array.isArray(value) ? value.join(" · ") : value,
        ]),
    ];
    for (const [field, raw] of entries) {
      for (const m of raw.matchAll(/\{\{([^}]+)\}\}/g))
        if (!CONFIG_KEYS.includes(m[1]))
          err(`${label}.${field} 未知配置 {{${m[1]}}}`);
      for (const m of raw.matchAll(/\[\[([^\]]+)\]\]/g))
        if (!sourceIds.has(m[1])) err(`${label}.${field} 未知出处 ${m[1]}`);
      const value = substitute(raw, config);
      for (const m of value.matchAll(/【待补(?:[：:][^】]*)?】/g)) {
        // 配置项每页都会参与检查，待补清单里只列一次
        const item = field.startsWith("config.") ? `${field}: ${m[0]}` : `${label}.${field}: ${m[0]}`;
        if (!placeholders.includes(item)) placeholders.push(item);
      }
      const limit =
        field === "title"
          ? budget.title
          : field === "kicker"
          ? budget.kicker
          : budget.item;
      if (field !== "note" && [...value].length > limit)
        warnings.push(
          `${label}.${field} 超字数预算 ${limit}，当前 ${[...value].length}`
        );
      if (!slide.sample_data && field !== "note" && !field.startsWith("config.")) {
        const clean = value
          .replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
          .replace(/【待补(?:[：:][^】]*)?】|\[\[[^\]]+\]\]/g, "")
          .replace(/\b(?:19|20)\d{2}\s*[-–—至]\s*(?:19|20)\d{2}\b/g, "")
          .replace(/^\s*\d+[.、）)]\s*/gm, "");
        for (const n of clean.match(/\d+(?:[,.]\d+)*(?:%|％)?/g) ?? [])
          if (!sourceNumbers.has(n))
            err(
              `${label}.${field} 无出处数字「${n}」：请 ingest 来源、写【待补】或明确 sample_data`
            );
      }
    }
    if (entries.filter(([f]) => f.startsWith("blocks")).length > budget.items)
      warnings.push(`${label} 内容条数超预算 ${budget.items}`);
  }
  return { errors, warnings, placeholders };
}
