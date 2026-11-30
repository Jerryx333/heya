import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AppChannel, type AppChannelOptions } from '../src/channels/app/index.ts';
import type { AppHandler, AppResponse } from '../src/channels/app/http.ts';
import { fingerprint, RequestVerifier } from '../src/channels/app/auth.ts';
import { errorLabel, seatStatus } from '../src/channels/app/seat-status.ts';
import { taskDetail } from '../src/channels/app/tasks.ts';
import { taskData, taskPrompt, taskReportText } from '../src/agent/tasks.ts';
import { approvalCard } from '../src/agent/approval-card.ts';
import { readConfig, type SeatTable } from '../src/config/index.ts';
import { Store, appCodeHash } from '../src/store/index.ts';
import { deviceKey, signedHeaders } from './app-helpers.ts';

const seats: SeatTable = {
  'claude-opus': { adapter: 'claude', label: 'Opus 5.5', short: 'Opus', private: true, cost: 'paid', canMain: true, canLead: true },
  codex: { adapter: 'codex', label: 'Codex', private: true, cost: 'paid', canMain: true, canLead: true },
  workbuddy: { adapter: 'aiw', label: 'WorkBuddy', private: false, cost: 'free', canMain: false, canLead: false },
  doubao: { adapter: 'aiw', label: '豆包', private: false, cost: 'free', canMain: false, canLead: false },
  qoder: { adapter: 'aiw', label: 'Qoder', private: false, cost: 'free', canMain: false, canLead: false },
};
const roles = { write: ['codex'], review: ['qoder'], draft: ['workbuddy'] };
const NOW = Date.parse('2026-10-27T12:00:00+07:00');
const iso = (ms: number) => new Date(ms).toISOString();

function aiwState(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'heya-aiw-state-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, 'inflight'));
  const ledger = (rows: Record<string, unknown>[]) => writeFileSync(join(dir, 'seat-ledger.jsonl'), rows.map(row => JSON.stringify(row)).join('\n') + '\n');
  return { dir, ledger, write: (name: string, value: unknown) => writeFileSync(join(dir, name), JSON.stringify(value)) };
}

