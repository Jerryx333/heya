import { randomBytes } from 'node:crypto';
import type { HcAttach, AttachEvents, AttachOptions, AttachInfo, StreamOpener } from '../../agent/hc-attach.ts';
import type { AppRequest, AppResponse } from './http.ts';
import { SseHub, type SseConnection } from './sse.ts';

// A task's real terminal on Heya (; docs/app-api.md「任务的实时终端」).
// The daemon bridges hc's framed attach to the phone: output down an SSE stream as
// base64, input up in signed POSTs, so the Cloudflare and relay paths need nothing
// new and the phone never reaches a shell. Three levels:
//   watch    hc's observe: it cannot type or resize (the default);
//   keys     named keys and a pasted line, while a watch or control stream is open;
//   control  raw keys and the phone's size, opened on purpose, back to nothing after
//            two quiet minutes. One per task; a newer one replaces it.
// The bytes are not redacted: cutting an escape sequence breaks the screen. Only the
// owner's devices see them; the phone keeps nothing (design「密钥」).

export type LiveProvider = {
  // The live agent of a running or idle task, else undefined.
  resolve(task: number, signal: AbortSignal): Promise<string | undefined>;
  // Its grid and hc status.
  info(agent: string, signal: AbortSignal): Promise<{ cols: number; rows: number; status: string } | undefined>;
  opener(agent: string): StreamOpener;
  attach(opener: StreamOpener, options: AttachOptions, events: AttachEvents, signal?: AbortSignal): Promise<{ attach: HcAttach; info: AttachInfo }>;
  keys(agent: string, keys: string[]): Promise<void>;
  // The task still runs and this agent is still its session, from heya's own records only (no hc call), so
  // it can be asked before every write. Without it each write asks resolve.
  bound?(task: number, agent: string): boolean;
  // Takeover records for the task's timeline.
  takeover?: { start(task: number, deviceId: string): number; end(id: number): void };
};
// deviceActive: checked again after every wait while a stream is being opened, so a device
// revoked meanwhile never gets one (checkDevice also aborts the opening).
export type LiveOptions = { provider: LiveProvider; heartbeatMs?: number; idleMs?: number; statusMs?: number;
  maxStreams?: number; now?: () => number; log?: (line: string) => void; deviceActive?: (deviceId: string) => boolean };
export type LiveRoute = 'live' | 'live-input' | 'live-resize' | 'live-paste' | 'live-keys';

// Named keys only (hc encodes them for the program's keyboard modes).
export const LIVE_KEYS = new Set(['esc', 'tab', 'shift+tab', 'up', 'down', 'left', 'right', 'enter', 'backspace', 'ctrl+c',
  '1', '2', '3', '4', '5', '6', '7', '8', '9', 'y', 'n']);
const INPUT_BYTES = 4096, INPUT_PER_SECOND = 50, PASTE_CHARS = 4000, FRAME_BYTES = 64 * 1024, FLUSH_MS = 16;
const MIN_COLS = 20, MAX_COLS = 400, MIN_ROWS = 5, MAX_ROWS = 200;

type Stream = {
  id: string; deviceId: string; task: number; agent: string; mode: 'watch' | 'control';
  // Output and grid changes in the order hc sent them: the phone must apply a size before the bytes after it.
  connection?: SseConnection; attach?: HcAttach; pending: (Buffer | { cols: number; rows: number })[]; pendingBytes: number;
  flushTimer?: ReturnType<typeof setTimeout>; idleTimer?: ReturnType<typeof setTimeout>; statusTimer?: ReturnType<typeof setInterval>;
  status?: string; seq: number; window: number; windowCount: number; takeover?: number; done: boolean;
};

export function liveRoute(method: string, pathname: string): { route: LiveRoute; task: number } | undefined {
  const match = /^\/api\/tasks\/([1-9][0-9]{0,15})\/(live|live\/input|live\/resize|live\/paste|keys)$/.exec(pathname);
  if (!match || !Number.isSafeInteger(Number(match[1]))) return undefined;
  const route = ({ live: 'live', 'live/input': 'live-input', 'live/resize': 'live-resize', 'live/paste': 'live-paste', keys: 'live-keys' } as const)[match[2] as 'live'];
  if ((route === 'live') !== (method === 'GET') || (route !== 'live' && method !== 'POST')) return undefined;
  return { route, task: Number(match[1]) };
}

