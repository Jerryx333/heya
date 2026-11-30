// Replays one cassette against the real daemon: only the agent process side
// (herdr-core's socket and the agent that runs heya-hook and writes the
// transcript) is the cassette. Run by test/replay.test.ts in a child of its own,
// with HEYA_HOME and HOME set to a fresh directory; it writes how far it got to
// $HEYA_HOME/replay-verdict.json and leaves the end state in heya.db to compare.
import { spawn } from 'node:child_process';
import { appendFileSync, mkdirSync, readFileSync, existsSync, realpathSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Hc, type HcCall } from '../../src/agent/hc.ts';
import { daemon } from '../../src/daemon/index.ts';
import { difference, fill, loadCassette, QUERIES, scrub, slug, type Frame, type Places, type Reply } from './cassette.ts';
import { OWNER, settingsOf } from './flow.ts';

const cassette = loadCassette(process.argv[2]!);
const home = process.env.HEYA_HOME!;
const repo = fileURLToPath(new URL('../..', import.meta.url)).replace(/\/$/, '');
const transcripts = join(home, 'replay-transcripts');
mkdirSync(transcripts, { recursive: true });
// Placeholders for this run; agents are bound as heya names them.
const places: Places = [
  [realpathSync(home), '<HEYA_HOME>'], [home, '<HEYA_HOME>'], [repo, '<REPO>'], [transcripts, '<TRANSCRIPTS>'],
  [process.execPath, '<NODE>'], ['/opt/homebrew/bin/node', '<NODE>'],
  [slug(realpathSync(home)), '<HEYA_HOME_SLUG>'], [slug(home), '<HEYA_HOME_SLUG>'], [homedir(), '<HOME>'],
];
// The other way, one real value per placeholder.
const fills: Places = [[home, '<HEYA_HOME>'], [repo, '<REPO>'], [transcripts, '<TRANSCRIPTS>'], [process.execPath, '<NODE>'],
  [slug(home), '<HEYA_HOME_SLUG>'], [homedir(), '<HOME>']];
let agents = 0;
const bind = (params: Record<string, unknown>) => {
  for (const key of ['terminal', 'name']) {
    const name = params[key];
    if (typeof name !== 'string' || places.some(([real]) => real === name)) continue;
    const mark = `<AGENT${agents++}>`;
    places.unshift([name, mark]);
    fills.unshift([name, mark]);
  }
};

const failures: string[] = [];
let done = false;
const verdict = () => writeFileSync(join(home, 'replay-verdict.json'), JSON.stringify({ done, failures }));
const fail = (why: string) => { failures.push(why); verdict(); };
verdict();

// What heya sends on terminal.run includes the Claude settings it starts the agent with.
const augment = (method: string, params: Record<string, unknown>) => {
  if (method !== 'terminal.run') return params;
  const settings = settingsOf(params.argv as string[]);
  return settings ? { ...params, settings: JSON.parse(readFileSync(settings, 'utf8')) } : params;
};
// The sealed recording predates the local Codex trash wrapper. Add the
// expected PATH bootstrap around the recorded command without changing the tape.
function expectedParams(frame: Extract<Frame, { t: 'call' }>): unknown {
  const params = frame.params as { argv?: string[] };
  if (cassette.kind !== 'codex' || frame.method !== 'terminal.run' || !Array.isArray(params.argv)) return params;
  const before = " '-c' 'check_for_update_on_startup=false'";
  const setup = "export PATH='<REPO>/bin/agent:<REPO>/bin':\"$PATH\"; "
    + "heya_path_config=$(unset NODE_OPTIONS && \"${HEYA_NODE:-node}\" -e 'process.stdout.write(JSON.stringify(process.env.PATH).replaceAll(String.fromCharCode(127), \"\\\\u007f\"))') || exit 1; ";
  const prompt = " '--' ";
  return { ...params, argv: params.argv.map(arg => arg.startsWith("exec 'codex'") ? setup + arg
    .replace(before, ` '-c' 'allow_login_shell=false'${before}`)
    .replace(prompt, ` -c "shell_environment_policy.set.PATH=$heya_path_config"${prompt}`) : arg) };
}
const message = (reply: Reply) => fill(reply.error !== undefined ? { jsonrpc: '2.0', id: 1, error: reply.error } : { jsonrpc: '2.0', id: 1, result: reply.result }, fills);
const keyOf = (method: string, params: unknown) => JSON.stringify([method, params]);

