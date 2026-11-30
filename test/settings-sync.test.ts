// The owner's settings kept the same on the account's computers (老板 #1294「我是希望所有设置都可以多台同步」):
// watched, sent, the later wins, the same account under another id, what one computer does not have.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { catalogFixture, pickOf } from './catalog-fixture.ts';
import { Handoff, type HandoffDeps } from '../src/computers/handoff.ts';
import { due } from '../src/computers/outbox.ts';
import { bindSettingsSync, divisionSyncIssues, holdSettings, observeSettings, sendOwedSettings, settingsAcked, settingSkips, stampSettings, type SettingsSyncContext } from '../src/computers/settings-sync.ts';
import { pausesAcked, bindPauseSync } from '../src/computers/pause-sync.ts';
import { syncItems } from '../src/settings/sync-items.ts';
import { readTeam } from '../src/agents/team.ts';
import { writeActiveTeam, activePage } from '../src/agents/active-page.ts';
import { changePolicy } from '../src/team/change.ts';
import { policy } from '../src/team/policy.ts';
import { changeHabits, readHabits } from '../src/agent/habits.ts';
import { readConfig } from '../src/config/index.ts';
import { buildGuard } from '../src/agent/guard.ts';
import type { Catalog } from '../src/agents/types.ts';

const model = (id: string, maker: string) => ({ id, label: id, maker });
// The same Claude subscription: `claude` on A (as example-mac-a), `main` on B whose aliases list `claude` (as example-mac-b).
const catalogA = (): Catalog => ({
  'claude-code': { label: 'Claude Code', runner: 'claude', accounts: { claude: { label: 'Claude 订阅', cost: 'subscription', private: true, models: [model('claude-x', 'anthropic'), model('claude-y', 'anthropic')] } } },
  codex: { label: 'Codex', runner: 'codex', accounts: { chatgpt: { label: 'ChatGPT', cost: 'subscription', private: true, models: [model('gpt', 'openai'), model('gpt-b', 'openai')] } } },
  'codex-only-a': { label: 'Codex A', runner: 'codex', template: 'codex', accounts: { solo: { label: 'Only A', cost: 'subscription', private: true, models: [model('gpt-a', 'openai')] } } },
} as unknown as Catalog);
const catalogB = (): Catalog => ({
  'claude-code': { label: 'Claude Code', runner: 'claude', accounts: { main: { label: 'Claude 订阅', cost: 'subscription', private: true, aliases: ['claude'], models: [model('claude-x', 'anthropic'), model('claude-y', 'anthropic')] } } },
  codex: { label: 'Codex', runner: 'codex', accounts: { chatgpt: { label: 'ChatGPT', cost: 'subscription', private: true, models: [model('gpt', 'openai'), model('gpt-b', 'openai')] } } },
} as unknown as Catalog);
const tools = { version: 1 as const, capabilities: ['tool-templates-v1'], tools: {
  'claude-code': { kind: 'cli', adapter: 'claude', argv_rw: ['write'], argv_ro: ['read'] },
  codex: { kind: 'cli', adapter: 'codex', argv_rw: ['write'], argv_ro: ['read'] },
  'codex-only-a': { kind: 'cli', adapter: 'codex', argv_rw: ['write'], argv_ro: ['read'] },
} };

