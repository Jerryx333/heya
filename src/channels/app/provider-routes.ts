// Heya 设置 → AI: the API-key providers kept in Heya ( 第②步,,  in the requirements). Every
// route is this Mac's own (LOCAL_ROUTES): a phone neither reads nor changes them.
//   GET    /api/ai/presets                       Heya's vendor list, with the agents each can serve
//   GET    /api/ai/providers                     Heya's providers with their Heya accounts, and the legacy ones
//   POST   /api/ai/providers                     {preset|custom, key, agents}: add, test, then the accounts
//   POST   /api/ai/providers/<id>/key            {key}: checked with the vendor first
//   POST   /api/ai/providers/<id>/models         fetch the model list again
//   POST   /api/ai/providers/<id>/agents         {agents}: which agents sit on it
//   POST   /api/ai/providers/<id>/(disable|enable)
//   DELETE /api/ai/providers/<id>
// The service (src/providers/service.ts) does the work; this file checks the body and maps
// its error codes. No key is ever sent back or logged.
import type { AppChannel } from './index.ts';
import type { AppRequest, AppResponse } from './http.ts';
import { jsonObject, only } from './input.ts';
import { PROVIDER_STATUS_CODES, ApiProviderError, type AddTarget, type ApiProviders } from '../../providers/service.ts';
import { MAGPIE_ID } from '../../config/accounts.ts';

const FIXED = new Map([['GET /api/ai/presets', 'presets'],
  ['POST /api/ai/providers/migrate', 'migrate'], ['GET /api/ai/providers', 'list'], ['POST /api/ai/providers', 'add']]);
const ITEM = /^\/api\/ai\/providers\/([^/]{1,64})(?:\/(key|models|agents|disable|enable|sync-retry|sync-keep|sync-delete))?$/;

export const PROVIDER_ROUTE_NAMES = ['POST /api/ai/providers/migrate', 'GET /api/ai/presets', 'GET /api/ai/providers', 'POST /api/ai/providers',
  'POST /api/ai/providers/:id/:action', 'DELETE /api/ai/providers/:id'];
export const providerRoute = (method: string, pathname: string): boolean => {
  if (FIXED.has(`${method} ${pathname}`)) return true;
  const item = ITEM.exec(pathname);
  return !!item && MAGPIE_ID.test(item[1]!) && (item[2] ? method === 'POST' : method === 'DELETE');
};

const agentsOk = (value: unknown): value is Array<'claude' | 'codex'> =>
  Array.isArray(value) && value.length > 0 && value.every(agent => agent === 'claude' || agent === 'codex');
const keyOk = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= 1000 && !/[\s\p{Cc}]/u.test(value);
const urlOk = (value: unknown) => value === undefined || (typeof value === 'string' && /^https?:\/\/[^\s]{1,500}$/.test(value));

function target(body: Record<string, unknown>): AddTarget | undefined {
  if (typeof body.preset === 'string' && body.custom === undefined) return MAGPIE_ID.test(body.preset) ? { preset: body.preset } : undefined;
  const custom = body.custom;
  if (body.preset !== undefined || custom === null || typeof custom !== 'object' || Array.isArray(custom)) return undefined;
  const fields = custom as Record<string, unknown>;
  if (!only(fields, ['name', 'chat', 'responses', 'anthropic']) || typeof fields.name !== 'string' || !fields.name.trim() || fields.name.length > 40) return undefined;
  if (![fields.chat, fields.responses, fields.anthropic].every(urlOk)) return undefined;
  return { custom: { name: fields.name.trim(), ...(['chat', 'responses', 'anthropic'] as const).reduce((out, key) => fields[key] ? { ...out, [key]: fields[key] as string } : out, {}) } };
}

export async function providerRequest(channel: AppChannel, request: AppRequest, response: AppResponse): Promise<void> {
  const service: ApiProviders | undefined = channel.options.providers;
  if (!service) { response.error(404, 'not-found'); return; }
  const body = request.body.length === 0 ? {} : jsonObject(request.body);
  if (!body) { response.error(400, 'invalid'); return; }
  const fixed = FIXED.get(`${request.method} ${request.pathname}`);
  try {
    if (fixed === 'migrate') {
      if (Object.keys(body).length) { response.error(400, 'invalid'); return; }
      response.json(200, await service.migrate()); return;
    }
    if (fixed === 'presets') { response.json(200, { groups: await service.presets() }); return; }
    if (fixed === 'list') { response.json(200, service.list()); return; }
    if (fixed === 'add') {
      const what = only(body, ['preset', 'custom', 'key', 'agents']) ? target(body) : undefined;
      if (!what || !keyOk(body.key) || !agentsOk(body.agents)) { response.error(400, 'invalid'); return; }
      response.json(200, await service.add(what, body.key, body.agents)); return;
    }
    const [, id, action] = ITEM.exec(request.pathname)!;
    if (action === 'key') {
      if (!only(body, ['key']) || !keyOk(body.key)) { response.error(400, 'invalid'); return; }
      await service.changeKey(id!, body.key); response.json(200, { id }); return;
    }
    if (action === 'agents') {
      if (!only(body, ['agents']) || !agentsOk(body.agents)) { response.error(400, 'invalid'); return; }
      await service.setAgents(id!, body.agents); response.json(200, { id }); return;
    }
    if (Object.keys(body).length) { response.error(400, 'invalid'); return; }
    if (action === 'sync-keep') { response.json(200, await service.keepQuarantined(id!)); return; }
    if (action === 'sync-delete') { response.json(200, await service.deletePendingProvider(id!)); return; }
    if (action === 'sync-retry') { response.json(200, await service.retrySync(id!)); return; }
    if (action === 'models') { response.json(200, { id, models: await service.refreshModels(id!) }); return; }
    if (action === 'disable' || action === 'enable') { service.setDisabled(id!, action === 'disable'); response.json(200, { id }); return; }
    await service.remove(id!); response.json(200, { id });
  } catch (error) {
    if (!(error instanceof ApiProviderError)) throw error;
    response.json(PROVIDER_STATUS_CODES[error.code] ?? 400, { error: error.code, message: error.message, ...(error.existing ? { existing: error.existing } : {}) });
  }
}