const int = (value: string | null, min: number, max: number) =>
  value !== null && /^[1-9][0-9]{0,3}$/.test(value) && Number(value) >= min && Number(value) <= max ? Number(value) : undefined;
function object(body: Buffer): Record<string, unknown> | undefined {
  try { const value: unknown = JSON.parse(body.toString('utf8')); return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined; }
  catch { return undefined; }
}
const only = (body: Record<string, unknown>, keys: string[]) => Object.keys(body).every(key => keys.includes(key));

export class LiveTerminal {
  private readonly options: LiveOptions;
  private readonly hub: SseHub;
  private readonly streams = new Map<string, Stream>();
  // Streams still being opened (resolve, info, attach): revoking or closing aborts them.
  private readonly opening = new Set<{ deviceId: string; controller: AbortController }>();
  private stopped = false;
  constructor(options: LiveOptions) {
    this.options = options;
    // Its own hub: these streams do not take the event streams' per-device places.
    this.hub = new SseHub({ heartbeatMs: options.heartbeatMs, log: options.log, maxPerDevice: 4 });
  }
  private now(): number { return (this.options.now ?? Date.now)(); }
  private log(line: string): void { this.options.log?.(line); }
  private usable(deviceId: string): boolean { return !this.stopped && (this.options.deviceActive?.(deviceId) ?? true); }
  // Before every raw write: the task's own record (cheap); hc's side is checked by the status poll.
  private async stillCurrent(stream: Stream, signal: AbortSignal, response: AppResponse): Promise<boolean> {
    const bound = this.options.provider.bound;
    try {
      const ok = bound ? bound(stream.task, stream.agent) : await this.current(stream, signal);
      if (!ok) { this.finish(stream, 'gone'); response.error(409, 'no-stream'); return false; }
    } catch { if (!signal.aborted) response.error(503, 'busy'); return false; }
    if (stream.done || !stream.attach || !this.usable(stream.deviceId)) { response.error(409, 'no-stream'); return false; }
    return true;
  }
  // The task still runs and still has this agent; otherwise the stream ends.
  private async current(stream: Stream, signal: AbortSignal): Promise<boolean> {
    const agent = await this.options.provider.resolve(stream.task, signal);
    if (agent === stream.agent && !stream.done) return true;
    this.finish(stream, 'gone');
    return false;
  }

