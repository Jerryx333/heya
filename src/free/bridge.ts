import { refreshSourceModels, sourceModels } from './catalog.ts';
// The free bridge (docs/proposals/free-sources.md): a listener of the daemon's own on
// 127.0.0.1, apart from the app's port (that one is reached through the relay from afar).
// Claude Code sends Anthropic Messages here with the bridge's local key; the bridge reads
// the source's sign-in afresh, turns the request into the source's OpenAI chat request,
// and the answer (streamed or not) back. The sign-in never leaves this process: not in
// Claude Code, a file of ours, a log or an error. One request at a time goes to a source
// (one friend, one account: its limit is per account); the rest wait their turn. Nothing
// is retried once it has begun, and nothing is ever sent to another model or source.
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { closeSync, mkdirSync, openSync, readFileSync, writeSync, constants } from 'node:fs';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { join } from 'node:path';
import { FREE_SOURCES, isFreeSource, readToken, type FreeSource, type FreeSourceId } from './sources.ts';
import { say } from '../l10n/index.ts';
import { StreamTranslator, Unsupported, fromOpenAI, toOpenAI, upstreamError, type AnthropicEvent, type AnthropicRequest } from './translate.ts';

export const BRIDGE_PORT_OFFSET = 7;
const MAX_BODY = 32 * 1024 * 1024;

export const bridgeKeyPath = (heyaHome: string) => join(heyaHome, 'free', 'bridge-key');
export const bridgeBase = (port: number, id: FreeSourceId) => `http://127.0.0.1:${port}/free/${id}`;

// The bridge's own key (not the source's sign-in): made once, kept, so sessions still
// running reach a restarted daemon. Made exclusively: two makers cannot both win.
export function bridgeKey(heyaHome: string): string {
  const path = bridgeKeyPath(heyaHome);
  mkdirSync(join(heyaHome, 'free'), { recursive: true, mode: 0o700 });
  try {
    const fd = openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600);
    try { writeSync(fd, randomBytes(32).toString('base64url') + '\n'); } finally { closeSync(fd); }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  }
  const key = readFileSync(path, 'utf8').trim();
  if (key.length < 32) throw new Error('free bridge key is unreadable');
  return key;
}

export type BridgeOptions = { port: number; home: string; heyaHome: string; fetch?: typeof fetch; log(line: string): void;
  sources?: Readonly<Record<string, FreeSource>> };
export type Bridge = { port: number; close(): Promise<void>; active(): number };

function send(response: ServerResponse, status: number, type: string, message: string): void {
  if (response.headersSent) return;
  response.writeHead(status, { 'content-type': 'application/json' });
  response.end(JSON.stringify({ type: 'error', error: { type, message } }));
}
const sse = (response: ServerResponse, events: AnthropicEvent[]) => {
  for (const { event, data } of events) response.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
};

async function readBody(request: IncomingMessage): Promise<string | undefined> {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const part of request as AsyncIterable<Buffer>) {
    size += part.length;
    if (size > MAX_BODY) return undefined;
    parts.push(part);
  }
  return Buffer.concat(parts).toString('utf8');
}

function keyOf(request: IncomingMessage): string {
  const header = request.headers['x-api-key'];
  if (typeof header === 'string' && header) return header;
  const auth = request.headers.authorization ?? '';
  return auth.startsWith('Bearer ') ? auth.slice(7) : '';
}
const sameKey = (given: string, key: string) => {
  const a = Buffer.from(given), b = Buffer.from(key);
  return a.length === b.length && timingSafeEqual(a, b);
};

// Lines of an SSE body, as the source sends them, whatever the chunks' edges.
async function* sseData(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const decoder = new TextDecoder();
  let rest = '';
  for await (const piece of body as unknown as AsyncIterable<Uint8Array>) {
    rest += decoder.decode(piece, { stream: true });
    let at: number;
    while ((at = rest.indexOf('\n')) >= 0) {
      const line = rest.slice(0, at).replace(/\r$/, '');
      rest = rest.slice(at + 1);
      if (line.startsWith('data:')) yield line.slice(5).trim();
    }
  }
  rest += decoder.decode();
  if (rest.startsWith('data:')) yield rest.slice(5).trim();
}

