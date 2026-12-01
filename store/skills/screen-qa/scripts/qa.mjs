#!/usr/bin/env node
// 网页截图验收：多页面 × 多尺寸，截图 + 抓 JS 报错 + 查横向溢出/面板裁切/空白 + 测帧率，给出 PASS/FAIL。
// 依赖具备 fetch/WebSocket 的 Node 和一个 Chromium（chrome-headless-shell 或 Google Chrome），不装 npm 包。
// 用法：node qa.mjs qa.config.json            （配置说明见 ../SKILL.md）
//      node qa.mjs --dir dist --pages "首页:#home,数据:#data" --out /tmp/qa
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { spawn, execFileSync } from "node:child_process";
import http from "node:http";
import fs from "node:fs"; import path from "node:path"; import net from "node:net"; import os from "node:os"; import zlib from "node:zlib";

// 同页、跨页使用同一校验入口；expected 来自 QA 配置中的独立验收清单。
function auditMetrics(records, expected, at, groups) {
  const fail = [], warn = [];
  const fields = ["object", "metric", "unit", "time", "position"];
  const valid = r => r && fields.every(k => typeof r[k] === "string" && r[k].trim());
  const key = r => JSON.stringify([r.object, r.metric, r.unit, r.time]);
  const full = r => JSON.stringify(fields.map(k => r[k]));
  const number = r => {
    if (typeof r.display !== "string" || !r.display.trim().endsWith(r.unit)) return NaN;
    const t = r.display.trim().slice(0, -r.unit.length).trim().replace(/[,，]/g, "");
    return /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(t) ? Number(t) : NaN;
  };
  if (!Array.isArray(expected) || !expected.length) warn.push(`${at}：未配置必登记清单，完整性与独立真值未验证`);
  const specs = Array.isArray(expected) ? expected : [];
  for (const e of specs) if (!valid(e) || !Number.isFinite(e.expected) || !Number.isFinite(e.tolerance) || e.tolerance < 0)
    fail.push(`${at}：必登记清单格式错误，需身份字段、有限真值和非负绝对误差`);
  if (!Array.isArray(records)) {
    if (specs.length) fail.push(`${at}：缺少多条数字登记数组`);
    else warn.push(`${at}：旧格式或缺失数字登记，未验证同页多位置/单位/时刻`);
    return { fail, warn };
  }
  const seen = new Set();
  for (const r of records) {
    if (!valid(r)) { fail.push(`${at}：数字登记缺少对象、指标、单位、时刻或位置`); continue; }
    const id = full(r), n = number(r);
    if (seen.has(id)) fail.push(`${at}：重复登记位置 ${id}，请刷新快照而非累积旧帧`);
    seen.add(id);
    if (!Number.isFinite(n)) { fail.push(`${at}：显示值或单位无效 ${id}`); continue; }
    const spec = specs.find(e => valid(e) && full(e) === id);
    if (specs.length && !spec) fail.push(`${at}：登记项不在验收清单中 ${id}`);
    if (spec && Math.abs(n - spec.expected) > spec.tolerance + Number.EPSILON * Math.max(1, Math.abs(n), Math.abs(spec.expected)) * 4)
      fail.push(`${at}：偏离独立真值 ${id}：${r.display}，应为 ${spec.expected} ${r.unit}`);
    // 同一指标按约定统一精度；数值相等但字符串格式不同由视觉核对。
    const k = key(r), old = groups.get(k);
    if (old && old.n !== n) fail.push(`${at}：同刻同指标显示冲突 ${k}：${old.display}（${old.at}/${old.position}） ≠ ${r.display}（${r.position}）`);
    else if (!old) groups.set(k, { n, display: r.display, at, position: r.position });
  }
  for (const e of specs) if (valid(e) && !seen.has(full(e))) fail.push(`${at}：漏登记 ${full(e)}`);
  return { fail, warn };
}
// 无浏览器的契约负例，和真实页面共用上述函数。
if (process.argv[2] === "--audit-fixture") {
  const batches = JSON.parse(fs.readFileSync(process.argv[3], "utf8")), groups = new Map();
  const checks = batches.map(b => auditMetrics(b.records, b.expected, b.at, groups));
  console.log(JSON.stringify(checks, null, 2));
  process.exit(checks.some(c => c.fail.length) ? 1 : 0);
}
if (typeof fetch !== "function" || typeof WebSocket !== "function") {
  console.error("未验证：当前 Node 缺少内置 fetch 或 WebSocket，请由 AI 检查运行环境；尚未启动浏览器"); process.exit(2);
}

const argv = process.argv.slice(2);
let cfg = {};
let cfgDir = process.cwd();
if (argv[0] && !argv[0].startsWith("--")) { const f = argv.shift(); cfg = JSON.parse(fs.readFileSync(f, "utf8")); cfgDir = path.dirname(path.resolve(f)); if (cfg.dir) cfg.dir = path.resolve(cfgDir, cfg.dir); }
for (let i = 0; i < argv.length; i += 2) cfg[argv[i].replace(/^--/, "")] = argv[i + 1];
if (typeof cfg.pages === "string") cfg.pages = cfg.pages.split(",").map(s => { const [name, q = ""] = s.split(":"); return { name, query: q }; });
if (typeof cfg.sizes === "string") cfg.sizes = cfg.sizes.split(",");
if (typeof cfg.ignore === "string") cfg.ignore = cfg.ignore.split(",");
const C = {
  sizes: ["1920x1080", "1366x768", "390x844"], wait: 6000, out: path.join("qa", "work"),
  fpsMs: 3000, minFps: 0, rafCap: 12, lite: "gpu", ignore: [], ...cfg,
};
for (const k of ["wait", "fpsMs", "minFps", "rafCap"]) C[k] = Number(C[k]) || 0;
if (!C.url && !C.dir) { console.error("需要 url（已在跑的网址）或 dir（静态目录，自动起服务）"); process.exit(2); }
if (!C.pages?.length) C.pages = [{ name: "home", query: "" }];
fs.mkdirSync(C.out, { recursive: true });

const sleep = ms => new Promise(r => setTimeout(r, ms));
const freePort = () => new Promise(r => { const s = net.createServer().listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => r(p)); }); });

