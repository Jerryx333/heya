// 「…· 上次使用时发现」: a seat's last fault is kept until the 号 answers again or 24 hours pass, both put on
// the seat the turn really ran on, and folded by the catalog entry each seat is.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Store, taskLogical } from '../src/store/index.ts';
import { hashAgentToken } from '../src/agent/token.ts';
import { dropSeatRows, noteTurnAnswer, recordTurnFault, seatAnswers, seatFaults, turnSeat, SEAT_FAULT_MS } from '../src/store/seat-faults.ts';
import { readStop, stopTask } from '../src/agent/task-stop.ts';
import { entryFaults } from '../src/agents/provider-accounts.ts';
import type { SeatTable } from '../src/config/index.ts';

let serial = 0;
const session = (store: Store, seat: string, logical = `task:${++serial}`) =>
  store.createAgentSession({ logical, seat, kind: 'claude', agentName: `s${++serial}`, cwd: '/tmp', tokenHash: hashAgentToken(`fake-seat-fault-${serial}`) });
// One turn: a request sent into the session (its sessionRow set, as every way of sending does).
function turn(store: Store, sessionRow: number, logical: string, now = 10): string[] {
  const id = `r${++serial}`;
  store.enqueueAgentRequest({ requestId: id, logical, destination: 'app', replyTo: 'main', content: 'x' }, now);
  store.transitionAgentRequests([id], 'sending', { batchId: `b${serial}`, sessionRow }, now);
  // Settled at once, so the next turn can go in; the seat it went in on stays with it.
  store.transitionAgentRequests([id], 'sent', undefined, now);
  store.transitionAgentRequests([id], 'answered', undefined, now);
  return [id];
}

test('a turn is noted on the seat it went in on: its fault, then its answer ending it; 24 hours on, gone', t => {
  const store = new Store(':memory:');
  t.after(() => store.close());
  const a = session(store, 'sub-a');
  const one = turn(store, a.id, a.logical);
  assert.equal(turnSeat(store, one), 'sub-a');
  recordTurnFault(store, one, 'auth', 1_000);
  recordTurnFault(store, [], 'quota', 1_000); // no turn: nothing
  assert.deepEqual([...seatFaults(store, 2_000)], [['sub-a', { kind: 'auth', at: 1_000 }]]);
  assert.equal(seatFaults(store, 500).size, 0, 'a time ahead of now is not taken');
  store.recordAgentTurn(a.id, undefined, 2_500);
  assert.equal(seatFaults(store, 4_000).size, 1, 'context-use bookkeeping alone ends nothing');
  noteTurnAnswer(store, turn(store, a.id, a.logical), 3_000);
  assert.equal(seatFaults(store, 4_000).size, 0, 'answered: over');
  assert.deepEqual([...seatAnswers(store, 4_000)], [['sub-a', 3_000]]);
});

// Review #160: rows do not pile up — read, those 24 hours old, unreadable, or of a seat no longer in the table go.
test('reading drops rows 24 hours old, unreadable, or of a seat gone from the table', t => {
  const store = new Store(':memory:');
  t.after(() => store.close());
  const now = 10 * SEAT_FAULT_MS;
  store.metadata('seat-fault:old', { kind: 'auth', at: now - SEAT_FAULT_MS });
  store.metadata('seat-fault:gone', { kind: 'auth', at: now - 5 });
  store.metadata('seat-fault:kept', { kind: 'quota', at: now - 5 });
  store.metadata('seat-answer:old', now - SEAT_FAULT_MS - 1);
  store.metadata('seat-answer:gone', now - 5);
  store.metadata('seat-answer:kept', now - 5);
  store.db.prepare("INSERT INTO metadata(key,value) VALUES('seat-fault:bad','not json'),('seat-fault:odd','{\"kind\":\"x\",\"at\":1}')").run();
  const known = new Set(['old', 'kept', 'bad', 'odd']);
  assert.deepEqual([...seatFaults(store, now, known).keys()], ['kept']);
  assert.deepEqual([...seatAnswers(store, now, known).keys()], ['kept']);
  const left = store.db.prepare("SELECT key FROM metadata WHERE key LIKE 'seat-%' ORDER BY key").all().map(row => row.key);
  assert.deepEqual(left, ['seat-answer:kept', 'seat-fault:kept']);
  assert.deepEqual([...seatFaults(store, now).keys()], ['kept'], 'no table given: nothing more dropped');
});

test('a 号 folds its seats: the latest fault, unless one of its seats answered since', () => {
  const seats = {
    'sub-a': { source: 'claude-code/claude:opus@low' }, 'sub-b': { source: 'claude-code/claude-93cd71a3:opus@high' },
    'key-a': { source: 'claude-code/deepseek:ds@low' }, gone: {},
  } as unknown as SeatTable;
  const faults = new Map([['sub-a', { kind: 'auth' as const, at: 100 }], ['key-a', { kind: 'quota' as const, at: 50 }], ['gone', { kind: 'other' as const, at: 900 }]]);
  const one = ['claude-code/claude', 'claude-code/claude-93cd71a3'];
  assert.deepEqual(entryFaults(faults, new Map(), seats)(one), { kind: 'auth', at: 100 });
  assert.deepEqual(entryFaults(faults, new Map([['sub-b', 90]]), seats)(one), { kind: 'auth', at: 100 }, 'answered before: kept');
  assert.equal(entryFaults(faults, new Map([['sub-b', 150]]), seats)(one), undefined, 'another seat of the 号 answered since: over');
  assert.deepEqual(entryFaults(faults, new Map([['sub-b', 150]]), seats)(['claude-code/deepseek']), { kind: 'quota', at: 50 }, 'another 号 is not cleared');
  assert.equal(entryFaults(faults, new Map(), seats)(['x/y']), undefined);
  assert.equal(entryFaults(faults, new Map(), undefined)(one), undefined, 'no seat table: nothing');
});

