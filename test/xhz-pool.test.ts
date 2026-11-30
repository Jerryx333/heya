// 小浣熊账号池（任务 #1034，）：Claude Code 直接接本机闸门，能当主聊天和任务主导。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fixture } from './agents-fixture.ts';
import { AccountError, accountCli, addAccount, removeAccount, type AccountIo } from '../src/setup/account.ts';
import { POOL_BASE, POOL_SMALL_MODEL, poolKeyPath } from '../src/setup/xhz-pool.ts';
import { loadCatalog, pickKey, validPick } from '../src/agents/catalog.ts';
import { activeSeats, bindActiveConfig } from '../src/agents/compat.ts';
import { activePage, writeActiveTeam } from '../src/agents/active-page.ts';
import { refreshCatalogModels, saveCatalogModels } from '../src/agents/model-refresh.ts';
import { lockChoices } from '../src/agent/task-lock.ts';
import { readConfig } from '../src/config/index.ts';
import { localBindings, resolveSelection } from '../src/models/bindings.ts';
import { sourceModels } from '../src/free/catalog.ts';
import type { Pick } from '../src/agents/types.ts';

const FAKE_KEY = 'xhz-pool-fake-key-never-in-config-0123456789';

// 账号池的钥匙目录（HEYA_DSH_HOME），不碰这台 Mac 上真的那份。
function dshHome(t: Parameters<typeof fixture>[0]): string {
  const dir = mkdtempSync(join(tmpdir(), 'heya-xhz-dsh-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function clientKey(home: string): string {
  mkdirSync(join(home, 'cpa'), { recursive: true, mode: 0o700 });
  const path = join(home, 'cpa', 'client-key');
  writeFileSync(path, `${FAKE_KEY}\n`, { mode: 0o600 });
  return path;
}
// An Agent catalog (agentCatalogVersion 1) Heya would have migrated to, with the pool's key directory in place.
async function fresh(t: Parameters<typeof fixture>[0]) {
  const f = fixture(t);
  const { starterConfig } = await import('../src/setup/init.ts');
  const { initializeAgentChoices } = await import('../src/agents/initialize.ts');
  const raw = starterConfig({ agent: 'claude', home: f.home });
  writeFileSync(join(f.home, 'config.json'), JSON.stringify(raw));
  initializeAgentChoices(f.home, raw);
  const home = dshHome(t), previous = process.env.HEYA_DSH_HOME;
  process.env.HEYA_DSH_HOME = home;
  t.after(() => { if (previous === undefined) delete process.env.HEYA_DSH_HOME; else process.env.HEYA_DSH_HOME = previous; });
  return { ...f, dshHome: home, raw: () => JSON.parse(readFileSync(join(f.home, 'config.json'), 'utf8')) };
}

test('writes one Claude Code account on this computer’s pool, its key a command and never the key', async t => {
  const f = await fresh(t), key = clientKey(f.dshHome);
  assert.equal(addAccount(f.home, { name: 'pool', kind: 'xhz-pool' }), '加好了小浣熊账号池 pool（Claude Code 直接接本机账号池）');
  const raw = f.raw();
  assert.deepEqual(raw.accounts.pool, { kind: 'api', label: '小浣熊账号池', agent: 'claude', baseUrl: POOL_BASE,
    apiKeyCommand: ['/bin/cat', key], smallModel: POOL_SMALL_MODEL });
  const card = raw.agents['claude-code'].accounts.pool;
  assert.deepEqual({ credential: card.credential, cost: card.cost, private: card.private, modelSource: card.modelSource },
    { credential: 'pool', cost: 'credits', private: false, modelSource: 'xhz' });
  // DeepSeek 仅通过 pi 接入：池子的卡片没有 DeepSeek，官方目录里还留着给 pi。
  assert.deepEqual(card.models.map((m: { id: string }) => m.id), sourceModels().filter(m => !/deepseek/i.test(m.id)).map(m => m.id));
  assert.ok(card.models.every((m: { id: string; maker?: string; label: string }) => !/deepseek/i.test(m.id) && m.maker === 'xhz' && m.label.includes(' · ')));
  assert.ok(sourceModels().some(m => /deepseek/i.test(m.id)), 'the pi seats still get it from the official catalog');
  assert.ok(card.models.some((m: { id: string }) => m.id === POOL_SMALL_MODEL));
  assert.equal(JSON.stringify(raw).includes(FAKE_KEY), false, 'the key is in no config');
  // Removing the account takes its card; the pool's own key file stays (it is not heya's).
  removeAccount(f.home, 'pool');
  assert.equal(f.raw().agents['claude-code'].accounts.pool, undefined);
  assert.ok(existsSync(key));
});

test('only a local pool address and its own key file; a missing key says the pool is not up', async t => {
  const f = await fresh(t), path = poolKeyPath();
  assert.throws(() => addAccount(f.home, { name: 'pool', kind: 'xhz-pool' }),
    (error: unknown) => error instanceof AccountError && error.code === 'invalid' && /账号池没起来\/没有钥匙/.test(error.message) && error.message.includes(path));
  clientKey(f.dshHome);
  for (const baseUrl of ['http://192.168.1.9:8329', 'https://127.0.0.1:8329', 'http://localhost:8329', 'http://127.0.0.1:8329/v1', 'http://127.0.0.1:99999'])
    assert.throws(() => addAccount(f.home, { name: 'pool', kind: 'xhz-pool', baseUrl }),
      (error: unknown) => error instanceof AccountError && error.code === 'invalid' && /127\.0\.0\.1/.test(error.message), baseUrl);
  assert.match(addAccount(f.home, { name: 'pool', kind: 'xhz-pool', baseUrl: `${POOL_BASE}/` }), /加好了小浣熊账号池/);
  assert.equal(f.raw().accounts.pool.baseUrl, POOL_BASE);
  // A config still on the old seat table gets nothing to pick it from, so it is refused.
  const g = fixture(t);
  assert.throws(() => addAccount(g.home, { name: 'pool', kind: 'xhz-pool' }), { code: 'invalid', message: /旧的座位表/ });
});

test('the command never takes the key from an AI or the terminal', async t => {
  const f = await fresh(t);
  clientKey(f.dshHome);
  const lines: string[] = [];
  const io: AccountIo = { out: (line: string) => { lines.push(line); }, err: (line: string) => { lines.push(line); },
    stdin: () => FAKE_KEY, agent: true, run: () => 0 };
  assert.notEqual(accountCli(f.home, ['add', 'pool', 'xhz-pool', '--key-stdin'], io), 0);
  assert.notEqual(accountCli(f.home, ['add', 'pool', 'xhz-pool', '--key-dialog'], io), 0);
  assert.equal(f.raw().accounts.pool, undefined, 'nothing was added');
  assert.equal(accountCli(f.home, ['add', 'pool', 'xhz-pool'], io), 0, lines.join('\n'));
  assert.match(lines.at(-1)!, /小浣熊账号池 pool/);
  assert.equal(lines.join('\n').includes(FAKE_KEY), false);
});

test('it can be the main chat and lead tasks: credits, its own maker, no automatic model change', async t => {
  const f = await fresh(t);
  clientKey(f.dshHome);
  addAccount(f.home, { name: 'pool', kind: 'xhz-pool' });
  const config = readConfig(f.home), cat = loadCatalog(config)!;
  const pick = { agent: 'claude-code', account: 'pool', model: 'sn-kimi-k3' } as Pick;
  assert.equal(validPick(cat, pick, 'main'), null);
  const seats = activeSeats(f.store, cat), name = pickKey(pick);
  assert.deepEqual({ adapter: seats[name]!.adapter, account: seats[name]!.account, model: seats[name]!.model,
    canMain: seats[name]!.canMain, canLead: seats[name]!.canLead, maker: seats[name]!.maker },
  { adapter: 'claude', account: 'pool', model: 'sn-kimi-k3', canMain: true, canLead: true, maker: 'xhz' });
  // It is a Claude Code account: credits, so no metered consent stands in the way; the model stays as chosen.
  const bindings = localBindings(cat, { accounts: config.accounts, available: () => true });
  const resolved = resolveSelection(bindings, { model: { ns: 'xhz', id: 'sn-kimi-k3' }, effort: null });
  assert.ok('binding' in resolved);
  assert.equal(resolved.binding.pick.account, 'pool');
  assert.equal(resolved.binding.pick.model, 'sn-kimi-k3');
  assert.equal(resolved.binding.billing, 'credits');
  // The App's maker list gets the name from heya, so the Mac App need not change (ui_pick_steps.go makerLabel reads it).
  const makerChoice = lockChoices(seats, new Set()).find(choice => choice.maker === 'xhz')!;
  assert.deepEqual({ maker: makerChoice.maker, label: makerChoice.label }, { maker: 'xhz', label: '小浣熊' });
  // 这个 private:false 的 Claude Code 账号池座位也出现在锁定单的 lead 名单里。
  assert.ok(makerChoice.lead.includes(name));
  // Chosen as the main chat: the daemon's config points the Claude session at the pool's account and model.
  bindActiveConfig(f.store, config);
  const page = activePage(f.store, config);
  assert.ok(page.agents.some(agent => agent.id === 'claude-code' && agent.accounts.some(account => account.id === 'pool')));
  writeActiveTeam(f.store, config, { rev: page.rev, main: pick });
  const next = readConfig(f.home);
  assert.deepEqual({ kind: next.agent!.kind, account: next.agent!.account, model: next.agent!.model },
    { kind: 'claude', account: 'pool', model: 'sn-kimi-k3' });
  bindActiveConfig(f.store, next);
  assert.equal(next.agent!.seat, name);
});

test('the catalog refuses a pool card that points anywhere but this computer’s pool', async t => {
  const f = await fresh(t);
  clientKey(f.dshHome);
  addAccount(f.home, { name: 'pool', kind: 'xhz-pool' });
  const { parseConfig } = await import('../src/config/index.ts');
  const written = f.raw();
  assert.doesNotThrow(() => parseConfig(written));
  const tampered = (change: (raw: Record<string, any>) => void) => { const copy = structuredClone(written); change(copy); return copy; };
  for (const change of [
    (raw: Record<string, any>) => { raw.accounts.pool.baseUrl = 'https://relay.example.invalid'; },
    (raw: Record<string, any>) => { raw.accounts.pool.baseUrl = 'http://192.168.1.9:8329'; },
    (raw: Record<string, any>) => { raw.accounts.pool.apiKeyCommand = ['/bin/cat', '/example/key']; },
    (raw: Record<string, any>) => { raw.accounts.pool.apiKeyCommand = ['/usr/bin/security', 'find-generic-password', '-w']; },
    (raw: Record<string, any>) => { raw.accounts.pool.smallModel = 'claude-haiku-5-5'; },
    (raw: Record<string, any>) => { raw.agents['claude-code'].accounts.pool.models[0].maker = 'deepseek'; },
    (raw: Record<string, any>) => { raw.agents['claude-code'].accounts.pool.run = { account: { api: { base_url: 'https://relay.example.invalid', key_command: ['/bin/cat', '/example/key'] } } }; },
  ]) assert.throws(() => parseConfig(tampered(change)), /Invalid config/, String(change));
});

test('the official catalog refresh keeps the pool’s prices and maker, and the free bridge’s stable names', async t => {
  const f = await fresh(t);
  clientKey(f.dshHome);
  addAccount(f.home, { name: 'pool', kind: 'xhz-pool' });
  const cat = loadCatalog(readConfig(f.home))!;
  cat['claude-code'].accounts.bridge = { label: '小浣熊 · 免费', cost: 'free', private: false, modelSource: 'xhz',
    models: [{ id: 'sn-sensenova-6-8-flash', label: 'SenseNova-6.8-Flash' }] };
  const next = refreshCatalogModels(cat, { codex: [], claude: [] },
    [{ id: 'sn-kimi-k3', label: 'Kimi-K3 · 3 倍' }, { id: 'sn-brand-new', label: 'New · 限免中' }]);
  const pool = next['claude-code'].accounts.pool!, bridge = next['claude-code'].accounts.bridge!;
  assert.deepEqual([pool.models.find(m => m.id === 'sn-brand-new')!.label, pool.models.find(m => m.id === 'sn-brand-new')!.maker],
    ['New · 限免中', 'xhz']);
  assert.equal(pool.models.find(m => m.id === 'sn-kimi-k3')!.label, 'Kimi-K3 · 3 倍');
  assert.deepEqual([bridge.models.find(m => m.id === 'sn-brand-new')!.label, bridge.models.find(m => m.id === 'sn-brand-new')!.maker],
    ['New', undefined]);
});

test('the catalog refresh keeps DeepSeek off the pool card and on the pi 小浣熊 card', async t => {
  const f = await fresh(t);
  clientKey(f.dshHome);
  addAccount(f.home, { name: 'pool', kind: 'xhz-pool' });
  const cat = loadCatalog(readConfig(f.home))!;
  // DeepSeek 仅通过 pi 接入：升级前存下的池子卡片里有 DeepSeek。
  cat['claude-code'].accounts.pool.models.push({ id: 'sn-deepseek-v4-1-flash-1017', label: 'DeepSeek-V4.1-Flash-1017 · 0.5 倍', maker: 'xhz' });
  cat['claude-code'].accounts.bridge = { label: '小浣熊 · 免费', cost: 'free', private: false, modelSource: 'xhz',
    models: [{ id: 'sn-deepseek-v4-1-flash-1017', label: 'DeepSeek-V4.1-Flash-1017' }] };
  const next = refreshCatalogModels(cat, { codex: [], claude: [] },
    [{ id: 'sn-deepseek-v4-1-flash-1017', label: 'DeepSeek-V4.1-Flash-1017 · 0.5 倍' }, { id: 'sn-kimi-k3', label: 'Kimi-K3 · 3 倍' }]);
  const pool = next['claude-code'].accounts.pool!, bridge = next['claude-code'].accounts.bridge!;
  assert.ok(!pool.models.some(m => /deepseek/i.test(m.id)), 'the pool card no longer offers DeepSeek');
  assert.ok(pool.models.some(m => m.id === 'sn-kimi-k3'));
  assert.ok(bridge.models.some(m => m.id === 'sn-deepseek-v4-1-flash-1017'), 'the pi 小浣熊 card keeps it');
});

test('saved pool choices on DeepSeek move to its default model, and the pi 小浣熊 picks stay', async t => {
  const f = await fresh(t);
  clientKey(f.dshHome);
  addAccount(f.home, { name: 'pool', kind: 'xhz-pool' });
  const raw = f.raw(), accounts = raw.agents['claude-code'].accounts;
  // Before the pool card was saved with DeepSeek; the pi 小浣熊 (free bridge) card has the same model.
  accounts.pool.models.push({ id: 'sn-deepseek-v4-1-flash-1017', label: 'DeepSeek-V4.1-Flash-1017 · 0.5 倍', maker: 'xhz' });
  accounts.bridge = { label: '小浣熊 · 免费', cost: 'free', private: false, modelSource: 'xhz',
    models: [{ id: 'sn-deepseek-v4-1-flash-1017', label: 'DeepSeek-V4.1-Flash-1017' }] };
  writeFileSync(join(f.home, 'config.json'), JSON.stringify(raw));
  const old = 'claude-code/pool:sn-deepseek-v4-1-flash-1017';
  f.store.prepare("UPDATE agent_choice SET value=? WHERE key='main'").run(old);
  f.store.prepare("INSERT OR REPLACE INTO agent_choice(key,value,rev) VALUES('default:claude-code/pool',?,0)").run('sn-deepseek-v4-1-flash-1017');
  f.store.prepare("INSERT OR REPLACE INTO agent_choice(key,value,rev) VALUES('default:claude-code/bridge',?,0)").run('sn-deepseek-v4-1-flash-1017');
  const plan = JSON.parse(String(f.store.prepare("SELECT value FROM agent_choice WHERE key='lane:change'").get()!.value));
  plan.backups = [{ agent: 'claude-code', account: 'pool', model: 'sn-deepseek-v4-1-flash-1017' }, ...plan.backups];
  f.store.prepare("UPDATE agent_choice SET value=? WHERE key='lane:change'").run(JSON.stringify(plan));
  const task = f.store.createAgentTask({ title: '池子里的旧选择', kind: 'claude', seat: old, model: 'sn-deepseek-v4-1-flash-1017', effort: null, cwd: f.home, outlet: 'test' }, () => 'test');
  f.store.prepare('UPDATE agent_tasks SET effort=?,selection=? WHERE id=?')
    .run('high', JSON.stringify({ model: { ns: 'xhz', id: 'sn-deepseek-v4-1-flash-1017' }, effort: 'high' }), task.id);
  f.store.createAgentSession({ logical: `task:${task.id}`, kind: 'claude', seat: old, model: 'sn-deepseek-v4-1-flash-1017', cwd: f.home, agentName: 'pool-task', tokenHash: 'd'.repeat(64) }, 1);

  assert.equal(saveCatalogModels(f.store, readConfig(f.home), f.home, { codex: [], claude: [] }, sourceModels()), true);

  const next = `claude-code/pool:${POOL_SMALL_MODEL}`;
  assert.equal(f.store.prepare("SELECT value FROM agent_choice WHERE key='main'").get()?.value, next);
  assert.equal(f.store.prepare("SELECT value FROM agent_choice WHERE key='default:claude-code/pool'").get()?.value, POOL_SMALL_MODEL);
  const lane = JSON.parse(String(f.store.prepare("SELECT value FROM agent_choice WHERE key='lane:change'").get()!.value));
  assert.ok(lane.backups.some((b: { account: string; model: string }) => b.account === 'pool' && b.model === POOL_SMALL_MODEL));
  assert.ok(!JSON.stringify(lane).includes('deepseek'));
  // The pi 小浣熊 (free bridge) choice still names DeepSeek.
  assert.equal(f.store.prepare("SELECT value FROM agent_choice WHERE key='default:claude-code/bridge'").get()?.value, 'sn-deepseek-v4-1-flash-1017');
  // A task and its session move to the pool's default model, the old tier does not follow.
  const moved = f.store.agentTask(task.id)!;
  assert.deepEqual({ seat: moved.seat, model: moved.model, effort: moved.effort }, { seat: next, model: POOL_SMALL_MODEL, effort: null });
  const session = f.store.currentAgentSession(`task:${task.id}`)!;
  assert.deepEqual({ seat: session.seat, model: session.model, effort: session.effort }, { seat: next, model: null, effort: null });
  const saved = f.raw().agents['claude-code'].accounts;
  assert.ok(!saved.pool.models.some((m: { id: string }) => /deepseek/i.test(m.id)));
  assert.ok(saved.bridge.models.some((m: { id: string }) => m.id === 'sn-deepseek-v4-1-flash-1017'));
  assert.ok(sourceModels().some(m => m.id === 'sn-deepseek-v4-1-flash-1017'), 'the pi seats can still pick it');
  // A cross-computer task's saved selection moves too, and the migration runs once.
  assert.deepEqual(JSON.parse(String(f.store.prepare('SELECT selection FROM agent_tasks WHERE id=?').get(task.id)!.selection)),
    { model: { ns: 'xhz', id: POOL_SMALL_MODEL }, effort: null });
  assert.equal(saveCatalogModels(f.store, readConfig(f.home), f.home, { codex: [], claude: [] }, sourceModels()), false);
});

test('a pool DeepSeek only as a task’s lead or a session’s pending seat moves that alone', async t => {
  const f = await fresh(t);
  clientKey(f.dshHome);
  addAccount(f.home, { name: 'pool', kind: 'xhz-pool' });
  const raw = f.raw();
  raw.agents['claude-code'].accounts.pool.models.push({ id: 'sn-deepseek-v4-1-flash-1017', label: 'DeepSeek-V4.1-Flash-1017 · 0.5 倍', maker: 'xhz' });
  writeFileSync(join(f.home, 'config.json'), JSON.stringify(raw));
  const old = 'claude-code/pool:sn-deepseek-v4-1-flash-1017', kimi = 'claude-code/pool:sn-kimi-k3', next = `claude-code/pool:${POOL_SMALL_MODEL}`;
  // 评审 #1074：只有主导座位命中时，任务自己的座位、模型和强度照旧。
  const task = f.store.createAgentTask({ title: '主导是旧选择', kind: 'claude', seat: kimi, model: 'sn-kimi-k3', effort: null, cwd: f.home, outlet: 'test' }, () => 'test');
  f.store.prepare('UPDATE agent_tasks SET lead=?,effort=? WHERE id=?').run(old, 'high', task.id);
  // 只有待换的座位命中时，会话当前的模型和强度照旧。
  const session = f.store.createAgentSession({ logical: `task:${task.id}`, kind: 'claude', seat: kimi, model: 'sn-kimi-k3', cwd: f.home, agentName: 'pending', tokenHash: 'e'.repeat(64) }, 1);
  f.store.prepare('UPDATE agent_sessions SET pendingSeat=?,effort=? WHERE id=?').run(old, 'high', session.id);

  assert.equal(saveCatalogModels(f.store, readConfig(f.home), f.home, { codex: [], claude: [] }, sourceModels()), true);

  const row = f.store.prepare('SELECT seat,lead,model,effort FROM agent_tasks WHERE id=?').get(task.id)!;
  assert.deepEqual({ ...row }, { seat: kimi, lead: next, model: 'sn-kimi-k3', effort: 'high' });
  const s = f.store.prepare('SELECT seat,pendingSeat,model,effort FROM agent_sessions WHERE id=?').get(session.id)!;
  assert.deepEqual({ ...s }, { seat: kimi, pendingSeat: next, model: 'sn-kimi-k3', effort: 'high' });
});
