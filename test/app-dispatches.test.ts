import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store/index.ts';
import { seatStatus, setProcessTableForTest, type SeatStatusInput, type SeatStatusJson } from '../src/channels/app/seat-status.ts';
import { ownerSessionId } from '../src/channels/app/owner-sessions.ts';
import { AppChannel } from '../src/channels/app/index.ts';

test('seatStatus dispatches: ownership, rotated sessions, filtering, redaction, limits and no seats', t => {
  const home = mkdtempSync(join(tmpdir(), 'heya-dispatches-'));
  const store = new Store(join(home, 'heya.db'));
  t.after(() => { store.close(); rmSync(home, { recursive: true, force: true }); });
  const now = Date.parse('2026-10-30T12:00:00+07:00'), dir = join(home, 'aiw');
  mkdirSync(join(dir, 'inflight'), { recursive: true });
  mkdirSync(join(home, '.heya', 'owner-sessions', 'owner-id'), { recursive: true });
  // Directory membership only: neither state nor transcripts should be read.
  writeFileSync(join(home, '.heya', 'owner-sessions', 'not-directory'), '');
  for (const [index, logical, sid] of [[1, 'main', 'main-id'], [2, 'task:47', 'old-task'], [3, 'task:47', 'new-task']] as const) {
    const row = store.createAgentSession({ logical, kind: 'claude', agentName: "agent-" + index, cwd: home, tokenHash: String(index).repeat(64) }, now);
    store.updateAgentSessionIds(row.id, { sessionId: sid });
    if (sid === 'old-task') store.setAgentSessionStatus(row.id, 'ended', now);
  }
  const inflight = (name: string, more: Record<string, unknown>) => writeFileSync(join(dir, 'inflight', name + '.json'),
    JSON.stringify({ pid: 1, host: 'mac', session: 'main-id', seat: 'alias', actual: 'codex', workdir: '/private/heya',
      started: (now - 120_000) / 1000, timeout: 2400, ro: false, ...more }));
  inflight('main', {});
  inflight('old', { session: 'old-task', ro: true });
  inflight('new', { session: 'new-task' });
  inflight('owner', { session: 'owner-id' });
  inflight('unknown', { session: 'unknown' });
  inflight('file', { session: 'not-directory' });
  inflight('traversal', { session: '../owner-id' });
  inflight('remote', { host: 'other' });
  inflight('missing-host', { host: null });
  inflight('dead', { pid: 2 });
  const secret = 'sk-ant-api03-' + 'x'.repeat(40);
  const ended = (offset: number, more: Record<string, unknown> = {}) => ({
    session: 'old-task', host: 'mac', actual: 'codex-sol', workdir: null, repo: '/private/repo',
    kind: 'ok', secs: 120, ts: new Date(now - offset).toISOString(), ro: true, ...more });
  const rows = [
    ended(60_000, { kind: 'transient', err_tail: 'HTTP 503 ' + secret, repo: '/private/' + secret }),
    ...Array.from({ length: 7 }, (_, i) => ended((i + 2) * 60_000)),
    ended(6 * 3600_000), ended(7 * 3600_000),
    ...['interrupted', 'skipped_breaker', 'locked'].map(kind => ended(1, { kind })),
    ended(1, { host: 'other' }), ended(1, { host: undefined }), ended(1, { session: 'unknown' }),
    ended(1, { session: 'main-id', workdir: '/private/workdir-wins', repo: '/private/ignored' }),
    ended(1, { session: 'owner-id' }),
  ];
  writeFileSync(join(dir, 'seat-ledger.jsonl'), rows.map(row => JSON.stringify(row)).join('\n'));
  const input: SeatStatusInput = { seats: { codex: { adapter: 'codex', label: 'Codex', private: true, cost: 'paid', canMain: true, canLead: true } },
    roles: { write: [], review: [], draft: [] }, tasks: [], now, aiwState: dir, host: 'mac', alive: pid => pid === 1,
    ownerSessions: { home, host: 'mac' }, logicalBySessionId: id => store.agentLogicalBySessionId(id) };
  const result = seatStatus(input), running = result.dispatches.filter(d => d.state === 'running');
  assert.equal(running.length, 4);
  assert.deepEqual(running.map(d => JSON.stringify(d.owner)).sort(), [{ kind: 'main' }, { kind: 'task', task: 47 },
    { kind: 'task', task: 47 }, { kind: 'session', session: ownerSessionId('mac', 'owner-id') }].map(d => JSON.stringify(d)).sort());
  assert.deepEqual(running.find(d => d.owner.kind === "main"), { owner: { kind: 'main' }, seat: 'codex', repo: 'heya', ro: false,
    state: 'running', startedAt: now - 120_000, timeout: 2400 });
  // Unmatched and legacy host-less live records still contribute to the existing seat count.
  assert.equal(result.seats[0]!.working, 8);
  const finished = result.dispatches.filter(d => d.state !== 'running' && d.owner.kind === 'task');
  assert.equal(finished.length, 5);
  assert.deepEqual(finished.map(d => d.state !== 'running' ? d.endedAt : 0),
    [1, 2, 3, 4, 5].map(n => now - n * 60_000));
  assert.equal(finished[0]!.state, 'error');
  assert.equal(finished[0]!.state === 'error' && finished[0]!.error, '503');
  assert.equal(finished[0]!.startedAt, now - 180_000);
  assert.equal(finished[1]!.repo, 'repo');
  assert.ok(result.dispatches.some(d => d.repo === 'workdir-wins'));
  assert.ok(!JSON.stringify(result).includes(secret));
  assert.ok(!JSON.stringify(result).includes('/private'));
  assert.deepEqual(seatStatus({ ...input, aiwState: undefined }).dispatches, []);
  // The API passes the options through even with no seat table.
  writeFileSync(join(dir, 'seat-ledger.jsonl'), rows.map(row => JSON.stringify({ ...row, host: hostname() })).join('\n'));
  // The route reads the process table; a fake aiw worker keeps ps out of the test.
  setProcessTableForTest(() => [{ pid: 1, ppid: 0, args: 'python3 ai_worker.py' }]);
  t.after(() => setProcessTableForTest(undefined));
  const channel = new AppChannel({ store, config: { port: 0 }, now: () => now, aiwState: dir, ownerSessions: { home, host: 'mac' } });
  t.after(() => channel.stop());
  const route = (channel as unknown as { seatStatusJson(): SeatStatusJson }).seatStatusJson();
  assert.deepEqual(route.seats, []);
  assert.ok(route.dispatches.some(d => d.owner.kind === 'task' && d.owner.task === 47));
  assert.ok(route.dispatches.some(d => d.owner.kind === 'session' && d.owner.session === ownerSessionId('mac', 'owner-id')));
});

