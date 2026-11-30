import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import type { Config, Seat, SeatTable } from '../src/config/index.ts';
import { Store } from '../src/store/index.ts';
import type { AiwConfig, AiwDefinition } from '../src/agents/aiw-input.ts';

export const FAKE_SECRET = 'example-secret-never-in-report';
const seat = (adapter: Seat['adapter'], model: string, extra: Partial<Seat> = {}): Seat => ({ adapter, model, label: model,
  private: adapter !== 'aiw', cost: 'paid', canMain: adapter !== 'aiw', canLead: adapter !== 'aiw', ...extra });
const cli = (provider: string, model: string, extra: AiwDefinition = {}): AiwDefinition => ({ kind: 'cli', provider, model,
  argv_ro: ['example', '--read-only'], argv_rw: ['example'], ...extra });
export function fixture(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'heya-agents-')), previous = process.env.HEYA_HOME;
  process.env.HEYA_HOME = home;
  const store = new Store(join(home, 'heya.db'));
  t.after(() => { store.close(); rmSync(home, { recursive: true, force: true });
    if (previous === undefined) delete process.env.HEYA_HOME; else process.env.HEYA_HOME = previous; });
  const seats: SeatTable = {
    'example-codex': seat('codex', 'gpt-example-main', { account: 'example-chatgpt', effort: 'high' }),
    'example-sol': seat('codex', 'gpt-example-sol', { account: 'example-chatgpt', effort: 'low' }),
    'example-claude': seat('claude', 'claude-example', { account: 'example-sub', effort: 'medium' }),
    'example-credits': seat('claude', 'claude-example', { account: 'example-credits' }),
    'example-key': seat('claude', 'deepseek-example', { account: 'example-key' }),
    'example-local': seat('claude', 'local-example', { cost: 'free', endpoint: { sshHost: 'example-host', localPort: 18000, remotePort: 18000 } }),
    'example-pi-one': seat('aiw', 'model-one', { cost: 'free' }),
    'example-pi-two': seat('aiw', 'model-two', { cost: 'free' }),
    'example-wb-global': seat('aiw', 'model-global', { cost: 'free' }),
    'example-wb-cn': seat('aiw', 'model-cn', { cost: 'free' }),
    'example-qoder-anon': seat('aiw', 'model-qoder', { cost: 'free' }),
    'example-qoder-account': seat('aiw', 'model-qoder', { cost: 'free' }),
    'example-doubao': seat('aiw', 'model-doubao', { cost: 'free' }),
    'example-qianwen': seat('aiw', 'model-qianwen', { cost: 'free' }),
  };
  const aiw: AiwConfig = { seats: {
    'example-codex': cli('codex', 'gpt-example-sol', { adapter: 'codex', effort: 'medium' }),
    'example-sol': cli('codex', 'gpt-example-sol', { adapter: 'codex', effort: 'low', ro_only: true }),
    'example-claude': cli('claude', 'claude-example', { bin_env: 'CLAUDE_BIN', effort: 'medium' }),
    'example-credits': cli('claude', 'claude-example', { bin_env: 'CLAUDE_BIN', cost: 'credits' }),
    'example-key': cli('claude', 'deepseek-example', { bin_env: 'CLAUDE_BIN', env: { EXAMPLE_KEY: FAKE_SECRET, EXAMPLE_REF: '${EXAMPLE_CREDENTIAL}' } }),
    'example-local': cli('claude', 'local-example', { bin_env: 'CLAUDE_BIN' }),
    'example-pi-one': cli('pi', 'model-one'), 'example-pi-two': cli('pi', 'model-two', { endpoint: { sshHost: 'example-pool', remotePort: 19000, localPort: 19000 } }),
    'example-wb-global': cli('workbuddy', 'model-global'), 'example-wb-cn': cli('workbuddy-cn', 'model-cn', { disabled: true }),
    'example-qoder-anon': cli('qoduck', 'model-qoder', { disabled: true }), 'example-qoder-account': cli('qoder', 'model-qoder'),
    'example-doubao': { kind: 'agent_use', provider: 'doubao', model: 'model-doubao', require_no_tools: true },
    'example-qianwen': { kind: 'agent_use', provider: 'qianwen', model: 'model-qianwen' },
    'example-aiw-only': cli('pi', 'model-only', { ro_only: true }),
  } };
  const config = {
    model: { provider: 'faux', responses: [], tokensPerSecond: 0 },
    discord: { transport: 'file', ownerUserId: 'example-owner', inbox: join(home, 'in'), outbox: join(home, 'out'), failSends: 0 },
    outbox: { retryBaseMs: 1000 },
    seats, accounts: {
      'example-chatgpt': { kind: 'chatgpt', label: 'Example subscription' },
      'example-sub': { kind: 'claude', label: 'Example Claude' },
      'example-credits': { kind: 'api', agent: 'claude', label: 'Example credits', baseUrl: 'https://example.invalid', apiKeyCommand: ['/bin/cat', '/example/credits'] },
      'example-key': { kind: 'api', agent: 'claude', label: 'Example key', baseUrl: 'https://example.invalid', apiKeyCommand: ['/bin/cat', '/example/key'] },
    },
    seatRoles: { write: ['example-codex', 'example-claude'], review: ['example-sol', 'example-credits', 'example-missing'], draft: ['example-doubao', 'example-qianwen', 'example-aiw-only'] },
    agent: { seat: 'example-codex', kind: 'codex', model: 'gpt-example-main', effort: 'high', runtime: 'hc', hcBin: '/example/hc', herdrSession: 'example',
      guard: { rules: [] }, rotate: { contextRatio: 0.8, windowTokens: 200000, idleHours: 24 }, transcripts: { keepDays: 7, maxMiB: 20 } },
    aiwConfig: join(home, 'aiw.json'),
  } as Config;
  // A pre-cutover database: the upgrade chain reads these three old tables.
  store.db.exec(`DROP TABLE IF EXISTS team_policy;
    CREATE TABLE team_policy (id INTEGER PRIMARY KEY CHECK(id=1), preference TEXT NOT NULL DEFAULT 'balanced',
      guards TEXT NOT NULL DEFAULT '{}', fallback TEXT NOT NULL DEFAULT '{}', fallbackOwned TEXT NOT NULL DEFAULT '{}',
      migrated INTEGER NOT NULL DEFAULT 0, updatedAt INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS seat_roles (id INTEGER PRIMARY KEY CHECK(id=1), roles TEXT NOT NULL, updatedAt INTEGER NOT NULL, notifiedSession INTEGER);
    CREATE TABLE IF NOT EXISTS seat_models (name TEXT PRIMARY KEY, model TEXT NOT NULL, effort TEXT, label TEXT, updatedAt INTEGER NOT NULL);`);
  store.db.prepare('INSERT INTO seat_roles(id,roles,updatedAt) VALUES(1,?,1)').run(JSON.stringify(config.seatRoles));
  store.db.prepare('INSERT INTO seat_models(name,model,effort,label,updatedAt) VALUES(?,?,?,?,1)').run('example-codex', 'gpt-example-overridden', 'ultra', 'Example overridden');
  store.db.prepare('INSERT INTO pauses VALUES(?,?)').run('seat:example-sol', 42);
  store.db.prepare('INSERT INTO source_prefs VALUES(?,?)').run('account:example-key', 1);
  store.db.prepare('INSERT INTO source_prefs VALUES(?,?)').run('tool:pi', 0);
  // parseConfig rejects undefined legacy role names; they can still occur in the DB.
  const fileConfig = { ...config, agent: { ...config.agent!, kind: undefined, model: undefined, effort: undefined }, seats: Object.fromEntries(Object.entries(seats).map(([n, { canMain, canLead, ...s }]) => [n, { ...s, ...(s.cost === 'free' && !s.endpoint ? { private: false } : {}), ...(s.adapter === 'aiw' ? { endpoint: undefined, private: false } : {}) }])), seatRoles: { ...config.seatRoles, review: ['example-sol', 'example-credits'], draft: ['example-doubao', 'example-qianwen'] } };
  writeFileSync(join(home, 'config.json'), JSON.stringify(fileConfig));
  writeFileSync(config.aiwConfig!, JSON.stringify(aiw));
  writeFileSync(join(home, 'seats.json'), JSON.stringify({ seats: {} }));
  const inputs = { config, aiw, configPath: join(home, 'config.json'), historicalNames: ['example-history-missing'] };
  return { home, store, config, aiw, inputs };
}
export function snapshot(store: Store): string {
  return JSON.stringify(store.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all()
    .map(({ name }) => [name, store.db.prepare(`SELECT * FROM "${name}" ORDER BY rowid`).all()]));
}
