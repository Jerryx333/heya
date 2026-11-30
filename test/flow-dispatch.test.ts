import { emptyAiwConfig } from './aiw-fixture.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type SeatTable, type SeatRoles } from '../src/config/index.ts';
import { Store } from '../src/store/index.ts';
import { buildGuard, matchGuard } from '../src/agent/guard.ts';
import { AgentHookServer, DISPATCH_CHANGED } from '../src/agent/hook-server.ts';
import { fakeAiwConfig } from './fixtures/aiw-config.ts';
import { setTimeout as delay } from 'node:timers/promises';
import { generateAgentToken, hashAgentToken } from '../src/agent/token.ts';

// `aiw flow run <file>` dispatches to the seats its flow file names: each goes
// by the same rules as `aiw <seat>`; `aiw flow status <dir>` only reads.
const seats: SeatTable = {
  codex: { adapter: 'codex', label: 'Codex', model: 'model-a', effort: 'high', private: true, cost: 'paid', canMain: true, canLead: true },
  sol: { adapter: 'aiw', label: 'Sol', private: true, cost: 'paid', canMain: false, canLead: false },
  qoder: { adapter: 'aiw', label: 'Qoder', private: false, cost: 'free', canMain: false, canLead: false },
  doubao: { adapter: 'aiw', label: 'Doubao', private: false, cost: 'free', canMain: false, canLead: false },
};
const roles: SeatRoles = { write: ['codex'], review: ['sol', 'qoder'], draft: ['doubao'] };

async function fixture(t: { after(fn: () => void): void }) {
  const home = mkdtempSync(join(tmpdir(), 'heya-flow-dispatch-'));
  const store = new Store(join(home, 'heya.db'));
  t.after(() => { store.close(); rmSync(home, { recursive: true, force: true }); });
  const guard = buildGuard({}, [], 1000, { seats: true });
  const server = new AgentHookServer({ ...fakeAiwConfig(home, seats), store, seats, seatRoles: roles, ownerUserId: 'owner', guard, now: () => 1000, log() {}, destination: () => 'owner', pollMs: 1,
    tasks: { defaultCwd: home, kinds: ['claude', 'codex'], poke() {} } });
  const token = generateAgentToken(), mainToken = generateAgentToken();
  const main = store.createAgentSession({ logical: 'main', kind: 'codex', cwd: home, agentName: 'main', tokenHash: hashAgentToken(mainToken) });
  store.updateAgentSessionIds(main.id, { sessionId: 'main-id' });
  // A task allowed codex to write and sol to review; qoder and doubao are not on its list.
  // Since #1041 the admission check by lane answers first for every store, in its own words.
  const started = await server.handle({ v: 1, op: 'task', token: mainToken, payload: { action: 'start', title: 'T', prompt: 'P', seat: 'codex' } }, new AbortController().signal);
  assert.deepEqual(started, { ok: true, id: 1 });
  store.db.prepare('UPDATE agent_tasks SET allow = ? WHERE id = 1').run(JSON.stringify({ write: 'codex', review: 'sol', draft: null }));
  const session = store.createAgentSession({ logical: 'task:1', kind: 'codex', cwd: home, agentName: 'task', tokenHash: hashAgentToken(token) });
  store.updateAgentSessionIds(session.id, { sessionId: 'task-id' });
  let serial = 0;
  const bash = (command: string, signal = new AbortController().signal) => server.handle({ v: 1, op: 'pretool', token,
    payload: { session_id: 'task-id', tool_name: 'Bash', tool_use_id: `call-${++serial}`, tool_input: { command }, cwd: home } }, signal);
  const flow = (name: string, steps: unknown[], extra: Record<string, unknown> = {}) => {
    writeFileSync(join(home, name), JSON.stringify({ workdir: '.', steps, ...extra }));
    return join(home, name);
  };
  return { home, store, guard, bash, flow, mainToken };
}

const fanout = (seats: string[]) => ({ id: 'review', kind: 'fanout', seats, prompt: '评审', schema: { type: 'object' } });

test('a flow whose seats are all on the task list passes, by its file', async t => {
  const { home, bash, flow, store } = await fixture(t);
  const ok = flow('ok.json', [fanout(['codex', 'sol']), { id: 'verify', kind: 'each', from: 'review', items: 'issues', seat: 'sol', prompt: '核实 {{item}}', schema: { type: 'object' } },
    { id: 'report', kind: 'reduce', from: ['review', 'verify'] }]);
  assert.deepEqual(await bash(`aiw flow run ${ok}`), { decision: 'allow' });
  assert.deepEqual(await bash('aiw flow run ok.json | tail -20'), { decision: 'allow' });
  // --resume reruns with the flow file named now, which is the one checked.
  mkdirSync(join(home, 'run'));
  assert.deepEqual(await bash(`aiw flow run --resume ${join(home, 'run')} ${ok}`), { decision: 'allow' });
  assert.deepEqual(await bash(`${home}/aiw flow run ${ok} --resume ${join(home, 'run')}`), { decision: 'allow' });
  const bad = flow('bad.json', [fanout(['codex', 'qoder'])]);
  const resumed = await bash(`aiw flow run ${bad} --resume ${join(home, 'run')}`);
  assert.equal(resumed.decision, 'deny'); assert.match(String(resumed.reason), /qoder 不在允许的范围（能用的是：codex、sol）/);
  assert.equal(store.db.prepare('SELECT count(*) AS n FROM approvals').get()!.n, 0);
});