  async handle(route: LiveRoute, task: number, request: AppRequest, response: AppResponse, deviceId: string, signal: AbortSignal): Promise<void> {
    if (route === 'live') { await this.open(task, request, response, deviceId, signal); return; }
    if (request.path !== request.pathname) { response.error(400, 'invalid'); return; }
    const body = object(request.body);
    if (!body) { response.error(400, 'invalid'); return; }
    if (route === 'live-keys') {
      const keys = body.keys, named = body.stream;
      if (!only(body, ['keys', 'stream']) || !Array.isArray(keys) || keys.length < 1 || keys.length > 8
        || !keys.every(key => typeof key === 'string' && LIVE_KEYS.has(key)) || (named !== undefined && typeof named !== 'string')) { response.error(400, 'invalid'); return; }
      // With `stream`, only that stream counts: a key queued for a connection that was since replaced is refused.
      const stream = named === undefined ? this.streamOf(deviceId, task) : this.streams.get(named);
      if (!stream || stream.done || stream.deviceId !== deviceId || stream.task !== task) { response.error(409, 'no-stream'); return; }
      this.touch(stream);
      try {
        if (!await this.current(stream, signal) || stream.done || !this.usable(deviceId)) { response.error(409, 'no-stream'); return; }
        await this.options.provider.keys(stream.agent, keys as string[]);
      }
      catch { this.log('app live: keys failed'); response.error(503, 'busy'); return; }
      this.log(`app live keys device=${deviceId} task=${task} count=${keys.length}`);
      response.raw.writeHead(204); response.raw.end(); return;
    }
    const stream = typeof body.stream === 'string' ? this.streams.get(body.stream) : undefined;
    if (!stream || stream.done || stream.deviceId !== deviceId || stream.task !== task) { response.error(409, 'no-stream'); return; }
    if (route === 'live-paste') {
      const text = body.text;
      // A pasted line goes in without Enter: no escape can leave the bracketed paste.
      if (!only(body, ['stream', 'text']) || typeof text !== 'string' || !text || Array.from(text).length > PASTE_CHARS
        || /[\0-\x08\x0b-\x1f\x7f]/.test(text)) { response.error(400, 'invalid'); return; }
      this.touch(stream);
      const bytes = Buffer.from(`\x1b[200~${text}\x1b[201~`);
      if (stream.mode === 'control' && stream.attach) {
        try { if (!await this.current(stream, signal)) { response.error(409, 'no-stream'); return; } }
        catch { if (!signal.aborted) response.error(503, 'busy'); return; }
        stream.attach.write(bytes); response.raw.writeHead(204); response.raw.end(); return;
      }
      try {
        if (!await this.current(stream, signal)) { response.error(409, 'no-stream'); return; }
        await this.pasteOnce(stream, bytes, signal);
      }
      catch { if (!signal.aborted) { this.log('app live: paste failed'); response.error(503, 'busy'); } return; }
      this.log(`app live paste device=${deviceId} task=${task}`);
      response.raw.writeHead(204); response.raw.end(); return;
    }
    if (stream.mode !== 'control' || !stream.attach) { response.error(409, 'watch-only'); return; }
    if (route === 'live-resize') {
      const cols = body.cols, rows = body.rows;
      if (!only(body, ['stream', 'cols', 'rows']) || typeof cols !== 'number' || typeof rows !== 'number' || !Number.isInteger(cols) || !Number.isInteger(rows)
        || cols < MIN_COLS || cols > MAX_COLS || rows < MIN_ROWS || rows > MAX_ROWS) { response.error(400, 'invalid'); return; }
      this.touch(stream);
      if (!await this.stillCurrent(stream, signal, response)) return;
      stream.attach.resize(cols, rows);
      response.raw.writeHead(204); response.raw.end(); return;
    }
    // live-input: raw keys, in order, at most INPUT_PER_SECOND posts a second.
    const seq = body.seq, b64 = body.b64;
    if (!only(body, ['stream', 'seq', 'b64']) || typeof seq !== 'number' || !Number.isSafeInteger(seq) || typeof b64 !== 'string'
      || !/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) { response.error(400, 'invalid'); return; }
    const bytes = Buffer.from(b64, 'base64');
    if (!bytes.length || bytes.length > INPUT_BYTES) { response.error(400, 'invalid'); return; }
    if (seq <= stream.seq) { response.error(409, 'stale'); return; }
    const second = Math.floor(this.now() / 1000);
    if (second !== stream.window) { stream.window = second; stream.windowCount = 0; }
    if (++stream.windowCount > INPUT_PER_SECOND) { response.error(429, 'rate', 1); return; }
    stream.seq = seq;
    this.touch(stream);
    if (!await this.stillCurrent(stream, signal, response)) return;
    stream.attach.write(bytes);
    response.raw.writeHead(204); response.raw.end();
  }

  private async open(task: number, request: AppRequest, response: AppResponse, deviceId: string, signal: AbortSignal): Promise<void> {
    const query = request.query, mode = query.get('mode') ?? 'watch';
    const cols = int(query.get('cols'), MIN_COLS, MAX_COLS), rows = int(query.get('rows'), MIN_ROWS, MAX_ROWS);
    if ([...query.keys()].some(key => !['cols', 'rows', 'mode'].includes(key)) || [...query.keys()].length !== new Set(query.keys()).size
      || cols === undefined || rows === undefined || (mode !== 'watch' && mode !== 'control')) { response.error(400, 'invalid'); return; }
    if (!this.usable(deviceId)) { response.error(this.stopped ? 503 : 403, this.stopped ? 'busy' : 'revoked'); return; }
    const pending = { deviceId, controller: new AbortController() };
    const abort = () => pending.controller.abort();
    signal.addEventListener('abort', abort, { once: true });
    this.opening.add(pending);
    try { await this.attachStream(task, mode, cols, rows, response, deviceId, pending.controller.signal); }
    finally { this.opening.delete(pending); signal.removeEventListener('abort', abort); }
  }