const frames = cassette.frames;
const states = new Map<string, Reply>();
let cursor = 0;
const absorb = (from: number) => {
  for (let i = from; i < frames.length && frames[i].t === 'state'; i++) {
    const frame = frames[i] as Extract<Frame, { t: 'state' }>;
    states.set(keyOf(frame.method, frame.params), frame);
  }
};
type Pending = { method: string; params: unknown; resolve: (value: unknown) => void };
const pending: Pending[] = [];
let wake: (() => void) | undefined;
let workspaceEnv: Record<string, string> = {};
// heya gives every batch a delivery marker; it is fresh every run, while
// the cassette's submission (recorded with it) names it <HEX32>. A batch goes in
// typed into a session already up, or as a start's first prompt — after `--`
// at the end of terminal.run's argv  — so both carry the marker to fill in.
const DELIVERY = /\[heya-delivery:v1:([0-9a-f]{32})\]/;
const sentMarkers: string[] = [];
const rememberMarker = (text: unknown) => {
  if (typeof text !== 'string') return;
  const marker = DELIVERY.exec(text);
  if (marker) sentMarkers.push(marker[1]!);
};

const replay: HcCall = async (method, params) => {
  bind(params);
  if (method === 'terminal.send') rememberMarker((params as { text?: unknown }).text);
  // The start's prompt is the last argument after `--`; it ends with the marker.
  const argv = (params as { argv?: unknown }).argv;
  if (method === 'terminal.run' && Array.isArray(argv)) for (const arg of argv) rememberMarker(arg);
  const got = scrub(augment(method, params), places);
  if (QUERIES.has(method)) {
    const key = keyOf(method, got);
    let reply = states.get(key);
    // Asked a little earlier than when recorded: the next recorded answer.
    if (!reply) reply = frames.slice(cursor).find(frame => frame.t === 'state' && keyOf(frame.method, frame.params) === key) as Reply | undefined;
    if (!reply) { fail(`heya asked ${method} ${JSON.stringify(got).slice(0, 300)}, which the recording never did`); return message({ error: { code: -32000, data: { kind: 'replay_unrecorded' } } }); }
    return message(reply);
  }
  if (method === 'terminal.run') workspaceEnv = params.env as Record<string, string>;
  if (done) { fail(`heya sent ${method} after the recording ended`); return message({ error: { code: -32000, data: { kind: 'replay_ended' } } }); }
  return new Promise(resolve => { pending.push({ method, params: got, resolve }); wake?.(); });
};
const nextCall = (ms: number) => new Promise<Pending | undefined>(resolve => {
  if (pending.length) { resolve(pending.shift()); return; }
  const timer = setTimeout(() => { wake = undefined; resolve(undefined); }, ms);
  wake = () => { clearTimeout(timer); wake = undefined; resolve(pending.shift()); };
});

const until = async (check: () => unknown, ms: number, what: string) => {
  const end = Date.now() + ms;
  while (!check()) { if (Date.now() > end) throw new Error(`timed out waiting for ${what}`); await new Promise(r => setTimeout(r, 20)); }
};
const outbox = () => existsSync(join(home, 'outbox'))
  ? readFileSync(join(home, 'outbox'), 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line) as Record<string, unknown>) : [];
const inbox = (line: Record<string, unknown>) => appendFileSync(join(home, 'inbox'), JSON.stringify(line) + '\n');

