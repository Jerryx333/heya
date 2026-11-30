import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import type { ComputerRow } from '../src/computers/directory.ts';
import type { ComputerStatus } from '../src/computers/types.ts';
import { Store } from '../src/store/index.ts';
import { triageCursor } from '../src/store/triage.ts';
import { DutyPeer, HANDOVER } from '../src/triage/duty-peer.ts';
import { dutyMonitor, requestDutyChange } from '../src/triage/duty-watch.ts';
import { GitHubSource } from '../src/triage/github.ts';
import { validateTriage } from '../src/triage/config.ts';
import { TriageWatcher } from '../src/triage/watch.ts';
import type { RawEvent } from '../src/triage/types.ts';

const START = Date.UTC(2026, 10, 23);
function raw(n: number): RawEvent {
  return { source: 'github', kind: 'issue', key: `issue:owner/r${n}#${n}`, repo: `Owner/r${n}`,
    url: `https://github.com/Owner/r${n}/issues/${n}`, title: `Issue ${n}`, body: 'private body', author: 'someone',
    authorIsBot: false, repoPrivate: true, repoFork: false, repoOwner: 'Owner', occurredAt: START + 60_000 };
}

function pair(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'heya-triage-duty-'));
  const stores = [new Store(join(home, 'a.db')), new Store(join(home, 'b.db'))];
  for (const store of stores) store.setEventOutlets({ ownerUserId: 'owner' });
  t.after(() => { for (const s of stores) s.close(); rmSync(home, { recursive: true, force: true }); });
  let at = START, online = true;
  const now = () => at;
  // Each says in its status that it keeps a duty: only such computers are mirrored to.
  const rows: ComputerRow[] = ['A', 'B'].map(name => ({ id: name, name, mode: 'peer', lastOk: at,
    reading: { status: { triageDuty: { computer: 'A', epoch: 0, at: 0 } } as ComputerStatus, receivedAt: at } }));
  const peers: DutyPeer[] = [];
  for (const [i, id] of ['A', 'B'].entries()) peers.push(new DutyPeer(stores[i], {
    self: id, name: id, list: () => [rows[1 - i]],
    post: async (_to, path, body) => {
      if (!online) throw new Error('offline');
      const target = peers[1 - i];
      if (path !== HANDOVER) return target.mirror(id, body);
      const reply = await target.handover(id, body);
      peers[i].learn(target.status()); // Simulate status beating the handover response.
      return reply;
    },
  }, 'A', now));
  return { stores, peers, rows, now, advance: (ms: number) => { at += ms; }, online: (v: boolean) => { online = v; } };
}

test('only duty polls; online handover keeps five dedup keys and resumes from the transferred cursor', async t => {
  const f = pair(t);
  const [a, b] = f.peers, [as, bs] = f.stores;
  const inputs = [1, 2, 3, 4, 5].map(raw);
  const requests: string[][] = [[], []], starts = [0, 0];
  const { policy } = validateTriage({ enabled: true, github: { owner: 'Owner' }, limits: { tasksPerHour: 20 } })!;
  const watchers = f.peers.map((peer, i) => new TriageWatcher({
    store: f.stores[i], role: peer.role, sync: () => peer.sync(), policy, now: f.now, log: () => {}, paused: () => false,
    source: new GitHubSource({ owner: 'Owner', now: f.now, ciActiveDays: 7, gh: async ([, path]) => {
      requests[i].push(path);
      let data: unknown = { state: 'open' };
      if (path.startsWith('search/issues')) data = { total_count: inputs.length, items: inputs.map(e => ({
        title: e.title, repository_url: `https://api.github.com/repos/${e.repo}`, number: Number(e.key.split('#')[1]),
        user: { login: 'someone' }, created_at: new Date(e.occurredAt).toISOString(),
      })) };
      else if (path.startsWith('user/repos')) data = [];
      else if (path.split('/').length === 3) data = { owner: { login: 'Owner', type: 'User' }, private: true, fork: false, archived: false };
      return { status: 200, stdout: JSON.stringify(data), headers: {} };
    } }),
    classify: async () => ({ ok: true, category: 'fix', confidence: 1, ms: 0 }),
    startTask: payload => {
      assert.equal('machine' in payload || 'place' in payload, false);
      return { write: () => ({ id: ++starts[i] }), afterCommit: () => {} };
    },
    sendToTask: () => false, draft: async () => undefined, cwd: async () => homePath,
    gh: async () => { throw new Error('unexpected write'); }, outlet: 'app', timezone: 'UTC',
    cardTtlMs: 60_000, timeoutMs: 1000, pollSeconds: 60, ciPollSeconds: 180,
  }));
  const homePath = tmpdir();
  await watchers[0].tick();
  f.advance(600_000);
  await watchers[1].tick();
  assert.deepEqual(requests[1], []);
  await watchers[0].tick();
  await watchers[0].tick();
  assert.deepEqual(starts, [5, 0]);
  const cursor = triageCursor(as, 'search', 0).since;
  assert.equal((await b.change('B', 0)).ok, true);
  assert.equal(triageCursor(bs, 'search', 0).since, cursor);
  assert.equal(a.role.shouldPoll(f.now()), false);
  assert.equal(b.role.shouldPoll(f.now()), true);
  const oldCalls = requests[0].length;
  inputs.push({ ...raw(6), occurredAt: f.now() });
  await watchers[0].tick();
  await watchers[1].tick();
  await watchers[1].tick();
  assert.equal(requests[0].length, oldCalls);
  assert.match(decodeURIComponent(requests[1][0]), new RegExp(new Date(cursor - 600_000).toISOString().replaceAll('.', '\\.')));
  assert.deepEqual(starts, [5, 1]);
  assert.equal(bs.appPending(f.now()).length, 0);
  assert.equal(JSON.stringify(bs.triageRecent(10)).includes('private body'), false);
});