test('a flow naming a seat off the list, a disabled seat or a role is refused, naming it', async t => {
  const { bash, flow } = await fixture(t);
  const outside = await bash(`aiw flow run ${flow('out.json', [fanout(['codex']), { id: 'v', kind: 'each', from: 'review', items: 'issues', seat: 'doubao', prompt: 'x {{item}}', schema: { type: 'object' } }])}`);
  assert.equal(outside.decision, 'deny'); assert.match(String(outside.reason), /doubao 不在允许的范围（能用的是：codex、sol）/);
  // A reduce that names a seat dispatches to it too.
  const reducer = await bash(`aiw flow run ${flow('reduce.json', [fanout(['codex']), { id: 'r', kind: 'reduce', from: 'review', seat: 'qoder', prompt: '{{inputs}}', schema: { type: 'object' } }])}`);
  assert.equal(reducer.decision, 'deny'); assert.match(String(reducer.reason), /qoder 不在允许的范围（能用的是：codex、sol）/);
  for (const role of ['review', 'draft']) {
    const denied = await bash(`aiw flow run ${flow(`${role}.json`, [fanout(['codex', role])])}`);
    assert.equal(denied.decision, 'deny'); assert.match(String(denied.reason), new RegExp(`流程文件里要点名座位，不写 ${role} 这类角色`));
  }
});

test('a disabled seat in a flow is refused like aiw <seat>', async t => {
  const { home, store, mainToken: token } = await fixture(t);
  const guard = buildGuard({}, [], 1000, { seats: true });
  const server = new AgentHookServer({ aiwConfig: emptyAiwConfig(home), store, seats, seatRoles: roles, ownerUserId: 'owner', guard, now: () => 1000, log() {}, destination: () => 'owner', disabledSeats: () => new Set(['sol']) });
  writeFileSync(join(home, 'f.json'), JSON.stringify({ steps: [fanout(['codex', 'sol'])] }));
  const denied = await server.handle({ v: 1, op: 'pretool', token, payload: { session_id: 'main-id', tool_name: 'Bash', tool_use_id: 'x', tool_input: { command: 'aiw flow run f.json' }, cwd: home } }, new AbortController().signal);
  assert.equal(denied.decision, 'deny'); assert.match(String(denied.reason), /sol 已被用户停用/);
});

test('aiw flow status only reads and is never forwarded', async t => {
  const { guard } = await fixture(t);
  for (const command of ['aiw flow status /tmp/run', '/opt/aiw/bin/aiw flow status state/flows/x | tail']) assert.equal(matchGuard(guard, 'Bash', { command }), undefined);
  assert.deepEqual(matchGuard(guard, 'Bash', { command: 'aiw flow run f.json' }), { id: 'aiw-seat', label: matchGuard(guard, 'Bash', { command: 'aiw flow run f.json' })!.label, seats: [], flow: true });
});

test('an unreadable, malformed or oddly written flow is refused', async t => {
  const { home, bash, flow } = await fixture(t);
  flow('ok.json', [fanout(['codex'])]);
  writeFileSync(join(home, 'broken.json'), '{"steps": [');
  writeFileSync(join(home, 'array.json'), '[]');
  const cases: [string, RegExp][] = [
    [`aiw flow run ${join(home, 'broken.json')}`, /不是合法的流水线 JSON/],
    [`aiw flow run ${join(home, 'array.json')}`, /不是合法的流水线 JSON/],
    [`aiw flow run ${flow('noseat.json', [{ id: 'a', kind: 'fanout', seats: [1] }])}`, /不是合法的流水线 JSON/],
    [`aiw flow run ${flow('seatnum.json', [{ id: 'a', kind: 'each', seat: ['codex'] }])}`, /不是合法的流水线 JSON/],
    [`aiw flow run ${flow('nosteps.json', [])}`, /不是合法的流水线 JSON/],
    [`aiw flow run ${join(home, 'missing.json')}`, /读不了这条流水线的流程文件/],
    [`aiw flow run ${flow('schema.json', [{ ...fanout(['codex']), schema: 'missing-schema.json' }])}`, /读不了这条流水线的流程文件或它引用的 schema/],
    [`cd ${home} && aiw flow run ok.json`, /流水线要单独写成一条命令/],
    ['aiw flow run', /流水线要单独写成一条命令/],
    ['aiw flow run a.json b.json', /流水线要单独写成一条命令/],
    ['aiw flow run a.json --resume', /流水线要单独写成一条命令/],
    ['aiw flow run $HOME/f.json', /流水线要单独写成一条命令/],
    ['aiw flow run - < f.json', /流水线要单独写成一条命令/],
    [`aiw flow run ${join(home, 'x.json')}; aiw codex . 30 f`, /流水线要单独写成一条命令/],
    [`sh -c 'aiw flow run ${join(home, 'x.json')}'`, /流水线要单独写成一条命令/],
    // codex-sol review: a wrapper that changes directory, or a command substitution, would read another file than aiw runs.
    [`env -C /tmp aiw flow run ok.json`, /流水线要单独写成一条命令/],
    [`env --chdir=/tmp aiw flow run ok.json`, /流水线要单独写成一条命令/],
    [`nice aiw flow run ok.json`, /流水线要单独写成一条命令/],
    ['echo "$(aiw flow run ok.json)"', /流水线要单独写成一条命令/],
    ['x=$(aiw flow run ok.json)', /流水线要单独写成一条命令/],
    ['aiw flow run "$(echo ok.json)"', /流水线要单独写成一条命令/],
    ['aiw flow run `echo ok.json`', /流水线要单独写成一条命令/],
  ];
  for (const [command, reason] of cases) {
    const result = await bash(command);
    assert.equal(result.decision, 'deny', command); assert.match(String(result.reason), reason, command);
  }
});

