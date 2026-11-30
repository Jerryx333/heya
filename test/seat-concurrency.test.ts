import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store/index.ts';
import { readConfig } from '../src/config/index.ts';
import { locateAccount, SeatConcurrencyError, setSeatConcurrency } from '../src/seats/concurrency.ts';
import { seatCli } from '../src/seats/cli.ts';

// 后续: a seat's concurrency lives in Heya's Agent catalog and nowhere else. A pool of
// accounts changes it here, and the table aiw is given follows.
const MODEL = 'xhz/m';

function sandbox(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'heya-seat-concurrency-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const aiw = join(home, 'aiw-seats.json');
  const config = {
    model: { provider: 'faux', responses: [] },
    discord: { transport: 'file', ownerUserId: 'owner', inbox: join(home, 'in'), outbox: join(home, 'out') },
    agentCatalogVersion: 1,
    aiwConfig: aiw,
    agent: { runtime: 'hc', hcBin: join(home, 'hc') },
    agents: {
      pi: { label: 'pi', runner: 'aiw', template: 'agent-use', accounts: {
        xhz: { label: '小浣熊', cost: 'free', private: false, models: [{ id: MODEL, label: '小浣熊模型' }],
          run: { provider: 'pi', workspace: true, max_concurrency: 1 } },
      } },
      codex: { label: 'Codex', runner: 'codex', accounts: {
        main: { label: '主', cost: 'subscription', private: true, models: [{ id: 'gpt-main', label: 'GPT' }] },
      } },
    },
  };
  writeFileSync(join(home, 'config.json'), JSON.stringify(config, null, 2));
  writeFileSync(join(home, 'agent-tools.json'), JSON.stringify({ version: 1, capabilities: ['tool-templates-v1'],
    tools: { 'agent-use': { kind: 'agent_use', provider: 'pi' }, codex: { kind: 'cli', adapter: 'codex' } } }));
  // A catalog machine's choices: the cutover is done and a main seat is chosen (readConfig checks both).
  const store = new Store(join(home, 'heya.db'));
  store.prepare("INSERT OR REPLACE INTO migration_state(key,value) VALUES('agent-catalog-cutover-v1','done')").run();
  store.prepare("INSERT OR REPLACE INTO agent_choice(key,value,rev) VALUES('main','codex/main:gpt-main',1)").run();
  // The seat's aiw name, as the owner's table has it beside the pick rows.
  store.prepare("INSERT OR REPLACE INTO seat_alias(name,use,pick,ceiling) VALUES('xhz','*',?,NULL)").run(`pi/xhz:${encodeURIComponent(MODEL)}`);
  store.close();
  return { home, aiw, path: join(home, 'config.json'), config };
}

const run = (home: string, args: string[]) => {
  const out: string[] = [], err: string[] = [];
  const code = seatCli(home, args, {}, line => out.push(line), line => err.push(line));
  return { code, out: out.join('\n'), err: err.join('\n') };
};
const seatRows = (aiw: string) => Object.entries(JSON.parse(readFileSync(aiw, 'utf8')).seats as Record<string, Record<string, unknown>>)
  .filter(([, row]) => row.agent_pick === `pi/xhz:${encodeURIComponent(MODEL)}`);

