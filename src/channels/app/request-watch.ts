// Tells the owner when the App's requests go wrong in bulk, before he notices
// Heya is slow: on 2026-11-12 a loop in the event
// stream had one Mac asking about 1000 times a second for nearly three hours,
// every device's reads were refused 503 busy, and nothing said so until the
// owner asked why every page stayed on 读取中.
//
// Counted a minute at a time, as requests end; a minute over any limit raises
// one alert (the caller's channel dedupes: local-alerts.ts lets one stand per
// key). The limits are far from an ordinary minute: about 60–120 requests, no
// 503, reads answered in milliseconds.
//
// A minute is told when the first request after it ends, however late: with a
// Heya open there is one within seconds, and a late word beats none (codex
// review). The status is all that is known here, so a 503 `starting` counts as
// a 503 `busy`; the minutes that begin within graceMs of the start are not
// told, which is when every client is answered `starting` (auth.ts).
export type RequestWatchOptions = {
  now: () => number; alert: (title: string, body: string) => void;
  windowMs?: number; refusedMax?: number; totalMax?: number; slowMs?: number; slowMax?: number; graceMs?: number;
};

// The reads every page makes; a stream, an upload or a model's answer takes long by design.
const READS = new Set(['GET /api/me', 'GET /api/tasks', 'GET /api/tasks/:id', 'GET /api/todos', 'GET /api/pending', 'GET /api/sessions']);

export class RequestWatch {
  private readonly windowMs: number;
  private readonly refusedMax: number;
  private readonly totalMax: number;
  private readonly slowMs: number;
  private readonly slowMax: number;
  private readonly toldFrom: number;
  private start: number;
  private total = 0;
  private refused = 0;
  private slow = 0;
  private routes = new Map<string, number>();
  private readonly options: RequestWatchOptions;

  constructor(options: RequestWatchOptions) {
    this.options = options;
    this.windowMs = options.windowMs ?? 60_000;
    this.refusedMax = options.refusedMax ?? 300;
    this.totalMax = options.totalMax ?? 6_000;
    this.slowMs = options.slowMs ?? 3_000;
    this.slowMax = options.slowMax ?? 30;
    this.start = options.now();
    this.toldFrom = this.start + (options.graceMs ?? 2 * this.windowMs);
  }

  // One request ended: the name it logs under, its status (0: closed with none) and how long it took.
  note(route: string, status: number, tookMs: number): void {
    const now = this.options.now();
    if (now - this.start >= this.windowMs) this.close(now);
    this.total++;
    this.routes.set(route, (this.routes.get(route) ?? 0) + 1);
    if (status === 503) this.refused++;
    if (READS.has(route) && tookMs >= this.slowMs) this.slow++;
  }

  private close(now: number): void {
    const { total, refused, slow, routes } = this, told = this.start >= this.toldFrom;
    this.start = now; this.total = 0; this.refused = 0; this.slow = 0; this.routes = new Map();
    if (!told) return;
    const problems = [
      ...(refused >= this.refusedMax ? [`${refused} 个请求被后台拒掉（太忙或还没准备好）`] : []),
      ...(total >= this.totalMax ? [`共收到 ${total} 个请求（平常一分钟一两百个）`] : []),
      ...(slow >= this.slowMax ? [`${slow} 个读取超过 ${Math.round(this.slowMs / 1000)} 秒才答完`] : []),
    ];
    if (!problems.length) return;
    const top = [...routes].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([route, count]) => `${route} ${count} 次`).join('，');
    // The sender's failure is its own: counting goes on.
    try {
      this.options.alert('Heya 的请求不正常，页面可能卡在读取中',
        `最近统计的一分钟里：${problems.join('；')}。最多的是：${top}。\n多半是哪台设备上的 Heya 在反复请求，或后台忙不过来；开一个任务让 AI 查（排查办法见记忆「Heya 一直读取中怎么查」）。`);
    } catch { /* Nothing to undo. */ }
  }
}
