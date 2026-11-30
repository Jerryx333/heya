import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export const AUTOPILOT_DEFAULT_FLAG = 'autopilot-default-on';

export function autopilotDefaultOn(home: string): boolean {
  return existsSync(join(home, 'agent', AUTOPILOT_DEFAULT_FLAG));
}

export function setAutopilotDefault(home: string, on: boolean): void {
  const flag = join(home, 'agent', AUTOPILOT_DEFAULT_FLAG);
  if (!on) { rmSync(flag, { force: true }); return; }
  mkdirSync(dirname(flag), { recursive: true, mode: 0o700 });
  if (!existsSync(flag)) writeFileSync(flag, '', { mode: 0o600, flag: 'wx' });
}
