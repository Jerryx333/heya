// Which LaunchAgents this HEYA_HOME runs as. The main Mac's heya runs as ai.heya.daemon and
// ai.heya.hc, written by `heya setup`. On the other Mac, the heya taking tasks from it runs as
// ai.heya.peer-daemon and ai.heya.peer-hc, and a standby that took over as ai.heya.standby-*; those
// are written by the private repo's peer-heya.sh (into ~/Library/LaunchAgents) and standby.sh (into
// ~/.heya-standby/launchd, bootstrapped from there), each with its own HEYA_HOME in the plist's
// EnvironmentVariables. The checkups ask for the jobs of the mode this HEYA_HOME is in,
// so a peer is not told its services are missing.
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';

// `dir`: where this mode's plists are (the one holding the daemon's).
export type LaunchMode = { mode: 'main' | 'peer' | 'standby'; daemon: string; hc: string; dir: string };

function samePath(a: string, b: string): boolean {
  const real = (p: string) => { try { return realpathSync(p); } catch { return resolve(p); } };
  return real(a) === real(b);
}

// The HEYA_HOME a plist sets, or undefined when it sets none or cannot be read.
export function plistHeyaHome(file: string): string | undefined {
  let text: string;
  try { text = readFileSync(file, 'utf8'); } catch { return undefined; }
  const match = /<key>HEYA_HOME<\/key>\s*<string>([^<]*)<\/string>/.exec(text);
  return match?.[1]?.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>');
}

// The peer or standby whose daemon plist names this HEYA_HOME; otherwise the main Mac's names.
export function launchMode(heyaHome: string, launchAgents: string, home?: string): LaunchMode {
  const places = { peer: [launchAgents], standby: [launchAgents, ...(home ? [join(home, '.heya-standby', 'launchd')] : [])] };
  for (const mode of ['peer', 'standby'] as const) for (const dir of places[mode]) {
    const daemon = `ai.heya.${mode}-daemon`, file = join(dir, `${daemon}.plist`);
    const named = existsSync(file) ? plistHeyaHome(file) : undefined;
    if (named !== undefined && named !== '' && samePath(named, heyaHome)) return { mode, daemon, hc: `ai.heya.${mode}-hc`, dir };
  }
  return { mode: 'main', daemon: 'ai.heya.daemon', hc: 'ai.heya.hc', dir: launchAgents };
}
