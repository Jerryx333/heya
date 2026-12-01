import fs from "node:fs";
import path from "node:path";
import {
  ROOT,
  load,
  texts,
  writeJSON,
  readJSON,
  saveDeck,
  at,
  substitute,
  CONFIG_KEYS,
} from "./workdir.mjs";
/** 枚举全部原稿与配置文字，配置覆盖也纳入审阅。 */
function entries(deck, config) {
  return [
    ...deck.slides.flatMap((s) =>
      texts(s).map(([p, t]) => [`${s.id}.${p}`, t])
    ),
    ...Object.entries(config)
      .filter(([k, v]) => k !== "logo" && (Array.isArray(v) ? v.length : !!v))
      .map(([k, v]) => [`config.${k}`, Array.isArray(v) ? v.join(" · ") : v]),
  ];
}
/** 创建可直接交给另一家模型或另一个人的逐字校对包。 */
export function proofPack(work) {
  const { p, deck, config } = load(work),
    root = path.join(p.root, "proof");
  fs.mkdirSync(root, { recursive: true });
  const n =
    1 +
    Math.max(
      0,
      ...fs
        .readdirSync(root)
        .filter((n) => /^round-\d+$/.test(n))
        .map((n) => +n.slice(6))
    );
  const dir = path.join(root, `round-${n}`);
  fs.mkdirSync(dir);
  const all = entries(deck, config);
  const placeholders = all.flatMap(([p, t]) =>
    (t.match(/【待补(?:[：:][^】]*)?】/g) ?? []).map((v) => `${p}: ${v}`)
  );
  const template = fs.readFileSync(
    path.join(ROOT, "references/proof-prompt.md"),
    "utf8"
  );
  const text =
    template +
    `\n\n## 本轮信息\n轮次：${n}；deck_rev：${deck.rev}\n\n## 全部文字（checked 必须逐项覆盖）\n` +
    all
      .map(
        ([p, t]) =>
          `${p}: ${t}${
            substitute(t, config) !== t
              ? `\n  配置替换后：${substitute(t, config)}`
              : ""
          }`
      )
      .join("\n\n") +
    `\n\n## 相关来源原文\n` +
    (deck.sources ?? [])
      .map((s) => `### [[${s.id}]] ${s.file} · ${s.locator}\n${s.excerpt}`)
      .join("\n\n") +
    `\n\n## 待补清单\n${placeholders.join("\n") || "无"}\n\n## 数字清单\n` +
    all
      .filter(([, t]) => /\d/.test(t))
      .map(([p, t]) => `${p}: ${t}`)
      .join("\n") +
    "\n";
  fs.writeFileSync(path.join(dir, "说明.md"), text);
  writeJSON(path.join(dir, "manifest.json"), {
    deck_rev: deck.rev,
    paths: all.map(([p]) => p),
    entries: Object.fromEntries(all),
  });
  return path.join(dir, "说明.md");
}
/** 取最后一个 JSON 块，覆盖检查与精确替换后记录完整审计。 */
export function proofApply(work, replyFile) {
  const { deck, config } = load(work),
    // 相对路径先按工作目录找（帮助里写的就是 proof/round-N/reply.md），找不到再按当前目录
    file = fs.existsSync(path.resolve(work, replyFile)) ? path.resolve(work, replyFile) : path.resolve(replyFile),
    dir = path.dirname(file);
  if (
    !/^round-\d+$/.test(path.basename(dir)) ||
    !fs.existsSync(path.join(dir, "manifest.json"))
  )
    throw new Error(
      "回复文件须放在 proof/round-N/reply.md，请先 proof-pack 再保存评审回复。"
    );
  const blocks = [
    ...fs.readFileSync(file, "utf8").matchAll(/```json\s*\n?([\s\S]*?)```/gi),
  ];
  if (!blocks.length)
    throw new Error("回复缺少 json 代码块，请让评审最后返回 ProofReply。");
  let reply;
  try {
    reply = JSON.parse(blocks.at(-1)[1]);
  } catch {
    throw new Error("最后一个 json 代码块格式错误，请修正为合法 ProofReply。");
  }
  if (
    !["pass", "changes", "insufficient"].includes(reply.verdict) ||
    !Array.isArray(reply.checked) ||
    !reply.checked.every((p) => typeof p === "string") ||
    !Array.isArray(reply.findings) ||
    !reply.findings.every(
      (f) =>
        f &&
        ["at", "exact", "reason"].every((k) => typeof f[k] === "string") &&
        f.exact.length > 0 &&
        ["错字", "数字", "无依据", "出处", "待补", "其他"].includes(f.kind) &&
        (f.suggestion === undefined || typeof f.suggestion === "string")
    )
  )
    throw new Error(
      "ProofReply 字段不符合 types.d.ts，请修正 verdict、checked 和 findings。"
    );
  const manifest = readJSON(path.join(dir, "manifest.json"));
  const expected = [
      ...new Set([...manifest.paths, ...entries(deck, config).map(([p]) => p)]),
    ],
    missing = expected.filter((p) => !reply.checked.includes(p)),
    conflicts = [],
    applied = [],
    unresolved = [];
  for (const f of reply.findings) {
    if (!expected.includes(f.at)) {
      conflicts.push({ ...f, reason: "未知文字路径" });
      continue;
    }
    if (f.suggestion === undefined) {
      unresolved.push(f);
      continue;
    }
    if (f.at.startsWith("config.")) {
      conflicts.push({
        ...f,
        reason: "配置由用户维护，请手动修改 config.json 后重新校对",
      });
      continue;
    }
    const slide = deck.slides.find((s) => f.at.startsWith(s.id + "."));
    const field = slide ? f.at.slice(slide.id.length + 1) : "";
    const current = slide ? at(slide, field) : undefined;
    if (typeof current !== "string" || !current.includes(f.exact)) {
      conflicts.push({ ...f, reason: "当前文字不含 exact，保留用户修改" });
      continue;
    }
    at(slide, field, current.replace(f.exact, f.suggestion));
    applied.push(f);
  }
  const result = {
    verdict:
      missing.length || conflicts.length || unresolved.length
        ? "insufficient"
        : reply.verdict,
    checked: reply.checked,
    missing,
    conflicts,
    unresolved,
    applied,
    base_rev: deck.rev,
    result_rev: deck.rev + 1,
  };
  writeJSON(path.join(dir, "applied.json"), result);
  saveDeck(work, deck, deck.rev);
  return result;
}