// A hook runs as the agent would run it: heya-hook with the recorded arguments, in the agent's environment.
const hooks = new Map<number, Promise<{ stdout: string; code: number }>>();
const runHook = (argv: string[], payload: unknown) => new Promise<{ stdout: string; code: number }>(resolve => {
  const child = spawn(join(repo, 'bin', 'heya-hook'), argv, { cwd: home, stdio: ['pipe', 'pipe', 'inherit'],
    env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: homedir(), LANG: 'en_US.UTF-8', ...workspaceEnv } });
  let stdout = '';
  child.stdout.on('data', chunk => { stdout += chunk; });
  child.stdin.end(JSON.stringify(fill(payload, fills)));
  child.on('close', code => resolve({ stdout, code: code ?? 1 }));
});

const running = daemon(home, { herdr: () => new Hc({ socketPath: join(home, 'no-core.sock'), pollMs: 10 }, replay), claudeProbe: async () => 'ok' });
let approvals = 0;
const begun = Date.now();
try {
  await until(() => existsSync(join(home, 'agent', 'hook.sock')), 20_000, 'hook socket');
  for (; cursor < frames.length; cursor++) {
    const frame = frames[cursor];
    if (process.env.HEYA_REPLAY_TRACE) console.error(`replay ${Date.now() - begun}ms frame ${cursor} ${frame.t} ${'method' in frame ? frame.method : ''}`);
    if (frame.t === 'state') { states.set(keyOf(frame.method, frame.params), frame); continue; }
    if (frame.t === 'owner') {
      await until(() => outbox().length >= (frame.seen ?? 0), 20_000, `heya's message ${frame.seen} before the owner's ${frame.id}`);
      inbox({ id: frame.id, authorId: OWNER, dm: true, content: frame.content });
      continue;
    }
    if (frame.t === 'approve') {
      const card = approvals++;
      await until(() => outbox().filter(row => row.approvalId).length > card, 20_000, 'the approval card');
      inbox({ type: 'approval', approvalId: outbox().filter(row => row.approvalId)[card].approvalId, decision: frame.decision, authorId: OWNER });
      continue;
    }
    if (frame.t === 'transcript') {
      const path = String(fill(frame.file, fills));
      mkdirSync(dirname(path), { recursive: true });
      appendFileSync(path, String(fill(frame.append, fills)));
      continue;
    }
    if (frame.t === 'hook') {
      const payload = fill(frame.payload, fills) as Record<string, unknown>;
      // The submission names the batch by the marker heya typed, which the cassette writes as <HEX32>.
      if (frame.argv[0] === 'UserPromptSubmit' && typeof payload.prompt === 'string' && payload.prompt.includes('<HEX32>')) {
        const marker = sentMarkers.shift();
        if (marker) payload.prompt = payload.prompt.replace('<HEX32>', marker);
      }
      hooks.set(frame.n, runHook(frame.argv, payload));
      continue;
    }
    if (frame.t === 'hook-end') {
      const ran = hooks.get(frame.n);
      const result = ran && await Promise.race([ran, new Promise<undefined>(r => setTimeout(r, 30_000))]);
      if (!result) { fail(`hook ${frame.n} never finished`); break; }
      const off = difference({ stdout: frame.stdout, code: frame.code }, { stdout: scrub(result.stdout, places), code: result.code });
      if (off) { fail(`hook ${frame.n} answered differently: ${off}`); break; }
      continue;
    }
    // A call that changes the terminal: heya must send this one next.
    const call = await nextCall(20_000);
    if (!call) { fail(`frame ${cursor}: heya never sent ${frame.method}`); break; }
    const off = call.method !== frame.method ? `method: want ${frame.method}, got ${call.method}` : difference(expectedParams(frame), call.params);
    if (off) {
      fail(`frame ${cursor}: heya sent ${call.method} differently: ${off}`);
      call.resolve(message({ error: { code: -32000, data: { kind: 'replay_mismatch' } } }));
      break;
    }
    absorb(cursor + 1);
    call.resolve(message(frame));
  }
} catch (error) { fail((error as Error).message); }
done = true;
verdict();
for (const call of pending.splice(0)) { fail(`heya sent ${call.method} after the recording ended`); call.resolve(message({ error: { code: -32000, data: { kind: 'replay_ended' } } })); }
// The test reads heya.db, then stops the daemon; the wait timers above need not run out.
await running;
process.exit(0);
