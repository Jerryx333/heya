// Which LaunchAgents this PAL_HOME runs as. The main Mac's pal runs as ai.pal.daemon and
// ai.pal.hc, written by `pal setup`. On the other Mac, the pal taking tasks from it runs as
// ai.pal.peer-daemon and ai.pal.peer-hc, and a standby that took over as ai.pal.standby-*; those
// are written by the private repo's peer-pal.sh (into ~/Library/LaunchAgents) and standby.sh (into
// ~/.pal-standby/launchd, bootstrapped from there), each with its own PAL_HOME in the plist's
// EnvironmentVariables. The checkups ask for the jobs of the mode this PAL_HOME is in,
// so a peer is not told its services are missing.
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';

// `dir`: where this mode's plists are (the one holding the daemon's).
export type LaunchMode = { mode: 'main' | 'peer' | 'standby'; daemon: string; hc: string; dir: string };

function samePath(a: string, b: string): boolean {
  const real = (p: string) => { try { return realpathSync(p); } catch { return resolve(p); } };
  return real(a) === real(b);
}

// The PAL_HOME a plist sets, or undefined when it sets none or cannot be read.
export function plistPalHome(file: string): string | undefined {
  let text: string;
  try { text = readFileSync(file, 'utf8'); } catch { return undefined; }
  const match = /<key>PAL_HOME<\/key>\s*<string>([^<]*)<\/string>/.exec(text);
  return match?.[1]?.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>');
}

// The peer or standby whose daemon plist names this PAL_HOME; otherwise the main Mac's names.
export function launchMode(palHome: string, launchAgents: string, home?: string): LaunchMode {
  const places = { peer: [launchAgents], standby: [launchAgents, ...(home ? [join(home, '.pal-standby', 'launchd')] : [])] };
  for (const mode of ['peer', 'standby'] as const) for (const dir of places[mode]) {
    const daemon = `ai.pal.${mode}-daemon`, file = join(dir, `${daemon}.plist`);
    const named = existsSync(file) ? plistPalHome(file) : undefined;
    if (named !== undefined && named !== '' && samePath(named, palHome)) return { mode, daemon, hc: `ai.pal.${mode}-hc`, dir };
  }
  return { mode: 'main', daemon: 'ai.pal.daemon', hc: 'ai.pal.hc', dir: launchAgents };
}
