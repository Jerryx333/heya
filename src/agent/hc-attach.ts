import { authorizeHcConnection, connectHc, invalidateHcConnection, isWindows, localProgram } from '../platform/index.ts';
import { spawn, type ChildProcessByStdio } from 'node:child_process';
import { Duplex, type Readable, type Writable } from 'node:stream';
import { HerdrError } from './herdr.ts';
import { sshArgs } from './remote-session.ts';
import { shellQuote } from '../security/shell.ts';

// A live stream to one hc terminal (design.md「Heya iPhone 打开任务的真实终端」).
// herdr-core's framed mode (herdr-core schema/README.md「Framed mode」): after
// `hello {framed: true}` every frame is [channel u32 LE][kind u8][len u32 LE][payload];
// channel 0 carries JSON-RPC, `terminal.attach` hands back a stream channel that
// starts with a full paint, then the program's raw output. A watcher attaches with
// `observe`: hc never takes its keys or size. Flow control: the stream starts with
// 256 KiB of credit and the viewer returns CREDIT for what it has passed on.

export const codexPasteText = (text: string): string => text.replace(/\x1b\[201~/g, '');

// Count Unicode scalars after the Codex composer normalizes and sanitizes the paste.
export function codexPasteChars(text: string): number {
  const visible = codexPasteText(text).replace(/\r\n?/g, '\n')
    .replace(/\x1b\[[^@-~]*(?:[@-~]|$)/g, '').replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '');
  let chars = 0;
  for (const _ of visible) chars++;
  return chars;
}

export const FRAME = { data: 0, credit: 1, close: 2, resize: 3, focus: 4 } as const;
const HEADER = 9;
const MAX_PAYLOAD = 16 * 1024 * 1024;
const HELLO_LIMIT = 64 * 1024;

export function frame(channel: number, kind: number, payload: Buffer = Buffer.alloc(0)): Buffer {
  const header = Buffer.alloc(HEADER);
  header.writeUInt32LE(channel, 0);
  header.writeUInt8(kind, 4);
  header.writeUInt32LE(payload.length, 5);
  return Buffer.concat([header, payload]);
}

export type AttachOptions = { terminal: string; cols: number; rows: number; observe: boolean; timeoutMs?: number };
export type AttachEvents = {
  data(bytes: Buffer): void;
  // The grid a watcher must render at (hc announces it when it changes).
  resize(cols: number, rows: number): void;
  // The stream is over: the program ended, the terminal was lost, or the line dropped.
  closed(reason: string): void;
};
export type AttachInfo = { cols: number; rows: number };
export type StreamOpener = (signal?: AbortSignal) => Duplex | Promise<Duplex>;

export const localStream = (socketPath: string, authorize = isWindows ? authorizeHcConnection : undefined): StreamOpener => {
  if (!authorize) return () => connectHc(socketPath);
  return async signal => {
    if (signal?.aborted) throw new HerdrError('terminal.attach', 'aborted', 'attach aborted');
    try { await authorize(socketPath); }
    catch { throw new HerdrError('terminal.attach', 'hc_identity_conflict', 'Windows hc 管道身份冲突或无法核验'); }
    if (signal?.aborted) throw new HerdrError('terminal.attach', 'aborted', 'attach aborted');
    const socket = connectHc(socketPath);
    socket.once('close', () => { if (!socket.bytesRead) invalidateHcConnection(socketPath); });
    return socket;
  };
};
// The same socket on another Mac, carried by SSH as sshCall does for one call.
export const sshStream = (host: string, socket: string, ssh = localProgram('/usr/bin/ssh')): StreamOpener => () => {
  const child = spawn(ssh, sshArgs(host, `exec /usr/bin/nc -U ${shellQuote(socket)}`), { stdio: ['pipe', 'pipe', 'ignore'] });
  return new ChildDuplex(child);
};

class ChildDuplex extends Duplex {
  private readonly child: ChildProcessByStdio<Writable, Readable, null>;
  constructor(child: ChildProcessByStdio<Writable, Readable, null>) {
    super();
    this.child = child;
    child.stdout.on('data', (chunk: Buffer) => { if (!this.push(chunk)) child.stdout.pause(); });
    child.stdout.on('end', () => this.push(null));
    child.on('error', error => this.destroy(error));
    child.on('exit', () => this.push(null));
    child.stdin.on('error', () => {});
  }
  override _read(): void { this.child.stdout.resume(); }
  override _write(chunk: Buffer, _encoding: string, callback: (error?: Error | null) => void): void { this.child.stdin.write(chunk, callback); }
  override _destroy(error: Error | null, callback: (error?: Error | null) => void): void { this.child.kill('SIGKILL'); callback(error); }
}

// One framed connection, one attach. Never logs or rethrows what hc said: it may
// quote the terminal's name or text.
export class HcAttach {
  private readonly socket: Duplex;
  private readonly events: AttachEvents;
  private buffer: Buffer = Buffer.alloc(0);
  private framed = false;
  private channel: number | undefined;
  private done = false;
  // Stream frames that came before the attach reply named their channel (bounded).
  private early: { channel: number; kind: number; payload: Buffer }[] = [];
  private earlyBytes = 0;
  private constructor(socket: Duplex, events: AttachEvents) { this.socket = socket; this.events = events; }

  static async open(opener: StreamOpener, options: AttachOptions, events: AttachEvents, signal?: AbortSignal): Promise<{ attach: HcAttach; info: AttachInfo }> {
    let socket: Duplex;
    try {
      const opened = opener(signal);
      socket = opened instanceof Duplex ? opened : await opened;
    } catch (error) {
      if (error instanceof HerdrError) throw error;
      throw new HerdrError('terminal.attach', 'unavailable', 'core not reachable');
    }
    return new Promise((resolve, reject) => {
      let settled = false;
      const fail = (code: string, message: string) => {
        if (settled) return;
        settled = true; clearTimeout(timer); signal?.removeEventListener('abort', abort);
        socket.destroy();
        reject(new HerdrError('terminal.attach', code, message));
      };
      const abort = () => fail('aborted', 'attach aborted');
      const timer = setTimeout(() => fail('timeout', 'attach timed out'), options.timeoutMs ?? 10_000);
      signal?.addEventListener('abort', abort, { once: true });
      if (signal?.aborted) { abort(); return; }
      const attach = new HcAttach(socket, {
        data: bytes => events.data(bytes),
        resize: (cols, rows) => events.resize(cols, rows),
        closed: reason => { if (!settled) fail('unavailable', 'stream closed'); else events.closed(reason); },
      });
      attach.onReply = message => {
        if (settled) return;
        const result = message.result as Record<string, unknown> | undefined;
        const error = message.error as { data?: { kind?: unknown } } | undefined;
        if (error) {
          const kind = typeof error.data?.kind === 'string' && /^[a-z_]{1,40}$/.test(error.data.kind) ? error.data.kind : 'unknown';
          fail(kind === 'not_found' || kind === 'finished' ? 'agent_not_found' : kind, 'core refused the attach');
          return;
        }
        if (!result || typeof result.channel !== 'number') { fail('protocol', 'missing channel'); return; }
        attach.channel = result.channel;
        const terminal = (result.terminal ?? {}) as Record<string, unknown>;
        const cols = typeof terminal.cols === 'number' ? terminal.cols : options.cols;
        const rows = typeof terminal.rows === 'number' ? terminal.rows : options.rows;
        settled = true; clearTimeout(timer); signal?.removeEventListener('abort', abort);
        resolve({ attach, info: { cols, rows } });
        attach.replay();
      };
      socket.on('data', (chunk: Buffer) => attach.receive(chunk, () => {
        socket.write(frame(0, FRAME.data, Buffer.from(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'terminal.attach',
          params: { terminal: options.terminal, cols: options.cols, rows: options.rows, observe: options.observe,
            ...options.observe ? { resize_notifications: true } : {} } }))));
      }, fail));
      socket.on('error', () => attach.end('lost'));
      socket.on('close', () => attach.end('lost'));
      socket.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'hello', params: { framed: true, generation: 1 } }) + '\n');
    });
  }

  private onReply: (message: Record<string, unknown>) => void = () => {};

  private receive(chunk: Buffer, helloDone: () => void, fail: (code: string, message: string) => void): void {
    if (this.done) return;
    this.buffer = this.buffer.length ? Buffer.concat([this.buffer, chunk]) : chunk;
    if (!this.framed) {
      const end = this.buffer.indexOf(10);
      if (end < 0) { if (this.buffer.length > HELLO_LIMIT) fail('protocol', 'hello too long'); return; }
      let reply: Record<string, unknown> | undefined;
      try { reply = JSON.parse(this.buffer.subarray(0, end).toString('utf8')) as Record<string, unknown>; } catch { /* below */ }
      const result = reply?.result as { framed?: unknown } | undefined;
      if (!result || result.framed !== true) { fail('protocol', 'core did not switch to framed mode'); return; }
      this.buffer = this.buffer.subarray(end + 1);
      this.framed = true;
      helloDone();
    }
    while (this.buffer.length >= HEADER) {
      const channel = this.buffer.readUInt32LE(0), kind = this.buffer.readUInt8(4), length = this.buffer.readUInt32LE(5);
      if (length > MAX_PAYLOAD) { fail('protocol', 'frame too large'); this.end('protocol'); return; }
      if (this.buffer.length < HEADER + length) break;
      const payload = this.buffer.subarray(HEADER, HEADER + length);
      this.buffer = this.buffer.subarray(HEADER + length);
      if (channel === 0) {
        if (kind !== FRAME.data) continue;
        let message: unknown;
        try { message = JSON.parse(payload.toString('utf8')); } catch { continue; }
        if (message && typeof message === 'object' && (message as { id?: unknown }).id === 2) this.onReply(message as Record<string, unknown>);
      } else if (this.channel === undefined) {
        this.earlyBytes += payload.length;
        if (this.earlyBytes > 4 * 1024 * 1024) { fail('protocol', 'too much before the attach reply'); this.end('protocol'); return; }
        this.early.push({ channel, kind, payload: Buffer.from(payload) });
      } else if (channel === this.channel && !this.stream(kind, payload)) return;
    }
  }

  // false once the stream is over.
  private stream(kind: number, payload: Buffer): boolean {
    if (kind === FRAME.data) this.events.data(Buffer.from(payload));
    else if (kind === FRAME.resize && payload.length >= 4) this.events.resize(payload.readUInt16LE(0), payload.readUInt16LE(2));
    else if (kind === FRAME.close) {
      let reason = 'closed';
      try { const parsed = JSON.parse(payload.toString('utf8')) as { reason?: unknown }; if (typeof parsed.reason === 'string' && /^[a-z_]{1,40}$/.test(parsed.reason)) reason = parsed.reason; } catch { /* empty CLOSE */ }
      this.end(reason);
      return false;
    }
    return true;
  }
  private replay(): void {
    const early = this.early; this.early = []; this.earlyBytes = 0;
    for (const item of early) if (item.channel === this.channel && !this.done && !this.stream(item.kind, item.payload)) return;
  }

  private end(reason: string): void {
    if (this.done) return;
    this.done = true;
    this.socket.destroy();
    this.events.closed(reason);
  }
  get closed(): boolean { return this.done; }
  private send(kind: number, payload?: Buffer): void {
    if (this.done || this.channel === undefined) return;
    this.socket.write(frame(this.channel, kind, payload));
  }
  write(bytes: Buffer): void { if (bytes.length) this.send(FRAME.data, bytes); }
  credit(bytes: number): void {
    if (bytes <= 0) return;
    const payload = Buffer.alloc(4); payload.writeUInt32LE(Math.min(bytes, 0xffffffff), 0);
    this.send(FRAME.credit, payload);
  }
  resize(cols: number, rows: number): void {
    const payload = Buffer.alloc(4); payload.writeUInt16LE(cols, 0); payload.writeUInt16LE(rows, 2);
    this.send(FRAME.resize, payload);
  }
  // Flush both frames before disconnecting. A named pipe shutdown is separate
  // from the writes and can fail after hc has received both frames.
  async finishPaste(bytes: Buffer): Promise<void> {
    const lost = () => new HerdrError('agent prompt', 'paste_unconfirmed', 'paste stream closed during write');
    if (this.done || this.channel === undefined) throw lost();
    const socket = this.socket, channel = this.channel;
    await new Promise<void>((resolve, reject) => {
      const closed = () => reject(lost());
      socket.once('close', closed);
      socket.write(frame(channel, FRAME.data, bytes));
      socket.write(frame(channel, FRAME.close), error => {
        socket.off('close', closed);
        if (error) reject(lost());
        else resolve();
      });
    }).finally(() => this.end('closed'));
  }

  // Detach: hc keeps the terminal running.
  close(): void {
    if (this.done) return;
    this.send(FRAME.close);
    this.done = true;
    setTimeout(() => this.socket.destroy(), 200).unref();
  }
}
