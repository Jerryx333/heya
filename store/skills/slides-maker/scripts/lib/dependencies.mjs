import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import path from "node:path";

const cacheRoot = process.env.XDG_CACHE_HOME || (process.platform === "darwin"
  ? path.join(homedir(), "Library", "Caches")
  : path.join(homedir(), ".cache"));
const parent = path.join(cacheRoot, "slides-maker");
const lock = fs.readFileSync(new URL("../../package-lock.json", import.meta.url));
const cache = path.join(parent, createHash("sha256").update(lock).digest("hex"));

export const requireDependency = createRequire(path.join(cache, "package.json"));

export function installDependencies() {
  if (fs.existsSync(cache)) return;
  fs.mkdirSync(parent, { recursive: true });
  const staging = fs.mkdtempSync(path.join(parent, "install-"));
  console.log("正在安装锁定依赖到用户缓存（不下载浏览器）…");
  try {
    for (const name of ["package.json", "package-lock.json"]) {
      fs.copyFileSync(new URL("../../" + name, import.meta.url), path.join(staging, name));
    }
    try {
      execFileSync("npm", ["ci", "--silent"], { cwd: staging, stdio: "ignore" });
    } catch (error) {
      throw new Error("依赖安装失败，请检查网络后重试。", { cause: error });
    }
    try {
      fs.renameSync(staging, cache);
    } catch (error) {
      if (!fs.existsSync(cache)) throw error;
    }
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
}