test('a flow with a free seat has its file and schemas read first: a secret refuses it', async t => {
  const { home, store, mainToken: token } = await fixture(t);
  const guard = buildGuard({}, [], 1000, { seats: true });
  const server = new AgentHookServer({ aiwConfig: emptyAiwConfig(home), store, seats, seatRoles: roles, ownerUserId: 'owner', guard, now: () => 1000, log() {}, destination: () => 'owner' });
  const run = (command: string) => server.handle({ v: 1, op: 'pretool', token, payload: { session_id: 'main-id', tool_name: 'Bash', tool_use_id: `${Math.random()}`, tool_input: { command }, cwd: home } }, new AbortController().signal);
  const secret = 'ghp_' + 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8';
  writeFileSync(join(home, 'clean.json'), JSON.stringify({ steps: [fanout(['qoder'])] }));
  assert.deepEqual(await run('aiw flow run clean.json'), { decision: 'allow' });
  writeFileSync(join(home, 'leak.json'), JSON.stringify({ vars: { token: secret }, steps: [fanout(['qoder'])] }));
  const leak = await run('aiw flow run leak.json');
  assert.equal(leak.decision, 'deny'); assert.match(String(leak.reason), /说明里有密钥/); assert.ok(!JSON.stringify(leak).includes(secret));
  writeFileSync(join(home, 'schema.json'), JSON.stringify({ type: 'object', description: secret }));
  writeFileSync(join(home, 'via-schema.json'), JSON.stringify({ steps: [{ ...fanout(['qoder']), schema: 'schema.json' }] }));
  assert.equal((await run('aiw flow run via-schema.json')).decision, 'deny');
  // Private seats only: nothing is read for them.
  writeFileSync(join(home, 'private.json'), JSON.stringify({ vars: { token: secret }, steps: [fanout(['codex', 'sol'])] }));
  assert.deepEqual(await run('aiw flow run private.json'), { decision: 'allow' });
});

test('a flow changed while another rule asks the owner is refused after the approval', async t => {
  const { home, store, mainToken: token } = await fixture(t);
  const guard = buildGuard({}, [{ label: '流水线', tool: '^Bash$', input: 'aiw flow run' }], 60_000, { seats: true });
  const server = new AgentHookServer({ aiwConfig: emptyAiwConfig(home), store, seats, seatRoles: roles, ownerUserId: 'owner', guard, now: () => Date.now(), log() {}, destination: () => 'owner', pollMs: 1 });
  let n = 0;
  const run = (command: string) => server.handle({ v: 1, op: 'pretool', token, payload: { session_id: 'main-id', tool_name: 'Bash', tool_use_id: `a${++n}`, tool_input: { command }, cwd: home } }, new AbortController().signal);
  const pending = async () => {
    for (let i = 0; i < 500; i++) {
      const row = store.db.prepare("SELECT * FROM approvals WHERE status='pending' ORDER BY createdAt DESC LIMIT 1").get() as { id: string } | undefined;
      if (row) return row;
      await delay(2);
    }
    throw new Error('no approval');
  };
  const file = join(home, 'f.json');
  writeFileSync(file, JSON.stringify({ steps: [fanout(['codex'])] }));
  const kept = run('aiw flow run f.json');
  assert.ok(store.decideApproval((await pending()).id, 'approve', 'owner', 'owner'));
  assert.equal((await kept).decision, 'allow');
  const changed = run('aiw flow run f.json');
  const row = await pending();
  writeFileSync(file, JSON.stringify({ steps: [fanout(['codex', 'nobody'])] }));
  assert.ok(store.decideApproval(row.id, 'approve', 'owner', 'owner'));
  assert.deepEqual(await changed, { decision: 'deny', reason: DISPATCH_CHANGED, result: 'dispatch-changed', executed: false });
});
