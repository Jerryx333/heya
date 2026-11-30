// 资源实测：常驻进程里模拟 /app/today 每分钟刷新 30 次（不真等），每次清掉 30 秒结果缓存，
// 在同机真实数据上量单次耗时、RSS/堆增量与总 CPU，最后跑 GC（--expose-gc）看回落。
// 运行：PATH=/opt/homebrew/bin:$PATH HEYA_HOME=~/.heya-peer node --expose-gc \
//   scripts/today-resource.ts --aiw-state /Users/example/code/ai/aiw/state
// 只读、不打印会话/命令/路径等正文，不写库。
import { DatabaseSync } from 'node:sqlite';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { TodayReader } from '../src/agent/today-sources.ts';
import { machineDay, mergeDays, todayWindow } from '../src/agent/today.ts';
import { TodayCache } from '../src/channels/app/today-routes.ts';

const args = process.argv.slice(2);
let state: string | undefined, now = Date.now();
for (let i = 0; i < args.length; i += 2) {
  const value = args[i + 1];
  if (!value || !['--aiw-state', '--at'].includes(args[i])) throw new Error('参数：--aiw-state <目录> [--at <ISO时间>]');
  if (args[i] === '--aiw-state') state = resolve(value); else now = Date.parse(value);
}
if (!state) throw new Error('参数：--aiw-state <目录>');
if (!Number.isFinite(now)) throw new Error('无效时间');
const home = process.env.HEYA_HOME ?? join(homedir(), '.heya'), path = join(home, 'heya.db');
const db = existsSync(path) ? new DatabaseSync(path, { readOnly: true }) : undefined;
const configPath = join(home, 'config.json');
const config = existsSync(configPath) ? JSON.parse(readFileSync(configPath, 'utf8')) as
  { aiwConfig?: string; seats?: Record<string, { label: string }> } : {};
const options = { db, aiwState: state, aiwConfig: config.aiwConfig, seats: config.seats };
// 与 /app/today 同一个常驻 reader（增量读缓存跨次保留）、同一段计算；每次用新 TodayCache 清掉 30 秒结果缓存。
const reader = new TodayReader();
const mib = (n: number) => +(n / 1024 ** 2).toFixed(2), ms = (n: number) => +(n / 1000).toFixed(2);
const compute = async (at: number) => {
  const w = todayWindow(at);
  return mergeDays([machineDay(await reader.read(options, w), w)]);
};

try {
  // 预热：先把模块、索引和解析缓存跑热一次，不计入 30 次。
  await new TodayCache().get(now, () => compute(now));
  globalThis.gc?.();
  const base = process.memoryUsage(), cpuBase = process.cpuUsage();
  console.log(JSON.stringify({ phase: 'baseline', at: new Date(now).toISOString(), node: process.version,
    gc: !!globalThis.gc, rssMiB: mib(base.rss), heapMiB: mib(base.heapUsed) }));

  let cpuPrev = process.cpuUsage(); // 上次累计值（无参 cpuUsage 的结果）
  for (let i = 1; i <= 30; i++) {
    const at = now + i * 60_000; // 模拟每分钟刷新，不真等
    const started = performance.now();
    const view = await new TodayCache().get(at, () => compute(at));
    const elapsed = performance.now() - started, after = process.memoryUsage();
    const cumulative = process.cpuUsage();
    const cpu = process.cpuUsage(cpuPrev); // 本次增量
    const total = { user: cumulative.user - cpuBase.user, system: cumulative.system - cpuBase.system }; // 相对基线总 CPU
    cpuPrev = cumulative;
    console.log(JSON.stringify({ phase: 'refresh', n: i, at: new Date(at).toISOString(),
      elapsedMs: +elapsed.toFixed(2), rssMiB: mib(after.rss), heapMiB: mib(after.heapUsed),
      rssDeltaMiB: mib(after.rss - base.rss), heapDeltaMiB: mib(after.heapUsed - base.heapUsed),
      cpuMs: ms(cpu.user + cpu.system), totalCpuMs: ms(total.user + total.system),
      agentCount: view.agentCount, complete: view.complete }));
  }

  const beforeGc = process.memoryUsage();
  globalThis.gc?.();
  const afterGc = process.memoryUsage();
  console.log(JSON.stringify({ phase: 'gc', ran: !!globalThis.gc,
    rssBeforeMiB: mib(beforeGc.rss), heapBeforeMiB: mib(beforeGc.heapUsed),
    rssAfterMiB: mib(afterGc.rss), heapAfterMiB: mib(afterGc.heapUsed),
    rssFromBaselineMiB: mib(afterGc.rss - base.rss), heapFromBaselineMiB: mib(afterGc.heapUsed - base.heapUsed) }));
} finally { db?.close(); }
