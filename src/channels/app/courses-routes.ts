import { pluginOrigin } from './origin.ts';
import { readActiveCloudIdentity } from '../../cloud/identity.ts';
import { signedFetch } from '../../cloud/cli.ts';
import type { AppHandler } from './http.ts';

// A course file is about 100 KB; anything far larger is not one.
export const COURSE_BYTES_MAX = 4 * 1024 * 1024;
// Per node, so two nodes fit inside the plugin's own 8 s wait:
// a stuck first node must leave time to try the second.
export const COURSE_NODE_MS = 3500;

// Reads at most max bytes; undefined when the body is larger.
async function readCapped(res: Response, max: number): Promise<Buffer | undefined> {
  if (!res.body) return Buffer.alloc(0);
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of res.body) {
    size += chunk.byteLength;
    if (size > max) { await res.body.cancel().catch(() => {}); return; }
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

export function coursesRoute(options: { authenticate: (token: unknown) => string | undefined; cloudPath: string; fetcher?: typeof fetch; nodeMs?: number }): AppHandler {
  return async (request, response, signal) => {
    const local = pluginOrigin(request);
    if (!local || !options.authenticate(request.headers['x-heya-plugin-token'])) { response.error(403, 'courses-unavailable'); return; }
    const path = request.pathname.slice('/internal/courses/'.length);
    if (request.query.size || !/^(?:index\.json|[a-z][a-z0-9-]{1,39}\/[a-z][a-z0-9-]{1,39}\.json)$/.test(path)) { response.error(400, 'courses-unavailable'); return; }
    let identity;
    try { identity = readActiveCloudIdentity(options.cloudPath); } catch {}
    if (!identity || identity.revoked) { response.error(401, 'account-required'); return; }
    for (const [i, node] of identity.nodes.entries()) {
      const last = i === identity.nodes.length - 1;
      // One deadline for the request and its body, so a node that trickles is cut too.
      const deadline = AbortSignal.any([signal, AbortSignal.timeout(options.nodeMs ?? COURSE_NODE_MS)]);
      const fetcher: typeof fetch = (url, init) => (options.fetcher ?? fetch)(url, { ...init, redirect: 'error', signal: deadline });
      try {
        const upstream = await signedFetch(fetcher, identity, node, 'GET', '/v1/courses/' + path);
        if (upstream.status >= 500 && !last) { await upstream.body?.cancel().catch(() => {}); continue; }
        const body = await readCapped(upstream, COURSE_BYTES_MAX);
        if (!body) { response.error(502, 'courses-unavailable'); return; }
        if (upstream.status >= 200 && upstream.status < 300) {
          // The bytes as served: the plugin checks their size and sha256 against index.json.
          const res = response.raw;
          if (res.headersSent || res.writableEnded || res.destroyed) return;
          res.writeHead(upstream.status, { 'Content-Type': 'application/json', 'Content-Length': body.length, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
          res.end(body);
          return;
        }
        let json: unknown;
        try { json = JSON.parse(body.toString('utf8')); } catch { response.error(502, 'courses-unavailable'); return; }
        const retry = upstream.status === 429 ? upstream.headers.get('retry-after') : null;
        response.json(upstream.status, json, retry && /^\d{1,6}$/.test(retry) ? { 'Retry-After': retry } : undefined);
        return;
      } catch {
        if (signal.aborted) return;
      }
    }
    response.error(503, 'courses-unavailable');
  };
}
