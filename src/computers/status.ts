// This computer's own reading (docs/design/computers.md): what `GET /api/computer/status`
// answers and what placement compares. Sampled in the background so answering never
// waits on a subprocess; anything that cannot be read is null, never guessed.
import { execFile } from 'node:child_process';
import { cpus, loadavg, totalmem } from 'node:os';
import type { Capability, ComputerStatus, Resources } from './types.ts';

import { MIN_PROTOCOL, PROTOCOL } from './compatibility.ts';
export { PROTOCOL };
// Someone touched the keyboard or mouse within this long: the computer is in use.
const IN_USE_S = 120;
// GPU utilisation is averaged over this window: one frame or one short render says nothing.
const GPU_WINDOW_MS = 4 * 60_000;
// Swap-outs are cumulative; weighted this much towards the newest interval (about a minute at 15 s).
const SWAP_WEIGHT = 0.35;
// How often an unchanged agents snapshot is saved again, well inside the hour a restart accepts it for.
export const AGENTS_RESAVE_MS = 10 * 60_000;

type Exec = (file: string, args: string[], timeoutMs: number) => Promise<{ code: number; stdout: string }>;
const run: Exec = (file, args, timeoutMs) => new Promise(resolve => {
  execFile(file, args, { timeout: timeoutMs, encoding: 'utf8', maxBuffer: 1024 * 1024 }, (error, stdout) => resolve({ code: error ? 1 : 0, stdout: stdout ?? '' }));
});
type Ticks = { idle: number; total: number };
const cpuTicks = (): Ticks => cpus().reduce((sum, cpu) => {
  const t = cpu.times;
  return { idle: sum.idle + t.idle, total: sum.total + t.idle + t.user + t.sys + t.nice + t.irq };
}, { idle: 0, total: 0 });

export type StatusDeps = {
  computer: string; name: string; boot: string;
  capacity: () => number;
  running: () => number;
  reserved: () => Resources;
  agents: () => Promise<{ kind: string; ready: boolean | 'unknown' }[]>;
  seedAgents?: () => ComputerStatus['agents'] | undefined;
  saveAgents?: (agents: ComputerStatus['agents']) => void;
  owns: () => Capability[];
  repos: () => { name: string; head: string }[];
  // Every heya task running on this computer, its own and the ones it hosts (placement counts both); older heyas lack it.
  runningTasks?: () => number;
  exec?: Exec; ticks?: () => Ticks; loadavg?: () => number[]; now?: () => number; cores?: number; memTotalMiB?: number;
};

// The parsers, apart so tests feed them real command output.
export function pressureOf(stdout: string): number | null {
  const value = Number(stdout.trim());
  return stdout.trim() !== '' && Number.isInteger(value) && value >= 0 ? value : null;
}
export function hidIdleSeconds(ioreg: string): number | null {
  const ns = /"HIDIdleTime" = (\d+)/.exec(ioreg)?.[1];
  return ns ? Math.floor(Number(ns) / 1e9) : null;
}
export function onBatteryOf(pmset: string): boolean | null {
  if (/'Battery Power'/.test(pmset)) return true;
  if (/'AC Power'/.test(pmset)) return false;
  return null;
}
// vm_stat counts pages; free + inactive + speculative is what a new task can take without pressure.
// Kept for older heyas (and the older placement): inactive pages are often only cache, not really free.
export function memFreeMiBOf(vmStat: string): number | null {
  const page = Number(/page size of (\d+) bytes/.exec(vmStat)?.[1]);
  const count = (label: string) => Number(new RegExp(`${label}:\\s+(\\d+)\\.`).exec(vmStat)?.[1]);
  const pages = count('Pages free') + count('Pages inactive') + count('Pages speculative');
  return Number.isFinite(page) && page > 0 && Number.isFinite(pages) ? Math.floor(pages * page / 1048576) : null;
}
// Truly unoccupied memory: free + speculative + purgeable, without inactive pages.
export function memIdleMiBOf(vmStat: string): number | null {
  const page = Number(/page size of (\d+) bytes/.exec(vmStat)?.[1]);
  const count = (label: string) => Number(new RegExp(`${label}:\\s+(\\d+)\\.`).exec(vmStat)?.[1]);
  const pages = count('Pages free') + count('Pages speculative') + count('Pages purgeable');
  return Number.isFinite(page) && page > 0 && Number.isFinite(pages) ? Math.floor(pages * page / 1048576) : null;
}
// vm_stat's cumulative Swapouts counter, in pages.
export function swapoutsOf(vmStat: string): number | null {
  const value = Number(/Swapouts:\s+(\d+)\./.exec(vmStat)?.[1]);
  return Number.isFinite(value) && value >= 0 ? value : null;
}
// The 1-minute load average per core: what every process on the computer is using, not the last 15 s.
export function loadPerCoreOf(load: readonly number[], cores: number): number | null {
  const one = load[0];
  return typeof one === 'number' && Number.isFinite(one) && one >= 0 && cores > 0 ? one / cores : null;
}
// ioreg -c IOAccelerator: "Device Utilization %" in PerformanceStatistics, the busiest GPU when there are several.
export function gpuOf(ioreg: string): number | null {
  const values = [...ioreg.matchAll(/"Device Utilization %"\s*=\s*(\d+)/g)].map(match => Number(match[1])).filter(value => Number.isFinite(value));
  return values.length ? Math.min(100, Math.max(...values)) : null;
}