test('seat status: heya sessions, aiw dispatches, breaker, dispatch switch and failures, with nothing private', t => {
  const aiw = aiwState(t), secret = 'seat-status-fake-secret-123456789';
  aiw.write('inflight/1.json', { pid: 101, host: 'mac', seat: 'write', actual: 'codex', workdir: '/private/repo', prompt: secret });
  aiw.write('inflight/2.json', { pid: 102, host: 'mac', seat: 'workbuddy' });
  // A finished run, another Mac's run and a broken record are not dispatches in flight.
  aiw.write('inflight/3.json', { pid: 103, host: 'mac', seat: 'qoder' });
  aiw.write('inflight/4.json', { pid: 101, host: 'other-mac', seat: 'qoder' });
  writeFileSync(join(aiw.dir, 'inflight', '5.json'), '{');
  aiw.write('breaker.json', { doubao: { reason: 'verify', until: (NOW + 3_600_000) / 1000 }, qoder: { reason: 'old', until: (NOW - 1000) / 1000 } });
  aiw.ledger([
    { ts: iso(NOW - 7200_000), seat: 'review', actual: 'qoder', kind: 'ok', err_tail: '' },
    { ts: iso(NOW - 3600_000), seat: 'review', actual: 'qoder', kind: 'transient', err_tail: `upstream said HTTP 503 Service Unavailable ${secret}` },
    { ts: iso(NOW - 600_000), seat: 'workbuddy', kind: 'timeout', err_tail: 'agent-use: workbuddy failed (timeout)' },
    { ts: iso(NOW - 2 * 86_400_000), seat: 'codex', kind: 'auth', err_tail: '' },
    { ts: iso(NOW - 60_000), seat: 'doubao', kind: 'skipped_breaker' },
    // Another Mac's later results neither mark nor clear this Mac's seats.
    { ts: iso(NOW - 60_000), host: 'other-mac', actual: 'codex', kind: 'timeout' },
    { ts: iso(NOW - 60_000), host: 'other-mac', actual: 'qoder', kind: 'ok' },
  ]);
  const alive = (pid: number) => pid !== 103;
  const tasks = [{ status: 'running', seat: 'claude-opus' }, { status: 'idle', seat: 'codex' }, { status: 'running', seat: null }];
  const result = seatStatus({ seats, roles, now: NOW, mainBusy: 'claude-opus', tasks, aiwState: aiw.dir, host: 'mac', alive });
  assert.deepEqual(result, { dispatches: [], dispatchToday: [], dispatch: { off: false, until: null }, seats: [
    { name: 'claude-opus', history: '000000000001', state: 'working', working: 2, error: null, errorAt: null, until: null, disabled: false, switchable: false },
    // An auth failure two days ago no longer counts; the run in flight does.
    { name: 'codex', history: '000000000001', state: 'working', working: 1, error: null, errorAt: null, until: null, disabled: false, switchable: false },
    { name: 'workbuddy', history: '000000000x01', state: 'working', working: 1, error: '超时', errorAt: NOW - 600_000, until: null, disabled: false, switchable: false },
    { name: 'doubao', history: '000000000000', state: 'paused', working: 0, error: null, errorAt: null, until: NOW + 3_600_000, disabled: false, switchable: false },
    { name: 'qoder', history: '000000000000', state: 'error', working: 0, error: '503', errorAt: NOW - 3_600_000, until: null, disabled: false, switchable: false },
  ] });
  assert.doesNotMatch(JSON.stringify(result), new RegExp(`${secret}|private|workdir|prompt`));

  // aiw off pauses every seat heya dispatches to, until the switch's end; a later success clears a failure.
  aiw.write('dispatch.json', { off: true, until: (NOW + 600_000) / 1000 });
  aiw.ledger([{ ts: iso(NOW - 3600_000), actual: 'qoder', kind: 'quota' }, { ts: iso(NOW - 60_000), actual: 'qoder', kind: 'ok' }]);
  const off = seatStatus({ seats, roles, now: NOW, tasks: [], aiwState: aiw.dir, host: 'mac', alive: () => false });
  assert.deepEqual(off.dispatch, { off: true, until: NOW + 600_000 });
  assert.deepEqual(off.seats.map(seat => [seat.name, seat.state, seat.until, seat.error]), [
    ['claude-opus', 'idle', null, null], ['codex', 'paused', NOW + 600_000, null], ['workbuddy', 'paused', NOW + 600_000, null],
    ['doubao', 'paused', NOW + 3_600_000, null], ['qoder', 'paused', NOW + 600_000, null]]);
  // Expired, invalid or "forever" switches, as aiw's own dispatch.py reads them.
  aiw.write('dispatch.json', { off: true, until: (NOW - 1) / 1000 });
  assert.equal(seatStatus({ seats, roles, now: NOW, tasks: [], aiwState: aiw.dir }).dispatch.off, false);
  aiw.write('dispatch.json', { off: true, until: null });
  assert.deepEqual(seatStatus({ seats, roles, now: NOW, tasks: [], aiwState: aiw.dir }).dispatch, { off: true, until: null });
  writeFileSync(join(aiw.dir, 'dispatch.json'), 'not json');
  assert.equal(seatStatus({ seats, roles, now: NOW, tasks: [], aiwState: aiw.dir }).dispatch.off, false);

  // Without aiw's directory (or with a missing one) only heya's own sessions count.
  for (const dir of [undefined, join(aiw.dir, 'missing')])
    assert.deepEqual(seatStatus({ seats, roles, now: NOW, tasks, aiwState: dir }).seats.map(seat => [seat.state, seat.working]),
      [['working', 1], ['idle', 0], ['idle', 0], ['idle', 0], ['idle', 0]]);
  assert.equal(errorLabel('transient', 'status: 429 too many requests'), '429');
  assert.equal(errorLabel('other', 'pid 503 exited'), '出错');
  assert.equal(errorLabel('unavailable', undefined), '连不上');
});

