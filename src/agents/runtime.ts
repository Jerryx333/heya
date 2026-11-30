// Rebuild derived execution data from the catalog and choices; never edit generated rows.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Store } from '../store/index.ts';
import type { Config } from '../config/index.ts';
import { buildRuntimeTable, writeRuntimeTable } from './aiw-table.ts';
import type { Alias } from './migration-types.ts';
import type { PreparedAgents } from './prepare.ts';
import type { ToolFile } from './private-tools.ts';
import type { Mode, Use } from './types.ts';

export function refreshAgentRuntime(store: Store, config: Config): void {
  if (config.agentCatalogVersion !== 1 || !config.agents || !config.aiwConfig) throw new Error('agent-runtime-config');
  const tools: ToolFile = JSON.parse(readFileSync(join(dirname(store.attachmentsDir), 'agent-tools.json'), 'utf8'));
  writeRuntimeTable(config.aiwConfig, agentRuntimeWithTools(store, config, tools));
}
export function agentRuntimeWithTools(store: Store, config: Config, tools: ToolFile) {
  if (!config.agents) throw new Error('agent-runtime-config');
  const saved = store.prepare("SELECT value FROM migration_state WHERE key='agent-catalog-cutover-v1:prepared'").get()?.value;
  const original: PreparedAgents | undefined = saved ? JSON.parse(String(saved)) : undefined;
  const catalog = structuredClone(config.agents);
  const aliases: Alias[] = store.prepare('SELECT name,use,pick,ceiling FROM seat_alias').all().map(row => ({
    name: String(row.name), use: row.use as Use | '*', pickKey: String(row.pick), ...(row.ceiling ? { ceiling: row.ceiling as Mode } : {}) }));
  const retired = Object.fromEntries(Object.entries(original?.runtime.seats ?? {}).filter(([, row]) => !row.agent_pick && row.disabled === true));
  const pauses = new Set(store.prepare('SELECT target FROM pauses').all().map(row => String(row.target)));
  return buildRuntimeTable(catalog, aliases, tools, config.accounts, pauses, original?.runtime ?? {}, retired);
}
