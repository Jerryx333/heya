import { setTimeout as delay } from 'node:timers/promises';
import { createServer, type Socket } from 'node:net';
import { hookIpc } from '../platform/index.ts';
import { WINDOWS_HOOK_LIMITS, hookNonce, hookProof, isHookNonce, validHookProof } from '../platform/windows-hook.ts';
import type { HookIpc } from '../platform/types.ts';

export type HookRequest = { v: 1; op: string; token: string; payload: Record<string, unknown> };
export type HookResponse = Record<string, unknown>;
// The handler answers one synchronous hook call. The signal aborts when the
// hook disconnects or the server closes; a waiting handler must then void
// whatever it was waiting for and never resume it.
export type HookRequestHandler = (request: HookRequest, signal: AbortSignal) => Promise<HookResponse>;

export const HOOK_FRAME_LIMIT = 1024 * 1024;

export async function listenHookSocket(home: string, onPoke: () => void, onRequest?: HookRequestHandler, ipc = hookIpc): Promise<{ close(): Promise<void> }> {
  const listener = ipc.listener(home);
  const token = listener.token;
  const peers = new Set<Socket>();
  const pending = new Set<Socket>();
  const server = createServer(socket => {
    if (token !== undefined && (pending.size >= WINDOWS_HOOK_LIMITS.pending || peers.size >= WINDOWS_HOOK_LIMITS.total)) {
      socket.destroy();
      return;
    }
    peers.add(socket);
    if (token !== undefined) pending.add(socket);
    const controller = new AbortController();
    let clientNonce = '', serverNonce = '';
    let deadline = performance.now() + WINDOWS_HOOK_LIMITS.nonceMs;
    let handshakeTimer = token === undefined ? undefined : setTimeout(() => socket.destroy(), WINDOWS_HOOK_LIMITS.nonceMs);
    const handshakeDone = () => { clearTimeout(handshakeTimer); pending.delete(socket); };
    const release = () => { handshakeDone(); peers.delete(socket); controller.abort(); };
    socket.on('close', release);
    socket.on('error', () => { if (token !== undefined) { socket.destroy(); release(); } });
    let buffer = Buffer.alloc(0), handled = false;
    const wake = () => { try { onPoke(); } catch { /* A wakeup must not crash the listener. */ } };
    socket.on('data', chunk => {
      if (handled) return;
      if (token !== undefined && performance.now() >= deadline) { socket.destroy(); return; }
      buffer = Buffer.concat([buffer, chunk]);
      const limit = token === undefined ? HOOK_FRAME_LIMIT : clientNonce ? HOOK_FRAME_LIMIT + 65 : 65;
      if (buffer.length > limit) { handled = true; socket.destroy(); return; }
      const newline = buffer.indexOf(10);
      if (newline < 0) return;
      let line = buffer.subarray(0, newline).toString('utf8');
      if (token !== undefined) {
        if (newline !== buffer.length - 1) { socket.destroy(); return; }
        if (!clientNonce) {
          if (!isHookNonce(line)) { socket.destroy(); return; }
          clearTimeout(handshakeTimer);
          deadline = performance.now() + WINDOWS_HOOK_LIMITS.handshakeMs;
          handshakeTimer = setTimeout(() => socket.destroy(), WINDOWS_HOOK_LIMITS.handshakeMs);
          clientNonce = line;
          serverNonce = hookNonce();
          buffer = Buffer.alloc(0);
          socket.write(`${serverNonce} ${hookProof(token, clientNonce, serverNonce, 'server')}\n`);
          return;
        }
        const proof = line.slice(0, 64);
        if (line[64] !== ' ') { socket.destroy(); return; }
        line = line.slice(65);
        if (!validHookProof(proof, hookProof(token, clientNonce, serverNonce, 'request', line))) {
          socket.destroy();
          return;
        }
        handshakeDone();
      }
      handled = true;
      buffer = Buffer.alloc(0);
      const respond = (response: HookResponse) => {
        const body = JSON.stringify(response);
        socket.end(token === undefined ? `${body}\n` : `${hookProof(token, clientNonce, serverNonce, 'response', body)} ${body}\n`);
      };
      if (line === 'poke') {
        if (token === undefined) socket.end();
        else respond({});
        wake();
        return;
      }
      let request: HookRequest | undefined;
      try {
        const value = JSON.parse(line) as Record<string, unknown>;
        if (value?.v === 1 && typeof value.op === 'string' && typeof value.token === 'string'
          && value.payload !== null && typeof value.payload === 'object' && !Array.isArray(value.payload)) request = value as HookRequest;
      } catch { /* Invalid requests are closed without an answer; the hook denies. */ }
      if (!request) { socket.destroy(); return; }
      // Unix socket liveness only. No session lookup, hook execution or router wakeup.
      if (token === undefined && request.op === 'watchdog' && request.token === ''
        && Object.keys(request.payload).length === 0) { respond({ ok: true }); return; }
      if (!onRequest) { respond({}); wake(); return; }
      onRequest(request, controller.signal).then(response => {
        if (!socket.destroyed) respond(response);
      }, () => socket.destroy()).finally(wake);
    });
    socket.on('end', () => { if (!handled && token === undefined) { handled = true; socket.end(); wake(); } });
  });
  const close = () => new Promise<void>((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve());
    for (const peer of peers) peer.destroy();
  });
  try { await listener.listen(server); }
  catch (error) { if (server.listening) await close(); throw error; }
  // Socket and peer errors after startup are best effort wakeup failures.
  server.on('error', () => {});
  return { async close() { try { listener.cleanup?.(); } finally { await close(); } } };
}