test('seat status: the signed route, the main session only while its turn runs, and config validation', async t => {
  const home = mkdtempSync(join(tmpdir(), 'heya-app-home-')), previous = process.env.HEYA_HOME;
  process.env.HEYA_HOME = home;
  const store = new Store(join(home, 'heya.db')), aiw = aiwState(t);
  aiw.write('breaker.json', { workbuddy: { until: (NOW + 60_000) / 1000 } });
  let phase: 'working' | 'done' = 'working';
  const options: AppChannelOptions = { store, config: { port: 0 }, now: () => NOW, seats, seatRoles: roles, mainSeat: 'claude-opus', aiwState: aiw.dir,
    progress: { current: () => ({ batchId: 'b', outlet: 'app', startedAt: NOW, phase, relays: { first: [], total: 0 } }), subscribe: () => () => {} },
    taskData: () => taskData(store.agentTasksSince(0)) };
  const channel = new AppChannel(options);
  const key = deviceKey(), device = 'h'.repeat(22);
  store.createAppPairing(appCodeHash('code'), NOW + 1000, NOW);
  store.claimAppPairing(appCodeHash('code'), { id: device, name: 'phone', publicKey: key.publicKey, fingerprint: fingerprint(key.publicKey) }, NOW);
  store.setAppDeviceStatus(device, 'active');
  const internals = channel as unknown as { verifier: RequestVerifier; handle: AppHandler };
  internals.verifier = new RequestVerifier({ now: () => NOW, startedAt: 0 });
  t.after(() => { channel.stop(); store.close(); rmSync(home, { recursive: true, force: true });
    if (previous === undefined) delete process.env.HEYA_HOME; else process.env.HEYA_HOME = previous; });
  const call = async (path: string, signed = true) => {
    let result!: { status: number; body: any };
    const response = { json: (status: number, body: unknown) => { result = { status, body }; },
      error: (status: number, error: string) => { result = { status, body: { error } }; } } as AppResponse;
    await internals.handle({ via: 'proxy', method: 'GET', path, pathname: path.split('?')[0]!, query: new URLSearchParams(), body: Buffer.alloc(0),
      headers: signed ? signedHeaders(key, 'GET', path, { device, timestamp: NOW, body: '' }) : {} }, response, new AbortController().signal);
    return result;
  };
  store.createAgentSession({ logical: 'main', kind: 'codex', seat: 'codex', cwd: home, agentName: 'main', tokenHash: 'a'.repeat(64) }, NOW);
  const busy = await call('/api/seats/status');
  assert.equal(busy.status, 200);
  // No quota configured.
  assert.deepEqual(busy.body.quota, []);
  assert.deepEqual(busy.body.seats.map((seat: { name: string; state: string }) => [seat.name, seat.state]),
    [['claude-opus', 'idle'], ['codex', 'working'], ['workbuddy', 'paused'], ['doubao', 'idle'], ['qoder', 'idle']]);
  phase = 'done';
  assert.equal((await call('/api/seats/status')).body.seats[1].state, 'idle');
  // The short name for the App's cards and avatars; null where the label is short already.
  assert.deepEqual((await call('/api/seats')).body.seats.slice(0, 2).map((seat: { label: string; short?: string }) => [seat.label, seat.short]),
    [['Opus 5.5', 'Opus'], ['Codex', undefined]]);
  assert.equal((await call('/api/seats/status', false)).status, 401);
  assert.equal((await call('/api/seats/status?x=1')).status, 400);
  const bare = new AppChannel({ ...options, seats: undefined }) as unknown as { seatStatusJson(): unknown };
  assert.deepEqual(bare.seatStatusJson(), { seats: [], dispatches: [], dispatchToday: [], dispatch: { off: false, until: null }, quota: [] });

  const configHome = mkdtempSync(join(tmpdir(), 'heya-app-home-config-'));
  t.after(() => rmSync(configHome, { recursive: true, force: true }));
  const config = (app: unknown, more: Record<string, unknown> = {}) => {
    writeFileSync(join(configHome, 'config.json'), JSON.stringify({ model: { provider: 'faux', responses: ['hello'] },
      discord: { transport: 'file', ownerUserId: 'owner', inbox: '/tmp/in', outbox: '/tmp/out' },
      agent: { kind: 'claude', runtime: 'hc', herdrSession: 'heya' }, app, ...more }));
    return readConfig(configHome);
  };
  const seat = (short?: unknown) => ({ agent: { seat: 'codex', runtime: 'hc', herdrSession: 'heya' }, seats: { codex: { adapter: 'codex', label: 'Codex · gpt-6.1-sol', short, private: true, cost: 'paid' } } });
  assert.equal(config({ port: 8790 }, seat('Codex')).seats?.codex?.short, 'Codex');
  assert.equal(config({ port: 8790 }, seat()).seats?.codex?.short, undefined);
  for (const short of ['', '  ', 'x'.repeat(13), 'a\nb', 3]) assert.throws(() => config({ port: 8790 }, seat(short)), /seats\.short/);
  assert.equal(config({ port: 8790, aiwState: '/state/aiw' }).app?.aiwState, '/state/aiw');
  assert.equal(config({ port: 8790 }).app?.aiwState, undefined);
  for (const aiwState of ['relative/state', 7, '/a\0b']) assert.throws(() => config({ port: 8790, aiwState }), /app\.aiwState/);
});

