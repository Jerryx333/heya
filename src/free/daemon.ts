// The daemon's side of the free sources: the bridge runs only when an account is
// one (never on the owner's Mac), on the app's port + 7. A port taken or a key that
// cannot be made is said in the log and heya status; the daemon runs on without it, and
// sessions on the free source then fail with Claude Code's「连不上」, not a paid model.
import { homedir } from 'node:os';
import type { AccountTable } from '../config/accounts.ts';
import { BRIDGE_PORT_OFFSET, startFreeBridge, type Bridge } from './bridge.ts';

export async function startFreeBridgeFor(accounts: AccountTable | undefined, appPort: number | undefined, heyaHome: string,
  log: (line: string) => void): Promise<{ bridge?: Bridge; error?: string }> {
  if (!Object.values(accounts ?? {}).some(account => account.kind === 'api' && account.free !== undefined)) return {};
  const port = (appPort ?? 8790) + BRIDGE_PORT_OFFSET;
  try {
    return { bridge: await startFreeBridge({ port, home: homedir(), heyaHome, log }) };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    const why = code === 'EADDRINUSE' ? `free bridge: port ${port} is taken` : 'free bridge could not start';
    log(why);
    return { error: why };
  }
}
