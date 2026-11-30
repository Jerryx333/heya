import { mainOrigin } from '../src/channels/app/origin.ts';
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { OwnerSessions, ownerSessionId, ownerSessionsSeen, type OwnerSessionsOptions } from '../src/channels/app/owner-sessions.ts';
import { AppChannel } from '../src/channels/app/index.ts';
import type { AppHandler, AppResponse } from '../src/channels/app/http.ts';
import { fingerprint, RequestVerifier } from '../src/channels/app/auth.ts';
import { taskData, taskPrompt } from '../src/agent/tasks.ts';
import { Store, appCodeHash } from '../src/store/index.ts';
import { taskLater, taskPinned } from '../src/store/task-marks.ts';
import { readConfig } from '../src/config/index.ts';
import { deviceKey, signedHeaders } from './app-helpers.ts';

const NOW = 1_800_000_000_000;
const secret = 'sk-ant-api03-' + 'q'.repeat(40);
const state = (status = 'waiting', since = NOW, pid = 42) => `${status}\n${since}\nclaude\n${pid}\nWed Oct 28 12:00:00 2026\n/private/${secret}\nBash ${secret}\n批准 ${secret}\n下一行 ${'文'.repeat(130)}\n`;
function home(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'heya-owner-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const root = join(dir, '.heya', 'owner-sessions'); mkdirSync(root, { recursive: true });
  return { dir, root, write: (sid: string, text: string) => {
    mkdirSync(join(root, sid), { recursive: true }); writeFileSync(join(root, sid, 'state'), text);
  } };
}

test('owner reader: local state, pid plus start time for every state, bounded redacted summaries, done retention and completion deduplication', async t => {
  const h = home(t), checks: unknown[] = [];
  h.write('wait', state()); h.write('work', state('working'));
  h.write('dead', state('waiting', NOW, 43)); h.write('reused', state('working', NOW, 44));
  h.write('done', state('done', NOW - 100)); h.write('closed', state('done', NOW - 100, 43)); h.write('old', state('done', NOW - 86_400_001));
  h.write('bad', 'bad\n');
  const reader = new OwnerSessions({ home: h.dir, host: 'mac', now: () => NOW, alive: (pid, started) => {
    checks.push([pid, started]); return pid === 42;
  } });
  const result = await reader.read(true);
  assert.equal(result.sessions.length, 3);
  assert.deepEqual(result.sessions.map(row => row.state).sort(), ['done', 'waiting', 'working']);
  assert.ok(checks.some(([pid, started]: any) => pid === 44 && started === 'Wed Oct 28 12:00:00 2026'));
  for (const row of result.sessions) {
    assert.deepEqual(Object.keys(row).sort(), ['agent', 'host', 'id', 'repo', 'since', 'state', 'summary', 'tool']);
    assert.equal(row.repo, '***'); assert.equal(Array.from(row.summary).length, 120); assert.ok(!row.summary.includes('\n'));
  }
  assert.ok(!JSON.stringify(result).includes(secret)); assert.ok(!JSON.stringify(result).includes('/private/'));
  writeFileSync(join(h.root, 'done.log'), `${NOW - 10}\tone\tclaude\t${secret}\n${NOW}\tone\tclaude\theya\n${NOW - 100}\ttwo\tcodex\tother\n`);
  const done = await reader.completedSince(NOW - 100);
  assert.deepEqual(done.completed.map(row => [row.repo, row.since]), [['heya', NOW]]);
  assert.deepEqual(await new OwnerSessions({ home: join(h.dir, 'absent') }).read(true), { sessions: [], unreachable: [] });
});

