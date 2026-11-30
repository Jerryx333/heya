import { localSocketPath } from '../src/channels/app/origin.ts';
import { appDemo, DEMO_COMMANDS, seedDemoMemory, taskDemo } from './app-dev-demo.ts';
// A heya App server for building the iOS App against, with no daemon, model,
// Discord or agent behind it: the real App channel (pairing, signatures,
// history, events) over its own throwaway heya home, and a fake agent that
// answers each App message a second later with 「收到：<its first 40 characters>」
// through the store's normal reply path, so the App sees `in` and `out` events.
//
// Run:   /opt/homebrew/bin/node scripts/app-dev-server.ts [--port 8791] [--home DIR] [--url URL] [--no-pair] [--no-startup-wait]
//   --port             port on 127.0.0.1 (default 8791, away from a live daemon's)
//   --home             heya home to keep devices and events in across runs (default:
//                      a new temporary directory, printed so it can be reused);
//                      never ~/.heya, never a directory with a config.json
//   --url              the address written into the pairing string (default
//                      http://127.0.0.1:<port>, which the iOS Simulator reaches)
//   --no-pair          skip pairing at startup (devices from an earlier run in --home still work)
//   --no-startup-wait  serve at once instead of answering 503 starting for the first minute
// At startup it prints a pairing string: paste it into the App, compare the
// fingerprint and type y here. Ctrl-C stops the server.
// Not part of heya: the daemon does not import it and npm test does not run it.
import { existsSync, mkdirSync, mkdtempSync, realpathSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { pairDevice } from '../src/app/cli.ts';
import { AppChannel } from '../src/channels/app/index.ts';
import { acceptMessage } from '../src/channels/guard.ts';
import { deliver } from '../src/outbox/index.ts';
import { Store } from '../src/store/index.ts';
import { taskData } from '../src/agent/tasks.ts';
import type { StatusData } from '../src/agent/router.ts';

const OWNER = 'dev-owner';
const REPLY_DELAY_MS = 1000;

const fail = (message: string): never => { console.error(`app-dev-server: ${message}`); process.exit(2); };
const options = () => {
  try {
    return parseArgs({ options: {
      port: { type: 'string', default: '8791' }, home: { type: 'string' }, url: { type: 'string' },
      'no-pair': { type: 'boolean', default: false }, 'no-startup-wait': { type: 'boolean', default: false },
    } }).values;
  } catch { return fail('unknown or malformed option; see the top of scripts/app-dev-server.ts'); }
};
const values = options();
const port = Number(values.port);
if (!/^[1-9][0-9]*$/.test(values.port) || port < 1024 || port > 65535) fail('--port must be 1024–65535');
if (values.url !== undefined && !/^https?:\/\/[^\s/]+(?:\/[^\s]*[^\s/])?$/.test(values.url)) fail('--url must start with http:// or https:// and not end with /');

// Never the real heya home: not ~/.heya or anything in it, through symlinks too,
// checked before anything is created; and no directory with a config.json.
const heyaDir = join(homedir(), '.heya');
const within = (path: string, dir: string) => {
  const rest = relative(dir, path);
  return !(rest === '..' || rest.startsWith(`..${sep}`) || isAbsolute(rest));
};
// Where a path lands once created: its nearest existing ancestor, resolved, plus the rest.
const landing = (path: string): string => {
  const rest: string[] = [];
  for (let parent = dirname(path); !existsSync(path) && parent !== path; parent = dirname(path)) { rest.unshift(basename(path)); path = parent; }
  return join(realpathSync(path), ...rest);
};
const heyaHome = (path: string) => within(path, heyaDir) || within(landing(path), landing(heyaDir));
let home: string;
if (values.home === undefined) home = mkdtempSync(join(tmpdir(), 'heya-app-dev-'));
else {
  const refuse = '--home must not be a heya home: use an empty directory or one an earlier dev server made';
  home = resolve(values.home);
  if (heyaHome(home)) fail(refuse);
  mkdirSync(home, { recursive: true, mode: 0o700 });
  home = realpathSync(home);
  if (heyaHome(home) || existsSync(join(home, 'config.json'))) fail(refuse);
}
console.log(`Heya dev server home: ${home}`);

const store = new Store(join(home, 'heya.db'));
store.setEventOutlets({ ownerUserId: OWNER });
// The fake agent's main session, so replies go through the normal path.
let session = store.currentAgentSession('main');
if (!session) {
  session = store.createAgentSession({ logical: 'main', kind: 'claude', agentName: 'heya-app-dev', cwd: home, tokenHash: '0'.repeat(64) });
  store.setAgentSessionStatus(session.id, 'active');
}
let sessionRow = session.id;
seedDemoMemory(store);
const tasks = taskDemo(store, home);
const status: StatusData = {
  session: { kind: 'claude', seat: null, model: null, effort: null, modelIsDefault: true, effortIsDefault: true,
    contextTokens: 12_000, windowTokens: 200_000, contextRatio: 0.8, status: 'active',
    createdAt: session.createdAt, lastTurnAt: null, pendingAction: null },
  turn: { inFlight: 0, queued: 0, approvals: 0, questions: 0 },
  tasks: { running: 0, idle: 0, total: 0 },
};

const app = new AppChannel({ localSocket: localSocketPath(home), store, config: { port }, log: line => console.error(line),
  statusData: () => status, taskData: () => taskData(store.agentTasksSince(Date.now() - 86_400_000)),
  taskAction: tasks.taskAction, taskProgress: tasks.taskProgress, terminal: tasks.terminal,
  ...(values['no-startup-wait'] ? { startedAt: Date.now() - 61_000 } : {}) });
try { await app.start(); }
catch {
  store.close();
  throw new Error(`Could not listen on 127.0.0.1:${port}; is something else using it?`);
}
console.log(`listening on http://127.0.0.1:${port}${values['no-startup-wait'] ? '' : ' (503 starting for the first minute)'}`);

console.log(`在 App 里发送：${DEMO_COMMANDS.join('、')}。进度每 3 秒切换，换会话等 3 秒。`);
const controller = new AbortController();
let stopping = false;
const stop = () => { stopping = true; controller.abort(); };
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, stop);