test('offline switch warns and former duty recovers an unmirrored key without redoing it', async t => {
  const f = pair(t);
  const [a, b] = f.peers, [as, bs] = f.stores;
  as.triageReceive([raw(1)], 'search', { since: f.now() }, f.now());
  as.triageAdvance(1, 'received', { state: 'done', outcome: { kind: 'ignored', reason: 'test' } }, f.now());
  await a.sync();
  f.online(false);
  f.advance(121 * 60_000);
  as.triageReceive([raw(2)], 'search', { since: f.now() }, f.now());
  as.triageAdvance(2, 'received', { state: 'done', outcome: { kind: 'ignored', reason: 'test' } }, f.now());
  await a.sync();
  bs.triageReceive([raw(2)], 'trial', { since: f.now() }, f.now());
  const result = await b.change('B', 0);
  assert.equal(result.ok, true);
  assert.match(result.message, /可能重复开单/);
  assert.ok(result.message.includes(new Date(START).toISOString()));
  f.online(true);
  a.learn(b.status());
  a.learn({ computer: 'A', epoch: 0, at: 0 });
  assert.equal(a.role.shouldPoll(f.now()), false);
  await a.sync();
  assert.deepEqual(bs.triageDue(f.now(), 20), []);
  assert.equal(triageCursor(bs, 'search', 0).since, START);
});

test('stale card is unique, voids on recovery and an owner click switches duty', async t => {
  const f = pair(t);
  const b = f.peers[1], store = f.stores[1];
  let searches = 0;
  const source = new GitHubSource({ owner: 'Owner', now: f.now, ciActiveDays: 7, gh: async ([, path]) => {
    assert.match(path, /^search\/issues\?/);
    searches++;
    return { status: 200, stdout: '{"total_count":7}', headers: {} };
  } });
  const tick = dutyMonitor(store, b, source, 120, 'app', f.now);
  await tick();
  f.advance(120 * 60_000);
  await tick();
  assert.equal(store.appPending(f.now()).length, 0);
  f.advance(10 * 60_000);
  await tick();
  assert.equal(store.appPending(f.now()).length, 1);
  const first = store.appPending(f.now())[0].id;
  assert.match(store.agentQuestion(first)!.questions[0].question, /积了 7 件/);
  await tick();
  assert.equal(searches, 1);
  f.rows[0].lastHeard = f.now();
  await tick();
  assert.equal(store.appPending(f.now()).length, 0);
  f.advance(130 * 60_000);
  f.online(false);
  await tick();
  const card = store.appPending(f.now())[0];
  assert.equal(store.questionAction(`q:${card.id}:0:0`, 'other', 'owner', f.now()), undefined);
  assert.equal(store.answerAppQuestion(card.id, 0, { selected: [0] }, f.now()), true);
  await tick();
  assert.equal(b.status()?.computer, 'B');
});

test('CLI request waits for the owner', async t => {
  const f = pair(t);
  const [a, b] = f.peers, [as, bs] = f.stores;
  const source = new GitHubSource({ owner: 'Owner', now: f.now, ciActiveDays: 7, gh: async () => { throw new Error('unexpected GitHub call'); } });
  const monitor = dutyMonitor(bs, b, source, 120, 'app', f.now);
  const id = requestDutyChange(bs, 'B', 'app', f.now());
  await monitor();
  assert.equal(b.status()?.computer, 'A');
  assert.equal(bs.decideApproval(id, 'approve', 'someone', 'owner', f.now()), false);
  assert.equal(bs.decideApproval(id, 'approve', 'owner', 'owner', f.now()), true);
  await monitor();
  assert.equal(a.status()?.computer, 'B');
  assert.equal(b.role.shouldPoll(f.now()), true);
  assert.equal((bs.readMetadata(`triage:duty-result:${id}`) as { ok: boolean }).ok, true);
});

