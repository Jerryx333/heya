// Resolve the active main choice from its sole database source without mutating files.
import { resolveAccountPick } from './account-identity.ts';
import { DatabaseSync } from 'node:sqlite';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { object, parsePickKey, validateCatalog, validPick } from './catalog.ts';
import type { Config } from '../config/index.ts';

// An activated catalog keeps its switches in `pauses`: a `disabled` left on an account
// from before the cutover is historical input and must not stop it again.
export function activeAccountConfig(raw: Record<string, unknown>): Record<string, unknown> {
  if (raw.agentCatalogVersion !== 1 || !object(raw.accounts)) return raw;
  const accounts = Object.fromEntries(Object.entries(raw.accounts).map(([id, account]) => {
    if (!object(account)) return [id, account];
    const { disabled: _, ...rest } = account; return [id, rest];
  }));
  return { ...raw, accounts };
}

export function activeAgentConfig(raw: Record<string, unknown>, home: string): Record<string, unknown> {
  if (raw.agentCatalogVersion !== 1) return raw;
  raw = activeAccountConfig(raw);
  if (raw.seats !== undefined || raw.seatRoles !== undefined) throw new Error('Agent catalog cannot coexist with legacy seats');
  const cat = validateCatalog(raw.agents, raw.accounts as Config['accounts']);
  const current = join(home, 'heya.db');
  const path = existsSync(current) ? current : join(home, 'pal.db');
  if (!existsSync(path)) throw new Error('Agent catalog choices missing');
  const db = new DatabaseSync(path, { readOnly: true, timeout: 5000 }); // as the store's busy_timeout
  try {
    const state = db.prepare('SELECT value FROM migration_state WHERE key=?').get('agent-catalog-cutover-v1')?.value;
    if (state !== 'done' && state !== 'db-done') throw new Error('Agent catalog migration incomplete');
    const row = db.prepare('SELECT value FROM agent_choice WHERE key=?').get('main');
    const parsed = typeof row?.value === 'string' ? parsePickKey(row.value) : null;
    const pick = parsed && resolveAccountPick(cat, parsed);
    const def = pick && cat[pick.agent], account = def && def.accounts[pick!.account];
    if (!pick || !def || !account || validPick(cat, pick, 'main')) throw new Error('Agent main choice invalid');
    const { seat: _seat, account: _account, model: _model, effort: _effort, fallbackSeat: _fallback, ...agent } = object(raw.agent) ? raw.agent : {};
    const storedRuntime = db.prepare("SELECT value FROM metadata WHERE key='agent-runtime-path'").get()?.value;
    const runtime: unknown = typeof storedRuntime === 'string' ? JSON.parse(storedRuntime) : undefined;
    return { ...raw, ...(typeof runtime === 'string' ? { aiwConfig: runtime } : {}), agent: { ...agent, kind: def.runner, ...(account.credential ? { account: account.credential } : {}),
      ...(pick.model === '@default' ? {} : { model: pick.model }), ...(pick.effort ? { effort: pick.effort } : {}) } };
  } finally { db.close(); }
}
