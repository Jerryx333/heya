import { appEngine } from '../../agents/app-registry.ts';
import { connectors } from '../../agents/connectors.ts';
import { detectTool } from '../../setup/tool-cli.ts';
import { divisionSyncIssues } from '../../computers/settings-sync.ts';
import type { AppChannel } from './index.ts';
import type { AppResponse } from './http.ts';
import { heyaHome, readConfig } from '../../config/index.ts';
import type { AppRequest } from './http.ts';
import { jsonObject } from './input.ts';
import { whereSuffix } from './error-where.ts';
import { answerCheckSuggestion } from '../../agents/check-suggestion.ts';
import { Conflict } from '../../agents/team.ts';
import { activePage, TeamWriteError, writeActiveTeam } from '../../agents/active-page.ts';
import { saveCatalogModels } from '../../agents/model-refresh.ts';
import { refreshSourceModels, sourceModels } from '../../free/catalog.ts';
import { favoriteModels, noteRecentModel, recentModels, setFavoriteModel } from '../../models/picks.ts';

// The model picker's 「最近用过」「收藏」: GET both; PUT a favorite on or off; POST a model just picked.
const MODEL_PICK_ROUTE_NAMES = ['GET /app/models/picks', 'PUT /app/models/favorites', 'POST /app/models/recent'];
export const CHECK_SUGGESTION_PATH = '/app/agents/check-suggestion';
export const AGENTS_ROUTE_NAMES = ['GET /app/agents', 'PUT /app/agents/team', `POST ${CHECK_SUGGESTION_PATH}`, ...MODEL_PICK_ROUTE_NAMES];
export async function agentsRequest(app: AppChannel, response: AppResponse, request?: AppRequest): Promise<void> {
  if (request && MODEL_PICK_ROUTE_NAMES.includes(`${request.method} ${request.pathname}`)) { modelPicksRequest(app, response, request); return; }
  await agentsPage(app, response, request);
}
function modelPicksRequest(app: AppChannel, response: AppResponse, request: AppRequest): void {
  if (request.method === 'GET') { response.json(200, { favorites: favoriteModels(app.store), recent: recentModels(app.store) }); return; }
  const body = jsonObject(request.body);
  const keys = body ? Object.keys(body) : [];
  const ok = request.method === 'PUT'
    ? body && keys.every(k => k === 'choice' || k === 'on') && typeof body.on === 'boolean' && setFavoriteModel(app.store, body.choice, body.on)
    : body && keys.every(k => k === 'choice') && noteRecentModel(app.store, body.choice);
  if (!ok) { response.error(400, 'invalid'); return; }
  response.json(200, { favorites: favoriteModels(app.store), recent: recentModels(app.store) });
}
async function agentsPage(app: AppChannel, response: AppResponse, request?: AppRequest): Promise<void> {
  const home = app.options.aiwConfig?.home ?? app.options.toolkitHome ?? heyaHome();
  // Which step failed goes in the log, with the error type and where in src/ it was thrown
  //, never its message, as http.ts does for every 500.: 11-18 a quarter hour of 500s left nothing to go on.
  const step = <T>(name: string, run: () => T): T => {
    try { return run(); } catch (error) { app.log(`app agents: ${name} failed cause=${error instanceof Error ? error.name : 'Error'}${whereSuffix(error)}`); throw error; }
  };
  const config = step('config', () => readConfig(home));
  if (config.agentCatalogVersion !== 1) { response.error(503, 'agent-catalog-not-ready'); return; }
  const reply = async (page: ReturnType<typeof activePage>) => {
    if (request?.via !== 'local' || !appEngine()) page.connectable = page.connectable.filter(entry => entry.kind !== 'app');
    if (request?.via === 'local') await Promise.all(connectors.map(async c => {
      const entry = page.connectable.find(row => row.id === c.id);
      if (entry) Object.assign(entry, await detectTool(c, home));
    }));
    const names = new Map(app.options.computers?.directory?.list()
      .filter(row => row.mode === 'peer' && row.error !== 'key-changed').map(row => [row.id, row.name]) ?? []);
    const grouped = new Map<string, Set<string>>();
    for (const { origin, labels } of divisionSyncIssues(app.store.db)) {
      const computer = names.get(origin);
      if (!computer) continue;
      const known = grouped.get(computer) ?? new Set<string>();
      for (const label of labels) known.add(label);
      grouped.set(computer, known);
    }
    response.json(200, { ...page, divisionSyncIssues: [...grouped].map(([computer, labels]) => ({ computer, labels: [...labels] })) });
  };
  if (request?.pathname === CHECK_SUGGESTION_PATH) {
    const body = jsonObject(request.body);
    if (!body || typeof body.accept !== 'boolean' || typeof body.rev !== 'string' || !/^\d+$/.test(body.rev)
      || !Number.isSafeInteger(Number(body.rev)) || Object.keys(body).some(k => k !== 'rev' && k !== 'accept')) {
      response.error(400, 'invalid'); return;
    }
    try {
      answerCheckSuggestion(app.store, config, Number(body.rev), body.accept, app.now(), request.headers['if-match']);
    } catch (error) {
      if (!(error instanceof Conflict)) throw error;
      response.error(409, error.message); return;
    }
    await reply(activePage(app.store, config)); app.push(); return;
  }
  if (request?.method !== 'PUT') {
    // Folding newly seen models into the catalog is a side job of opening the page: when it
    // fails, the page still lists what the catalog has now.
    try {
      step('model refresh', () => {
        if (Object.values(config.agents ?? {}).some(a => Object.values(a.accounts).some(c => c.modelSource === 'xhz'))) void refreshSourceModels();
        saveCatalogModels(app.store, config, home, app.models.list(app.now()), sourceModels());
      });
    } catch { /* Logged; the page below is still served. */ }
    await reply(step('page', () => app.store.transaction(() => activePage(app.store, config)))); return;
  }
  const body = jsonObject(request.body);
  if (!body) { response.error(400, 'invalid'); return; }
  try {
    await reply(writeActiveTeam(app.store, config, body)); app.push();
  } catch (error) {
    if (error instanceof TeamWriteError) response.error(error.status, error.message);
    else throw error;
  }
}