function pair(t: TestContext) {
  const a = catalogFixture(t, { catalog: catalogA(), main: pickOf('claude-code', 'claude', 'claude-x'), tools, configExtra: { app: { port: 47001 } } });
  const b = catalogFixture(t, { catalog: catalogB(), main: pickOf('claude-code', 'main', 'claude-x'), tools, configExtra: { app: { port: 47002 } } });
  const macRoot = mkdtempSync(join(tmpdir(), 'heya-heya-')), previous = process.env.HEYA_CONFIG_DIR;
  const mac = { A: join(macRoot, 'a'), B: join(macRoot, 'b') };
  mkdirSync(mac.A); mkdirSync(mac.B);
  t.after(() => { rmSync(macRoot, { recursive: true, force: true }); if (previous === undefined) delete process.env.HEYA_CONFIG_DIR; else process.env.HEYA_CONFIG_DIR = previous; });
  // Each side's ~/.config/heya: set while that side reads or writes (the tests run one computer at a time).
  const on = <T>(side: 'A' | 'B', run: () => T): T => { const before = process.env.HEYA_CONFIG_DIR; process.env.HEYA_CONFIG_DIR = mac[side]; try { return run(); } finally { process.env.HEYA_CONFIG_DIR = before; } };
  const logs: string[] = [];
  const ctx = (f: typeof a, self: 'A' | 'B') => (): SettingsSyncContext => ({ self, items: syncItems({ store: f.store, home: f.heyaHome, config: () => readConfig(f.heyaHome) }), log: line => logs.push(`${self} ${line}`) });
  const ctxA = ctx(a, 'A'), ctxB = ctx(b, 'B');
  bindSettingsSync(a.store, ctxA); bindSettingsSync(b.store, ctxB);
  bindPauseSync(a.store, () => ({ self: 'A', catalog: catalogA() })); bindPauseSync(b.store, () => ({ self: 'B', catalog: catalogB() }));
  const deps = (f: typeof a): Omit<HandoffDeps, 'send'> => ({ store: f.store, heyaHome: f.heyaHome, kinds: ['codex'], now: () => 1,
    taskDir: () => f.heyaHome, log() {}, outlet: () => 'app', poke() {}, taskAction: async () => {}, policy: () => buildGuard({}, [], 60000) });
  let hb: Handoff;
  const takes = { A: true, B: true };
  // As computers/index.ts sends: held from one that does not take settings; acked only when named.
  const post = (from: typeof a, to: () => Handoff, name: 'A' | 'B', peer: 'A' | 'B') => async (_peer: string, all: Parameters<HandoffDeps['send']>[1]) => {
    const envelopes = holdSettings(from.store.db, peer, all, takes[peer]);
    if (!envelopes.length) return [];
    const body = on(peer, () => to().inbox(name, { envelopes }).body) as { stored: string[]; pauses?: string[] };
    pausesAcked(from.store.db, peer, body.pauses ?? []); settingsAcked(from.store.db, peer, body.pauses ?? []);
    return body.stored;
  };
  const ha = new Handoff({ ...deps(a), send: post(a, () => hb, 'A', 'B') });
  hb = new Handoff({ ...deps(b), send: post(b, () => ha, 'B', 'A') });
  let clock = 1_000;
  const round = async (side: 'A' | 'B') => {
    const [f, c, h, peer] = side === 'A' ? [a, ctxA, ha, 'B'] as const : [b, ctxB, hb, 'A'] as const;
    on(side, () => { observeSettings(f.store, c(), clock += 10); sendOwedSettings(f.store, [peer], c(), clock); });
    await h.tick();
  };
  const settle = async () => { for (let i = 0; i < 3; i++) { await round('A'); await round('B'); } };
  const save = (f: typeof a, body: Record<string, unknown>) => writeActiveTeam(f.store, f.config, { rev: activePage(f.store, f.config).rev, ...body });
  return { a, b, logs, on, mac, settle, round, save, ctxA, ctxB, takes, tick: () => clock += 10 };
}

test('settings sync: what is there when it is installed is only noted; a change after it follows, both ways, and is not echoed', async t => {
  const { a, b, settle, save, logs } = pair(t);
  await settle();
  assert.deepEqual(due(a.store.db, 'B'), []);
  assert.equal(readTeam(b.store, catalogB()).hand.change.primary.kind, 'self', 'nothing sent at first sight');
  save(a, { lanes: { change: { primary: { kind: 'pick', pick: pickOf('codex', 'chatgpt', 'gpt') }, backups: [pickOf('claude-code', 'claude', 'claude-y')] } } });
  await settle();
  const lane = readTeam(b.store, catalogB()).hand.change;
  assert.deepEqual(lane.primary, { kind: 'pick', pick: pickOf('codex', 'chatgpt', 'gpt') });
  assert.deepEqual(lane.backups, [pickOf('claude-code', 'main', 'claude-y')], 'A\'s claude is B\'s main');
  assert.ok(logs.some(line => line.startsWith('B computers: setting team:lane:change from A')), logs.join('\n'));
  // And back: B's `main` is A's `claude` (B says main is also known as claude).
  save(b, { main: pickOf('claude-code', 'main', 'claude-y') });
  await settle();
  assert.deepEqual(readTeam(a.store, catalogA()).main, pickOf('claude-code', 'claude', 'claude-y'));
  assert.deepEqual(due(a.store.db, 'B'), []); assert.deepEqual(due(b.store.db, 'A'), [], 'nothing left or echoed');
});

