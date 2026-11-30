import { setSourceNoPrivate } from '../src/security/privacy-state.ts';
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { catalogFixture } from './catalog-fixture.ts';
import type { Catalog, Pick } from '../src/agents/types.ts';
import { pickKey } from '../src/agents/catalog.ts';
import { transportName } from '../src/agents/aiw-table.ts';
import { policy, setPause, writePolicy } from '../src/team/policy.ts';
import { AgentHookServer } from '../src/agent/hook-server.ts';
import { buildGuard } from '../src/agent/guard.ts';
import { hashAgentToken } from '../src/agent/token.ts';
import { dispatchAdmission } from '../src/agent/hook-dispatch.ts';
import { setPrivacyMask } from '../src/security/outbound.ts';
import { registerRoster } from '../src/team/context.ts';

const pick = (account: string, model: string): Pick => ({ agent: 'codex', account, model } as unknown as Pick);
const pFirst = pick('first', 'claude-opus-5-5'), pBackup = pick('backup', 'claude-opus-5-5');
const pLast = pick('last', 'claude-opus-5-5'), pLead = pick('lead', 'gpt-6.1-sol');
const catalog: Catalog = { codex: { label: 'Codex', runner: 'codex', accounts: Object.fromEntries(['first', 'backup', 'last', 'lead'].map(name => [name,
  { label: name, cost: 'subscription', private: true, models: [{ id: name === 'lead' ? 'gpt-6.1-sol' : 'claude-opus-5-5', label: name }] }])) } };

function fixture(t: TestContext, owner = false) {
  const f = catalogFixture(t, { catalog, main: pLead, configAiw: false,
    aliases: { first: pFirst, backup: pBackup, last: pLast, lead: pLead },
    lanes: { change: { primary: { kind: 'pick', pick: pFirst }, backups: [pBackup, pLast] },
      check: { primary: { kind: 'pick', pick: pBackup }, backups: [] },
      research: { primary: { kind: 'self' }, backups: [] } },
    aiw: { seats: {}, fallback: {} } });
  const { home, store, seats } = f, token = 'b'.repeat(64);
  const publicPath = join(home, 'seats.json'), aiwConfig = join(home, 'seats.local.json'), brief = join(home, 'brief.md');
  const row = (name: string, p: Pick) => ({ kind: 'cli', adapter: 'codex', model: p.model, agent_pick: pickKey(p), argv_rw: ['write'], argv_ro: ['read'], provider: name, disabled: false });
  const aliasRows: [string, Record<string, unknown>][] = ['first', 'backup', 'last', 'lead']
    .map(name => [name, { model: name === 'lead' ? 'gpt-6.1-sol' : 'claude-opus-5-5', provider: name, disabled: false }]);
  const transportRows: [string, Record<string, unknown>][] = Object.entries({ first: pFirst, backup: pBackup, last: pLast, lead: pLead })
    .flatMap(([name, p]) => (['rw', 'ro', 'text'] as const).map(use => [transportName(p, use), row(name, p)] as [string, Record<string, unknown>]));
  const table: { seats: Record<string, Record<string, unknown>>; fallback: Record<string, string[]> } = {
    seats: Object.fromEntries([...aliasRows, ...transportRows]),
    fallback: { first: ['backup', 'last', 'backup'], backup: ['outside'] } };
  const save = () => writeFileSync(aiwConfig, JSON.stringify(table));
  writeFileSync(publicPath, JSON.stringify({ seats: {}, fallback: { first: ['outside'] } })); save();
  writeFileSync(brief, '检查排序算法的边界条件。');
  const roles = { write: ['first', 'backup', 'last'], review: ['backup'], draft: [] };
  const task = store.createAgentTask({ title: 'T', cwd: home, kind: 'codex', seat: 'lead', model: 'gpt-6.1-sol', effort: null,
    outlet: 'owner', ...(owner ? { ownerText: 'P' } : {}), allow: JSON.stringify({ write: 'first+backup+last', review: null, draft: null }) }, () => 'P', 1);
  const session = store.createAgentSession({ logical: `task:${task.id}`, kind: 'codex', cwd: home, agentName: 'test', tokenHash: hashAgentToken(token) }, 1);
  store.updateAgentSessionIds(session.id, { sessionId: 'session' });
  const logs: string[] = [], deps = { store, seats, aiwConfig, aiwPublicConfig: publicPath, seatRoles: roles, ownerUserId: 'owner', guard: buildGuard({}, [], 1000, { seats: true }),
    now: () => 1000, log: (line: string) => logs.push(line), destination: () => 'owner' };
  const server = new AgentHookServer(deps); let serial = 0;
  const command = (flags = '', seat = 'first') => `aiw ${seat} ${home} 30 ${brief} ${flags}`;
  const run = async (flags = '', seat = 'first', raw = command(flags, seat)) => {
    const result = await server.handle({ v: 1, op: 'pretool', token, payload: { session_id: 'session', tool_name: 'Bash',
      tool_use_id: `call-${++serial}`, cwd: home, tool_input: { command: raw } } }, new AbortController().signal);
    assert.ok(!JSON.stringify(result).includes(token)); assert.ok(!logs.join('\n').includes(token)); return result;
  };
  const guard = (name: 'cross-vendor-review' | 'private-to-trusted', on: boolean) => { const p = policy(store); p.guards[name] = on; writePolicy(store, p, 2); };
  const allow = (names: string) => store.db.prepare('UPDATE agent_tasks SET allow=? WHERE id=?').run(JSON.stringify({ write: names, review: null, draft: null }), task.id);
  return { home, store, config: f.config, seats, task, session, table, save, publicPath, aiwConfig, brief, run, command, guard, allow, roles, deps, logs };
}

