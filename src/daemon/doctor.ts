import { homedir } from 'node:os';
import { hcSocketPath } from '../platform/index.ts';
import { Hc } from '../agent/hc.ts';
import { doctorDeps, failedPrivateStateReport, runHeyaDoctor, type DoctorReport } from '../setup/heya-doctor.ts';
import { recentStartExits } from '../store/start-exits.ts';
import type { Store } from '../store/index.ts';

// Heya's Checkup in the daemon: start exits come from the store, where the
// router writes each one; everything else comes from the Mac.
export function daemonDoctor(home: string, store: Pick<Store, 'db' | 'prepare'>):
  (options: { answer?: boolean; signal?: AbortSignal }) => Promise<DoctorReport> {
  return async options => failedPrivateStateReport(home) ?? runHeyaDoctor(doctorDeps(home, { store, recentExits: since => recentStartExits(store, since) }), options);
}

// A daemon start sweeps every checkup terminal an earlier checkup or a killed
// daemon left. Fire and forget: no core yet just means none remain.
export function sweepDoctorTerminals(session: string, home: string): void {
  void new Hc({ socketPath: hcSocketPath(session, homedir(), home), session }).sweepDoctorTerminals()
    .then(names => { if (names.length) console.error(`daemon: ${names.length} checkup terminal(s) still there after sweep`); })
    .catch(() => { /* The checkup sweeps its own too. */ });
}
