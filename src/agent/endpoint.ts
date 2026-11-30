import { spawn } from 'node:child_process';
import { createConnection } from 'node:net';
import type { Seat } from '../config/index.ts';

export type EndpointResult = { ok: true } | { ok: false; reason: string };
export type Tunnel = { kill(): unknown; once(event: 'exit' | 'error', listener: () => void): unknown };
export type EndpointDeps = {
  spawn(command: string, args: string[]): Tunnel;
  probe(port: number, signal: AbortSignal): Promise<boolean>;
  fetch(url: string, options: RequestInit): Promise<{ ok: boolean; models?: { name?: string; model?: string }[] }>;
  now(): number;
  sleep(ms: number, signal: AbortSignal): Promise<void>;
  timer(callback: () => void, ms: number): () => void;
  log(line: string): void;
};
const defaults: Omit<EndpointDeps, 'log'> = {
  spawn: (command, args) => spawn(command, args, { stdio: 'ignore' }),
  probe: (port, signal) => new Promise(resolve => {
    const socket = createConnection({ host: '127.0.0.1', port, signal });
    const done = (ok: boolean) => { socket.destroy(); resolve(ok); };
    socket.setTimeout(250, () => done(false));
    socket.once('connect', () => done(true)); socket.once('error', () => done(false));
  }),
  fetch: async (url, options) => {
    const response = await fetch(url, options);
    if (!response.ok) { await response.body?.cancel(); return { ok: false }; }
    const body = await response.json() as { error?: unknown; models?: { name?: string; model?: string }[] };
    return { ok: !body.error, models: body.models };
  }, now: Date.now,
  sleep: (ms, signal) => new Promise(resolve => {
    const done = () => { clearTimeout(timer); signal.removeEventListener('abort', done); resolve(); };
    const timer = setTimeout(done, ms); signal.addEventListener('abort', done, { once: true });
    if (signal.aborted) done();
  }),
  timer: (callback, ms) => { const timer = setTimeout(callback, ms); return () => clearTimeout(timer); },
};

// A model on this computer (no sshHost) needs no tunnel: its port is the server's own.
const HERE: Tunnel = { kill() {}, once() {} };