// What the agent router does for an App message, minus commands and answers.
const agent = {
  rootBound: () => true,
  admit: (message: { requestId: string; id: string; content: string }) => store.enqueueAgentRequest({ requestId: message.requestId,
    logical: 'main', destination: 'app', replyTo: message.id, content: message.content }),
};
const core = { async submit() { throw new Error('the dev server has no model'); } };
const reply = (requestId: string, content: string) => {
  if (DEMO_COMMANDS.some(command => command === content)) {
    store.transitionAgentRequests([requestId], 'answered');
    const work = appDemo(content, { store, app, sessionRow, home }).then(() => { sessionRow = store.currentAgentSession('main')!.id; });
    demonstrations.add(work);
    void work.finally(() => demonstrations.delete(work));
    return true;
  }
  const taskNotice = requestId.startsWith('task-report:') || /^task-(?:stopped|closed)-by-owner:/.test(requestId);
  return store.enqueueAgentReply(`dev-reply:${requestId}`,
  { to: 'app', content: taskNotice ? content : `收到：${[...content].slice(0, 40).join('')}`, replyTo: requestId, chunk: 0, chunks: 1 }, [requestId]);
};
const demonstrations = new Set<Promise<unknown>>();
// Each message a second after it came; one left half done by an earlier run first.
function answerDue(): void {
  tasks.answerDue();
  for (const request of store.inFlightAgentRequests('main')) {
    if (request.status === 'sending') store.transitionAgentRequests([request.requestId], 'sent');
    if (!reply(request.requestId, request.content)) store.transitionAgentRequests([request.requestId], 'answered');
  }
  for (const request of store.queuedAgentRequests('main')) {
    if (request.createdAt > Date.now() - REPLY_DELAY_MS) continue;
    store.transitionAgentRequests([request.requestId], 'sending', { batchId: `dev-${request.requestId}`, sessionRow });
    store.transitionAgentRequests([request.requestId], 'sent');
    reply(request.requestId, request.content);
  }
}

const loop = (async () => {
  let failedAt = 0;
  while (!stopping) {
    try {
      await app.receive(message => acceptMessage(message, OWNER, store, core, line => console.error(line), [], undefined, agent));
      answerDue();
      await deliver(store, app, 1000, undefined, Math.random, () => stopping, 'app');
    } catch {
      if (Date.now() - failedAt > 60_000) console.error('dev server: a loop step failed');
      failedAt = Date.now();
    }
    await delay(50);
  }
})();

if (!values['no-pair']) {
  const url = values.url ?? `http://127.0.0.1:${port}`;
  const code = await pairDevice(store, { url, socket: /^http:\/\/(?:127\.0\.0\.1|\[::1\])(?::\d+)?$/.test(url) ? localSocketPath(home) : undefined, input: process.stdin, output: process.stdout, signal: controller.signal });
  if (code === 130) stop();
  else console.log(code === 0 ? 'Ready. Ctrl-C stops the server.' : 'Not paired. The server keeps running; Ctrl-C stops it.');
}
await loop;
await Promise.allSettled(demonstrations);
await app.close();
store.close();
console.log('stopped');
// Standard input may still hold the event loop open after pairing.
process.exit(0);
