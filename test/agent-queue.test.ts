import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AgentRouter } from '../src/agent/router.ts';
import { taskPrompt } from '../src/agent/tasks.ts';
import { generateAgentToken, hashAgentToken } from '../src/agent/token.ts';
import { acceptMessage } from '../src/channels/guard.ts';
import type { InboundMessage } from '../src/channels/types.ts';
import { Store, taskLogical } from '../src/store/index.ts';

// The queue after ■ (docs/design.md「#11 实现方案」): a router whose sessions are
// always ready, herdr recording prompts and keys, and turns ended by hand.
const OWNER = 'owner';
const dm = (id: string, content: string): InboundMessage =>
  ({ id, requestId: `discord:${id}`, authorId: OWNER, dm: true, content });

function fixture(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'heya-queue-'));
  const store = new Store(join(home, 'heya.db')), now = 1_000_000;
  store.setEventOutlets({ ownerUserId: OWNER });
  const prompts: string[] = [], keys: string[] = [];
  const router = new AgentRouter({ home, store, ownerUserId: OWNER, now: () => now, log: () => {},
    herdr: { async prompt(name, text) { prompts.push(`${name}: ${text}`); }, async getAgent() { return { pane_id: 'p', agent_status: 'working' }; },
      async sendKeys(name, sent) { keys.push(`${name}:${sent.join(',')}`); } },
    sessions: {
      async ensure(logical = 'main') {
        let session = store.currentAgentSession(logical);
        if (!session) {
          session = store.createAgentSession({ logical, kind: 'claude', agentName: `agent-${logical.replace(':', '-')}`, cwd: home, tokenHash: hashAgentToken(generateAgentToken()) }, now);
          store.setAgentSessionStatus(session.id, 'active', now);
          session = store.currentAgentSession(logical)!;
        }
        return { state: 'ready', session, agentName: session.agentName };
      },
      async end(session) { store.setAgentSessionStatus(session.id, 'ended', now); },
    } });
  t.after(() => { store.close(); rmSync(home, { recursive: true, force: true }); });
  const core = { async submit() { assert.fail('owner messages go to the main session'); } };
  const accept = (message: InboundMessage) => acceptMessage(message, OWNER, store, core, () => {}, [], undefined, router);
  // The turn in flight ends as a normal Stop would leave it.
  const finish = (logical: string) => store.db.prepare("UPDATE agent_requests SET status='answered' WHERE logical=? AND status IN ('sending','sent')").run(logical);
  const status = (requestId: string) => store.agentRequest(requestId)?.status;
  return { home, store, router, prompts, keys, accept, finish, status, now };
}

test('queue: a withdrawn message never goes in; the next turn takes only what is left', async t => {
  const f = fixture(t);
  await f.accept(dm('m1', '整理文件'));
  await f.router.pump();
  await f.accept(dm('m2', '顺便看下日志'));
  await f.accept(dm('m3', '再跑一次测试'));
  await f.router.pump();
  assert.deepEqual([f.status('discord:m2'), f.status('discord:m3')], ['queued', 'queued'], 'they wait behind the turn');
  assert.equal(f.store.withdrawAgentRequest('discord:m2', f.now), 'withdrawn');
  assert.equal(f.store.withdrawAgentRequest('discord:m2', f.now), 'withdrawn', 'a retry gets the same answer');
  f.finish('main');
  await f.router.pump();
  assert.equal(f.prompts.length, 2);
  assert.match(f.prompts[1]!, /再跑一次测试/);
  assert.doesNotMatch(f.prompts[1]!, /顺便看下日志/);
  assert.equal(f.status('discord:m2'), 'withdrawn');
  assert.equal(f.store.withdrawAgentRequest('discord:m3', f.now), 'sent', 'what went in stays');
});

