// an active Agent catalog lists each model and tier under four names; the App offers one per account.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store/index.ts';
import { activeSeats } from '../src/agents/compat.ts';
import { transportName } from '../src/agents/aiw-table.ts';
import { offeredSeats, offeredShort } from '../src/agents/offered.ts';
import { dispatchListed, seatsJson } from '../src/channels/app/seat-routes.ts';
import type { AppChannel } from '../src/channels/app/index.ts';
import type { Catalog, Pick } from '../src/agents/types.ts';

const efforts = ['medium', 'low', 'high'] as const;
const catalog = {
  'claude-code': { label: 'Claude Code', runner: 'claude', accounts: {
    sub: { label: 'Example sub', cost: 'subscription', private: true, models: [
      { id: 'model-a', label: 'Model A', efforts: [...efforts] }, { id: 'model-b', label: 'Model B', efforts: [...efforts] }] },
    api: { label: 'Example API', cost: 'metered', private: true, models: [{ id: 'model-a', label: 'Model A', efforts: [...efforts] }] } } },
  pi: { label: 'pi', runner: 'aiw', accounts: { free: { label: 'Example free', cost: 'free', private: false, models: [{ id: 'model-free', label: 'Free' }] } } },
} as unknown as Catalog;
const pick = (agent: string, account: string, model: string, effort?: string) => ({ agent, account, model, ...(effort ? { effort } : {}) }) as Pick;

function setup(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'heya-offered-')), store = new Store(join(home, 'heya.db'));
  t.after(() => { store.close(); rmSync(home, { recursive: true, force: true }); });
  return Object.assign(store, { home });
}

test('one model at one tier sits under four names, one row per account is offered', t => {
  const store = setup(t), seats = activeSeats(store, catalog);
  const a = pick('claude-code', 'sub', 'model-a', 'high');
  for (const name of ['claude-code/sub:model-a@high', transportName(a, 'rw'), transportName(a, 'ro'), transportName(a, 'text')]) assert.ok(seats[name], name);
  const offered = offeredSeats(store, seats);
  assert.deepEqual([...offered.lead], ['claude-code/sub:model-a@medium', 'claude-code/api:model-a@medium']);
  // pi cannot lead, but takes jobs: dispatch has one read-write row per account, pi's too.
  assert.deepEqual([...offered.dispatch], [transportName(pick('claude-code', 'sub', 'model-a', 'medium'), 'rw'),
    transportName(pick('claude-code', 'api', 'model-a', 'medium'), 'rw'), transportName(pick('pi', 'free', 'model-free'), 'rw')]);
});

test('the Main chat stands for its account under whatever name it carries, and a saved default for the others', t => {
  const store = setup(t);
  store.prepare("INSERT INTO seat_alias(name,use,pick) VALUES('old-name','*','claude-code/sub:model-b@low')").run();
  store.prepare("INSERT INTO agent_choice(key,value,rev) VALUES('default:claude-code/api','model-a@high',1)").run();
  const seats = activeSeats(store, catalog);
  assert.deepEqual([...offeredSeats(store, seats, 'old-name').lead], ['old-name', 'claude-code/api:model-a@high']);
  const row = transportName(pick('claude-code', 'sub', 'model-b', 'high'), 'ro');
  assert.deepEqual([...offeredSeats(store, seats, row).lead], [row, 'claude-code/api:model-a@high']);
  assert.deepEqual([...offeredSeats(store, seats, 'claude-code/api:model-a@low').lead], ['claude-code/sub:model-a@medium', 'claude-code/api:model-a@low']);
});

test('menu rows drop the tool name every account of it shares', () => {
  assert.equal(offeredShort('Claude Code · Example sub · Model A'), 'Example sub · Model A');
  assert.equal(offeredShort('Solo'), 'Solo');
});

test('GET /api/seats keeps every name for labels but lets only the offered rows lead', t => {
  const store = setup(t), seats = activeSeats(store, catalog);
  const app = { store, options: { seats }, now: () => 1, models: { list: () => ({ claude: [], codex: [] }) } } as unknown as AppChannel;
  const lead = () => seatsJson(app).seats.filter(seat => seat.canLead).map(seat => seat.name);
  // Only one row per account leads, whether or not the cutover marker is present.
  assert.deepEqual(lead(), ['claude-code/sub:model-a@medium', 'claude-code/api:model-a@medium']);
  store.prepare("INSERT INTO migration_state(key,value) VALUES('agent-catalog-cutover-v1','done')").run();
  const json = seatsJson(app);
  assert.equal(json.seats.length, Object.keys(seats).length);
  assert.deepEqual(lead(), ['claude-code/sub:model-a@medium', 'claude-code/api:model-a@medium']);
  assert.equal(json.seats.find(seat => seat.name === transportName(pick('claude-code', 'sub', 'model-b', 'low'), 'rw'))?.short, 'Example sub · Model B');
});

test('the Dispatch menu lists one aiw row per account once the catalog is active', t => {
  const store = setup(t), seats = activeSeats(store, catalog), path = join(store.home, 'aiw-seats.json');
  const rows = Object.keys(seats).filter(name => name.startsWith('agent-'));
  writeFileSync(path, JSON.stringify({ seats: Object.fromEntries(rows.map(name => [name, { model: 'x' }])) }));
  const app = { store, options: { seats, aiwConfig: { path } } } as unknown as AppChannel;
  assert.deepEqual([...dispatchListed(app)].sort(), [...offeredSeats(store, seats).dispatch].sort());
  assert.equal(dispatchListed(app).size, 3);
  store.prepare("INSERT INTO migration_state(key,value) VALUES('agent-catalog-cutover-v1','done')").run();
  assert.deepEqual([...dispatchListed(app)].sort(), [...offeredSeats(store, seats).dispatch].sort());
  assert.equal(dispatchListed(app).size, 3);
});

test('an account whose first model may run untiered offers it untiered, keeping the name when tiers are added', t => {
  const store = setup(t), cat = structuredClone(catalog) as any;
  cat['claude-code'].accounts.sub.models[0] = { id: 'opus', label: 'opus', allowDefaultEffort: true, efforts: ['low', 'high'] };
  const seats = activeSeats(store, cat);
  assert.ok(seats['claude-code/sub:opus@low'] && seats['claude-code/sub:opus']);
  assert.deepEqual([...offeredSeats(store, seats).lead], ['claude-code/sub:opus', 'claude-code/api:model-a@medium']);
});
