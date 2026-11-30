import { mergeDays, type MachineDay, type TodayView, type TodayWindow } from '../agent/today.ts';
import type { Directory } from './directory.ts';
import { isQuiet } from './where.ts';

type Why = NonNullable<TodayView['machines'][number]['why']>;
type Cached = { day?: MachineDay; offset?: number; why?: Why };
type TodayDirectory = Pick<Directory, 'list' | 'session'>;
const MAX_OFFSET = 5 * 60_000, MAX_RTT = 2_000, TIMEOUT = 3_000, TTL = 30_000;
const MIN_CORRECTION = 2_000;
class TodayFailure extends Error {
  readonly why: Why;
  constructor(why: Why) { super(why); this.why = why; }
}

// 已验签也要检查版本和数值，坏回包不能污染缓存或让整个 /app/today 失败。
export function validMachineDay(value: unknown): value is MachineDay {
  if (!value || typeof value !== 'object') return false;
  const d = value as MachineDay;
  const number = (n: unknown) => typeof n === 'number' && Number.isFinite(n) && n >= 0;
  const text = (s: unknown) => typeof s === 'string' && s.length <= 200;
  const tasks = (a: unknown) => Array.isArray(a) && a.length <= 50_000;
  const count = (n: unknown) => Number.isSafeInteger(n) && Number(n) >= 0;
  const cells = (a: unknown) => Array.isArray(a) && a.length === 96 && a.every(number);
  const valid = d.schema === 1 && text(d.machine) && [d.clockAt, d.from, d.to].every(number) && d.to >= d.from
    && typeof d.complete === 'boolean' && Array.isArray(d.issues) && d.issues.length <= 100 && d.issues.every(text)
    && Array.isArray(d.rings) && d.rings.length > 0 && d.rings.length <= 256
    && new Set(d.rings.map(r => r?.key)).size === d.rings.length
    && d.rings.every(r => r && text(r.key) && text(r.name) && cells(r.cells) && (r.wait === undefined || cells(r.wait))
      && Array.isArray(r.tasks) && r.tasks.length === 96 && r.tasks.every(tasks)
      && (r.otherTasks === undefined || (Array.isArray(r.otherTasks) && r.otherTasks.length === 96 && r.otherTasks.every(count))))
    && d.rings.some(r => r.key === 'heya')
    && !!d.heya && [d.heya.workMs, d.heya.waitAgentMs, d.heya.waitApprovalMs].every(number)
    && tasks(d.heya.tasks) && typeof d.heya.main === 'boolean'
    && (d.heya.otherTasks === undefined || count(d.heya.otherTasks))
    && Array.isArray(d.agents) && d.agents.length === d.rings.length - 1
    && new Set(d.agents.map(a => a?.key)).size === d.agents.length
    && d.agents.every(a => a && text(a.key) && a.key !== 'heya' && text(a.name) && [a.ms, a.runs, a.running].every(number)
      && d.rings.some(r => r.key === a.key))
    && !!d.results && [d.results.done, d.results.partial, d.results.notStarted, d.results.unknown, d.results.running].every(number)
    && !!d.results.reasons && [d.results.reasons.quota, d.results.reasons.network, d.results.reasons.other].every(number)
    && number(d.agentCount) && Array.isArray(d.familyNames) && d.familyNames.length <= 256 && d.familyNames.every(text);
  if (!valid) return false;
  // 结构坏包仍拒收；单个坏任务号只剔除该号，不丢整台电脑的时长。
  let dropped = false;
  const clean = (ids: number[]) => ids.filter(id => {
    const ok = Number.isSafeInteger(id) && id > 0;
    if (!ok) dropped = true;
    return ok;
  });
  d.heya.tasks = clean(d.heya.tasks); d.heya.otherTasks ??= 0;
  for (const r of d.rings) r.tasks = r.tasks.map(clean);
  if (dropped) { d.complete = false; d.issues = [...new Set([...d.issues, 'invalid-task'])]; }
  return true;
}

// 响应由换过时钟的 from 开始切格；平移回发起方后按最近一格落点，不拉长最后一格。
function align(day: MachineDay, window: TodayWindow, offset: number, received: number): MachineDay {
  const width = (window.dayEnd - window.from) / 96;
  const shift = Math.round((day.from - offset - window.from) / width);
  const move = <T>(values: T[], empty: () => T) => Array.from({ length: 96 }, (_, i) => values[i - shift] ?? empty());
  return { ...day, from: window.from, to: window.to, clockAt: Math.min(window.to, received, day.to - offset),
    rings: day.rings.map(r => ({ ...r, cells: move(r.cells, () => 0), tasks: move(r.tasks, () => []),
      ...(r.otherTasks ? { otherTasks: move(r.otherTasks, () => 0) } : {}),
      ...(r.wait ? { wait: move(r.wait, () => 0) } : {}) })) };
}

// 每个 App 实例一份；只由页面请求触发，不加常驻定时任务。首屏始终只等本机读源。
export class ComputerToday {
  private readonly directory: TodayDirectory;
  private readonly now: () => number;
  private readonly cache = new Map<string, Cached>();
  private readonly pulling = new Map<string, number>();
  private pending?: Promise<void>;
  private queued?: TodayWindow;
  private refreshed = -Infinity;
  private from?: number;
  constructor(directory: TodayDirectory, now: () => number) { this.directory = directory; this.now = now; }

