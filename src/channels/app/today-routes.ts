import { LocalToday } from '../../computers/today-local.ts';
import { mergeDays, todayWindow, type TodayView, type MachineDay } from '../../agent/today.ts';
import { ComputerToday } from '../../computers/today.ts';
import { todayAiwState } from '../../team/seat-health.ts';
import type { AppChannel } from './index.ts';
import type { AppResponse } from './http.ts';

// 不加轮询；同一 App 实例共用读源游标、在途计算和 30 秒结果缓存。
export class TodayCache<T extends { from: number; clockAt?: number; updatedAt?: number } = TodayView> {
  private value?: T;
  private expires = 0;
  private pending?: { from: number; promise: Promise<T> };
  get(now: number, compute: () => Promise<T>): Promise<T> {
    const from = todayWindow(now).from;
    if (this.pending?.from === from) return this.pending.promise;
    if (this.value && this.value.from === from && now >= (this.value.updatedAt ?? this.value.clockAt ?? 0) && now < this.expires) return Promise.resolve(this.value);
    const promise = Promise.resolve().then(compute).then(value => {
      if (this.pending?.promise === promise) { this.value = value; this.expires = now + 30_000; }
      return value;
    }).finally(() => { if (this.pending?.promise === promise) this.pending = undefined; });
    this.pending = { from, promise };
    return promise;
  }
}
const instances = new WeakMap<AppChannel, { reader: LocalToday; cache: TodayCache<MachineDay>; peers?: ComputerToday }>();
export async function todayRequest(app: AppChannel, response: AppResponse): Promise<void> {
  let state = instances.get(app);
  if (!state) {
    state = { reader: app.options.computers?.localToday ?? new LocalToday({ db: app.store.db,
      aiwState: app.options.todayAiwState ?? todayAiwState({ app: { aiwState: app.options.aiwState },
        aiwConfig: app.options.aiwConfig?.path }, app.options.aiwConfig?.home ?? ''),
      aiwConfig: app.options.aiwConfig?.path, seats: app.options.seats }, () => app.now()),
      cache: new TodayCache<MachineDay>(),
      ...(app.options.computers?.directory ? { peers: new ComputerToday(app.options.computers.directory, () => app.now()) } : {}) };
    instances.set(app, state);
  }
  const { reader, cache } = state, now = app.now(), window = todayWindow(now);
  const value = await cache.get(now, () => reader.read(window));
  response.json(200, state.peers ? state.peers.view(value, { ...window, to: value.to }) : mergeDays([value]));
}
