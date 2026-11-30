import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { enqueueLocalAlert } from '../src/store/local-alerts.ts';
import { taskData } from '../src/agent/tasks.ts';
import { AppChannel } from '../src/channels/app/index.ts';
import { readConfig } from '../src/config/index.ts';
import { Store } from '../src/store/index.ts';
import { rememberSecret } from '../src/security/redact.ts';
import { alertViews } from '../src/agent/claude-auth.ts';
import { writeStop } from '../src/agent/task-stop.ts';
import { pendingItems } from '../src/channels/app/message-routes.ts';
import { eventJson } from '../src/channels/app/event-json.ts';

const SECRET = 'fake-notify-secret-a61b', RECIPIENT = 'fake-private-recipient-a61b';
async function setup(t: TestContext, alerts: () => unknown[] = () => []) {
  const home = mkdtempSync(join(tmpdir(), 'heya-notify-'));
  const store = new Store(join(home, 'heya.db'));
  store.setEventOutlets({ ownerUserId: 'owner' });
  const requests: Record<string, any>[] = [], logs: string[] = [];
  let taskReads = 0;
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    assert.equal(req.method, 'POST'); assert.equal(req.url, '/api/events');
    requests.push(JSON.parse(body));
    res.writeHead(200).end();
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  const url = `http://127.0.0.1:${address.port}/api/events`;
  rememberSecret(SECRET);
  const channel = new AppChannel({ store, config: { port: 0, notify: { url, recipients: [RECIPIENT], source: 'heya' } }, alerts,
    startedAt: Date.now() - 120_000, statusMs: 60_000, taskData: () => { taskReads++; return taskData(store.agentTasksListed(0)); }, log: line => logs.push(line) });
  const port = await channel.start();
  t.after(async () => {
    await channel.close();
    server.closeAllConnections();
    if (server.listening) await new Promise<void>(resolve => server.close(() => resolve()));
    store.close(); rmSync(home, { recursive: true, force: true });
    assert.ok(!logs.join('\n').includes(SECRET)); assert.ok(!logs.join('\n').includes(RECIPIENT));
  });
  return { store, requests, logs, channel, port, home, taskReads: () => taskReads,
    approval: (outlet = 'app') => store.createApproval(randomBytes(8).toString('hex'), 'Bash', { command: `echo ${SECRET} ${'字'.repeat(150)}` }, outlet, 60_000, Date.now(), undefined, { summary: "执行：命令说明", label: "递归删除" }),
    question: (kind: 'ask' | 'plan' = 'ask', outlet = 'app') => store.createAgentQuestion({ callId: randomBytes(8).toString('hex'), logical: 'main', destination: outlet, kind,
      questions: [0, 1, 2].map(index => ({ question: `${index} ${SECRET} ${'问'.repeat(150)}`, options: [], multiSelect: false })) }, 60_000),
  };
}

test('notify: config validates loopback, optional section, source and private errors', async t => {
  const f = await setup(t);
  const base = { agent: { kind: 'claude', runtime: 'hc' }, model: { provider: 'faux', responses: [] }, discord: { transport: 'file', ownerUserId: 'owner', inbox: join(f.home, 'in'), outbox: join(f.home, 'out') } };
  const load = (notify: unknown) => { writeFileSync(join(f.home, 'config.json'), JSON.stringify({ ...base, app: { port: 8787, notify } })); return readConfig(f.home).app; };
  assert.deepEqual(load(undefined), { port: 8787 });
  for (const url of ['http://127.0.0.1:8610/api/events', 'http://[::1]:8610/api/events']) for (const source of ['heya', 'knowledge']) {
    assert.deepEqual(load({ url, source, recipients: [RECIPIENT, RECIPIENT + "-phone2"] })?.notify, { url, source, recipients: [RECIPIENT, RECIPIENT + "-phone2"] });
  }
  for (const notify of [null, [], SECRET, { url: SECRET, source: 'knowledge', recipients: [RECIPIENT, RECIPIENT + "-phone2"] },
    ...['https://127.0.0.1/api/events', 'http://localhost/api/events', 'http://127.1/api/events', 'http://127.0.0.2/api/events', 'http://[::2]/api/events',
      `http://${RECIPIENT}@127.0.0.1/`, `http://127.0.0.1/?${SECRET}`, 'http://127.0.0.1/#x'].map(url => ({ url, source: 'knowledge', recipients: [RECIPIENT, RECIPIENT + "-phone2"] })),
    ...[{ recipients: [] }, { recipients: [RECIPIENT, RECIPIENT] }, { recipients: Array(6).fill(RECIPIENT) }, { recipient: RECIPIENT }, { recipients: [''] }, { recipients: [1] }, { source: SECRET }, { extra: SECRET }].map(extra => ({ url: 'http://127.0.0.1/api/events', source: 'knowledge', recipients: [RECIPIENT, RECIPIENT + "-phone2"], ...extra }))]) {
    assert.throws(() => load(notify), (error: Error) => !String(error).includes(SECRET) && !String(error).includes(RECIPIENT));
  }
});


