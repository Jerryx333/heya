// review (11-22): the switch preview checks what the switch checks, the picker stores any model id a task can
// hold, and the seats a stopped task may not move to come from the seats' own accounts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { switchTaskSeat } from '../src/agent/tasks.ts';
import { taskStopDeps } from '../src/agent/task-stop-deps.ts';
import { activeSeats, pickLogin } from '../src/agents/compat.ts';
import { validateCatalog } from '../src/agents/catalog.ts';
import { validateAccounts } from '../src/config/accounts.ts';
import { choiceKey, parseSelection } from '../src/models/identity.ts';
import { favoriteModels, noteRecentModel, pickChoice, recentModels, setFavoriteModel } from '../src/models/picks.ts';
import type { SeatTable } from '../src/config/index.ts';
import { Store } from '../src/store/index.ts';

function home(t: { after(fn: () => void): void }) {
  const dir = mkdtempSync(join(tmpdir(), 'heya-model-picker-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('a switch preview refuses what the switch refuses: a model the catalog does not list', t => {
  const dir = home(t);
  // The catalog (the same shape the review used): one Codex account with one model.
  writeFileSync(join(dir, 'config.json'), JSON.stringify({ model: { provider: 'faux', responses: [] },
    discord: { transport: 'file', ownerUserId: 'review', inbox: join(dir, 'in'), outbox: join(dir, 'out') },
    agents: { codex: { runner: 'codex', label: 'Codex', accounts: { a: { label: 'A', private: true, cost: 'subscription', models: [{ id: 'good', label: 'Good' }] } } } } }));
  const store = new Store(join(dir, 'heya.db'));
  t.after(() => store.close());
  store.db.exec("INSERT INTO agent_tasks(id,title,cwd,kind,outlet,seat,status,createdAt,updatedAt) VALUES(1,'T','/x','codex','app','codex/a:good','idle',1,1)");
  const seats: SeatTable = { 'codex/a:good': { adapter: 'codex', label: 'A', model: 'good', cost: 'paid', private: true, canMain: true, canLead: true } };
  const unlisted = { seat: 'codex/a:good', model: 'unlisted' };
  const before = JSON.stringify(store.db.prepare('SELECT * FROM agent_tasks').all());
  const preview = switchTaskSeat(store, 1, unlisted, seats, new Set(), true, false, true);
  assert.deepEqual(preview, switchTaskSeat(store, 1, unlisted, seats, new Set(), true, false, false));
  assert.deepEqual(preview, { error: 'seat' });
  const listed = switchTaskSeat(store, 1, { seat: 'codex/a:good', model: 'good', effort: null }, seats, new Set(), true, false, true);
  assert.ok(!('error' in listed), JSON.stringify(listed));
  assert.equal(JSON.stringify(store.db.prepare('SELECT * FROM agent_tasks').all()), before, 'a preview writes nothing');
});

test('recent and favorite models take every model id a task can hold, as task-options names it', t => {
  const store = new Store(join(home(t), 'heya.db'));
  t.after(() => store.close());
  for (const id of ['vendor/model', 'Claude-Opus-5-5[1m]', 'gpt-6.1-sol:latest', 'x'.repeat(200)]) {
    const selection = parseSelection({ model: { ns: 'openrouter', id }, effort: null })!;
    assert.ok(selection, id);
    assert.equal(pickChoice(choiceKey(selection.model)), `openrouter/${id.toLowerCase()}`, id);
  }
  for (const bad of ['openrouter', '/model', 'Open Router/x', 'openrouter/', 'openrouter/ spaced', `openrouter/${'x'.repeat(201)}`, 7, null]) assert.equal(pickChoice(bad), undefined, String(bad));
  assert.ok(noteRecentModel(store, 'openrouter/vendor/model'));
  assert.ok(setFavoriteModel(store, 'OpenRouter/Vendor/Model', true));
  assert.deepEqual([recentModels(store), favoriteModels(store)], [['openrouter/vendor/model'], ['openrouter/vendor/model']]);
});

test('the seats a stopped task may not move to: another login of the same provider, from the real catalog and accounts', t => {
  const store = new Store(join(home(t), 'heya.db'));
  t.after(() => store.close());
  // As config.json writes them (validated): ChatGPT sign-ins (the default ~/.codex, and one in its own home), an
  // API key billed by use, the owner's Claude login.
  const accounts = validateAccounts({
    plus: { kind: 'chatgpt', label: 'ChatGPT' }, second: { kind: 'chatgpt', label: 'ChatGPT 二号', home: join(tmpdir(), 'heya-model-picker-codex-two') },
    deepseek: { kind: 'api', agent: 'codex', label: 'DeepSeek', baseUrl: 'https://api.deepseek.example/v1', apiKeyCommand: ['/bin/cat', '/x/key'] },
    claude: { kind: 'claude', label: 'Claude' } });
  const sub = (credential?: string) => ({ label: credential ?? 'default', cost: 'subscription', private: true, ...(credential ? { credential } : {}), models: [{ id: 'm', label: 'M' }] });
  const cat = validateCatalog({
    codex: { runner: 'codex', label: 'Codex', accounts: {
      one: sub('plus'), alias: sub(), two: sub('second'),
      key: { label: 'DeepSeek', cost: 'metered', private: true, credential: 'deepseek', models: [{ id: 'm', label: 'M' }] },
      free: { label: 'Free', cost: 'free', private: false, models: [{ id: 'm', label: 'M' }] } } },
    claude: { runner: 'claude', label: 'Claude Code', accounts: { sub: sub('claude') } },
  }, accounts);
  // Seat aliases the seat table holds too (review #1232 ⑦): one on the default login, one on the other home.
  store.prepare('INSERT INTO seat_alias(name,pick,use) VALUES(?,?,?)').run('daily', 'codex/alias:m', '*');
  store.prepare('INSERT INTO seat_alias(name,pick,use) VALUES(?,?,?)').run('spare', 'codex/two:m', '*');
  // One name, two rows (review #1232 ⑦): a valid '*' one and a 'main' one whose target is gone. The seat table keeps
  // the valid one; its login comes from that same row, never from a second reading of the alias table.
  store.prepare('INSERT INTO seat_alias(name,pick,use) VALUES(?,?,?)').run('combo', 'codex/alias:m', '*');
  store.prepare('INSERT INTO seat_alias(name,pick,use) VALUES(?,?,?)').run('combo', 'codex/gone:m', 'main');
  const seats = activeSeats(store, cat);
  const deps = taskStopDeps({ store, now: () => 1, log: () => {}, seats, accounts, seatLogin: pick => pickLogin(cat, pick, accounts) });
  const blocked = (from: string) => deps.sameProviderSeats(from).filter(name => /^[a-z]+\/[a-z]+:m$/.test(name)).sort();
  // ChatGPT on the default login: its alias (no credential, the same ~/.codex) is the same 号, not held back (review
  // ); the sign-in in its own home is another 号; a key billed by use, a free source, Claude are other providers.
  assert.deepEqual(blocked('codex/one:m'), ['codex/two:m']);
  assert.deepEqual(blocked('codex/alias:m'), ['codex/two:m']);
  assert.deepEqual(blocked('codex/two:m').sort(), ['codex/alias:m', 'codex/one:m']);
  assert.deepEqual(blocked('codex/key:m'), []);
  assert.deepEqual(blocked('claude/sub:m'), []);
  assert.equal(deps.sameProvider('codex/one:m', 'codex/alias:m'), false);
  // An alias goes by the login of the pick it names, as the daemon reads it.
  assert.ok(seats.daily && seats.spare, 'the aliases are in the seat table');
  assert.equal(deps.sameProvider('codex/one:m', 'daily'), false);
  assert.equal(deps.sameProvider('codex/one:m', 'spare'), true);
  assert.ok(deps.sameProviderSeats('codex/one:m').includes('spare') && !deps.sameProviderSeats('codex/one:m').includes('daily'));
  assert.equal(seats.combo?.source, 'codex/alias:m', 'the seat table keeps the valid row');
  assert.equal(deps.sameProvider('codex/one:m', 'combo'), false, 'its login is the valid target\'s: the same 号, not held back');
  assert.ok(!deps.sameProviderSeats('codex/one:m').includes('combo'));
});
