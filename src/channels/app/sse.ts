import type { ServerResponse } from 'node:http';

// Server-sent events for GET /api/events. A frame is a block of `field: value`
// lines ended by a blank line; data is one line of JSON.
export type SseFrame = { id?: number; event?: string; data?: unknown; comment?: string };
export interface SseConnection {
  readonly deviceId: string;
  readonly closed: boolean;
  // Open and not paused: a frame sent now is written.
  readonly writable: boolean;
  // Writes the frame and returns true, unless the connection is closed or
  // paused: then nothing is written and it returns false.
  send(frame: SseFrame): boolean;
  close(): void;
  // Flush already written frames before ending a stream.
  end(frame?: SseFrame): void;
}
export type SseHubOptions = { heartbeatMs?: number; maxPerDevice?: number; log?: (line: string) => void };

export function formatFrame(frame: SseFrame): string {
  let text = '';
  // Every comment line keeps its ':' so a newline inside cannot start a field.
  if (frame.comment !== undefined) for (const line of frame.comment.split(/\r\n|\r|\n/)) text += line ? `: ${line}\n` : ':\n';
  if (frame.id !== undefined) {
    if (!Number.isSafeInteger(frame.id) || frame.id < 0) throw new TypeError('SSE id must be a non-negative integer');
    text += `id: ${frame.id}\n`;
  }
  if (frame.event !== undefined) {
    if (!frame.event || /[\r\n\0]/.test(frame.event)) throw new TypeError('Invalid SSE event name');
    text += `event: ${frame.event}\n`;
  }
  if (frame.data !== undefined) {
    // JSON.stringify escapes CR and LF inside strings, so the data stays one line.
    const json = JSON.stringify(frame.data);
    if (json === undefined) throw new TypeError('SSE data must be JSON');
    text += `data: ${json}\n`;
  }
  return `${text}\n`;
}

const PING = formatFrame({ comment: 'ping' });
type Settings = { heartbeatMs: number; log: (line: string) => void };

// Backpressure: once a write fills the socket's buffer the connection pauses
// and writes nothing more, pings included, until the socket has passed it all
// on ('drain'); then onDrain lets the sender go on from where it stopped. So a
// connection never holds more than the socket's buffer and the frame that
// filled it. One that stays paused for a heartbeat interval is dropped.
class Connection implements SseConnection {
  readonly deviceId: string;
  private readonly res: ServerResponse;
  private readonly settings: Settings;
  private readonly release: (connection: Connection) => void;
  private readonly onDrain: (() => void) | undefined;
  private heartbeat: ReturnType<typeof setInterval> | undefined;
  private stall: ReturnType<typeof setTimeout> | undefined;
  private ended = false;
  private paused = false;

  constructor(deviceId: string, res: ServerResponse, settings: Settings, release: (connection: Connection) => void, onDrain?: () => void) {
    this.deviceId = deviceId;
    this.res = res;
    this.settings = settings;
    this.release = release;
    this.onDrain = onDrain;
  }

  get closed() { return this.ended; }
  get writable() { return !this.ended && !this.paused; }

  start() {
    this.res.on('close', () => this.close());
    this.res.on('error', () => this.close());
    this.res.on('drain', () => this.resume());
    this.heartbeat = setInterval(() => this.write(PING), this.settings.heartbeatMs);
    this.heartbeat.unref();
  }

  send(frame: SseFrame): boolean { return this.writable && this.write(formatFrame(frame)); }

  write(text: string): boolean {
    if (!this.writable) return false;
    if (this.res.destroyed || this.res.writableEnded) { this.close(); return false; }
    if (!this.res.write(text)) {
      this.paused = true;
      this.stall = setTimeout(() => {
        this.stall = undefined;
        if (!this.paused || this.ended) return;
        this.settings.log(`app sse: dropped slow connection of device ${this.deviceId}`);
        this.close();
      }, this.settings.heartbeatMs);
      this.stall.unref();
    }
    return true;
  }

  private resume() {
    if (!this.paused || this.ended) return;
    this.paused = false;
    clearTimeout(this.stall);
    this.stall = undefined;
    // The sender's failure is its own; it must not escape this event handler.
    try { this.onDrain?.(); } catch { /* Nothing to undo here. */ }
  }

  end(frame?: SseFrame): void {
    if (this.ended) return;
    this.ended = true;
    clearInterval(this.heartbeat);
    clearTimeout(this.stall);
    this.release(this);
    this.res.end(frame === undefined ? undefined : formatFrame(frame));
  }

  close(): void {
    if (this.ended) return;
    this.ended = true;
    clearInterval(this.heartbeat);
    clearTimeout(this.stall);
    this.release(this);
    this.res.destroy();
  }
}

export class SseHub {
  private readonly settings: Settings;
  private readonly maxPerDevice: number;
  // Per device, oldest connection first.
  private readonly byDevice = new Map<string, Connection[]>();

  constructor(options: SseHubOptions = {}) {
    this.settings = { heartbeatMs: options.heartbeatMs ?? 25_000, log: options.log ?? (() => {}) };
    this.maxPerDevice = options.maxPerDevice ?? 2;
  }

  // Sends the stream headers and registers the connection; it unregisters
  // itself when the response closes. Send the first frames in the same
  // synchronous run as open() so no broadcast lands in between. onDrain runs
  // each time a paused connection can take frames again.
  open(deviceId: string, res: ServerResponse, onDrain?: () => void): SseConnection {
    const connection = new Connection(deviceId, res, this.settings, closed => this.remove(closed), onDrain);
    if (res.destroyed || res.writableEnded) { connection.close(); return connection; }
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', 'X-Accel-Buffering': 'no' });
    res.flushHeaders();
    const list = this.byDevice.get(deviceId) ?? [];
    list.push(connection);
    this.byDevice.set(deviceId, list);
    connection.start();
    while (list.length > this.maxPerDevice) {
      this.settings.log(`app sse: closed oldest connection of device ${deviceId}`);
      list[0]!.close();
    }
    return connection;
  }

  // To every connection that is not paused; a paused one misses the frame.
  broadcast(frame: SseFrame): void {
    const text = formatFrame(frame);
    for (const connection of this.connections()) connection.write(text);
  }

  closeDevice(deviceId: string): void {
    for (const connection of [...this.byDevice.get(deviceId) ?? []]) connection.close();
  }

  closeAll(): void {
    for (const connection of this.connections()) connection.close();
  }

  size(): number {
    let total = 0;
    for (const list of this.byDevice.values()) total += list.length;
    return total;
  }

  streams(): SseConnection[] { return this.connections(); }

  devices(): string[] { return [...this.byDevice.keys()]; }

  private connections(): Connection[] { return [...this.byDevice.values()].flat(); }

  private remove(connection: Connection) {
    const list = this.byDevice.get(connection.deviceId);
    const index = list ? list.indexOf(connection) : -1;
    if (index < 0) return;
    list!.splice(index, 1);
    if (!list!.length) this.byDevice.delete(connection.deviceId);
  }
}