test('seatStatus dispatches: a run already in the ledger is not shown as running too', t => {
  const home = mkdtempSync(join(tmpdir(), 'heya-dispatches-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const now = Date.parse('2026-10-30T12:00:00+07:00'), dir = join(home, 'aiw');
  mkdirSync(join(dir, 'inflight'), { recursive: true });
  const row = { pid: 1, host: 'mac', session: 'main-id', actual: 'codex', workdir: '/w/heya', started: (now - 120_000) / 1000, timeout: 600, ro: false };
  writeFileSync(join(dir, 'inflight', 'ending.json'), JSON.stringify({ ...row, run_dir: '/runs/ending' }));
  writeFileSync(join(dir, 'inflight', 'other.json'), JSON.stringify({ ...row, run_dir: '/runs/other' }));
  writeFileSync(join(dir, 'seat-ledger.jsonl'), JSON.stringify({ host: 'mac', session: 'main-id', actual: 'codex', workdir: '/w/heya',
    run_dir: '/runs/ending', kind: 'ok', secs: 100, ts: new Date(now - 1000).toISOString() }));
  const result = seatStatus({ seats: {}, roles: { write: [], review: [], draft: [] }, tasks: [], now, aiwState: dir, host: 'mac',
    alive: pid => pid === 1, logicalBySessionId: id => id === 'main-id' ? 'main' : undefined });
  assert.deepEqual(result.dispatches.map(d => d.state), ['done', 'running']);
});

test('seatStatus dispatchToday: counts today\'s finished runs per session like aiw\'s statusline', t => {
  const home = mkdtempSync(join(tmpdir(), 'heya-dispatches-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const now = new Date(2026, 9, 30, 15, 0).getTime(), dir = join(home, 'aiw');
  mkdirSync(dir, { recursive: true });
  const row = (session: string, kind: string, ts: number, more: Record<string, unknown> = {}) =>
    JSON.stringify({ host: 'mac', session, actual: 'codex', kind, rc: kind === 'ok' ? 0 : 1, secs: 10, ts: new Date(ts).toISOString(), ...more });
  writeFileSync(join(dir, 'seat-ledger.jsonl'), [
    row('main-id', 'ok', now - 3_600_000), row('main-id', 'timeout', now - 60_000), row('main-id', 'interrupted', now - 30_000),
    row('main-id', 'ok', new Date(2026, 9, 29, 23, 0).getTime()), row('main-id', 'ok', now - 1000, { rc: null }),
    row('main-id', 'ok', now - 1000, { host: 'other' }), row('task-id', 'ok', now - 1000), row('unknown', 'ok', now - 1000),
  ].join('\n'));
  const result = seatStatus({ seats: {}, roles: { write: [], review: [], draft: [] }, tasks: [], now, aiwState: dir, host: 'mac',
    alive: () => false, logicalBySessionId: id => ({ 'main-id': 'main', 'task-id': 'task:9' } as Record<string, string>)[id] });
  assert.deepEqual(result.dispatchToday, [{ owner: { kind: 'main' }, count: 3, failed: 2 }, { owner: { kind: 'task', task: 9 }, count: 1, failed: 0 }]);
  assert.deepEqual(seatStatus({ seats: {}, roles: { write: [], review: [], draft: [] }, tasks: [], now }).dispatchToday, []);
});
