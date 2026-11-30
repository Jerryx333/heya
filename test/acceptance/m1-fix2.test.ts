// M1 第二轮评审修复的黑盒验收测试（主会话编写，测试减负派单允许修改本文件）。
// 新增测试专用开关：file 传输的 discord.sendDelayMs = n —— 每次发送先等待 n 毫秒再写 outbox 文件（不可被中止）。
// 网络：只允许访问本测试自己在 127.0.0.1 上启动的服务器。
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createServer } from "node:http";
import { appendFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import type { AddressInfo } from "node:net";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const HEYA = join(ROOT, "bin", "heya");
const OWNER = "111";
const homes: string[] = [];
const children: ChildProcess[] = [];

after(() => {
	for (const c of children) if (c.exitCode === null && c.signalCode === null) c.kill("SIGKILL");
	if (!process.env.HEYA_KEEP_TEST_HOME) for (const h of homes) rmSync(h, { recursive: true, force: true });
});

type Daemon = { child: ChildProcess; out: () => string; err: () => string; exited: Promise<{ code: number | null; signal: string | null }> };

function writeConfig(home: string, model: Record<string, unknown>, discord: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) {
	const config = {
		model,
		discord: { transport: "file", ownerUserId: OWNER, inbox: join(home, "inbox.jsonl"), outbox: join(home, "outbox.jsonl"), ...discord },
		...extra,
	};
	writeFileSync(join(home, "config.json"), JSON.stringify(config, null, 2));
}
function mkHome(model: Record<string, unknown>, discord: Record<string, unknown> = {}, extra: Record<string, unknown> = {}): string {
	const home = mkdtempSync(join(tmpdir(), "heya-fix2-"));
	homes.push(home);
	writeConfig(home, model, discord, extra);
	writeFileSync(join(home, "inbox.jsonl"), "");
	return home;
}
const faux = (responses: string[], tokensPerSecond = 0) => ({ provider: "faux", responses, tokensPerSecond });

function startDaemon(home: string, env: Record<string, string> = {}): Daemon {
	let out = "";
	let err = "";
	const child = spawn(HEYA, ["daemon"], { env: { ...process.env, HEYA_HOME: home, ...env }, stdio: ["ignore", "pipe", "pipe"] });
	children.push(child);
	child.stdout!.on("data", (d) => (out += d));
	child.stderr!.on("data", (d) => (err += d));
	const exited = new Promise<{ code: number | null; signal: string | null }>((resolve) => child.on("exit", (code, signal) => resolve({ code, signal })));
	return { child, out: () => out, err: () => err, exited };
}
function heya(home: string, args: string[]) {
	return spawnSync(HEYA, args, { env: { ...process.env, HEYA_HOME: home }, encoding: "utf8", timeout: 20_000 });
}
function status(home: string): any {
	const r = heya(home, ["status", "--json"]);
	assert.equal(r.status, 0, `heya status --json 失败：${r.stderr}`);
	return JSON.parse(r.stdout);
}
function send(home: string, msg: { id: string; content: string }) {
	appendFileSync(join(home, "inbox.jsonl"), JSON.stringify({ authorId: OWNER, dm: true, ...msg }) + "\n");
}
function outbox(home: string): any[] {
	const f = join(home, "outbox.jsonl");
	if (!existsSync(f)) return [];
	return readFileSync(f, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
}
const repliesTo = (home: string, id: string) => outbox(home).filter((l) => l.replyTo === id);
async function waitFor<T>(what: string, fn: () => T | undefined | false, ms: number): Promise<T> {
	const end = Date.now() + ms;
	while (Date.now() < end) {
		const v = fn();
		if (v) return v;
		await new Promise((r) => setTimeout(r, 100));
	}
	throw new Error(`等待超时（${ms}ms）：${what}`);
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function within<T>(operation: Promise<T>, ms: number): Promise<T | "timeout"> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	try { return await Promise.race([operation, new Promise<"timeout">(resolve => { timer = setTimeout(() => resolve("timeout"), ms); })]); }
	finally { clearTimeout(timer); }
}
async function drainInbox(home: string) {
	const inbox = join(home, "inbox.jsonl"), size = statSync(inbox).size;
	await waitFor("inbox offset committed", () => {
		const db = new DatabaseSync(join(home, "heya.db"), { readOnly: true });
		try { return Number(db.prepare("SELECT offset FROM inbox_offsets WHERE path=?").get(inbox)?.offset ?? 0) >= size; }
		finally { db.close(); }
	}, 5000);
}
async function ready(home: string, d: Daemon) {
	await waitFor(
		`daemon 就绪；stderr=${d.err()}`,
		() => {
			if (d.child.exitCode !== null || d.child.signalCode !== null) throw new Error(`daemon 提前退出：${d.err()}`);
			try {
				const db = new DatabaseSync(join(home, "heya.db"), { readOnly: true });
				try { return !!db.prepare("SELECT value FROM metadata WHERE key='storage'").get()
					&& db.prepare("SELECT value FROM metadata WHERE key='pid'").get()?.value === String(d.child.pid); }
				finally { db.close(); }
			} catch { return false; }
		},
		20_000,
	);
}
async function stop(d: Daemon) {
	d.child.kill("SIGTERM");
	const r = await within(d.exited, 10_000);
	assert.notEqual(r, "timeout", "SIGTERM 后 10 秒内未退出");
	return r as { code: number | null; signal: string | null };
}
function walk(dir: string): string[] {
	if (!existsSync(dir)) return [];
	return readdirSync(dir).flatMap((n) => {
		const p = join(dir, n);
		return statSync(p).isDirectory() ? walk(p) : [p];
	});
}
const FENCE_LINE = /^```[\w-]*$/;
const fencesBalanced = (s: string) => s.split("\n").filter((x) => FENCE_LINE.test(x.trim())).length % 2 === 0;

async function allChunks(home: string, id: string) {
	return waitFor(`${id} 的全部分片`, () => {
		const x = repliesTo(home, id);
		return x.length > 0 && x.length === x[0].chunks && x;
	}, 20_000);
}

// ---------------------------------------------------------------- G3 切分

test("C3 不需要切分的回复原样发送（围栏样式的正文不被改写）", { timeout: 60_000 }, async () => {
	const text = "```js\n```" + "q".repeat(1000) + "\nend\n```";
	const home = mkHome(faux([text]));
	const d = startDaemon(home);
	await ready(home, d);
	send(home, { id: "m1", content: "x" });
	const ls = await allChunks(home, "m1");
	assert.equal(ls.length, 1);
	assert.equal(ls[0].content, text, "≤2000 字符的回复必须逐字不变");
	assert.equal((await stop(d)).code, 0);
});

