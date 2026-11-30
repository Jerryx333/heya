// Feature modules (docs/design/app.md「功能模块」): a feature such as Practice English is a native page in Heya
// plus a small service on this Mac in the feature's own repository, which keeps its own data. heya knows none of
// them: it lists the names in config.app.plugins and passes a signed request on to that service, as Home Assistant's
// Supervisor does for its add-ons. Nothing of the device's signature, the Access token or cookies goes there, and
// only a few response headers come back.
import { request as httpRequest } from 'node:http';
import { parseSignal, type Signal } from './signal.ts';
import type { AppRequest, AppResponse } from './http.ts';

export type PluginConfig = { name: string; url: string; title?: string };
export const PLUGIN_NAME = /^[a-z0-9-]{1,32}$/;
// GET /api/plugins/<name>/<path>; the path as the client wrote it (percent-encoded), at most this long.
export const PLUGIN_PATH = /^\/api\/plugins\/([a-z0-9-]{1,32})(\/[A-Za-z0-9._~!$&'()*+,;=:@%/-]{0,512})?$/;
const RESPONSE_LIMIT = 8 * 1024 * 1024;
const TIMEOUT_MS = 30_000;
const PASS_BACK = ['content-type', 'content-length', 'cache-control'];

// http://127.0.0.1:<port> or http://localhost:<port>, nothing after the port (80 written out is fine).
export function pluginUrl(value: unknown): boolean {
  const match = typeof value === 'string' ? /^http:\/\/(?:127\.0\.0\.1|localhost):([1-9][0-9]{0,4})$/.exec(value) : null;
  return !!match && Number(match[1]) <= 65535;
}

// GET /api/plugins: the names, never where they listen.
export function pluginList(plugins: PluginConfig[] | undefined, response: AppResponse): void {
  response.json(200, { plugins: (plugins ?? []).map(plugin => ({ name: plugin.name })) });
}

// GET or POST /api/plugins/<name>/<path>?<query> → <url><path>?<query>. The service not answering is 502
// plugin-down, too slow 504 plugin-timeout, an answer over 8 MiB 502 plugin-too-large.
export async function pluginProxy(plugins: PluginConfig[] | undefined, request: AppRequest, response: AppResponse, signal: AbortSignal, onSignal?: (pluginName: string, signal: Signal) => void): Promise<void> {
  const match = PLUGIN_PATH.exec(request.pathname);
  const plugin = match && (plugins ?? []).find(item => item.name === match[1]);
  if (!match || !plugin) { response.error(404, 'not-found'); return; }
  if (request.method === 'GET' && request.body.length) { response.error(400, 'invalid'); return; }
  const path = (match[2] ?? '/') + (request.path.length > request.pathname.length ? request.path.slice(request.pathname.length) : '');
  const target = /^http:\/\/([^:]+):([0-9]+)$/.exec(plugin.url)!;
  const type = request.headers['content-type'];
  const answer = await new Promise<{ status: number; headers: Record<string, string>; body: Buffer } | { error: [number, string] }>(resolve => {
    const outgoing = httpRequest({ host: target[1], port: Number(target[2]), method: request.method, path, agent: false, signal,
      headers: { accept: typeof request.headers.accept === 'string' ? request.headers.accept : '*/*', 'content-length': String(request.body.length),
        ...(request.method === 'POST' && typeof type === 'string' ? { 'content-type': type } : {}) } }, incoming => {
      const chunks: Buffer[] = [];
      let size = 0;
      incoming.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > RESPONSE_LIMIT) { incoming.destroy(); resolve({ error: [502, 'plugin-too-large'] }); return; }
        chunks.push(chunk);
      });
      incoming.on('end', () => {
        const header = incoming.headers['x-heya-signal'];
        const parsed = parseSignal(typeof header === 'string' ? header : undefined);
        if (parsed) { try { onSignal?.(plugin.name, parsed); } catch { /* Reporting cannot break the proxy. */ } }
        const headers: Record<string, string> = {};
        for (const name of PASS_BACK) { const value = incoming.headers[name]; if (typeof value === 'string') headers[name] = value; }
        resolve({ status: incoming.statusCode ?? 502, headers, body: Buffer.concat(chunks) });
      });
      incoming.on('error', () => resolve({ error: [502, 'plugin-down'] }));
    });
    outgoing.setTimeout(TIMEOUT_MS, () => { outgoing.destroy(); resolve({ error: [504, 'plugin-timeout'] }); });
    outgoing.on('error', () => resolve({ error: [502, 'plugin-down'] }));
    outgoing.end(request.body);
  });
  if (signal.aborted) return;
  if ('error' in answer) { response.error(...answer.error); return; }
  const raw = response.raw;
  raw.writeHead(answer.status, { 'content-type': 'application/octet-stream', 'cache-control': 'no-store', ...answer.headers,
    'content-length': String(answer.body.length), 'x-content-type-options': 'nosniff' });
  raw.end(answer.body);
}
