import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { AgentSession, Store } from '../store/index.ts';
import { taskLogical } from '../store/agent-tasks.ts';
import { memoOpenTasks } from '../store/task-memo.ts';
import { backgroundItems, parseBackground, type BackgroundItem, type ProcessRow } from './background.ts';

export const BACKGROUND_SAMPLE_MS = 60_000;
export const BACKGROUND_CPU_SECONDS = 0.05;
const work = (item: BackgroundItem) => !item.service;
type Sample = { pids: string; cpu: number; mtimes: Map<string, number>; activeAt: number };
export type OutputMtime = (session: AgentSession, item: BackgroundItem) => Promise<number | undefined>;

// Only metadata is read; neither output text nor the encoded working directory is guessed.
export function outputMtimes(root = `/private/tmp/claude-${process.getuid?.()}`): OutputMtime {
  const paths = new Map<string, string>();
  return async (session, item) => {
    if (!session.sessionId || !/^[\w-]+$/.test(session.sessionId) || !/^[\w-]+$/.test(item.id)) return;
    const key = `${session.sessionId}/${item.id}`, cached = paths.get(key);
    if (cached) {
      try { return (await stat(cached)).mtimeMs; } catch { paths.delete(key); }
    }
    try {
      for (const dir of await readdir(root, { withFileTypes: true })) {
        if (!dir.isDirectory()) continue;
        const path = join(root, dir.name, session.sessionId, 'tasks', `${item.id}.output`);
        try { const info = await stat(path); paths.set(key, path); return info.mtimeMs; } catch { /* absent here */ }
      }
    } catch { /* output is an optional signal */ }
  };
}

export function backgroundLiveness(store: Store, mtime: OutputMtime = outputMtimes()) {
  const samples = new Map<number, Sample>(), next = new Map<number, number>();
  const sessions = (at: number) => memoOpenTasks(store).filter(task => !task.machine)
    .map(task => store.currentAgentSession(taskLogical(task.id)))
    .filter((session): session is AgentSession => !!session && session.kind === 'claude'
      && (backgroundItems(session.background, at) ?? []).some(work));
  return {
    due(at: number): AgentSession[] {
      const open = sessions(at), ids = new Set(open.map(session => session.id));
      for (const id of next.keys()) if (!ids.has(id)) { next.delete(id); samples.delete(id); }
      return open.filter(session => at >= (next.get(session.id) ?? -Infinity));
    },
    reserve(sessions: AgentSession[], at: number) { for (const session of sessions) next.set(session.id, at + BACKGROUND_SAMPLE_MS); },
    async sample(session: AgentSession, rows: readonly ProcessRow[], pid: number | undefined, at: number): Promise<void> {
      if (pid === undefined || !rows.some(row => row.pid === pid)) return;
      const children = new Map<number, number[]>();
      // Claude Code restarts its own `caffeinate` every few minutes while a turn runs: a new pid that is no work.
      for (const row of rows) if (!/^(?:\/usr\/bin\/)?caffeinate(?:\s|$)/.test(row.command)) children.set(row.ppid, [...children.get(row.ppid) ?? [], row.pid]);
      const descendants = new Set<number>(), pending = [...children.get(pid) ?? []];
      while (pending.length) {
        const child = pending.pop()!;
        if (child === pid || descendants.has(child)) continue;
        descendants.add(child); pending.push(...children.get(child) ?? []);
      }
      const items = (backgroundItems(session.background, at) ?? []).filter(work);
      const mtimes = new Map<string, number>();
      for (const item of items) {
        const value = await mtime(session, item).catch(() => undefined);
        if (value !== undefined) mtimes.set(item.id, value);
      }
      const before = samples.get(session.id), pids = [...descendants].sort((a, b) => a - b).join(',');
      const cpu = rows.filter(row => descendants.has(row.pid)).reduce((sum, row) => sum + (row.cpuSeconds ?? 0), 0);
      const moved = before && (before.pids !== pids || cpu - before.cpu >= BACKGROUND_CPU_SECONDS
        || items.some(item => item.kind === 'command' && (mtimes.get(item.id) ?? 0) > (before.mtimes.get(item.id) ?? Infinity)));
      const activeAt = moved ? at : before?.activeAt
        ?? Math.max(0, ...items.filter(item => item.kind === 'command').map(item => item.activeAt ?? item.startedAt));
      samples.set(session.id, { pids, cpu, mtimes, activeAt });
      // Process counters need a baseline. File mtimes already provide an observation time.
      // Read again after all awaits: Stop may have added or removed items, or replaced the session.
      const current = store.currentAgentSession(session.logical);
      if (!current || current.id !== session.id || !sessions(at).some(row => row.id === session.id)) return;
      let changed = false;
      const merged = (parseBackground(current.background) ?? []).map(item => {
        if (!work(item) || !items.some(sampled => sampled.id === item.id && sampled.startedAt === item.startedAt)) return item;
        const output = mtimes.get(item.id);
        const outputAt = output !== undefined && output <= at && output > item.startedAt ? Math.floor(output) : 0;
        const observed = Math.max(item.kind === 'command' && before ? activeAt : 0, outputAt);
        if (observed < item.startedAt || observed <= (item.activeAt ?? 0)) return item;
        changed = true; return { ...item, activeAt: observed };
      });
      if (changed) store.setAgentBackground(current.id, JSON.stringify(merged));
    },
  };
}
