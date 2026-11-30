import type { ServerResponse } from 'node:http';
import { redact } from '../../security/redact.ts';
import { SseHub, type SseConnection } from './sse.ts';

export type TerminalSession = 'main' | `task:${number}`;
export type TerminalProvider = {
  // Resolve a live agent; a different identity ends the old viewer.
  resolve(session: TerminalSession, signal: AbortSignal): Promise<string | undefined>;
  read(agent: string, signal: AbortSignal, lines?: number): Promise<string>;
  // Where the agent's hc terminal lives, for attaching to it from a Mac (GET /api/tasks/<id>/terminal).
  place?(session: TerminalSession, agent: string): TerminalPlace;
};
// `machine` null: on the daemon's Mac. Another Mac's `ssh` and `bin` are null once it is
// no longer registered for sessions: nothing to attach with.
export type TerminalPlace = { hcSession: string; bin: string | null; machine: string | null; ssh: string | null };
export type TerminalSnapshot = { agent: string; text: string; place?: TerminalPlace };
export type TerminalOptions = { provider: TerminalProvider; intervalMs?: number; timeoutMs?: number;
  heartbeatMs?: number; now?: () => number; log?: (line: string) => void };

export function terminalSession(query: URLSearchParams): TerminalSession | undefined {
  if ([...query].length !== 1) return;
  const value = query.get('session');
  if (value === 'main') return value;
  if (value && /^task:[1-9][0-9]*$/.test(value) && Number.isSafeInteger(Number(value.slice(5)))) return value as TerminalSession;
}

export function terminalText(raw: string, lines = 120, limit = 64 * 1024): string {
  const bytes = Buffer.from(redact(raw).split('\n').slice(-lines).join('\n'));
  let start = Math.max(0, bytes.length - limit);
  // Keep a complete UTF-8 code point at the new beginning.
  while (start < bytes.length && (bytes[start]! & 0xc0) === 0x80) start++;
  return bytes.subarray(start).toString('utf8');
}

export const SNAPSHOT_LINES = 120, SNAPSHOT_MAX_LINES = 2000;
const SNAPSHOT_BYTES = 256 * 1024;

type Viewer = { connection: SseConnection; controller: AbortController; timer?: ReturnType<typeof setTimeout> };

export class Terminal {
  private readonly options: TerminalOptions;
  private readonly hub: SseHub;
  private viewer?: Viewer;
  // Includes a cancelled read until the provider actually releases it.
  private pending: Promise<unknown> = Promise.resolve();
  constructor(options: TerminalOptions) {
    this.options = options;
    this.hub = new SseHub({ heartbeatMs: options.heartbeatMs, log: options.log });
  }

  async resolve(session: TerminalSession, signal: AbortSignal): Promise<string | undefined> {
    return this.bounded(signal, child => this.options.provider.resolve(session, child));
  }

  // One read on request (the task page's terminal): nothing keeps reading afterwards.
  async snapshot(session: TerminalSession, lines: number, signal: AbortSignal): Promise<TerminalSnapshot | undefined> {
    const provider = this.options.provider;
    return this.bounded(signal, async child => {
      const agent = await provider.resolve(session, child);
      if (agent === undefined) return undefined;
      child.throwIfAborted();
      const text = terminalText(await provider.read(agent, child, lines), lines, SNAPSHOT_BYTES);
      return { agent, text, ...(provider.place ? { place: provider.place(session, agent) } : {}) };
    });
  }

  open(session: TerminalSession, agent: string, deviceId: string, res: ServerResponse): void {
    this.finish('replaced');
    let latest: { session: TerminalSession; text: string; at: number } | undefined;
    let sent: string | undefined;
    const flush = () => {
      if (latest && connection.send({ event: 'screen', data: latest })) sent = latest.text;
    };
    const connection = this.hub.open(deviceId, res, flush);
    const viewer: Viewer = { connection, controller: new AbortController() };
    this.viewer = viewer;
    const stop = () => { viewer.controller.abort(); clearTimeout(viewer.timer); if (this.viewer === viewer) this.viewer = undefined; };
    res.once('close', stop);
    if (connection.closed) { stop(); return; }
    const active = () => this.viewer === viewer && !connection.closed;
    const poll = async () => {
      try {
        await this.pending;
        if (!active()) return;
        const work = this.bounded(viewer.controller.signal, async signal => {
          const current = await this.options.provider.resolve(session, signal);
          signal.throwIfAborted();
          if (current !== agent) return undefined;
          return this.options.provider.read(agent, signal);
        });
        const raw = await work;
        if (!active()) return;
        if (raw === undefined) { this.finish('gone'); return; }
        const text = terminalText(raw);
        latest = { session, text, at: (this.options.now ?? Date.now)() };
        if (text !== sent) flush();
      } catch {
        if (active()) this.options.log?.('app terminal: read failed');
      } finally {
        if (active()) {
          viewer.timer = setTimeout(() => { void poll(); }, this.options.intervalMs ?? 2000);
          viewer.timer.unref();
        }
      }
    };
    void poll();
  }

  private async bounded<T>(parent: AbortSignal, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const controller = new AbortController();
    const abort = () => controller.abort();
    parent.addEventListener('abort', abort, { once: true });
    if (parent.aborted) abort();
    const timer = setTimeout(abort, this.options.timeoutMs ?? 5000);
    timer.unref();
    const work = this.pending.then(() => {
      controller.signal.throwIfAborted();
      return run(controller.signal);
    });
    this.pending = work.catch(() => {});
    try {
      return await Promise.race([work, new Promise<never>((_, reject) => {
        const rejectAbort = () => reject(new Error('Terminal read cancelled'));
        if (controller.signal.aborted) rejectAbort();
        else controller.signal.addEventListener('abort', rejectAbort, { once: true });
      })]);
    } finally { clearTimeout(timer); parent.removeEventListener('abort', abort); }
  }

  private finish(reason: 'replaced' | 'gone' | 'closed'): void {
    const viewer = this.viewer;
    if (!viewer) return;
    this.viewer = undefined;
    viewer.controller.abort();
    clearTimeout(viewer.timer);
    viewer.connection.end({ event: 'ended', data: { reason } });
  }
  close(): void { this.finish('closed'); }
  checkDevice(active: (id: string) => boolean): void {
    if (this.viewer && !active(this.viewer.connection.deviceId)) {
      this.viewer.controller.abort();
      clearTimeout(this.viewer.timer);
      this.viewer.connection.close();
      this.viewer = undefined;
    }
  }
}
