import { hostname } from 'node:os';
import type { Store } from '../store/index.ts';
import { readRegistry } from '../seats/remote.ts';

/** A manual change increments epoch. Status exchange never replaces a newer epoch. */
export type Duty = { computer: string; epoch: number; at: number };
export interface PollerRole { shouldPoll(now: number): boolean; describe(): string }

export function savedDuty(store: Store): Duty | undefined {
  return store.prepare('SELECT computer,epoch,at FROM triage_duty WHERE id=1').get() as Duty | undefined;
}

export function adoptDuty(store: Store, duty: Duty): boolean {
  return store.prepare(`INSERT INTO triage_duty VALUES (1,?,?,?) ON CONFLICT(id) DO UPDATE
    SET computer=excluded.computer,epoch=excluded.epoch,at=excluded.at
    WHERE excluded.epoch>triage_duty.epoch`).run(duty.computer, duty.epoch, duty.at).changes === 1;
}

export function dutyRole(store: Store, self: string, fallback: string): PollerRole {
  const identity = () => savedDuty(store)?.computer ?? fallback;
  return { shouldPoll: () => identity() === self, describe: identity };
}

export function validDuty(value: unknown): value is Duty {
  if (typeof value !== 'object' || !value) return false;
  const { computer, epoch, at } = value as Duty;
  return typeof computer === 'string' && computer.length > 0 && computer.length <= 256 &&
    Number.isSafeInteger(epoch) && epoch >= 0 && Number.isSafeInteger(at) && at >= 0;
}

/** Every name this computer goes by: its host name, and the names the other computers reach it back by
 *  (`heya computer sessions <名> --back <它连回本机的 ssh-host>`, e.g. example-mac-a). The duty setting may use any of them. */
export function localNames(home: string): string[] {
  const back = readRegistry(home).computers.flatMap(c => c.sessions?.back ? [c.sessions.back] : []);
  return [...new Set([hostname().replace(/\.local$/, ''), ...back])];
}