test('privacy-mask: 真实 pretool 守卫遮好说明再准入，noPrivate 不再拒绝，公司目录仍生效', async t => {
  const f = fixture(t), key = 'ghp_FAKEfake0123456789abcdefghijklmnop';
  setPrivacyMask(f.home, true);
  writeFileSync(f.brief, key);
  assert.equal((await f.run()).decision, 'allow');
  assert.equal(readFileSync(f.brief, 'utf8'), '[密钥已遮住#1]');
  assert.ok(!f.logs.join('\n').includes(key));
  setSourceNoPrivate(f.store, 'tool:backup', true);
  writeFileSync(f.brief, 'li.wei@acme-corp.cn');
  // a source marked noPrivate no longer refuses the fallback chain.
  assert.equal((await f.run()).decision, 'allow');
  assert.equal((await f.run('--no-fallback')).decision, 'allow');
  registerRoster(f.store, { ...f.config, privacy: { words: [], allow: [], localOnly: [f.home] } });
  assert.match(String((await f.run('--no-fallback')).reason), /不许外发/);
});

test('hook chain: effective local fallback replaces public array, deduplicates in order, never recurses', async t => {
  const f = fixture(t);
  assert.equal((await f.run()).decision, 'allow');
  const result = dispatchAdmission(f.deps, f.session, f.command(), ['first'], undefined, f.task, undefined);
  assert.ok('chains' in result); assert.deepEqual(result.chains.get('first'), ['first', 'backup', 'last']);
  delete (f.table.fallback as Partial<typeof f.table.fallback>).first; f.save();
  assert.match(String((await f.run()).reason), /outside/);
  writeFileSync(f.publicPath, JSON.stringify({ seats: {}, fallback: {} }));
  assert.equal((await f.run()).decision, 'allow', 'missing fallback means only the named seat');
});

test('hook without a configured aiw table refuses unchecked fallback', async t => {
  const f = fixture(t);
  f.deps.aiwConfig = undefined as unknown as string;
  setPause(f.store, `model:${pickKey(pBackup)}`, true, 2);
  assert.equal((await f.run()).decision, 'deny');
  assert.equal((await f.run('--no-fallback')).decision, 'allow');
  f.guard('cross-vendor-review', true);
  assert.equal((await f.run('--ro --no-fallback', 'backup')).decision, 'deny');
});

test('explicit dispatch chains cannot replace the inspected recipient or add unapproved backups', async t => {
  const f = fixture(t); f.allow('first');
  for (const flags of ['--chain backup --no-fallback', '--chain first,backup', '--chain first --chain backup', '--chain first,,backup']) {
    const result = await f.run(flags);
    assert.equal(result.decision, 'deny', flags);
  }
  assert.equal((await f.run('--chain first --no-fallback')).decision, 'allow');
});

