import { privateFiles } from '../platform/index.ts';
import { existsSync, mkdirSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Store } from '../store/index.ts';
import { memoHookPending, memoOpenTasks, memoSession } from '../store/task-memo.ts';
import { hashAgentToken } from './token.ts';

// Messages for a busy Claude task session go in through its hooks (after posse's
// DeliveryOutput): a PostToolUse of its main thread, or its Stop, answers with them as
// additionalContext. Hooks run once per event and PostToolUse comes after every tool
// call, so a hook asks the daemon only while a file named by its token's hash is in
// this directory; bin/heya-hook skips node altogether while the directory is empty.
export const deliverDir = (home: string) => join(home, 'agent', 'deliver');
// Up to this much text goes in one hand-over; a longer message waits for the terminal.
export const DELIVER_LIMIT = 8000;
// A Stop's hand-over nobody saw taken up goes back to the queue after this (posse: 90 s).
export const HAND_OVER_MS = 90_000;

export function deliverPending(home: string, token: string): boolean {
  try { return existsSync(join(deliverDir(home), hashAgentToken(token))); } catch { return false; }
}

// Which task sessions' hooks have something to hand over: local Claude ones only, as only
// they subscribe to PostToolUse (another Mac's would ask over SSH); not one about to restart.
export function deliverWanted(store: Store): Set<string> {
  const wanted = new Set<string>();
  for (const task of memoOpenTasks(store)) {
    if (task.machine || (task.status !== 'running' && task.status !== 'idle')) continue;
    const session = memoSession(store, `task:${task.id}`);
    if (session?.kind === 'claude' && session.status === 'active' && !['restart', 'new'].includes(session.pendingAction ?? '') && memoHookPending(store, session, DELIVER_LIMIT)) wanted.add(session.tokenHash);
  }
  return wanted;
}

// The daemon's side: exactly these token hashes have something waiting.
export function syncDeliverFlags(home: string, wanted: ReadonlySet<string>): void {
  syncSessionFlags(deliverDir(home), wanted);
}

export function syncSessionFlags(directory: string, wanted: ReadonlySet<string>): void {
  let present: string[] = [];
  try { present = readdirSync(directory); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  for (const name of present) if (!wanted.has(name)) try { unlinkSync(join(directory, name)); } catch { /* Gone already. */ }
  if (![...wanted].some(hash => !present.includes(hash))) return;
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  privateFiles.protect(directory, 0o700);
  for (const hash of wanted) if (!present.includes(hash) && /^[a-f0-9]{64}$/.test(hash)) writeFileSync(join(directory, hash), '', { mode: 0o600 });
}

// What the agent reads: the messages as a prompt would carry them, headers and all.
export function deliveryContext(prompt: string): string {
  return `heya：你忙着的时候来了新消息，原样附在下面（标头照旧说明来源）。它们和直接发给你的消息一样：读完就处理，手上的事该接着做就接着做，结果一并写进这一轮的报告。\n\n${prompt}`;
}
