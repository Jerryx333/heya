// An activated Agent catalog for tests: choices live in agent_choice, the runtime table is
// generated from the catalog, and old seat names are aliases. No legacy seat tables.
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import type { Config, SeatTable } from '../src/config/index.ts';
import type { Catalog, LanePlan, Mode, Pick } from '../src/agents/types.ts';
import { initializeAgentChoices } from '../src/agents/initialize.ts';
import { Store } from '../src/store/index.ts';
import { readConfig } from '../src/config/index.ts';
import { bindActiveConfig } from '../src/agents/compat.ts';
import { registerRoster } from '../src/team/context.ts';
import { buildRuntimeTable, writeRuntimeTable } from '../src/agents/aiw-table.ts';
import type { ToolFile } from '../src/agents/private-tools.ts';
import { pickKey } from '../src/agents/catalog.ts';

// A pick written out in a test: the catalog's ids are branded types.
export const pickOf = (agent: string, account: string, model: string): Pick => ({ agent, account, model } as unknown as Pick);
export type AliasSpec = Pick | { pick: Pick; ceiling?: Mode };
export type CatalogFixtureSpec = {
  catalog: Catalog;
  accounts?: Config['accounts'];
  main: Pick;
  lanes?: Partial<Record<'change' | 'check' | 'research', LanePlan>>;
  aliases?: Record<string, AliasSpec>;
  // A hand-written effective table (what aiw would merge); default: the generated runtime table.
  aiw?: unknown;
  tools?: ToolFile;
  configExtra?: Record<string, unknown>;
  // Put pal's state under <temp>/.pal, so a test's projects under <temp> are not inside PAL_HOME.
  stateInSubdir?: boolean;
  // Leave aiwConfig out of config.json (the hook is given the table explicitly, as an old install).
  configAiw?: boolean;
};
const aliasPick = (value: AliasSpec): Pick & { ceiling?: Mode } =>
  'pick' in value ? { ...value.pick, ...(value.ceiling ? { ceiling: value.ceiling } : {}) } : value;

// Write config.json, the runtime table, the choices and the aliases into an existing home,
// without registering anything on a running Store owner. Callers open the Store themselves.
export function prepareCatalog(palHome: string, spec: CatalogFixtureSpec) {
  mkdirSync(palHome, { recursive: true });
  const aiwConfig = join(palHome, 'aiw.json');
  const first = Object.entries(spec.catalog).find(([, def]) => def.runner !== 'aiw')!;
  const [, mainDef] = first, mainAccount = Object.keys(mainDef.accounts)[0]!;
  const raw = {
    model: { provider: 'faux', responses: ['这台 Mac 只用测试。'] },
    discord: { transport: 'file', ownerUserId: 'owner', inbox: join(palHome, 'in'), outbox: join(palHome, 'out'), failSends: 0 },
    outbox: { retryBaseMs: 1000 },
    ...(spec.accounts ? { accounts: spec.accounts } : {}),
    agents: spec.catalog,
    agentCatalogVersion: 1 as const,
    ...(spec.configAiw === false ? {} : { aiwConfig }),
    agent: { kind: mainDef.runner, runtime: 'hc' as const, hcBin: join(palHome, 'herdr-core'), account: mainAccount },
    ...spec.configExtra,
  };
  writeFileSync(join(palHome, 'config.json'), JSON.stringify(raw));
  initializeAgentChoices(palHome, raw);
  const store = new Store(join(palHome, 'pal.db'));
  const aliases = Object.entries(spec.aliases ?? {}).map(([name, value]) => ({ name, pick: aliasPick(value) }));
  const tools: ToolFile = spec.tools ?? { version: 1, capabilities: ['tool-templates-v1'], tools: {
    claude: { kind: 'cli', adapter: 'claude', bin: '/example/claude', argv_rw: ['write'], argv_ro: ['read'] },
    'claude-code': { kind: 'cli', adapter: 'claude', bin: '/example/claude', argv_rw: ['write'], argv_ro: ['read'] },
    codex: { kind: 'cli', adapter: 'codex', bin: '/example/codex', argv_rw: ['write'], argv_ro: ['read'] },
  } };
  // The daemon's runtime writer reads this on every team change (initializeTeam). An empty
  // sibling seats.json keeps readAiwInput from picking up the Mac's installed aiw.
  writeFileSync(join(palHome, 'agent-tools.json'), JSON.stringify(tools));
  writeFileSync(join(palHome, 'seats.json'), JSON.stringify({ seats: {}, fallback: {} }));
  if (spec.aiw === undefined) {
    writeRuntimeTable(aiwConfig, buildRuntimeTable(spec.catalog, aliases.map(({ name, pick }) => ({
      name, use: '*', pickKey: pickKey(pick as Pick), ...((pick as { ceiling?: Mode }).ceiling ? { ceiling: (pick as { ceiling?: Mode }).ceiling } : {}) })), tools, spec.accounts));
  } else {
    writeFileSync(aiwConfig, JSON.stringify(spec.aiw));
  }
  store.transaction(() => {
    const put = store.prepare('INSERT INTO agent_choice(key,value,rev) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,rev=excluded.rev');
    put.run('main', pickKey(spec.main), 0);
    put.run('rev', '0', 0);
    for (const [lane, plan] of Object.entries(spec.lanes ?? {})) put.run(`lane:${lane}`, JSON.stringify(plan), 0);
    for (const { name, pick } of aliases) {
      const ceiling = (pick as { ceiling?: Mode }).ceiling;
      store.prepare('INSERT OR REPLACE INTO seat_alias(name,use,pick,ceiling) VALUES(?,?,?,?)')
        .run(name, '*', pickKey(pick), ceiling ?? null);
    }
  });
  return { store, aiwConfig, aliases };
}

export function catalogFixture(t: TestContext, spec: CatalogFixtureSpec) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'pal-catalog-'))), previous = process.env.PAL_HOME;
  const palHome = spec.stateInSubdir ? join(root, '.pal') : root;
  process.env.PAL_HOME = palHome;
  const prepared = prepareCatalog(palHome, spec);
  t.after(() => { prepared.store.close(); rmSync(root, { recursive: true, force: true });
    if (previous === undefined) delete process.env.PAL_HOME; else process.env.PAL_HOME = previous; });
  const config = readConfig(palHome);
  bindActiveConfig(prepared.store, config);
  registerRoster(prepared.store, config);
  return { home: root, palHome, store: prepared.store, config, aiwConfig: prepared.aiwConfig, seats: config.seats as SeatTable, aliases: prepared.aliases };
}
