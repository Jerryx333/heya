#!/usr/bin/env node
// HTML 海报 → 印刷 PDF + 整页 PNG + 小预览 + 全文文本，并检查字高、出界、安全区。
//
// 用法：
//   node export_poster.mjs --html 海报.html --out 输出/海报-v1 --width-mm 800 --height-mm 1800
//        [--bleed-mm 3] [--safe-mm 15] [--min-ink-mm 20] [--selector .poster]
//        [--preview-width 1600] [--png-dpr 1] [--mode both|pdf|png|check]
//
// 约定：
//   - HTML 按"成品尺寸 + 两边出血"排版（例如 800×1800 mm 加 3 mm 出血 → 806×1806 mm），单位用 mm；
//     文字和 logo 放在离成品边至少 safe-mm 的安全区里。没有出血要求就 --bleed-mm 0。
//   - 输出 <out>.pdf（矢量文字，按出血尺寸单页）、<out>-full.png（96 px/英寸×png-dpr）、
//     <out>-预览.png（宽 preview-width）、<out>-文字.txt（送校对和 check_copy.py）。
//   - 检查：汉字墨迹高度 < min-ink-mm 的文字、超出画布、压进出血或安全区的文字，问题行以"!"开头；有问题退出码 1。
// 依赖：puppeteer-core 或 playwright-core（在当前目录 npm i 一个即可），以及本机 Chrome/Chromium。
//   浏览器路径用环境变量 CHROME 指定；不指定时自动找 Google Chrome、Chrome for Testing、Playwright 缓存的 chromium。
import { createRequire } from 'node:module';
import { existsSync, readdirSync, writeFileSync, mkdirSync } from 'node:fs';
import { resolve, dirname, join } from 'node:path';
import { homedir } from 'node:os';
import { pathToFileURL } from 'node:url';

const args = Object.fromEntries(process.argv.slice(2).reduce((acc, v, i, all) => {
  if (v.startsWith('--')) acc.push([v.slice(2), all[i + 1] && !all[i + 1].startsWith('--') ? all[i + 1] : 'true']);
  return acc;
}, []));
if (!args.html || !args.out || !args['width-mm'] || !args['height-mm']) {
  console.error('用法：node export_poster.mjs --html 海报.html --out 输出/名字 --width-mm 800 --height-mm 1800 [--bleed-mm 3] ...');
  process.exit(2);
}
const Wmm = +args['width-mm'], Hmm = +args['height-mm'], bleed = +(args['bleed-mm'] ?? 0);
const safe = +(args['safe-mm'] ?? 15), minInk = +(args['min-ink-mm'] ?? 0), mode = args.mode ?? 'both';
const sel = args.selector ?? 'body', previewW = +(args['preview-width'] ?? 1600), dpr = +(args['png-dpr'] ?? 1);
const pageW = Wmm + 2 * bleed, pageH = Hmm + 2 * bleed;
const PX = 96 / 25.4, vw = Math.round(pageW * PX), vh = Math.round(pageH * PX);
const html = resolve(args.html), out = resolve(args.out);
mkdirSync(dirname(out), { recursive: true });

function findChrome() {
  if (process.env.CHROME) return process.env.CHROME;
  const c = [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    join(homedir(), '.local/share/chrome-for-testing/current/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'),
    '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser',
  ];
  for (const base of [join(homedir(), 'Library/Caches/ms-playwright'), join(homedir(), '.cache/ms-playwright')]) {
    if (!existsSync(base)) continue;
    for (const d of readdirSync(base).filter(x => x.startsWith('chromium')).sort().reverse()) {
      for (const sub of ['chrome-headless-shell-mac-arm64/chrome-headless-shell', 'chrome-headless-shell-mac-x64/chrome-headless-shell',
        'chrome-mac/Chromium.app/Contents/MacOS/Chromium', 'chrome-linux/chrome', 'chrome-headless-shell-linux64/chrome-headless-shell'])
        c.push(join(base, d, sub));
    }
  }
  return c.find(existsSync);
}

const req = createRequire(join(process.cwd(), 'noop.js'));
const req2 = createRequire(import.meta.url);
const tryReq = n => { for (const r of [req, req2]) { try { return r(n); } catch {} } return null; };
const exe = findChrome();
if (!exe) { console.error('找不到 Chrome，请设 CHROME=<可执行文件>'); process.exit(2); }

