// Records one cassette (test/replay/cassette.ts) from a real Claude Code or codex
// session: the real daemon runs here against a herdr-core of its own (session
// `heyarec`, never the live `heya` one), with heya's hc calls and every heya-hook run
// written down. Spends a few model tokens; run by hand when the CLI changed:
//   PATH=/opt/homebrew/bin:$PATH node scripts/replay-record.ts <scenario>
// Scenarios: claude-plain, claude-approval, claude-interrupt, codex-plain.
import { spawn } from 'node:child_process';
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { Hc, socketCall, hcSocketPath, type HcCall } from '../src/agent/hc.ts';
import { daemon } from '../src/daemon/index.ts';
import { digest, leaks, QUERIES, SCHEMA, scrub, scrubFrame, slug, validate, type Cassette, type Frame, type Places } from '../test/replay/cassette.ts';
import { expectedState, offlineDispatch, replayConfig, settingsOf, OWNER } from '../test/replay/flow.ts';

const scenario = process.argv[2] ?? '';
const SCENARIOS = ['claude-plain', 'claude-approval', 'claude-interrupt', 'codex-plain'];
if (!SCENARIOS.includes(scenario)) { console.error(`usage: replay-record.ts <${SCENARIOS.join('|')}>`); process.exit(2); }
const kind = scenario.startsWith('codex') ? 'codex' : 'claude';
const repo = fileURLToPath(new URL('..', import.meta.url));
const out = join(repo, 'test', 'cassettes', `${scenario}.json`);

// The owner's home stays for the agent (its login, herdr-core); the daemon here
// gets an empty one, as on replay, so the owner's Claude settings stay out.
const ownerHome = homedir();
const home = mkdtempSync(join(tmpdir(), 'heyarec-'));
const fakeHome = join(home, 'home');
mkdirSync(fakeHome);
const rec = join(home, 'rec');
mkdirSync(rec);
mkdirSync(join(home, 'logs'));
writeFileSync(join(home, 'inbox'), '');
const agent = { kind, runtime: 'hc' };
writeFileSync(join(home, 'config.json'), JSON.stringify(replayConfig(home, agent)));

// A herdr-core of its own, started as launchd starts heya's.
const HC_SESSION = 'heyarec';
const socketPath = hcSocketPath(HC_SESSION, ownerHome);
const core = spawn('/usr/bin/env', ['-i', `HOME=${ownerHome}`, `USER=${process.env.USER}`, `LOGNAME=${process.env.USER}`, 'SHELL=/bin/zsh',
  'LANG=en_US.UTF-8', 'TERM=xterm-256color', `PATH=${join(ownerHome, '.local/bin')}:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin`,
  `HC_SESSION=${HC_SESSION}`, join(ownerHome, '.local/bin/herdr-core'), 'serve'], { stdio: 'ignore' });
const until = async (check: () => unknown, ms = 120_000, what = 'condition') => {
  const end = Date.now() + ms;
  while (!check()) { if (Date.now() > end) throw new Error(`timed out waiting for ${what}`); await new Promise(r => setTimeout(r, 100)); }
};
await until(() => existsSync(socketPath), 10_000, 'herdr-core socket');

// Every heya-hook run goes through this shim: what the agent sent in, what heya answered.
const clock = () => performance.timeOrigin + performance.now();
writeFileSync(join(rec, 'tee.mjs'), `
import { spawn } from 'node:child_process';
import { appendFileSync, statSync } from 'node:fs';
const log = ${JSON.stringify(join(rec, 'hooks.jsonl'))};
const clock = () => performance.timeOrigin + performance.now();
const chunks = [];
for await (const chunk of process.stdin) chunks.push(chunk);
const stdin = Buffer.concat(chunks).toString('utf8');
const n = clock() + ':' + process.pid;
let size;
try { const path = JSON.parse(stdin).transcript_path; if (typeof path === 'string') size = { path, size: statSync(path).size }; } catch {}
appendFileSync(log, JSON.stringify({ t: 'hook', n, at: clock(), argv: process.argv.slice(2), stdin, transcript: size }) + '\\n');
const child = spawn(${JSON.stringify(join(repo, 'bin', 'heya-hook'))}, process.argv.slice(2), { stdio: ['pipe', 'pipe', 'inherit'] });
let stdout = '';
child.stdout.on('data', chunk => { stdout += chunk; });
child.stdin.end(stdin);
child.on('close', code => {
  appendFileSync(log, JSON.stringify({ t: 'hook-end', n, at: clock(), stdout, code: code ?? 1 }) + '\\n');
  process.stdout.write(stdout);
  process.exit(code ?? 1);
});
`);
writeFileSync(join(rec, 'heya-hook'), `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(join(rec, 'tee.mjs'))} "$@"\n`);
chmodSync(join(rec, 'heya-hook'), 0o755);
const realHook = join(repo, 'bin', 'heya-hook');
const shimHook = join(rec, 'heya-hook');