export class StatusSampler {
  private last: { cpuIdle: number | null; memFreeMiB: number | null; memIdleMiB: number | null; loadPerCore: number | null;
    swapoutPerS: number | null; gpuUtil: number | null; memPressure: number | null; userActive: boolean | null; onBattery: boolean | null;
    agents: { kind: string; ready: boolean | 'unknown' }[] } =
    { cpuIdle: null, memFreeMiB: null, memIdleMiB: null, loadPerCore: null, swapoutPerS: null, gpuUtil: null, memPressure: null, userActive: null, onBattery: null, agents: [] };
  private previous?: Ticks;
  private previousSwap?: { at: number; pages: number };
  private swapRate: number | null = null;
  private gpuSamples: { at: number; value: number }[] = [];
  private timer?: NodeJS.Timeout;
  private startupTimer?: NodeJS.Timeout;
  private busy = false;
  private agentsBusy = false;
  private readonly deps: StatusDeps;
  private savedAgents?: string;
  // When the saved snapshot was last confirmed by a probe: 0 for a seed, so the first probe re-dates it.
  private savedAgentsAt = 0;
  constructor(deps: StatusDeps) {
    this.deps = deps;
    const seed = deps.seedAgents?.();
    if (seed) {
      this.last.agents = seed;
      this.savedAgents = JSON.stringify(seed);
    }
  }

  start(intervalMs = 15_000): void {
    this.stop();
    this.previous = (this.deps.ticks ?? cpuTicks)();
    void this.refresh();
    this.startupTimer = setTimeout(() => {
      this.startupTimer = undefined;
      void this.refresh();
    }, 1000);
    this.startupTimer.unref();
    this.timer = setInterval(() => { void this.refresh(); }, intervalMs);
    this.timer.unref();
  }
  stop(): void {
    if (this.timer) clearInterval(this.timer);
    if (this.startupTimer) clearTimeout(this.startupTimer);
    this.timer = this.startupTimer = undefined;
  }

  private async refreshAgents(): Promise<void> {
    if (this.agentsBusy) return;
    this.agentsBusy = true;
    try {
      this.last.agents = await this.deps.agents();
      const content = JSON.stringify(this.last.agents), now = (this.deps.now ?? Date.now)();
      // Saved on change, and re-dated every AGENTS_RESAVE_MS: a sign-in that has not changed all day
      // is still fresh evidence, so the snapshot a restart seeds from must not age out.
      if (content !== this.savedAgents || now - this.savedAgentsAt >= AGENTS_RESAVE_MS) {
        this.deps.saveAgents?.(this.last.agents);
        this.savedAgents = content; this.savedAgentsAt = now;
      }
    } catch { /* A failed probe is no new evidence; keep the last known result. */ }
    finally { this.agentsBusy = false; }
  }

