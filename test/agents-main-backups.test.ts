// Main's backups: main keeps a first choice and an ordered list of backups, written by
// PUT /app/agents/team (mainBackups), and the old config agent.fallbackSeat moves into the list once.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { catalogFixture } from './catalog-fixture.ts';
import { activePage, writeActiveTeam } from '../src/agents/active-page.ts';
import { bindActiveConfig } from '../src/agents/compat.ts';
import { FALLBACK_SEAT_MIGRATED, mainBackupLabel, pickMetered, usableMainBackups } from '../src/agents/main-backups.ts';
import { pickKey } from '../src/agents/catalog.ts';
import { readTeam } from '../src/agents/team.ts';
import { readConfig } from '../src/config/index.ts';
import type { Catalog, Pick } from '../src/agents/types.ts';

const pick = (agent: string, account: string, model: string): Pick => ({ agent, account, model } as unknown as Pick);
const main = pick('claude-code', 'sub', 'claude-x');
const sol = pick('codex-sol', 'chatgpt', 'gpt-sol');
const codex = pick('codex-main', 'chatgpt', 'gpt-main');
const metered = pick('claude-code-other', 'key', 'deepseek-y');
const catalog: Catalog = {
  'claude-code': { label: 'Claude Code', runner: 'claude', accounts: { sub: { label: 'Claude 订阅', cost: 'subscription', private: true,
    models: [{ id: 'claude-x', label: 'Claude X', maker: 'anthropic' }, { id: 'claude-y', label: 'Claude Y', maker: 'anthropic' }] } } },
  'codex-main': { label: 'Codex', runner: 'codex', template: 'codex-main', accounts: { chatgpt: { label: 'ChatGPT', cost: 'subscription', private: true,
    models: [{ id: 'gpt-main', label: 'GPT 主', maker: 'openai' }] } } },
  'codex-sol': { label: 'Codex Sol', runner: 'codex', template: 'codex-sol', accounts: { chatgpt: { label: 'ChatGPT', cost: 'subscription', private: true,
    models: [{ id: 'gpt-sol', label: 'GPT Sol', maker: 'openai' }] } } },
  'claude-code-other': { label: 'Claude Code（另一账号）', runner: 'claude', template: 'claude-code-other', accounts: { key: { label: '另一把钥匙', cost: 'metered', private: true,
    models: [{ id: 'deepseek-y', label: 'DeepSeek Y', maker: 'deepseek' }] } } },
  pi: { label: 'pi', runner: 'aiw', template: 'pi', accounts: { free: { label: '免费', cost: 'free', private: false,
    models: [{ id: 'model-one', label: 'Model One' }] } } },
};
const tools = { version: 1 as const, capabilities: ['tool-templates-v1'], tools: {
  'claude-code': { kind: 'cli', adapter: 'claude', argv_rw: ['write'], argv_ro: ['read'] },
  'codex-main': { kind: 'cli', adapter: 'codex', argv_rw: ['write'], argv_ro: ['read'] },
  'codex-sol': { kind: 'cli', adapter: 'codex', argv_rw: ['write'], argv_ro: ['read'] },
  'claude-code-other': { kind: 'cli', adapter: 'claude', argv_rw: ['write'], argv_ro: ['read'] },
  pi: { kind: 'cli', argv_rw: ['write'], argv_ro: ['read'] },
} };
// The old seat name the owner wrote in agent.fallbackSeat is an alias of the catalog's pick.
const setup = (t: TestContext) => catalogFixture(t, { catalog, main, aliases: { codex: sol, other: metered }, tools });
const save = (f: ReturnType<typeof setup>, body: Record<string, unknown>) => writeActiveTeam(f.store, f.config, { rev: activePage(f.store, f.config).rev, ...body });
const refused = (f: ReturnType<typeof setup>, backups: Pick[], pattern: RegExp) => {
  const before = JSON.stringify(f.store.prepare('SELECT * FROM agent_choice ORDER BY key').all());
  assert.throws(() => save(f, { mainBackups: backups }), (error: Error & { status?: number }) => error.status === 422 && pattern.test(error.message), String(pattern));
  assert.equal(JSON.stringify(f.store.prepare('SELECT * FROM agent_choice ORDER BY key').all()), before, 'nothing written');
};
// Put agent.fallbackSeat into config.json as an old install had it, and start again (what the daemon does).
// `old`: the database is from before ④c1 (the fixture's own first start already marked it migrated, #196).
const restart = (f: ReturnType<typeof setup>, fallbackSeat?: string, old = false) => {
  if (old) f.store.prepare('DELETE FROM metadata WHERE key=?').run(FALLBACK_SEAT_MIGRATED);
  const path = join(f.heyaHome, 'config.json'), raw = JSON.parse(readFileSync(path, 'utf8'));
  raw.agent = { ...raw.agent, ...(fallbackSeat === undefined ? {} : { fallbackSeat }) }; writeFileSync(path, JSON.stringify(raw));
  const config = readConfig(f.heyaHome); bindActiveConfig(f.store, config); return config;
};

