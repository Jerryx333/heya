// New installations start with catalog choices, without creating legacy seat tables.
import { join } from 'node:path';
import { Store } from '../store/index.ts';
import { defaultTeam, lanes } from './team.ts';
import { object, parsePickKey, pickKey, validateCatalog, validPick } from './catalog.ts';
import type { Catalog, Pick } from './types.ts';
import type { Config } from '../config/index.ts';

export function initializeAgentChoices(home: string, raw: Record<string, unknown>): void {
  const cat = validateCatalog(raw.agents, raw.accounts as Config['accounts']);
  const store = new Store(join(home, 'heya.db'));
  try {
    store.transaction(() => {
      const team = defaultTeam(cat);
      const previous = store.prepare("SELECT value FROM agent_choice WHERE key='main'").get()?.value;
      const p = typeof previous === 'string' ? parsePickKey(previous) : null;
      const choices = store.prepare('SELECT key,value FROM agent_choice').all();
      if (previous && (!p || validPick(cat, p, 'main') || choices.some(row => !validInitialChoice(cat, String(row.key), String(row.value))))) {
        // Reinitialization may follow loss of config.json. Preserve the old choices
        // for recovery, but do not leave the new config pointing at removed accounts.
        const snapshot = JSON.stringify({ choices: store.prepare('SELECT * FROM agent_choice').all(),
          aliases: store.prepare('SELECT * FROM seat_alias').all() });
        store.prepare('INSERT OR IGNORE INTO migration_state(key,value) VALUES(?,?)').run(`agent-init-backup:${Date.now()}`, snapshot);
        store.prepare('DELETE FROM agent_choice').run();
        store.prepare('DELETE FROM seat_alias').run();
        store.prepare("DELETE FROM metadata WHERE key='agent-runtime-path'").run();
        store.prepare("DELETE FROM metadata WHERE key='agents:main-chosen'").run(); // main is the default again
        store.prepare("DELETE FROM migration_state WHERE key='agent-catalog-cutover-v1:prepared'").run();
      }
      const put = store.prepare('INSERT OR IGNORE INTO agent_choice(key,value,rev) VALUES(?,?,0)');
      put.run('main', pickKey(team.main)); put.run('rev', '0');
      for (const [lane, plan] of Object.entries(team.hand)) put.run(`lane:${lane}`, JSON.stringify(plan));
      for (const [agent, def] of Object.entries(cat)) for (const [account, a] of Object.entries(def.accounts)) {
        put.run(`default:${agent}/${account}`, encodeURIComponent(a.models[0].id));
        store.prepare('INSERT OR IGNORE INTO source_prefs(source,trusted) VALUES(?,?)').run(`${agent}/${account}`, Number(a.private));
      }
      store.prepare("INSERT OR REPLACE INTO migration_state(key,value) VALUES('agent-catalog-cutover-v1','done')").run();
    });
  } finally { store.close(); }
}

function validInitialChoice(cat: Catalog, key: string, value: string): boolean {
  const known = (p: unknown): boolean => object(p) && typeof p.agent === 'string' && typeof p.account === 'string'
    && typeof p.model === 'string' && !validPick(cat, p as Pick, 'change');
  try {
    if (key.startsWith('lane:')) {
      if (!lanes.includes(key.slice(5) as typeof lanes[number])) return false;
      const plan = JSON.parse(value);
      return object(plan) && object(plan.primary) && (plan.primary.kind === 'self' || plan.primary.kind === 'pick' && known(plan.primary.pick))
        && Array.isArray(plan.backups) && plan.backups.every(known);
    }
    if (key.startsWith('default:')) return known(parsePickKey(`${key.slice(8)}:${value}`));
    return true;
  } catch { return false; }
}
