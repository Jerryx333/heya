import { pluginOrigin } from './origin.ts';
import { AiOnceError } from '../../agent/once.ts';
import type { AppHandler } from './http.ts';

export class AiOnceRoute {
  private busy = false;
  private stopped = new AbortController();
  private calls = new Map<string, number[]>();
  private authenticate: (token: unknown) => string | undefined;
  private run: (prompt: string, timeoutMs: number, signal: AbortSignal) => Promise<string>;
  private now: () => number;
  constructor(options: { authenticate: (token: unknown) => string | undefined; run: AiOnceRoute['run']; now?: () => number }) {
    this.authenticate = options.authenticate; this.run = options.run; this.now = options.now ?? Date.now;
  }
  stop(): void { this.stopped.abort(); }
  readonly handle: AppHandler = async (request, response, signal) => {
    // Forwarded headers are never evidence of a local origin.
    const name = pluginOrigin(request) ? this.authenticate(request.headers['x-heya-plugin-token']) : undefined;
    if (!name) { response.error(403, 'ai-unavailable'); return; }
    if (this.stopped.signal.aborted) { response.error(503, 'ai-unavailable'); return; }
    let body: { prompt: string; timeoutMs?: number };
    try {
      body = JSON.parse(request.body.toString('utf8'));
      if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(k => k !== 'prompt' && k !== 'timeoutMs')
        || typeof body.prompt !== 'string' || !body.prompt.trim() || Buffer.byteLength(body.prompt) > 60 * 1024
        || (body.timeoutMs !== undefined && (!Number.isInteger(body.timeoutMs) || body.timeoutMs < 1 || body.timeoutMs > 180_000))
        || request.query.size) throw new Error();
    } catch { response.error(400, 'ai-unavailable'); return; }
    const now = this.now(), calls = (this.calls.get(name) ?? []).filter(at => at > now - 3_600_000);
    if (this.busy || calls.length >= 60) { response.error(429, 'rate-limited'); return; }
    this.calls.set(name, [...calls, now]); this.busy = true;
    try {
      const text = await this.run(body.prompt, body.timeoutMs ?? 180_000, AbortSignal.any([signal, this.stopped.signal]));
      response.json(200, { text });
    } catch (error) {
      const timeout = error instanceof AiOnceError && error.message === 'timeout';
      response.error(timeout ? 504 : 503, timeout ? 'timeout' : 'ai-unavailable');
    } finally { this.busy = false; }
  };
}