  async refresh(): Promise<void> {
    void this.refreshAgents();
    // CPU/load are synchronous: even a slow command must not delay the startup CPU interval.
    const now = (this.deps.now ?? Date.now)();
    const cores = this.deps.cores ?? cpus().length;
    const ticks = (this.deps.ticks ?? cpuTicks)(), previous = this.previous;
    this.previous = ticks;
    const total = previous ? ticks.total - previous.total : 0;
    this.last.cpuIdle = previous && total > 0 ? Math.min(1, Math.max(0, (ticks.idle - previous.idle) / total)) : null;
    this.last.loadPerCore = loadPerCoreOf((this.deps.loadavg ?? loadavg)(), cores);
    if (this.busy) return;
    this.busy = true;
    const exec = this.deps.exec ?? run;
    // Publish each command independently; a failed command only makes its own reading unknown.
    const sample = async (file: string, args: string[], accept: (stdout: string) => void) => {
      let stdout = '';
      try { const result = await exec(file, args, 5_000); if (result.code === 0) stdout = result.stdout; }
      catch { /* Unreadable is unknown; the other commands still publish. */ }
      accept(stdout);
    };
    try {
      await Promise.all([
        sample('/usr/sbin/sysctl', ['-n', 'kern.memorystatus_vm_pressure_level'], stdout => {
          this.last.memPressure = pressureOf(stdout);
        }),
        sample('/usr/sbin/ioreg', ['-c', 'IOHIDSystem', '-d', '4'], stdout => {
          const idle = hidIdleSeconds(stdout);
          this.last.userActive = idle === null ? null : idle < IN_USE_S;
        }),
        sample('/usr/sbin/ioreg', ['-r', '-c', 'IOAccelerator', '-d', '1'], stdout => {
          // Keep the window even when a single ioreg call fails.
          const gpu = gpuOf(stdout);
          if (gpu !== null) this.gpuSamples.push({ at: now, value: gpu });
          this.gpuSamples = this.gpuSamples.filter(sample => now - sample.at <= GPU_WINDOW_MS);
          this.last.gpuUtil = this.gpuSamples.length ? this.gpuSamples.reduce((sum, sample) => sum + sample.value, 0) / this.gpuSamples.length : null;
        }),
        sample('/usr/bin/pmset', ['-g', 'batt'], stdout => { this.last.onBattery = onBatteryOf(stdout); }),
        sample('/usr/bin/vm_stat', [], stdout => {
          this.last.memFreeMiB = memFreeMiBOf(stdout);
          this.last.memIdleMiB = memIdleMiBOf(stdout);
          const swapouts = swapoutsOf(stdout);
          if (swapouts !== null) {
            if (this.previousSwap && now > this.previousSwap.at && swapouts >= this.previousSwap.pages) {
              const rate = (swapouts - this.previousSwap.pages) / ((now - this.previousSwap.at) / 1000);
              this.swapRate = this.swapRate === null ? rate : this.swapRate * (1 - SWAP_WEIGHT) + rate * SWAP_WEIGHT;
            } else if (this.previousSwap && swapouts < this.previousSwap.pages) this.swapRate = null;
            this.previousSwap = { at: now, pages: swapouts };
          }
          this.last.swapoutPerS = this.swapRate;
        }),
      ]);
    } finally { this.busy = false; }
  }

  status(): ComputerStatus {
    const d = this.deps;
    return {
      computer: d.computer, name: d.name, boot: d.boot, protocol: PROTOCOL, minProtocol: MIN_PROTOCOL,
      cores: d.cores ?? cpus().length, memTotalMiB: d.memTotalMiB ?? Math.floor(totalmem() / 1048576),
      ...this.last,
      runningTasks: d.runningTasks ? d.runningTasks() : null,
      capacity: d.capacity(), running: d.running(), reserved: d.reserved(),
      owns: d.owns(), repos: d.repos(),
    };
  }
}