  private async attachStream(task: number, mode: 'watch' | 'control', cols: number, rows: number, response: AppResponse, deviceId: string, signal: AbortSignal): Promise<void> {
    const provider = this.options.provider;
    const gone = () => signal.aborted || !this.usable(deviceId);
    let agent: string | undefined, info: Awaited<ReturnType<LiveProvider['info']>>;
    try {
      agent = await provider.resolve(task, signal);
      info = agent === undefined || gone() ? undefined : await provider.info(agent, signal);
    } catch { if (!gone()) { this.log('app live: resolve failed'); response.error(503, 'busy'); } return; }
    if (gone()) { if (!response.raw.writableEnded && !signal.aborted) response.error(403, 'revoked'); return; }
    if (!agent || !info) { response.error(404, 'not-found'); return; }
    // The task may end or change session while hc answers: checked again before attaching and before publishing.
    const owner = agent;
    const stillBound = async () => { try { return (provider.bound ? provider.bound(task, owner) : await provider.resolve(task, signal) === owner) && !gone(); } catch { return false; } };
    if (!await stillBound()) { if (!signal.aborted) response.error(404, 'not-found'); return; }
    const control = mode === 'control';
    const stream: Stream = { id: randomBytes(12).toString('base64url'), deviceId, task, agent, mode,
      pending: [], pendingBytes: 0, seq: 0, window: 0, windowCount: 0, done: false, status: info.status };
    let attached: { attach: HcAttach; info: AttachInfo };
    try {
      // A watcher renders at the terminal's own grid; control sets the phone's.
      attached = await provider.attach(provider.opener(agent), { terminal: agent, observe: !control,
        cols: control ? cols : info.cols, rows: control ? rows : info.rows }, {
        data: bytes => this.receive(stream, bytes),
        resize: (c, r) => { stream.pending.push({ cols: c, rows: r }); this.flush(stream); },
        closed: reason => this.finish(stream, reason === 'exited' || reason === 'lost' || reason === 'killed' ? 'gone' : 'closed'),
      }, signal);
    } catch { if (!gone()) { this.log('app live: attach failed'); response.error(503, 'busy'); } return; }
    if (gone() || stream.done || !await stillBound()) {
      attached.attach.close();
      if (!signal.aborted) response.error(this.usable(deviceId) ? 404 : 403, this.usable(deviceId) ? 'not-found' : 'revoked');
      return;
    }
    stream.attach = attached.attach;
    if (control) for (const other of this.streams.values()) if (other.task === task && other.mode === 'control') this.finish(other, 'replaced');
    const max = this.options.maxStreams ?? 4;
    for (const other of [...this.streams.values()].slice(0, Math.max(0, this.streams.size - max + 1))) this.finish(other, 'replaced');
    stream.connection = this.hub.open(deviceId, response.raw, () => this.flush(stream));
    this.streams.set(stream.id, stream);
    response.raw.once('close', () => this.finish(stream, 'closed', false));
    const size = control ? { cols, rows } : { cols: attached.info.cols, rows: attached.info.rows };
    stream.connection.send({ event: 'hello', data: { stream: stream.id, mode, ...size, status: info.status, at: this.now(),
      ...(control ? { idleMs: this.options.idleMs ?? 120_000 } : {}) } });
    this.flush(stream);
    if (control) {
      stream.takeover = provider.takeover?.start(task, deviceId);
      this.log(`app live control start device=${deviceId} task=${task}`);
      this.touch(stream);
    }
    // The status line (卡住 shows「填入」instead of「发送」on the phone).
    stream.statusTimer = setInterval(() => { void this.poll(stream); }, this.options.statusMs ?? 2000);
    stream.statusTimer.unref();
  }