test('a review invocation checks maker of backups even outside the review roster', async t => {
  const f = fixture(t); f.table.fallback.backup = ['last']; f.table.seats.last.model = 'gpt-6.1-sol'; f.save();
  f.guard('cross-vendor-review', true);
  assert.equal((await f.run('--ro', 'backup')).decision, 'deny');
});

for (const mode of ['pause', 'source-pause', 'allow'] as const) test(`hook chain refuses ${mode} on a backup, no-fallback only checks primary`, async t => {
  const f = fixture(t);
  if (mode === 'pause') setPause(f.store, `model:${pickKey(pBackup)}`, true, 2);
  if (mode === 'source-pause') setPause(f.store, 'account:codex/backup', true, 2);
  if (mode === 'allow') f.allow('first+last');
  const result = await f.run(); assert.equal(result.decision, 'deny');
  assert.match(String(result.reason), /backup/); assert.match(String(result.reason), /本次拒绝不授权改参数重试/);
  assert.match(String(result.reason), mode === 'allow' ? /能用/ : /停用|暂停/);
  assert.equal((await f.run('--no-fallback')).decision, 'allow');
});

test('hook chain no longer refuses an untrusted or private:false backup for private work', async t => {
  const f = fixture(t);
  f.guard('private-to-trusted', true);
  for (const name of ['first', 'last']) f.store.db.prepare('INSERT INTO source_prefs(source,trusted) VALUES(?,1)').run(`tool:${name}`);
  f.seats.backup.private = false; f.seats.last.private = false;
  assert.equal((await f.run()).decision, 'allow');
  assert.equal((await f.run('--no-fallback')).decision, 'allow');
  // The guard is still stored for the App, but dispatch admission  does not consult it:
  // the private:false backups stay in the admitted chain.
  const admitted = dispatchAdmission(f.deps, f.session, f.command(), ['first'], undefined, f.task, undefined);
  assert.ok('chains' in admitted); assert.deepEqual(admitted.chains.get('first'), ['first', 'backup', 'last']);
});

// `aiw codex`'s real chain lists read-only drafters aiw would only skip on a writing run.
// A read-only/text-only row can still execute as a read-only run on the receiving machine, so
// the backup's maker is checked even for a write dispatch. The backup is in the allow
// list on purpose: the refusal must come from the row mode, not from the allow-list check.
test('hook chain checks read-only and text-only backups that may execute remotely', async t => {
  const f = fixture(t); f.allow('first+backup+last');
  f.guard('cross-vendor-review', true);
  f.table.seats.backup.model = 'gpt-6.1-sol'; f.table.seats.backup.ro_only = true; f.save();
  const readonly = await f.run(); assert.equal(readonly.decision, 'deny');
  assert.match(String(readonly.reason), /把关要换一家，backup/);
  assert.equal((await f.run('--ro')).decision, 'deny', 'a read-only run can land on it, so it is checked');
  (f.table.seats.backup as Record<string, unknown>).ro_only = false;
  Object.assign(f.table.seats.backup, { force_mode: 'text' }); f.save();
  assert.match(String((await f.run()).reason), /把关要换一家，backup/, 'text-only is a read-only row mode too');
  // A writable backup on a write run is not a read-only remote execution, and it stays in the
  // admitted chain (so pause and allow checks still see it).
  delete (f.table.seats.backup as Record<string, unknown>).force_mode; f.save();
  assert.equal((await f.run()).decision, 'allow');
  const admitted = dispatchAdmission(f.deps, f.session, f.command(), ['first'], undefined, f.task, undefined);
  assert.ok('chains' in admitted); assert.deepEqual(admitted.chains.get('first'), ['first', 'backup', 'last']);
});

