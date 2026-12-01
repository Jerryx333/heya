import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { requireDependency } from "./dependencies.mjs";
const { chromium } = requireDependency("playwright-core");
/** 只选本机已安装的 headless shell，不下载浏览器。 */
export function chromePath() {
  if (process.env.SLIDES_CHROME) {
    if (fs.existsSync(process.env.SLIDES_CHROME))
      return process.env.SLIDES_CHROME;
    throw new Error(
      "SLIDES_CHROME 指向的文件不存在，请改为本机 Chromium 可执行文件。"
    );
  }
  const configuredPath = process.env.PLAYWRIGHT_BROWSERS_PATH;
  const base = configuredPath === "0"
    ? path.join(path.dirname(requireDependency.resolve("playwright-core/package.json")), ".local-browsers")
    : path.resolve(process.env.INIT_CWD || process.cwd(),
      configuredPath || path.join(os.homedir(), "Library/Caches/ms-playwright"));
  const platform = process.arch === "arm64" ? "mac-arm64" : "mac-x64";
  const names = fs.existsSync(base)
    ? fs
        .readdirSync(base)
        .filter((n) => /^chromium_headless_shell-\d+$/.test(n))
        .sort(
          (a, b) => Number(b.split("-").at(-1)) - Number(a.split("-").at(-1))
        )
    : [];
  for (const n of names) {
    const p = path.join(
      base,
      n,
      `chrome-headless-shell-${platform}`,
      "chrome-headless-shell"
    );
    if (fs.existsSync(p)) return p;
  }
  throw new Error(
    "没有找到本机 Playwright Chromium headless shell。请运行 npx --yes playwright@1.57.0 install chromium-headless-shell，或用 SLIDES_CHROME 指向已安装的 Chromium。"
  );
}
/** 打开离线文件并等待字体、图片完成。 */
export async function openHTML(
  file,
  canvas = { w: 1920, h: 1080 },
  capture = true
) {
  let browser;
  try {
    browser = await chromium.launch({
      executablePath: chromePath(),
      headless: true,
    });
  } catch (e) {
    const reason = e.message.includes("Permission denied")
      ? "系统拒绝 Chromium 注册 MachPort（Permission denied 1100），常见于受限的运行环境"
      : e.message.split("\n")[0].replace(/[。.]+$/, "");
    throw new Error(
      `浏览器启动失败：${reason}。请在能正常启动本机浏览器的终端里重新运行这条命令。`
    );
  }
  try {
    const page = await browser.newPage({
      viewport: { width: canvas.w, height: canvas.h },
      deviceScaleFactor: 2,
    });
    await page.goto(pathToFileURL(file).href + (capture ? "?capture=1" : ""));
    await page.evaluate(async () => {
      await document.fonts.ready;
      await Promise.all(
        [...document.images].map((i) => i.decode().catch(() => {}))
      );
    });
    return { browser, page };
  } catch (e) {
    await browser.close();
    throw e;
  }
}