test("C3b 硬切不能把行中的反引号变成新的围栏行", { timeout: 60_000 }, async () => {
	const text = "```js\n" + "a".repeat(1990) + "```\n" + "b".repeat(3000) + "\n```";
	const home = mkHome(faux([text]));
	const d = startDaemon(home);
	await ready(home, d);
	send(home, { id: "m1", content: "x" });
	const ls = await allChunks(home, "m1");
	for (const l of ls) {
		assert.ok(l.content.length <= 2000, `第 ${l.chunk} 片 ${l.content.length} 字符`);
		assert.ok(fencesBalanced(l.content), `第 ${l.chunk} 片代码围栏不平衡：${JSON.stringify(l.content.slice(0, 80))}`);
	}
	const norm = (s: string) => s.split("\n").filter((x) => !FENCE_LINE.test(x.trim())).join("");
	assert.equal(norm(ls.map((l) => l.content).join("\n")), norm(text), "去掉围栏行和换行后内容必须一致");
	assert.equal((await stop(d)).code, 0);
});

// ---------------------------------------------------------------- G4 关闭期限

test("C4 发送卡住时 SIGTERM：10 秒内退出码 0；重启后该片记为 unknown 不重发", { skip: process.env.HEYA_TEST_HEAVY === '1' ? false : 'HEYA_TEST_HEAVY=1: real eight-second daemon shutdown deadline', timeout: 90_000 }, async () => {
	const home = mkHome(faux(["slow send"]), { sendDelayMs: 30_000 });
	const d1 = startDaemon(home);
	await ready(home, d1);
	send(home, { id: "m1", content: "x" });
	await sleep(2500);
	const t0 = Date.now();
	const r = await stop(d1);
	assert.equal(r.code, 0);
	assert.ok(Date.now() - t0 < 10_000);
	writeConfig(home, faux(["after"]));
	const d2 = startDaemon(home);
	await ready(home, d2);
	await drainInbox(home);
	assert.equal(status(home).outbox.unknown, 1, "退出时在途的分片重启后应为 unknown");
	assert.ok(repliesTo(home, "m1").length <= 1);
	assert.equal((await stop(d2)).code, 0);
});