  private async poll(stream: Stream): Promise<void> {
    if (stream.done) return;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000); timer.unref();
    try {
      if (!await this.current(stream, controller.signal)) return;
      const info = await this.options.provider.info(stream.agent, controller.signal);
      if (stream.done) return;
      if (this.options.provider.bound && !this.options.provider.bound(stream.task, stream.agent)) { this.finish(stream, 'gone'); return; }
      if (!info) { this.finish(stream, 'gone'); return; }
      if (info.status !== stream.status) { stream.status = info.status; stream.connection?.send({ event: 'status', data: { status: info.status } }); }
    } catch { /* The next poll tries again. */ } finally { clearTimeout(timer); }
  }

  private receive(stream: Stream, bytes: Buffer): void {
    if (stream.done) return;
    stream.pending.push(bytes); stream.pendingBytes += bytes.length;
    if (stream.pendingBytes >= FRAME_BYTES) { this.flush(stream); return; }
    if (!stream.flushTimer) { stream.flushTimer = setTimeout(() => { stream.flushTimer = undefined; this.flush(stream); }, FLUSH_MS); stream.flushTimer.unref(); }
  }

  // Credit goes back only for what the phone's socket took, so a slow phone holds
  // hc back and hc repaints rather than piling up bytes here.
  private flush(stream: Stream): void {
    clearTimeout(stream.flushTimer); stream.flushTimer = undefined;
    if (stream.done || !stream.connection) return;
    while (stream.pending.length && stream.connection.writable) {
      const head = stream.pending[0]!;
      if (!Buffer.isBuffer(head)) {
        if (!stream.connection.send({ event: 'size', data: head })) return;
        stream.pending.shift(); continue;
      }
      let take = 0, size = 0;
      for (const item of stream.pending) {
        if (!Buffer.isBuffer(item) || (take > 0 && size + item.length > FRAME_BYTES)) break;
        size += item.length; take++;
      }
      const chunk = Buffer.concat(stream.pending.slice(0, take) as Buffer[]);
      if (!stream.connection.send({ event: 'data', data: { b64: chunk.toString('base64') } })) return;
      stream.pending.splice(0, take); stream.pendingBytes -= size;
      stream.attach?.credit(size);
    }
  }

  private touch(stream: Stream): void {
    if (stream.mode !== 'control') return;
    clearTimeout(stream.idleTimer);
    stream.idleTimer = setTimeout(() => this.finish(stream, 'idle'), this.options.idleMs ?? 120_000);
    stream.idleTimer.unref();
  }

  // A watcher's pasted line: one short attach at the terminal's own grid, so the
  // size it leaves is the one it found.
  private async pasteOnce(stream: Stream, bytes: Buffer, signal: AbortSignal): Promise<void> {
    const provider = this.options.provider;
    // Revoked or ended while waiting: nothing is written.
    const bound = provider.bound;
    const live = () => !stream.done && this.usable(stream.deviceId) && (bound?.(stream.task, stream.agent) ?? true);
    const info = await provider.info(stream.agent, signal);
    if (!info || !live()) throw new Error('gone');
    const { attach } = await provider.attach(provider.opener(stream.agent), { terminal: stream.agent, observe: false, cols: info.cols, rows: info.rows },
      { data: () => {}, resize: () => {}, closed: () => {} }, signal);
    if (!live()) { attach.close(); throw new Error('gone'); }
    attach.write(bytes);
    attach.close();
  }

  private streamOf(deviceId: string, task: number): Stream | undefined {
    for (const stream of this.streams.values()) if (!stream.done && stream.deviceId === deviceId && stream.task === task) return stream;
    return undefined;
  }

  private finish(stream: Stream, reason: 'replaced' | 'gone' | 'closed' | 'idle', notify = true): void {
    if (stream.done) return;
    if (notify) this.flush(stream);
    stream.done = true;
    this.streams.delete(stream.id);
    clearTimeout(stream.flushTimer); clearTimeout(stream.idleTimer); clearInterval(stream.statusTimer);
    stream.attach?.close();
    if (stream.takeover !== undefined) {
      try { this.options.provider.takeover?.end(stream.takeover); } catch { this.log('app live: takeover record failed'); }
      this.log(`app live control end device=${stream.deviceId} task=${stream.task} reason=${reason}`);
    }
    if (!stream.connection) return;
    if (notify) stream.connection.end({ event: 'ended', data: { reason } }); else stream.connection.close();
  }

  checkDevice(active: (id: string) => boolean): void {
    for (const pending of this.opening) if (!active(pending.deviceId)) pending.controller.abort();
    for (const stream of [...this.streams.values()]) if (!active(stream.deviceId)) this.finish(stream, 'closed', false);
  }
  close(): void {
    this.stopped = true;
    for (const pending of this.opening) pending.controller.abort();
    for (const stream of [...this.streams.values()]) this.finish(stream, 'closed');
  }
}