const hookLines = () => existsSync(join(rec, 'hooks.jsonl'))
  ? readFileSync(join(rec, 'hooks.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line) as Record<string, unknown>) : [];
type Raw = { at: number; frame: Frame };
const raw: Raw[] = [];
const live = socketCall(socketPath);
// How long each transcript was at each call: heya may read it at any of them.
const sizes: { at: number; path: string; size: number }[] = [];
const known = new Set<string>();
const measure = (at: number) => {
  for (const line of hookLines()) {
    const size = line.transcript as { path: string } | undefined;
    if (size) known.add(size.path);
  }
  for (const path of known) { try { sizes.push({ at, path, size: statSync(path).size }); } catch { /* Not yet written. */ } }
};
const recording: HcCall = async (method, params, timeoutMs, signal) => {
  const at = clock();
  measure(at - 0.002);
  // What heya asked for is recorded; the agent is started with the shim in place of heya-hook.
  let forward = params;
  let recorded: Record<string, unknown> = params;
  if (method === 'terminal.run') {
    const argv = params.argv as string[];
    const settings = settingsOf(argv);
    if (settings) {
      const text = readFileSync(settings, 'utf8');
      recorded = { ...params, settings: JSON.parse(text) };
      writeFileSync(settings, text.split(realHook).join(shimHook));
    }
    forward = { ...params, argv: argv.map(arg => arg.split(realHook).join(shimHook)) };
  }
  let reply: { result?: unknown; error?: unknown };
  try {
    const message = await live(method, forward, timeoutMs, signal) as Record<string, unknown>;
    reply = 'error' in message ? { error: message.error } : { result: message.result };
    raw.push({ at, frame: { t: QUERIES.has(method) ? 'state' : 'call', method, params: recorded, ...reply } as Frame });
    return message;
  } catch (error) {
    // A transport failure is not something a cassette replays.
    raw.push({ at, frame: { t: 'state', method, params: recorded, error: { transport: String((error as Error).message) } } });
    throw error;
  }
};
const runtime = new Hc({ socketPath }, recording);

const inbox = (line: Record<string, unknown>) => appendFileSync(join(home, 'inbox'), JSON.stringify(line) + '\n');
let messages = 0;
const owner = (content: string) => {
  const id = `m${++messages}`;
  raw.push({ at: clock(), frame: { t: 'owner', id, content, seen: outbox().length } });
  inbox({ id, authorId: OWNER, dm: true, content });
};
const rows = (sql: string) => {
  if (!existsSync(join(home, 'heya.db'))) return [];
  const db = new DatabaseSync(join(home, 'heya.db'), { readOnly: true });
  try { return db.prepare(sql).all() as Record<string, unknown>[]; } finally { db.close(); }
};
const outbox = () => existsSync(join(home, 'outbox'))
  ? readFileSync(join(home, 'outbox'), 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line) as Record<string, unknown>) : [];
const replies = () => outbox().filter(row => !row.approvalId && row.replyTo !== 'agent-progress');
const answered = (n: number) => rows("SELECT count(*) AS n FROM agent_requests WHERE status IN ('answered','interrupted','uncertain')")[0]?.n === n;

process.env.HOME = fakeHome;
process.env.HEYA_AIW_BIN = offlineDispatch(home);
const running = daemon(home, { herdr: () => runtime, claudeProbe: async () => 'ok' });
await until(() => existsSync(join(home, 'agent', 'hook.sock')), 30_000, 'hook socket');
try {
  if (scenario === 'claude-plain' || scenario === 'codex-plain') {
    owner('录制回放测试：只回复「好的」两个字，不要用任何工具。');
    await until(() => answered(1) && replies().length >= 1, 180_000, 'reply');
  } else if (scenario === 'claude-approval') {
    owner('录制回放测试：用 Bash 工具运行这条命令 `echo heya-replay-guarded`，然后只回复它的输出。');
    await until(() => outbox().some(row => row.approvalId), 180_000, 'approval card');
    raw.push({ at: clock(), frame: { t: 'approve', decision: 'approve' } });
    const card = outbox().find(row => row.approvalId)!;
    inbox({ type: 'approval', approvalId: card.approvalId, decision: 'approve', authorId: OWNER });
    await until(() => answered(1) && replies().length >= 1, 180_000, 'reply');
  } else {
    // A new message interrupts a turn only while it waits on the owner (router.ts admit).
    owner('录制回放测试：用 Bash 工具运行这条命令 `echo heya-replay-guarded`，然后只回复它的输出。');
    await until(() => outbox().some(row => row.approvalId), 180_000, 'approval card');
    owner('录制回放测试：不用跑了，只回复「已停下」三个字，不要用任何工具。');
    await until(() => replies().some(row => row.replyTo === 'm2') &&
      rows("SELECT count(*) AS n FROM agent_requests WHERE status IN ('queued','sending','sent')")[0]?.n === 0, 180_000, 'reply after interrupt');
  }
  // Let the turn's last hooks and deliveries land.
  await new Promise(r => setTimeout(r, 5000));
} finally {
  process.kill(process.pid, 'SIGTERM');
  await running.catch(() => {});
  for (const { frame } of raw) {
    if (frame.t !== 'call' || frame.method !== 'terminal.run') continue;
    try { await live('terminal.kill', { terminal: frame.params.name }, 5000); } catch { /* Gone already. */ }
  }
  core.kill('SIGTERM');
}

// Lines heya never reads (Claude's attachments with its system prompt, skill list,
// the account's email and organization; the API request it sent) keep only their
// outline. heya reads a queued message (history.ts), so that one is kept whole.
// The line types heya reads (transcript.ts, history.ts, session-model.ts): Claude's, then codex's.
const READ = new Set(['assistant', 'system', 'response_item', 'event_msg', 'turn_context']);
// Claude's own context blocks inside a user turn go the same way.
const REMINDER = /^\s*<system-reminder>[\s\S]*<\/system-reminder>\s*$/;
function withoutReminders(value: Record<string, unknown>): Record<string, unknown> {
  const message = value.message as { content?: unknown } | undefined;
  if (!message || !Array.isArray(message.content)) return value;
  return { ...value, message: { ...message, content: message.content.map(block =>
    block && typeof block === 'object' && (block as { type?: unknown }).type === 'text' && REMINDER.test(String((block as { text?: unknown }).text))
      ? { ...block, text: `<system-reminder>\n${LEFT_OUT}\n</system-reminder>` } : block) } };
}
// codex writes its own instructions, the owner's AGENTS.md and the environment
// as messages, and its reasoning encrypted: left out the same way.
const LEFT_OUT = '(left out when recorded)';
const CODEX_ITEMS = new Set(['message', 'function_call', 'function_call_output', 'custom_tool_call', 'custom_tool_call_output', 'reasoning']);
function codexItem(value: Record<string, unknown>): Record<string, unknown> {
  const payload = value.payload as Record<string, unknown> | undefined;
  if (!payload || !CODEX_ITEMS.has(String(payload.type))) return { type: value.type, timestamp: value.timestamp, payload: { type: payload?.type } };
  if (payload.type === 'reasoning') { const { encrypted_content: _, ...rest } = payload; return { ...value, payload: rest }; }
  if (payload.type !== 'message' || !Array.isArray(payload.content)) return value;
  const own = payload.role !== 'user' && payload.role !== 'assistant';
  return { ...value, payload: { ...payload, content: payload.content.map(block => {
    const text = block && typeof block === 'object' ? (block as { text?: unknown }).text : undefined;
    return typeof text === 'string' && (own || /^\s*(?:#\s*AGENTS\.md|<[a-z_]+[\s>])/.test(text)) ? { ...block, text: LEFT_OUT } : block;
  }) } };
}
function trim(text: string): string {
  return text.split('\n').map(line => {
    if (!line) return line;
    let value: Record<string, unknown>;
    try { value = JSON.parse(line) as Record<string, unknown>; } catch { return line; }
    if (value.type === 'user') return JSON.stringify(withoutReminders(value));
    if (value.type === 'response_item') return JSON.stringify(codexItem(value));
    if (READ.has(String(value.type))) return line;
    const attachment = value.attachment as Record<string, unknown> | undefined;
    if (value.type === 'attachment' && attachment?.type === 'queued_command') return line;
    const keep = ['type', 'uuid', 'parentUuid', 'isSidechain', 'timestamp', 'sessionId'];
    return JSON.stringify({ ...Object.fromEntries(keep.filter(key => key in value).map(key => [key, value[key]])),
      ...(value.type === 'attachment' ? { attachment: { type: attachment?.type } } : {}) });
  }).join('\n');
}

// Hook runs and hc calls on one timeline; repeated identical reads collapse into one.
const hooks = hookLines();
const transcripts = new Map<string, string>();
for (const line of hooks) {
  if (line.t === 'hook') {
    const payload = JSON.parse(String(line.stdin)) as Record<string, unknown>;
    const size = line.transcript as { path: string; size: number } | undefined;
    if (size) sizes.push({ at: Number(line.at) - 0.001, path: size.path, size: size.size });
    raw.push({ at: Number(line.at), frame: { t: 'hook', n: 0, argv: line.argv as string[], payload, key: line.n } as never });
  } else raw.push({ at: Number(line.at), frame: { t: 'hook-end', n: 0, stdout: String(line.stdout), code: Number(line.code), key: line.n } as never });
}
// Transcripts only grow: each growth seen becomes the lines appended then.
const seen = new Map<string, number>();
for (const { at, path, size } of sizes.sort((a, b) => a.at - b.at)) {
  if (!transcripts.has(path)) transcripts.set(path, `<TRANSCRIPTS>/t${transcripts.size}.jsonl`);
  const from = seen.get(path) ?? 0;
  if (size <= from) continue;
  const text = readFileSync(path).subarray(from, size).toString('utf8');
  // Only whole lines: a line still being written goes with the next growth.
  const end = text.lastIndexOf('\n') + 1;
  if (!end) continue;
  raw.push({ at, frame: { t: 'transcript', file: transcripts.get(path)!, append: trim(text.slice(0, end)) } });
  seen.set(path, from + Buffer.byteLength(text.slice(0, end)));
}
raw.sort((a, b) => a.at - b.at);
const numbers = new Map<string, number>();
const frames: Frame[] = [];
const latest = new Map<string, string>();
for (const { frame } of raw) {
  const keyed = frame as Frame & { key?: string; n?: number };
  if (keyed.key !== undefined) {
    if (!numbers.has(keyed.key)) numbers.set(keyed.key, numbers.size + 1);
    keyed.n = numbers.get(keyed.key)!;
    delete keyed.key;
  }
  if (frame.t === 'state') {
    const id = JSON.stringify([frame.method, frame.params]);
    const value = JSON.stringify([frame.result, frame.error]);
    if (latest.get(id) === value) continue;
    latest.set(id, value);
  }
  frames.push(frame);
}

// heya names each agent afresh (heya-main-<random>): by order of appearance instead.
const agents = new Map<string, string>();
for (const frame of frames) {
  if (frame.t !== 'call' && frame.t !== 'state') continue;
  for (const key of ['terminal', 'name']) {
    const name = frame.params[key];
    if (typeof name === 'string' && !agents.has(name)) agents.set(name, `<AGENT${agents.size}>`);
  }
}
const places: Places = [
  ...agents,
  ...[...transcripts].map(([path, mark]) => [path, mark] as [string, string]),
  [realpathSync(fakeHome), '<HOME>'], [fakeHome, '<HOME>'], [realpathSync(home), '<HEYA_HOME>'], [home, '<HEYA_HOME>'], [resolve(repo).replace(/\/$/, ''), '<REPO>'],
  [process.execPath, '<NODE>'], ['/opt/homebrew/bin/node', '<NODE>'],
  [slug(realpathSync(home)), '<HEYA_HOME_SLUG>'], [slug(home), '<HEYA_HOME_SLUG>'], [ownerHome, '<HOME>'],
];
// The way hc starts the agent (hc.ts): an interactive login shell.
const version = execFileSync('/bin/zsh', ['-l', '-i', '-c', `${kind} --version`], { encoding: 'utf8', env: { ...process.env, HOME: ownerHome } })
  // The interactive shell may print a terminal title or directory first.
  .replace(/\x1b\][\s\S]*?(?:\x07|\x1b\\)/g, '').trim();
const body: Omit<Cassette, 'sha256'> = {
  schema: SCHEMA, name: scenario, kind, cli: version, recorded: new Date().toISOString().slice(0, 10),
  agent, frames: frames.map(frame => scrubFrame(frame, places)), expect: scrub(expectedState(home), places) as Cassette['expect'],
};
const cassette = { ...body, sha256: digest(body) } as Cassette;
// The agent's own records of this run: the files, and Claude's project directory named after this home.
for (const path of transcripts.keys()) {
  rmSync(path, { force: true });
  const dir = resolve(path, '..');
  if ([slug(realpathSync(home)), slug(home)].some(name => basename(dir).startsWith(name + '-'))) rmSync(dir, { recursive: true, force: true });
}
const text = JSON.stringify(cassette, null, 1) + '\n';
const found = leaks(text);
try {
  if (found.length) throw new Error(`the cassette holds ${[...new Set(found)].join(', ')}`);
  validate(cassette, Buffer.byteLength(text));
} catch (error) {
  // Kept for a look, outside the repository; the temporary home is left in place.
  writeFileSync(join(home, 'rejected.json'), text);
  console.error(`refusing to write: ${(error as Error).message}\n${join(home, 'rejected.json')}`);
  process.exit(1);
}
mkdirSync(join(repo, 'test', 'cassettes'), { recursive: true });
writeFileSync(out, text);
console.log(`wrote ${out}: ${frames.length} frames, ${Buffer.byteLength(text)} bytes`);
rmSync(home, { recursive: true, force: true });