test('owner reader: remote triples, independent failures, timeout kills, cache and digest reads without SSE', async t => {
  const h = home(t); let now = NOW, calls = 0, killed = 0;
  const argv: string[][] = [];
  const reader = new OwnerSessions({ home: h.dir, host: 'mac', now: () => now, remotes: ['good', 'bad', 'slow'], timeoutMs: 15,
    exec: (file, args, callback) => {
      assert.equal(file, '/usr/bin/ssh'); calls++; argv.push(args);
      if (args[5] === 'good') queueMicrotask(() => callback(null, `state\0remote\0${state('done')}\0${args.at(-1) === 'dump' ? '' : `done\0\0${NOW}\tone\tcodex\theya\n${NOW - 1}\tone\tcodex\told\n\0`}`));
      if (args[5] === 'bad') queueMicrotask(() => callback(new Error(secret), ''));
      return { kill: signal => { assert.equal(signal, 'SIGKILL'); killed++; } };
    } });
  assert.deepEqual(await reader.read(false), { sessions: [], unreachable: [] }); assert.equal(calls, 0);
  const [one, two] = await Promise.all([reader.read(true), reader.read(true)]);
  assert.deepEqual(one, two); assert.equal(calls, 3); assert.equal(killed, 1);
  assert.deepEqual(one.unreachable, ['bad', 'slow']); assert.equal(one.sessions[0]!.host, 'good');
  assert.deepEqual(argv[0], ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=5', '--', 'good', '/bin/sh', '~/.heya/owner-sessions/hook.sh', 'dump']);
  assert.ok(!JSON.stringify(one).includes(secret));
  now += 14_999; await reader.read(true); assert.equal(calls, 3);
  now++; await reader.read(true); assert.equal(calls, 6);
  const done = await reader.completedSince(NOW - 10);
  assert.equal(calls, 9); assert.equal(done.completed.length, 1); assert.equal(done.completed[0]!.repo, 'heya');
  assert.deepEqual(done.unreachable, ['bad', 'slow']); assert.equal(argv.at(-1)!.at(-1), String(NOW - 10));
});

test('owner reader: obsolete terminal metadata is ignored for local and remote sessions', async t => {
  const h = home(t);
  h.write('0', state());
  writeFileSync(join(h.root, '0', 'orca'), 'term_legacy\n');
  const reader = new OwnerSessions({ home: h.dir, host: 'mac', now: () => NOW, alive: () => true, remotes: ['remote'],
    exec: (_file, _args, cb) => { queueMicrotask(() => cb(null, `state\0${"0"}\0${state()}\0`)); return { kill: () => {} }; } });
  const result = await reader.read(true);
  assert.equal(result.sessions.length, 2);
  for (const row of result.sessions) assert.ok(!('terminal' in row));
  const id = ownerSessionId('mac', '0');
  h.write('0', state('working', NOW + 1));
  assert.equal((await reader.read(true)).sessions.find(row => row.id === id)!.state, 'waiting');
  assert.equal((await reader.readOne(id))!.state, 'working');
  assert.ok(!('terminal' in (await reader.readOne(id))!));
});

test('owner sessions: waiting oldest, unseen done newest, working, seen done; stale since does not swallow a new result', () => {
  const rows = ['done', 'working', 'waiting', 'done', 'waiting', 'done'].map((status, i) => ({ id: String(i), host: 'mac', agent: 'claude', repo: 'heya',
    state: status as 'done' | 'working' | 'waiting', since: NOW + i, tool: '', summary: '' }));
  assert.deepEqual(ownerSessionsSeen({ sessions: rows, unreachable: [] }, id => id === '0' ? NOW : undefined).sessions.map(row => row.id), ['2', '4', '5', '3', '1', '0']);
  assert.equal(ownerSessionsSeen({ sessions: [rows[3]!], unreachable: [] }, () => NOW).sessions[0]!.seen, false);
  assert.notEqual(ownerSessionId('a', 'bc'), ownerSessionId('ab', 'c'));
});

function fixture(t: TestContext, owner: OwnerSessionsOptions = {}) {
  const h = home(t), prev = process.env.HEYA_HOME; process.env.HEYA_HOME = h.dir;
  const store = new Store(join(h.dir, 'heya.db')), logs: string[] = [], frames: any[] = [];
  let now = NOW;
  const channel = new AppChannel({ store, config: { port: 0, ownerSessions: { remotes: ['remote'] } }, now: () => now,
    log: line => logs.push(line), ownerSessions: { home: h.dir, host: 'mac', alive: () => true, ...owner },
    taskData: () => taskData(store.agentTasksSince(0)) });
  const key = deviceKey(), device = 'o'.repeat(22);
  store.createAppPairing(appCodeHash('code'), NOW + 1000, NOW);
  store.claimAppPairing(appCodeHash('code'), { id: device, name: 'phone', publicKey: key.publicKey, fingerprint: fingerprint(key.publicKey) }, NOW);
  store.setAppDeviceStatus(device, 'active');
  const internals = channel as unknown as { verifier: RequestVerifier; handle: AppHandler; streams: Set<any>; push(): void;
    refreshSessions(): Promise<void>; refreshSeatStatus(): void };
  internals.verifier = new RequestVerifier({ now: () => now, startedAt: 0 });
  t.after(() => { channel.stop(); store.close(); if (prev === undefined) delete process.env.HEYA_HOME; else process.env.HEYA_HOME = prev; });
  const call = async (method: string, pathname: string, body?: unknown, signed = true, from: { remoteAddress?: string; headers?: Record<string, string> } = {}) => {
    const text = body === undefined ? '' : JSON.stringify(body); let result!: { status: number; body: any; headers?: any };
    const response = { json: (status: number, body: unknown, headers?: Record<string, string>) => { result = { status, body, ...(headers ? { headers } : {}) }; },
      error: (status: number, error: string) => { result = { status, body: { error } }; },
      raw: { writeHead: (status: number, headers?: Record<string, unknown>) => { result = { status, body: undefined, headers }; },
        end: (data?: Buffer) => { if (data) result.body = data; } } } as unknown as AppResponse;
    await internals.handle({ method, pathname, path: pathname, body: Buffer.from(text), query: new URLSearchParams(),
      via: mainOrigin(from.remoteAddress, from.headers ?? {}), remoteAddress: from.remoteAddress,
      headers: { ...(signed ? signedHeaders(key, method, pathname, { device, timestamp: now, body: text }) : {}), ...from.headers } }, response, new AbortController().signal);
    return result;
  };
  const stream = () => internals.streams.add({ cursor: 0, reset: false, live: new Map(),
    connection: { deviceId: device, closed: false, writable: false, send: (frame: unknown) => { frames.push(frame); return true; } } });
  return { ...h, store, call, frames, stream, logs, advance: () => { now += 15_000; }, device, internals };
}

test('signed sessions API: active SSE gate, cache, redaction, seen versions, input validation and active devices', async t => {
  let calls = 0;
  const f = fixture(t, { exec: (_file, _args, cb) => { calls++; queueMicrotask(() => cb(new Error(secret), '')); return { kill: () => {} }; } });
  f.write('one', state('done'));
  assert.equal((await f.call('GET', '/api/sessions', undefined, false)).status, 401);
  assert.deepEqual((await f.call('GET', '/api/sessions')).body, { sessions: [], unreachable: [] }); assert.equal(calls, 0);
  f.stream();
  const result = await f.call('GET', '/api/sessions'), id = result.body.sessions[0].id;
  assert.equal(result.body.sessions[0].seen, false); assert.deepEqual(result.body.unreachable, ['remote']);
  assert.equal((await f.call('POST', `/api/sessions/${id}/seen`, { since: NOW })).status, 204);
  assert.equal((await f.call('GET', '/api/sessions')).body.sessions[0].seen, true); assert.equal(calls, 1);
  f.write('one', state('done', NOW + 1000)); f.advance();
  await f.call('POST', `/api/sessions/${id}/seen`, { since: NOW });
  assert.equal((await f.call('GET', '/api/sessions')).body.sessions[0].seen, false);
  assert.equal((await f.call('POST', `/api/sessions/${'f'.repeat(16)}/seen`, { since: 1 })).status, 204);
  for (const [id, body] of [['invalid', { since: NOW }], ['a'.repeat(16), {}], ['a'.repeat(16), { since: -1 }], ['a'.repeat(16), { since: 1.5 }]])
    assert.equal((await f.call('POST', `/api/sessions/${id}/seen`, body)).status, 400);
  assert.ok(!JSON.stringify([result, f.logs]).includes(secret));
  f.internals.streams.clear(); f.advance(); await f.call('GET', '/api/sessions'); assert.equal(calls, 2);
  f.store.setAppDeviceStatus(f.device, 'revoked'); assert.equal((await f.call('GET', '/api/sessions')).status, 403);
});

test('signed single session API: fresh local reads without SSE, seen, liveness, validation and authentication', async t => {
  let alive = true;
  const f = fixture(t, { alive: () => alive, exec: () => { throw new Error('single read must not contact remotes'); } });
  f.write('one', state('done')); writeFileSync(join(f.root, 'one', 'orca'), 'term_local\n');
  const id = ownerSessionId('mac', 'one'), path = `/api/sessions/${id}`;
  assert.equal((await f.call('GET', path, undefined, false)).status, 401);
  const first = await f.call('GET', path);
  assert.equal(first.status, 200); assert.ok(!('terminal' in first.body)); assert.equal(first.body.seen, false);
  assert.ok(!JSON.stringify(first).includes(secret));
  await f.call('POST', `${path}/seen`, { since: NOW });
  assert.equal((await f.call('GET', path)).body.seen, true);
  f.write('one', state('waiting', NOW + 1));
  const next = await f.call('GET', path);
  assert.equal(next.body.state, 'waiting'); assert.equal(next.body.since, NOW + 1); assert.equal(next.body.seen, false);
  alive = false;
  for (const status of ['waiting', 'working', 'done']) {
    f.write('one', state(status)); assert.equal((await f.call('GET', path)).status, 404);
  }
  alive = true;
  assert.equal((await f.call('GET', `/api/sessions/${ownerSessionId('remote', 'one')}`)).status, 404);
  assert.equal((await f.call('GET', `/api/sessions/${ownerSessionId('mac', 'missing')}`)).status, 404);
  for (const id of ['invalid', 'A'.repeat(16), 'a'.repeat(15), 'a'.repeat(17)]) assert.equal((await f.call('GET', `/api/sessions/${id}`)).status, 400);
  f.store.setAppDeviceStatus(f.device, 'revoked'); assert.equal((await f.call('GET', path)).status, 403);
});

test('task unseen uses latest report ID, ignores updatedAt and emits tasks frame on seen', async t => {
  const f = fixture(t), task = f.store.createAgentTask({ title: 'task', cwd: f.dir, kind: 'claude', model: null, effort: null, outlet: 'app' }, id => taskPrompt(id, 'work'), NOW);
  const list = async () => (await f.call('GET', '/api/tasks')).body.tasks[0];
  assert.deepEqual([(await list()).latestReport, (await list()).unseen], [null, false]);
  f.store.reportAgentTask('first', [], task.id, 'done', 'answered', NOW + 1);
  f.store.setAgentTaskStatus(task.id, 'idle', NOW + 2);
  const first = (await list()).latestReport; assert.equal((await list()).unseen, true);
  for (let i = 0; i < 55; i++) f.store.enqueueAgentRequest({ requestId: `owner-followup-${i}`, logical: `task:${task.id}`, destination: 'app', content: 'follow up', replyTo: 'owner', provenance: { kind: 'owner' } }, NOW + 10 + i);
  assert.equal((await list()).latestReport, first, 'latest report survives the 50-entry display timeline cap');
  f.stream(); f.internals.push(); const before = f.frames.length;
  assert.equal((await f.call('POST', `/api/tasks/${task.id}/seen`, { report: first })).status, 204);
  assert.equal(f.frames.length, before + 1); assert.equal(f.frames.at(-1).event, 'tasks'); assert.equal(f.frames.at(-1).data.tasks[0].unseen, false);
  f.store.setAgentTaskStatus(task.id, 'idle', NOW + 3); assert.equal((await list()).unseen, false);
  f.store.reportAgentTask('second', [], task.id, 'done again', 'answered', NOW + 4);
  assert.notEqual((await list()).latestReport, first);
  await f.call('POST', `/api/tasks/${task.id}/seen`, { report: first }); assert.equal((await list()).unseen, true);
  const second = (await list()).latestReport;
  await f.call('POST', `/api/tasks/${task.id}/seen`, { report: second });
  await f.call('POST', `/api/tasks/${task.id}/seen`, { report: first });
  assert.equal((await list()).unseen, false, 'late old ack cannot undo latest seen');
  const reopened = new Store(join(f.dir, 'heya.db'));
  assert.equal(reopened.appTaskSeen(task.id), second, 'seen persists across reopening the database'); reopened.close();
  f.store.setAgentTaskStatus(task.id, 'running', NOW + 5); assert.equal((await list()).unseen, false);
  assert.equal((await f.call('POST', '/api/tasks/999/seen', { report: first })).status, 404);
  for (const body of [{}, { report: '' }, { report: 3 }, { report: first, extra: 1 }]) assert.equal((await f.call('POST', `/api/tasks/${task.id}/seen`, body)).status, 400);
});

test('task pin is shared by every device, survives reopening and emits a tasks frame only when it changes', async t => {
  const f = fixture(t), task = f.store.createAgentTask({ title: 'task', cwd: f.dir, kind: 'claude', model: null, effort: null, outlet: 'app' }, id => taskPrompt(id, 'work'), NOW);
  const list = async () => (await f.call('GET', '/api/tasks')).body.tasks[0];
  assert.equal((await list()).pinned, false);
  f.stream(); f.internals.push(); const before = f.frames.length;
  assert.equal((await f.call('PUT', `/api/tasks/${task.id}/pin`, { pinned: true })).status, 204);
  assert.equal(f.frames.length, before + 1); assert.equal(f.frames.at(-1).event, 'tasks'); assert.equal(f.frames.at(-1).data.tasks[0].pinned, true);
  assert.equal((await f.call('PUT', `/api/tasks/${task.id}/pin`, { pinned: true })).status, 204);
  assert.equal(f.frames.length, before + 1, 'pinning again changes nothing');
  assert.equal((await list()).pinned, true);
  assert.equal((await f.call('GET', `/api/tasks/${task.id}`)).body.task.pinned, true);
  const reopened = new Store(join(f.dir, 'heya.db'));
  assert.equal(taskPinned(reopened.db, task.id), true, 'pin persists across reopening the database'); reopened.close();
  assert.equal((await f.call('PUT', `/api/tasks/${task.id}/pin`, { pinned: false })).status, 204);
  assert.equal((await list()).pinned, false);
  assert.equal((await f.call('PUT', '/api/tasks/999/pin', { pinned: true })).status, 404);
  for (const body of [{}, { pinned: 1 }, { pinned: 'true' }, { pinned: true, extra: 1 }]) assert.equal((await f.call('PUT', `/api/tasks/${task.id}/pin`, body)).status, 400);
  assert.equal((await f.call('POST', `/api/tasks/${task.id}/pin`, { pinned: true })).status, 404, 'POST is not close');
  assert.equal(f.store.agentTask(task.id)?.status, 'running');
});

test('later is shared by every device, emits a tasks frame only when it changes, and keeps a long-closed task listed', async t => {
  const f = fixture(t), task = f.store.createAgentTask({ title: 'task', cwd: f.dir, kind: 'claude', model: null, effort: null, outlet: 'app' }, id => taskPrompt(id, 'work'), NOW);
  const list = async () => (await f.call('GET', '/api/tasks')).body.tasks[0];
  assert.equal((await list()).later, false);
  f.stream(); f.internals.push(); const before = f.frames.length;
  assert.equal((await f.call('PUT', `/api/tasks/${task.id}/later`, { later: true })).status, 204);
  assert.equal(f.frames.length, before + 1); assert.equal(f.frames.at(-1).data.tasks[0].later, true);
  assert.equal((await f.call('PUT', `/api/tasks/${task.id}/later`, { later: true })).status, 204);
  assert.equal(f.frames.length, before + 1, 'marking again changes nothing');
  assert.equal((await list()).pinned, false, 'later is not a pin');
  assert.equal((await f.call('GET', `/api/tasks/${task.id}`)).body.task.later, true);
  const reopened = new Store(join(f.dir, 'heya.db'));
  assert.equal(taskLater(reopened.db, task.id), true, 'later persists across reopening the database'); reopened.close();
  f.store.setAgentTaskStatus(task.id, 'closed', NOW + 1);
  f.store.db.prepare('UPDATE agent_tasks SET closedAt=? WHERE id=?').run(NOW - 30 * 86_400_000, task.id);
  assert.deepEqual(f.store.agentTasksSince(NOW - 86_400_000).map(row => row.id), [], 'closed a month ago: out of the day');
  assert.deepEqual(f.store.agentTasksListed(NOW - 86_400_000).map(row => row.id), [task.id], 'kept for later: still listed');
  assert.equal((await f.call('PUT', `/api/tasks/${task.id}/later`, { later: false })).status, 204);
  assert.deepEqual(f.store.agentTasksListed(NOW - 86_400_000).map(row => row.id), []);
  assert.equal((await f.call('PUT', '/api/tasks/999/later', { later: true })).status, 404);
  for (const body of [{}, { later: 1 }, { pinned: true }, { later: true, extra: 1 }]) assert.equal((await f.call('PUT', `/api/tasks/${task.id}/later`, body)).status, 400);
  assert.equal((await f.call('POST', `/api/tasks/${task.id}/later`, { later: true })).status, 404, 'POST is not close');
});

test('owner sessions configuration accepts at most four safe hosts and never echoes invalid input', t => {
  const h = home(t);
  const config = (ownerSessions?: unknown) => {
    writeFileSync(join(h.dir, 'config.json'), JSON.stringify({ model: { provider: 'faux', responses: ['ok'] }, agent: { kind: 'claude', runtime: 'hc' },
      discord: { transport: 'file', ownerUserId: 'owner', inbox: '/tmp/in', outbox: '/tmp/out' }, app: { port: 8790, ownerSessions } }));
    return readConfig(h.dir).app;
  };
  assert.equal(config()?.ownerSessions, undefined);
  for (const remotes of [[], ['mac-b'], ['A', 'b.c', 'd_e', 'f-1']]) assert.deepEqual(config({ remotes })?.ownerSessions, { remotes });
  for (const value of [null, [], 1, {}, { remotes: ['a', 'b', 'c', 'd', 'e'] }, { remotes: [secret + ';exit'] },
    { remotes: ['with space'] }, { remotes: [1] }, { remotes: ['a\nb'] }, { remotes: ['a'], extra: true }])
    assert.throws(() => config(value), (error: Error) => { assert.match(error.message, /^Invalid config: app.ownerSessions /); assert.ok(!error.message.includes(secret)); return true; });
});

test('session conversation API: local only, the recorded transcript tail as owner/agent/command/note, redacted, cached, bounded', async t => {
  const f = fixture(t), local = { remoteAddress: '127.0.0.1' };
  f.write('one', state('done'));
  const id = ownerSessionId('mac', 'one'), path = `/api/sessions/${id}/messages`;
  const dir = join(f.dir, '.claude', 'projects', '-repo'); mkdirSync(dir, { recursive: true });
  const transcript = join(dir, 'one.jsonl');
  const line = (o: unknown) => JSON.stringify(o) + '\n';
  writeFileSync(transcript, line({ type: 'user', timestamp: '2026-10-29T07:00:00Z', message: { content: '支持热更新吗？<system-reminder>hidden</system-reminder>' } })
    + line({ type: 'assistant', timestamp: '2026-10-29T07:00:05Z', message: { content: [{ type: 'text', text: `先查一下 ${secret}` }, { type: 'tool_use', name: 'Bash', input: { command: 'ls docs' } }] } })
    + line({ type: 'user', message: { content: [{ type: 'tool_result', content: 'tool output stays out' }] } })
    + line({ type: 'assistant', timestamp: '2026-10-29T07:00:09Z', message: { content: [{ type: 'text', text: '现在不支持。' }] } }));
  // No transcript recorded yet: the App falls back to the terminal.
  assert.deepEqual((await f.call('GET', path, undefined, true, local)).body, { messages: [], unavailable: 'no-transcript' });
  writeFileSync(join(f.root, 'one/transcript'), transcript + '\n');
  for (const from of [{}, { remoteAddress: '10.0.0.2' }, { remoteAddress: '127.0.0.1', headers: { 'cf-ray': 'x' } }])
    assert.deepEqual(await f.call('GET', path, undefined, true, from), { status: 403, body: { error: 'local-only' } });
  assert.equal((await f.call('GET', path, undefined, false, local)).status, 401);
  const got = await f.call('GET', path, undefined, true, local);
  assert.equal(got.status, 200);
  assert.deepEqual(got.body.messages.map((m: any) => [m.role, m.text.replace(/\*+/g, '*')]),
    [['owner', '支持热更新吗？'], ['agent', '先查一下 *'], ['command', 'ls docs'], ['agent', '现在不支持。']]);
  assert.equal(got.body.messages[0].at, Date.parse('2026-10-29T07:00:00Z'));
  assert.ok(!JSON.stringify(got).includes(secret) && !JSON.stringify(got).includes('tool output'));
  // Lines Claude Code wrote as the user's: notes, or the slash command typed.
  writeFileSync(transcript, line({ type: 'user', message: { content: '<task-notification>\n<task-id>b1</task-id>\n<output-file>/private/tmp/x.output</output-file>\n<status>completed</status>\n<summary>Background command "会诊" completed (exit code 0)</summary>\n</task-notification>' } })
    + line({ type: 'user', message: { content: 'This session is being continued from a previous conversation that ran out of context. Summary: secret plans' } })
    + line({ type: 'user', message: { content: '<command-name>/goal</command-name>\n<command-message>goal</command-message>\n<command-args>适配流体云</command-args>' } })
    + line({ type: 'user', message: { content: '<local-command-stdout>Goal set: 适配流体云</local-command-stdout>' } })
    + line({ type: 'user', message: { content: '<local-command-caveat>Caveat: generated while running local commands</local-command-caveat>' } })
    + line({ type: 'user', message: { content: '[Image #1] 这是什么？' } })
    // Sent while Claude was working: a queued_command attachment, text or blocks.
    + line({ type: 'attachment', timestamp: '2026-10-29T08:29:44Z', attachment: { type: 'queued_command', prompt: [{ type: 'text', text: '[Image #6] 这是关闭的会话吗？' }, { type: 'image', source: { type: 'base64', data: 'iVBOR' } }] } })
    + line({ type: 'attachment', attachment: { type: 'queued_command', prompt: '<task-notification>\n<summary>Agent "第 1 批" finished</summary>\n</task-notification>' } })
    + line({ type: 'attachment', attachment: { type: 'queued_command', prompt: '我发了消息' } })
    + line({ type: 'attachment', attachment: { type: 'hook_success', content: 'not a message' } }));
  assert.deepEqual((await f.call('GET', path, undefined, true, local)).body.messages.map((m: any) => [m.role, m.text]), [
    ['note', 'Background command "会诊" completed (exit code 0)'], ['note', 'Context compacted'],
    ['owner', '/goal 适配流体云'], ['note', 'Goal set: 适配流体云'], ['owner', '[Image #1] 这是什么？'],
    ['owner', '[Image #6] 这是关闭的会话吗？'], ['note', 'Agent "第 1 批" finished'], ['owner', '我发了消息']]);
  // Outside where transcripts live: never opened.
  writeFileSync(join(f.root, 'one/transcript'), join(f.dir, 'heya.db.jsonl') + '\n');
  assert.deepEqual((await f.call('GET', path, undefined, true, local)).body, { messages: [], unavailable: 'no-transcript' });
  writeFileSync(join(f.root, 'one/transcript'), `${dir}/../-repo/one.jsonl\n`);
  assert.equal((await f.call('GET', path, undefined, true, local)).body.unavailable, 'no-transcript');
  // A long transcript: only its tail, at most 60 entries, each clipped.
  writeFileSync(join(f.root, 'one/transcript'), transcript + '\n');
  writeFileSync(transcript, Array.from({ length: 600 }, (_, i) => line({ type: 'user', message: { content: `m${i} ` + 'x'.repeat(9000) } })).join(''));
  const long = await f.call('GET', path, undefined, true, local);
  assert.equal(long.body.messages.length, 60);
  assert.ok(long.body.messages.at(-1).text.startsWith('m599 '));
  assert.ok(Array.from(long.body.messages[0].text as string).length <= 8001);
  assert.equal((await f.call('GET', `/api/sessions/${ownerSessionId('mac', 'missing')}/messages`, undefined, true, local)).status, 404);
  assert.equal((await f.call('GET', `/api/sessions/bad/messages`, undefined, true, local)).status, 400);
});

test('session conversation API: an ETag on every answer, 304 while If-None-Match names it, the whole answer without the header', async t => {
  const f = fixture(t), local = { remoteAddress: '127.0.0.1' };
  f.write('one', state('done'));
  const id = ownerSessionId('mac', 'one'), path = `/api/sessions/${id}/messages`;
  const get = (etag?: string) => f.call('GET', path, undefined, true, { ...local, ...(etag === undefined ? {} : { headers: { 'if-none-match': etag } }) });
  // Not recorded yet: the unavailable answer has its tag too.
  const none = await get();
  assert.equal(none.status, 200); assert.match(none.headers.ETag, /^"[A-Za-z0-9_-]{22}"$/);
  assert.equal((await get(none.headers.ETag)).status, 304);
  const dir = join(f.dir, '.claude', 'projects', '-repo'); mkdirSync(dir, { recursive: true });
  const transcript = join(dir, 'one.jsonl'), said = (text: string) => JSON.stringify({ type: 'user', message: { content: text } }) + '\n';
  writeFileSync(join(f.root, 'one/transcript'), transcript + '\n');
  writeFileSync(transcript, said('第一句'));
  const first = await get(none.headers.ETag);
  assert.equal(first.status, 200); assert.notEqual(first.headers.ETag, none.headers.ETag);
  assert.deepEqual(first.body.messages.map((m: any) => m.text), ['第一句']);
  const etag = first.headers.ETag;
  const same = await get(etag);
  assert.equal(same.status, 304); assert.equal(same.body, undefined); assert.equal(same.headers.ETag, etag);
  for (const header of [`W/${etag}`, `"other", ${etag}`, '*']) assert.equal((await get(header)).status, 304, header);
  // An App that sends no If-None-Match (or an old tag) gets the whole answer, as before.
  assert.deepEqual((await get()).body, first.body);
  assert.equal((await get('"other"')).status, 200);
  // A new line in the file: a new answer and a new tag.
  writeFileSync(transcript, said('第一句') + said('第二句'));
  const second = await get(etag);
  assert.equal(second.status, 200); assert.notEqual(second.headers.ETag, etag);
  assert.equal(second.body.messages.length, 2);
  // The same content read again (the daemon restarted, say) has the same tag.
  writeFileSync(transcript, said('第一句') + said('第二句'));
  assert.equal((await get(second.headers.ETag)).status, 304);
  // Still local only and signed, whatever the tag.
  assert.equal((await f.call('GET', path, undefined, true, { headers: { 'if-none-match': second.headers.ETag } })).status, 403);
  assert.equal((await f.call('GET', path, undefined, false, { ...local, headers: { 'if-none-match': second.headers.ETag } })).status, 401);
});

test('sessions frame: to a device that read the list, read every interval only while its stream is open, sent when it changed, the same as GET /api/sessions, again at once after seen', async t => {
  let calls = 0;
  const f = fixture(t, { exec: (_file, _args, cb) => { calls++; queueMicrotask(() => cb(new Error(secret), '')); return { kill: () => {} }; } });
  f.write('one', state('done')); f.write('two', state('working', NOW - 5));
  const sessions = () => f.frames.filter(frame => frame.event === 'sessions');
  // A stream, but no device has read the list (the iPhone never does): nothing read, nothing sent.
  f.stream();
  await f.internals.refreshSessions(); f.internals.push(); assert.equal(calls, 0); assert.equal(sessions().length, 0);
  // Read once: that list goes out as a frame, and the device gets them from now on.
  const listed = (await f.call('GET', '/api/sessions')).body;
  assert.equal(calls, 1); assert.equal(sessions().length, 1);
  assert.deepEqual(sessions()[0].data, listed);
  assert.deepEqual(listed.unreachable, ['remote']); assert.equal(listed.sessions.length, 2);
  // Read again at the next interval, however fresh the cache; unchanged, not sent.
  await f.internals.refreshSessions();
  assert.equal(calls, 2); assert.equal(sessions().length, 1);
  // A change goes out at the next read.
  f.write('two', state('done', NOW - 1));
  await f.internals.refreshSessions();
  assert.equal(sessions().length, 2);
  assert.deepEqual(sessions()[1].data.sessions.map((row: any) => row.state), ['done', 'done']);
  // Seen: a frame at once, with no read.
  const one = sessions()[1].data.sessions.find((row: any) => row.id === ownerSessionId('mac', 'one'));
  assert.equal((await f.call('POST', `/api/sessions/${one.id}/seen`, { since: one.since })).status, 204);
  assert.equal(calls, 3); assert.equal(sessions().length, 3);
  assert.equal(sessions()[2].data.sessions.find((row: any) => row.id === one.id).seen, true);
  assert.deepEqual(sessions()[2].data, (await f.call('GET', '/api/sessions')).body);
  // A list an older App asked for goes out as a frame too.
  f.advance(); f.write('three', state('waiting'));
  const asked = (await f.call('GET', '/api/sessions')).body;
  assert.equal(asked.sessions.length, 3); assert.deepEqual(sessions().at(-1).data, asked);
  // The stream gone: nothing read, and what was kept is dropped.
  for (const stream of f.internals.streams) stream.connection.closed = true;
  const before = calls; await f.internals.refreshSessions(); assert.equal(calls, before);
  assert.equal((f.internals as any).sessionsFrame, undefined);
  assert.ok(!JSON.stringify(f.frames).includes(secret));
});

test('seat-status frame: the same as GET /api/seats/status, to a device that read it, only with its stream open, sent when it changed', async t => {
  const f = fixture(t);
  const frames = () => f.frames.filter(frame => frame.event === 'seat-status');
  f.stream();
  f.internals.refreshSeatStatus(); f.internals.push(); assert.equal(frames().length, 0);
  const status = (await f.call('GET', '/api/seats/status')).body;
  assert.equal(frames().length, 1); assert.deepEqual(frames()[0].data, status);
  f.internals.refreshSeatStatus(); f.internals.push();
  assert.equal(frames().length, 1);
  for (const stream of f.internals.streams) stream.connection.closed = true;
  f.internals.refreshSeatStatus();
  assert.equal((f.internals as any).seatFrame, undefined);
});

test('session conversation API: a session that ended before the hook recorded its transcript is found by its id', async t => {
  const f = fixture(t), local = { remoteAddress: '127.0.0.1' };
  const sid = '5daf4ce6-8a54-4445-851d-9b77e8baaf1a', rollout = '01a18688-0c8e-7f31-9bc7-1551e16c597d';
  f.write(sid, state('done')); f.write(rollout, state('done').replace('claude', 'codex'));
  const line = (o: unknown) => JSON.stringify(o) + '\n';
  mkdirSync(join(f.dir, '.claude', 'projects', '-other'), { recursive: true });
  const dir = join(f.dir, '.claude', 'projects', '-Users-at-code-ai-ths-buy'); mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${sid}.jsonl`), line({ type: 'user', message: { content: '推送了吗' } }));
  const day = new Date(NOW - 86_400_000), pad = (n: number) => String(n).padStart(2, '0');
  const codex = join(f.dir, '.codex', 'sessions', String(day.getFullYear()), pad(day.getMonth() + 1), pad(day.getDate()));
  mkdirSync(codex, { recursive: true });
  writeFileSync(join(codex, `rollout-2026-10-28T10-00-00-${rollout}.jsonl`), line({ type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '跑测试' }] } }));
  const get = async (sid: string) => (await f.call('GET', `/api/sessions/${ownerSessionId('mac', sid)}/messages`, undefined, true, local)).body;
  assert.deepEqual((await get(sid)).messages.map((m: any) => m.text), ['推送了吗']);
  assert.deepEqual((await get(rollout)).messages.map((m: any) => m.text), ['跑测试']);
  // Nothing by that id: the reason, and no search again for a minute.
  const lost = 'aaaaaaaa-0000-4000-8000-000000000000'; f.write(lost, state('done'));
  assert.equal((await get(lost)).unavailable, 'no-transcript');
  writeFileSync(join(dir, `${lost}.jsonl`), line({ type: 'user', message: { content: 'late' } }));
  assert.equal((await get(lost)).unavailable, 'no-transcript');
});

test('session conversation API: the thinking whose words the transcript keeps, Claude and codex, redacted; empty thinking left out', async t => {
  const f = fixture(t), local = { remoteAddress: '127.0.0.1' };
  const sid = '7e1b2c3d-4a5b-4c6d-8e7f-001122334455', rollout = '02b29799-1d65-7f42-8cd8-2662f63e6a8e';
  f.write(sid, state('done')); f.write(rollout, state('done').replace('claude', 'codex'));
  const secret = 'sk-ant-api03-' + 'x'.repeat(40);
  const line = (o: unknown) => JSON.stringify(o) + '\n';
  const dir = join(f.dir, '.claude', 'projects', '-repo'); mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${sid}.jsonl`), line({ type: 'user', message: { content: '天气' } })
    + line({ type: 'assistant', message: { content: [{ type: 'thinking', thinking: '', signature: 'abc' }] } })
    + line({ type: 'assistant', message: { content: [{ type: 'thinking', thinking: `先查一下，密钥 ${secret}`, signature: 'abc' }, { type: 'text', text: '晴' }] } }));
  const day = new Date(NOW - 86_400_000), pad = (n: number) => String(n).padStart(2, '0');
  const codex = join(f.dir, '.codex', 'sessions', String(day.getFullYear()), pad(day.getMonth() + 1), pad(day.getDate()));
  mkdirSync(codex, { recursive: true });
  writeFileSync(join(codex, `rollout-2026-10-28T10-00-00-${rollout}.jsonl`),
    line({ type: 'response_item', payload: { type: 'reasoning', summary: [] } })
    + line({ type: 'response_item', payload: { type: 'reasoning', summary: [{ type: 'summary_text', text: '看测试' }] } })
    + line({ type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '过了' }] } }));
  const get = async (sid: string) => (await f.call('GET', `/api/sessions/${ownerSessionId('mac', sid)}/messages`, undefined, true, local)).body.messages;
  const claude = await get(sid);
  assert.deepEqual(claude.map((m: any) => m.role), ['owner', 'thinking', 'agent']);
  assert.ok(claude[1].text.startsWith('先查一下'));
  assert.ok(!JSON.stringify(claude).includes(secret));
  assert.deepEqual((await get(rollout)).map((m: any) => [m.role, m.text]), [['thinking', '看测试'], ['agent', '过了']]);
});

