import { isWindows } from '../../platform/os.ts';
import { createServer, type IncomingHttpHeaders, type IncomingMessage, type ServerResponse } from 'node:http';
import { unlinkSync } from 'node:fs';
import { UploadError, type Upload } from './upload.ts';
import { mainOrigin, type Via } from './origin.ts';
import { listenUnix } from './relay-listener.ts';
import { whereSuffix } from './error-where.ts';
import type { AddressInfo, Socket } from 'node:net';

// HTTP skeleton for the heya App: connection limit, read timeouts, body limit,
// JSON replies and one log line per request. Routing, signatures and the
// endpoints themselves belong to the handler.
export type AppRequest = { via: Via; localSocket?: boolean; legacyLocal?: boolean; remoteAddress?: string; method: string; path: string; pathname: string; query: URLSearchParams; headers: IncomingHttpHeaders; body: Buffer; bodySha256?: string; upload?: Upload };
export type AppResponse = {
  // The raw response, for long-lived streams such as SseHub.open; a handler
  // that writes to it directly owns the response from then on.
  readonly raw: ServerResponse;
  // headers: extra response headers, such as an ETag.
  json(status: number, body: unknown, headers?: Record<string, string>): void;
  // Contract error body {"error": code}; retryAfter (seconds) adds Retry-After.
  error(status: number, code: string, retryAfter?: number): void;
};
// signal aborts when the client disconnects before the response finished, or
// the server closes. close() waits for running handlers, so they must stop
// on abort.
export type AppHandler = (request: AppRequest, response: AppResponse, signal: AbortSignal) => Promise<void>;
export type AppServerOptions = {
  port: number; host?: string; relaySocket?: string; localSocket?: string; legacyLocal?: () => boolean; now?: () => number; handler: AppHandler; maxConnections?: number;
  headersTimeoutMs?: number; bodyTimeoutMs?: number; bodyLimit?: number; attachmentBodyLimit?: number; log?: (line: string) => void;
  // A larger body for a few routes, by the name they log under ("PUT /api/research/:slug").
  bodyLimits?: Record<string, number>;
  // The requests the handler serves, as "METHOD /path". Only these appear in
  // the log by name; any other method and path is the client's text, and its
  // line says UNKNOWN_ROUTE instead.
  routes?: Iterable<string>;
  receiveUpload?: (request: IncomingMessage) => Promise<Upload>;
  // Runs before an upload body is read; a refusal answers without writing to disk.
  precheckUpload?: (request: IncomingMessage) => { status: number; error: string; retryAfter?: number } | undefined;  // Every request as it ends: the name it logs under, its status (0: closed with none; a
  // connection turned away at the limit is 'connection limit' 503) and its milliseconds (request-watch.ts).
  onRequest?: (route: string, status: number, tookMs: number) => void;
};
export type AppServer = { listen(): Promise<number>; localListening(): boolean; close(): Promise<void> };

// An oversized body is read and dropped up to this many extra bytes so the
// 413 arrives before the connection closes; past it the connection is cut.
const DRAIN_LIMIT = 1024 * 1024;
// A turned-away connection gets this long to read its 503 and hang up.
const TURN_AWAY_MS = 1000;
const BUSY = 'HTTP/1.1 503 Service Unavailable\r\nContent-Type: application/json\r\nContent-Length: 16\r\n'
  + 'Cache-Control: no-store\r\nConnection: close\r\n\r\n{"error":"busy"}';

// A 400's code is the only thing that says which check refused a request: Heya shows a code it does not
// know as a bare 「没接住（400）」, so the log line carries it (2026-11-20: seat-disabled was found only by replaying
// the request offline). Only heya's own fixed codes reach it, never a value from the request.
const LOGGED_CODE = /^[a-z][a-z0-9-]{0,39}$/;
function reply(res: ServerResponse, refused?: (code: string) => void): AppResponse {
  const send = (status: number, body: unknown, extra?: Record<string, string>) => {
    if (res.headersSent || res.writableEnded || res.destroyed) return;
    const text = JSON.stringify(body) ?? 'null';
    res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(text), 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...extra });
    res.end(text);
  };
  return {
    raw: res,
    json: (status, body, headers) => send(status, body, headers),
    error: (status, code, retryAfter) => {
      if (status === 400 && !res.headersSent && LOGGED_CODE.test(code)) refused?.(code);
      send(status, { error: code }, retryAfter === undefined ? undefined : { 'Retry-After': String(Math.max(0, Math.ceil(retryAfter))) });
    },
  };
}

// What a request's log line says in place of a method and path not in routes.
export const UNKNOWN_ROUTE = 'unknown route';
const METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']);
// "/api/computer" of "/api/computer/triage/mirror"; undefined for a path with fewer than three segments.
function routePrefix(path: string): string | undefined {
  const parts = path.split('/');
  return parts.length > 3 && parts[0] === '' ? `/${parts[1]}/${parts[2]}` : undefined;
}

