// Preserve historical task overrides without borrowing today's main account.
import type { Store } from '../store/index.ts';
import type { MigrationReport } from './migration-types.ts';
import { efforts, parsePickKey, pickKey } from './catalog.ts';
import type { Effort, Pick } from './types.ts';

export function retainHistoricalPick(report: MigrationReport, p: Pick): void {
  const models = report.catalog[p.agent].accounts[p.account].models;
  let model = models.find(m => m.id === p.model);
  if (!model) { model = { id: p.model, label: p.model }; models.push(model); }
  if (p.effort) {
    if (!efforts.includes(p.effort)) throw new Error('historical-effort-invalid');
    model.efforts = efforts.filter(e => e === p.effort || model!.efforts?.includes(e));
  } else model.allowDefaultEffort = true;
}

export function historicalTaskLeads(store: Store, report: MigrationReport): Map<number, string> {
  const leads = new Map<number, string>();
  for (const task of store.prepare('SELECT id,kind,seat,model,effort FROM agent_tasks WHERE lead IS NULL').all()) {
    // Legacy unnamed sessions used the local login, not the main seat's credential.
    // Unknown/deleted names stay readable and retain their old resume behavior.
    if (typeof task.seat !== 'string') continue;
    const alias = report.aliases.find(a => a.name === task.seat && a.use === 'main')
      ?? report.aliases.find(a => a.name === task.seat && a.use === '*');
    const p = alias && parsePickKey(alias.pickKey);
    if (!p || report.catalog[p.agent]?.runner !== task.kind) continue;
    if (typeof task.model === 'string' && task.model) p.model = task.model;
    if (typeof task.effort === 'string' && task.effort) {
      if (!efforts.includes(task.effort as Effort)) throw new Error('historical-task-effort-invalid');
      p.effort = task.effort as Effort;
    }
    retainHistoricalPick(report, p);
    leads.set(Number(task.id), pickKey(p));
  }
  return leads;
}