// Review #160 (both repros): A answered on seat a; B met a fault on seat b; A's session then moved to b, waiting to
// restart. The turn A had under way — failing, or answering — ran on a: noted on a, never on b. A turn sent while the
// restart waits is noted nowhere; once restarted on b, its answer ends b's fault.
test('a task moved to another seat: its turns are noted on the seat they ran on', t => {
  const store = new Store(':memory:');
  t.after(() => store.close());
  const a = session(store, 'a'), b = session(store, 'b');
  noteTurnAnswer(store, turn(store, a.id, a.logical), 3_000);
  recordTurnFault(store, turn(store, b.id, b.logical), 'auth', 2_000);
  const under = turn(store, a.id, a.logical); // went in on a
  store.setAgentSessionOptions(a.id, { seat: 'b', pendingAction: 'restart' });
  const seats = { a: { source: 'claude-code/one:opus@low' }, b: { source: 'claude-code/two:opus@low' } } as unknown as SeatTable;
  const read = () => entryFaults(seatFaults(store, 5_000), seatAnswers(store, 5_000), seats)(['claude-code/two']);
  assert.deepEqual(read(), { kind: 'auth', at: 2_000 });
  recordTurnFault(store, under, 'quota', 3_100); // A's old turn fails: on a
  assert.deepEqual([...seatFaults(store, 5_000)].sort(), [['a', { kind: 'quota', at: 3_100 }], ['b', { kind: 'auth', at: 2_000 }]]);
  noteTurnAnswer(store, under, 3_200); // or answers: on a
  assert.deepEqual(read(), { kind: 'auth', at: 2_000 });
  const waiting = turn(store, a.id, a.logical); // sent while the restart waits: its seat not known
  assert.equal(turnSeat(store, waiting), null);
  noteTurnAnswer(store, waiting, 3_500);
  assert.deepEqual(read(), { kind: 'auth', at: 2_000 });
  store.prepare('UPDATE agent_sessions SET pendingAction=NULL WHERE id=?').run(a.id); // restarted on b
  noteTurnAnswer(store, turn(store, a.id, a.logical), 3_600);
  assert.equal(read(), undefined);
});

// Review #160 (its fault injection): a fault that cannot be written is logged and taken back alone; the task still
// stops, inside the caller's transaction; an answer that cannot be written does not stop the turn's close either.
test('a fault or answer that cannot be written does not stop what noted it', t => {
  const store = new Store(':memory:');
  t.after(() => store.close());
  const errors: string[] = [], was = console.error;
  console.error = (line: string) => { errors.push(line); };
  t.after(() => { console.error = was; });
  const task = store.createAgentTask({ title: 'x', cwd: '/nonexistent', kind: 'codex', seat: 'a', model: null, effort: null, outlet: 'channel:x' }, () => '旧操作', 1000);
  const logical = taskLogical(task.id), s = session(store, 'a', logical);
  const ids = store.queuedAgentRequests(logical).map(request => request.requestId);
  store.transitionAgentRequests(ids, 'sending', { batchId: 'stop', sessionRow: s.id }, 1000);
  store.prepare("UPDATE agent_requests SET status='uncertain' WHERE logical=?").run(logical);
  const batch = store.inFlightAgentRequests(logical).length ? store.inFlightAgentRequests(logical) : ids.map(id => store.agentRequest(id)!);
  store.db.exec("CREATE TRIGGER no_seat_fault BEFORE INSERT ON metadata WHEN NEW.key LIKE 'seat-%' BEGIN SELECT RAISE(FAIL, 'x'); END");
  store.transaction(() => {
    stopTask(store, task.id, batch, 'a', { kind: 'quota', source: 'codex' }, { acted: true, calls: [], unsure: [] }, '', 'f', 1000);
    noteTurnAnswer(store, ids, 1000);
  });
  assert.ok(readStop(store, task.id), 'the task stopped');
  assert.equal(seatFaults(store, 2000).size, 0);
  assert.deepEqual(errors, ['seat-fault: fault not noted (x)', 'seat-fault: answer not noted (x)']);
});

// Review #160: a row read as stale is dropped only while it still holds what was read: written again since (a new
// fault, an answer), the new value stays.
test('a stale row written again after the read is not dropped', t => {
  const store = new Store(':memory:');
  t.after(() => store.close());
  store.metadata('seat-fault:a', { kind: 'auth', at: 1 });
  store.metadata('seat-fault:b', { kind: 'auth', at: 1 });
  const read = store.db.prepare("SELECT key,value FROM metadata WHERE key LIKE 'seat-fault:%' ORDER BY key").all().map(row => [String(row.key), String(row.value)] as [string, string]);
  store.metadata('seat-fault:a', { kind: 'quota', at: 5 }); // written after the read
  dropSeatRows(store, read);
  assert.deepEqual(store.db.prepare("SELECT key,value FROM metadata WHERE key LIKE 'seat-fault:%'").all().map(row => [row.key, JSON.parse(String(row.value))]),
    [['seat-fault:a', { kind: 'quota', at: 5 }]]);
});
