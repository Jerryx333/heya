// M1 黑盒验收测试（主会话编写，测试减负派单允许修改本文件）。
// 只通过 bin/heya 命令、HEYA_HOME 下的 config.json 和 file 传输的 inbox/outbox 文件观察行为。
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { once } from "node:events";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { appendFileSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const HEYA = join(ROOT, "bin", "heya");
const OWNER = "111";
const homes: string[] = [];
const children: ChildProcess[] = [];

after(() => {
	for (const c of children) if (c.exitCode === null && c.signalCode === null) c.kill("SIGKILL");
	if (!process.env.HEYA_KEEP_TEST_HOME) for (const h of homes) rmSync(h, { recursive: true, force: true });
});

type Daemon = { child: ChildProcess; out: () => string; err: () => string; exited: Promise<number | null> };

function mkHome(model: Record<string, unknown>, discord: Record<string, unknown> = {}, extra: Record<string, unknown> = {}): string {
	const home = mkdtempSync(join(tmpdir(), "heya-acc-"));
	homes.push(home);
	const config = {
		model,
		discord: { transport: "file", ownerUserId: OWNER, inbox: join(home, "inbox.jsonl"), outbox: join(home, "outbox.jsonl"), ...discord },
		...extra,
	};
	writeFileSync(join(home, "config.json"), JSON.stringify(config, null, 2));
	writeFileSync(join(home, "inbox.jsonl"), "");
	return home;
}

function faux(responses: string[], tokensPerSecond = 0): Record<string, unknown> {
	return { provider: "faux", responses, tokensPerSecond };
}

function startDaemon(home: string, env: Record<string, string> = {}): Daemon {
	let out = "";
	let err = "";
	const child = spawn(HEYA, ["daemon"], { env: { ...process.env, HEYA_HOME: home, ...env }, stdio: ["ignore", "pipe", "pipe"] });
	children.push(child);
	child.stdout!.on("data", (d) => (out += d));
	child.stderr!.on("data", (d) => (err += d));
	const exited = new Promise<number | null>((resolve) => child.on("exit", (code) => resolve(code)));
	return { child, out: () => out, err: () => err, exited };
}

function heya(home: string, args: string[], env: Record<string, string> = {}) {
	return spawnSync(HEYA, args, { env: { ...process.env, HEYA_HOME: home, ...env }, encoding: "utf8", timeout: 20_000 });
}

function status(home: string): any {
	const r = heya(home, ["status", "--json"]);
	assert.equal(r.status, 0, `heya status --json 失败：${r.stderr}`);
	return JSON.parse(r.stdout);
}

function send(home: string, msg: { id: string; authorId?: string; dm?: boolean; content: string }) {
	appendFileSync(join(home, "inbox.jsonl"), JSON.stringify({ authorId: OWNER, dm: true, ...msg }) + "\n");
}

type OutLine = { to: string; content: string; replyTo?: string; chunk: number; chunks: number };
function outbox(home: string): OutLine[] {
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
			if (d.child.exitCode !== null) throw new Error(`daemon 提前退出 ${d.child.exitCode}：${d.err()}`);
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
	const code = await within(d.exited, 10_000);
	assert.notEqual(code, "timeout", "SIGTERM 后 10 秒内未退出");
	return code;
}

function walk(dir: string): string[] {
	if (!existsSync(dir)) return [];
	return readdirSync(dir).flatMap((n) => {
		const p = join(dir, n);
		return statSync(p).isDirectory() ? walk(p) : [p];
	});
}

// ---------------------------------------------------------------- T1

test("A1 脚手架：精确锁版本、lockfile、engines、--version、依赖边界", () => {
	const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
	const deps = { ...pkg.dependencies };
	for (const name of ["@earendil-works/pi-durable", "@earendil-works/pi-ai", "@earendil-works/chord"]) {
		assert.equal(deps[name], "1.1.0", `${name} 必须精确锁定 1.1.0`);
	}
	for (const [name, v] of Object.entries({ ...pkg.dependencies, ...pkg.devDependencies })) {
		assert.match(String(v), /^\d+\.\d+\.\d+$/, `${name} 未精确锁版本：${v}`);
	}
	assert.match(String(pkg.engines?.node ?? ""), />=\s*22\.19/, "engines.node 须为 >=22.19");
	const lock = JSON.parse(readFileSync(join(ROOT, "package-lock.json"), "utf8"));
	assert.ok(lock.lockfileVersion >= 3, "需要 package-lock.json（lockfileVersion ≥ 3）");

	const r = spawnSync(HEYA, ["--version"], { encoding: "utf8" });
	assert.equal(r.status, 0, r.stderr);
	assert.equal(r.stdout.trim(), pkg.version);

	for (const f of walk(join(ROOT, "src")).filter((p) => p.endsWith(".ts"))) {
		const rel = relative(ROOT, f);
		const src = readFileSync(f, "utf8");
		if (/from\s+["']@earendil-works\//.test(src) || /import\(\s*["']@earendil-works\//.test(src)) {
			assert.ok(rel.startsWith("src/core/"), `${rel} 不得直接 import @earendil-works/*`);
		}
		if (/from\s+["']discord\.js["']/.test(src) || /import\(\s*["']discord\.js["']/.test(src)) {
			assert.ok(rel.startsWith("src/channels/discord/"), `${rel} 不得直接 import discord.js`);
		}
	}
});

// ---------------------------------------------------------------- T2

test("A2 私聊一条消息，收到模型回复", { timeout: 60_000 }, async () => {
	const home = mkHome(faux(["hello from heya"]));
	const d = startDaemon(home);
	await ready(home, d);
	send(home, { id: "m1", content: "hi" });
	const lines = await waitFor("m1 的回复", () => repliesTo(home, "m1").length > 0 && repliesTo(home, "m1"), 20_000);
	assert.equal(lines.length, 1);
	assert.equal(lines[0].content, "hello from heya");
	assert.equal(lines[0].to, OWNER);
	assert.equal(await stop(d), 0);
});

test("A9 单实例：第二个 daemon 拒绝启动", { timeout: 60_000 }, async () => {
	const home = mkHome(faux(["x"]));
	const d = startDaemon(home);
	await ready(home, d);
	const second = heya(home, ["daemon"]);
	assert.notEqual(second.status, 0, "第二个 daemon 应以非零退出");
	assert.match(second.stderr, /already running/i);
	assert.equal(d.child.exitCode, null, "第一个 daemon 不应受影响");
	assert.equal(await stop(d), 0);
});

test("A10 status 报告运行状态，SIGTERM 优雅退出", { timeout: 60_000 }, async () => {
	const home = mkHome(faux(["x"]));
	const before = status(home);
	assert.equal(before.running, false);
	const d = startDaemon(home);
	await ready(home, d);
	const s = status(home);
	assert.equal(s.running, true);
	assert.equal(s.pid, d.child.pid);
	assert.equal(await stop(d), 0);
	assert.equal(status(home).running, false);
});

test("A11 两个数据库都是 WAL + synchronous=FULL", { timeout: 60_000 }, async () => {
	const home = mkHome(faux(["x"]));
	const d = startDaemon(home);
	await ready(home, d);
	const s = status(home);
	for (const db of ["stateDb", "heyaDb"]) {
		assert.equal(s.storage?.[db]?.synchronous, "FULL", `${db}.synchronous`);
		assert.equal(String(s.storage?.[db]?.journalMode).toLowerCase(), "wal", `${db}.journalMode`);
	}
	assert.ok(existsSync(join(home, "state.db")) && existsSync(join(home, "heya.db")));
	assert.equal(await stop(d), 0);
});

// ---------------------------------------------------------------- T3

test("A3 白名单：非老板私聊和群消息被忽略", { timeout: 60_000 }, async () => {
	const home = mkHome(faux(["only reply"]));
	const d = startDaemon(home);
	await ready(home, d);
	send(home, { id: "x1", authorId: "999", content: "hi" });
	send(home, { id: "x2", dm: false, content: "hi" });
	send(home, { id: "m2", content: "hi" });
	const lines = await waitFor("m2 的回复", () => repliesTo(home, "m2").length > 0 && repliesTo(home, "m2"), 20_000);
	assert.equal(lines[0].content, "only reply", "被忽略的消息不应消耗模型回复");
	await drainInbox(home);
	assert.deepEqual(repliesTo(home, "x1"), []);
	assert.deepEqual(repliesTo(home, "x2"), []);
	assert.ok(outbox(home).every((l) => l.to === OWNER));
	assert.equal(await stop(d), 0);
});

test("A4 去重：同一消息 ID 只处理一次", { timeout: 60_000 }, async () => {
	const home = mkHome(faux(["r1", "r2"]));
	const d = startDaemon(home);
	await ready(home, d);
	send(home, { id: "m1", content: "hi" });
	send(home, { id: "m1", content: "hi" });
	await waitFor("m1 的回复", () => repliesTo(home, "m1").length > 0, 20_000);
	send(home, { id: "m3", content: "again" });
	const m3 = await waitFor("m3 的回复", () => repliesTo(home, "m3").length > 0 && repliesTo(home, "m3"), 20_000);
	await drainInbox(home);
	const m1 = repliesTo(home, "m1");
	assert.equal(m1.length, 1);
	assert.equal(m1[0].content, "r1");
	assert.equal(m3[0].content, "r2");
	assert.equal(await stop(d), 0);
});

// ---------------------------------------------------------------- T4

const FENCE_LINE = /^```[\w-]*$/;
test("A5 长回复切分：每片 ≤2000 字符、代码围栏平衡、内容不丢", { timeout: 60_000 }, async () => {
	const code = Array.from({ length: 60 }, (_, i) => `const line${String(i).padStart(2, "0")} = "${"x".repeat(60)}";`).join("\n");
	const text = `开头说明\n\n\`\`\`js\n${code}\n\`\`\`\n\n结尾说明`;
	assert.ok(text.length > 4000);
	const home = mkHome(faux([text]));
	const d = startDaemon(home);
	await ready(home, d);
	send(home, { id: "m1", content: "long" });
	const lines = await waitFor(
		"m1 的全部分片",
		() => {
			const ls = repliesTo(home, "m1");
			return ls.length > 0 && ls.length === ls[0].chunks && ls;
		},
		30_000,
	);
	assert.ok(lines.length >= 3, `应至少切成 3 片，实际 ${lines.length}`);
	lines.forEach((l, i) => {
		assert.equal(l.chunk, i, "分片按顺序发送");
		assert.ok(l.content.length <= 2000, `第 ${i} 片 ${l.content.length} 字符`);
		const fences = l.content.split("\n").filter((x) => FENCE_LINE.test(x.trim())).length;
		assert.equal(fences % 2, 0, `第 ${i} 片代码围栏不平衡`);
	});
	const strip = (s: string) => s.split("\n").filter((x) => !FENCE_LINE.test(x.trim()) && x.trim() !== "");
	assert.deepEqual(strip(lines.map((l) => l.content).join("\n")), strip(text));
	assert.equal(await stop(d), 0);
});

test("A7 发送失败自动重试，最终只送达一次", { timeout: 60_000 }, async () => {
	const home = mkHome(faux(["after retry"]), { failSends: 2 }, { outbox: { retryBaseMs: 100 } });
	const d = startDaemon(home);
	await ready(home, d);
	send(home, { id: "m1", content: "hi" });
	await waitFor("m1 的回复", () => repliesTo(home, "m1").length > 0, 30_000);
	await drainInbox(home);
	const m1 = repliesTo(home, "m1");
	assert.equal(m1.length, 1);
	assert.equal(m1[0].content, "after retry");
	const s = status(home);
	assert.ok(s.outbox.sent >= 1);
	assert.equal(s.outbox.failed, 0);
	assert.equal(s.outbox.pending, 0);
	assert.equal(await stop(d), 0);
});

// ---------------------------------------------------------------- T5

test("A6 崩溃续跑：回复生成中被 kill -9，重启后恰好送达一次", { skip: process.env.HEYA_TEST_HEAVY === '1' ? false : 'HEYA_TEST_HEAVY=1: slow faux generation across crash/restart', timeout: 120_000 }, async () => {
	const reply = "这是一段比较长的回复，用来让生成过程持续几秒钟。".repeat(12);
	const home = mkHome(faux([reply], 10));
	const d1 = startDaemon(home);
	await ready(home, d1);
	send(home, { id: "m1", content: "hi" });
	await sleep(1500);
	assert.deepEqual(repliesTo(home, "m1"), [], "被杀之前不应已送达（加大回复长度或调低 tokensPerSecond 前先确认 faux 速率生效）");
	d1.child.kill("SIGKILL");
	await d1.exited;
	const d2 = startDaemon(home);
	await ready(home, d2);
	await waitFor("重启后 m1 的回复", () => repliesTo(home, "m1").length > 0, 90_000);
	await drainInbox(home);
	const m1 = repliesTo(home, "m1");
	const full = m1.filter((l) => l.chunk === 0);
	assert.equal(full.length, 1, `m1 应恰好送达一次，实际：${JSON.stringify(m1)}`);
	assert.equal(m1.map((l) => l.content).join(""), reply);
	assert.equal(await stop(d2), 0);
});

// ---------------------------------------------------------------- T6

test("A12 密钥不泄露：模型调用失败时回一条错误提示，任何输出和文件里都没有密钥", { skip: process.env.HEYA_TEST_HEAVY === '1' ? false : 'HEYA_TEST_HEAVY=1: real connection failure and 1s + 4s model retry backoff', timeout: 150_000 }, async () => {
	const SECRET = "sk-test-SECRET-7f3a9c";
	const home = mkHome({ provider: "openai-completions", baseUrl: "http://127.0.0.1:9/v1", modelId: "test-model", apiKeyEnv: "HEYA_TEST_KEY" });
	const d = startDaemon(home, { HEYA_TEST_KEY: SECRET });
	await ready(home, d);
	send(home, { id: "m1", content: "hi" });
	const lines = await waitFor("m1 的错误提示", () => repliesTo(home, "m1").length > 0 && repliesTo(home, "m1"), 120_000);
	assert.ok(lines[0].content.length > 0);
	const s = heya(home, ["status", "--json"]);
	assert.equal(await stop(d), 0);
	const haystacks: [string, string][] = [
		["stdout", d.out()],
		["stderr", d.err()],
		["status", s.stdout + s.stderr],
	];
	for (const f of walk(home)) haystacks.push([relative(home, f), readFileSync(f).toString("latin1")]);
	for (const [where, text] of haystacks) assert.ok(!text.includes(SECRET), `密钥出现在 ${where}`);
});

test("A12b 缺少密钥环境变量时 daemon 报错退出并指出变量名", { timeout: 30_000 }, async () => {
	const home = mkHome({ provider: "openai-responses", baseUrl: "http://127.0.0.1:9/v1", modelId: "m", apiKeyEnv: "HEYA_TEST_MISSING_KEY" });
	const env = { ...process.env, HEYA_HOME: home };
	delete env.HEYA_TEST_MISSING_KEY;
	const r = spawnSync(HEYA, ["daemon"], { env, encoding: "utf8", timeout: 20_000 });
	assert.notEqual(r.status, 0);
	assert.match(r.stderr, /HEYA_TEST_MISSING_KEY/);
});

// ---------------------------------------------------------------- T7

test("A14 discord 传输：缺少 token 环境变量时报错并指出变量名（之后按间隔重试）", { timeout: 30_000 }, async () => {
	const home = mkHome(faux(["x"]), { transport: "discord", tokenEnv: "HEYA_TEST_DISCORD_TOKEN", inbox: undefined, outbox: undefined });
	const env = { ...process.env, HEYA_HOME: home };
	delete env.HEYA_TEST_DISCORD_TOKEN;
	// The daemon keeps retrying a missing token (resolveDiscordTokenWithRetry, its intervals in
	// token-fallback.test.ts) instead of exiting; read until the error names the variable.
	const child = spawn(HEYA, ["daemon"], { env, stdio: ["ignore", "ignore", "pipe"] });
	const exited = once(child, "exit");
	const wanted = /Discord token unavailable: environment HEYA_TEST_DISCORD_TOKEN/;
	let stderr = "", stayed = false;
	const limit = setTimeout(() => child.kill("SIGKILL"), 15_000);
	try {
		for await (const chunk of child.stderr!) { stderr += chunk; if (wanted.test(stderr)) break; }
		// Still running a second later: it waits to retry (the first retry is ten seconds out).
		stayed = await Promise.race([exited.then(() => false), new Promise<boolean>(resolve => setTimeout(resolve, 1000, true))]);
	} finally { clearTimeout(limit); if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL"); await exited; }
	assert.match(stderr, wanted);
	assert.ok(stayed, "the daemon waits to retry rather than exiting");
	assert.ok(existsSync(join(ROOT, "src", "channels", "discord")), "需要 src/channels/discord/");
});

// ---------------------------------------------------------------- T8

test("A13 launchd 模板：plist 合法，绝对路径，KeepAlive，带 HEYA_HOME", () => {
	// file 传输仅用于测试（design 决定 24），launchd 模板按真实部署用 discord 传输；生成模板不需要 token。
	const home = mkHome(faux(["x"]), { transport: "discord", tokenEnv: "HEYA_TEST_DISCORD_TOKEN", inbox: undefined, outbox: undefined });
	const r = heya(home, ["launchd", "render"]);
	assert.equal(r.status, 0, r.stderr);
	const f = join(home, "ai.heya.daemon.plist");
	writeFileSync(f, r.stdout);
	assert.equal(spawnSync("plutil", ["-lint", f]).status, 0, "plutil -lint 未通过");
	const j = JSON.parse(spawnSync("plutil", ["-convert", "json", "-o", "-", f], { encoding: "utf8" }).stdout);
	assert.equal(j.Label, "ai.heya.daemon");
	assert.ok(j.KeepAlive, "需要 KeepAlive");
	assert.equal(j.RunAtLoad, true);
	const prog: string[] = j.ProgramArguments;
	assert.ok(prog[0].startsWith("/") && existsSync(prog[0]), `ProgramArguments[0] 须为存在的绝对路径：${prog[0]}`);
	assert.ok(prog.includes("daemon"));
	assert.equal(j.EnvironmentVariables?.HEYA_HOME, home);
	for (const k of ["StandardOutPath", "StandardErrorPath"]) assert.ok(String(j[k]).startsWith("/"), `${k} 须为绝对路径`);
});