test("session conversation API: the owner's pasted images, local only, by line and number, common types and bounded", async t => {
  const f = fixture(t), local = { remoteAddress: '127.0.0.1' };
  const sid = '6d53676a-dc45-4768-b3cb-5ab5af4e75e0'; f.write(sid, state('done'));
  const dir = join(f.dir, '.claude', 'projects', '-repo'); mkdirSync(dir, { recursive: true });
  const png = Buffer.from('89504e470d0a1a0a' + 'ab'.repeat(40), 'hex'), jpeg = Buffer.from('ffd8ffe0' + 'cd'.repeat(30), 'hex');
  const ref = '0a3c2952-2e98-4349-937d-97ea54663558', queued = '7644f438-9810-4dbe-8d84-e78e9c70dc30', svg = '11111111-2222-4333-8444-555555555555';
  const image = (type: string, data: Buffer) => ({ type: 'image', source: { type: 'base64', media_type: type, data: data.toString('base64') } });
  const line = (o: unknown) => JSON.stringify(o) + '\n';
  writeFileSync(join(dir, `${sid}.jsonl`), line({ type: 'user', uuid: ref, message: { content: [{ type: 'text', text: '[Image #1] [Image #2] 看看' }, image('image/png', png), image('image/jpeg', jpeg)] } })
    + line({ type: 'attachment', uuid: queued, attachment: { type: 'queued_command', prompt: [{ type: 'text', text: '[Image #3]' }, image('image/jpeg', jpeg)] } })
    + line({ type: 'user', uuid: svg, message: { content: [image('image/svg+xml', Buffer.from('<svg/>'))] } })
    + line({ type: 'assistant', uuid: 'aaaaaaaa-2e98-4349-937d-97ea54663558', message: { content: [{ type: 'text', text: '好' }] } }));
  const id = ownerSessionId('mac', sid), base = `/api/sessions/${id}`;
  const got = (await f.call('GET', `${base}/messages`, undefined, true, local)).body.messages;
  assert.deepEqual(got.map((m: any) => [m.role, m.ref, m.images]), [['owner', ref, 2], ['owner', queued, 1], ['owner', svg, 1], ['agent', undefined, undefined]]);
  assert.ok(!JSON.stringify(got).includes(png.toString('base64')));
  const one = await f.call('GET', `${base}/images/${ref}/0`, undefined, true, local);
  assert.equal(one.status, 200); assert.equal(one.headers['Content-Type'], 'image/png'); assert.deepEqual(one.body, png);
  assert.deepEqual((await f.call('GET', `${base}/images/${ref}/1`, undefined, true, local)).body, jpeg);
  assert.deepEqual((await f.call('GET', `${base}/images/${queued}/0`, undefined, true, local)).body, jpeg);
  for (const path of [`${base}/images/${ref}/2`, `${base}/images/${svg}/0`, `${base}/images/aaaaaaaa-2e98-4349-937d-97ea54663558/0`])
    assert.equal((await f.call('GET', path, undefined, true, local)).status, 404, path);
  for (const from of [{}, { remoteAddress: '127.0.0.1', headers: { 'cf-ray': 'x' } }])
    assert.equal((await f.call('GET', `${base}/images/${ref}/0`, undefined, true, from)).status, 403);
});

