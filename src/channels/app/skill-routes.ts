import { homedir } from 'node:os';
import { join } from 'node:path';
import { realpathSync, statSync } from 'node:fs';
import type { AppRequest, AppResponse } from './http.ts';
import { jsonObject } from './input.ts';
import { SkillError, type SkillErrorCode } from '../../skills/bundle.ts';
import { readCatalog } from '../../skills/catalog.ts';
import { planIn, viewIn } from '../../skills/words.ts';
import { lang } from '../../l10n/index.ts';
import { CONFIRMS, apply, borrow, cachedCatalog, ownerView, plan, refresh, remove, setEnabled, skillsDir, unborrow, usesLocalSkillFolder, view, type Confirm, type Home, type Plan, type SkillsView, type Source } from '../../skills/home.ts';

// Heya's skills page (docs/app-api.md「技能」): what is installed and what the store
// offers, a plan for a skill from the store, a folder or a GitHub link, and the apply of
// that very plan; the switch and the removal. Everything is src/skills/home.ts's, which
// `heya skills` calls too. Every heya manages its skills since 2026-11-12 (the owner's too);
// with api.home.managed false (no daemon passes it now) the two reads answer and every
// write is 403 unmanaged.
export type SkillsApi = { home: Home; whitelist: () => Map<string, string> };
export const SKILL_ROUTE_NAMES = ['GET /api/skills', 'POST /api/skills/refresh', 'POST /api/skills/plan', 'POST /api/skills/apply', 'POST /api/skills/set', 'POST /api/skills/remove',
  'POST /api/skills/borrow', 'POST /api/skills/unborrow'];
export const skillsRoute = (method: string, pathname: string): boolean => SKILL_ROUTE_NAMES.includes(`${method} ${pathname}`);

const STATUS: Record<SkillErrorCode, number> = {
  invalid: 400, 'unsafe-path': 400, 'too-large': 400, incompatible: 400,
  'unknown-skill': 404, 'plan-gone': 404,
  conflict: 409, 'needs-confirm': 409, blocked: 409, busy: 409, builtin: 409,
  unmanaged: 403, 'local-only': 403,
  signature: 502, integrity: 502, rollback: 502, network: 502,
};
const STALE_MS = 6 * 3_600_000;
let refreshing = false;

// The owner's whitelist as name → directory, the way the sessions' plugin resolves it.
export function whitelisted(names: readonly string[] | undefined, source = join(homedir(), '.claude', 'skills')): Map<string, string> {
  const found = new Map<string, string>();
  for (const name of names ?? []) {
    try { const real = realpathSync(join(source, name)); if (statSync(join(real, 'SKILL.md')).isFile()) found.set(name, real); } catch { /* not there now */ }
  }
  return found;
}

const seen = (api: SkillsApi): SkillsView => (api.home.managed ? view(api.home) : ownerView(api.home, api.whitelist()));
// What goes to the page: the store's skills in the language Heya shows (src/skills/words.ts).
const shown = (api: SkillsApi, now: SkillsView = seen(api)): SkillsView => viewIn(now, cachedCatalog(api.home), lang());
export function skillsLocalOnly(request: Pick<AppRequest, 'method' | 'pathname' | 'body'>): boolean {
  if (request.method !== 'POST' || request.pathname !== '/api/skills/plan') return false;
  const body = jsonObject(request.body);
  return usesLocalSkillFolder(body?.from, body?.update);
}

const shownPlan = (h: Home, made: Plan): Plan => planIn(made, cachedCatalog(h), lang());

// local: the request is this Mac's own App (only it may name a folder). changed: a write
// went through, or a catalog fetched in the background arrived: the settings revision moves
// and the App reads the page again.
export async function skillsRequest(api: SkillsApi | undefined, request: AppRequest, response: AppResponse, local: boolean, changed: () => void): Promise<void> {
  if (!api) { response.error(404, 'not-found'); return; }
  const h = api.home;
  try {
    if (request.method === 'GET') {
      const now = seen(api), at = now.catalog.fetchedAt === null ? 0 : Date.parse(now.catalog.fetchedAt);
      // The shelf is fetched when the page is first opened and every few hours after; the page does not wait for it.
      if (!refreshing && h.now() - at > STALE_MS) {
        refreshing = true;
        const before = readCatalog(h.managed ? join(skillsDir(h.home), '.catalog.json') : null, h.keys).catalog?.serial;
        void refresh(h).then(() => { if (readCatalog(h.managed ? join(skillsDir(h.home), '.catalog.json') : null, h.keys).catalog?.serial !== before) changed(); })
          .catch(() => {}).finally(() => { refreshing = false; });
      }
      response.json(200, shown(api, now)); return;
    }
    const body = request.body.length ? jsonObject(request.body) : {};
    if (!body) { response.error(400, 'invalid'); return; }
    const only = (...keys: string[]): boolean => Object.keys(body).every(key => keys.includes(key));
    if (request.pathname === '/api/skills/refresh') {
      if (!only()) { response.error(400, 'invalid'); return; }
      await refresh(h); changed();
      response.json(200, shown(api)); return;
    }
    if (request.pathname === '/api/skills/plan') {
      if (!local && usesLocalSkillFolder(body.from, body.update)) { response.error(403, 'local-only'); return; }
      const from = jsonObject(Buffer.from(JSON.stringify(body.from ?? null)));
      const source: Source | null = !from || Object.keys(from).length !== 1 ? null
        : typeof from.store === 'string' ? { store: from.store } : typeof from.path === 'string' ? { path: from.path } : typeof from.github === 'string' ? { github: from.github } : null;
      // {update:"<name>"}: the newer version of a skill installed from the store, the same plan as {from:{store}}.
      if (only('update') && typeof body.update === 'string') {
        const name = body.update;
        if (!view(h).installed.some(skill => skill.name === name && skill.group === 'store')) throw new SkillError('unknown-skill', 'not a skill installed from the store');
        response.json(200, shownPlan(h, await plan(h, { store: name }, { local }))); return;
      }
      if (!only('from') || !source) { response.error(400, 'invalid'); return; }
      response.json(200, shownPlan(h, await plan(h, source, { local }))); return;
    }
    if (request.pathname === '/api/skills/apply') {
      const confirmed = body.confirmed ?? [];
      if (!only('id', 'confirmed') || typeof body.id !== 'string' || !Array.isArray(confirmed) || confirmed.some(item => !CONFIRMS.includes(item as Confirm))) { response.error(400, 'invalid'); return; }
      const done = apply(h, body.id, confirmed as Confirm[]); changed();
      response.json(200, done); return;
    }
    if (typeof body.name !== 'string') { response.error(400, 'invalid'); return; }
    if (request.pathname === '/api/skills/set') {
      if (!only('name', 'enabled') || typeof body.enabled !== 'boolean') { response.error(400, 'invalid'); return; }
      setEnabled(h, body.name, body.enabled);
    } else if (request.pathname === '/api/skills/borrow' || request.pathname === '/api/skills/unborrow') {
      if (!only('name')) { response.error(400, 'invalid'); return; }
      if (request.pathname === '/api/skills/borrow') borrow(h, body.name); else unborrow(h, body.name);
    } else {
      if (!only('name')) { response.error(400, 'invalid'); return; }
      remove(h, body.name);
    }
    changed();
    response.json(200, { ok: true });
  } catch (error) {
    if (!(error instanceof SkillError)) throw error;
    // The code alone: a message may name a path of this Mac.
    response.error(STATUS[error.code], error.code);
  }
}
