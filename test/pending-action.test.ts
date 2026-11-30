import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { OwedRestarts } from '../src/agent/owed-restart.ts';
import { StuckRestarts } from '../src/agent/stuck-restart.ts';
import { clearAgentPendingAction } from '../src/store/agent-sessions.ts';
import { Store } from '../src/store/index.ts';
import { setRestartOwed } from '../src/store/owed-restarts.ts';

// a restart that ran for a few seconds cleared whatever pendingAction was there when it
// ended, so a /new or a /seat the owner sent meanwhile was lost after 「好，等这一轮后换」.
function fixture(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'heya-pending-action-'));
  const store = new Store(join(home, 'heya.db'));
  t.after(() => { store.close(); rmSync(home, { recursive: true, force: true }); });
  const row = store.createAgentSession({ logical: 'main', kind: 'claude', agentName: 'heya-main', cwd: home, tokenHash: 'a'.repeat(64) }, 10);
  store.setAgentSessionOptions(row.id, { pendingAction: 'restart' });
  return { store, session: () => store.agentSession(row.id)! };
}

test('pending action: cleared only while it is still the one acted on', t => {
  const f = fixture(t), id = f.session().id;
  assert.equal(clearAgentPendingAction(f.store, id, 'new'), false);
  assert.equal(f.session().pendingAction, 'restart');
  assert.equal(clearAgentPendingAction(f.store, id, 'restart'), true);
  assert.equal(f.session().pendingAction, null);
  f.store.setAgentSessionOptions(id, { pendingSeat: 'codex', pendingAction: 'new' });
  assert.equal(f.store.dropAgentPendingSeat(id, 'claude-sonnet'), false, 'the owner asked for another seat meanwhile');
  assert.deepEqual([f.session().pendingSeat, f.session().pendingAction], ['codex', 'new']);
  assert.equal(f.store.dropAgentPendingSeat(id, 'codex'), true);
  assert.deepEqual([f.session().pendingSeat, f.session().pendingAction], [null, null]);
});

test('stuck restart: a /new or /seat written while the restart ran outlives it; a plain restart is cleared', async t => {
  const f = fixture(t), stuck = new StuckRestarts(() => {}, () => {});
  const seen = f.session();
  assert.equal(await stuck.restart(f.store, { async restart() { return true; } }, seen, 100), 'restarted');
  assert.equal(f.session().pendingAction, null);

  f.store.setAgentSessionOptions(seen.id, { pendingAction: 'restart' });
  const during = { async restart() { f.store.setAgentSessionOptions(seen.id, { pendingSeat: 'codex', pendingAction: 'new' }); return true; } };
  assert.equal(await stuck.restart(f.store, during, f.session(), 200), 'restarted');
  assert.deepEqual([f.session().pendingSeat, f.session().pendingAction], ['codex', 'new']);
});

test('stuck restart: dropped after three failures, but not the /new written meanwhile', async t => {
  const f = fixture(t), stuck = new StuckRestarts(() => {}, () => {});
  let calls = 0;
  const failing = { async restart(): Promise<boolean> { if (++calls === 3) f.store.setAgentSessionOptions(f.session().id, { pendingAction: 'new' }); throw new Error('herdr down'); } };
  assert.equal(await stuck.restart(f.store, failing, f.session(), 0), 30_000);
  assert.equal(await stuck.restart(f.store, failing, f.session(), 30_000), 60_000);
  assert.equal(await stuck.restart(f.store, failing, f.session(), 60_000), 'dropped');
  assert.equal(f.session().pendingAction, 'new');
});

test('owed restart: settling it clears a pending restart, not a /new written while it ran', async t => {
  const f = fixture(t), owed = new OwedRestarts(), id = f.session().id;
  setRestartOwed(f.store.db, id, true, 10);
  assert.equal(await owed.settle(f.store, { async restart() { return true; } }, f.session(), 20), 'restarted');
  assert.equal(f.session().pendingAction, null);

  setRestartOwed(f.store.db, id, true, 30);
  f.store.setAgentSessionOptions(id, { pendingAction: 'restart' });
  const seen = f.session();
  assert.equal(await owed.settle(f.store, { async restart() { f.store.setAgentSessionOptions(id, { pendingAction: 'new' }); return true; } }, seen, 40), 'restarted');
  assert.equal(f.session().pendingAction, 'new');
});
