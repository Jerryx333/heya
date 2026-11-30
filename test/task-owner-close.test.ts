import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store, type AgentTask } from '../src/store/index.ts';
import { AgentRouter } from '../src/agent/router.ts';
import { closeOpenDescendants, markOwnerCloseFamily, ownerClose } from '../src/agent/task-owner-close.ts';

test('owner descendants: bounded at eleven levels, cycles exclude the root, closed intermediates do not hide children', t => {
  const home = mkdtempSync(join(tmpdir(), 'heya-owner-close-')), store = new Store(join(home, 'heya.db'));
  t.after(() => { store.close(); rmSync(home, { recursive: true, force: true }); });
  const create = (parent?: number) => store.createAgentTask({ title: 'family', parent, cwd: home,
    kind: 'claude', model: null, effort: null, outlet: 'app' }, () => 'begin', 1_000);
  const root = create(), chain = [root];
  for (let i = 0; i < 12; i++) chain.push(create(chain.at(-1)!.id));
  store.setAgentTaskStatus(chain[1].id, 'closed', 1_001);
  store.db.prepare('UPDATE agent_tasks SET parent=? WHERE id=?').run(chain[2].id, root.id);
  closeOpenDescendants(store, root.id, 2_000);
  assert.equal(store.agentTask(root.id)!.status, 'running');
  assert.equal(store.agentTask(chain[1].id)!.status, 'closed');
  for (const task of chain.slice(2, 12)) assert.equal(store.agentTask(task.id)!.status, 'closing');
  assert.equal(store.agentTask(chain[12].id)!.status, 'running');
  assert.equal(store.db.prepare("SELECT COUNT(*) AS n FROM agent_requests WHERE requestId LIKE 'task-closed-by-owner:%'").get()!.n, 0);
  const count = store.db.prepare('SELECT COUNT(*) AS n FROM agent_requests').get()!.n;
  closeOpenDescendants(store, root.id, 3_000);
  assert.equal(store.db.prepare('SELECT COUNT(*) AS n FROM agent_requests').get()!.n, count);
});

for (const rootState of ['running', 'closed', 'stopped'] as const) test(`owner close of ${rootState} peer parent also closes peer descendants through away.action`, async t => {
  const home = mkdtempSync(join(tmpdir(), 'heya-owner-peer-')), store = new Store(join(home, 'heya.db'));
  const calls: [number, string][] = [];
  const router = new AgentRouter({ home, store, ownerUserId: 'owner', now: () => 2_000, log() {},
    herdr: { async prompt() {}, async getAgent() { return undefined; } },
    sessions: { async ensure() { return { state: 'busy' } as never; } },
    away: { forward() {}, action(task: AgentTask, action) {
      if (task.id === 1) assert.equal(store.agentTask(2)!.status, 'closing', 'local descendants are marked before forwarding the parent');
      calls.push([task.id, action]); store.setAgentTaskStatus(task.id, 'closed', 2_000); return { status: 'closed' };
    } } });
  t.after(() => { router.close(); store.close(); rmSync(home, { recursive: true, force: true }); });
  const root = store.createAgentTask({ title: 'root', cwd: home, kind: 'claude', model: null, effort: null,
    outlet: 'app', machine: 'peer:B' }, () => 'begin', 1_000);
  const child = store.createAgentTask({ title: 'child', cwd: home, kind: 'claude', model: null, effort: null,
    outlet: 'app', parent: root.id, machine: 'peer:C' }, () => 'begin', 1_000);
  store.setAgentTaskStatus(root.id, rootState, 1_000);
  const close = router.taskAction(root.id, 'close');
  await router.pump(); await close;
  assert.deepEqual(calls, rootState === 'running' ? [[root.id, 'close'], [child.id, 'close']] : [[child.id, 'close']]);
  assert.equal(store.agentTask(root.id)!.status, rootState === 'running' ? 'closed' : rootState);
  assert.equal(store.agentTask(child.id)!.status, 'closed');
  assert.equal(store.agentRequest(`task-closed-by-owner:${child.id}`), undefined);
});

