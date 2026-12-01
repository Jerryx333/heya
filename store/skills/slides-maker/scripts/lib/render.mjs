import fs from "node:fs";
import path from "node:path";
import { ROOT, load, readJSON, esc, substitute, imageData, texts } from "./workdir.mjs";
import { assignSlots } from "./lint.mjs";

/** 普通文字只解释三种内联标记：【待补】、[[出处]]、**重点**。 */
export function rich(value) {
  return esc(value).replace(
    /(【待补(?:[：:][^】]*)?】)|(\[\[([^\]]+)\]\])|(\*\*([\s\S]+?)\*\*)/g,
    (_, placeholder, ref, id, em, strong) =>
      placeholder
        ? `<span class="placeholder">${placeholder}</span>`
        : ref
        ? `<sup class="citation">${id}</sup>`
        : `<strong${/^风险[：:]/.test(strong) ? ' class="risk"' : ""}>${strong}</strong>`
  );
}

/** 一页的出处行：refs 加上标题、眉题、正文里的 [[出处]]，按文件合并成「文件 §10、§11」。
 *  逐个文字字段找标记；不能把整页 JSON 串起来找，否则表格的 [["…","…"]] 会被当成出处原样打印。 */
export function sourceLineOf(deck, s, config) {
  const marked = texts({ title: s.title, kicker: s.kicker, blocks: s.blocks }).flatMap(([, v]) =>
    [...substitute(v, config).matchAll(/\[\[([^\]]+)\]\]/g)].map((m) => m[1])
  );
  const byFile = new Map();
  for (const id of new Set([...(s.refs ?? []), ...marked])) {
    const r = deck.sources?.find((r) => r.id === id);
    // 定位里「 · 」后面的细节（段落号）省掉
    const file = r ? r.file : "", loc = r ? r.locator.split(" · ")[0] : id;
    byFile.set(file, [...(byFile.get(file) ?? []), loc]);
  }
  return [...byFile].map(([file, locs]) => `${file} ${locs.join("、")}`.trim()).join("　");
}

/** 演讲备注：deck.cite === "notes" 时在备注末尾附出处（网页 N 备注、PPTX 备注同一份）。 */
export function noteOf(deck, s, config) {
  const note = substitute(s.note ?? "", config).trim();
  if (deck.cite !== "notes") return note;
  const line = sourceLineOf(deck, s, config);
  return [note, line && `出处：${line}`].filter(Boolean).join("\n");
}

// 这些版式里 fit=cover 的图片当满版背景（烘进 PPTX 底图，不单独成对象）
const BG_LAYOUTS = new Set(["cover", "section", "closing", "image-full"]);

/** 单个块的 HTML；每个独立文字框带 data-path，与 deck.json 字段一一对应。 */
function blockHTML(b, p, t, work) {
  const list = (items, key) =>
    `<ul class="list${items.length > 4 ? " many" : ""}">${items
      .map((v, i) => `<li>${t(`${p}.${key}[${i}]`, v, "p")}</li>`)
      .join("")}</ul>`;
  switch (b.kind) {
    case "text":
      return t(p + ".body", b.body, "p", "body-text");
    case "bullets":
      return list(b.items, "items");
    case "stat":
      return `<div class="stat-row" style="--n:${b.items.length}">${b.items
        .map(
          (v, i) =>
            `<div class="stat-card">${t(`${p}.items[${i}].value`, v.value, "div", "stat-value")}${t(
              `${p}.items[${i}].label`,
              v.label,
              "p",
              "stat-label"
            )}</div>`
        )
        .join("")}</div>`;
    case "steps":
      return `<ol class="step-row" style="--n:${b.items.length}">${b.items
        .map(
          (v, i) =>
            `<li class="step"><span class="step-no" aria-hidden="true">${String(i + 1).padStart(2, "0")}</span>${t(
              `${p}.items[${i}].title`,
              v.title,
              "h3",
              "step-title"
            )}${t(`${p}.items[${i}].body`, v.body, "p", "step-body")}</li>`
        )
        .join("")}</ol>`;
    case "compare":
      return `<div class="compare-row">${["left", "right"]
        .map(
          (k) =>
            `<div class="column column-${k}">${t(`${p}.${k}.title`, b[k].title, "h3", "column-title")}${list(
              b[k].items,
              `${k}.items`
            )}</div>`
        )
        .join("")}</div>`;
    case "image":
      return `<figure class="figure fit-${b.fit ?? "contain"}"><div class="img-box"><img data-image-path="${p}.src" data-src="${esc(
        b.src
      )}" data-fit="${b.fit ?? "contain"}" src="${imageData(work, b.src)}" alt=""/>${
        b.sample ? `<span class="image-sample text" data-path="${p}.sample">示例数据</span>` : ""
      }</div>${t(p + ".caption", b.caption, "figcaption", "caption")}</figure>`;
    case "quote":
      return `<blockquote>${t(p + ".body", b.body, "p", "quote-body")}${t(p + ".by", b.by, "p", "quote-by")}</blockquote>`;
    case "table":
      return `<table><thead><tr>${b.head
        .map((v, i) => `<th>${t(`${p}.head[${i}]`, v, "div")}</th>`)
        .join("")}</tr></thead><tbody>${b.rows
        .map((row, i) => `<tr>${row.map((v, j) => `<td>${t(`${p}.rows[${i}][${j}]`, v, "div")}</td>`).join("")}</tr>`)
        .join("")}</tbody></table>`;
    default:
      throw new Error(`未知块 ${b.kind}，请先 lint。`);
  }
}

