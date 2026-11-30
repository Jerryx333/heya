// Where the checkup's real start runs, on a Task's path: the same argv, the settings keys a Task's
// settings carry against start dialogs (hc.ts claudeStartSettings), and the same start popup answers
// (hc.ts startDoctor). It used to start in agent/tasks, with no settings and no answers, and stopped on the
// folder trust, the external-imports question and the dangerous-mode warning, which no Task stops on.
// heya never writes ~/.claude.json (docs/design/agent.md「启动弹窗自动处理」): the trust is the dialog's,
// answered Yes as for a Task, in a new folder each time so that answering is tested every time.
import { mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { claudeStartSettings } from '../agent/hc.ts';

export type DoctorStart = { cwd: string; settings?: string; cleanup(): void };

// The folders' parent, kept: the 「打开终端看」 button runs the same command here, after this run's folder is gone.
export function doctorStartRoot(heyaHome: string): string { return join(heyaHome, 'agent', 'doctor-start'); }

// Throws when the folder cannot be made; the caller reports the start as failed. The settings file is one
// fixed file beside the folders, rewritten each run, so the button's command still finds it.
export function prepareDoctorStart(kind: 'claude' | 'codex', heyaHome: string, userConfig: string): DoctorStart {
  const root = doctorStartRoot(heyaHome);
  mkdirSync(root, { recursive: true, mode: 0o700 });
  sweepRuns(root, Date.now());
  let settings: string | undefined;
  if (kind === 'claude') {
    settings = join(root, 'settings.json');
    writeFileSync(settings, `${JSON.stringify(claudeStartSettings(userConfig))}\n`, { mode: 0o600 });
  }
  const cwd = mkdtempSync(join(root, 'run-'));
  return { cwd, ...(settings ? { settings } : {}), cleanup: () => {
    try { rmSync(cwd, { recursive: true, force: true }); } catch { /* A later run's folder is new anyway. */ }
  } };
}

// A folder an earlier run left when its process was killed (a run cleans its own up): gone after an hour,
// long past any checkup's 15 seconds, so a checkup running at the same time keeps its own.
const STALE_RUN_MS = 3_600_000;
export function sweepRuns(root: string, now: number): void {
  let names: string[];
  try { names = readdirSync(root); } catch { return; }
  for (const name of names) {
    if (!/^run-[A-Za-z0-9]{6}$/.test(name)) continue;
    const path = join(root, name);
    try { if (now - statSync(path).mtimeMs > STALE_RUN_MS) rmSync(path, { recursive: true, force: true }); } catch { /* Next time. */ }
  }
}