test("session titles: the owner's first words from the transcript's head, one line, redacted, bounded, found once", async t => {
  const f = fixture(t);
  f.write('one', state('done'));
  const id = ownerSessionId('mac', 'one'), path = `/api/sessions/${id}`;
  const dir = join(f.dir, '.claude', 'projects', '-repo'); mkdirSync(dir, { recursive: true });
  const transcript = join(dir, 'one.jsonl'), line = (o: unknown) => JSON.stringify(o) + '\n';
  // No transcript yet: no title.
  assert.equal((await f.call('GET', path)).body.title, undefined);
  writeFileSync(join(f.root, 'one/transcript'), transcript + '\n');
  writeFileSync(transcript, line({ type: 'user', message: { content: '<command-name>/model</command-name>' } })
    + line({ type: 'user', message: { content: '<local-command-stdout>Set model</local-command-stdout>' } }));
  assert.equal((await f.call('GET', path)).body.title, undefined);
  writeFileSync(transcript, line({ type: 'user', message: { content: '<command-name>/model</command-name>' } })
    + line({ type: 'user', message: { content: `> 引用的话\n\n把发图功能做上，\n  要考虑缓存 ${secret} 什么时候清理\n\n附件：/x/a.png` } })
    + line({ type: 'user', message: { content: '第二句不算' } }));
  const title = (await f.call('GET', path)).body.title as string;
  assert.ok(title.startsWith('把发图功能做上， 要考虑缓存 ') && !title.includes(secret) && !title.includes('引用') && !title.includes('附件'), title);
  // A transcript rewritten later keeps the first title.
  writeFileSync(transcript, line({ type: 'user', message: { content: '换了' } }));
  assert.equal((await f.call('GET', path)).body.title, title);
  const long = 'two', longPath = join(dir, 'two.jsonl');
  f.write(long, state('done')); writeFileSync(join(f.root, 'two/transcript'), longPath + '\n');
  writeFileSync(longPath, line({ type: 'user', message: { content: '字'.repeat(100) } }));
  assert.equal((await f.call('GET', `/api/sessions/${ownerSessionId('mac', long)}`)).body.title, '字'.repeat(60) + '…');
});