// Serialize tunnel and model operations; callers decide when a seat has no users.
export class AgentEndpointManager {
  private readonly deps: EndpointDeps;
  private readonly opened = new Map<Seat, { child: Tunnel; alive: boolean; loaded: boolean }>();
  private tail: Promise<unknown> = Promise.resolve();
  constructor(deps: Partial<EndpointDeps> & Pick<EndpointDeps, 'log'>) { this.deps = { ...defaults, ...deps }; }
  private serial<T>(work: () => Promise<T>): Promise<T> {
    const result = this.tail.then(work); this.tail = result.catch(() => {}); return result;
  }
  prepare(seat: Seat): Promise<EndpointResult> { return this.serial(() => this.open(seat)); }
  release(seat: Seat): Promise<void> { return this.serial(() => this.unload(seat)); }
  close(): Promise<void> { return this.serial(async () => { for (const seat of this.opened.keys()) await this.unload(seat); }); }
  // Read-only: a temporary tunnel never loads or unloads a model.
  status(seat: Seat): Promise<{ state: 'loaded' | 'not-loaded' | 'unreachable' }> {
    return this.serial(async () => {
      if (!seat.endpoint) return { state: 'unreachable' };
      const controller = new AbortController();
      let temporary: Tunnel | undefined, alive = true, cancel!: () => void;
      const deadline = new Promise<{ state: 'unreachable' }>(resolve => {
        cancel = this.deps.timer(() => { controller.abort(); resolve({ state: 'unreachable' }); }, 15_000);
      });
      const work = async (): Promise<{ state: 'loaded' | 'not-loaded' | 'unreachable' }> => {
        try {
          const e = seat.endpoint!, host = e.sshHost;
          if (!this.opened.get(seat)?.alive && host === undefined) {
            if (!await this.deps.probe(e.localPort, controller.signal)) return { state: 'unreachable' };
          } else if (!this.opened.get(seat)?.alive && host !== undefined) {
            if (await this.deps.probe(e.localPort, controller.signal)) return { state: 'unreachable' };
            temporary = this.deps.spawn('ssh', ['-N', '-o', 'BatchMode=yes', '-o', 'ExitOnForwardFailure=yes', '-o', 'ServerAliveInterval=30',
              '-L', `${e.localPort}:127.0.0.1:${e.remotePort}`, host]);
            temporary.once('exit', () => { alive = false; }); temporary.once('error', () => { alive = false; });
            const until = this.deps.now() + 15_000;
            while (!controller.signal.aborted && alive) {
              if (await this.deps.probe(e.localPort, controller.signal)) break;
              if (this.deps.now() >= until) return { state: 'unreachable' };
              await this.deps.sleep(250, controller.signal);
            }
          }
          if (!alive || controller.signal.aborted) return { state: 'unreachable' };
          const result = await this.deps.fetch(`http://127.0.0.1:${e.localPort}/api/ps`, { method: 'GET', signal: controller.signal });
          if (!alive || controller.signal.aborted || !result.ok || !Array.isArray(result.models)) return { state: 'unreachable' };
          return { state: result.models.some(model => model.name === seat.model || model.model === seat.model) ? 'loaded' : 'not-loaded' };
        } catch { return { state: 'unreachable' }; }
      };
      try { return await Promise.race([work(), deadline]); }
      finally { cancel(); controller.abort(); temporary?.kill(); }
    });
  }
  private async request(seat: Seat, keepAlive: string | number, signal: AbortSignal): Promise<boolean> {
    const response = await this.deps.fetch(`http://127.0.0.1:${seat.endpoint!.localPort}/api/generate`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, signal,
      body: JSON.stringify({ model: seat.model, keep_alive: keepAlive }),
    });
    return response.ok;
  }
  private async open(seat: Seat): Promise<EndpointResult> {
    if (!seat.endpoint) return { ok: true };
    if (!seat.model) return { ok: false, reason: '本地座位未配置模型' };
    const existing = this.opened.get(seat);
    // A tunnel's exit says when it is gone; a server here says nothing, so each start asks it again (loading is a no-op when loaded).
    if (existing?.alive && existing.loaded && seat.endpoint.sshHost !== undefined) return { ok: true };
    const controller = new AbortController();
    let expired = false;
    let timeout!: () => void;
    const deadline = new Promise<EndpointResult>(resolve => { timeout = this.deps.timer(() => {
      expired = true; controller.abort(); resolve({ ok: false, reason: '本地模型加载超时' });
    }, 300_000); });
    const work = async (): Promise<EndpointResult> => {
      try {
        const e = seat.endpoint!;
        if (e.sshHost === undefined) {
          if (!await this.deps.probe(e.localPort, controller.signal)) return { ok: false, reason: `本机的本地模型没在运行（端口 ${e.localPort}）` };
          const entry = { child: HERE, alive: true, loaded: false }; this.opened.set(seat, entry);
          if (!await this.request(seat, '30m', controller.signal)) return { ok: false, reason: '本地模型加载失败' };
          if (expired) return { ok: false, reason: '本地模型加载超时' };
          entry.loaded = true; return { ok: true };
        }
        if (await this.deps.probe(e.localPort, controller.signal)) return { ok: false, reason: `本地端口 ${e.localPort} 被别的程序占着` };
        if (expired) return { ok: false, reason: '本地模型加载超时' };
        const child = this.deps.spawn('ssh', ['-N', '-o', 'BatchMode=yes', '-o', 'ExitOnForwardFailure=yes', '-o', 'ServerAliveInterval=30',
          '-L', `${e.localPort}:127.0.0.1:${e.remotePort}`, e.sshHost]);
        const entry = { child, alive: true, loaded: false }; this.opened.set(seat, entry);
        const gone = () => { if (entry.alive) this.deps.log('本地模型隧道意外退出'); entry.alive = false; };
        child.once('exit', gone); child.once('error', gone);
        const until = this.deps.now() + 15_000;
        for (;;) {
          if (!entry.alive) return { ok: false, reason: '本地模型隧道连接失败' };
          if (expired) return { ok: false, reason: '本地模型加载超时' };
          if (await this.deps.probe(e.localPort, controller.signal)) break;
          if (this.deps.now() >= until) return { ok: false, reason: '本地模型端口连接超时' };
          await this.deps.sleep(Math.min(250, until - this.deps.now()), controller.signal);
        }
        if (!entry.alive) return { ok: false, reason: '本地模型隧道连接失败' };
        if (!await this.request(seat, '30m', controller.signal)) return { ok: false, reason: '本地模型加载失败' };
        if (!entry.alive || expired) return { ok: false, reason: '本地模型连接中断' };
        entry.loaded = true; return { ok: true };
      } catch { return { ok: false, reason: '本地模型连接或加载失败' }; }
    };
    const result = await Promise.race([work(), deadline]); timeout();
    if (!result.ok) this.kill(seat);
    return result;
  }
  private kill(seat: Seat): void {
    const entry = this.opened.get(seat); if (!entry) return;
    this.opened.delete(seat); entry.alive = false; entry.child.kill();
  }
  private async unload(seat: Seat): Promise<void> {
    if (!this.opened.has(seat)) return;
    const controller = new AbortController();
    let cancel!: () => void;
    const deadline = new Promise<false>(resolve => { cancel = this.deps.timer(() => { controller.abort(); resolve(false); }, 5000); });
    try {
      if (!await Promise.race([this.request(seat, 0, controller.signal), deadline])) this.deps.log('本地模型卸载失败');
    } catch { this.deps.log('本地模型卸载失败'); }
    finally { cancel(); this.kill(seat); }
  }
}