test('startup waits for status and an online handover rewinds only for pending inbox rows', async t => {
  const f = pair(t);
  const [a, b] = f.peers, [as, bs] = f.stores;
  delete f.rows[1].lastOk;
  assert.equal(a.role.shouldPoll(f.now()), false);
  f.advance(59_999);
  assert.equal(a.role.shouldPoll(f.now()), false);
  f.advance(1);
  assert.equal(a.role.shouldPoll(f.now()), true);
  as.triageReceive([raw(1)], 'search', { since: f.now() + 120_000 }, f.now());
  assert.equal((await b.change('B', 0)).ok, true);
  assert.equal(triageCursor(bs, 'search', 0).since, raw(1).occurredAt);
  assert.deepEqual(bs.triageRecent(10), []);
});

test('t8: A → B → A handover advances A’s unprocessed row without a mirror', async t => {
  const f = pair(t);
  const [a, b] = f.peers, [as, bs] = f.stores;
  const event = raw(1);
  as.triageReceive([event], 'search', { since: f.now() }, f.now());
  assert.equal((await b.change('B', 0)).ok, true);
  bs.triageReceive([event], 'search', { since: f.now() }, f.now());
  const [row] = bs.triageRecent(1);
  bs.triageAdvance(row.id, 'received', { state: 'done', outcome: { kind: 'task', taskId: 5, role: 'fix' } }, f.now());
  assert.equal((await a.change('A', 1)).ok, true);
  const [returned] = as.triageRecent(1);
  t.diagnostic(`handover 后 state ${returned.state}，outcome ${returned.outcome?.kind}`);
  assert.equal(returned.state, 'done');
  assert.equal(returned.outcome?.kind, 'elsewhere');
});

test('the duty default may name this Mac by the name the others reach it back by (example-mac-a is not its host name)', t => {
  const home = mkdtempSync(join(tmpdir(), 'heya-triage-alias-'));
  const store = new Store(join(home, 'a.db'));
  t.after(() => { store.close(); rmSync(home, { recursive: true, force: true }); });
  const other: ComputerRow = { id: 'dev-B', name: 'example-userdeMacBook-Pro', mode: 'peer', lastOk: START };
  const link = (aliases?: string[]) => ({ self: 'dev-A', name: 'ExampleMacBook-Pro', aliases, list: () => [other], post: async () => ({ status: 200, body: {} }) });
  // Before the fix the back name resolved to nobody, so no computer polled at all.
  assert.equal(new DutyPeer(store, link(), 'example-mac-a', () => START).status(), undefined);
  const peer = new DutyPeer(store, link(['ExampleMacBook-Pro', 'example-mac-a']), 'example-mac-a', () => START);
  assert.equal(peer.status()?.computer, 'dev-A');
  assert.equal(peer.role.shouldPoll(START + 61_000), true);
  assert.equal(peer.resolve('example-userdeMacBook-Pro'), 'dev-B');
});

test('the duty computer mirrors only to computers whose status keeps a duty', async t => {
  const home = mkdtempSync(join(tmpdir(), 'heya-triage-mirror-'));
  const store = new Store(join(home, 'a.db'));
  t.after(() => { store.close(); rmSync(home, { recursive: true, force: true }); });
  const duty = { computer: 'dev-A', epoch: 0, at: 0 };
  const plain: ComputerRow = { id: 'dev-B', name: 'B', mode: 'peer', lastOk: START,
    reading: { status: { name: 'B' } as ComputerStatus, receivedAt: START } };
  const unread: ComputerRow = { id: 'dev-C', name: 'C', mode: 'peer', lastOk: START };
  const keeper: ComputerRow = { id: 'dev-D', name: 'D', mode: 'peer', lastOk: START,
    reading: { status: { name: 'D', triageDuty: duty } as ComputerStatus, receivedAt: START } };
  const posted: string[] = [];
  let at = START;
  const peer = new DutyPeer(store, { self: 'dev-A', name: 'A', list: () => [plain, unread, keeper],
    post: async (id, path) => { posted.push(`${id} ${path}`); return { status: 200, body: {} }; } }, 'A', () => at);
  at += 61_000;
  assert.equal(peer.role.shouldPoll(at), true);
  await peer.sync();
  assert.deepEqual(posted, ['dev-D /api/computer/triage/mirror']);
});