test('settings sync: what the other does not have is left out and said; the item is not undone there', async t => {
  const { a, b, settle, save } = pair(t);
  await settle();
  save(a, { lanes: { check: { primary: { kind: 'pick', pick: pickOf('codex', 'chatgpt', 'gpt-b') }, backups: [pickOf('codex-only-a', 'solo', 'gpt-a'), pickOf('codex', 'chatgpt', 'gpt')] } } });
  save(a, { lanes: { research: { primary: { kind: 'pick', pick: pickOf('codex-only-a', 'solo', 'gpt-a') }, backups: [] } } });
  await settle();
  const team = readTeam(b.store, catalogB());
  assert.deepEqual(team.hand.check.backups, [pickOf('codex', 'chatgpt', 'gpt')], 'the backup B lacks is dropped, the rest kept');
  assert.equal(team.hand.research.primary.kind, 'self', 'a first choice B lacks leaves the lane as it was');
  assert.deepEqual(settingSkips(b.store.db).map(row => [row.key, row.what]), [['team:lane:check', 'codex-only-a/solo'], ['team:lane:research', 'codex-only-a/solo']]);
  assert.deepEqual(divisionSyncIssues(b.store.db), [
    { origin: 'A', labels: ['Codex A · Only A'] }, { origin: 'A', labels: ['Codex A · Only A'] },
  ]);
  // A change made on B afterwards clears the note (and goes to A as B's).
  save(b, { lanes: { research: { primary: { kind: 'pick', pick: pickOf('codex', 'chatgpt', 'gpt') }, backups: [] } } });
  await settle();
  assert.deepEqual(settingSkips(b.store.db).map(row => row.key), ['team:lane:check']);
  assert.deepEqual(readTeam(a.store, catalogA()).hand.research.primary, { kind: 'pick', pick: pickOf('codex', 'chatgpt', 'gpt') });
});

test('settings sync: guard, habits, the Mac\'s own preferences and skill switches follow', async t => {
  const { a, b, settle, on, mac } = pair(t);
  for (const f of [a, b]) { mkdirSync(join(f.heyaHome, 'skills', 'notes'), { recursive: true }); writeFileSync(join(f.heyaHome, 'skills', 'notes', 'SKILL.md'), '---\nname: notes\ndescription: x\n---\n'); }
  writeFileSync(join(mac.B, 'task-page.json'), JSON.stringify({ folded: true }));
  await settle();
  changePolicy(a.store, { guard: 'cross-vendor-review', enabled: true }, 'latest', 5_000);
  changeHabits(a.heyaHome, () => '回复用中文');
  writeFileSync(join(mac.A, 'theme'), 'indigo\n'); writeFileSync(join(mac.A, 'language'), 'en\n'); writeFileSync(join(mac.A, 'shortcuts.json'), '{"newTask":"cmd+n"}');
  writeFileSync(join(mac.A, 'task-page.json'), JSON.stringify({ showTerminal: true }));
  writeFileSync(join(a.heyaHome, 'skills', '.off'), '["notes"]');
  await settle();
  assert.equal(policy(b.store).guards['cross-vendor-review'], true);
  assert.equal(readHabits(b.heyaHome), '回复用中文');
  assert.equal(readFileSync(join(mac.B, 'theme'), 'utf8').trim(), 'indigo');
  assert.equal(readFileSync(join(mac.B, 'language'), 'utf8').trim(), 'en');
  assert.equal(readFileSync(join(mac.B, 'shortcuts.json'), 'utf8').trim(), '{"newTask":"cmd+n"}');
  assert.deepEqual(JSON.parse(readFileSync(join(mac.B, 'task-page.json'), 'utf8')), { folded: true, showTerminal: true }, 'B\'s other task-page choices stay');
  assert.deepEqual(JSON.parse(readFileSync(join(b.heyaHome, 'skills', '.off'), 'utf8')), ['notes']);
  // Back to following macOS on B: the file goes on A too.
  rmSync(join(mac.B, 'language'));
  await settle();
  on('A', () => assert.throws(() => readFileSync(join(mac.A, 'language'))));
});