export function createAppServer(options: AppServerOptions): AppServer {
  const { port, host = '127.0.0.1', handler, maxConnections = 32, headersTimeoutMs = 10_000, bodyTimeoutMs = 10_000, bodyLimit = 64 * 1024 } = options;
  const log = options.log ?? (() => {});
  const routes = new Set(options.routes ?? []);
  // The first two path segments of the routes served ("/api/computer"): an unknown route's
  // line names its prefix only when it is one of these, so it never carries the client's text.
  const prefixes = new Set([...routes].map(route => routePrefix(route.slice(route.indexOf(' ') + 1))).filter(p => p !== undefined));
  const sockets = new Set<Socket>();
  const turnedAway = new WeakSet<Socket>();
  const running = new Set<Promise<void>>();
  let admitted = 0, closing = false, busyLoggedAt = 0, busySuppressed = 0;

  // Node enforces the header deadline. Body deadlines are route-specific below;
  // a server-wide requestTimeout would impose a total deadline on uploads.
  const makeServer = () => createServer({
    headersTimeout: headersTimeoutMs,
    requestTimeout: 0,
    connectionsCheckingInterval: Math.max(10, Math.min(1000, Math.floor(headersTimeoutMs / 4))),
  });

  // The watcher's failure is its own; it must not end the server's handler.
  const noteRequest = (route: string, status: number, tookMs: number) => { try { options.onRequest?.(route, status, tookMs); } catch { /* Not the request's. */ } };
  const turnAway = (socket: Socket) => {
    // Node's parser stays attached and reads whatever the client sends, so
    // the close does not reset the connection before the 503 is read; any
    // request it parses is ignored. A complete request ends Node's own
    // timeouts, hence the timer.
    turnedAway.add(socket);
    noteRequest('connection limit', 503, 0);
    socket.end(BUSY);
    const timer = setTimeout(() => socket.destroy(), TURN_AWAY_MS);
    timer.unref();
    socket.once('close', () => clearTimeout(timer));
    const now = Date.now();
    if (now - busyLoggedAt < 1000) { busySuppressed++; return; }
    log(`app http: connection limit reached, 503${busySuppressed ? ` (${busySuppressed} suppressed)` : ''}`);
    busyLoggedAt = now;
    busySuppressed = 0;
  };

  const onConnection = (socket: Socket) => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
    if (closing) { socket.destroy(); return; }
    if (admitted >= maxConnections) { turnAway(socket); return; }
    admitted++;
    socket.once('close', () => { admitted--; });
  };

  const listener = (fixed?: Via) => {
    const server = makeServer();
    server.maxHeadersCount = 0; // Keep all names within Node's byte limit for origin classification.
    server.on('connection', onConnection);
    server.on('request', (req, res) => {
      if (turnedAway.has(req.socket)) return;
      let via = fixed ?? mainOrigin(req.socket.remoteAddress, req.headers);
      if (!fixed && via === 'local' && options.legacyLocal) {
        // Windows has no local socket yet (Unix sockets only; its own channel is another task), so a
        // failed or missing socket there must not demote the main port: only legacyLocalTcp "off" does.
        try { if ((!isWindows && !localReady) || !options.legacyLocal()) via = 'proxy'; }
        catch { via = 'proxy'; }
      }
      serve(req, res, via, fixed === 'local');
    });
    return server;
  };
  const server = listener();
  const relay = options.relaySocket && !isWindows ? listener('relay') : undefined;
  const local = options.localSocket && !isWindows ? listener('local') : undefined;
  let localReady = !options.localSocket;
  let legacyLoggedAt = -Infinity;
  const cleanups: (() => void)[] = [];
  let listening: Promise<number> | undefined;

  function serve(req: IncomingMessage, res: ServerResponse, via: Via, localSocket: boolean) {
    const method = req.method ?? 'GET', path = req.url ?? '/';
    const mark = path.indexOf('?');
    const pathname = mark < 0 ? path : path.slice(0, mark);
    let refusal = '';
    const response = reply(res, code => { refusal = code; });
    const controller = new AbortController();
    // Which task subpaths exist is the routes list's call (TASK_ROUTES in app/tasks.ts), not a second list here.
    const task = /^\/api\/tasks\/([1-9][0-9]{0,15})(?:\/([a-z]{1,32}))?$/.exec(pathname);
    const memory = /^(?:PATCH|DELETE)$/.test(method) ? /^\/api\/memory\/([1-9][0-9]*)$/.exec(pathname)
      : method === 'POST' ? /^\/api\/memory\/([1-9][0-9]*)\/restore$/.exec(pathname) : null;
    const pattern = task
      ? `${method} /api/tasks/:id${task[2] ? `/${task[2]}` : ''}`
      : method === 'POST' && /^\/api\/sessions\/[a-f0-9]{16}\/seen$/.test(pathname) ? 'POST /api/sessions/:id/seen'
      : method === 'GET' && /^\/api\/sessions\/[a-f0-9]{16}\/messages$/.test(pathname) ? 'GET /api/sessions/:id/messages'
      : method === 'GET' && /^\/api\/sessions\/[a-f0-9]{16}$/.test(pathname) ? 'GET /api/sessions/:id'
      : method === 'GET' && /^\/api\/sessions\/[a-f0-9]{16}\/images\/[0-9a-f-]{36}\/[0-3]$/.test(pathname) ? 'GET /api/sessions/:id/images/:ref/:n'
      : memory ? `${method} /api/memory/:id${method === 'POST' ? '/restore' : ''}`
      : ['POST', 'DELETE'].includes(method) && /^\/app\/team\/rules\/[1-9]\d*$/.test(pathname) ? `${method} /app/team/rules/:id`
      : method === 'POST' && /^\/api\/todos\/[1-9][0-9]{0,15}\/close$/.test(pathname) ? 'POST /api/todos/:id/close'
      : ['GET', 'PUT', 'DELETE'].includes(method) && /^\/api\/research\/[a-z0-9-]{1,100}$/.test(pathname) ? `${method} /api/research/:slug`
      : ['GET', 'POST'].includes(method) && /^\/api\/plugins\/[a-z0-9-]{1,32}(\/|$)/.test(pathname) ? `${method} /api/plugins/:name/*`
      : method === 'GET' && pathname.startsWith('/internal/courses/') ? 'GET /internal/courses/*'
      : method === 'POST' && /^\/api\/research\/[a-z0-9-]{1,100}\/(?:publish|unpublish)$/.test(pathname) ? `POST /api/research/:slug/${pathname.slice(pathname.lastIndexOf('/') + 1)}`
      : (method === 'POST' && /^\/api\/(approvals|questions)\/[0-9a-f]{32}$/.test(pathname))
      || (method === 'GET' && /^\/api\/attachments\/[0-9a-f]{32}$/.test(pathname))
      ? `${method} ${pathname.replace(/[^/]+$/, ':id')}` : '';
    const route = routes.has(`${method} ${pathname}`) ? `${method} ${pathname}` : routes.has(pattern) ? pattern : UNKNOWN_ROUTE;
    const legacyLocal = !!options.localSocket && via === 'local' && !localSocket && !isWindows;
    const time = (options.now ?? Date.now)();
    if (legacyLocal && time - legacyLoggedAt >= 3_600_000) {
      legacyLoggedAt = time;
      log(`app http: legacy local tcp ${route}`);
    }
    const prefix = route === UNKNOWN_ROUTE ? routePrefix(pathname) : undefined;
    const where = prefix && prefixes.has(prefix) ? ` ${METHODS.has(method) ? method : '*'} ${prefix}/*` : '';
    let outcome = 'closed';
    const began = performance.now();
    res.on('error', () => {});
    res.once('close', () => {
      if (!res.writableFinished) controller.abort();
      // One fixed line: a known route or UNKNOWN_ROUTE, never a path the
      // client made up, query, headers or body. Failures also log the error name;
      // only numeric SQLite errcode permits a bounded, single-line message.
      log(`app http: ${route} ${res.headersSent ? res.statusCode : outcome}${refusal && res.statusCode === 400 ? ` ${refusal}` : ''}${where}`);
      noteRequest(route, res.headersSent ? res.statusCode : 0, performance.now() - began);
    });
    const upload = method === 'POST' && pathname === '/api/attachments' && options.receiveUpload;
    const run = (async () => {
      let received: Upload | undefined;
      try {
        const refused = upload ? options.precheckUpload?.(req) : undefined;
        if (refused) throw new UploadError(refused.status, refused.error, refused.retryAfter);
        const body = upload ? (received = await upload(req), Buffer.alloc(0))
          : await readBody(req, res, response, options.bodyLimits?.[route] ?? bodyLimit, () => { outcome = 'timeout'; });
        if (!body) return;
        const request: AppRequest = { via, localSocket, legacyLocal, remoteAddress: req.socket.remoteAddress, method, path, pathname,
          query: new URLSearchParams(mark < 0 ? '' : path.slice(mark + 1)), headers: req.headers, body,
          ...(received ? { upload: received, bodySha256: received.sha256 } : {}) };
        await invoke(request, response, res, controller.signal, route);
      } catch (error) {
        if (!req.complete) res.setHeader('Connection', 'close');
        if (error instanceof UploadError) response.error(error.status, error.message, error.retryAfter);
        else { logCause(route, error); response.error(500, 'internal'); }
        if (!req.complete) { res.once('finish', () => req.destroy()); }
      } finally { if (received) { try { unlinkSync(received.path); } catch {} } }
    })();
    running.add(run);
    void run.finally(() => running.delete(run));
  }

  function logCause(route: string, error: unknown): void {
    const cause = error instanceof Error ? error : undefined;
    const errcode = (error as { errcode?: unknown } | null)?.errcode;
    const detail = typeof errcode === 'number' ? ` errcode=${errcode} ${(cause?.message ?? '').slice(0, 120).replace(/[\r\n]/g, ' ')}` : '';
    log(`app http: ${route} 500 cause=${cause?.name ?? 'Error'}${whereSuffix(error)}${detail}`);
  }

  async function invoke(request: AppRequest, response: AppResponse, res: ServerResponse, signal: AbortSignal, route: string) {
    try {
      await handler(request, response, signal);
      // A handler that returns without answering (and did not take over the
      // raw response) is a bug; the client still gets an answer.
      if (!res.headersSent) response.error(500, 'internal');
    } catch (error) {
      logCause(route, error);
      if (!res.headersSent) response.error(500, 'internal');
      else if (!res.writableEnded) res.destroy();
    }
  }

  // Resolves the whole body, or undefined after answering 413 or losing the
  // connection (client gone, or no complete body within bodyTimeoutMs).
  function readBody(req: IncomingMessage, res: ServerResponse, response: AppResponse, bodyLimit: number, timedOut: () => void): Promise<Buffer | undefined> {
    return new Promise(resolve => {
      const chunks: Buffer[] = [];
      let size = 0, done = false;
      const finish = (body?: Buffer) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        req.off('data', onData).off('end', onEnd).off('close', onClose);
        resolve(body);
      };
      const tooLarge = () => {
        res.setHeader('Connection', 'close');
        response.error(413, 'too-large');
        finish();
      };
      const onData = (chunk: Buffer) => {
        size += chunk.length;
        if (size > bodyLimit + DRAIN_LIMIT) tooLarge();
        else if (size > bodyLimit) chunks.length = 0;
        else chunks.push(chunk);
      };
      const onEnd = () => size > bodyLimit ? tooLarge() : finish(Buffer.concat(chunks, size));
      const onClose = () => finish();
      const timer = setTimeout(() => { timedOut(); finish(); req.socket.destroy(); }, bodyTimeoutMs);
      timer.unref();
      req.on('error', () => {});
      if (Number(req.headers['content-length']) > bodyLimit + DRAIN_LIMIT) { tooLarge(); return; }
      req.on('data', onData).on('end', onEnd).on('close', onClose);
    });
  }

  async function listen() {
    const portBound = await new Promise<number>((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, host, () => {
        server.off('error', reject);
        server.on('error', error => log(`app http: server error ${(error as NodeJS.ErrnoException).code ?? 'unknown'}`));
        resolve((server.address() as AddressInfo).port);
      });
    });
    for (const [kind, listener, path] of [['relay', relay, options.relaySocket], ['local', local, options.localSocket]] as const) {
      if (closing || !listener || !path) continue;
      try {
        const cleanup = await listenUnix(listener, path, log, kind);
        cleanups.push(() => {
          try { cleanup(); } catch (error) { log(`app http: ${kind} socket cleanup failed (${(error as NodeJS.ErrnoException).code ?? 'unknown'})`); }
        });
        listener.on('error', error => log(`app http: ${kind} listener error ${(error as NodeJS.ErrnoException).code ?? 'unknown'}`));
        if (kind === 'local') localReady = true;
        log(`app http: ${kind} socket listening`);
      } catch (error) {
        const reason = error as NodeJS.ErrnoException;
        log(`app http: ${kind} socket unavailable (${reason.code ?? reason.message})`);
      }
    }
    return portBound;
  }

  return {
    localListening: () => !!local && localReady && !closing,
    listen: () => closing ? Promise.reject(new Error('app server is closing')) : listening ??= listen(),
    close: async () => {
      closing = true;
      await listening?.catch(() => {});
      const stopped = [server, relay, local].map(listener => new Promise<void>(resolve => {
        if (listener) listener.close(() => resolve());
        else resolve();
      }));
      // The server reports closed as soon as its sockets are destroyed; each
      // socket's own 'close' comes later, and that is when its response
      // closes, its SSE connection unregisters and its handler is aborted.
      const gone = [...sockets].map(socket => new Promise(resolve => socket.once('close', resolve)));
      for (const socket of sockets) socket.destroy();
      await Promise.all([...stopped, ...gone]);
      for (const cleanup of cleanups.splice(0)) cleanup();
      await Promise.allSettled([...running]);
    },
  };
}