export function pokeHookSocket(home: string, ipc: HookIpc = hookIpc): Promise<void> {
  return new Promise(resolve => {
    let connection: ReturnType<HookIpc['connect']>;
    try { connection = ipc.connect(home); } catch { resolve(); return; }
    const { socket, token } = connection;
    if (token !== undefined) {
      void exchangeHookFrame(connection, () => 'poke', 500).then(() => resolve());
      return;
    }
    const done = () => { clearTimeout(timer); socket.destroy(); resolve(); };
    const timer = setTimeout(done, 500);
    socket.on('error', done);
    socket.on('close', done);
    socket.on('connect', () => socket.end('poke\n', done));
  });
}

// Client side, used by bin/heya-hook. Resolves undefined on any failure:
// connection refused, disconnect, timeout, oversized or unparseable answer.
export function askHookSocket(home: string, request: HookRequest, timeoutMs: number): Promise<HookResponse | undefined> {
  return askHookSocketResult(home, request, timeoutMs).then(result => 'answer' in result ? result.answer : undefined);
}

export type HookSocketResult = { answer: HookResponse } | { failure: 'connect' | 'closed' | 'timeout' | 'invalid' | 'error' };

export async function askHookSocketResult(home: string, request: HookRequest, timeoutMs: number, ipc = hookIpc): Promise<HookSocketResult> {
  let connection: ReturnType<HookIpc['connect']>;
  try { connection = ipc.connect(home); } catch (error) {
    return Promise.resolve({ failure: (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'connect' : 'error' });
  }
  const started = performance.now();
  let rejectedBeforeRequest = false;
  const send = () => JSON.stringify(request);
  const result = await exchangeHookFrame(connection, send, timeoutMs, () => { rejectedBeforeRequest = true; });
  if (!rejectedBeforeRequest || timeoutMs - (performance.now() - started) <= 1100) return result;
  await delay(1100);
  try { connection = ipc.connect(home); } catch { return result; }
  const remaining = timeoutMs - (performance.now() - started);
  if (remaining <= 0) { connection.socket.destroy(); return result; }
  return exchangeHookFrame(connection, send, remaining);
}

function exchangeHookFrame({ socket, token }: ReturnType<HookIpc['connect']>, request: () => string, timeoutMs: number, rejectedBeforeRequest?: () => void): Promise<HookSocketResult> {
  return new Promise(resolve => {
    let settled = false, connected = false, buffer = Buffer.alloc(0);
    const clientNonce = token === undefined ? '' : hookNonce();
    let serverNonce = '';
    const done = (value: HookSocketResult) => {
      if (settled) return;
      settled = true; clearTimeout(timer); socket.destroy(); resolve(value);
    };
    const disconnected = () => {
      if (settled) return;
      if (token !== undefined && !serverNonce && buffer.length === 0) rejectedBeforeRequest?.();
      done({ failure: buffer.length === 0 ? 'closed' : 'invalid' });
    };
    const timer = setTimeout(() => done({ failure: 'timeout' }), timeoutMs);
    socket.on('error', (error: NodeJS.ErrnoException) => {
      if (!connected && (error.code === 'ENOENT' || error.code === 'ECONNREFUSED')) done({ failure: 'connect' });
      else if (connected && (error.code === 'ECONNRESET' || error.code === 'EPIPE')) disconnected();
      else done({ failure: 'error' });
    });
    socket.on('close', () => { if (connected) disconnected(); else done({ failure: 'error' }); });
    socket.on('connect', () => {
      connected = true;
      socket.write(`${token === undefined ? request() : clientNonce}\n`);
    });
    socket.on('data', chunk => {
      buffer = Buffer.concat([buffer, chunk]);
      const limit = token === undefined ? HOOK_FRAME_LIMIT : serverNonce ? HOOK_FRAME_LIMIT + 65 : 130;
      if (buffer.length > limit) { done({ failure: 'invalid' }); return; }
      const newline = buffer.indexOf(10);
      if (newline < 0) return;
      let line = buffer.subarray(0, newline).toString('utf8');
      if (token !== undefined) {
        if (line[64] !== ' ' || newline !== buffer.length - 1) { done({ failure: 'invalid' }); return; }
        const head = line.slice(0, 64);
        line = line.slice(65);
        if (!serverNonce) {
          if (!isHookNonce(head) || !validHookProof(line, hookProof(token, clientNonce, head, 'server'))) {
            done({ failure: 'invalid' });
            return;
          }
          serverNonce = head;
          buffer = Buffer.alloc(0);
          const body = request();
          socket.write(`${hookProof(token, clientNonce, serverNonce, 'request', body)} ${body}\n`);
          return;
        }
        if (!validHookProof(head, hookProof(token, clientNonce, serverNonce, 'response', line))) {
          done({ failure: 'invalid' });
          return;
        }
      }
      try {
        const value = JSON.parse(line);
        done(value !== null && typeof value === 'object' && !Array.isArray(value) ? { answer: value } : { failure: 'invalid' });
      } catch { done({ failure: 'invalid' }); }
    });
  });
}
