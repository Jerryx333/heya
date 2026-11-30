import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store/index.ts';
import { argsDigest, waitForApproval, type ApprovalStatus } from '../src/store/approval.ts';
import { executeTool } from '../src/tools/index.ts';
import { FileChannel } from '../src/channels/file/index.ts';
import { rememberSecret } from '../src/security/redact.ts';
import { readConfig, type ToolConfig } from '../src/config/index.ts';

function fixture() {
  const home = mkdtempSync(join(tmpdir(), 'heya-approval-'));
  const path = join(home, 'heya.db');
  const store = new Store(path);
  return { home, path, store, close() { store.close(); rmSync(home, { recursive: true, force: true }); } };
}

test('approval: transition table permits decisions only from pending, use only from approved', () => {
  const f = fixture();
  try {
    const states: ApprovalStatus[] = ['pending', 'approved', 'rejected', 'expired', 'used'];
    for (const state of states) {
      for (const decision of ['approve', 'reject']) {
        const row = f.store.createApproval(`${state}-${decision}`, 'send', { text: 'x' }, 'owner', 1000, 100);
        assert.match(row.id, /^[a-f0-9]{32}$/);
        f.store.db.prepare('UPDATE approvals SET status=? WHERE id=?').run(state, row.id);
        assert.equal(f.store.decideApproval(row.id, decision, 'owner', 'owner', 101), state === 'pending');
        const decided = f.store.approval(row.id)!;
        assert.equal(decided.status, state === 'pending' ? decision === 'approve' ? 'approved' : 'rejected' : state);
        assert.equal(decided.decidedBy, state === 'pending' ? 'owner' : null);
        assert.equal(decided.decidedAt, state === 'pending' ? 101 : null);
      }
      const row = f.store.createApproval(`${state}-use`, 'send', {}, 'owner', 1000, 100);
      f.store.db.prepare('UPDATE approvals SET status=? WHERE id=?').run(state, row.id);
      assert.equal(f.store.useApproval(row.callId, 'send', {}, 101), state === 'approved');
      assert.equal(f.store.useApproval(row.callId, 'send', {}, 102), false);
    }
    assert.throws(() => f.store.db.prepare("UPDATE approvals SET status='invalid'").run());
  } finally { f.close(); }
});

test('approval: unauthorized, invalid and late decisions have no effect; expiry includes approved', () => {
  const f = fixture();
  try {
    const row = f.store.createApproval('call', 'send', {}, 'owner', 100, 100);
    for (const [id, decision, author] of [[row.id, 'approve', 'stranger'], ['invalid', 'approve', 'owner'], [row.id, 'other', 'owner']]) {
      assert.equal(f.store.decideApproval(id, decision, author, 'owner', 101), false);
      assert.equal(f.store.approval(row.id)!.status, 'pending');
    }
    assert.equal(f.store.decideApproval(row.id, 'approve', 'owner', 'owner', 200), false);
    assert.equal(f.store.approval(row.id)!.status, 'expired');
    const approved = f.store.createApproval('approved', 'send', {}, 'owner', 100, 100);
    assert.equal(f.store.decideApproval(approved.id, 'approve', 'owner', 'owner', 101), true);
    assert.equal(f.store.useApproval('approved', 'send', {}, 200), false);
    assert.equal(f.store.approval(approved.id)!.status, 'expired');
  } finally { f.close(); }
});

test('approval: canonical digest, redacted bounded preview and restart reuse without notification', () => {
  const f = fixture();
  const secret = 'fake-approval-preview-secret-741'; rememberSecret(secret);
  try {
    assert.equal(argsDigest({ b: { z: 1, a: 2 }, a: [1, 2] }), argsDigest({ a: [1, 2], b: { a: 2, z: 1 } }));
    assert.notEqual(argsDigest({ a: [1, 2] }), argsDigest({ a: [2, 1] }));
    const row = f.store.createApproval('restart', 'send', { text: secret + 'x'.repeat(900) }, 'owner', 1000);
    assert.ok(row.preview.length <= 500);
    assert.ok(!JSON.stringify(f.store.list()).includes(secret));
    assert.ok(!JSON.stringify(row).includes(secret));
    f.store.close();
    const reopened = new Store(f.path);
    try {
      assert.deepEqual(reopened.createApproval('restart', 'send', { text: secret + 'x'.repeat(900) }, 'owner', 5000), row);
      assert.equal(reopened.list().length, 1);
      assert.equal(reopened.list()[0].approvalId, row.id);
    } finally { reopened.close(); }
    // Inspect the checkpointed file too, after both connections have closed.
    assert.ok(!readFileSync(f.path).includes(Buffer.from(secret)));
  } finally { rmSync(f.home, { recursive: true, force: true }); }
});