test('settings sync: the later change wins, and the push sets the other as this one', async t => {
  const { a, b, settle, round, save, ctxA, tick } = pair(t);
  await settle();
  save(b, { lanes: { change: { primary: { kind: 'pick', pick: pickOf('codex', 'chatgpt', 'gpt-b') }, backups: [] } } });
  await round('B');
  save(a, { lanes: { change: { primary: { kind: 'pick', pick: pickOf('codex', 'chatgpt', 'gpt') }, backups: [] } } });
  await settle();
  // Both changed while apart: the one seen later (A's, observed after B's) is on both.
  assert.deepEqual(readTeam(b.store, catalogB()).hand.change.primary, { kind: 'pick', pick: pickOf('codex', 'chatgpt', 'gpt') });
  assert.deepEqual(readTeam(a.store, catalogA()).hand.change.primary, { kind: 'pick', pick: pickOf('codex', 'chatgpt', 'gpt') });
  // B differs in what was there at install (never sent): A's push sets B as A.
  changePolicy(b.store, { guard: 'cross-vendor-review', enabled: true }, 'latest', 5_000);
  b.store.prepare("UPDATE setting_clock SET at=0, seen=? WHERE key='team:guards'").run(JSON.stringify({ 'cross-vendor-review': true }));
  assert.ok(stampSettings(a.store, ctxA().items, tick()) >= 10);
  await settle();
  assert.equal(policy(b.store).guards['cross-vendor-review'], false);
});

test('settings sync: none to a computer that does not take them, sent once it does; one acked unread is owed again', async t => {
  const { a, b, settle, takes, ctxA, tick } = pair(t);
  await settle();
  takes.B = false;
  changePolicy(a.store, { guard: 'cross-vendor-review', enabled: true }, 'latest', 5_000);
  await settle();
  assert.equal(policy(b.store).guards['cross-vendor-review'], false);
  assert.deepEqual(due(a.store.db, 'B'), [], 'held back, out of the outbox');
  takes.B = true;
  await settle();
  assert.equal(policy(b.store).guards['cross-vendor-review'], true);
  // An older heya answers `stored` only: not named, so owed again once it is out of the outbox.
  changePolicy(a.store, { guard: 'cross-vendor-review', enabled: false }, 'latest', 6_000);
  observeSettings(a.store, ctxA(), tick()); sendOwedSettings(a.store, ['B'], ctxA(), tick());
  const [sent] = due(a.store.db, 'B');
  a.store.prepare('DELETE FROM computer_outbox WHERE id=?').run(sent!.id); // acked by an older heya, unread
  assert.equal(sendOwedSettings(a.store, ['B'], ctxA(), tick()), 1);
});

test('settings sync: a switch of the same account under another id follows (claude on one, main on the other)', async t => {
  const { a, b } = pair(t);
  const { sendOwedPauses } = await import('../src/computers/pause-sync.ts');
  const { setPause } = await import('../src/team/policy.ts');
  const deps = (f: typeof a, to: () => Handoff, name: string, peer: string): HandoffDeps => ({ store: f.store, heyaHome: f.heyaHome, kinds: ['codex'], now: () => 1,
    taskDir: () => f.heyaHome, log() {}, outlet: () => 'app', poke() {}, taskAction: async () => {}, policy: () => buildGuard({}, [], 60000),
    send: async (_p, envelopes) => { const body = to().inbox(name, { envelopes }).body as { stored: string[]; pauses?: string[] }; pausesAcked(f.store.db, peer, body.pauses ?? []); return body.stored; } });
  let hb: Handoff;
  const ha = new Handoff(deps(a, () => hb, 'A', 'B')); hb = new Handoff(deps(b, () => ha, 'B', 'A'));
  const paused = (f: typeof a) => (f.store.db.prepare("SELECT target FROM pauses WHERE target LIKE 'account:%' OR target LIKE 'model:%' ORDER BY target").all() as { target: string }[]).map(row => row.target);
  setPause(b.store, 'account:claude-code/main', true, 1_000);
  sendOwedPauses(b.store, ['A'], { self: 'B', catalog: catalogB() }, 1); await hb.tick();
  assert.deepEqual(paused(a), ['account:claude-code/claude'], 'B says its main is also known as claude');
  setPause(a.store, 'account:claude-code/claude', false, 2_000);
  setPause(a.store, 'model:claude-code/claude:claude-y@high', true, 2_000);
  sendOwedPauses(a.store, ['B'], { self: 'A', catalog: catalogA() }, 1); await ha.tick();
  assert.deepEqual(paused(b), ['model:claude-code/main:claude-y@high']);
});

