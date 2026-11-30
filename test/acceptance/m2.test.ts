// M2 黑盒验收测试（主会话编写，测试减负派单允许修改本文件）：工具、审批、定时任务、备份。
// 网络：只允许访问本测试自己在 127.0.0.1 上启动的服务器。
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { statSync, appendFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import { DatabaseSync } from "node:sqlite";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const HEYA = join(ROOT, "bin", "heya");
const OWNER = "111";
const ENV_SECRET = "sk-test-ENV-5c1e0a77";
const homes: string[] = [];
const children: ChildProcess[] = [];

after(() => {
	for (const c of children) if (c.exitCode === null && c.signalCode === null) c.kill("SIGKILL");
	if (!process.env.HEYA_KEEP_TEST_HOME) for (const h of homes) rmSync(h, { recursive: true, force: true });
});

const TOOL_SCRIPT = `
import { appendFileSync, existsSync } from "node:fs";
const [, , calls, mode, ...args] = process.argv;
const leak = Object.values(process.env).some((v) => String(v).includes("sk-test-ENV-"));
appendFileSync(calls, JSON.stringify({ mode, args, leak }) + "\\n");
if (mode === "slow") {
  const deadline = Date.now() + 10000;
  while (!existsSync(calls + ".release")) {
    if (Date.now() >= deadline) throw new Error("test tool release timed out");
    await new Promise((r) => setTimeout(r, 25));
  }
}
console.log("ok:" + mode + ":" + args.join("|"));
`;

type Daemon = { child: ChildProcess; err: () => string; exited: Promise<{ code: number | null; signal: string | null }> };

function tool(home: string, mode: string, level: string, param = "text") {
	return {
		description: `测试工具 ${mode}`,
		argv: [process.execPath, join(home, "tool.mjs"), join(home, "calls.jsonl"), mode, `{${param}}`],
		parameters: { [param]: { type: "string", description: "参数" } },
		required: [param],
		level,
		timeoutMs: 30_000,
	};
}

function writeConfig(home: string, cfg: Record<string, unknown>) {
	const { discord = {}, ...rest } = cfg as { discord?: Record<string, unknown> };
	writeFileSync(
		join(home, "config.json"),
		JSON.stringify({ discord: { transport: "file", ownerUserId: OWNER, inbox: join(home, "inbox.jsonl"), outbox: join(home, "outbox.jsonl"), ...discord }, ...rest }, null, 2),
	);
}
function mkHome(build: (home: string) => Record<string, unknown>): string {
	const home = mkdtempSync(join(tmpdir(), "heya-m2-"));
	homes.push(home);
	writeFileSync(join(home, "tool.mjs"), TOOL_SCRIPT);
	writeFileSync(join(home, "inbox.jsonl"), "");
	writeConfig(home, build(home));
	return home;
}
const faux = (responses: unknown[], tokensPerSecond = 0) => ({ provider: "faux", responses, tokensPerSecond });
const call = (name: string, args: Record<string, unknown>) => ({ toolCall: { name, arguments: args } });

function startDaemon(home: string): Daemon {
	let err = "";
	const child = spawn(HEYA, ["daemon"], { env: { ...process.env, HEYA_HOME: home, HEYA_TEST_KEY: ENV_SECRET }, stdio: ["ignore", "ignore", "pipe"] });
	children.push(child);
	child.stderr!.on("data", (d) => (err += d));
	const exited = new Promise<{ code: number | null; signal: string | null }>((resolve) => child.on("exit", (code, signal) => resolve({ code, signal })));
	return { child, err: () => err, exited };
}
function heya(home: string, args: string[], env: Record<string, string> = {}) {
	return spawnSync(HEYA, args, { env: { ...process.env, HEYA_HOME: home, ...env }, encoding: "utf8", timeout: 30_000 });
}
function status(home: string): any {
	const r = heya(home, ["status", "--json"]);
	assert.equal(r.status, 0, `heya status --json 失败：${r.stderr}`);
	return JSON.parse(r.stdout);
}
function send(home: string, msg: Record<string, unknown>) {
	appendFileSync(join(home, "inbox.jsonl"), JSON.stringify({ authorId: OWNER, dm: true, ...msg }) + "\n");
}
function approve(home: string, approvalId: string, decision: "approve" | "reject", authorId = OWNER) {
	appendFileSync(join(home, "inbox.jsonl"), JSON.stringify({ type: "approval", approvalId, decision, authorId }) + "\n");
}
function lines(home: string, file: string): any[] {
	const f = join(home, file);
	if (!existsSync(f)) return [];
	return readFileSync(f, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
}
const outbox = (home: string) => lines(home, "outbox.jsonl");
const calls = (home: string) => lines(home, "calls.jsonl");
const repliesTo = (home: string, id: string) => outbox(home).filter((l) => l.replyTo === id && !l.approvalId);
const approvals = (home: string) => outbox(home).filter((l) => l.approvalId);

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
async function kill9(d: Daemon) {
	d.child.kill("SIGKILL");
	await d.exited;
}
const reply = (home: string, id: string, ms = 20_000) =>
	waitFor(`${id} 的回复`, () => repliesTo(home, id).length > 0 && repliesTo(home, id), ms);

function shanghai(offsetSec = 0) {
	const d = new Date(Date.now() + offsetSec * 1000);
	const parts = Object.fromEntries(
		new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" })
			.formatToParts(d)
			.map((p) => [p.type, p.value]),
	);
	return { date: `${parts.year}-${parts.month}-${parts.day}`, time: `${parts.hour}:${parts.minute}:${parts.second}`, secOfDay: +parts.hour * 3600 + +parts.minute * 60 + +parts.second };
}

// ---------------------------------------------------------------- H1 工具

test("D1 只读工具：模型调用 → 执行一次 → 回复；工具拿不到 daemon 的密钥环境变量", { timeout: 60_000 }, async () => {
	const home = mkHome((h) => ({ model: faux([call("echo_read", { text: "hello" }), "done"]), tools: { echo_read: tool(h, "read", "read") } }));
	const d = startDaemon(home);
	await ready(home, d);
	send(home, { id: "m1", content: "调用工具" });
	const r = await reply(home, "m1");
	assert.equal(r[r.length - 1].content, "done");
	const c = calls(home);
	assert.equal(c.length, 1);
	assert.deepEqual(c[0].args, ["hello"]);
	assert.equal(c[0].leak, false, "工具子进程不得继承 daemon 的密钥环境变量");
	assert.equal(approvals(home).length, 0, "read 工具不需要审批");
	assert.equal((await stop(d)).code, 0);
});

test("D9 参数不经 shell：特殊字符原样作为一个参数传入", { timeout: 60_000 }, async () => {
	const evil = `a; touch PWNED $(touch PWNED2) \`touch PWNED3\` "q" 'q' | cat`;
	const home = mkHome((h) => ({ model: faux([call("echo_read", { text: evil }), "done"]), tools: { echo_read: tool(h, "read", "read") } }));
	const d = startDaemon(home);
	await ready(home, d);
	send(home, { id: "m1", content: "x" });
	await reply(home, "m1");
	assert.deepEqual(calls(home)[0].args, [evil]);
	for (const f of ["PWNED", "PWNED2", "PWNED3"]) {
		assert.ok(!existsSync(join(home, f)) && !existsSync(join(ROOT, f)), `${f} 不应被创建`);
	}
	assert.equal((await stop(d)).code, 0);
});

// ---------------------------------------------------------------- H2 replay

test("D7 write 工具执行中被 kill -9：重启后不重跑", { timeout: 90_000 }, async () => {
	const home = mkHome((h) => ({ model: faux([call("slow_write", { text: "w" }), "done"]), tools: { slow_write: tool(h, "slow", "write") } }));
	const d1 = startDaemon(home);
	await ready(home, d1);
	send(home, { id: "m1", content: "x" });
	await waitFor("工具开始执行", () => calls(home).length === 1, 20_000);
	await kill9(d1);
	const d2 = startDaemon(home);
	await ready(home, d2);
	writeFileSync(join(home, "calls.jsonl.release"), "release");
	await reply(home, "m1", 40_000);
	await drainInbox(home);
	assert.equal(calls(home).length, 1, "unsafe 工具中断后不得自动重跑");
	assert.equal((await stop(d2)).code, 0);
});

test("D8 read 工具执行中被 kill -9：重启后重跑并完成", { timeout: 90_000 }, async () => {
	const home = mkHome((h) => ({ model: faux([call("slow_read", { text: "r" }), "done"]), tools: { slow_read: tool(h, "slow", "read") } }));
	const d1 = startDaemon(home);
	await ready(home, d1);
	send(home, { id: "m1", content: "x" });
	await waitFor("工具开始执行", () => calls(home).length === 1, 20_000);
	await kill9(d1);
	const d2 = startDaemon(home);
	await ready(home, d2);
	writeFileSync(join(home, "calls.jsonl.release"), "release");
	const r = await reply(home, "m1", 40_000);
	assert.equal(r[r.length - 1].content, "done");
	assert.equal(calls(home).length, 2, "safe 工具中断后应重跑");
	assert.equal((await stop(d2)).code, 0);
});

// ---------------------------------------------------------------- H3 审批

test("D2 danger 工具：先发审批，批准前不执行，老板批准后执行一次", { timeout: 60_000 }, async () => {
	const home = mkHome((h) => ({ model: faux([call("send_msg", { text: "to-bob" }), "sent"]), tools: { send_msg: tool(h, "send", "danger") } }));
	const d = startDaemon(home);
	await ready(home, d);
	send(home, { id: "m1", content: "发消息" });
	const [a] = await waitFor("审批消息", () => approvals(home).length > 0 && approvals(home), 20_000);
	assert.equal(a.to, OWNER);
	assert.match(a.content, /send_msg/);
	assert.match(a.content, /to-bob/);
	await drainInbox(home);
	assert.equal(calls(home).length, 0, "批准前不得执行");
	approve(home, a.approvalId, "approve");
	const r = await reply(home, "m1");
	assert.equal(r[r.length - 1].content, "sent");
	assert.equal(calls(home).length, 1);
	assert.deepEqual(calls(home)[0].args, ["to-bob"]);
	approve(home, a.approvalId, "approve");
	await drainInbox(home);
	assert.equal(calls(home).length, 1, "同一审批不能重复使用");
	assert.equal((await stop(d)).code, 0);
});

test("D3 拒绝：不执行，模型收到拒绝结果后继续回复", { timeout: 60_000 }, async () => {
	const home = mkHome((h) => ({ model: faux([call("send_msg", { text: "x" }), "好的，不发了"]), tools: { send_msg: tool(h, "send", "danger") } }));
	const d = startDaemon(home);
	await ready(home, d);
	send(home, { id: "m1", content: "x" });
	const [a] = await waitFor("审批消息", () => approvals(home).length > 0 && approvals(home), 20_000);
	approve(home, a.approvalId, "reject");
	const r = await reply(home, "m1");
	assert.equal(r[r.length - 1].content, "好的，不发了");
	assert.equal(calls(home).length, 0);
	assert.equal((await stop(d)).code, 0);
});

test("D5 非老板的批准无效", { timeout: 60_000 }, async () => {
	const home = mkHome((h) => ({ model: faux([call("send_msg", { text: "x" }), "sent"]), tools: { send_msg: tool(h, "send", "danger") } }));
	const d = startDaemon(home);
	await ready(home, d);
	send(home, { id: "m1", content: "x" });
	const [a] = await waitFor("审批消息", () => approvals(home).length > 0 && approvals(home), 20_000);
	approve(home, a.approvalId, "approve", "999");
	await drainInbox(home);
	assert.equal(calls(home).length, 0, "非老板批准不得生效");
	approve(home, a.approvalId, "approve");
	await reply(home, "m1");
	assert.equal(calls(home).length, 1);
	assert.equal((await stop(d)).code, 0);
});

// ---------------------------------------------------------------- H4 过期与重启

test("D4 审批过期：不执行；过期后再批准也无效", { timeout: 60_000 }, async () => {
	const home = mkHome((h) => ({ model: faux([call("send_msg", { text: "x" }), "过期了"]), tools: { send_msg: tool(h, "send", "danger") }, approval: { ttlMs: 2000 } }));
	const d = startDaemon(home);
	await ready(home, d);
	send(home, { id: "m1", content: "x" });
	const [a] = await waitFor("审批消息", () => approvals(home).length > 0 && approvals(home), 20_000);
	const r = await reply(home, "m1", 20_000);
	assert.equal(r[r.length - 1].content, "过期了");
	approve(home, a.approvalId, "approve");
	await drainInbox(home);
	assert.equal(calls(home).length, 0);
	assert.equal((await stop(d)).code, 0);
});

test("D6 等待审批时 kill -9：重启后不重复发审批，批准后恰好执行一次", { timeout: 90_000 }, async () => {
	const home = mkHome((h) => ({ model: faux([call("send_msg", { text: "x" }), "sent"]), tools: { send_msg: tool(h, "send", "danger") } }));
	const d1 = startDaemon(home);
	await ready(home, d1);
	send(home, { id: "m1", content: "x" });
	const [a] = await waitFor("审批消息", () => approvals(home).length > 0 && approvals(home), 20_000);
	await kill9(d1);
	const d2 = startDaemon(home);
	await ready(home, d2);
	await drainInbox(home);
	assert.equal(new Set(approvals(home).map((x) => x.approvalId)).size, 1, "重启后应沿用同一审批，不新建");
	approve(home, a.approvalId, "approve");
	const r = await reply(home, "m1", 30_000);
	assert.equal(r[r.length - 1].content, "sent");
	await drainInbox(home);
	assert.equal(calls(home).length, 1);
	assert.equal((await stop(d2)).code, 0);
});

// ---------------------------------------------------------------- H6 定时任务

test("D11 定时任务按时运行一次，重启后当天不重复", { skip: process.env.HEYA_TEST_HEAVY === '1' ? false : 'HEYA_TEST_HEAVY=1: real future wall-clock schedule and restart observation', timeout: 90_000 }, async ctx => {
	const t = shanghai(6);
	if (t.secOfDay < 10 || t.secOfDay > 86_390) { ctx.skip('跨午夜的几秒内不跑'); return; }
	const home = mkHome(() => ({ model: faux(["早报内容"]), schedules: [{ id: "morning", at: t.time, days: "daily", prompt: "给我早报" }] }));
	const d = startDaemon(home);
	await ready(home, d);
	const id = `cron:morning:${t.date}`;
	const r = await reply(home, id, 30_000);
	assert.equal(r[0].content, "早报内容");
	assert.equal((await stop(d)).code, 0);
	const d2 = startDaemon(home);
	await ready(home, d2);
	await sleep(4000);
	assert.equal(repliesTo(home, id).length, 1, "同一天不得重复运行");
	assert.equal((await stop(d2)).code, 0);
});

test("D12 当天错过的定时任务在启动时补跑一次", { timeout: 60_000 }, async ctx => {
	const now = shanghai();
	if (now.secOfDay < 120) { ctx.skip('午夜后两分钟内不跑'); return; }
	const earlier = shanghai(-Math.min(3600, now.secOfDay - 60));
	const home = mkHome(() => ({ model: faux(["补跑的早报"]), schedules: [{ id: "morning", at: earlier.time, days: "daily", prompt: "给我早报" }] }));
	const d = startDaemon(home);
	await ready(home, d);
	const id = `cron:morning:${now.date}`;
	const r = await reply(home, id, 20_000);
	assert.equal(r[0].content, "补跑的早报");
	await drainInbox(home);
	assert.equal(repliesTo(home, id).length, 1);
	assert.equal((await stop(d)).code, 0);
});

// ---------------------------------------------------------------- H7 备份

test("D13 每日备份：两库都备份到 backups/<日期>/，可打开且完整", { skip: process.env.HEYA_TEST_HEAVY === '1' ? false : 'HEYA_TEST_HEAVY=1: real future wall-clock backup schedule', timeout: 60_000 }, async ctx => {
	const t = shanghai(4);
	if (t.secOfDay < 10 || t.secOfDay > 86_390) { ctx.skip('跨午夜的几秒内不跑'); return; }
	const home = mkHome(() => ({ model: faux(["x"]), backup: { at: t.time, keep: 2 } }));
	const d = startDaemon(home);
	await ready(home, d);
	send(home, { id: "m1", content: "x" });
	await reply(home, "m1");
	const dir = join(home, "backups", t.date);
	await waitFor("备份文件", () => existsSync(join(dir, "state.db.gz")) && existsSync(join(dir, "heya.db.gz")), 30_000);
	await drainInbox(home);
	for (const f of ["state.db", "heya.db"]) {
		const restored = join(home, "restored-" + f);
		writeFileSync(restored, gunzipSync(readFileSync(join(dir, f + ".gz"))));
		const db = new DatabaseSync(restored, { readOnly: true });
		const row = db.prepare("PRAGMA integrity_check").get() as Record<string, string>;
		assert.equal(Object.values(row)[0], "ok", `${f} integrity_check`);
		db.close();
	}
	const s = status(home);
	assert.ok(String(s.backup?.last ?? "").includes(t.date), `status.backup.last 应包含 ${t.date}：${JSON.stringify(s.backup)}`);
	assert.ok(readdirSync(join(home, "backups")).length <= 2);
	assert.equal((await stop(d)).code, 0);
});