function findChrome() {
  if (process.env.CHROME) return process.env.CHROME;
  const roots = [path.join(os.homedir(), "Library/Caches/ms-playwright"), path.join(os.homedir(), ".cache/ms-playwright"),
    ...(process.env.LOCALAPPDATA ? [path.join(process.env.LOCALAPPDATA, "ms-playwright")] : [])];
  const locate = (dir, depth = 0) => {
    if (depth > 4) return null;
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const f = path.join(dir, e.name);
      if (e.isFile() && ["chrome-headless-shell", "chrome-headless-shell.exe"].includes(e.name)) return f;
      if (e.isDirectory()) { const hit = locate(f, depth + 1); if (hit) return hit; }
    }
    return null;
  };
  for (const r of roots) {
    if (!fs.existsSync(r)) continue;
    for (const d of fs.readdirSync(r).filter(d => d.startsWith("chromium_headless_shell")).sort().reverse()) {
      const hit = locate(path.join(r, d)); if (hit) return hit;
    }
  }
  const windows = [process.env.PROGRAMFILES, process.env["PROGRAMFILES(X86)"], process.env.LOCALAPPDATA]
    .filter(Boolean).map(r => path.join(r, "Google", "Chrome", "Application", "chrome.exe"));
  for (const p of [...windows, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/chromium"]) if (fs.existsSync(p)) return p;
  throw new Error("找不到 Chromium：设环境变量 CHROME=可执行文件路径，或 npx playwright install chromium-headless-shell");
}

// 整机同一时间只跑一个验收：软件渲染一次就吃掉五六个核，几个 AI 会话一起跑会把电脑占满。
// 锁＝占住本机一个固定端口：进程怎么死（含 kill -9）系统都会立刻收回，不留残锁，不同用户、不同 TMPDIR 也共用这一把。
const CH = findChrome();
const LOCK_PORT = Number(process.env.SCREEN_QA_LOCK_PORT) || 47391;
const grab = () => new Promise(r => { const s = net.createServer(); s.once("error", () => r(null)); s.listen(LOCK_PORT, "127.0.0.1", () => r(s)); });
for (let t0 = Date.now(), said = false; ;) {
  const lock = await grab();
  if (lock) { lock.unref(); break; }
  if (Date.now() - t0 > 30 * 60000) { console.error(`等了 30 分钟，另一个验收还没跑完（本机端口 ${LOCK_PORT} 被占），放弃`); process.exit(4); }
  if (!said) { console.log(`另一个验收正在跑（本机端口 ${LOCK_PORT} 被占），排队等它跑完…`); said = true; }
  await sleep(2000);
}
// Holding this port proves the previous run for this port no longer holds its lock.
const stateDir = path.join(process.platform === "win32" ? os.tmpdir() : "/tmp", `screen-qa-${process.getuid?.() ?? "local"}`);
fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
const stateInfo = fs.lstatSync(stateDir);
if (!stateInfo.isDirectory() || (process.getuid && (stateInfo.uid !== process.getuid() || (stateInfo.mode & 0o077)))) {
  throw new Error("screen-qa 状态目录不安全");
}
const stateFile = path.join(stateDir, `run-${LOCK_PORT}.json`);
const saveState = () => {
  const temp = `${stateFile}.${run.id}.tmp`;
  try {
    fs.writeFileSync(temp, JSON.stringify(run), { mode: 0o600, flag: "wx" });
    fs.renameSync(temp, stateFile);
  } finally { fs.rmSync(temp, { force: true }); }
};

function stillOurs(pid, previous) {
  try { process.kill(pid, 0); } catch (e) { if (e.code === "ESRCH") return false; throw e; }
  const marker = `screen-qa-run=${previous.id}`;
  if (process.platform === "win32") {
    const command = `Get-CimInstance Win32_Process -Filter "ProcessId = ${pid}" | Select-Object CommandLine,@{Name="Started";Expression={$_.CreationDate.ToUniversalTime().ToString("o")}} | ConvertTo-Json -Compress`;
    const info = JSON.parse(execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", command], { encoding: "utf8" }) || "null");
    return info?.CommandLine?.split(/[\s"]+/).some(arg => arg === `--${marker}` || arg === marker) &&
      Date.parse(info.Started) >= Math.floor(previous.startedAt / 1000) * 1000;
  }
  let line;
  try {
    line = execFileSync("ps", ["-ww", "-p", String(pid), "-o", "lstart=", "-o", "command="], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], env: { ...process.env, LC_ALL: "C" } }).trim();
  } catch (error) {
    try { process.kill(pid, 0); } catch (e) { if (e.code === "ESRCH") return false; throw e; }
    throw error;
  }
  const start = Date.parse(line.slice(0, 24));
  return start >= Math.floor(previous.startedAt / 1000) * 1000 && line.slice(24).split(/\s+/).some(arg =>
    arg === `--${marker}` || arg === marker);
}
function terminate(pid, group) {
  try { process.kill(group && process.platform !== "win32" ? -pid : pid); }
  catch (e) { if (e.code !== "ESRCH") throw e; }
}
async function removePrevious() {
  if (!fs.existsSync(stateFile)) return;
  const previous = JSON.parse(fs.readFileSync(stateFile, "utf8"));
  if (!/^[a-f0-9-]{36}$/.test(previous.id) || !Number.isSafeInteger(previous.startedAt)) throw new Error("screen-qa 残留登记无效");
  for (const [pid, group] of [[previous.chrome, true]]) {
    if (Number.isSafeInteger(pid) && pid > 1 && stillOurs(pid, previous)) {
      terminate(pid, group);
      for (let i = 0; i < 40 && stillOurs(pid, previous); i++) await sleep(50);
      if (stillOurs(pid, previous)) throw new Error("screen-qa 上轮进程仍在运行");
    }
  }
  for (const item of fs.readdirSync(stateDir)) {
    if (item.startsWith(`profile-${previous.id}-`)) fs.rmSync(path.join(stateDir, item), { recursive: true, force: true });
  }
  fs.rmSync(stateFile);
}
await removePrevious();

const run = { id: randomUUID(), startedAt: Date.now() };
let server = null, chrome = null, profile, base = C.url;
let shuttingDown;
const running = child => child?.pid && child.exitCode === null && child.signalCode === null;
const shutdown = status => shuttingDown ??= closeRun(status);
async function closeRun(status) {
  let clean = true;
  server?.close();
  for (const [child, group] of [[chrome, true]]) {
    if (!running(child)) continue;
    try {
      const exited = once(child, "exit");
      terminate(child.pid, group);
      await Promise.race([exited, sleep(1500)]);
      if (running(child)) {
        process.kill(group && process.platform !== "win32" ? -child.pid : child.pid, "SIGKILL");
        await Promise.race([exited, sleep(500)]);
      }
      if (running(child)) clean = false;
    } catch (error) {
      if (running(child)) {
        console.error(`screen-qa 清理进程失败：${error.code ?? error.message}`);
        clean = false;
      }
    }
  }
  if (clean) {
    try {
      if (profile) fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
      fs.rmSync(stateFile, { force: true });
    } catch (error) {
      console.error(`screen-qa 清理临时目录失败：${error.code}`);
      clean = false;
    }
  }
  process.exit(clean ? status : status || 1);
}
for (const [signal, status] of [["SIGTERM", 143], ["SIGINT", 130], ["SIGHUP", 129]]) {
  process.on(signal, () => void shutdown(status));
}
process.on("uncaughtException", error => {
  console.error(error);
  void shutdown(1);
});
saveState();
const marker = `screen-qa-run=${run.id}`;
if (C.dir) {
  // 本进程里起一个只听本机回环地址的静态服务，只提供 dir 里面的文件：
  // 路径（含符号链接）解开后落到 dir 外面的一律 403，只接受 GET/HEAD，进程退出服务就没了。
  if (shuttingDown) await shuttingDown;
  const top = fs.realpathSync(path.resolve(C.dir));
  const inside = file => file === top || file.startsWith(top + path.sep);
  const TYPES = { ".html": "text/html; charset=utf-8", ".htm": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8", ".json": "application/json; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
    ".gif": "image/gif", ".webp": "image/webp", ".ico": "image/x-icon", ".woff": "font/woff", ".woff2": "font/woff2", ".ttf": "font/ttf", ".otf": "font/otf",
    ".wasm": "application/wasm", ".glb": "model/gltf-binary", ".gltf": "model/gltf+json", ".mp4": "video/mp4", ".webm": "video/webm", ".txt": "text/plain; charset=utf-8", ".csv": "text/csv; charset=utf-8" };
  // 先解开真实路径并确认在 dir 里，再打开文件，打开后对文件描述符再核一次：同一个 inode、
  // 真实路径仍在 dir 里，才发送。目录请求缺尾斜杠时重定向到带斜杠的地址，相对资源才按目录解析。
  // 非普通文件（命名管道、设备等）在打开前就拒绝。验收期间若有别的程序同时在改 dir 里的链接，
  // 这里能挡住大多数情况，但不作绝对保证。
  const deny = (res, code) => { res.writeHead(code).end(); };
  server = http.createServer((req, res) => {
    if (req.method !== "GET" && req.method !== "HEAD") return deny(res, 405);
    let url, file, fd = null;
    try {
      url = new URL(req.url, "http://127.0.0.1");
      file = fs.realpathSync(path.join(top, decodeURIComponent(url.pathname)));
      if (!inside(file)) return deny(res, 403);
      if (fs.statSync(file).isDirectory()) {
        if (!url.pathname.endsWith("/")) { res.writeHead(301, { location: url.pathname + "/" + url.search }).end(); return; }
        file = fs.realpathSync(path.join(file, "index.html"));
        if (!inside(file)) return deny(res, 403);
      }
      // 打开前先确认是普通文件：命名管道、设备之类直接拒绝，免得打开时卡住
      if (!fs.lstatSync(file).isFile()) return deny(res, 403);
      fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0));
      const opened = fs.fstatSync(fd), now = fs.statSync(file);
      if (!opened.isFile() || opened.ino !== now.ino || opened.dev !== now.dev || !inside(fs.realpathSync(file))) { fs.closeSync(fd); return deny(res, 403); }
    } catch {
      if (fd !== null) try { fs.closeSync(fd); } catch {}
      return deny(res, 404);
    }
    res.writeHead(200, { "content-type": TYPES[path.extname(file).toLowerCase()] ?? "application/octet-stream", "cache-control": "no-store" });
    if (req.method === "HEAD") { fs.closeSync(fd); res.end(); return; }
    fs.createReadStream(null, { fd }).on("error", () => res.destroy()).pipe(res);
  });
  await new Promise((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
  base = `http://127.0.0.1:${server.address().port}/${C.index || ""}`;
}

const dport = await freePort();
if (shuttingDown) await shuttingDown;
profile = fs.mkdtempSync(path.join(stateDir, `profile-${run.id}-`));
const flags = [`--user-data-dir=${profile}`, `--${marker}`, "--no-first-run", "--hide-scrollbars", `--remote-debugging-port=${dport}`, "--window-size=1920,1080"];
if (!/headless-shell/.test(CH)) flags.push("--headless=new");
if (C.lite === "swiftshader") flags.push("--enable-unsafe-swiftshader", "--use-angle=swiftshader");
else if (C.lite === "gpu" && process.platform === "darwin") flags.push("--use-angle=metal", "--enable-gpu", "--ignore-gpu-blocklist", "--enable-gpu-rasterization");   // 用本机显卡：CPU 占用低得多   // 软件渲染＝最差的无独显办公机
// 浏览器降到低优先级（子进程跟着继承），你手上在用的程序先跑
const [cmd, pre] = process.platform === "win32" ? [CH, []] : process.platform === "darwin" && fs.existsSync("/usr/sbin/taskpolicy") ? ["nice", ["-n", "15", CH]] : ["nice", ["-n", "15", CH]];
chrome = spawn(cmd, [...pre, ...flags, "about:blank"], { stdio: "ignore", detached: process.platform !== "win32" });
chrome.on("error", error => { throw error; });
run.chrome = chrome.pid;
saveState();
setTimeout(() => { console.error("整体超时"); void shutdown(3); }, Math.max(120000, C.pages.length * C.sizes.length * (C.wait + C.fpsMs + 30000)));


// 读截图 PNG（8 位 RGB/RGBA、不隔行），给 3D 取景检查用
const paeth = (a, b, c) => { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); return pa <= pb && pa <= pc ? a : pb <= pc ? b : c; };
function decodePng(buf) {
  let p = 8, w, h, ct, idat = [];
  while (p < buf.length) { const len = buf.readUInt32BE(p), type = buf.toString("ascii", p + 4, p + 8), d = buf.subarray(p + 8, p + 8 + len);
    if (type === "IHDR") { w = d.readUInt32BE(0); h = d.readUInt32BE(4); ct = d[9]; } else if (type === "IDAT") idat.push(d); else if (type === "IEND") break; p += 12 + len; }
  const bpp = ct === 6 ? 4 : 3, raw = zlib.inflateSync(Buffer.concat(idat)), stride = w * bpp, px = Buffer.alloc(h * stride);
  for (let y = 0; y < h; y++) { const f = raw[y * (stride + 1)], src = y * (stride + 1) + 1, o = y * stride;
    for (let x = 0; x < stride; x++) { const a = x >= bpp ? px[o + x - bpp] : 0, b = y ? px[o - stride + x] : 0, c = x >= bpp && y ? px[o - stride + x - bpp] : 0, v = raw[src + x];
      px[o + x] = (f === 0 ? v : f === 1 ? v + a : f === 2 ? v + b : f === 3 ? v + ((a + b) >> 1) : v + paeth(a, b, c)) & 255; } }
  return { w, h, bpp, px };
}
// 3D 画布：场景占画布多少、四条边被场景占了多少（被裁掉的场景会顶满两三条边）
function frame3d(img, r) {
  const at = (x, y) => { const i = (Math.round(y) * img.w + Math.round(x)) * img.bpp; return [img.px[i], img.px[i + 1], img.px[i + 2]]; };
  const q = c => (c[0] >> 4) << 8 | (c[1] >> 4) << 4 | (c[2] >> 4), cnt = new Map();
  for (let k = 0; k < 400; k++) { const t = k / 400, pts = [[r.x + t * r.w, r.y + 1], [r.x + t * r.w, r.y + r.h - 2], [r.x + 1, r.y + t * r.h], [r.x + r.w - 2, r.y + t * r.h]];
    for (const [x, y] of pts) { const c = at(x, y), key = q(c); cnt.set(key, (cnt.get(key) || 0) + 1); } }
  // 背景＝四个角里出现最多的颜色
  const corners = [[r.x + 3, r.y + 3], [r.x + r.w - 4, r.y + 3], [r.x + 3, r.y + r.h - 4], [r.x + r.w - 4, r.y + r.h - 4]].map(([x, y]) => at(x, y));
  const bg = corners.sort((a, b) => (cnt.get(q(b)) || 0) - (cnt.get(q(a)) || 0))[0];
  const isScene = c => Math.abs(c[0] - bg[0]) + Math.abs(c[1] - bg[1]) + Math.abs(c[2] - bg[2]) > 60;
  const edge = side => { let n = 0; for (let k = 0; k < 200; k++) { const t = 0.05 + 0.9 * k / 200, [x, y] = side === 0 ? [r.x + t * r.w, r.y + 2] : side === 1 ? [r.x + t * r.w, r.y + r.h - 3] : side === 2 ? [r.x + 2, r.y + t * r.h] : [r.x + r.w - 3, r.y + t * r.h]; if (isScene(at(x, y))) n++; } return n / 200; };
  let sc = 0, tot = 0; for (let y = r.y + 2; y < r.y + r.h - 2; y += 6) for (let x = r.x + 2; x < r.x + r.w - 2; x += 6) { tot++; if (isScene(at(x, y))) sc++; }
  return { fill: sc / tot, edges: [0, 1, 2, 3].map(edge) };
}

// 画布/SVG 内部的留白：把这块区域按 12px 切格，格内 9 个采样点颜色几乎一样就算「平」（纯底色、平滑渐变）；求最大的全平矩形
function flatRect(img, r) {
  const S = 12, cols = Math.floor(r.w / S), rows = Math.floor(r.h / S); if (cols < 6 || rows < 6) return null;
  const flat = (cx, cy) => { let lo = [255, 255, 255], hi = [0, 0, 0];
    for (let j = 0; j < 3; j++) for (let i = 0; i < 3; i++) { const x = Math.min(img.w - 1, Math.round(cx + 1 + i * 5)), y = Math.min(img.h - 1, Math.round(cy + 1 + j * 5)), k = (y * img.w + x) * img.bpp;
      for (let c = 0; c < 3; c++) { const v = img.px[k + c]; if (v < lo[c]) lo[c] = v; if (v > hi[c]) hi[c] = v; } }
    return hi[0] - lo[0] <= 6 && hi[1] - lo[1] <= 6 && hi[2] - lo[2] <= 6; };
  const hgt = new Array(cols).fill(0); let best = [0, 0, 0, 0, 0], nflat = 0;
  for (let j = 0; j < rows; j++) { for (let i = 0; i < cols; i++) { const f = flat(r.x + i * S, r.y + j * S); if (f) nflat++; hgt[i] = f ? hgt[i] + 1 : 0; }
    const st = []; for (let i = 0; i <= cols; i++) { const v = i < cols ? hgt[i] : 0; let k = i;
      while (st.length && st[st.length - 1][1] >= v) { const [p, hv] = st.pop(); const ar = hv * (i - p); if (ar > best[0]) best = [ar, p, j - hv + 1, i - p, hv]; k = p; }
      st.push([k, v]); } }
  const [, bi, bj, bw, bh] = best, w = bw * S, h = bh * S, cx = (bi + bw / 2) / cols, cy = (bj + bh / 2) / rows;
  return { w, h, share: w * h / (r.w * r.h), flatAll: nflat / (cols * rows), where: (cy < 0.34 ? "上" : cy > 0.66 ? "下" : "中") + (cx < 0.34 ? "左" : cx > 0.66 ? "右" : "间") };
}

async function connect() {
  for (let i = 0; i < 60; i++) { try { const v = await (await fetch(`http://127.0.0.1:${dport}/json/version`)).json(); return v.webSocketDebuggerUrl; } catch { await sleep(200); } }
  throw new Error("Chromium 没起来");
}
const ws = new WebSocket(await connect());
await new Promise(r => ws.onopen = r);
let seq = 0; const pend = new Map(), listeners = [];
ws.onmessage = m => { const d = JSON.parse(m.data); if (d.id && pend.has(d.id)) { pend.get(d.id)(d); pend.delete(d.id); } else listeners.forEach(f => f(d)); };
const send = (method, params = {}, sessionId) => new Promise((res, rej) => { const id = ++seq; pend.set(id, d => d.error ? rej(new Error(method + ": " + d.error.message)) : res(d.result)); ws.send(JSON.stringify({ id, method, params, sessionId })); });

// 页面里跑的检查：横向溢出、超出视口的元素、被裁切的固定高度面板、空 canvas、渲染器
const CHECK = `(() => {
  const W = innerWidth, H = innerHeight, de = document.documentElement, out = { overflowX: de.scrollWidth - W, offRight: [], clipped: [], canvases: 0, emptyCanvas: [] };
  const name = e => e.id ? "#" + e.id : e.tagName.toLowerCase() + (e.className && typeof e.className === "string" ? "." + e.className.trim().split(/\\s+/).slice(0, 2).join(".") : "");
  const visible = e => { const s = getComputedStyle(e); return s.display !== "none" && s.visibility !== "hidden" && +s.opacity > 0.05; };
  const scroller = e => { for (let p = e.parentElement; p && p !== document.body; p = p.parentElement) { const s = getComputedStyle(p); if (/(auto|scroll|hidden|clip)/.test(s.overflowX)) return true; } return false; };
  for (const e of document.body.querySelectorAll("*")) {
    if (!visible(e)) continue;
    const r = e.getBoundingClientRect(); if (!r.width || !r.height) continue;
    if (r.right > W + 2 && r.left < W && !scroller(e) && out.offRight.length < 8) out.offRight.push(name(e) + " 右边超出 " + Math.round(r.right - W) + "px");
    const s = getComputedStyle(e);
    if (/(hidden|clip)/.test(s.overflowY) && e.scrollHeight > e.clientHeight + 4 && e.clientHeight > 30 && r.top < H && out.clipped.length < 8 && !/ellipsis/.test(s.textOverflow) && !/line-clamp/.test(s.cssText) && !(+s.webkitLineClamp > 0))
      out.clipped.push(name(e) + " 内容被裁掉 " + (e.scrollHeight - e.clientHeight) + "px");
    if (e.tagName === "CANVAS" && r.width > 120 && r.height > 80 && r.top < H) {
      out.canvases++;
      if (!e.getContext("2d") && r.width > 300 && r.height > 200) (out.gl = out.gl || []).push({ n: name(e), x: Math.max(0, r.left), y: Math.max(0, r.top), w: Math.min(W, r.right) - Math.max(0, r.left), h: Math.min(H, r.bottom) - Math.max(0, r.top) });
      try { const g = e.getContext("2d"); if (g) { const d = g.getImageData(0, 0, e.width, e.height).data; let ink = 0; for (let i = 3; i < d.length; i += 4 * 3) if (d[i] > 0) { ink++; if (ink > 20) break; } if (ink <= 20) out.emptyCanvas.push(name(e)); } } catch (_) {}
    }
  }
  // 页面上不该出现的字：程序漏值、编号拼重（如「1## 号」）
  const txt = (document.body.innerText || "") + " " + [...document.querySelectorAll("svg text")].map(t => t.textContent).join(" ");   // SVG 里的字 innerText 读不到
  out.badText = [...new Set((txt.match(/undefined|NaN|\\[object Object\\]|\\bnull\\b|\\S{0,6}\\S##\\S{0,6}/g) || []))].slice(0, 6);
  // 一屏页面下方大片空着（桌面尺寸、页面不滚动时）
  if (innerWidth >= 1100) {
    let bottom = 0;
    for (const el of document.body.querySelectorAll("*")) {
      const st = getComputedStyle(el);
      if (st.position === "fixed" || st.display === "none" || st.visibility === "hidden") continue;
      const r = el.getBoundingClientRect();
      const leaf = /^(CANVAS|SVG|IMG|VIDEO|INPUT|BUTTON|SELECT|TEXTAREA)$/i.test(el.tagName) || [...el.childNodes].some(n => n.nodeType === 3 && n.textContent.trim());
      const boxy = st.borderTopWidth !== "0px" || st.backgroundImage !== "none" || (st.backgroundColor !== "rgba(0, 0, 0, 0)" && st.backgroundColor !== "transparent");
      if (!leaf && !(boxy && r.height < innerHeight * 0.9)) continue;
      if (r.width < 8 || r.height < 6 || r.top > innerHeight) continue;
      if (r.bottom > bottom) bottom = r.bottom;
    }
    if (bottom && bottom < innerHeight * 0.75) out.emptyBelow = Math.round((1 - bottom / innerHeight) * 100);
  }
  // 画布里的字画到了画布外（刻度、末尾日期、标签被切掉）
  out.canvasClip = (window.__qaCanvasClip ? window.__qaCanvasClip() : []).filter(x => { const r = x.c.getBoundingClientRect(); return visible(x.c) && r.width > 40 && r.height > 30 && r.top < H && r.bottom > 0; }).slice(0, 4).map(x => name(x.c) + "：" + x.t.map(([t, d]) => "「" + t + "」出界 " + d + "px").join(" "));
  // 画布/SVG 比装它的容器大，被容器切掉一截（刻度、末尾日期看不全）
  out.boxClip = [];
  for (const e of document.body.querySelectorAll("canvas, svg")) {
    if (out.boxClip.length >= 4 || !visible(e)) continue; const r = e.getBoundingClientRect(); if (r.width < 120 || r.height < 60 || r.top >= H) continue;
    for (let p = e.parentElement; p && p !== document.body; p = p.parentElement) { const ps = getComputedStyle(p); if (!/(hidden|clip)/.test(ps.overflowX + ps.overflowY)) continue;
      const q = p.getBoundingClientRect(), cut = Math.max(r.right - q.right, q.left - r.left, r.bottom - q.bottom, q.top - r.top);
      if (cut > 4) out.boxClip.push(name(e) + " 被 " + name(p) + " 切掉 " + Math.round(cut) + "px"); break; }
  }
  // 画布和 SVG 的位置：交给外面按截图像素查「图里面空了一大块」
  out.media = [];
  if (W >= 1100) { const ms = [...document.body.querySelectorAll("canvas, svg")].filter(e => visible(e) && !e.parentElement.closest("svg"));
    for (const e of ms) { const r = e.getBoundingClientRect(); const x = Math.max(0, r.left), y = Math.max(0, r.top), w = Math.min(W, r.right) - x, h = Math.min(H, r.bottom) - y;
      if (w < 240 || h < 160 || out.media.length >= 12) continue; out.media.push({ n: name(e), x, y, w, h }); } }
  // 面板里内容只占上半截、下面大片空着（所有尺寸；窄屏连首屏以下的面板也查）。面板＝有边框或底色的块；只报最里层那个
  out.panelEmpty = []; out.cardSparse = []; out.orphan = [];
  { const narrow = W < 1100;
    const isBox = (e, s) => s.borderTopWidth !== "0px" || s.borderBottomWidth !== "0px" || s.backgroundImage !== "none" || (s.backgroundColor !== "rgba(0, 0, 0, 0)" && s.backgroundColor !== "transparent");
    const cands = [];
    for (const e of document.body.querySelectorAll("*")) {
      if (!visible(e) || /^(CANVAS|SVG|IMG|VIDEO|BUTTON|INPUT|SELECT|TEXTAREA|TABLE|TR|TD|TH|svg)$/i.test(e.tagName)) continue;
      const r = e.getBoundingClientRect(); if (r.height < 100 || r.width < 160 || r.height > (narrow ? 3 : 0.95) * H || (!narrow && (r.top >= H || r.bottom <= 0))) continue;
      const s = getComputedStyle(e); if (!isBox(e, s) || /(auto|scroll)/.test(s.overflowY) || s.position === "fixed") continue;
      // 收集面板里每个内容块（字、图、控件）的竖向区间，找最大的一段竖向空白：底部空着、或中间被 margin-top:auto 的脚注撑开都算
      const iv = []; let any = false;
      for (const d of e.querySelectorAll("*")) {
        if (!visible(d)) continue; const ds = getComputedStyle(d); if (/(absolute|fixed)/.test(ds.position) && !(d.innerText || "").trim()) { const q = d.getBoundingClientRect(); if (q.width < 60 || q.height < 60) continue; }   // 角标、装饰线
        const leaf = /^(CANVAS|IMG|VIDEO|INPUT|BUTTON|SELECT|TEXTAREA)$/i.test(d.tagName) || d.tagName.toLowerCase() === "svg" || [...d.childNodes].some(n => n.nodeType === 3 && n.textContent.trim());
        if (!leaf) continue; const dr = d.getBoundingClientRect(); if (dr.width < 4 || dr.height < 4) continue;
        if (dr.top >= r.bottom - 1 || dr.bottom <= r.top + 1) continue;   // 滚出面板外的内容（列表里被滚走的行）不算
        let clip = false; for (let a = d.parentElement; a && a !== e; a = a.parentElement) { const as = getComputedStyle(a); if (/(auto|scroll|hidden)/.test(as.overflowY)) { const q = a.getBoundingClientRect(); if (dr.top >= q.bottom || dr.bottom <= q.top) { clip = true; break; } } }
        if (clip) continue;
        any = true; iv.push([Math.max(r.top, dr.top), Math.min(r.bottom, dr.bottom)]); { const tn = [...d.childNodes].filter(n => n.nodeType === 3 && n.textContent.trim()); const box = e.__qx || (e.__qx = []); if (tn.length) for (const n of tn) { const rg = document.createRange(); rg.selectNodeContents(n); for (const q of rg.getClientRects()) box.push(q); } else box.push(dr); }
      }
      iv.sort((a, b) => a[0] - b[0]); let cur = r.top + 40, gap = 0, where = "下方";   // 标题栏那 40px 不算空白
      for (const [t, b] of iv) { if (t - cur > gap) { gap = t - cur; where = "中间"; } cur = Math.max(cur, b); }
      if (r.bottom - cur >= gap) { gap = r.bottom - cur; where = "下方"; }
      if (any && ((gap > 80 && gap / r.height > 0.3) || (gap >= 40 && gap / r.height > 0.35))) cands.push([e, r, Math.round(gap / r.height * 100), where]);
      // 卡片大、字少：内容的包围框只占卡片面积不到 20%（一张大卡里只有一个数）
      if (any && r.width >= 200 && r.height >= 90 && r.height < 400 && e.__qx) { const q = e.__qx; const L = Math.min(...q.map(x => x.left)), R = Math.max(...q.map(x => x.right)), T = Math.min(...q.map(x => x.top)), B = Math.max(...q.map(x => x.bottom));
        const fr = Math.min(1, q.reduce((a, x) => a + Math.max(0, Math.min(x.right, r.right) - Math.max(x.left, r.left)) * Math.max(0, Math.min(x.bottom, r.bottom) - Math.max(x.top, r.top)), 0) / (r.width * r.height));
        const bars = [...e.querySelectorAll("*")].some(k => { if ((k.innerText || "").trim()) return false; const ks = getComputedStyle(k), kr = k.getBoundingClientRect(); return kr.width > 30 && kr.height > 3 && ks.backgroundColor !== "rgba(0, 0, 0, 0)" && ks.backgroundColor !== "transparent"; });   // 条形、进度条这类无字图形也算内容
        if (fr < 0.08 && !bars && !e.querySelector("canvas, svg, img, video")) out.cardSparse.push([e, name(e) + " 「" + ((e.innerText || "").trim().split("\\n")[0] || "").slice(0, 10) + "」内容只占卡片 " + Math.round(fr * 100) + "%"]); }
    }
    for (const [e, r, p, wh] of cands.sort((a, b) => a[1].width * a[1].height - b[1].width * b[1].height)) {
      if (out.panelEmpty.length >= 6) break;
      if (out.panelEmpty.some(([o]) => o.contains(e) || e.contains(o))) continue;
      out.panelEmpty.push([e, name(e) + " 「" + ((e.innerText || "").trim().split("\\n")[0] || "").slice(0, 10) + "」" + wh + " " + p + "% 空着"]);
    }
    out.panelEmpty = out.panelEmpty.map(x => x[1]);
    const cs = []; for (const x of out.cardSparse.sort((a, b) => a[0].getBoundingClientRect().width * a[0].getBoundingClientRect().height - b[0].getBoundingClientRect().width * b[0].getBoundingClientRect().height)) { if (cs.length >= 4) break; if (cs.some(([o]) => o.contains(x[0]) || x[0].contains(o))) continue; cs.push(x); }
    out.cardSparse = cs.map(x => x[1]);
    // 孤卡：网格里的卡片排成几行，最后一行只占不到 60% 的宽度，右边空着
    for (const g of document.body.querySelectorAll("*")) {
      if (out.orphan.length >= 3) break; const gs = getComputedStyle(g); if (!/grid|flex/.test(gs.display) || (/flex/.test(gs.display) && gs.flexWrap !== "wrap") || !visible(g)) continue;
      const kids = [...g.children].filter(k => visible(k) && getComputedStyle(k).position !== "absolute"); if (kids.length < 3) continue;
      const rs = kids.map(k => k.getBoundingClientRect()); const w0 = rs[0].width; if (w0 < 60 || rs.some(q => Math.abs(q.width - w0) > 4 || q.height < 30)) continue;   // 只看等宽卡片
      const rows = []; for (const q of rs) { const row = rows.find(x => Math.abs(x.top - q.top) < 4); if (row) { row.l = Math.min(row.l, q.left); row.r = Math.max(row.r, q.right); row.n++; } else rows.push({ top: q.top, l: q.left, r: q.right, n: 1 }); }
      if (rows.length < 2) continue; rows.sort((a, b) => a.top - b.top); const first = rows[0], last = rows[rows.length - 1];
      if (first.n >= 2 && last.n < first.n && (last.r - last.l) < 0.6 * (first.r - first.l)) out.orphan.push(name(g) + " 最后一行 " + last.n + " 张、上面每行 " + first.n + " 张");
    }
  }
  // 字太小：桌面尺寸下，正文、表格的字小于 10px，坐在会议室后排看不清（画布里的字不算）
  out.tinyText = [];
  if (W >= 1366) { const seen = new Set();
    for (const e of document.body.querySelectorAll("*")) { if (out.tinyText.length >= 5) break;
      if (![...e.childNodes].some(n => n.nodeType === 3 && n.textContent.trim().length >= 4) || !visible(e)) continue;
      const fs = parseFloat(getComputedStyle(e).fontSize); if (!(fs < 10)) continue; const r = e.getBoundingClientRect(); if (r.top >= H || r.bottom <= 0) continue;
      if (/^[A-Z0-9 ·\/&.:-]+$/.test(e.textContent.trim())) continue;   // 面板角上的大写英文小标（SITE、RISK INDEX）是装饰，不算
      const t = e.textContent.trim().slice(0, 12); if (seen.has(t)) continue; seen.add(t); out.tinyText.push(name(e) + "「" + t + "」" + fs + "px"); } }
  // 字被切：单行字放不下被截断；一行字被 overflow:hidden 的祖先切掉半行；一行字被旁边的面板盖住（桌面尺寸）
  out.textCut = [];
  if (W >= 1100) { const seen = new Set();
    const inScroll = e => { for (let p = e.parentElement; p && p !== document.body; p = p.parentElement) if (/(auto|scroll)/.test(getComputedStyle(p).overflowY)) return true; return false; };
    for (const e of document.body.querySelectorAll("*")) { if (out.textCut.length >= 6) break;
      if (!visible(e) || e.closest("svg, canvas, select, option, button, [aria-hidden=true]")) continue;
      const tn = [...e.childNodes].filter(n => n.nodeType === 3 && n.textContent.trim().length >= 4); if (!tn.length) continue;
      const s = getComputedStyle(e), tag = name(e) + " 「" + e.textContent.trim().slice(0, 12) + "」"; if (seen.has(tag)) continue;
      const er = e.getBoundingClientRect(); if (er.top >= H || er.bottom <= 0 || er.left >= W) continue;
      if (/(hidden|clip)/.test(s.overflowX) && e.scrollWidth > e.clientWidth + 12 && !e.closest("td, th, li")) { seen.add(tag); out.textCut.push(tag + "这行字放不下，少显示 " + (e.scrollWidth - e.clientWidth) + "px"); continue; }
      const rg = document.createRange(); rg.selectNodeContents(tn[0]); let why = "";
      for (const q of rg.getClientRects()) { if (why) break; if (q.width < 20 || q.height < 6 || q.top >= H || q.bottom <= 0 || q.left >= W || q.right <= 0) continue;
        let gone = false;
        for (let p = e.parentElement; p && p !== document.body; p = p.parentElement) { const ps = getComputedStyle(p); if (!/(hidden|clip|auto|scroll)/.test(ps.overflowY)) continue; const b = p.getBoundingClientRect();
          if (q.bottom <= b.top + 1 || q.top >= b.bottom - 1) { gone = true; break; }      // 整行在外面：归「内容被裁掉」那项管，或是被滚走的行
          if (/(auto|scroll)/.test(ps.overflowY)) continue;                               // 滚动区边上露半行是正常的
          if (Math.max(q.bottom - b.bottom, b.top - q.top) > q.height * 0.3) { why = "被 " + name(p) + " 切掉半行"; break; } }
        if (!gone && !why) for (let p = e.parentElement; p && p !== document.body; p = p.parentElement) { const ps = getComputedStyle(p); if (/(auto|scroll)/.test(ps.overflowX)) break; if (!/(hidden|clip)/.test(ps.overflowX)) continue; const b = p.getBoundingClientRect();
          if (q.left >= b.right - 1 || q.right <= b.left + 1) { gone = true; break; }
          const cut = Math.max(q.right - b.right, b.left - q.left); if (cut > 8) { why = "被 " + name(p) + " 切掉右边 " + Math.round(cut) + "px"; break; } }
        if (gone || why || inScroll(e) || s.pointerEvents === "none") continue;   // pointer-events:none 的字 elementFromPoint 点不到，没法判断
        const cx = Math.min(W - 2, Math.max(1, q.left + q.width / 2));
        for (const y of [q.top + 2, q.bottom - 2]) { if (y < 0 || y >= H) continue; const t = document.elementFromPoint(cx, y);
          if (!t || t === e || e.contains(t) || t.contains(e)) continue;
          let solid = false; for (let a = t; a && !a.contains(e); a = a.parentElement) { const as = getComputedStyle(a); if (as.position === "fixed") { solid = false; break; } if (!/^(CANVAS|svg)$/i.test(a.tagName) && (as.backgroundImage !== "none" || (as.backgroundColor !== "rgba(0, 0, 0, 0)" && as.backgroundColor !== "transparent"))) solid = true; }   // 只算有底色的块盖住；透明的画布、紧挨着的另一行字不算
          if (solid) { why = "被 " + name(t) + " 盖住"; break; } } }
      if (why) { seen.add(tag); out.textCut.push(tag + why); } } }
  // 画布里的标注互相压住（剖面卡片、图表标签挤成一团）
  out.canvasOverlap = (window.__qaCanvasOverlap ? window.__qaCanvasOverlap() : []).filter(x => { const r = x.c.getBoundingClientRect(); return visible(x.c) && r.width > 40 && r.height > 30 && r.top < H && r.bottom > 0; }).slice(0, 4).map(x => name(x.c) + "：" + x.t.map(t => "「" + t + "」").join(" "));
  // 版面里一大块什么都没有（某一栏内容放完，下面空着；不在任何面板里，所以「面板没填满」查不到）
  // 做法：每 24px 取一个点，elementFromPoint 落在「没字、没图、没边框底色的布局容器」上就算空；只看内容左右边界之内；求最大的全空矩形
  out.voidArea = "";
  if (W >= 1100) {
    const isBox = s => s.borderTopWidth !== "0px" || s.borderLeftWidth !== "0px" || s.backgroundImage !== "none" || (s.backgroundColor !== "rgba(0, 0, 0, 0)" && s.backgroundColor !== "transparent");
    let x0 = W, x1 = 0, y0 = H;
    for (const e of document.body.querySelectorAll("*")) { if (!visible(e)) continue; const r = e.getBoundingClientRect(); if (r.width * r.height > 0.5 * W * H || r.width < 120 || r.height < 60 || r.bottom <= 0 || r.top >= H) continue;
      if (r.width > 0.9 * W || !isBox(getComputedStyle(e))) continue; x0 = Math.min(x0, r.left); x1 = Math.max(x1, r.right); y0 = Math.min(y0, r.top); }
    const S = 24, cols = Math.floor((x1 - x0) / S), rows = Math.floor((H - y0) / S);
    if (cols > 4 && rows > 4) {
      const media = [...document.querySelectorAll("canvas, img, video, svg")].filter(e => visible(e)).map(e => e.getBoundingClientRect()).filter(r => r.width > 40 && r.height > 40);
      const empty = (x, y) => { const st = document.elementsFromPoint(x, y), e = st[0]; if (!e) return true;
        if (media.some(r => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom)) return false;   // 3D/图片被浮层盖住或 pointer-events:none 也算有内容
        if (/^(CANVAS|IMG|VIDEO|INPUT|BUTTON|SELECT|TEXTAREA|TD|TH|LI)$/i.test(e.tagName) || e.closest("svg")) return false;
        if ([...e.childNodes].some(n => n.nodeType === 3 && n.textContent.trim())) return false;
        for (let a = e; a && a !== document.body; a = a.parentElement) {   // 落在某个面板（有边框/底色、不到半屏）里面，归「面板没填满」管
          const r = a.getBoundingClientRect(); if (r.width * r.height > 0.5 * W * H || r.width > 0.9 * W) break;
          if (isBox(getComputedStyle(a))) return false; }
        return true; };
      const hgt = new Array(cols).fill(0); let best = [0, 0, 0, 0, 0];
      for (let j = 0; j < rows; j++) {
        for (let i = 0; i < cols; i++) hgt[i] = empty(x0 + i * S + S / 2, y0 + j * S + S / 2) ? hgt[i] + 1 : 0;
        const st = []; for (let i = 0; i <= cols; i++) { const v = i < cols ? hgt[i] : 0; let k = i;
          while (st.length && st[st.length - 1][1] >= v) { const [p, hv] = st.pop(); const a = hv * (i - p); if (a > best[0]) best = [a, p, j - hv + 1, i - p, hv]; k = p; }
          st.push([k, v]); }
      }
      const [, bi, bj, bw, bh] = best, w = bw * S, h = bh * S;
      if (w >= 200 && h >= 200 && w * h >= 0.04 * W * H) out.voidArea = "x " + Math.round(x0 + bi * S) + "–" + Math.round(x0 + (bi + bw) * S) + "、y " + Math.round(y0 + bj * S) + "–" + Math.round(y0 + (bj + bh) * S) + "（" + w + "×" + h + "px，占画面 " + Math.round(w * h / W / H * 100) + "%）" + (window.__qaDbg ? name(document.elementFromPoint(x0 + (bi + bw / 2) * S, y0 + (bj + bh / 2) * S)) : "");
    }
  }
  out.selfIssues = Array.isArray(window.__qaIssues) ? window.__qaIssues.slice(0, 8).map(String) : [];   // 页面自己的断言（见 SKILL.md「让页面自己报问题」）
  out.rawMd = /(^|\\n)#{1,4} \\S|\\*\\*\\S[^*\\n]{0,40}\\*\\*/.test(document.body.innerText || "");   // Markdown 原样露出（## 标题、**加粗**）
  // 浮层互相压住：绝对/固定定位、带文字的可见元素两两相交（不算父子）
  const fl = [];
  for (const e of document.body.querySelectorAll("*")) {
    const s = getComputedStyle(e); if (!/(absolute|fixed)/.test(s.position) || !visible(e)) continue;
    const t = (e.innerText || "").trim(); if (!t || t.length > 200) continue;
    const r = e.getBoundingClientRect(); if (r.width < 20 || r.height < 12 || r.bottom < 0 || r.top > H || r.right < 0 || r.left > W) continue;
    if (r.width * r.height > 0.15 * W * H) continue;          // 大容器（3D 舞台、整页层）不算浮层
    fl.push([e, r]); if (fl.length > 300) break;
  }
  out.overlap = [];
  for (let i = 0; i < fl.length && out.overlap.length < 6; i++) for (let j = i + 1; j < fl.length; j++) {
    const [a, ra] = fl[i], [b, rb] = fl[j]; if (a.contains(b) || b.contains(a)) continue;
    const w = Math.min(ra.right, rb.right) - Math.max(ra.left, rb.left), h = Math.min(ra.bottom, rb.bottom) - Math.max(ra.top, rb.top);
    if (w > 4 && h > 4 && w * h > 0.2 * Math.min(ra.width * ra.height, rb.width * rb.height)) { out.overlap.push(name(a) + " 和 " + name(b) + " 互相压住"); if (out.overlap.length >= 6) break; }
  }
  // 字压字：任意两段可见文字的包围框相交（不管是不是浮层；面板固定高度、内容溢出压到下一块时就会这样）。所有尺寸都查。
  { const tr = [], tw = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let n; while ((n = tw.nextNode()) && tr.length < 1500) {
      if (!n.textContent.trim()) continue; const pe = n.parentElement; if (!pe || pe.closest("svg, button, select, option, script, style") || !visible(pe)) continue;
      let cl = { left: 0, top: 0, right: W, bottom: H };   // 被 overflow 裁掉的部分看不见，不算
      for (let p = pe; p && p !== document.body; p = p.parentElement) { const ps = getComputedStyle(p);
        if (ps.overflowX !== "visible" || ps.overflowY !== "visible") { const q = p.getBoundingClientRect(); cl = { left: Math.max(cl.left, q.left), top: Math.max(cl.top, q.top), right: Math.min(cl.right, q.right), bottom: Math.min(cl.bottom, q.bottom) }; } }
      const rg = document.createRange(); rg.selectNodeContents(n);
      for (const r0 of rg.getClientRects()) { const r = { left: Math.max(r0.left, cl.left), top: Math.max(r0.top, cl.top), right: Math.min(r0.right, cl.right), bottom: Math.min(r0.bottom, cl.bottom) }; r.width = r.right - r.left; r.height = r.bottom - r.top;
        if (r.width > 6 && r.height > 6) tr.push([pe, r]); }
    }
    const where = e => { const t = (e.textContent || "").trim().slice(0, 12); let p = e.parentElement, h = "";   // 报「哪块面板里的哪段字」
      for (; p && p !== document.body; p = p.parentElement) { const hd = p.querySelector("h2, h3, h4, [class*=title]:not(body):not(html)"); if (hd && hd !== e && !hd.contains(e)) { h = (hd.innerText || "").trim().split("\\n")[0].slice(0, 14); break; } }
      return (h ? "「" + h + "」里的" : "") + "「" + t + "」"; };
    out.textOnText = []; const seen = new Set();
    for (let i = 0; i < tr.length && out.textOnText.length < 6; i++) for (let j = i + 1; j < tr.length; j++) {
      const [a, ra] = tr[i], [b, rb] = tr[j]; if (a === b) continue;
      const w = Math.min(ra.right, rb.right) - Math.max(ra.left, rb.left), h = Math.min(ra.bottom, rb.bottom) - Math.max(ra.top, rb.top);
      if (w > 3 && h > 0.4 * Math.min(ra.height, rb.height)) { const k = where(a) + " 和 " + where(b); if (seen.has(k)) continue; seen.add(k); out.textOnText.push(k); if (out.textOnText.length >= 6) break; }
    } }
  // 文字被省略号截断（领导看不全）
  out.ellipsis = [];
  for (const e of document.body.querySelectorAll("*")) { if (out.ellipsis.length >= 6) break; const s = getComputedStyle(e); if (s.textOverflow === "ellipsis" && e.scrollWidth > e.clientWidth + 1 && visible(e) && e.getBoundingClientRect().top < H) out.ellipsis.push(name(e) + "「" + (e.innerText || "").trim().slice(0, 16) + "…」"); }
  try { const c = document.createElement("canvas").getContext("webgl"); const x = c && c.getExtension("WEBGL_debug_renderer_info"); out.renderer = x ? c.getParameter(x.UNMASKED_RENDERER_WEBGL) : (c ? "webgl" : "无 WebGL"); } catch (_) {}
  out.title = document.title;
  return out;
})()`;
// 画布文字出界探针：页面加载前注入，记录 fillText/strokeText 画到画布外的字（刻度、标签被切掉）。
// 画布改尺寸或整块清空就重记，只算最后一次画的内容。
const CANVAS_PROBE = `(() => {
  const P = CanvasRenderingContext2D.prototype, M = new WeakMap(), all = new Set();
  const RT = new WeakMap(), reset = c => { M.set(c, new Map()); RT.set(c, []); };
  for (const k of ["width", "height"]) { const d = Object.getOwnPropertyDescriptor(HTMLCanvasElement.prototype, k); Object.defineProperty(HTMLCanvasElement.prototype, k, { ...d, set(v) { reset(this); d.set.call(this, v); } }); }
  // 整块清空或整块刷底色（clearRect / fillRect 盖住画布 95% 以上，按当前缩放换算）都算重画，之前记的字作废
  for (const k of ["clearRect", "fillRect"]) { const o = P[k]; P[k] = function (x, y, w, h) { try { const m = this.getTransform(); if (Math.abs(w * m.a) >= this.canvas.width * 0.95 && Math.abs(h * m.d) >= this.canvas.height * 0.95) reset(this.canvas); } catch (_) {} return o.apply(this, arguments); }; }
  const wrap = k => { const o = P[k]; P[k] = function (t, x, y) { try {
    const c = this.canvas, m = this.getTransform(); if (Math.abs(m.b) < 1e-6 && Math.abs(m.c) < 1e-6 && String(t).trim().length >= 2) {   // 单个字多是飘字、粒子特效，不算
      const mt = this.measureText(String(t)), w = mt.width, a = this.textAlign, dir = this.direction === "rtl";
      const l0 = a === "center" ? x - w / 2 : (a === "right" || a === "end" && !dir || a === "start" && dir) ? x - w : x;
      const asc = mt.actualBoundingBoxAscent || 0, des = mt.actualBoundingBoxDescent || 0;
      const L = m.a * l0 + m.e, R = m.a * (l0 + w) + m.e, T = m.d * (y - asc) + m.f, B = m.d * (y + des) + m.f;
      const out = Math.max(0, -L, R - c.width, -T, B - c.height);
      if (out > 2 && out > 0.15 * Math.max(1, R - L)) { if (!M.has(c)) reset(c); M.get(c).set(String(t).slice(0, 12), Math.round(out)); all.add(c); }
      if (!RT.has(c)) RT.set(c, []); const rs = RT.get(c); if (rs.length < 400) rs.push([String(t).slice(0, 12), Math.min(L, R), Math.min(T, B), Math.max(L, R), Math.max(T, B)]); all.add(c);
    } } catch (_) {} return o.apply(this, arguments); }; };
  wrap("fillText"); wrap("strokeText");
  // 画布里两段字互相压住（标注叠在一起）：同一画布最后一次画的字，两两相交超过较小者面积的 25%
  window.__qaCanvasOverlap = () => [...all].filter(c => c.isConnected && RT.get(c) && RT.get(c).length > 1).map(c => { const rs = RT.get(c), hit = [];
    for (let i = 0; i < rs.length && hit.length < 3; i++) for (let j = i + 1; j < rs.length; j++) { const a = rs[i], b = rs[j]; if (a[0] === b[0]) continue;
      const w = Math.min(a[3], b[3]) - Math.max(a[1], b[1]), h = Math.min(a[4], b[4]) - Math.max(a[2], b[2]);
      if (w > 2 && h > 2 && w * h > 0.25 * Math.min((a[3] - a[1]) * (a[4] - a[2]), (b[3] - b[1]) * (b[4] - b[2]))) { hit.push(a[0] + "／" + b[0]); break; } }
    return { c, t: hit }; }).filter(x => x.t.length);
  window.__qaCanvasClip = () => [...all].filter(c => c.isConnected && M.get(c) && M.get(c).size).map(c => ({ c, t: [...M.get(c)].slice(0, 4) }));
})();`;
// 等页面、截图期间把动画限到 rafCap 帧/秒（默认 12）：软件渲染下 60 帧动画一页要吃 5–7 个核，截图只需要一帧。测帧率那几秒放开
const RAF_CAP = cap => `(() => { const raf = window.requestAnimationFrame.bind(window), step = 1000 / ${cap}; let last = -1e9; window.__qaRafFree = false;
  window.requestAnimationFrame = cb => raf(function tick(t) { if (window.__qaRafFree || t === last || t - last >= step) { if (t - last >= step) last = t; cb(t); } else raf(tick); }); })()`;
const FPS = ms => `new Promise(res => { let n = 0, t0 = 0, last = 0, gap = 0; const f = t => { if (!t0) t0 = t; if (last) gap = Math.max(gap, t - last); last = t; n++; if (t - t0 < ${ms}) requestAnimationFrame(f); else res({ fps: +(n * 1000 / (t - t0)).toFixed(1), maxGapMs: Math.round(gap) }); }; requestAnimationFrame(f); setTimeout(() => res({ fps: 0, maxGapMs: ${ms} }), ${ms} + 3000); })`;

// 跨页数字对账：① 页面渲染时登记的 window.__qaMetrics（{指标键: 显示值}）；② 兜底：同一行里只有一个测点编号和一个百分比的文字
const AUDIT = `(() => { const out = { m: null, pairs: [] };
  try { const m = window.__qaMetrics; out.m = typeof m === "function" ? m() : (m || null); } catch (e) { out.m = { "__err": String(e) }; }
  const ID = /\\b[A-Z]{1,5}-\\d{1,3}(?:-\\d{1,3})?\\b/g, PC = /\\d+(?:\\.\\d+)?\\s*%/g, TM = /(?<![A-Za-z0-9-])\\d{1,2}-\\d{2}(?![0-9-])|\\d{1,2}:\\d{2}|天前|日前|上周|历史/;
  const both = t => (t.match(ID) || []).length && (t.match(PC) || []).length;
  const seen = new Set();
  for (const e of document.querySelectorAll("body *")) {
    const t = (e.innerText || "").replace(/\\s+/g, " "); if (!t || t.length > 160 || !both(t)) continue;
    const r = e.getBoundingClientRect(); if (r.width <= 0 || r.height <= 0 || r.height > 64 || t.length > 90) continue;   // 只看一行之内（一张卡片、一行表格）
    if ([...e.children].some(c => both((c.innerText || "").replace(/\\s+/g, " ")))) continue;
    if (TM.test(t)) continue;
    const ids = [...new Set(t.match(ID))], ps = t.match(PC); if (ids.length !== 1 || ps.length !== 1) continue;
    const k = ids[0] + "|" + ps[0]; if (seen.has(k)) continue; seen.add(k); out.pairs.push([ids[0], parseFloat(ps[0]), t.slice(0, 50)]); }
  return out; })()`;
const metricGroups = new Map(), metricFailures = [], metricWarnings = [];
const audit = { m: {}, p: {} };   // 键 → [{页, 值}]
const results = [];
for (const pg of C.pages) for (const size of C.sizes) {
  const [w, h] = size.split("x").map(Number), mobile = w < 600, tag = `${pg.name}-${size}`;
  const { targetId } = await send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
  const errs = [], failed = [];
  const on = d => {
    if (d.sessionId !== sessionId) return;
    if (d.method === "Runtime.exceptionThrown") { const x = d.params.exceptionDetails; errs.push((x.exception?.description || x.text).split("\n")[0] + " @" + (x.url || "").split("/").pop() + ":" + x.lineNumber); }
    if (d.method === "Runtime.consoleAPICalled" && d.params.type === "error") errs.push("console.error: " + d.params.args.map(a => a.value ?? a.description ?? "").join(" ").slice(0, 200));
    if (d.method === "Network.loadingFailed" && !d.params.canceled) failed.push(d.params.errorText + " " + (d.params.type || ""));
    if (d.method === "Network.responseReceived" && d.params.response.status >= 400 && !/favicon\.ico/.test(d.params.response.url)) failed.push(d.params.response.status + " " + d.params.response.url.split("/").pop());
  };
  listeners.push(on);
  for (const m of ["Runtime.enable", "Network.enable", "Page.enable"]) await send(m, {}, sessionId);
  await send("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 1, mobile }, sessionId);
  if (mobile) await send("Emulation.setTouchEmulationEnabled", { enabled: true }, sessionId);
  await send("Page.addScriptToEvaluateOnNewDocument", { source: [C.rafCap > 0 ? RAF_CAP(C.rafCap) : "", CANVAS_PROBE, C.init, pg.init].filter(Boolean).join(";\n") }, sessionId);
  const url = /^https?:/.test(pg.query || "") ? pg.query : base + (pg.query || "");
  await send("Page.navigate", { url }, sessionId);
  await sleep(1500);
  if (pg.before) { try { await send("Runtime.evaluate", { expression: pg.before, awaitPromise: true }, sessionId); } catch (e) { errs.push("before 脚本出错: " + e.message); } }
  await sleep(C.wait);
  const ev = async expr => (await send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true }, sessionId)).result.value;
  const shot = await send("Page.captureScreenshot", { format: "png" }, sessionId);
  await sleep(800);   // 截图会逼页面出一帧，有些面板要这一帧后才渲染；之后再检查
  const chk = await ev(CHECK);
  if (!chk) throw new Error("页面检查脚本没返回结果（qa.mjs 自身的 CHECK 出错）");
  const gl3d = [];
  if (chk.gl?.length && !mobile) { try { const img = decodePng(Buffer.from(shot.data, "base64"));
    for (const r of chk.gl) { if (r.w < 300 || r.h < 200) continue; const f = frame3d(img, r);
      if (f.fill < 0.25) gl3d.push(`${r.n} 3D 场景只占画布 ${Math.round(f.fill * 100)}%，场地太小`);
      chk.frame = (chk.frame || []).concat({ n: r.n, fill: +f.fill.toFixed(2), edges: f.edges.map(e => +e.toFixed(2)) }); } } catch (e) { console.log("  3D 取景检查没做成: " + e.message); } }
  const flat = [];
  if (chk.media?.length && !mobile) { try { const img = decodePng(Buffer.from(shot.data, "base64"));
    for (const r of chk.media) { const f = flatRect(img, r); if (f && f.share >= 0.22 && f.w >= 180 && f.h >= 120) flat.push(`${r.n} ${f.where}部 ${f.w}×${f.h}px 是空的，占这张图 ${Math.round(f.share * 100)}%`); } } catch (e) { console.log("  图内留白检查没做成: " + e.message); } }
  const ign = s => C.ignore.some(sel => s.startsWith(sel + " "));      // ignore：故意裁切/超出的元素（如只显示最新几条的告警列表）
  chk.clipped = (chk.clipped || []).filter(s => !ign(s)); chk.offRight = (chk.offRight || []).filter(s => !ign(s));
  try { const a = await ev(AUDIT);
    if (!a || (a.m && a.m.__err)) throw new Error(a?.m?.__err || "数字登记采集没有返回结果");
    const checked = auditMetrics(a.m, pg.metrics, tag, metricGroups);
    metricFailures.push(...checked.fail); metricWarnings.push(...checked.warn);
    if (a?.m && !Array.isArray(a.m) && typeof a.m === "object") for (const [k, v] of Object.entries(a.m)) (audit.m[k] ||= []).push({ at: tag, v: String(v) });
    for (const [id, v, t] of a?.pairs || []) (audit.p[id] ||= []).push({ at: tag, v: String(v) + "%", t }); } catch (e) { metricFailures.push(tag + "：数字对账没做成: " + e.message); }
  const fps = C.fpsMs > 0 ? (await ev("window.__qaRafFree = true"), await ev(FPS(C.fpsMs))) : null;
  let extra = null;          // 自定义检查：返回字符串数组＝问题列表；检查本身抛错也算 FAIL（不能静默当通过）
  if (pg.check) { const r = await send("Runtime.evaluate", { expression: pg.check, awaitPromise: true, returnByValue: true }, sessionId);
    extra = r.exceptionDetails ? ["自定义检查本身出错: " + ((r.exceptionDetails.exception && r.exceptionDetails.exception.description) || r.exceptionDetails.text || "").split("\n")[0].slice(0, 160)] : r.result.value; }
  const file = path.join(C.out, tag + ".png"); fs.writeFileSync(file, Buffer.from(shot.data, "base64"));
  if (pg.full) {          // 整页长图：把视口临时拉到内容高度（最多 8000px）再截
    try {
      // 页面若是「内部容器滚动」（body 不滚、某个 div 滚），先把最大的那个滚动容器展开，否则长图只截到一屏
      const fh = Math.min(8000, await ev(`(() => { let best = null, bh = 0;
        for (const e of document.querySelectorAll("*")) { const s = getComputedStyle(e); if (!/(auto|scroll)/.test(s.overflowY) || e.scrollHeight <= e.clientHeight + 40) continue; const a = e.clientWidth * e.clientHeight; if (a > bh) { bh = a; best = e; } }
        if (best && best.clientWidth > innerWidth * 0.5 && document.documentElement.scrollHeight <= innerHeight + 40) { for (let a = best; a && a !== document.documentElement; a = a.parentElement) { a.style.overflow = "visible"; a.style.height = "auto"; a.style.maxHeight = "none"; } return document.documentElement.scrollHeight; }
        return Math.max(document.documentElement.scrollHeight, document.body.scrollHeight); })()`));
      await send("Emulation.setDeviceMetricsOverride", { width: w, height: fh, deviceScaleFactor: 1, mobile }, sessionId); await sleep(1200);
      const full = await send("Page.captureScreenshot", { format: "png" }, sessionId); fs.writeFileSync(path.join(C.out, tag + "-full.png"), Buffer.from(full.data, "base64"));
    } catch (e) { console.log("  长图没截成: " + e.message); }
  }
  listeners.splice(listeners.indexOf(on), 1);
  await send("Target.closeTarget", { targetId });

  const fail = [], warn = [];
  if (errs.length) fail.push(...errs.slice(0, 5).map(e => "JS 报错: " + e));
  if (failed.length) fail.push(...failed.slice(0, 3).map(e => "资源加载失败: " + e));
  if (chk.overflowX > 2) fail.push(`页面横向溢出 ${chk.overflowX}px（出现左右滚动条）`);
  fail.push(...(chk.offRight || []));
  if (Array.isArray(extra)) fail.push(...extra);
  if (chk.selfIssues?.length) fail.push(...chk.selfIssues.map(x => "页面自检: " + x));
  if (chk.badText?.length) fail.push("页面出现不该有的字: " + chk.badText.join(" | "));
  warn.push(...(chk.clipped || []));
  warn.push(...(chk.overlap || []).filter(s => !ign(s)));
  if (chk.textOnText?.length) { const t = chk.textOnText.filter(s => !ign(s)); if (t.length) warn.push("字压字: " + t.join("；") + "（多半是面板固定了高度、内容溢出压到下一块；窄屏改成高度跟内容走）"); }
  warn.push(...gl3d.filter(s => !ign(s)));
  if (chk.emptyBelow) warn.push(`页面下方 ${chk.emptyBelow}% 空着：内容没有铺满一屏，主图/3D 要撑满剩余高度`);
  if (chk.rawMd) warn.push("页面上露出 Markdown 原文（## 标题或 **加粗**），报告要渲染成排版好的样式");
  if (chk.ellipsis?.length) warn.push("文字被省略号截断: " + chk.ellipsis.join(" "));
  warn.push(...(chk.boxClip || []).filter(x => !ign(x)).map(x => "画布超出容器: " + x + "（画布尺寸要按容器实际宽高算）"));
  if (chk.canvasClip?.length) warn.push("画布里的字被切掉: " + chk.canvasClip.join("；"));
  warn.push(...(chk.panelEmpty || []).filter(x => !ign(x)).map(x => "面板没填满: " + x + "（内容撑满面板，或把面板改矮、把高度让给主图）"));
  warn.push(...(chk.cardSparse || []).filter(x => !ign(x)).map(x => "卡片大、字少: " + x + "（卡片改小、几张并成一张数值表，或补上判据和说明）"));
  warn.push(...(chk.orphan || []).filter(x => !ign(x)).map(x => "孤卡: " + x + "（首卡通栏、换列数，或改成横向可滑）"));
  if ((chk.tinyText || []).filter(x => !ign(x)).length >= 3) warn.push("字太小（<10px）: " + chk.tinyText.filter(x => !ign(x)).join(" ") + "（仅脚本最低报警门槛；设计字号须按风格与目标屏另验）");
  warn.push(...(chk.textCut || []).filter(x => !ign(x)).map(x => "字没显示全: " + x + "（缩短文案、允许换行，或给这块留够高度；确实要截断就在配置 ignore 里写上）"));
  if (chk.canvasOverlap?.length) warn.push("画布里的字互相压住: " + chk.canvasOverlap.join("；") + "（标注要按包围盒避让，放不下就引线外置或删次要的）");
  if (chk.voidArea && !ign("大片空白")) warn.push("版面大片空白: " + chk.voidArea + "（这一栏内容放完了，下面空着：拉高上面的图、补相关内容，或把这块宽度让给主区）");
  warn.push(...flat.filter(x => !ign(x)).map(x => "图里面空了一大块: " + x + "（把主体放大或挪过去，或在空处放图例、判据、读数；确实该空就把图改小）"));
  if (chk.emptyCanvas?.length) warn.push("2D 画布是空的: " + chk.emptyCanvas.join(" "));
  if (fps && C.minFps && fps.fps < C.minFps) warn.push(`帧率 ${fps.fps} 低于 ${C.minFps}`);
  results.push({ page: pg.name, size, status: fail.length ? "FAIL" : warn.length ? "WARN" : "PASS", fail, warn, fps, frame3d: chk.frame, renderer: chk.renderer, title: chk.title, shot: file });
  console.log(`${fail.length ? "FAIL" : warn.length ? "WARN" : "PASS"}  ${tag}  ${fps ? fps.fps + "fps" : ""}  ${[...fail, ...warn].slice(0, 2).join("；")}`);
}