// ---------------------------------------------------------------- G8 status 只读

test("C8 heya status 不创建、不修改任何文件", { timeout: 60_000 }, async () => {
	const home = mkHome(faux(["x"]));
	const snap = () => Object.fromEntries(walk(home).map((f) => [relative(home, f), `${statSync(f).mtimeMs}:${readFileSync(f).toString("base64")}`]));
	const before = snap();
	assert.equal(status(home).running, false);
	assert.deepEqual(snap(), before, "没有 daemon 时 status 不得创建或修改文件");

	const d = startDaemon(home);
	await ready(home, d);
	assert.equal((await stop(d)).code, 0);
	const afterStop = snap();
	assert.equal(status(home).running, false);
	assert.deepEqual(snap(), afterStop, "daemon 停止后 status 不得修改锁文件或数据库");
});

// ---------------------------------------------------------------- G9 密钥（本地回显服务器）

test("C12 供应商错误回显密钥：回复、日志、数据库（含 WAL，运行中与停止后）都没有密钥", { timeout: 120_000 }, async () => {
	const SECRET = "sk-test-ECHO-41b7e2d9";
	let sawAuth = "";
	const server = createServer((req, res) => {
		sawAuth = String(req.headers.authorization ?? "");
		req.resume();
		res.writeHead(401, { "content-type": "application/json" });
		res.end(JSON.stringify({ error: { message: `invalid api key: ${sawAuth}`, type: "invalid_request_error" } }));
	});
	await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
	const port = (server.address() as AddressInfo).port;
	try {
		const home = mkHome({ provider: "openai-completions", baseUrl: `http://127.0.0.1:${port}/v1`, modelId: "test-model", apiKeyEnv: "HEYA_TEST_KEY" });
		const d = startDaemon(home, { HEYA_TEST_KEY: SECRET });
		await ready(home, d);
		send(home, { id: "m1", content: "hi" });
		const lines = await waitFor("m1 的错误提示", () => repliesTo(home, "m1").length > 0 && repliesTo(home, "m1"), 90_000);
		assert.ok(sawAuth.includes(SECRET), "测试前提：请求确实带了密钥到本地服务器");
		assert.ok(lines[0].content.length > 0);
		const scan = (label: string) => {
			const st = heya(home, ["status", "--json"]);
			const ob = heya(home, ["outbox", "list", "--json"]);
			const hay: [string, string][] = [["stdout", d.out()], ["stderr", d.err()], ["status", st.stdout + st.stderr], ["outbox list", ob.stdout + ob.stderr]];
			for (const f of walk(home)) hay.push([relative(home, f), readFileSync(f).toString("latin1")]);
			for (const [where, text] of hay) assert.ok(!text.includes(SECRET), `${label}：密钥出现在 ${where}`);
		};
		scan("运行中");
		assert.equal((await stop(d)).code, 0);
		scan("停止后");
	} finally {
		server.close();
	}
});
