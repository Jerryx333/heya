import { lstatSync, realpathSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import { PRIVATE, SENSITIVE } from '../computers/borrow.ts';

const inside = (path: string, root: string): boolean => {
  const target = resolve(path).toLowerCase(), base = resolve(root).toLowerCase();
  return target === base || target.startsWith(base.endsWith('/') ? base : `${base}/`);
};
// Resolve the existing ancestor too: delivery directories need not exist yet.
// A dangling link, unreadable path or link loop is unverified, never allowed.
function realDestination(path: string): string | undefined {
  try {
    lstatSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return;
    const parent = dirname(path);
    if (parent === path) return;
    const real = realDestination(parent);
    return real ? resolve(real, basename(path)) : undefined;
  }
  try { return realpathSync(path); } catch { return; }
}
// Shared with pick --dir; check both the requested and resolved HEYA_HOME.
export function inHeyaHome(path: string, heyaHome: string): boolean {
  const real = realDestination(resolve(path)), root = realDestination(resolve(heyaHome));
  return !real || !root || inside(path, heyaHome) || inside(real, root);
}
const automatic = ['Library/LaunchAgents', '.config/autostart', '.local/bin', '.config/fish',
  '.profile', '.bashrc', '.bash_profile', '.bash_login', '.bash_logout',
  '.zshrc', '.zshenv', '.zprofile', '.zlogin', '.zlogout', '.cshrc', '.tcshrc', '.login', '.logout'];
export function deliverAllowed(path: string, home: string): boolean {
  const real = realDestination(resolve(path)), root = realDestination(resolve(home));
  if (!real || !root) return false;
  const roots = [resolve(home), root];
  return [resolve(path), real].every(target => {
    if (inside(target, '/dev') || roots.some(base => target.toLowerCase() === base.toLowerCase())) return false;
    if (!roots.some(base => inside(target, base))) return false;
    return !roots.some(base => [...PRIVATE, ...SENSITIVE, ...automatic].some(entry => inside(target, resolve(base, entry))));
  });
}