export async function startFreeBridge(options: BridgeOptions): Promise<Bridge> {
  const key = bridgeKey(options.heyaHome);
  const sources = options.sources ?? FREE_SOURCES;
  const doFetch = options.fetch ?? fetch;
  const queues = new Map<string, Promise<void>>();
  let active = 0;

  const turn = (id: string, job: () => Promise<void>): Promise<void> => {
    const run = (queues.get(id) ?? Promise.resolve()).then(job, job);
    queues.set(id, run.catch(() => {}));
    return run;
  };

  async function messages(source: FreeSource, request: AnthropicRequest, response: ServerResponse, signal: AbortSignal): Promise<void> {
    const model = request.model, label = source.label;
    if (!options.sources) await refreshSourceModels({ home: options.home, source, fetch: options.fetch });
    const allowed = options.sources ? source.models : [...source.models, ...sourceModels().map(m => m.id)];
    if (!allowed.includes(model)) {
      send(response, 400, 'invalid_request_error', say().freeOnlyFree(label, source.models.join(', '), String(model).slice(0, 80)));
      return;
    }
    let body: ReturnType<typeof toOpenAI>;
    try { body = toOpenAI(request, model); } catch (error) {
      if (error instanceof Unsupported) { send(response, 400, 'invalid_request_error', say().freeUnsupported(error.message)); return; }
      throw error;
    }
    const token = readToken(source, options.home);
    if (!token.ok) {
      // 400, not 401 or 403: Claude Code would ask its key helper again and again (translate.ts upstreamError).
      send(response, 400, 'invalid_request_error', token.why === 'missing' ? say().freeSignedOut(label) : say().freeUnreadable(label));
      return;
    }
    const upstream = await doFetch(`${source.upstream.replace(/\/$/, '')}/chat/completions`, {
      method: 'POST', signal, headers: { 'content-type': 'application/json', authorization: `Bearer ${token.token}` }, body: JSON.stringify(body),
    });
    if (!upstream.ok) {
      const said = (await upstream.text().catch(() => '')).slice(0, 2000);
      const mapped = upstreamError(upstream.status, said, label);
      options.log(`free bridge: ${source.id} answered ${upstream.status}`);
      send(response, mapped.status, mapped.type, mapped.message);
      return;
    }
    if (!body.stream) {
      let answer: Record<string, unknown>;
      try { answer = await upstream.json() as Record<string, unknown>; } catch { send(response, 502, 'api_error', say().freeBadAnswer(label)); return; }
      const message = fromOpenAI(answer, model);
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify(message));
      return;
    }
    if (!upstream.body) { send(response, 502, 'api_error', say().freeNoAnswer(label)); return; }
    response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
    const translator = new StreamTranslator(model);
    try {
      for await (const data of sseData(upstream.body)) {
        if (data === '[DONE]') break;
        let chunk: Record<string, unknown>;
        try { chunk = JSON.parse(data) as Record<string, unknown>; } catch { continue; }
        sse(response, translator.push(chunk));
      }
      sse(response, translator.end());
    } catch (error) {
      const message = error instanceof Unsupported ? say().freeStreamBroken(error.message) : say().freeStreamCut;
      sse(response, [{ event: 'error', data: { type: 'error', error: { type: 'api_error', message } } }]);
    }
    response.end();
  }

  const server = createServer((request, response) => {
    void (async () => {
      // A page in a browser could reach 127.0.0.1 too: none is let in.
      if (request.headers.origin !== undefined) { send(response, 403, 'permission_error', 'forbidden'); return; }
      if (!sameKey(keyOf(request), key)) { send(response, 401, 'authentication_error', say().freeBadKey); return; }
      const match = /^\/free\/([a-z0-9-]+)\/v1\/messages(\/count_tokens)?$/.exec((request.url ?? '').split('?')[0]!);
      const id = match?.[1];
      if (request.method !== 'POST' || !match || !isFreeSource(id) || !sources[id]) { send(response, 404, 'not_found_error', 'not found'); return; }
      const source = sources[id]!;
      const raw = await readBody(request);
      if (raw === undefined) { send(response, 413, 'request_too_large', say().freeTooLarge); return; }
      let parsed: AnthropicRequest;
      try { parsed = JSON.parse(raw) as AnthropicRequest; } catch { send(response, 400, 'invalid_request_error', say().freeNotJson); return; }
      if (match[2]) {
        // An estimate (a quarter of the characters): the source has no counting of its own.
        const size = JSON.stringify([parsed.system ?? '', parsed.messages ?? [], parsed.tools ?? []]).length;
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ input_tokens: Math.ceil(size / 4) }));
        return;
      }
      const controller = new AbortController();
      response.on('close', () => { if (!response.writableFinished) controller.abort(); });
      await turn(id, async () => {
        if (controller.signal.aborted) return;
        active++;
        try { await messages(source, parsed, response, controller.signal); } catch (error) {
          if (!controller.signal.aborted) {
            options.log(`free bridge: ${id} failed (${(error as Error).name})`);
            if (response.headersSent) response.end(); else send(response, 502, 'api_error', say().freeUnreachable(source.label));
          }
        } finally { active--; }
      });
    })().catch(() => { if (!response.headersSent) send(response, 500, 'api_error', 'internal'); else response.end(); });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port, '127.0.0.1', () => { server.off('error', reject); resolve(); });
  });
  const address = server.address();
  return {
    port: typeof address === 'object' && address ? address.port : options.port,
    active: () => active,
    close: () => new Promise(resolve => { server.closeAllConnections(); server.close(() => resolve()); }),
  };
}
