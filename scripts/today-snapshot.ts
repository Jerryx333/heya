// 用途：只读计算本机今天总览，打印聚合数字及冷/热读开销，不打印内容或路径。
// 运行：HEYA_HOME=<实例目录> node scripts/today-snapshot.ts --aiw-state <状态目录> [--at <ISO时间>]
// 依赖：项目依赖和支持 node:sqlite、TypeScript 的 Node；不启动 daemon、不写库。
import { DatabaseSync } from 'node:sqlite';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { TodayReader } from '../src/agent/today-sources.ts';
import { machineDay, mergeDays, todayWindow } from '../src/agent/today.ts';

const args = process.argv.slice(2);
let state: string | undefined, now = Date.now();
for (let i = 0; i < args.length; i += 2) {
  const value = args[i + 1];
  if (!value || !['--aiw-state', '--at'].includes(args[i])) throw new Error('参数：--aiw-state <目录> [--at <ISO时间>]');
  if (args[i] === '--aiw-state') state = resolve(value); else now = Date.parse(value);
}
if (!Number.isFinite(now)) throw new Error('无效时间');
const home = process.env.HEYA_HOME ?? join(homedir(), '.heya'), path = join(home, 'heya.db');
const db = existsSync(path) ? new DatabaseSync(path, { readOnly: true }) : undefined;
const configPath = join(home, 'config.json');
const config = existsSync(configPath) ? JSON.parse(readFileSync(configPath, 'utf8')) as { aiwConfig?: string; seats?: Record<string, { label: string }> } : {};
const reader = new TodayReader(), window = todayWindow(now);
try {
  const readings = [];
  for (const temperature of ['冷读', '热读']) {
    globalThis.gc?.();
    const before = process.memoryUsage(), cpu = process.cpuUsage(), started = performance.now();
    const view = mergeDays([machineDay(await reader.read({ db, aiwState: state, aiwConfig: config.aiwConfig, seats: config.seats }, window), window)]);
    const elapsed = performance.now() - started, used = process.cpuUsage(cpu), after = process.memoryUsage();
    globalThis.gc?.();
    const retained = process.memoryUsage();
    readings.push({ temperature, elapsedMs: +elapsed.toFixed(2), cpuMs: +((used.user + used.system) / 1000).toFixed(2),
      rssDeltaMiB: +((after.rss - before.rss) / 1024 ** 2).toFixed(2), heapDeltaMiB: +((after.heapUsed - before.heapUsed) / 1024 ** 2).toFixed(2), cache: reader.files.stats() });
    if (globalThis.gc) Object.assign(readings.at(-1)!, { retainedHeapDeltaMiB: +((retained.heapUsed - before.heapUsed) / 1024 ** 2).toFixed(2) });
    if (temperature === '冷读') {
      console.log(JSON.stringify({ at: new Date(now).toISOString(), node: process.version,
        cards: { dispatches: view.agents.reduce((n, a) => n + a.runs, 0), families: view.agents.filter(a => a.key !== 'other').length,
          agentMs: view.agents.reduce((n, a) => n + a.ms, 0), heyaMs: view.heya.workMs, results: view.results },
        heya: view.heya, agents: view.agents, busiest: view.busiest, complete: view.complete, issues: view.issues }, null, 2));
    }
  }
  console.log(JSON.stringify({ readings }, null, 2));
} finally { db?.close(); }