test('session titles: a handoff opener is skipped for the rest of the line or the next message, else the file names the session', async t => {
  const f = fixture(t);
  const dir = join(f.dir, '.claude', 'projects', '-repo'); mkdirSync(dir, { recursive: true });
  const line = (o: unknown) => JSON.stringify(o) + '\n', said = (text: string) => line({ type: 'user', message: { content: text } });
  const opener = '读交接文件 /private/tmp/s/scratchpad/handoff-heya.md，先核对现状，再按「下一步」继续。';
  const known = new Set<string>();
  const titleOf = async (sid: string, ...texts: string[]) => {
    const transcript = join(dir, `${sid}.jsonl`);
    if (!known.has(sid)) { known.add(sid); f.write(sid, state('done')); writeFileSync(join(f.root, `${sid}/transcript`), transcript + '\n'); }
    writeFileSync(transcript, texts.map(said).join(''));
    return (await f.call('GET', `/api/sessions/${ownerSessionId('mac', sid)}`)).body.title;
  };
  assert.equal(await titleOf('rest', '读交接文件 /x/handoffs/onboard-stops.md，按它实现班车 App 的到站提醒，测试、部署'), '按它实现班车 App 的到站提醒，测试、部署');
  assert.equal(await titleOf('step', '读交接文件 /x/20261029-113456-heya.md，先核对现状，再按「做法」第 1 步把问题汇总成一条消息问我。'),
    '按「做法」第 1 步把问题汇总成一条消息问我。');
  assert.equal(await titleOf('next', opener, '好', '座位管理先做 Seats 页'), '座位管理先做 Seats 页');
  assert.equal(await titleOf('stamp', '~/.claude/state/handoffs/20261012-162144-heya.md 读交接'), 'Handoff: heya');
  // Only the handoff so far: named after the file, until the owner says more.
  assert.equal(await titleOf('only', opener), 'Handoff: heya');
  assert.equal(await titleOf('only', opener, '把标题改好'), '把标题改好');
  // A message about handoff files is a task, not an opener.
  assert.equal(await titleOf('about', '看看交接文件为什么生成失败'), '看看交接文件为什么生成失败');
});
