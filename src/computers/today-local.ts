import { TodayReader, type TodaySourceOptions } from '../agent/today-sources.ts';
import { machineDay, type MachineDay, type TodayWindow } from '../agent/today.ts';
import type { PeerHandler } from './routes.ts';

const DAY = 86_400_000;
const MAX_WINDOW = 27 * 3600_000;

// 只读本实例；不持有 Directory，也不调用 /app/today。串行保护增量读取游标。
export class LocalToday {
  private readonly reader = new TodayReader();
  private readonly peerReader = new TodayReader();
  private tail: Promise<unknown> = Promise.resolve();
  private readonly options: TodaySourceOptions;
  private readonly now: () => number;
  constructor(options: TodaySourceOptions, now: () => number) { this.options = options; this.now = now; }

  read(window: TodayWindow, origin?: string): Promise<MachineDay> {
    const pending = this.tail.then(async () => {
      const sources = await (origin ? this.peerReader : this.reader).read(this.options, window);
      const day = machineDay(sources, window);
      // 编号在回答方换好；按 origin 限定，不能拿另一发起方的同号任务映射。
      const db = this.options.db;
      type Hosted = { task: number; origin: string; originTask: number };
      const hosted = new Map<number, Hosted>();
      if (db) {
        for (const table of ['computer_retired', 'computer_hosted']) {
          if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table)) continue;
          const rows = db.prepare(`SELECT task,origin,originTask FROM ${table}${table === 'computer_hosted' ? ' WHERE epoch>=0' : ''}`).all() as Hosted[];
          for (const row of rows) hosted.set(row.task, row);
        }
        // 缺少退役记录时也不能把副本的本地编号冒充本机自己的任务号。
        if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='computer_hosted'").get()) {
          for (const row of db.prepare('SELECT task,origin FROM computer_hosted WHERE epoch<0').all() as Hosted[]) {
            if (!hosted.has(row.task)) hosted.set(row.task, { ...row, originTask: 0 });
          }
        }
      }
      const project = (tasks: number[]) => {
        const mapped: number[] = [], other = new Set<string>();
        for (const task of new Set(tasks)) {
          const owner = hosted.get(task);
          const id = origin ? (owner?.origin === origin ? owner.originTask : undefined) : (owner ? undefined : task);
          if (id !== undefined && Number.isSafeInteger(id) && id > 0) mapped.push(id);
          // 无法恢复归属的退役副本只保留时长；有归属的多个副本按原任务去重。
          else if (!owner || (Number.isSafeInteger(owner.originTask) && owner.originTask > 0)) {
            other.add(JSON.stringify(owner ? [owner.origin, owner.originTask] : [null, task]));
          }
        }
        return { tasks: [...new Set(mapped)].sort((a, b) => a - b), other: other.size };
      };
      const total = project(day.heya.tasks);
      day.heya.tasks = total.tasks; day.heya.otherTasks = total.other;
      for (const ring of day.rings) {
        const cells = ring.tasks.map(project);
        ring.tasks = cells.map(cell => cell.tasks); ring.otherTasks = cells.map(cell => cell.other);
      }
      return { ...day, clockAt: this.now() };
    });
    this.tail = pending.catch(() => {}); // 下一次读取可重试，本次错误仍交给调用方。
    return pending;
  }

  readonly handle: PeerHandler = async (origin, _body, request) => {
    const query = new URLSearchParams(request.path.split('?')[1]);
    const from = Number(query.get('from')), to = Number(query.get('to'));
    const now = this.now();
    if (query.size !== 2 || query.getAll('from').length !== 1 || query.getAll('to').length !== 1
      || !query.get('from') || !query.get('to') || !Number.isSafeInteger(from) || !Number.isSafeInteger(to)
      || from < 0 || from < now - MAX_WINDOW || to < from || to - from > MAX_WINDOW || from > now + 5 * 60_000) {
      return { status: 400, body: { error: 'today-window' } };
    }
    // from 是发起方换到本机时钟的午夜，不能重新按本机时区取午夜。
    // 初次探测尚无偏差；刚过发起方午夜、对方慢几分钟时，先回空格与实际时钟，
    // 发起方才能用校正后的窗口重问。不把未来窗口当作正在运行的时间。
    if (from > now) {
      return { status: 200, body: { ...machineDay({ machine: this.options.machine ?? '', sessions: [], runs: [], approvals: [], issues: [] },
        { from, to: from, dayEnd: from + DAY }), clockAt: now } };
    }
    const end = Math.min(to, now);
    const window = { from, to: end, dayEnd: from + Math.max(DAY, end - from) };
    return { status: 200, body: await this.read(window, origin) };
  };
}
