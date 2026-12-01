import fs from "node:fs";
import path from "node:path";
import { load, writeJSON, at } from "./workdir.mjs";
import { render, noteOf } from "./render.mjs";
import { openHTML } from "./browser.mjs";
/** 在浏览器中测量文字、实际换行和图片几何。 */
async function inspect(page, slide, theme, canvas, cdp) {
  const result = await page.evaluate(
    ({ slide, canvas }) => {
      const root = document.querySelector(".slide.active"),
        origin = root.getBoundingClientRect(),
        issues = [],
        boxes = [],
        images = [];
      const rect = (el) => {
        const r = el.getBoundingClientRect();
        return {
          x: r.x - origin.x,
          y: r.y - origin.y,
          w: r.width,
          h: r.height,
        };
      };
      const elements = [...root.querySelectorAll("[data-path]")].filter(
        (el) =>
          getComputedStyle(el).visibility !== "hidden" &&
          el.getClientRects().length
      );
      const color = (c) => {
        const nums = c.match(/[\d.]+/g);
        return nums?.length >= 3
          ? nums
              .slice(0, 3)
              .map((n) =>
                Math.round(+n)
                  .toString(16)
                  .padStart(2, "0")
              )
              .join("")
              .toUpperCase()
          : "000000";
      };
      for (const el of elements) {
        const p = el.dataset.path,
          r = rect(el),
          s = getComputedStyle(el);
        const runs = [];
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        let n;
        while ((n = walker.nextNode())) {
          const style = getComputedStyle(n.parentElement);
          // 文字里的换行拆成多个 run，PPTX 里用 breakLine 保留
          const pieces = n.textContent.split("\n");
          pieces.forEach((piece, k) =>
            runs.push({
              text: piece,
              bold: Number(style.fontWeight) >= 600,
              color: color(style.color),
              breakLine: k < pieces.length - 1,
            })
          );
        }
        // PPTX 文本框用内容框（扣掉内边距和边框），否则带竖线的引言会压线
        const px = (v) => parseFloat(v) || 0;
        const cl = px(s.borderLeftWidth) + px(s.paddingLeft), cr = px(s.borderRightWidth) + px(s.paddingRight);
        const ct = px(s.borderTopWidth) + px(s.paddingTop), cb = px(s.borderBottomWidth) + px(s.paddingBottom);
        const content = { x: r.x + cl, y: r.y + ct, w: Math.max(1, r.w - cl - cr), h: Math.max(1, r.h - ct - cb) };
        boxes.push({
          path: p,
          ...content,
          fontFamily: s.fontFamily.split(",")[0].replace(/["']/g, ""),
          fontSize: parseFloat(s.fontSize),
          bold: Number(s.fontWeight) >= 600,
          color: color(s.color),
          align: ["left", "center", "right"].includes(s.textAlign)
            ? s.textAlign
            : "left",
          valign: "top",
          lineHeight: parseFloat(s.lineHeight),
          runs,
        });
        if (
          r.x < -0.5 ||
          r.y < -0.5 ||
          r.x + r.w > canvas.w + 0.5 ||
          r.y + r.h > canvas.h + 0.5
        )
          issues.push({ kind: "out-of-canvas", slide, path: p });
        const range = document.createRange();
        range.selectNodeContents(el);
        const lines = [...range.getClientRects()];
        if (
          lines.some(
            (q) =>
              q.right > origin.right + 0.5 ||
              q.bottom > origin.bottom + 0.5 ||
              q.left < origin.left - 0.5 ||
              q.top < origin.top - 0.5
          )
        )
          issues.push({ kind: "out-of-canvas", slide, path: p });
        // 紧行距的大字，字形会略超出行框；超出量小于字号的 1/3 不算溢出（真溢出由容器检查、越界和重叠抓）
        const tol = Math.max(2, parseFloat(s.fontSize) * 0.34);
        if (
          el.scrollWidth > el.clientWidth + tol ||
          el.scrollHeight > el.clientHeight + tol
        ) {
          issues.push({
            kind: "overflow",
            slide,
            path: p,
            ratio: Math.max(
              el.scrollWidth / Math.max(1, el.clientWidth),
              el.scrollHeight / Math.max(1, el.clientHeight)
            ),
          });
          if (new Set(lines.map((q) => Math.round(q.top))).size === 1)
            issues.push({ kind: "truncated", slide, path: p });
        }
      }
      for (let i = 0; i < elements.length; i++)
        for (let j = i + 1; j < elements.length; j++) {
          const a = elements[i],
            b = elements[j];
          if (a.contains(b) || b.contains(a)) continue;
          const x = rect(a),
            y = rect(b);
          if (
            Math.min(x.x + x.w, y.x + y.w) - Math.max(x.x, y.x) > 1 &&
            Math.min(x.y + x.h, y.y + y.h) - Math.max(x.y, y.y) > 1
          )
            issues.push({
              kind: "overlap",
              slide,
              a: a.dataset.path,
              b: b.dataset.path,
            });
        }
      for (const el of root.querySelectorAll(
        "main,.block,figure,table,.column,.step,.stat-card,footer,.source-line"
      ))
        if (
          el.scrollWidth > el.clientWidth + 2 ||
          el.scrollHeight > el.clientHeight + 2
        )
          issues.push({
            kind: "overflow",
            slide,
            path:
              el.dataset.container ??
              el.querySelector("[data-path]")?.dataset.path ??
              "title",
            ratio: Math.max(
              el.scrollWidth / Math.max(1, el.clientWidth),
              el.scrollHeight / Math.max(1, el.clientHeight)
            ),
          });
      // 缺图/解码失败：满版背景图也要查（只是不作为 PPTX 独立图片）
      for (const el of root.querySelectorAll("img"))
        if (!el.complete || el.naturalWidth === 0)
          issues.push({ kind: "image-missing", slide, path: el.dataset.imagePath });
      for (const el of root.querySelectorAll("img:not([data-bake])")) {
        const p = el.dataset.imagePath;
        // 独立图片和文字不能叠：同一 figure 里的角标、说明是有意叠放，除外
        const own = el.closest("figure, .img-box");
        const ir = rect(el);
        for (const t of elements) {
          if (own?.contains(t)) continue;
          const tr = rect(t);
          if (
            Math.min(ir.x + ir.w, tr.x + tr.w) - Math.max(ir.x, tr.x) > 2 &&
            Math.min(ir.y + ir.h, tr.y + tr.h) - Math.max(ir.y, tr.y) > 2
          )
            issues.push({ kind: "overlap", slide, a: t.dataset.path, b: p });
        }
        images.push({
          path: p,
          src: el.dataset.src,
          ...rect(el),
          fit: el.dataset.fit ?? "contain",
        });
      }
      // 标题孤字：换行后最后一行只剩一两个字（如「各做一 / 件事」），不阻断，只提示作者在标题里写 \n 自己断行
      const hints = [];
      for (const el of root.querySelectorAll("h1.title")) {
        const range = document.createRange();
        range.selectNodeContents(el);
        const lines = [];
        for (const r of range.getClientRects()) {
          const last = lines.at(-1);
          if (last && Math.abs(last.top - r.top) < 4) last.right = Math.max(last.right, r.right);
          else lines.push({ top: r.top, left: r.left, right: r.right });
        }
        const fs = parseFloat(getComputedStyle(el).fontSize);
        if (lines.length > 1 && lines.at(-1).right - lines.at(-1).left < fs * 2.6)
          hints.push({ kind: "orphan", slide, path: el.dataset.path, text: el.textContent });
      }
      return { issues, boxes, images, hints };
    },
    { slide, canvas }
  );
  // CDP 返回实际参与绘制的字体；仅 computedStyle 不足以发现缺字回退。
  const { root } = await cdp.send("DOM.getDocument");
  const { nodeIds } = await cdp.send("DOM.querySelectorAll", {
    nodeId: root.nodeId,
    selector: ".slide.active [data-path]",
  });
  const declared = [
    theme.fonts.heading,
    theme.fonts.body,
    "PingFang SC",
    "Songti SC",
    "Hiragino Sans GB",
    "Arial Unicode MS",
  ];
  const norm = (s) => s.replace(/[\s_-]/g, "").toLowerCase();
  for (let i = 0; i < nodeIds.length; i++) {
    const { fonts } = await cdp.send("CSS.getPlatformFontsForNode", {
      nodeId: nodeIds[i],
    });
    const bad = fonts.filter(
      (f) =>
        f.glyphCount > 0 &&
        !declared.some(
          (d) =>
            norm(f.familyName).includes(norm(d)) ||
            norm(d).includes(norm(f.familyName))
        )
    );
    if (bad.length)
      result.issues.push({
        kind: "font-fallback",
        slide,
        // CDP 节点含隐藏元素，和 boxes 的下标对不上：直接读节点自己的 data-path
        path: await cdp
          .send("DOM.getAttributes", { nodeId: nodeIds[i] })
          .then(({ attributes: a }) => a[a.indexOf("data-path") + 1] ?? "title"),
        got: bad.map((f) => f.familyName).join(", "),
      });
  }
  return result;
}
/** 验证播放器按键、备注与缩放；测试失败也阻断导出。 */
async function playerChecks(page, canvas, count) {
  await page.goto(page.url().split(/[?#]/)[0]);
  const errors = [];
  const current = () => page.locator(".slide.active").getAttribute("data-id");
  await page.keyboard.press("Home");
  const first = await current();
  if (count > 1) {
    for (const key of ["ArrowRight", "Space", "PageDown"]) {
      await page.keyboard.press("Home");
      await page.keyboard.press(key);
      if ((await current()) === first) errors.push(`${key} 无法翻页`);
    }
    await page.keyboard.press("End");
    const last = await current();
    for (const key of ["ArrowLeft", "PageUp"]) {
      await page.keyboard.press("End");
      await page.keyboard.press(key);
      if ((await current()) === last) errors.push(`${key} 无法向前翻页`);
    }
    await page.keyboard.press("Home");
    if ((await current()) !== first) errors.push("Home 无法回首页");
  }
  await page.keyboard.press("n");
  if (!(await page.locator("#notes").isVisible()))
    errors.push("N 无法打开备注");
  for (const width of [1920, 1280, 768]) {
    await page.setViewportSize({
      width,
      height: Math.round((width * canvas.h) / canvas.w) + 200,
    });
    // 等 resize 事件处理完、重新缩放后再量
    await page.waitForTimeout(150);
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    const ok = await page.evaluate(() => {
      const r = document.querySelector(".slide.active").getBoundingClientRect(),
        n = document.querySelector("#notes").getBoundingClientRect();
      return (
        r.left >= -0.5 &&
        r.right <= innerWidth + 0.5 &&
        r.top >= -0.5 &&
        r.bottom <= n.top + 0.5 &&
        document.documentElement.scrollWidth <= innerWidth
      );
    });
    if (!ok) errors.push(`视口 ${width} 缩放溢出`);
  }
  await page.keyboard.press("n");
  if (await page.locator("#notes").isVisible()) errors.push("N 无法关闭备注");
  return errors;
}
/** 分级收敛只写 fit；成功才生成截图与几何，失败给出改稿请求。 */
export async function check(work, opts = {}) {
  const { deck, p, config } = load(work),
    out = opts.out ?? p.build,
    fit = {};
  const initial = render(work, { out, fit }),
    { canvas, theme } = initial;
  let session;
  try {
    session = await openHTML(path.join(out, "slides.html"), canvas);
  } catch (error) {
    const report = {
      passed: false,
      rounds: 0,
      issues: [],
      fit,
      interactions: [error.message],
    };
    writeJSON(path.join(out, "fit.json"), fit);
    writeJSON(path.join(out, "check.json"), report);
    writeJSON(path.join(out, "fix-requests.json"), []);
    for (const file of ["layout.json", "slides.pdf", "slides.pptx"])
      fs.rmSync(path.join(out, file), { force: true });
    return report;
  }
  const { browser, page } = session;
  const allIssues = [],
    hints = [],
    measured = [];
  let rounds = 0;
  try {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("DOM.enable");
    await cdp.send("CSS.enable");
    for (let i = 0; i < deck.slides.length; i++) {
      const slide = deck.slides[i];
      await page.evaluate((i) => window.showSlide(i), i);
      // 收敛顺序：主题变体 → 收紧间距 → 字号按档降到下限。内容块一律不删（删了等于悄悄丢字）
      const candidates = [{}];
      let step = { ...candidates.at(-1) };
      for (const variant of theme.variants?.[slide.layout] ?? []) {
        step = { ...step, variant };
        candidates.push(step);
      }
      step = { ...step, tight: true };
      candidates.push(step);
      for (let scale = 0.96; scale >= theme.minScale - 0.001; scale -= 0.04)
        candidates.push({ ...step, scale: +scale.toFixed(2) });
      if (candidates.at(-1).scale !== theme.minScale)
        candidates.push({ ...step, scale: theme.minScale });
      let result;
      for (const candidate of candidates) {
        fit[slide.id] = candidate;
        render(work, { out, fit });
        await page.reload();
        await page.evaluate(async (i) => {
          window.showSlide(i);
          await document.fonts.ready;
          await Promise.all(
            [...document.images].map((i) => i.decode().catch(() => {}))
          );
        }, i);
        rounds++;
        result = await inspect(page, slide.id, theme, canvas, cdp);
        if (!result.issues.length) break;
      }
      allIssues.push(...result.issues);
      hints.push(...(result.hints ?? []));
      measured.push({
        id: slide.id,
        bg: `bg/${String(i + 1).padStart(2, "0")}.png`,
        boxes: result.boxes,
        images: result.images,
        note: noteOf(deck, slide, config),
      });
    }
    const interactions = await playerChecks(page, canvas, deck.slides.length);
    const report = {
      passed: !allIssues.length && !interactions.length,
      rounds,
      issues: allIssues,
      fit,
      interactions,
      hints,
    };
    writeJSON(path.join(out, "fit.json"), fit);
    writeJSON(path.join(out, "check.json"), report);
    if (!report.passed) {
      // 改稿建议：按页+字段去重；自动生成的字段（页码、页脚、出处行、配置）换成对面那个内容字段
      const derived = (f) => !f || /^(page|refs|sample_data|config\.)/.test(f) || /\.sample$/.test(f);
      const seen = new Map();
      for (const issue of allIssues) {
        const slide = deck.slides.find((s) => s.id === issue.slide);
        let field = issue.path ?? issue.a;
        if (derived(field)) field = issue.b;
        if (derived(field) || !slide) continue;
        const key = slide.id + "|" + field;
        if (seen.has(key)) continue;
        const current = at(slide, field);
        const text = typeof current === "string" ? current : JSON.stringify(current ?? "");
        const heading = /^(title|kicker)$/.test(field);
        const crowded = issue.kind === "overflow" || /^(page|config\.footer|refs)$/.test(issue.b ?? "");
        seen.set(key, {
          slide: slide.id,
          path: field,
          current: text,
          maxChars: Math.max(6, Math.floor([...text].length / Math.max(1.15, issue.ratio ?? 1.3))),
          action: heading || deck.pages_fixed ? "缩短" : crowded ? "拆成两页" : "缩短",
        });
      }
      const fixes = [...seen.values()];
      writeJSON(path.join(out, "fix-requests.json"), fixes);
      for (const file of ["layout.json", "slides.pdf", "slides.pptx"])
        fs.rmSync(path.join(out, file), { force: true });
      for (const dir of ["shots", "bg", "images"])
        fs.rmSync(path.join(out, dir), { recursive: true, force: true });
      return report;
    }
    fs.rmSync(path.join(out, "fix-requests.json"), { force: true });
    for (const dir of ["shots", "bg", "images"]) {
      fs.rmSync(path.join(out, dir), { recursive: true, force: true });
      fs.mkdirSync(path.join(out, dir));
    }
    render(work, { out, fit });
    await page.goto(page.url().split(/[?#]/)[0] + "?capture=1");
    await page.setViewportSize({ width: canvas.w, height: canvas.h });
    await page.evaluate(async () => {
      await document.fonts.ready;
      await Promise.all(
        [...document.images].map((i) => i.decode().catch(() => {}))
      );
    });
    for (let i = 0; i < deck.slides.length; i++) {
      await page.evaluate((i) => window.showSlide(i), i);
      const name = String(i + 1).padStart(2, "0") + ".png";
      await page.screenshot({ path: path.join(out, "shots", name) });
      const images = page.locator(".slide.active img:not([data-bake])");
      await page.evaluate(() => document.body.classList.add("hide-text"));
      for (let j = 0; j < measured[i].images.length; j++) {
        // 浏览器截图保留 SVG/WebP 的实际显示，也避免 Office 外部解码差异。
        await images.nth(j).screenshot({
          path: path.join(out, "images", `${measured[i].id}-${j}.png`),
        });
      }
      await page.evaluate(() => document.body.classList.remove("hide-text"));
      await page.evaluate(() => document.body.classList.add("background-only"));
      await page.screenshot({ path: path.join(out, "bg", name) });
      await page.evaluate(() =>
        document.body.classList.remove("background-only")
      );
    }
    writeJSON(path.join(out, "layout.json"), {
      deck_rev: deck.rev,
      canvas,
      slides: measured,
    });
    return report;
  } finally {
    await browser.close();
  }
}
