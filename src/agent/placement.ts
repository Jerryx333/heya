import { readRegistry } from '../seats/remote.ts';
// Task placement moved to computers/placement.ts; this keeps the input shape and the
// SSH computer lookup the daemon still uses.

// `attachments`: the owner's uploaded files by size in bytes; they decide whether a task may travel.
export type PlaceInput = { title?: unknown; prompt?: unknown; cwd?: unknown; attachments: readonly number[]; parent?: number };

// A computer set up for task sessions, as TaskStartDeps.machine takes it.
export function taskMachine(home: string): (name: string) => { home: string } | undefined {
  return name => { const computer = readRegistry(home).computers.find(c => c.name === name); return computer?.sessions ? { home: computer.sessions.home } : undefined; };
}