test('seat concurrency: the catalog is written, the aiw table rebuilt, the rest untouched', t => {
  const box = sandbox(t), before = JSON.parse(readFileSync(box.path, 'utf8'));
  const set = setSeatConcurrency(box.home, 'xhz', 3);
  assert.deepEqual({ ...set, seat: undefined }, { seat: undefined, agent: 'pi', account: 'xhz', before: 1, after: 3, changed: true });
  const after = JSON.parse(readFileSync(box.path, 'utf8'));
  assert.equal(after.agents.pi.accounts.xhz.run.max_concurrency, 3);
  // Everything else in the file is the same value it was.
  assert.deepEqual({ ...after, agents: { ...after.agents, pi: { ...after.agents.pi, accounts: { ...after.agents.pi.accounts,
    xhz: { ...after.agents.pi.accounts.xhz, run: { ...after.agents.pi.accounts.xhz.run, max_concurrency: 1 } } } } } }, before);
  // The table aiw reads follows the catalog: the seat's own row and every pick row of it.
  const rows = seatRows(box.aiw);
  assert.ok(rows.length >= 2, JSON.stringify(rows));
  for (const [name, row] of rows) assert.equal(row.max_concurrency, 3, name);
  assert.equal(JSON.parse(readFileSync(box.aiw, 'utf8')).seats.xhz.disabled, false);
  // Saying the same number again changes nothing, so a pool's regular sync writes no file.
  const at = statSync(box.path).mtimeMs, table = statSync(box.aiw).mtimeMs;
  assert.equal(setSeatConcurrency(box.home, 'xhz', 3).changed, false);
  assert.equal(statSync(box.path).mtimeMs, at); assert.equal(statSync(box.aiw).mtimeMs, table);
});

test('seat concurrency names the seat as an account seat or agent/account; refusals say which', t => {
  const box = sandbox(t);
  assert.equal(readConfig(box.home).agents!.pi!.accounts.xhz!.run!.max_concurrency, 1);
  assert.deepEqual(locateAccount(readConfig(box.home).agents!, 'xhz'), { agent: 'pi', account: 'xhz' });
  assert.deepEqual(locateAccount(readConfig(box.home).agents!, 'pi/xhz'), { agent: 'pi', account: 'xhz' });
  assert.equal(locateAccount(readConfig(box.home).agents!, 'pi/nope'), undefined);
  const refused = (seat: string, count: number) => {
    assert.throws(() => setSeatConcurrency(box.home, seat, count), (error: SeatConcurrencyError) => error.code !== 'runtime');
    return seat;
  };
  assert.throws(() => setSeatConcurrency(box.home, 'xhz', 0), (error: SeatConcurrencyError) => error.code === 'invalid');
  assert.throws(() => setSeatConcurrency(box.home, 'xhz', 1.5), (error: SeatConcurrencyError) => error.code === 'invalid');
  assert.throws(() => setSeatConcurrency(box.home, 'nope', 2), (error: SeatConcurrencyError) => error.code === 'not-found');
  // A seat that is not run through aiw has no concurrency to set.
  assert.throws(() => setSeatConcurrency(box.home, 'main', 2), (error: SeatConcurrencyError) => error.code === 'not-aiw');
  assert.equal(readConfig(box.home).agents!.pi!.accounts.xhz!.run!.max_concurrency, 1);
  refused('nope', 2);
});

test('heya seat concurrency and the seat switch work on a catalog machine with no seat table of its own', t => {
  const box = sandbox(t);
  const set = run(box.home, ['concurrency', 'xhz', '2']);
  assert.equal(set.code, 0, set.err);
  assert.match(set.out, /xhz（pi\/xhz）的并发数改成 2/);
  assert.equal(readConfig(box.home).agents!.pi!.accounts.xhz!.run!.max_concurrency, 2);
  assert.equal(run(box.home, ['concurrency', 'xhz', '0']).code, 1);
  assert.equal(run(box.home, ['concurrency', 'nope', '2']).code, 1);
  assert.equal(run(box.home, ['concurrency', 'xhz']).code, 1, '用法');
  // The owner's own switch: off pauses the seat in the table, on takes it back.
  assert.equal(run(box.home, ['off', 'xhz']).code, 0);
  assert.equal(JSON.parse(readFileSync(box.aiw, 'utf8')).seats.xhz.disabled, true);
  assert.equal(run(box.home, ['on', 'xhz']).code, 0);
  assert.equal(JSON.parse(readFileSync(box.aiw, 'utf8')).seats.xhz.disabled, false);
  assert.equal(run(box.home, ['off', 'nope']).code, 1);
  const listed = run(box.home, ['list']);
  assert.equal(listed.code, 0, listed.err);
  assert.match(listed.out, /xhz\t.*在用/);
});
