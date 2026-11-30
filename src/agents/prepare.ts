// Read-only migration preparation. Every compatibility check precedes persistent writes.
import type { Store } from '../store/index.ts';
import type { MigrateInputs, MigrationReport } from './migration-types.ts';
import { migrate } from './legacy.ts';
import { privateTools, mergeTools, type ToolFile } from './private-tools.ts';
import { buildRuntimeTable, type RuntimeTable } from './aiw-table.ts';
import { assertRuntimeCompatibility } from './runtime-compat.ts';
import { historicalTaskLeads, retainHistoricalPick } from './historical-tasks.ts';
import { parsePickKey } from './catalog.ts';

export type PreparedAgents = { report: MigrationReport; templates: ToolFile; runtime: RuntimeTable };
export function prepareAgents(store: Store, inputs: MigrateInputs, shipped: ToolFile): PreparedAgents {
  const prepared = privateTools(inputs.aiw, shipped);
  const report = migrate(store, { ...inputs, legacyConfig: inputs.legacyConfig ?? inputs.config, aiw: prepared.aiw }, { dryRun: true });
  const current = store.previousAgentOptions('main');
  if (current?.seat) {
    const alias = report.aliases.find(a => a.name === current.seat && a.use === 'main') ?? report.aliases.find(a => a.name === current.seat && a.use === '*');
    const selected = alias && parsePickKey(alias.pickKey);
    if (!selected) throw new Error('migration-current-main-missing');
    if (current.model) selected.model = current.model;
    if (current.effort) selected.effort = current.effort as typeof selected.effort;
    retainHistoricalPick(report, selected);
    report.team.main = selected;
  }
  historicalTaskLeads(store, report);
  const runtime = buildRuntimeTable(report.catalog, report.aliases, mergeTools(shipped, prepared.templates), inputs.config.accounts,
    new Set(report.pauses.map(p => p.target)), inputs.aiw, prepared.retired);
  assertRuntimeCompatibility(inputs.aiw, runtime);
  return { report, templates: mergeTools(shipped, prepared.templates), runtime };
}
