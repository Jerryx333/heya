import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { ROOT, load, writeJSON, saveDeck, readJSON } from "./lib/workdir.mjs";
import { lint, assignSlots } from "./lib/lint.mjs";
import { render } from "./lib/render.mjs";
import { ingest } from "./lib/ingest.mjs";
import { proofPack, proofApply } from "./lib/proof.mjs";
import { requireDependency } from "./lib/dependencies.mjs";

try {
  requireDependency.resolve("pptxgenjs");
} catch (error) {
  if (error.code !== "MODULE_NOT_FOUND") throw error;
  console.error("缺少测试依赖，请先运行一次 scripts/slides build <工作目录> 或安装依赖后再试。");
  process.exit(1);
}
const { pptx } = await import("./lib/pptx.mjs");
/** 无浏览器回归：真实文件、来源、校对冲突和版本拒绝路径。 */
const temp = fs.mkdtempSync(
  path.join(process.env.TMPDIR || os.tmpdir(), "slides-unit-")
);
try {
  const work = path.join(temp, "work");
  fs.cpSync(path.join(ROOT, "references/examples/demo"), work, {
    recursive: true,
  });
  assert.equal(lint(work).errors.length, 0);
  assert.equal(lint(work).placeholders.length, 3);
  const spec = readJSON(path.join(ROOT, "layouts/cover.json"));
  assert.equal(
    assignSlots([{ kind: "text", body: "重要主张" }], spec.slots)[0].name,
    "main"
  );
  let { deck } = load(work);
  const base = deck.rev;
  saveDeck(work, deck, base);
  assert.equal(load(work).deck.rev, base + 1);
  assert.throws(() => saveDeck(work, deck, base), /已被修改/);
  const source = path.join(temp, "source.md");
  fs.writeFileSync(
    source,
    "# 来源标题\n\n原文记录客流 1280，比例 18%。\n\n|项目|说明|\n|口径|每日|\n"
  );
  const refs = ingest(work, source);
  assert.equal(refs.length, 3);
  assert.match(
    fs.readFileSync(path.join(work, "source/source.md"), "utf8"),
    /§3/
  );
  deck = load(work).deck;
  deck.slides[0].title = "客流 1280，比例 18%[[s2]]";
  writeJSON(path.join(work, "deck.json"), deck);
  assert.equal(lint(work).errors.length, 0);
  deck.slides[0].title = "客流 987654";
  writeJSON(path.join(work, "deck.json"), deck);
  assert.ok(lint(work).errors.some((e) => e.includes("无出处数字")));
  deck.slides[0].title = "【待补：987654】 {{unknown}}";
  writeJSON(path.join(work, "deck.json"), deck);
  assert.ok(lint(work).errors.some((e) => e.includes("未知配置")));
  assert.ok(!lint(work).errors.some((e) => e.includes("无出处数字")));
  deck.slides[0].title = "**重点**与【待补：负责人】";
  deck.slides[0].note = "请由 {{team}} 说明";
  writeJSON(path.join(work, "deck.json"), deck);
  const rendered = render(work);
  const html = fs.readFileSync(path.join(rendered.out, "slides.html"), "utf8");
  assert.ok(html.includes("<strong>重点</strong>"));
  assert.ok(html.includes("data:image/svg+xml;base64,"));
  assert.ok(!html.includes("{{team}}"));
  assert.ok(html.includes('data-path="blocks[0].items[2].body"'));
  {
    // 表格 rows 是二维数组：页脚出处行不能把 [["…\n…"]] 当成出处原样打印；cite=notes 时出处只进备注
    const w2 = path.join(temp, "cite");
    fs.cpSync(work, w2, { recursive: true });
    const d2 = load(w2).deck;
    d2.sources = [{ id: "r1", file: "原文", locator: "第3行", excerpt: "示例" }];
    d2.slides = [{ id: "t1", layout: "table", title: "表格", refs: ["r1"],
      blocks: [{ kind: "table", head: ["甲", "乙"], rows: [["一\n二", "三\n四"]] }] }];
    writeJSON(path.join(w2, "deck.json"), d2);
    let h2 = fs.readFileSync(path.join(render(w2).out, "slides.html"), "utf8");
    assert.match(h2, /class="text source-line">原文 第3行</);
    assert.ok(!/source-line">[^<]*\\n/.test(h2));
    d2.cite = "notes";
    writeJSON(path.join(w2, "deck.json"), d2);
    assert.equal(lint(w2).errors.length, 0);
    h2 = fs.readFileSync(path.join(render(w2).out, "slides.html"), "utf8");
    assert.ok(!h2.includes("text source-line"));
    assert.ok(h2.includes("出处：原文 第3行"));
  }
  const pack = proofPack(work),
    dir = path.dirname(pack),
    manifest = readJSON(path.join(dir, "manifest.json"));
  const reply = path.join(dir, "reply.md");
  fs.writeFileSync(
    reply,
    '```json\n{"bad":true}\n```\n```json\n' +
      JSON.stringify({ verdict: "pass", checked: [], findings: [] }) +
      "\n```"
  );
  let result = proofApply(work, reply);
  assert.equal(result.verdict, "insufficient");
  assert.equal(result.missing.length, manifest.paths.length);
  fs.writeFileSync(
    reply,
    "```json\n" +
      JSON.stringify({
        verdict: "changes",
        checked: manifest.paths,
        findings: [
          {
            at: "s01-cover.title",
            kind: "其他",
            exact: "重点",
            suggestion: "核心",
            reason: "措辞",
          },
          {
            at: "s01-cover.title",
            kind: "其他",
            exact: "不存在的原文",
            suggestion: "不要覆盖",
            reason: "冲突",
          },
        ],
      }) +
      "\n```"
  );
  result = proofApply(work, reply);
  assert.equal(result.applied.length, 1);
  assert.equal(result.conflicts.length, 1);
  assert.match(load(work).deck.slides[0].title, /核心/);
  writeJSON(path.join(work, "build/layout.json"), { deck_rev: -1 });
  await assert.rejects(() => pptx(work), /先 build/);
  // 构建锁：空锁、坏内容当作状态不明（不提示删锁），活进程让人等，已退出的进程才提示手动删；锁都原样保留
  const lockFile = path.join(work, ".slides-build.lock");
  const slides = path.join(ROOT, "scripts/slides");
  const tryPdf = () => spawnSync(process.execPath, [slides, "pdf", work], { encoding: "utf8" }).stderr;
  const dead = spawnSync(process.execPath, ["-e", ""]).pid;
  for (const [content, pattern] of [["", /锁状态无法确认/], ["0 x", /锁状态无法确认/], ["abc", /锁状态无法确认/], ["2147483648 big", /锁状态无法确认/],
    [`${process.pid} live`, /已有命令在写 build\/（进程 \d+）/], [`${dead} gone`, /已经不在了.*手动删掉/]]) {
    fs.writeFileSync(lockFile, content);
    const err = tryPdf();
    assert.match(err, pattern, `锁内容 ${JSON.stringify(content)}`);
    if (pattern.source.includes("无法确认")) assert.doesNotMatch(err, /删掉/);
    assert.equal(fs.readFileSync(lockFile, "utf8"), content);
  }
  fs.rmSync(lockFile);
  console.log(
    "静态回归：15 组断言通过（来源、数字、配置、槽位、版本、离线 HTML、出处行/备注出处、校对覆盖/冲突、PPTX 版本拒绝、构建锁）"
  );
} finally {
  fs.rmSync(temp, { recursive: true, force: true });
}