test('home data: task steps in the list, the asking task on pending items, and the checked changes after a report', t => {
  const home = mkdtempSync(join(tmpdir(), 'heya-app-home-data-')), previous = process.env.HEYA_HOME;
  process.env.HEYA_HOME = home;
  const store = new Store(join(home, 'heya.db'));
  t.after(() => { store.close(); rmSync(home, { recursive: true, force: true });
    if (previous === undefined) delete process.env.HEYA_HOME; else process.env.HEYA_HOME = previous; });
  store.setEventOutlets({ ownerUserId: 'owner' });
  const create = (title: string) => store.createAgentTask({ title, cwd: join(home, 'repo'), kind: 'claude', model: null, effort: null, outlet: 'app' },
    id => taskPrompt(id, '说明'), NOW);
  const running = create('在跑'), stopped = create('停了');
  store.setAgentTaskStatus(stopped.id, 'stopped', NOW);
  const steps: string[] = [];
  const step = (logical: string) => { steps.push(logical); return { summary: '运行 npm test', at: NOW }; };
  assert.deepEqual(taskData(store.agentTasksSince(0), step).map(task => [task.id, task.dir, task.step]),
    [[running.id, 'repo', { summary: '运行 npm test', at: NOW }], [stopped.id, 'repo', null]]);
  assert.deepEqual(steps, [`task:${running.id}`]);
  assert.equal('step' in taskData(store.agentTasksSince(0))[0]!, false, 'the step is only there when asked for');
  // When the turn began, for a running task only.
  const turns: string[] = [];
  const turnAt = (logical: string) => { turns.push(logical); return NOW - 60_000; };
  assert.deepEqual(taskData(store.agentTasksSince(0), step, turnAt).map(task => [task.id, task.turnAt]), [[running.id, NOW - 60_000], [stopped.id, null]]);
  assert.deepEqual(turns, [`task:${running.id}`]);
  assert.equal('turnAt' in taskData(store.agentTasksSince(0), step)[0]!, false, 'only when asked for');

  // An approval from the task's session and a question from the task carry its number; heya's own do not.
  const session = store.createAgentSession({ logical: `task:${running.id}`, kind: 'claude', agentName: 'task', cwd: home, tokenHash: 'b'.repeat(64) }, NOW);
  store.createApproval(`agent:${session.id}:call`, 'Bash', {}, 'owner', 60_000, NOW - 3);
  store.createAgentQuestion({ callId: 'tq', logical: `task:${running.id}`, destination: 'owner', kind: 'ask',
    questions: [{ question: '用哪个方案？', options: [{ label: 'A' }, { label: 'B' }], multiSelect: false }] }, 60_000, NOW - 2);
  store.createAgentQuestion({ callId: 'mq', logical: 'main', destination: 'owner', kind: 'ask',
    questions: [{ question: '要不要？', options: [{ label: '要' }], multiSelect: false }] }, 60_000, NOW - 1);
  assert.deepEqual(store.appPending(NOW).map(item => [item.target, item.task]),
    [['question', undefined], ['approval', running.id], ['question', running.id]]);

  // The changes heya checked come after the report's end, outside its text.
  const changes = 'heya 核对的改动（repo，从任务开始到现在；同期别的会话或老板在这个仓库里的改动也会算进来）：2 个文件，+3 −1\n- a.ts +2 −1\n- b.ts +1 −0';
  store.reportAgentTask('r1', [], running.id, taskReportText(running, 'report', '做完了，测试都过了。', [], undefined, changes), 'answered', NOW + 1);
  store.reportAgentTask('r2', [], running.id, taskReportText(running, 'report', '再看了一遍'), 'answered', NOW + 2);
  const detail = taskDetail(store, running.id) as { timeline: { kind: string; text: string; changes?: string }[] };
  const reports = detail.timeline.filter(entry => entry.kind === 'report');
  // Each report carries the ref a reply to it names.
  assert.deepEqual(reports, [{ kind: 'report', ref: 'report:task-report:82f3e9c695dc6b8d1b11818d5701919e', at: NOW + 1, text: '做完了，测试都过了。', changes },
    { kind: 'report', ref: 'report:task-report:db77fd01af957221a4989b64b3770a83', at: NOW + 2, text: '再看了一遍' }]);
});

