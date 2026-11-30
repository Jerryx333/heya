// The team writes on an active catalog: the App's PUT /app/agents/team and writeActiveTeam
// share one revision, validate picks, accept only tools that can lead, and keep old entries
// movable while refusing new ones the catalog no longer takes.
import { test, type TestContext } from 'node:test';
import { readFile, writeFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { AppChannel } from '../src/channels/app/index.ts';
import type { AppHandler, AppResponse } from '../src/channels/app/http.ts';
import { fingerprint, RequestVerifier } from '../src/channels/app/auth.ts';
import { appCodeHash } from '../src/store/index.ts';
import { deviceKey, signedHeaders } from './app-helpers.ts';
import { catalogFixture } from './catalog-fixture.ts';
import { activePage, writeActiveTeam } from '../src/agents/active-page.ts';
import { policy, writePolicy } from '../src/team/policy.ts';
import type { Catalog, Pick } from '../src/agents/types.ts';
import { activeRoster } from '../src/agents/roster.ts';
import { pickWork } from '../src/team/pick-work.ts';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { initializeAgentChoices } from '../src/agents/initialize.ts';

const pick = (agent: string, account: string, model: string): Pick => ({ agent, account, model } as unknown as Pick);
const main = pick('codex-main', 'chatgpt', 'gpt-main');
const sol = pick('codex-sol', 'chatgpt', 'gpt-sol');
const claude = pick('claude-code', 'sub', 'claude-x');
const other = pick('claude-code-other', 'key', 'deepseek-y');

const catalog: Catalog = {
  'codex-main': { label: 'Codex', runner: 'codex', template: 'codex-main', accounts: { chatgpt: { label: 'ChatGPT', cost: 'subscription', private: true,
    models: [{ id: 'gpt-main', label: 'GPT 主', maker: 'openai' }] } } },
  'codex-sol': { label: 'Codex Sol', runner: 'codex', template: 'codex-sol', accounts: { chatgpt: { label: 'ChatGPT', cost: 'subscription', private: true,
    models: [{ id: 'gpt-sol', label: 'GPT Sol', maker: 'openai' }] } } },
  'claude-code': { label: 'Claude Code', runner: 'claude', accounts: { sub: { label: 'Claude 订阅', cost: 'subscription', private: true,
    models: [{ id: 'claude-x', label: 'Claude X', maker: 'anthropic' }] } } },
  'claude-code-other': { label: 'Claude Code（另一账号）', runner: 'claude', template: 'claude-code-other', accounts: { key: { label: '另一把钥匙', cost: 'metered', private: true,
    models: [{ id: 'deepseek-y', label: 'DeepSeek Y', maker: 'deepseek' }] } } },
  pi: { label: 'pi', runner: 'aiw', template: 'pi', accounts: { free: { label: '免费', cost: 'free', private: false,
    models: [{ id: 'model-one', label: 'Model One' }] } } },
};
const start = { change: { primary: { kind: 'pick' as const, pick: main }, backups: [] },
  check: { primary: { kind: 'pick' as const, pick: claude }, backups: [sol, other] },
  research: { primary: { kind: 'self' as const }, backups: [] } };
const aliases = { main, sol, claude, other };

const tools = { version: 1 as const, capabilities: ['tool-templates-v1'], tools: {
  'claude-code': { kind: 'cli', adapter: 'claude', argv_rw: ['write'], argv_ro: ['read'] },
  'codex-main': { kind: 'cli', adapter: 'codex', argv_rw: ['write'], argv_ro: ['read'] },
  'codex-sol': { kind: 'cli', adapter: 'codex', argv_rw: ['write'], argv_ro: ['read'] },
  'claude-code-other': { kind: 'cli', adapter: 'claude', argv_rw: ['write'], argv_ro: ['read'] },
  pi: { kind: 'cli', argv_rw: ['write'], argv_ro: ['read'] },
} };
function setup(t: TestContext) {
  return catalogFixture(t, { catalog, main, aliases, lanes: start, tools });
}

test('PUT /app/agents/team keeps one revision, validates the body and only leads on a lead-capable tool', async t => {
  const f = setup(t), now = 1000000;
  const home = f.home;
  const app = new AppChannel({ store: f.store, config: { port: 0 }, toolkitHome: home, now: () => now, log() {} });
  const key = deviceKey(), device = 'd'.repeat(22);
  f.store.createAppPairing(appCodeHash('team'), now + 1000, now);
  f.store.claimAppPairing(appCodeHash('team'), { id: device, name: 'phone', publicKey: key.publicKey, fingerprint: fingerprint(key.publicKey) }, now);
  f.store.setAppDeviceStatus(device, 'active');
  const internals = app as unknown as { verifier: RequestVerifier; handle: AppHandler };
  internals.verifier = new RequestVerifier({ now: () => now, startedAt: 0 });
  t.after(() => app.stop());
  const call = async (method: string, pathname: string, body?: unknown) => {
    const text = body === undefined ? '' : JSON.stringify(body); let result!: { status: number; body: any };
    const response = { json(status: number, body: unknown) { result = { status, body }; }, error(status: number, error: string) { result = { status, body: { error } }; } } as AppResponse;
    await internals.handle({ method, pathname, path: pathname, query: new URLSearchParams(), via: 'local', remoteAddress: '127.0.0.1', body: Buffer.from(text),
      headers: signedHeaders(key, method, pathname, { device, timestamp: now, body: text }) }, response, new AbortController().signal);
    return result;
  };
  const read = await call('GET', '/app/agents');
  assert.equal(read.status, 200);
  const rev = read.body.rev;

  // An old revision conflicts; a malformed body is a 400; an aiw tool cannot lead.
  assert.equal((await call('PUT', '/app/agents/team', { rev: '999', lanes: { check: { primary: { kind: 'pick', pick: claude }, backups: [] } } })).status, 409);
  assert.equal((await call('PUT', '/app/agents/team', { rev, bogus: true })).status, 400);
  const aiw = await call('PUT', '/app/agents/team', { rev, main: pick('pi', 'free', 'model-one') });
  assert.equal(aiw.status, 422); assert.match(aiw.body.error, /不能做主 Agent/);

  // A lane write lands in agent_choice and reads back; the config file is not edited.
  const write = await call('PUT', '/app/agents/team', { rev, lanes: { check: { primary: { kind: 'pick', pick: claude }, backups: [other, sol] } } });
  assert.equal(write.status, 200, JSON.stringify(write.body));
  assert.deepEqual(write.body.team.hand.check.backups, [other, sol]);
  const stored = JSON.parse(String(f.store.prepare("SELECT value FROM agent_choice WHERE key='lane:check'").get()!.value));
  assert.deepEqual(stored.backups, [other, sol]);
  assert.equal((await call('GET', '/app/agents')).body.team.hand.check.backups.length, 2);
  // Main's backups  go through the same route and read back in order.
  const backups = await call('PUT', '/app/agents/team', { rev: write.body.rev, mainBackups: [sol, claude] });
  assert.equal(backups.status, 200, JSON.stringify(backups.body));
  assert.deepEqual((await call('GET', '/app/agents')).body.team.mainBackups, [sol, claude]);
});

test('a database failure while saving the team rolls back the main model and lanes', t => {
  const f = setup(t), before = activePage(f.store, f.config).team;
  // The write order is main, rev, lane:change, lane:check, lane:research: failing at
  // lane:check proves the earlier rows (and the model) are rolled back together with it.
  f.store.db.exec("CREATE TRIGGER fail_lane_check BEFORE UPDATE ON agent_choice WHEN NEW.key='lane:check' BEGIN SELECT RAISE(ABORT, 'boom'); END");
  assert.throws(() => writeActiveTeam(f.store, f.config, { rev: before.rev, main: claude,
    lanes: { change: { primary: { kind: 'pick', pick: sol }, backups: [] },
      check: { primary: { kind: 'pick', pick: other }, backups: [sol] } } }), /boom/);
  const after = activePage(f.store, f.config).team;
  assert.deepEqual(after.main, before.main);
  assert.deepEqual(after.hand, before.hand);
  assert.equal(after.rev, before.rev);
});

test('a saved openai Check backup may move or be dropped, a new one is refused in Chinese', t => {
  const f = setup(t);
  const save = (backups: Pick[]) => writeActiveTeam(f.store, f.config,
    { rev: activePage(f.store, f.config).rev, lanes: { check: { primary: { kind: 'pick', pick: claude }, backups } } });
  // The openai backup was saved while review-by-another-company was off, so it is old.
  assert.deepEqual(save([sol, other]).team.hand.check.backups, [sol, other]);
  const p = policy(f.store); p.guards['cross-vendor-review'] = true; writePolicy(f.store, p, 1);
  assert.deepEqual(save([other, sol]).team.hand.check.backups, [other, sol], 'the old openai backup moves');
  assert.deepEqual(save([other]).team.hand.check.backups, [other], 'and it can be dropped');
  const before = JSON.stringify(f.store.prepare('SELECT * FROM agent_choice ORDER BY key').all());
  assert.throws(() => save([other, sol]), (error: Error & { status?: number }) =>
    error.status === 422 && /做完把关/.test(error.message) && /同一家/.test(error.message));
  assert.equal(JSON.stringify(f.store.prepare('SELECT * FROM agent_choice ORDER BY key').all()), before);
});

test('a Check entry the catalog no longer takes can be reordered or dropped, while a new one is refused in Chinese', async t => {
  // Old-style definitions, so one agent's read-only runner can disappear as a whole.
  const row = (adapter: string) => ({ kind: 'cli', adapter, argv_rw: ['write'], argv_ro: ['read'] });
  const f = catalogFixture(t, { catalog, main, aliases, lanes: start,
    aiw: { seats: { 'codex-main': row('codex'), 'codex-sol': row('codex'), 'claude-code': row('claude'), 'claude-code-other': row('claude') }, fallback: {} } });
  const save = (backups: Pick[]) => writeActiveTeam(f.store, f.config,
    { rev: activePage(f.store, f.config).rev, lanes: { check: { primary: { kind: 'pick', pick: claude }, backups } } });
  assert.deepEqual(save([sol, other]).team.hand.check.backups, [sol, other]);
  // Sol loses its read-only runner: the saved entry now fails validPick, but it is old, not a new choice.
  const path = f.aiwConfig, table = JSON.parse(await readFile(path, 'utf8'));
  delete table.seats['codex-sol'];
  await writeFile(path, JSON.stringify(table));
  assert.deepEqual(save([other, sol]).team.hand.check.backups, [other, sol], 'reordering an old entry saves');
  assert.deepEqual(save([other]).team.hand.check.backups, [other], 'dropping it saves');
  const before = JSON.stringify(f.store.prepare('SELECT * FROM agent_choice ORDER BY key').all());
  let error: (Error & { status?: number }) | undefined;
  try { save([other, sol]); } catch (thrown) { error = thrown as Error & { status?: number }; }
  assert.equal(error?.status, 422); assert.match(String(error?.message), /做完把关/);
  assert.match(String(error?.message), /GPT Sol/); assert.match(String(error?.message), /只读/);
  assert.equal(JSON.stringify(f.store.prepare('SELECT * FROM agent_choice ORDER BY key').all()), before);
});

// a new main of the same maker as 做完把关's first choice saves (old entries are not re-checked); the page lists
// that entry, and with 「换一家公司检查」 on the dispatch skips it and goes to the next one of another maker.
test('a 做完把关 entry of the new main’s maker is kept, listed, and skipped at dispatch while review-by-another-company is on', t => {
  const f = setup(t);
  const write = (body: Record<string, unknown>) => writeActiveTeam(f.store, f.config, { rev: activePage(f.store, f.config).rev, ...body });
  write({ main: claude, lanes: { change: { primary: { kind: 'self' }, backups: [] }, check: { primary: { kind: 'pick', pick: sol }, backups: [other] } } });
  const p = policy(f.store); p.guards['cross-vendor-review'] = true; writePolicy(f.store, p, 1);
  assert.deepEqual(activePage(f.store, f.config).checkSameMaker, [], 'main (anthropic) does 改东西 itself');
  const page = write({ main });
  assert.deepEqual(page.team.main, main, 'the openai main saves');
  assert.deepEqual(page.team.hand.check.primary, { kind: 'pick', pick: sol });
  assert.deepEqual(page.checkSameMaker, ['codex-sol/chatgpt:gpt-sol']);
  const order = policy(f.store).fallback.review;
  const picked = pickWork({ roster: activeRoster(f.store, f.config), lane: 'review', order, need: [], review: true, crossVendor: true,
    writerMaker: 'openai', capable: () => true });
  assert.equal(order.length, 2);
  assert.equal(picked.candidates[0]?.seat, order[1], JSON.stringify(picked));
  assert.ok(picked.excluded.some(item => item.seat === order[0] && /同厂商/.test(item.reason)), JSON.stringify(picked.excluded));
  // Off: nobody is skipped for the maker. (The skip is against the maker that wrote the work: main's own when it writes.)
  const off = pickWork({ roster: activeRoster(f.store, f.config), lane: 'review', order, need: [], review: true, crossVendor: false,
    writerMaker: 'openai', capable: () => true });
  assert.equal(off.candidates[0]?.seat, order[0]);
});

// 需求屏 8: who chose main is its own mark. Setup stores main too, so a fresh install (setup's own
// initializeAgentChoices) whose only lead-capable account bills by use says so; writes that do not name main (another
// lane, backups, a default model) leave it said; a write naming main, even the same one, chooses it.
test('mainAutoMetered: a fresh install defaulted to an account billed by use, until main is chosen', t => {
  const metered: Catalog = { 'claude-code-other': catalog['claude-code-other']!, pi: catalog.pi! };
  const self = { primary: { kind: 'self' as const }, backups: [] };
  const f = catalogFixture(t, { catalog: metered, main: other, aliases: { other }, lanes: { change: self, check: self, research: self }, tools });
  f.store.prepare('DELETE FROM agent_choice').run();
  initializeAgentChoices(f.heyaHome, JSON.parse(readFileSync(join(f.heyaHome, 'config.json'), 'utf8')));
  assert.ok(f.store.prepare("SELECT 1 FROM agent_choice WHERE key='main'").get(), 'setup stored main');
  let page = activePage(f.store, f.config);
  assert.deepEqual(page.team.main, other);
  assert.equal(page.mainAutoMetered, true, 'a fresh install says so');
  // Another lane, main's backups, a default model: not a choice of main.
  page = writeActiveTeam(f.store, f.config, { rev: page.rev, lanes: { change: { primary: { kind: 'pick', pick: other }, backups: [] } } });
  assert.equal(page.mainAutoMetered, true, 'another lane');
  page = writeActiveTeam(f.store, f.config, { rev: page.rev, mainBackups: [] });
  assert.equal(page.mainAutoMetered, true, 'backups');
  page = writeActiveTeam(f.store, f.config, { rev: page.rev, defaults: [other] });
  assert.equal(page.mainAutoMetered, true, 'a default model');
  // Naming main, the same one: chosen.
  page = writeActiveTeam(f.store, f.config, { rev: page.rev, main: other });
  assert.equal(page.mainAutoMetered, false, 'chosen, even the same account');
  // A subscription to default to: not metered.
  const g = setup(t);
  g.store.prepare('DELETE FROM agent_choice').run();
  initializeAgentChoices(g.heyaHome, JSON.parse(readFileSync(join(g.heyaHome, 'config.json'), 'utf8')));
  assert.equal(activePage(g.store, g.config).mainAutoMetered, false);
});

// the dispatch compares a reviewer with the maker that wrote, so the page compares 做完把关 with 改东西's first
// choice, not with main: main Claude, 改东西 an OpenAI model — the OpenAI reviewer is the one listed.
test('checkSameMaker compares with who does 改东西, main only when it does it itself', t => {
  const f = setup(t);
  const page = writeActiveTeam(f.store, f.config, { rev: activePage(f.store, f.config).rev, main: claude,
    lanes: { change: { primary: { kind: 'pick', pick: main }, backups: [] }, check: { primary: { kind: 'pick', pick: sol }, backups: [other] } } });
  assert.deepEqual(page.checkSameMaker, ['codex-sol/chatgpt:gpt-sol'], '改东西 is OpenAI, as the reviewer');
  const self = writeActiveTeam(f.store, f.config, { rev: page.rev, lanes: { change: { primary: { kind: 'self' }, backups: [] } } });
  assert.deepEqual(self.checkSameMaker, [], 'main (anthropic) writes: no OpenAI reviewer is the same maker');
});