/** 封面/结尾页的身份信息块：空值不画。 */
function identityHTML(config, t, layout) {
  const lines = [
    t("config.team", [config.team, config.organization].filter(Boolean).join(" / "), "div", "id-team"),
    t("config.members", config.members?.length ? "成员：" + config.members.join("、") : "", "div", "id-line"),
    t("config.contact", layout === "closing" && config.contact ? "联系：" + config.contact : "", "div", "id-line"),
    t("config.demo_url", layout === "closing" ? config.demo_url : "", "div", "id-line id-url"),
    t("config.date", layout === "cover" ? config.date : "", "div", "id-line"),
  ].join("");
  return lines ? `<div class="identity">${lines}</div>` : "";
}

/** deck+config+主题 → 离线单文件播放器；收敛参数（fit）只改变展示，不改内容。 */
export function render(work, opts = {}) {
  const { p, deck, config } = load(work);
  const out = opts.out ?? p.build;
  fs.mkdirSync(out, { recursive: true });
  const theme = readJSON(path.join(ROOT, "themes", deck.theme, "theme.json"));
  const css =
    fs.readFileSync(path.join(ROOT, "themes/base.css"), "utf8") +
    "\n" +
    fs.readFileSync(path.join(ROOT, "themes", deck.theme, "theme.css"), "utf8");
  const h = deck.aspect === "24:9" ? 720 : 1080;
  const total = String(deck.slides.length).padStart(2, "0");

  const slides = deck.slides
    .map((s, i) => {
      const fit = opts.fit?.[s.id] ?? {};
      const spec = readJSON(path.join(ROOT, "layouts", s.layout + ".json"));
      const slots = assignSlots(s.blocks, spec.slots) ?? [];
      const t = (key, value, tag = "div", cls = "") => {
        const v = substitute(value ?? "", config).trim();
        return v ? `<${tag} data-path="${key}" class="text ${cls}">${rich(v)}</${tag}>` : "";
      };
      // deck.cite === "notes"：出处不给观众看，只进演讲备注（HTML 备注与 PPTX 备注）
      const sourceLine = deck.cite === "notes" ? "" : sourceLineOf(deck, s, config);

      let bg = "";
      const blocks = [];
      s.blocks.forEach((b, j) => {
        if (fit.dropped?.includes(`blocks[${j}]`)) return;
        if (!bg && b.kind === "image" && b.fit === "cover" && BG_LAYOUTS.has(s.layout)) {
          bg = `<div class="bgimg"><img data-bake="1" data-image-path="blocks[${j}].src" data-src="${esc(
            b.src
          )}" data-fit="cover" src="${imageData(work, b.src)}" alt=""/></div>`;
          if (b.sample) bg += `<span class="image-sample bg-sample text" data-path="blocks[${j}].sample">示例数据</span>`;
          // 背景图的说明文字照样排进正文区，参与测量和检查，不能丢
          if (b.caption)
            blocks.push(`<div class="block b-text bg-caption" data-container="blocks[${j}]">${t(`blocks[${j}].caption`, b.caption, "p", "caption")}</div>`);
          return;
        }
        blocks.push(
          `<div class="block b-${b.kind}" data-container="blocks[${j}]" data-optional="${!!slots[j]?.optional}">${blockHTML(
            b,
            `blocks[${j}]`,
            t,
            work
          )}</div>`
        );
      });
      // 左图右文：图片占左格，其余块收进右侧纵向容器，正文区高度固定、图片在格内等比缩放
      if (s.layout === "image-left") {
        const imgIdx = blocks.findIndex((b) => b.includes(" b-image\""));
        if (imgIdx >= 0) {
          const [img] = blocks.splice(imgIdx, 1);
          const side = blocks.splice(0).join("");
          blocks.push(img, side ? `<div class="side">${side}</div>` : "");
        }
      }
      const hero = ["cover", "closing"].includes(s.layout);
      const titleKey = s.title ? "title" : "config.title";
      const titleVal = s.title || (s.layout === "cover" ? config.title : "");
      const classes = ["slide", `L-${s.layout}`, fit.variant, fit.tight && "tight", bg && "has-bg", blocks.length ? "" : "no-body"]
        .filter(Boolean)
        .join(" ");
      return `<section class="${classes}" data-id="${esc(s.id)}" data-layout="${s.layout}" data-aspect="${
        deck.aspect
      }" style="--s:${fit.scale ?? 1}"><div class="decor"></div>${bg}<header class="chrome">${t(
        "config.organization",
        // 顶栏每页都有：单位还是【待补】时不在顶栏重复，封面/结尾的身份信息里照样标出
        hero || /^【待补(?:[：:][^】]*)?】$/.test((config.organization ?? "").trim()) ? "" : config.organization,
        "div",
        "organization"
      )}${
        config.logo
          ? `<img class="logo" data-image-path="config.logo" data-src="${esc(config.logo)}" data-fit="contain" src="${imageData(
              work,
              config.logo
            )}" alt=""/>`
          : ""
      }${t("sample_data", s.sample_data ? theme.sampleBadge : "", "div", "sample-badge")}</header><div class="frame"><div class="heading">${t(
        "kicker",
        s.kicker,
        "p",
        "kicker"
      )}${t(titleKey, titleVal, "h1", "title")}</div><main>${blocks.join("")}${
        hero ? identityHTML(config, t, s.layout) : ""
      }</main></div><footer>${t("config.footer", config.footer, "span", "foot-note")}${t(
        "refs",
        sourceLine,
        "span",
        "source-line"
      )}<span class="spacer"></span>${t("page", `${String(i + 1).padStart(2, "0")} / ${total}`, "span", "page-number")}</footer></section>`;
    })
    .join("\n");

  const notes = deck.slides.map((s) => noteOf(deck, s, config));
  const html = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(
    config.title || deck.slides[0]?.title || "演示稿"
  )}</title><style>:root{--w:1920px;--h:${h}px;--heading:"${theme.fonts.heading}";--body:"${theme.fonts.body}"}
${css}
@page{size:1920px ${h}px;margin:0}</style><body class="theme-${deck.theme}"><div id="stage">${slides}</div><nav><button id="prev">← 上一页</button><span id="counter"></span><button id="next">下一页 →</button><span class="hint">F 全屏 · N 备注</span></nav><aside id="notes" hidden></aside><script>
const notes=${JSON.stringify(notes).replace(/</g, "\\u003c")};const H=${h};
const slides=[...document.querySelectorAll('.slide')];let index=0;
const capture=new URLSearchParams(location.search).has('capture');if(capture)document.body.classList.add('capture');
function resize(){const n=document.querySelector('#notes');const reserve=capture?0:(n.hidden?52:180);
const scale=Math.min(innerWidth/1920,(innerHeight-reserve)/H);const st=document.querySelector('#stage');
st.style.transform='scale('+scale+')';st.style.left=(innerWidth-1920*scale)/2+'px';st.style.top=Math.max(0,(innerHeight-reserve-H*scale)/2)+'px';}
window.showSlide=function(n){index=Math.max(0,Math.min(slides.length-1,n));slides.forEach((s,i)=>s.classList.toggle('active',i===index));
document.querySelector('#counter').textContent=(index+1)+' / '+slides.length;document.querySelector('#notes').textContent=notes[index]||'本页暂无备注';
if(!capture)history.replaceState(null,'','#'+(index+1));resize();};
document.querySelector('#prev').onclick=()=>showSlide(index-1);document.querySelector('#next').onclick=()=>showSlide(index+1);
addEventListener('keydown',async e=>{const k=e.key;
if(['ArrowRight','PageDown',' ','ArrowLeft','PageUp','Home','End'].includes(k))e.preventDefault();
if(['ArrowRight','PageDown',' '].includes(k))showSlide(index+1);if(['ArrowLeft','PageUp'].includes(k))showSlide(index-1);
if(k==='Home')showSlide(0);if(k==='End')showSlide(slides.length-1);
if(k.toLowerCase()==='n'&&!capture){const n=document.querySelector('#notes');n.hidden=!n.hidden;resize();}
if(k.toLowerCase()==='f'){try{if(document.fullscreenElement)await document.exitFullscreen();else await document.documentElement.requestFullscreen();}catch{}}});
addEventListener('resize',resize);showSlide(capture?0:(Number(location.hash.slice(1))||1)-1);
</script></body></html>`;
  fs.writeFileSync(path.join(out, "slides.html"), html);
  return { out, canvas: { w: 1920, h }, theme };
}