test('notify: task attention, reports, local alerts and Claude outages stay in Heya', async t => {
  let alerts: unknown[] = [];
  const f = await setup(t, () => alerts);
  f.approval(); f.question(); f.question('plan');
  const task = f.store.createAgentTask({ title: SECRET, cwd: f.home, kind: 'claude', model: null, effort: null, outlet: 'app' }, () => 'task prompt');
  f.store.setAgentTaskStatus(task.id, 'idle');
  assert.equal(f.store.reportAgentTask('owner-decision', [`task:${task.id}:1`], task.id, '要你定：要继续吗？', 'answered', Date.now(), 'report'), true);
  assert.equal((f.channel.tasksJson().tasks[0] as { column: string }).column, 'you');
  enqueueLocalAlert(f.store, { key: 'owner-check', title: '需要检查', body: '请检查任务', outlet: 'app', task: task.id });
  f.store.enqueueNotice('agent-notice:claude-down:1', { to: 'app', content: 'Claude 登录失效', replyTo: 'owner', chunk: 0, chunks: 1 }, Date.now());
  alerts = alertViews({ kind: 'auth', since: Date.now(), detail: '', updatedAt: Date.now() }, undefined, Date.now());
  assert.equal((alerts[0] as { key: string }).key, 'claude-auth');
  assert.ok(f.store.eventsAfter(0, 100).map(eventJson).some(e => e.category === 'alert' && e.alertKind === 'local' && e.task === task.id));
  assert.ok(f.store.eventsAfter(0, 100).map(eventJson).some(e => e.alertKind === 'claude'));
  // An old deployment scanned these paths every two seconds even with no phone connected.
  await delay(2200);
  assert.deepEqual(f.requests, []);
  assert.equal(f.taskReads(), 1, "without an App stream there is no periodic task scan");
});

test('Mac outage grouping marks the shared Claude task and only its generated question', async t => {
  const f = await setup(t);
  const now = Date.now();
  f.store.setClaudeAlert('auth', '登录失效', now);
  const task = f.store.createAgentTask({ title: '测试任务', cwd: f.home, kind: 'claude', model: null, effort: null, outlet: 'app' }, () => 'task prompt', now);
  f.store.reportAgentTask('outage-report', [`task:${task.id}:1`], task.id, '登录失效', 'uncertain', now + 1, 'error');
  f.store.setAgentTaskStatus(task.id, 'idle', now + 1);
  const makeCard = () => f.store.createAgentQuestion({
    callId: randomBytes(8).toString('hex'), logical: `task:${task.id}`, destination: 'app', kind: 'ask',
    questions: [{ question: '是否继续？', options: [], multiSelect: false }],
  }, 60_000);
  makeCard(); makeCard();
  const [generated, unrelated] = f.store.appPending(Date.now());
  assert.ok(generated && unrelated);
  const stop = {
    id: 'test-stop', task: task.id, seat: task.seat, fault: { kind: 'auth', source: 'claude' } as const,
    requestIds: [], acted: false, calls: [], unsure: [], detail: '', preview: '', destination: 'app', at: now + 1, question: generated.id,
  };
  writeStop(f.store, stop);
  const grouped = () => (f.channel.tasksJson().tasks[0] as { activity: { claudeAlert?: boolean } }).activity.claudeAlert;
  assert.equal(grouped(), true);
  assert.deepEqual(pendingItems(f.channel).filter(item => item.claudeAlert).map(item => item.id), [generated.id]);
  writeStop(f.store, { ...stop, fault: { kind: 'auth', source: 'api' } });
  assert.equal(grouped(), undefined);
  assert.deepEqual(pendingItems(f.channel).filter(item => item.claudeAlert), []);
});
