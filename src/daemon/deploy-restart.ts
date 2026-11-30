import type { Store } from '../store/index.ts';

export type DeployBoot = {
  pid: number; commit: string | null; sequence: number; at: number;
  lastExit?: { pid: number; sequence: number; reason: 'accounts-changed'; code: 75; cleanupError?: 'error' | 'deadline' };
};

export function recordDeployBoot(store: Store, commit: string | null): DeployBoot {
  const row = store.prepare("SELECT value FROM metadata WHERE key='deployBoot'").get();
  const previous = row && JSON.parse(String(row.value)) as DeployBoot;
  // Old daemons update startup identity without touching deployBoot.
  const identity = store.prepare("SELECT value FROM metadata WHERE key='startedAt'").get();
  const lastStarted = identity ? Date.parse(JSON.parse(String(identity.value))) : NaN;
  const same = previous && previous.commit === commit && !(lastStarted > previous.at && !store.prepare(
    "SELECT 1 FROM metadata WHERE key='pid' AND value=?").get(String(previous.pid)));

  const boot: DeployBoot = { pid: process.pid, commit, sequence: same ? previous.sequence + 1 : 1, at: Date.now() };
  if (same && previous.lastExit?.pid === previous.pid && previous.lastExit.sequence === previous.sequence) {
    boot.lastExit = previous.lastExit;
  }
  store.metadata('deployBoot', boot);
  return boot;
}

export function recordAccountsRestart(store: Store, boot: DeployBoot, cleanupError?: NonNullable<DeployBoot['lastExit']>['cleanupError']) {
  store.metadata('deployBoot', { ...boot, lastExit: { pid: boot.pid, sequence: boot.sequence, reason: 'accounts-changed', code: 75, cleanupError } });
}

export function recordAccountsRestartDeadline(store: Store | undefined, boot: DeployBoot | undefined) {
  if (!store || !boot) return;
  try { recordAccountsRestart(store, boot, 'deadline'); }
  catch { console.error('Daemon accounts restart deadline receipt failed'); }
}