test('main backups: an old store has main alone, so no backups; first choice and two backups read back in order', t => {
  const f = setup(t);
  assert.equal(f.store.prepare("SELECT 1 FROM agent_choice WHERE key='main:backups'").get(), undefined, 'the old store has no row');
  assert.deepEqual(readTeam(f.store, f.config.agents!).mainBackups, []);
  assert.deepEqual(activePage(f.store, f.config).team.mainBackups, []);
  const page = save(f, { main, mainBackups: [sol, metered] });
  assert.deepEqual(page.team.mainBackups, [sol, metered], 'a metered backup may be saved');
  assert.deepEqual(readTeam(f.store, f.config.agents!).mainBackups, [sol, metered]);
  assert.deepEqual(JSON.parse(String(f.store.prepare("SELECT value FROM agent_choice WHERE key='main:backups'").get()!.value)), [sol, metered]);
  assert.deepEqual(save(f, { mainBackups: [metered, sol] }).team.mainBackups, [metered, sol], 'reordered');
  assert.deepEqual(save(f, { mainBackups: [sol] }).team.mainBackups, [sol], 'one dropped');
  // A lane write leaves them alone.
  assert.deepEqual(save(f, { lanes: { change: { primary: { kind: 'pick', pick: codex }, backups: [] } } }).team.mainBackups, [sol]);
});

test('main backups: a duplicate, main itself, a paused or an aiw pick is refused in Chinese; not a pick is a 400', t => {
  const f = setup(t);
  refused(f, [sol, sol], /主 Agent.*放了两次/);
  refused(f, [main], /主 Agent.*就是首选/);
  refused(f, [pick('pi', 'free', 'model-one')], /主 Agent.*不能做主 Agent/);
  f.store.prepare("INSERT INTO pauses VALUES('account:codex-sol/chatgpt',1)").run();
  refused(f, [sol], /主 Agent.*暂停/);
  assert.throws(() => save(f, { mainBackups: [{ kind: 'self' }] }), (error: Error & { status?: number }) => error.status === 400);
  assert.throws(() => save(f, { mainBackups: 'codex' }), (error: Error & { status?: number }) => error.status === 400);
  // Changing main onto a backup is refused too: the App drops it from the list first.
  save(f, { mainBackups: [metered] });
  assert.throws(() => save(f, { main: metered }), /就是首选/);
  assert.deepEqual(save(f, { main: metered, mainBackups: [] }).team.main, metered);
});

test('main backups: the router is offered the usable ones in order, never a paused one or one on main\'s own account', t => {
  const f = setup(t);
  save(f, { mainBackups: [pick('claude-code', 'sub', 'claude-y'), metered, sol, codex] });
  f.store.prepare("INSERT INTO pauses VALUES('agent:claude-code-other',1)").run();
  assert.deepEqual(usableMainBackups(f.store, f.config.agents!), [pickKey(sol), pickKey(codex)]);
  // Billed by use is asked about before it takes over: told by its account's cost.
  assert.deepEqual([metered, sol, main].map(p => pickMetered(catalog, pickKey(p))), [true, false, false]);
  assert.equal(pickMetered(catalog, 'no-such-seat'), false);
});