test('hook chain refuses static disabled backups and temporary breakers do not excuse admission', async t => {
  const f = fixture(t); f.allow('first+backup+last');
  f.table.seats.backup.disabled = true; f.save();
  const disabled = await f.run(); assert.equal(disabled.decision, 'deny');
  assert.match(String(disabled.reason), /backup.*已被停用/);
  f.table.seats.backup.disabled = false; f.save();
  // breaker.json is read by the App's seat status (src/channels/app/seat-status.ts) and the
  // hand-off candidate list (handoff.ts -> seatStatus), not by hook dispatch admission: it
  // neither admits nor refuses here. A breaker does not excuse the checks that do run.
  writeFileSync(join(f.home, 'breaker.json'), JSON.stringify({ backup: { until: Date.now() + 60_000 } }));
  setPause(f.store, `model:${pickKey(pBackup)}`, true, 2);
  assert.match(String((await f.run()).reason), /backup.*已被.*停用/);
  setPause(f.store, `model:${pickKey(pBackup)}`, false, 3);
  assert.equal((await f.run()).decision, 'allow', 'admission does not read breaker.json');
});

test('hook recognizes generated readonly modes on both primary and backup', async t => {
  const f = fixture(t); f.allow('first+backup+last');
  f.guard('cross-vendor-review', true);
  f.table.seats.backup.model = 'gpt-6.1-sol';
  Object.assign(f.table.seats.backup, { force_mode: 'ro' }); f.save();
  const backupOnly = await f.run(); assert.equal(backupOnly.decision, 'deny');
  assert.match(String(backupOnly.reason), /把关要换一家，backup/);
  delete (f.table.seats.backup as Record<string, unknown>).force_mode;
  Object.assign(f.table.seats.first, { force_mode: 'ro' }); f.save();
  // A read-only primary makes the whole run read-only, so the backup is checked as well.
  const primaryOnly = await f.run(); assert.equal(primaryOnly.decision, 'deny');
  assert.match(String(primaryOnly.reason), /把关要换一家，backup/);
  delete (f.table.seats.first as Record<string, unknown>).force_mode; f.save();
  assert.equal((await f.run()).decision, 'allow', 'a write run without a read-only row is not a review run');
});

test('hook chain scans the brief once for untrusted backups even when the primary is private', async t => {
  const f = fixture(t); f.seats.backup.private = false; f.seats.last.private = false;
  assert.equal((await f.run()).decision, 'allow');
  assert.equal(f.logs.filter(line => line.includes('dispatch-scan')).length, 1);
  const secret = 'sk-' + 'A1b2'.repeat(12); writeFileSync(f.brief, `API key: ${secret}`);
  const result = await f.run(); assert.equal(result.decision, 'deny'); assert.match(String(result.reason), /密钥/);
  assert.ok(!JSON.stringify(result).includes(secret)); assert.ok(!f.logs.join('\n').includes(secret));
  assert.equal((await f.run('--no-fallback')).decision, 'allow');
});

for (const model of ['gpt-6.1-sol', 'unverified-model']) test(`hook cross-vendor refuses backup ${model} only for --ro reviewers with guard on`, async t => {
  const f = fixture(t); f.table.seats.backup.model = model; f.save(); f.guard('cross-vendor-review', true);
  const result = await f.run('--ro'); assert.equal(result.decision, 'deny'); assert.match(String(result.reason), /把关要换一家，backup/);
  // --text implies --ro: no way around the check.
  assert.match(String((await f.run('--text')).reason), /把关要换一家，backup/);
  assert.match(String(result.reason), model.startsWith('gpt') ? /和主导同一家/ : /厂商不明/);
  assert.equal((await f.run('--ro --no-fallback')).decision, 'allow');
  assert.equal((await f.run()).decision, 'allow');
  f.roles.review = []; f.store.replaceSeatRoles(f.roles, 4);
  assert.equal((await f.run('--ro')).decision, 'allow');
  f.roles.review = ['backup']; f.guard('cross-vendor-review', false);
  assert.equal((await f.run('--ro')).decision, 'allow');
});

test('hook cross-vendor checks a named reviewer even with --no-fallback, and accepts another maker', async t => {
  const f = fixture(t); f.guard('cross-vendor-review', true);
  assert.equal((await f.run('--ro --no-fallback', 'backup')).decision, 'allow');
  f.table.seats.backup.model = 'gpt-6.1-sol'; f.save();
  assert.match(String((await f.run('--ro --no-fallback', 'backup')).reason), /backup 和主导同一家/);
});

