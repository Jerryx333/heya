import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { acquireLock, AlreadyRunningError } from '../daemon/lock.ts';
import { Refused } from './target.ts';

export async function withDeployLock<T>(home: string, waitMs: number, fn: () => Promise<T>): Promise<T> {
  return withLock(home, 'deploy.lock', waitMs, fn);
}

export const mergeSlotWaitMs = 60 * 60_000;
export const deploySlotWaitMs = 70 * 60_000;
export class TestSlotTimeout extends Refused {}
// Deploy reserves its turn while waiting; merge holds this lock only to claim a free slot.
const deployTurn = 'test-slot-deploy.lock';

export async function withTestSlot<T>(home: string, waitMs: number, fn: () => Promise<T>) {
  const start = performance.now();
  return withLock(home, deployTurn, waitMs, () =>
    withLock(home, 'test-slot.lock', Math.max(0, waitMs - (performance.now() - start)), fn));
}

export async function withMergeTestSlot<T>(home: string, waitMs: number, fn: () => Promise<T>, signal?: AbortSignal) {
  return withLock(home, 'test-slot.lock', waitMs, fn, signal, () => {
    const releaseTurn = acquireLock(join(home, deployTurn));
    try { return acquireLock(join(home, 'test-slot.lock')); }
    finally { releaseTurn(); }
  });
}

async function withLock<T>(home: string, file: string, waitMs: number, fn: () => Promise<T>, signal?: AbortSignal,
  acquire = () => acquireLock(join(home, file))): Promise<T> {
  const deadline = performance.now() + waitMs;
  let release;
  for (;;) {
    signal?.throwIfAborted();
    try { release = acquire(); break; }
    catch (error) {
      if (!(error instanceof AlreadyRunningError)) throw error;
      if (performance.now() >= deadline) {
        if (file === 'deploy.lock') throw new Refused('等待部署锁超时');
        throw new TestSlotTimeout('等待测试位超时');
      }
      await delay(Math.min(1000, Math.max(0, deadline - performance.now())), undefined, { signal });
    }
  }
  try { signal?.throwIfAborted(); return await fn(); } finally { release(); }
}