test('approval: executor refuses changed args, wrong tool, expiry and reuse before spawning', async () => {
  const f = fixture();
  try {
    const marker = join(f.home, 'executed');
    const tool: ToolConfig = { description: 'send', argv: [process.execPath, '-e',
      `require('node:fs').appendFileSync(${JSON.stringify(marker)}, 'x')`], parameters: {}, required: [],
      level: 'danger', timeoutMs: 5000, maxOutputChars: 100 };
    const row = f.store.createApproval('execute', 'send', { text: 'original' }, 'owner', 60_000);
    const gate = { store: f.store, callId: row.callId, tool: 'send' };
    assert.equal((await executeTool(tool, { text: 'original' }, undefined, gate)).isError, true);
    f.store.decideApproval(row.id, 'approve', 'owner', 'owner');
    assert.equal((await executeTool(tool, { text: 'changed' }, undefined, gate)).isError, true);
    assert.equal((await executeTool(tool, { text: 'original' }, undefined, { ...gate, tool: 'other' })).isError, true);
    assert.equal(f.store.approval(row.id)!.status, 'approved');
    assert.equal((await executeTool(tool, { text: 'original' }, undefined, gate)).isError, false);
    assert.equal(f.store.approval(row.id)!.status, 'used');
    assert.equal((await executeTool(tool, { text: 'original' }, undefined, gate)).isError, true);
    const expired = f.store.createApproval('expired-execute', 'send', {}, 'owner', 10, 0);
    f.store.db.prepare("UPDATE approvals SET status='approved' WHERE id=?").run(expired.id);
    assert.equal((await executeTool(tool, {}, undefined, { ...gate, callId: expired.callId })).isError, true);
    assert.equal(readFileSync(marker, 'utf8'), 'x');
  } finally { f.close(); }
});

test('approval: waiting yields for independent work, responds to abort, and expires', async () => {
  const f = fixture();
  try {
    const row = f.store.createApproval('wait', 'send', {}, 'owner', 60_000);
    const controller = new AbortController();
    const waiting = waitForApproval(f.store, row.id, controller.signal);
    const aborted = assert.rejects(waiting, { name: 'AbortError' });
    const other = new Store(f.path);
    try { other.metadata('independent', 'committed while waiting'); }
    finally { other.close(); }
    await new Promise(resolve => setImmediate(resolve));
    controller.abort(); await aborted;
    assert.equal(f.store.approval(row.id)!.status, 'pending');
    f.store.decideApproval(row.id, 'approve', 'owner', 'owner');
    assert.equal((await waitForApproval(f.store, row.id)).status, 'approved');
    const expiring = f.store.createApproval('expire-wait', 'send', {}, 'owner', 20);
    assert.equal((await waitForApproval(f.store, expiring.id)).status, 'expired');
  } finally { f.close(); }
});

test('approval: file decisions bypass conversation admission and log no untrusted fields', async () => {
  const f = fixture(); const logs: string[] = []; const prior = console.error;
  try {
    console.error = (...args: unknown[]) => { logs.push(args.join(' ')); };
    const secret = 'fake-approval-log-secret-993';
    const inbox = join(f.home, 'inbox');
    const row = f.store.createApproval('file', 'send', {}, 'owner', 60_000);
    for (const a of [ { approvalId: secret, decision: 'approve', authorId: secret },
      { approvalId: row.id, decision: 'approve', authorId: 'owner' } ]) appendFileSync(inbox, JSON.stringify({ type: 'approval', ...a }) + '\n');
    const channel = new FileChannel({ transport: 'file', inbox, outbox: join(f.home, 'out'), ownerUserId: 'owner', failSends: 0 }, f.store);
    await channel.receive(async () => { assert.fail('approval entered conversation'); });
    assert.equal(f.store.approval(row.id)!.status, 'approved');
    assert.equal(logs.length, 1); assert.ok(!logs.join('').includes(secret));
    await channel.receive(async () => { assert.fail('approval replayed into conversation'); });
    assert.equal(logs.length, 1);
  } finally { console.error = prior; f.close(); }
});

test('approval: config defaults to 60 minutes and rejects invalid TTL without echoing it', () => {
  const f = fixture();
  try {
    const config = { model: { provider: 'faux', responses: [] }, discord: { transport: 'file', ownerUserId: 'owner', inbox: join(f.home, 'in'), outbox: join(f.home, 'out') } };
    writeFileSync(join(f.home, 'config.json'), JSON.stringify(config));
    assert.equal(readConfig(f.home).approval?.ttlMs, 3_600_000);
    for (const ttlMs of [0, -1, 0.5, 'fake-ttl-secret']) {
      writeFileSync(join(f.home, 'config.json'), JSON.stringify({ ...config, approval: { ttlMs } }));
      assert.throws(() => readConfig(f.home), (error: Error) => {
        assert.match(error.message, /approval.ttlMs/); assert.ok(!error.message.includes('fake-ttl-secret')); return true;
      });
    }
  } finally { f.close(); }
});

test('approval: pending polls execute no writes; approval is observed within one second', async () => {
  const f = fixture();
  try {
    const row = f.store.createApproval('read-only-wait', 'send', {}, 'owner', 60_000);
    // Count attempted UPDATEs too: total_changes alone cannot detect no-op writes. Statements
    // are cached, so the store's own prepare, not the connection's, sees every write.
    const store = f.store as unknown as { prepare(sql: string): unknown };
    const prepare = store.prepare.bind(f.store);
    let updates = 0;
    store.prepare = (sql: string) => { if (/^UPDATE/i.test(sql)) updates++; return prepare(sql); };
    const waiting = waitForApproval(f.store, row.id);
    await new Promise(resolve => setTimeout(resolve, 560));
    assert.equal(updates, 0);
    const start = Date.now();
    f.store.decideApproval(row.id, 'approve', 'owner', 'owner');
    assert.equal((await waiting).status, 'approved');
    assert.ok(Date.now() - start < 1000);
    const expired = f.store.createApproval('single-expiry-update', 'send', {}, 'owner', 20);
    updates = 0;
    assert.equal((await waitForApproval(f.store, expired.id)).status, 'expired');
    assert.equal(updates, 1);
  } finally { f.close(); }
});