test('main backups: agent.fallbackSeat moves in first once, its value kept; later starts neither move it again nor read it', t => {
  const f = setup(t);
  save(f, { mainBackups: [codex] });
  const config = restart(f, 'codex', true);
  assert.deepEqual(readTeam(f.store, config.agents!).mainBackups, [sol, codex], 'the seat name maps through its alias, first in the list');
  assert.equal(config.agent!.fallbackSeat, undefined, 'the router reads the list, not the config');
  const kept = JSON.parse(String(f.store.prepare('SELECT value FROM metadata WHERE key=?').get(FALLBACK_SEAT_MIGRATED)!.value));
  assert.equal(kept.value, 'codex'); assert.equal(kept.pick, pickKey(sol)); assert.equal(typeof kept.at, 'number');
  // The owner drops it afterwards, and changes the config: nothing comes back.
  save(f, { mainBackups: [codex] });
  restart(f, 'other');
  assert.deepEqual(readTeam(f.store, config.agents!).mainBackups, [codex]);
  assert.equal(JSON.parse(String(f.store.prepare('SELECT value FROM metadata WHERE key=?').get(FALLBACK_SEAT_MIGRATED)!.value)).value, 'codex');
});

test('main backups: a fallbackSeat already in the list stays where it is; one that maps to nothing is logged and skipped', t => {
  const f = setup(t);
  save(f, { mainBackups: [codex, sol] });
  restart(f, 'codex', true);
  assert.deepEqual(readTeam(f.store, f.config.agents!).mainBackups, [codex, sol]);

  const g = setup(t), errors: string[] = [], log = console.error;
  console.error = (line: string) => { errors.push(line); };
  try { assert.doesNotThrow(() => restart(g, 'no-such-seat', true)); } finally { console.error = log; }
  assert.deepEqual(readTeam(g.store, g.config.agents!).mainBackups, []);
  assert.match(errors.join('\n'), /no-such-seat.*没有迁进备用/);
  assert.equal(JSON.parse(String(g.store.prepare('SELECT value FROM metadata WHERE key=?').get(FALLBACK_SEAT_MIGRATED)!.value)).pick, null);
});

test('main backups: with no agent.fallbackSeat the first start marks it migrated, and config.json is not read for it again', t => {
  const f = setup(t);
  // The fixture's first start had none: marked, original empty, nothing moved.
  const kept = JSON.parse(String(f.store.prepare('SELECT value FROM metadata WHERE key=?').get(FALLBACK_SEAT_MIGRATED)!.value));
  assert.equal(kept.value, null); assert.equal(kept.pick, null); assert.equal(typeof kept.at, 'number');
  // One written in later is never moved in.
  save(f, { mainBackups: [codex] });
  restart(f, 'codex');
  assert.deepEqual(readTeam(f.store, f.config.agents!).mainBackups, [codex]);
  // An empty one marks it too.
  const g = setup(t);
  g.store.prepare('DELETE FROM metadata WHERE key=?').run(FALLBACK_SEAT_MIGRATED);
  restart(g, '');
  assert.equal(JSON.parse(String(g.store.prepare('SELECT value FROM metadata WHERE key=?').get(FALLBACK_SEAT_MIGRATED)!.value)).value, '');
});

test('main backups: the red bar names the first private backup not billed by use, as the notice does', t => {
  const f = setup(t);
  save(f, { mainBackups: [metered, sol] });
  const config = restart(f);
  assert.equal(config.seats![pickKey(metered)]?.private, true, 'the metered one would take over unasked but for its cost');
  assert.equal(mainBackupLabel(f.store, config), config.seats![pickKey(sol)]!.label);
  save(f, { mainBackups: [metered] });
  assert.equal(mainBackupLabel(f.store, restart(f)), undefined);
});
