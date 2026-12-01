// node:path, the two functions English's service uses.
export function join(...parts: string[]) { return parts.join('/').replace(/\/+/g, '/'); }
export function dirname(p: string) { const i = p.lastIndexOf('/'); return i <= 0 ? '/' : p.slice(0, i); }
export default { join, dirname };
