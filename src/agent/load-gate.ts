import { execFile } from 'node:child_process';

type Load = { overloaded: boolean; reason?: string };
type Options = { command?: string; now?: () => number; poke: () => void };

// Lazy stale-while-revalidate: no timer, and an unavailable checker never holds work.
export class LoadGate {
  private readonly options: Options;
  private cached: Load = { overloaded: false };
  private checkedAt = -Infinity;
  private checking = false;

  constructor(options: Options) { this.options = options; }

  overloaded(): Load {
    if (!this.checking && this.now() - this.checkedAt >= 30_000) this.refresh();
    return this.cached;
  }

  private now(): number { return (this.options.now ?? Date.now)(); }

  private refresh(): void {
    this.checking = true;
    execFile(this.options.command ?? 'aiw', ['slot', '--check', '--json'],
      { encoding: 'utf8', timeout: 5000, killSignal: 'SIGKILL', maxBuffer: 64 * 1024 }, (error, stdout) => {
        let result: Load = { overloaded: false };
        if (!error || error.code === 75 && !error.killed && !error.signal) {
          try {
            const value: unknown = JSON.parse(stdout);
            if (value && typeof value === 'object' && 'overloaded' in value && typeof value.overloaded === 'boolean') {
              result = { overloaded: value.overloaded,
                ...('reason' in value && typeof value.reason === 'string' ? { reason: value.reason } : {}) };
            }
          } catch { /* Missing, old or malformed checker: fail open. */ }
        }
        this.cached = result;
        this.checkedAt = this.now();
        this.checking = false;
        this.options.poke();
      });
  }
}
