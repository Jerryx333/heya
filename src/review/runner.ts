import { spawn as spawnProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import type { ReviewConfig } from '../config/index.ts';
import type { Store } from '../store/index.ts';
import { localTime, timeReached } from '../schedule/index.ts';
import { localDate } from './parse.ts';

export type ReviewSpawn = (command: string, args: string[], options: {
  env: NodeJS.ProcessEnv; stdio: ['ignore', 'pipe', 'pipe'];
}) => Pick<ReturnType<typeof spawnProcess>, 'stdout' | 'stderr' | 'on' | 'kill'>;
export type ReviewRunnerOptions = {
  review: ReviewConfig; timezone: string; store: Store; now(): number;
  log(line: string): void; outlet: string; spawn?: ReviewSpawn;
};
const DAY = 86_400_000, HOUR = 3_600_000;
const dayNumber = (date: string) => Date.parse(`${date}T00:00:00Z`) / DAY;
const reasons: Record<string, string> = { unreachable: '连不上', timeout: '超时', failed: '出错',
  'not-signed-in': '没登录', 'rate-limited': '被限流' };

export class ReviewRunner {
  private readonly options: ReviewRunnerOptions;
  private child: { process: ReturnType<ReviewSpawn>; at: number; killed: boolean } | undefined;
  private stopped = false;
  private remindedDate: string | undefined;
  constructor(options: ReviewRunnerOptions) { this.options = options; }
  private log(line: string): void { try { this.options.log(line); } catch { /* Best effort. */ } }
  private terminate(): void {
    if (!this.child || this.child.killed) return;
    this.child.killed = true;
    try { this.child.process.kill('SIGTERM'); } catch { this.log('Review collect failed'); }
  }
  stop(): void { this.stopped = true; this.terminate(); }
  tick(): void {
    try {
      if (this.stopped) return;
      const { review, timezone, store, now } = this.options, at = now();
      if (this.child) { if (at - this.child.at >= 2 * HOUR) this.terminate(); return; }
      const local = localTime(new Date(at), timezone);
      if (!timeReached(local.time, review.at)) return;
      if (store.readMetadata('reviewFirstDueAt') == null) store.metadata('reviewFirstDueAt', at);
      // The design also requires a daily due-time check, even when no collection is needed.
      if (this.remindedDate !== local.date) {
        this.remindedDate = local.date;
        try { this.remind(); } catch { this.log('Review reminder failed'); }
      }
      const yesterday = new Date((dayNumber(local.date) - 1) * DAY).toISOString().slice(0, 10);
      const changed = store.readMetadata('reviewChangedAt') as number | undefined;
      const mirrored = store.readMetadata('reviewMirroredAt') as number | undefined;
      if (!review.sources.some(source => !store.db.prepare('SELECT 1 FROM review_days WHERE source=? AND date=?').get(source.name, yesterday))
        && !(review.mirror && changed != null && (mirrored == null || changed > mirrored))) return;
      const spawned = store.readMetadata('reviewSpawnedAt') as number | undefined;
      if (spawned != null && at - spawned < HOUR) return;
      store.metadata('reviewSpawnedAt', at);
      const process = (this.options.spawn ?? spawnProcess)(globalThis.process.execPath,
        [...globalThis.process.execArgv, fileURLToPath(new URL('../cli.ts', import.meta.url)), 'review', 'collect'],
        { env: globalThis.process.env, stdio: ['ignore', 'pipe', 'pipe'] });
      const child = { process, at, killed: false }; this.child = child;
      // Retain only a bounded final line; child output is never logged.
      let tail = '', last = '';
      process.stdout?.on('data', chunk => {
        const lines = (tail + String(chunk)).split('\n'); tail = lines.pop()!.slice(-65536);
        for (const line of lines) if (line.trim()) last = line.slice(-65536);
      });
      process.stderr?.on('data', () => {});
      let finished = false;
      const finish = (success: boolean) => {
        if (finished) return; finished = true;
        if (this.child === child) this.child = undefined;
        // Parse only the last JSON line, without trusting or exposing its contents.
        try { JSON.parse(tail.trim() || last); } catch { /* Exit status remains authoritative. */ }
        this.log(success && !child.killed ? 'Review collect finished' : 'Review collect failed');
        if (!this.stopped) try { this.remind(); } catch { this.log('Review reminder failed'); }
      };
      process.on('error', () => finish(false));
      process.on('close', code => finish(code === 0));
    } catch { this.log('Review collect failed'); }
  }
  private remind(): void {
    const { review, timezone, store, outlet, now } = this.options;
    const at = now(), today = dayNumber(localDate(at, timezone));
    const first = store.readMetadata('reviewFirstDueAt') as number;
    const age = (ms: number) => today - dayNumber(localDate(ms, timezone));
    const failure = (key: string) => {
      const value = store.readMetadata(key) as { category?: string } | null | undefined;
      return value?.category ?? '';
    };
    const send = (name: string, latest: string | undefined, days: number, content: string) => {
      if (days < review.staleDays) return;
      const source = `review-stale:${name}:${latest ?? 'none'}:${Math.floor((days - review.staleDays) / 7)}`;
      store.enqueue(source, { to: outlet, content, replyTo: source, chunk: 0, chunks: 1 });
    };
    for (const source of review.sources) {
      const latest = (store.db.prepare('SELECT date FROM review_days WHERE source=? ORDER BY date DESC LIMIT 1').get(source.name) as { date: string } | undefined)?.date;
      const days = latest ? today - 1 - dayNumber(latest) : age(first);
      const category = failure(`reviewFailure:${source.name}`), reason = reasons[category] ?? '还没跑成';
      const recent = latest ? `最近一份是 ${Number(latest.slice(5, 7))}-${Number(latest.slice(8))}` : '还没收到过';
      let content: string;
      if (source.kind === 'chatgpt') {
        const advice = category === 'not-signed-in' ? '请在这台 Mac 上 chrome-use 用的 Chrome 里登录 chatgpt.com，并开着窗口'
          : category === 'rate-limited' ? '过几天会自动再试' : category === 'unreachable' ? '请确认 Chrome 开着、chrome-use 能连上'
          : '可能是网页接口改了，需要更新读取插件';
        content = `ChatGPT 已经 ${days} 天没收到对话记录（${recent}，${reason}）。ChatGPT 的记录在服务器上，晚点收也不会丢；${advice}。`;
      } else {
        const advice = category === 'unreachable' ? '请让它开机联网或检查 SSH' : category === 'timeout' ? '请检查网络或 SSH 是否很慢' : '请运行 heya review collect 看看';
        content = `${source.name} 已经 ${days} 天没收到工作记录（${recent}，${reason}）。Claude Code 的记录只留 30 天，${advice}。`;
      }
      send(source.name, latest, days, content);
    }
    if (review.mirror && store.readMetadata('reviewChangedAt') != null) {
      const mirrored = store.readMetadata('reviewMirroredAt') as number | null | undefined;
      const days = age(mirrored ?? first), reason = reasons[failure('reviewMirrorFailure')] ?? '还没跑成';
      send('mirror', mirrored == null ? undefined : localDate(mirrored, timezone), days,
        `工作记录已经 ${days} 天没同步到 ${review.mirror.host}（${reason}），请检查 SSH。`);
    }
  }
}