for (const state of ['closed', 'stopped', 'stopping'] as const) test(`owner close preserves ${state} response without descendants and only cleans open descendants`, async t => {
  const home = mkdtempSync(join(tmpdir(), 'heya-owner-state-')), store = new Store(join(home, 'heya.db'));
  t.after(() => { store.close(); rmSync(home, { recursive: true, force: true }); });
  const create = (parent?: number) => store.createAgentTask({ title: 'family', parent, cwd: home,
    kind: 'claude', model: null, effort: null, outlet: 'app' }, () => 'begin', 1_000);
  const root = create();
  store.setAgentTaskStatus(root.id, state, 1_001);
  const deps = { store, now: () => 2_000 } as Parameters<typeof ownerClose>[0];
  const close = async () => { assert.fail('terminal parent must not be closed again'); };
  assert.deepEqual(await ownerClose(deps, root.id, close), state === 'closed' ? { status: state } : { error: 'task-state', status: state });
  const child = create(root.id);
  assert.deepEqual(await ownerClose(deps, root.id, close), { status: state });
  assert.equal(store.agentTask(root.id)!.status, state);
  assert.equal(store.agentTask(child.id)!.status, 'closing');
  assert.equal(store.db.prepare("SELECT COUNT(*) AS n FROM agent_requests WHERE requestId LIKE 'task-closed-by-owner:%'").get()!.n, 0);
});

for (const cascade of [true, false]) test(`close without away skips peer children; cascade=${cascade}`, async t => {
  const home = mkdtempSync(join(tmpdir(), 'heya-close-copy-')), store = new Store(join(home, 'heya.db'));
  t.after(() => { store.close(); rmSync(home, { recursive: true, force: true }); });
  const create = (parent?: number, machine?: string) => store.createAgentTask({ title: 'family', parent, machine, cwd: home,
    kind: 'claude', model: null, effort: null, outlet: 'app' }, () => 'begin', 1_000);
  const root = create(undefined, 'peer:B'), peer = create(root.id, 'peer:C'), local = create(peer.id);
  await ownerClose({ store, now: () => 2_000 } as Parameters<typeof ownerClose>[0], root.id,
    async task => { store.setAgentTaskStatus(task.id, 'closed', 2_000); }, cascade);
  assert.equal(store.agentTask(root.id)!.status, 'closed');
  assert.equal(store.agentTask(peer.id)!.status, 'running');
  assert.equal(store.agentTask(local.id)!.status, cascade ? 'closing' : 'running');
});

test('approved hook family marking skips peer children without peer close support', t => {
  const home = mkdtempSync(join(tmpdir(), 'heya-hook-peer-')), store = new Store(join(home, 'heya.db'));
  t.after(() => { store.close(); rmSync(home, { recursive: true, force: true }); });
  const create = (parent?: number, machine?: string) => store.createAgentTask({ title: 'family', parent, machine, cwd: home,
    kind: 'claude', model: null, effort: null, outlet: 'app' }, () => 'begin', 1_000);
  const root = create(), peer = create(root.id, 'peer:B'), local = create(peer.id);
  markOwnerCloseFamily(store, root, 2_000, false);
  assert.equal(store.agentTask(peer.id)!.status, 'running');
  assert.equal(store.agentTask(local.id)!.status, 'closing');
  markOwnerCloseFamily(store, root, 3_000, true);
  assert.equal(store.agentTask(peer.id)!.status, 'closing');
});

for (const state of ['closed', 'stopped', 'stopping'] as const) test(`only peer descendants without away preserves ${state} response`, async t => {
  const home = mkdtempSync(join(tmpdir(), 'heya-close-peer-only-')), store = new Store(join(home, 'heya.db'));
  t.after(() => { store.close(); rmSync(home, { recursive: true, force: true }); });
  const create = (parent?: number, machine?: string) => store.createAgentTask({ title: 'family', parent, machine, cwd: home,
    kind: 'claude', model: null, effort: null, outlet: 'app' }, () => 'begin', 1_000);
  const root = create(), peer = create(root.id, 'peer:B');
  store.setAgentTaskStatus(root.id, state, 1_001);
  assert.deepEqual(await ownerClose({ store, now: () => 2_000 } as Parameters<typeof ownerClose>[0], root.id,
    async () => { assert.fail('must not close terminal root'); }), state === 'closed' ? { status: state } : { error: 'task-state', status: state });
  assert.equal(store.agentTask(peer.id)!.status, 'running');
});