test('settings sync: rules follow as picks, an old seat name as it is, and one naming only what is missing stays out', async t => {
  const { a, b, settle } = pair(t);
  const { transportName } = await import('../src/agents/aiw-table.ts');
  await settle();
  const now = 5_000, put = a.store.prepare('INSERT INTO team_rules(kind,lane,seats,origin,updatedAt,position) VALUES(?,?,?,?,?,?)');
  put.run('改前端', 'write', JSON.stringify([transportName(pickOf('claude-code', 'claude', 'claude-x'), 'rw')]), 'typed', now, 0);
  put.run('查账', 'review', JSON.stringify(['model-one-seat', 'codex/chatgpt:gpt']), 'typed', now, 1);
  put.run('只有 A', 'draft', JSON.stringify(['codex-only-a/solo:gpt-a']), 'typed', now, 2);
  await settle();
  assert.deepEqual(policy(b.store).rules.map(rule => [rule.kind, rule.lane, rule.seats]), [
    ['改前端', 'write', ['claude-code/main:claude-x']],
    ['查账', 'review', ['model-one-seat', 'codex/chatgpt:gpt']],
  ]);
  assert.ok(settingSkips(b.store.db).some(row => /只有 A/.test(row.what)), JSON.stringify(settingSkips(b.store.db)));
  // A rule changed and one deleted on B: A follows, and keeps its own that B could not take.
  b.store.prepare("UPDATE team_rules SET seats=? WHERE kind='查账'").run(JSON.stringify(['codex/chatgpt:gpt-b']));
  b.store.prepare("DELETE FROM team_rules WHERE kind='改前端'").run();
  await settle();
  assert.deepEqual(policy(a.store).rules.map(rule => [rule.kind, rule.seats]), [['查账', ['codex/chatgpt:gpt-b']], ['只有 A', ['codex-only-a/solo:gpt-a']]]);
});

test('settings sync: a computer that takes settings but not switches still gets the settings (review #442)', async t => {
  const { a, ctxA, tick } = pair(t);
  const { sendChecked } = await import('../src/computers/pause-sync.ts');
  observeSettings(a.store, ctxA(), tick());
  changePolicy(a.store, { guard: 'cross-vendor-review', enabled: true }, 'latest', 5_000);
  observeSettings(a.store, ctxA(), tick()); sendOwedSettings(a.store, ['B'], ctxA(), tick());
  const posted: string[] = [];
  // As computers/index.ts sends: settings checked by settings-sync-v1, the switches' check (false here) only holds switches.
  await sendChecked(a.store.db, 'B', holdSettings(a.store.db, 'B', due(a.store.db, 'B'), true), () => false, async () => 'session',
    async (_s, envelopes) => { posted.push(...envelopes.map(e => String(e.kind))); return []; });
  assert.deepEqual(posted, ['setting']);
});

test('settings sync: a small model on a relay account this computer does not have is left, and said on division (review #442 v2)', async t => {
  const { a, b, settle } = pair(t);
  await settle();
  const path = join(a.heyaHome, 'config.json'), raw = JSON.parse(readFileSync(path, 'utf8'));
  writeFileSync(path, JSON.stringify({ ...raw, app: { ...raw.app, suggest: { account: 'relay-x' } } }));
  await settle();
  assert.equal(JSON.parse(readFileSync(join(b.heyaHome, 'config.json'), 'utf8')).app?.suggest, undefined, 'B still on auto');
  assert.ok(activePage(b.store, b.config).syncSkipped.includes('小模型账号 relay-x'));
});