test('queue: /stop holds the owner\'s queue; task reports go on; the owner writing again sends it all in order', async t => {
  const f = fixture(t);
  await f.accept(dm('m1', '整理文件'));
  await f.router.pump();
  await f.accept(dm('m2', '先别动'));
  await f.accept(dm('s1', '/stop'));
  await f.router.pump();
  assert.deepEqual(f.keys, ['agent-main:esc']);
  assert.equal(f.status('discord:m1'), 'uncertain');
  assert.equal(f.store.agentQueueHeld('main'), true);
  assert.equal(f.status('discord:m2'), 'queued', 'held, not sent');
  assert.equal(f.prompts.length, 1);
  // A task's report is only recorded: it never goes in, and does not release the hold.
  f.store.enqueueAgentRequest({ requestId: 'task-report:x', logical: 'main', destination: OWNER, replyTo: 'task:1', content: '[heya 任务 #1 回报] 好了',
    provenance: { kind: 'task', task: 1, event: 'report' } }, f.now);
  await f.router.pump();
  assert.equal(f.prompts.length, 1);
  assert.equal(f.status('task-report:x'), 'answered');
  await f.accept(dm('m3', '好了接着做'));
  assert.equal(f.store.agentQueueHeld('main'), false);
  await f.router.pump();
  assert.equal(f.prompts.length, 2);
  assert.ok(f.prompts[1]!.indexOf('先别动') >= 0 && f.prompts[1]!.indexOf('先别动') < f.prompts[1]!.indexOf('好了接着做'), f.prompts[1]);
});

test('queue: Send now interrupts the turn and the queue goes in on the same pass, without a hold', async t => {
  const f = fixture(t);
  await f.accept(dm('m1', '整理文件'));
  await f.router.pump();
  await f.accept(dm('m2', '改成先看日志'));
  assert.deepEqual(await f.router.queueNow('discord:m2'), { logical: 'main' });
  await f.router.pump();
  assert.deepEqual(f.keys, ['agent-main:esc']);
  assert.equal(f.status('discord:m1'), 'uncertain');
  assert.equal(f.status('discord:m2'), 'sending');
  assert.equal(f.store.agentQueueHeld('main'), false);
  assert.equal(await f.router.queueNow('discord:m2'), undefined, 'already in');
  assert.equal(await f.router.queueNow('discord:nope'), undefined);
});

test('queue: a task\'s ■ keeps it open and idle; heya\'s follow-up waits; the owner\'s words release it; close clears the hold', async t => {
  const f = fixture(t);
  const task = f.store.createAgentTask({ title: '任务', cwd: f.home, kind: 'claude', model: null, effort: null, outlet: OWNER }, id => taskPrompt(id, '整理文件'), f.now);
  const logical = taskLogical(task.id);
  await f.router.pump();
  assert.equal(f.store.inFlightAgentRequests(logical).length, 1);
  assert.deepEqual(await f.router.taskAction(task.id, 'interrupt'), { status: 'idle' });
  assert.deepEqual(f.keys, [`agent-task-${task.id}:esc`]);
  assert.equal(f.store.agentQueueHeld(logical), true);
  assert.equal(f.store.agentTask(task.id)!.status, 'idle');
  assert.ok(f.store.currentAgentSession(logical), 'the session stays');
  assert.equal(f.store.db.prepare('SELECT COUNT(*) AS n FROM outbox').get()!.n, 0, 'no notice: the App shows the result');
  // heya's follow-up waits behind the hold, the task still idle.
  assert.equal(f.store.sendAgentTask(task.id, '补充：先看日志', f.now), true);
  assert.equal(f.store.agentTask(task.id)!.status, 'idle');
  await f.router.pump();
  assert.equal(f.prompts.length, 1);
  // The owner's words release it: both go in, in order.
  assert.equal(f.store.sendAgentTask(task.id, '接着做', f.now, { requestId: 'app:c1', text: '接着做' }), true);
  assert.equal(f.store.agentQueueHeld(logical), false);
  assert.equal(f.store.agentTask(task.id)!.status, 'running');
  await f.router.pump();
  assert.equal(f.prompts.length, 2);
  assert.ok(f.prompts[1]!.indexOf('先看日志') < f.prompts[1]!.indexOf('接着做'), f.prompts[1]);
  // ■ again, then the owner takes their waiting words back: the task waits idle.
  assert.deepEqual(await f.router.taskAction(task.id, 'interrupt'), { status: 'idle' });
  assert.equal(f.store.sendAgentTask(task.id, '再来', f.now, { requestId: 'app:c2', text: '再来' }), true);
  assert.equal(f.store.agentTask(task.id)!.status, 'running');
  assert.equal(f.store.withdrawAgentRequest('app:c2', f.now), 'withdrawn');
  assert.equal(f.store.agentTask(task.id)!.status, 'idle');
  // Close ends the hold with the task.
  await f.router.taskAction(task.id, 'interrupt');
  assert.equal(f.store.agentQueueHeld(logical), true);
  assert.deepEqual(await f.router.taskAction(task.id, 'close'), { status: 'closed' });
  assert.equal(f.store.agentQueueHeld(logical), false);
});
