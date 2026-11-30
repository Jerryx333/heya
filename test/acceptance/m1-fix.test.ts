// M1 评审修复轮的黑盒验收测试（主会话编写，测试减负派单允许修改本文件）。
// 新增的测试专用开关：file 传输的 discord.crashAfterSends = n —— 第 n 次成功写入 outbox 文件后进程立即 SIGKILL 自己。
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { statSync, appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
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

type Daemon = { child: ChildProcess; err: () => string; exited: Promise<{ code: number | null; signal: string | null }> };

function writeConfig(home: string, model: Record<string, unknown>, discord: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) {
	const config = {
		model,
		discord: { transport: "file", ownerUserId: OWNER, inbox: join(home, "inbox.jsonl"), outbox: join(home, "outbox.jsonl"), ...discord },
		...extra,
	};
	writeFileSync(join(home, "config.json"), JSON.stringify(config, null, 2));
}

function mkHome(model: Record<string, unknown>, discord: Record<string, unknown> = {}, extra: Record<string, unknown> = {}): string {
	const home = mkdtempSync(join(tmpdir(), "heya-fix-"));
	homes.push(home);
	writeConfig(home, model, discord, extra);
	writeFileSync(join(home, "inbox.jsonl"), "");
	return home;
}
const faux = (responses: string[], tokensPerSecond = 0) => ({ provider: "faux", responses, tokensPerSecond });

function startDaemon(home: string): Daemon {
	let err = "";
	const child = spawn(HEYA, ["daemon"], { env: { ...process.env, HEYA_HOME: home }, stdio: ["ignore", "ignore", "pipe"] });
	children.push(child);
	child.stderr!.on("data", (d) => (err += d));
	const exited = new Promise<{ code: number | null; signal: string | null }>((resolve) => child.on("exit", (code, signal) => resolve({ code, signal })));
	return { child, err: () => err, exited };
}

function heya(home: string, args: string[]) {
	return spawnSync(HEYA, args, { env: { ...process.env, HEYA_HOME: home }, encoding: "utf8", timeout: 20_000 });
}
function status(home: string): any {
	const r = heya(home, ["status", "--json"]);
	assert.equal(r.status, 0, `heya status --json 失败：${r.stderr}`);
	return JSON.parse(r.stdout);
}
function outboxItems(home: string): any[] {
	const r = heya(home, ["outbox", "list", "--json"]);
	assert.equal(r.status, 0, `heya outbox list --json 失败：${r.stderr}`);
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

// ---------------------------------------------------------------- F1

test("B1 发送后、记账前崩溃：重启不重发，记为 unknown；后续回复不受阻；resolve drop 清掉", { timeout: 90_000 }, async () => {
	const home = mkHome(faux(["first reply"]), { crashAfterSends: 1 });
	const d1 = startDaemon(home);
	await ready(home, d1);
	send(home, { id: "m1", content: "hi" });
	const ex = await within(d1.exited, 20_000);
	assert.notEqual(ex, "timeout", "crashAfterSends=1 时写入第一片后应自杀");
	assert.equal(repliesTo(home, "m1").length, 1);

	writeConfig(home, faux(["after restart"]));
	const d2 = startDaemon(home);
	await ready(home, d2);
	await drainInbox(home);
	assert.equal(repliesTo(home, "m1").length, 1, "重启后不得重发已写出的分片");
	const s = status(home);
	assert.equal(s.outbox.unknown, 1);
	assert.equal(s.outbox.pending, 0);

	send(home, { id: "m2", content: "next" });
	const m2 = await waitFor("m2 的回复", () => repliesTo(home, "m2").length > 0 && repliesTo(home, "m2"), 20_000);
	assert.equal(m2[0].content, "after restart", "unknown 不应阻塞之后独立的回复");

	const items = outboxItems(home);
	const unknown = items.filter((i) => i.status === "unknown");
	assert.equal(unknown.length, 1);
	assert.equal(unknown[0].replyTo, "m1");
	const r = heya(home, ["outbox", "resolve", String(unknown[0].id), "drop"]);
	assert.equal(r.status, 0, r.stderr);
	assert.equal(status(home).outbox.unknown, 0);
	await drainInbox(home);
	assert.equal(repliesTo(home, "m1").length, 1, "drop 不应发送");
	assert.equal((await stop(d2)).code, 0);
});

// ---------------------------------------------------------------- F6

test("B6 发送失败耗尽后只阻塞本条回复；resolve retry 重新投递", { timeout: 90_000 }, async () => {
	const home = mkHome(faux(["lost reply", "second reply"]), { failSends: 8 }, { outbox: { retryBaseMs: 10 } });
	const d = startDaemon(home);
	await ready(home, d);
	send(home, { id: "m1", content: "hi" });
	await waitFor("m1 标为 failed", () => status(home).outbox.failed === 1, 40_000);
	send(home, { id: "m2", content: "next" });
	const m2 = await waitFor("m2 的回复", () => repliesTo(home, "m2").length > 0 && repliesTo(home, "m2"), 20_000);
	assert.equal(m2[0].content, "second reply");
	assert.equal(repliesTo(home, "m1").length, 0);

	const failed = outboxItems(home).filter((i) => i.status === "failed");
	assert.equal(failed.length, 1);
	assert.equal(failed[0].replyTo, "m1");
	const r = heya(home, ["outbox", "resolve", String(failed[0].id), "retry"]);
	assert.equal(r.status, 0, r.stderr);
	const m1 = await waitFor("retry 后 m1 的回复", () => repliesTo(home, "m1").length > 0 && repliesTo(home, "m1"), 20_000);
	assert.equal(m1[0].content, "lost reply");
	assert.equal(status(home).outbox.failed, 0);
	const bad = heya(home, ["outbox", "resolve", "999999", "retry"]);
	assert.notEqual(bad.status, 0, "不存在的 id 应报错");
	assert.equal((await stop(d)).code, 0);
});

// ---------------------------------------------------------------- F2

test("B2 同时启动多个 daemon：每次恰好一个存活", { skip: process.env.HEYA_TEST_HEAVY === '1' ? false : 'HEYA_TEST_HEAVY=1: five rounds of simultaneous daemon startups', timeout: 120_000 }, async () => {
	for (let round = 0; round < 5; round++) {
		const home = mkHome(faux(["x"]));
		const ds = [startDaemon(home), startDaemon(home), startDaemon(home)];
		await waitFor("two competing daemons exit", () => ds.filter(d => d.child.exitCode !== null || d.child.signalCode !== null).length === 2, 5000);
		const alive = ds.filter((d) => d.child.exitCode === null && d.child.signalCode === null);
		assert.equal(alive.length, 1, `第 ${round} 轮存活 ${alive.length} 个；stderr=${ds.map((d) => d.err()).join(" | ")}`);
		for (const d of ds.filter((x) => !alive.includes(x))) assert.match(d.err(), /already running/i);
		assert.equal(status(home).pid, alive[0].child.pid);
		assert.equal((await stop(alive[0])).code, 0);
	}
});

test("B3 没有活着的持有者时，daemon.lock 里不论写着什么都视为陈旧", { timeout: 60_000 }, async () => {
	const home = mkHome(faux(["x"]));
	writeFileSync(join(home, "daemon.lock"), `${process.pid}\n`);
	assert.equal(status(home).running, false, "锁文件里是一个无关的存活 pid，不应判为运行中");
	const d = startDaemon(home);
	await ready(home, d);
	assert.equal(status(home).pid, d.child.pid);
	d.child.kill("SIGKILL");
	await d.exited;
	assert.equal(status(home).running, false, "kill -9 后应判为未运行");
	const d2 = startDaemon(home);
	await ready(home, d2);
	assert.equal((await stop(d2)).code, 0);
});

// ---------------------------------------------------------------- F4

test("B4 生成中 SIGTERM：10 秒内退出码 0，重启后恰好送达一次", { skip: process.env.HEYA_TEST_HEAVY === '1' ? false : 'HEYA_TEST_HEAVY=1: slow faux generation across graceful restart', timeout: 120_000 }, async () => {
	const reply = "生成到一半收到 SIGTERM 的回复内容。".repeat(15);
	const home = mkHome(faux([reply], 10));
	const d1 = startDaemon(home);
	await ready(home, d1);
	send(home, { id: "m1", content: "hi" });
	await sleep(1500);
	assert.equal(repliesTo(home, "m1").length, 0, "SIGTERM 之前不应已送达");
	const t0 = Date.now();
	const r = await stop(d1);
	assert.equal(r.code, 0);
	assert.ok(Date.now() - t0 < 10_000);
	const d2 = startDaemon(home);
	await ready(home, d2);
	await waitFor("重启后 m1 的回复", () => repliesTo(home, "m1").length > 0, 90_000);
	await drainInbox(home);
	const m1 = repliesTo(home, "m1");
	assert.equal(m1.filter((l) => l.chunk === 0).length, 1);
	assert.equal(m1.map((l) => l.content).join(""), reply);
	assert.equal((await stop(d2)).code, 0);
});

// ---------------------------------------------------------------- F5

test("B5 无法按行切分的回复：硬切发送，daemon 不崩，后续消息照常", { timeout: 90_000 }, async () => {
	const longFenceLine = "```\n" + "x".repeat(2600) + "\n```";
	const hugeGrapheme = "e" + "́".repeat(2100);
	const home = mkHome(faux([longFenceLine, hugeGrapheme, "ok"]));
	const d = startDaemon(home);
	await ready(home, d);
	for (const id of ["m1", "m2"]) {
		send(home, { id, content: id });
		const ls = await waitFor(`${id} 的全部分片`, () => {
			const x = repliesTo(home, id);
			return x.length > 0 && x.length === x[0].chunks && x;
		}, 20_000);
		for (const l of ls) assert.ok(l.content.length <= 2000, `${id} 分片 ${l.content.length} 字符`);
		for (const l of ls) {
			const fences = l.content.split("\n").filter((x: string) => /^```[\w-]*$/.test(x.trim())).length;
			assert.equal(fences % 2, 0, `${id} 第 ${l.chunk} 片代码围栏不平衡`);
		}
	}
	assert.equal(repliesTo(home, "m1").map((l) => l.content).join("").replace(/```\n?/g, "").replace(/\n/g, ""), "x".repeat(2600));
	assert.equal(repliesTo(home, "m2").map((l) => l.content).join(""), hugeGrapheme);
	send(home, { id: "m3", content: "m3" });
	const m3 = await waitFor("m3 的回复", () => repliesTo(home, "m3").length > 0 && repliesTo(home, "m3"), 20_000);
	assert.equal(m3[0].content, "ok");
	assert.equal(d.child.exitCode, null);
	assert.equal((await stop(d)).code, 0);
});
