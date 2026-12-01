// node:fs for English's service in the website demo: files live in
// memory; those under /data (the visitor's progress) are kept in
// localStorage, one key, written whole on every change.
const files = new Map<string, string>();
const KEY = 'heya-demo-english';
let saving = false;

function enoent(path: string) {
  const e: any = new Error(`ENOENT: ${path}`);
  e.code = 'ENOENT';
  return e;
}
function save() {
  if (saving) return;
  const kept: Record<string, string> = {};
  for (const [p, v] of files) if (p.startsWith('/data/') && !p.startsWith('/data/packs/') && !p.endsWith('.tmp')) kept[p] = v; // the course itself comes with the page
  try { localStorage.setItem(KEY, JSON.stringify(kept)); } catch { /* private window or full: this visit only */ }
}
export function preload(path: string, text: string) { files.set(path, text); }
export function restore() {
  try {
    const kept = JSON.parse(localStorage.getItem(KEY) || '{}');
    if (kept && typeof kept === 'object') for (const [p, v] of Object.entries(kept)) if (typeof v === 'string' && p.startsWith('/data/')) files.set(p, v);
  } catch { try { localStorage.removeItem(KEY); } catch { /* none */ } }
}
export function reset() {
  for (const p of [...files.keys()]) if (p.startsWith('/data/')) files.delete(p);
  try { localStorage.removeItem(KEY); } catch { /* none */ }
}
export function readFileSync(path: string, _enc?: any): string {
  const v = files.get(path);
  if (v === undefined) throw enoent(path);
  return v;
}
export function writeFileSync(path: string, text: string, _opts?: any) { files.set(path, String(text)); }
export function renameSync(from: string, to: string) {
  const v = files.get(from);
  if (v === undefined) throw enoent(from);
  files.delete(from);
  files.set(to, v);
  save();
}
export function existsSync(path: string) {
  if (files.has(path)) return true;
  const dir = path.endsWith('/') ? path : path + '/';
  for (const p of files.keys()) if (p.startsWith(dir)) return true;
  return false;
}
export function mkdirSync(_path: string, _opts?: any) { /* directories are implied */ }
export function readdirSync(path: string): string[] {
  const dir = path.endsWith('/') ? path : path + '/', out = new Set<string>();
  for (const p of files.keys()) if (p.startsWith(dir)) out.add(p.slice(dir.length).split('/')[0]);
  return [...out];
}
export function copyFileSync(from: string, to: string) { files.set(to, readFileSync(from)); save(); }
export function rmSync(path: string) { files.delete(path); }
export function mkdtempSync(prefix: string) { return prefix + Math.random().toString(36).slice(2); }
export default { readFileSync, writeFileSync, renameSync, existsSync, mkdirSync, readdirSync, copyFileSync, rmSync, mkdtempSync };