  view(local: MachineDay, window: TodayWindow): TodayView {
    const rows = this.directory.list().filter(row => row.mode === 'peer');
    if (this.from !== window.from) {
      this.cache.clear(); this.from = window.from; this.refreshed = -Infinity;
      if (this.pending) this.queued = window;
    }
    if (this.queued) this.queued = window;
    const ids = new Set(rows.map(row => row.id));
    for (const id of this.cache.keys()) if (!ids.has(id)) this.cache.delete(id);
    // 先登记本轮目标（含并发队列），首屏不等结果；成功的电脑各自立即入缓存。
    if (!this.pending && (this.now() - this.refreshed >= TTL || this.now() < this.refreshed)) {
      this.start(window);
    }
    const days = [local], machines: TodayView['machines'] = [{ name: local.machine, ok: true, asOf: local.clockAt }];
    for (const row of rows) {
      const cached = this.cache.get(row.id), day = cached?.day?.from === window.from && cached.day.clockAt <= window.to ? cached.day : undefined;
      const why = isQuiet(row, this.now()) ? 'offline'
        : cached?.why ?? (!cached && (this.pulling.get(row.id) === window.from || this.queued?.from === window.from) ? 'pending' : undefined);
      if (day) days.push({ ...day, to: local.to }); // 只扩窗口元数据，格、运行计数和采样时刻保持冻结。
      machines.push({ name: row.name, ok: !!day && !why, asOf: day?.clockAt ?? 0,
        ...(!day || why ? { why: why ?? 'offline' } : {}) });
    }
    const view = mergeDays(days);
    view.machines = machines;
    view.complete &&= machines.every(m => m.ok || m.why === 'pending');
    return view;
  }

  // 一次页面刷新产生的有限后台工作；也供离线验收等待，不额外发请求。
  async settled(): Promise<void> { while (this.pending) await this.pending; }

  private start(window: TodayWindow): void {
    this.refreshed = this.now();
    const targets = this.directory.list().filter(row => row.mode === 'peer' && !isQuiet(row, this.now()));
    for (const row of targets) this.pulling.set(row.id, window.from);
    let next = 0;
    const worker = async () => {
      // 已换日时不再给昨天排队的电脑发请求；已有请求仍受原来的期限约束。
      while (this.from === window.from) {
        const row = targets[next++]; if (!row) return;
        await this.pull(row.id, window);
      }
    };
    this.pending = Promise.all([worker(), worker()]).then(() => {}).finally(() => {
      this.pending = undefined;
      this.pulling.clear();
      const queued = this.queued;
      this.queued = undefined;
      if (queued) this.start(queued);
    });
  }

  private async pull(id: string, window: TodayWindow): Promise<void> {
    const before = this.cache.get(id), controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => { controller.abort(); reject(new TodayFailure('offline')); }, TIMEOUT);
      timer.unref?.();
    });
    const work = async () => {
      const session = await this.directory.session(id);
      if (controller.signal.aborted || this.from !== window.from) throw new TodayFailure('offline');
      let offset = before?.offset ?? 0;
      for (let attempt = 0; attempt < 2; attempt++) {
        const from = Math.round(window.from + offset), to = Math.round(window.to + offset), t0 = this.now();
        const response = await session.request('GET', `/api/computer/today?from=${from}&to=${to}`, undefined,
          { timeoutMs: TIMEOUT, signal: controller.signal });
        const t1 = this.now();
        if (controller.signal.aborted || this.from !== window.from) throw new TodayFailure('offline');
        if (response.status === 404) throw new TodayFailure('unsupported');
        if (response.status === 401 && response.body.toString().includes('"computer-clock"')) throw new TodayFailure('clock');
        if (response.status !== 200 || response.body.length > 4 * 1024 * 1024) throw new TodayFailure('offline');
        const day: unknown = JSON.parse(response.body.toString());
        if (!validMachineDay(day) || day.from !== from || day.to > to) throw new TodayFailure('offline');
        const measured = day.clockAt - (t0 + t1) / 2;
        const correct = Math.abs(measured) >= MIN_CORRECTION;
        // 沿用已有偏差时测量误差不超过往返的一半，远小于一格，慢网络也不判 clock。
        const keep = (before?.offset !== undefined || attempt > 0) && Math.abs(measured - offset) <= 1000;
        if (t1 < t0 || (correct && !keep && t1 - t0 > MAX_RTT) || Math.abs(measured) > MAX_OFFSET) throw new TodayFailure('clock');
        // 先检查已有偏差（含 0）的回差，跨过 2 秒门槛也不因小幅抖动换原点。
        if (keep) {
          return { day: align(day, window, offset === 0 ? 0 : measured, t1), offset };
        }
        // 小偏差不重问，避免挪原点让回答方再次冷读；慢回包仍受 3 秒总期限约束。
        if (!correct) return { day: align(day, window, 0, t1), offset: 0 };
        // 保留毫秒偏差，不让整秒取整吃掉抖动预算；两次共用这台的 3 秒总期限。
        if (attempt === 0) {
          offset = Math.round(measured); continue;
        }
        throw new TodayFailure('clock');
      }
      throw new TodayFailure('clock');
    };
    try {
      const value = await Promise.race([work(), timeout]);
      if (this.from === window.from && this.directory.list().some(row => row.id === id && row.mode === 'peer')) this.cache.set(id, value);
    } catch (error) {
      if (this.from === window.from && this.directory.list().some(row => row.id === id && row.mode === 'peer')) {
        this.cache.set(id, { ...before, why: error instanceof TodayFailure ? error.why : 'offline' });
      }
    } finally { if (timer) clearTimeout(timer); this.pulling.delete(id); }
  }
}