test('settings sync: a small model on the same relay named otherwise here follows, by the provider uid (review #442 v3)', async t => {
  const { a, b, settle } = pair(t);
  const { keyCommand } = await import('../src/providers/keychain-command.ts');
  const relay = (provider: string) => ({ kind: 'api', agent: 'claude', label: 'Relay', baseUrl: 'https://relay.example.invalid', apiKeyCommand: keyCommand(provider), provider, smallModel: 'small-x' });
  const setup = (home: string, name: string, provider: string) => {
    const path = join(home, 'config.json'), raw = JSON.parse(readFileSync(path, 'utf8'));
    writeFileSync(path, JSON.stringify({ ...raw, providers: { [provider]: { name: 'Relay', keyMasked: '***', endpoints: { anthropic: 'https://relay.example.invalid' } } }, accounts: { ...raw.accounts, [name]: relay(provider) } }));
  };
  setup(a.heyaHome, 'api-2', 'prov-a'); setup(b.heyaHome, 'api', 'prov-b');
  // The same relay on both, under each computer's own provider id (as provider sync leaves them).
  const { ProviderSync } = await import('../src/providers/sync.ts');
  const values = { def: { name: 'Relay', endpoints: { anthropic: 'https://relay.example.invalid' } }, key: { keyRev: 'r1', keyMasked: '***' }, agents: ['claude'], disabled: { claude: false }, catalog: [], deleted: false } as never;
  const x = new ProviderSync(a.heyaHome, 'dev-a'), first = x.local('prov-a', values);
  const y = new ProviderSync(b.heyaHome, 'dev-b'); y.merge(x.snapshot()); y.map(first.uid, 'prov-b'); y.markApplied(first);
  await settle();
  const { setSmallModel } = await import('../src/settings/small-model.ts');
  setSmallModel(a.heyaHome, 'api-2');
  await settle();
  assert.deepEqual(JSON.parse(readFileSync(join(b.heyaHome, 'config.json'), 'utf8')).app?.suggest, { account: 'api' });
  assert.deepEqual(settingSkips(b.store.db).filter(row => row.key === 'small-model'), []);
});

test('settings sync: a backup whose model this computer does not list is dropped, the rest written; such a first choice leaves the lane (after #1294 rollout)', async t => {
  const { a, b, settle, save } = pair(t);
  // A lists gpt-c under codex/chatgpt, B does not (as gpt-6.2-sol on example-mac-a, not on example-mac-b).
  const path = join(a.heyaHome, 'config.json'), raw = JSON.parse(readFileSync(path, 'utf8'));
  raw.agents.codex.accounts.chatgpt.models.push(model('gpt-c', 'openai')); writeFileSync(path, JSON.stringify(raw));
  const config = readConfig(a.heyaHome);
  await settle();
  writeActiveTeam(a.store, config, { rev: activePage(a.store, config).rev, lanes: { change: { primary: { kind: 'pick', pick: pickOf('codex', 'chatgpt', 'gpt') }, backups: [pickOf('codex', 'chatgpt', 'gpt-c'), pickOf('codex', 'chatgpt', 'gpt-b')] } } });
  await settle();
  let team = readTeam(b.store, catalogB());
  assert.deepEqual(team.hand.change.primary, { kind: 'pick', pick: pickOf('codex', 'chatgpt', 'gpt') });
  assert.deepEqual(team.hand.change.backups, [pickOf('codex', 'chatgpt', 'gpt-b')]);
  assert.deepEqual(settingSkips(b.store.db).map(row => [row.key, row.what]), [['team:lane:change', 'codex/chatgpt 的 gpt-c']]);
  // A first choice B does not list: B's lane stays as it was, and says so.
  writeActiveTeam(a.store, config, { rev: activePage(a.store, config).rev, lanes: { change: { primary: { kind: 'pick', pick: pickOf('codex', 'chatgpt', 'gpt-c') }, backups: [] } } });
  await settle();
  team = readTeam(b.store, catalogB());
  assert.deepEqual(team.hand.change.backups, [pickOf('codex', 'chatgpt', 'gpt-b')], 'untouched');
  assert.deepEqual(settingSkips(b.store.db).map(row => [row.key, row.what]), [['team:lane:change', 'codex/chatgpt 的 gpt-c']]);
  void save;
});