test('approval cards in the App: no command , plain lines for what a step deletes and sends and for other tools, never JSON', t => {
  const secret = 'sk-ant-api03-' + 'q'.repeat(40);
  const bash = approvalCard('Bash', { description: '推送分支', command: `\n  git push origin ios-home --token ${secret}\n` });
  assert.equal('command' in bash, false);
  assert.equal(bash.detail, '', 'nothing else to say');
  const rm = approvalCard('Bash', { command: 'rm -rf /tmp/heya-old' }, undefined, { deletionHit: true });
  assert.equal(rm.detail, '要删除（删了找不回来）：\n- /tmp/heya-old');
  assert.equal(approvalCard('Bash', { command: `message-use send --to Bob --text "到了 ${secret}" --yes` }).detail, '发给：Bob\n内容：到了 ***', 'redacted');
  assert.equal(approvalCard('Write', { file_path: '/repo/a.ts', content: 'a\nb\n' }).detail, '写入 /repo/a.ts（共 2 行）');
  assert.equal(approvalCard('MultiEdit', { file_path: '/repo/a.ts', edits: [{ old_string: 'a', new_string: 'b' }] }).detail, '修改 /repo/a.ts（1 处）');
  const tool = approvalCard('mcp__chrome_use__navigate', { url: 'https://example.com/a', options: { wait: true }, ...Object.fromEntries(Array.from({ length: 6 }, (_, i) => [`k${i}`, `v${i}`])) });
  assert.deepEqual(tool.detail.split('\n'), ['url：https://example.com/a', 'options：{"wait":true}', 'k0：v0', 'k1：v1', 'k2：v2', 'k3：v3', '…另有 2 项']);

  // The store passes them on to the App; a light-mode call with no laid-out preview gets its command and one line per other argument.
  const home = mkdtempSync(join(tmpdir(), 'heya-app-approval-')), previous = process.env.HEYA_HOME;
  process.env.HEYA_HOME = home;
  const store = new Store(join(home, 'heya.db'));
  t.after(() => { store.close(); rmSync(home, { recursive: true, force: true });
    if (previous === undefined) delete process.env.HEYA_HOME; else process.env.HEYA_HOME = previous; });
  store.setEventOutlets({ ownerUserId: 'owner' });
  store.createApproval('c1', 'Bash', { command: 'git push' }, 'owner', 60_000, NOW, () => '允许吗？', { summary: '推送', preview: bash.preview, detail: bash.detail });
  store.createApproval('c2', 'send_mail', { to: 'a@example.com', body: `你好\n  ${secret}` }, 'owner', 60_000, NOW + 1);
  const cards = store.appPending(NOW + 2).map(item => item.approval as Record<string, unknown>);
  assert.equal(cards[0]!.command, undefined);
  assert.equal(cards[0]!.detail, '');
  assert.equal(cards[1]!.detail, 'to：a@example.com\nbody：你好 ***');
  assert.equal(cards[1]!.command, undefined);
  store.createApproval('c3', 'Bash', { command: ' git reset --hard\n' }, 'owner', 60_000, NOW + 2);
  const light = store.appPending(NOW + 3).map(item => item.approval as Record<string, unknown>)[2]!;
  assert.deepEqual([light.command, 'detail' in light], ['git reset --hard', false]);
  assert.ok(!JSON.stringify(cards).includes(secret));
});