test('hook chain owner exception widens allow, but still checks pause and cross-vendor', async t => {
  const f = fixture(t, true); f.allow('first');
  assert.equal((await f.run()).decision, 'allow');
  setPause(f.store, `model:${pickKey(pBackup)}`, true, 2); assert.match(String((await f.run()).reason), /backup.*停用/);
  setPause(f.store, `model:${pickKey(pBackup)}`, false, 3); f.guard('private-to-trusted', true);
  for (const name of ['first', 'last']) f.store.db.prepare('INSERT INTO source_prefs(source,trusted) VALUES(?,1)').run(`tool:${name}`);
  assert.equal((await f.run()).decision, 'allow', 'source trust no longer refuses the backup ');
  f.guard('private-to-trusted', false); f.guard('cross-vendor-review', true); f.table.seats.backup.model = 'gpt-6.1-sol'; f.save();
  assert.match(String((await f.run('--ro')).reason), /backup 和主导同一家/);
});

test('hook chain flags belong to each invocation, including wrapped shell calls', async t => {
  const f = fixture(t); setPause(f.store, `model:${pickKey(pBackup)}`, true, 2);
  const raw = `${f.command('--no-fallback')}; sh -c '${f.command()}'`;
  assert.match(String((await f.run('', 'first', raw)).reason), /backup/);
});

test('hook chain broken effective table refuses without leaking parser contents; no-fallback retains old check', async t => {
  const f = fixture(t), secret = 'fake-config-secret'; writeFileSync(f.aiwConfig, `{ ${secret}`);
  const result = await f.run(); assert.equal(result.decision, 'deny'); assert.match(String(result.reason), /无法读取派单配置/);
  assert.ok(!JSON.stringify(result).includes(secret)); assert.equal((await f.run('--no-fallback')).decision, 'allow');
  // A broken table is read as far as it goes: no row checks, and the admission digest carries
  // no table digest for a later approval to bind to. Only the named seat is in the chain.
  const admitted = dispatchAdmission(f.deps, f.session, f.command('--no-fallback'), ['first'], undefined, f.task, undefined);
  assert.ok('chains' in admitted); assert.deepEqual(admitted.chains.get('first'), ['first']);
  const digest = JSON.parse(admitted.digest) as Record<string, unknown>;
  assert.deepEqual(Object.keys(digest).sort(), ['chains', 'disabled']);
  assert.equal('config' in digest, false, 'no readable table means no table digest');
});

test('hook chain admits public-base aiw-only backup with the same pause checks', async t => {
  const f = fixture(t); delete f.seats.backup;
  writeFileSync(f.publicPath, JSON.stringify({ seats: { template: { provider: 'backup', model: 'claude-opus-5-5' } }, fallback: {} }));
  const table = { ...f.table, seats: { ...f.table.seats, backup: { base: 'template' } } };
  writeFileSync(f.aiwConfig, JSON.stringify(table));
  f.guard('private-to-trusted', true);
  for (const name of ['first', 'last']) f.store.db.prepare('INSERT INTO source_prefs(source,trusted) VALUES(?,1)').run(`tool:${name}`);
  assert.equal((await f.run()).decision, 'allow', 'source trust no longer refuses the public-base backup ');
  setPause(f.store, 'account:codex/backup', true, 2);
  assert.match(String((await f.run()).reason), /backup.*停用/);
});

test('hook chain lock admission retains configured maker, separate from model maker', t => {
  const f = fixture(t); f.seats.first.maker = 'allowed'; f.seats.backup.maker = 'outside'; f.seats.last.maker = 'allowed';
  const result = dispatchAdmission(f.deps, f.session, f.command(), ['first'], undefined, f.task, { makers: ['allowed'] }, ['first', 'backup', 'last']);
  assert.ok('reason' in result); assert.match(result.reason, /backup.*锁定的厂商/);
});