const launch = { executablePath: exe, headless: true, args: ['--hide-scrollbars'] };
const pup = tryReq('puppeteer-core'), pw = pup ? null : tryReq('playwright-core');
if (!pup && !pw) {
  console.error('缺少 puppeteer-core 或 playwright-core：在当前目录运行 npm i puppeteer-core');
  process.exit(2);
}
const browser = pup ? await pup.launch({ ...launch, protocolTimeout: 600000 }) : await pw.chromium.launch(launch);
async function openPage(deviceScaleFactor) {
  const viewport = { width: vw, height: vh };
  const page = pup
    ? await browser.newPage()
    : await browser.newPage({ viewport, deviceScaleFactor });
  if (pup) await page.setViewport({ ...viewport, deviceScaleFactor });
  await page.goto(pathToFileURL(html).href, { waitUntil: pup ? 'networkidle0' : 'networkidle', timeout: 0 });
  await page.evaluate(() => document.fonts.ready);
  return page;
}

try {
  const page = await openPage(dpr);
  // ---- 检查 ----
  const rep = await page.evaluate(({ sel, bleed, safe, PX, Wmm, Hmm }) => {
    const root = document.querySelector(sel) || document.body;
    const cv = document.createElement('canvas').getContext('2d');
    const rows = [];
    const inner = { l: (bleed + safe) * PX, t: (bleed + safe) * PX, r: (bleed + Wmm - safe) * PX, b: (bleed + Hmm - safe) * PX };
    const canvas = { l: 0, t: 0, r: (Wmm + 2 * bleed) * PX, b: (Hmm + 2 * bleed) * PX };
    for (const el of root.querySelectorAll('*')) {
      const own = [...el.childNodes].filter(n => n.nodeType === 3).map(n => n.textContent).join('').trim();
      if (!own) continue;
      const cs = getComputedStyle(el);
      if (cs.visibility === 'hidden' || cs.display === 'none' || +cs.opacity === 0) continue;
      cv.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
      const cjk = /[㐀-鿿]/.test(own);
      const m = cv.measureText(cjk ? '国' : 'H');
      const ink = (m.actualBoundingBoxAscent + m.actualBoundingBoxDescent) / PX;
      const rc = el.getBoundingClientRect();
      const out = rc.left < canvas.l - 1 || rc.right > canvas.r + 1 || rc.top < canvas.t - 1 || rc.bottom > canvas.b + 1;
      const unsafe = !out && (rc.left < inner.l || rc.right > inner.r || rc.top < inner.t || rc.bottom > inner.b);
      rows.push({ t: own.replace(/\s+/g, ' ').slice(0, 30), ink: +ink.toFixed(1), cjk, out, unsafe });
    }
    return { rows, text: root.innerText };
  }, { sel, bleed, safe, PX, Wmm, Hmm });

  let bad = 0;
  const lines = [`海报检查：${html}`, `成品 ${Wmm}×${Hmm} mm，出血 ${bleed} mm，页面 ${pageW}×${pageH} mm，安全边 ${safe} mm，最小字高 ${minInk || '不查'} mm`];
  for (const r of rep.rows) {
    const issues = [];
    if (minInk && r.ink < minInk) issues.push(`字高${r.ink}mm<${minInk}`);
    if (r.out) issues.push('超出画布');
    if (r.unsafe) issues.push('压进安全区/出血');
    if (issues.length) bad++;
    lines.push(`${issues.length ? '!' : ' '} ${r.cjk ? '汉字' : '字母H'}${String(r.ink).padStart(6)}mm  ${r.t}${issues.length ? '  ← ' + issues.join('，') : ''}`);
  }
  lines.push(`结论：${bad ? bad + ' 处问题' : '通过'}`);
  console.log(lines.join('\n'));
  writeFileSync(out + '-文字.txt', rep.text);

  // ---- 导出 ----
  if (mode === 'both' || mode === 'pdf') {
    await page.pdf({ path: out + '.pdf', width: `${pageW}mm`, height: `${pageH}mm`, printBackground: true, pageRanges: '1', preferCSSPageSize: false, timeout: 0 });
    console.log('PDF  ', out + '.pdf');
  }
  if (mode === 'both' || mode === 'png') {
    await page.screenshot({ path: out + '-full.png', fullPage: false });
    console.log('PNG  ', out + '-full.png', `${vw * dpr}×${vh * dpr}`);
    await page.close();
    const preview = await openPage(previewW / vw);
    await preview.screenshot({ path: out + '-预览.png' });
    console.log('预览 ', out + '-预览.png');
  }
  process.exitCode = bad ? 1 : 0;
} finally {
  await browser.close();
}