const num = v => parseFloat(String(v).replace(/[,，\s]/g, ""));
const differ = list => { const xs = list.map(x => num(x.v)).filter(Number.isFinite); if (xs.length < 2) return false; const hi = Math.max(...xs), lo = Math.min(...xs); return hi - lo > Math.max(Math.abs(hi) * 0.01, 0.051); };
const brief = list => [...new Map(list.map(x => [x.v, x.at])).entries()].map(([v, at]) => `${v}（${at}）`).join(" ≠ ");
const auditFail = Object.entries(audit.m).filter(([k, l]) => k !== "__err" && differ(l)).map(([k, l]) => `「${k}」各处显示不一致：${brief(l)}`);
auditFail.push(...metricFailures);
if (audit.m.__err) auditFail.push("window.__qaMetrics 本身出错: " + audit.m.__err[0].v);
const auditWarn = Object.entries(audit.p).filter(([, l]) => differ(l)).map(([k, l]) => `${k} 的百分比各处不一致：${brief(l)}（同一时刻同一指标只能有一个数；不同时刻要在同一行写明时间）`);
auditWarn.push(...metricWarnings);
if (auditFail.length || auditWarn.length) { console.log("\n跨页数字对账："); for (const x of auditFail) console.log("FAIL  " + x); for (const x of auditWarn) console.log("WARN  " + x); }
const md = ["# 截图验收报告", "", `网址：${base}　渲染：${C.lite === "swiftshader" ? "软件渲染（模拟无独显办公机）" : "本机显卡"}　时间：${new Date().toLocaleString("zh-CN")}`, "",
  "| 页面 | 尺寸 | 结果 | 帧率 | 问题 |", "|---|---|---|---|---|",
  ...results.map(r => `| ${r.page} | ${r.size} | ${r.status} | ${r.fps ? r.fps.fps : "-"} | ${[...r.fail, ...r.warn].join("<br>") || "—"} |`), "",
  ...(auditFail.length || auditWarn.length ? ["", "## 跨页数字对账", "", ...auditFail.map(x => "- FAIL " + x), ...auditWarn.map(x => "- WARN " + x)] : []), "",
  "截图：" + C.out, "", "FAIL 必须修；WARN 须修复或逐条记录豁免证据；本报告不替代外部评审。"].join("\n");
fs.writeFileSync(path.join(C.out, "report.md"), md);
fs.writeFileSync(path.join(C.out, "audit.json"), JSON.stringify({ fail: auditFail, warn: auditWarn }, null, 2));
fs.writeFileSync(path.join(C.out, "report.json"), JSON.stringify(results, null, 2));
const nf = results.filter(r => r.status === "FAIL").length + auditFail.length;
console.log(`\n${nf ? "不通过" : "通过"}：${results.length} 项，FAIL ${nf}，WARN ${results.filter(r => r.status === "WARN").length + auditWarn.length}${auditFail.length + auditWarn.length ? `（含跨页对账 FAIL ${auditFail.length} / WARN ${auditWarn.length}）` : ""}。报告 ${path.join(C.out, "report.md")}`);
await shutdown(nf ? 1 : 0);