for (const changed of [false, true]) test(`hook chain personal approval scans once and rechecks its digest (changed=${changed})`, async t => {
  const f = fixture(t); f.seats.backup.private = false; f.seats.last.private = false;
  f.deps.guard.rules.push({ id: 'personal-test', tool: 'Bash', command: 'aiw', label: 'test' });
  const server = new AgentHookServer({ ...f.deps, now: Date.now, privacy: { words: ['owner-private-word'], allow: [] }, pollMs: 1 });
  writeFileSync(f.brief, 'owner-private-word');
  const pending = server.handle({ v: 1, op: 'pretool', token: 'b'.repeat(64), payload: { session_id: 'session', tool_name: 'Bash',
    tool_use_id: 'approve', cwd: f.home, tool_input: { command: f.command() } } }, new AbortController().signal);
  const approval = f.store.db.prepare("SELECT id FROM approvals WHERE status='pending'").get(); assert.ok(approval);
  if (changed) writeFileSync(f.brief, 'owner-private-word changed');
  f.store.decideApproval(String(approval.id), 'approve', 'owner', 'owner');
  const result = await pending;
  assert.equal(result.decision, changed ? 'deny' : 'allow');
  if (changed) assert.match(String(result.reason), /批准之后改过/);
  const scans = f.logs.filter(line => line.includes('dispatch-scan')).map(line => JSON.parse(line));
  assert.equal(scans.length, 2); assert.deepEqual(scans.map(scan => scan.files), [1, 1]);
  assert.deepEqual(scans[0].seats, ['backup', 'last']);
});

test('hook cross-vendor treats an unverified lead as unknown, and follows current review roles', async t => {
  const f = fixture(t); f.guard('cross-vendor-review', true);
  f.store.db.prepare('UPDATE agent_tasks SET lead=? WHERE id=?').run('codex/lead:unverified-lead-model', f.task.id);
  assert.match(String((await f.run('--ro')).reason), /backup.*厂商不明/);
  f.roles.review = []; f.store.replaceSeatRoles(f.roles, 4);
  assert.equal((await f.run('--ro')).decision, 'allow');
});

test('privacy-mask: 图片 attach 通过实际守卫并记事件；noPrivate 不再拦，密钥仍遮', async t => {
  const f = fixture(t); setPrivacyMask(f.home, true);
  for (const source of ['first', 'backup', 'last', 'lead']) f.store.db.prepare('INSERT INTO source_prefs(source,trusted) VALUES (?,0)').run(`tool:${source}`);
  const bytes = Buffer.from('89504e4700ff', 'hex'), image = join(f.home, 'screen.png'); writeFileSync(image, bytes);
  assert.equal((await f.run('--attach screen.png')).decision, 'allow');
  assert.deepEqual(readFileSync(image), bytes);
  assert.equal(f.store.db.prepare("SELECT text FROM conversation_events WHERE key LIKE 'privacy-attachment:%'").get()?.text, '附件未扫描：screen.png');
  setSourceNoPrivate(f.store, 'tool:backup', true);
  assert.equal((await f.run('--attach screen.png')).decision, 'allow');
  assert.equal((await f.run('--no-fallback --attach screen.png')).decision, 'allow');
  setSourceNoPrivate(f.store, 'tool:first', true);
  writeFileSync(f.brief, 'ghp_FAKEfake0123456789abcdefghijklmnop');
  assert.equal((await f.run('--no-fallback --attach screen.png')).decision, 'allow');
  assert.ok(!readFileSync(f.brief, 'utf8').includes('ghp_FAKEfake'));
});

test('cross-maker hook uses the catalog maker for the lead and the runtime candidate', async t => {
  const f = fixture(t, true);
  const agents = structuredClone(f.config.agents!);
  registerRoster(f.store, { ...f.config, agents });
  f.guard('cross-vendor-review', true);
  const candidate = transportName(pBackup, 'ro');
  f.roles.review = ['backup'];
  assert.equal((await f.run('--ro --no-fallback', candidate)).decision, 'allow');
  agents.codex.accounts.lead.models[0].maker = 'custom-maker';
  agents.codex.accounts.backup.models[0].maker = 'custom-maker';
  const refused = await f.run('--ro --no-fallback', candidate);
  assert.equal(refused.decision, 'deny');
  assert.match(String(refused.reason), /把关要换一家/);
});
