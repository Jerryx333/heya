import { lstat, readdir, readFile, link, unlink, rename, rmdir, readlink, symlink } from 'node:fs/promises';
import { basename, join, isAbsolute } from 'node:path';

const present = async (path: string) => { try { await lstat(path); return true; } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false; throw error; } };
export type TrashEntry = { id: string; origin: string; sizeKB: number | null; deletedAt: string; task: string };
async function entry(home: string, id: string): Promise<TrashEntry> {
  if (!id || id === '.' || id === '..' || basename(id) !== id) throw new Error('无效的暂存条目');
  const dir = join(home, 'trash', id), stat = await lstat(dir);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('暂存条目不是目录');
  const read = async (name: string) => { try { const path = join(dir, name); if (!(await lstat(path)).isFile()) return ''; return (await readFile(path, 'utf8')).replace(/\n$/, ''); } catch { return ''; } };
  const origin = await read('origin'), seconds = Number(await read('deleted-at')), size = await read('size');
  return { id, origin, sizeKB: /^\d+$/.test(size) ? Number(size) : null,
    deletedAt: new Date(seconds > 0 && Number.isFinite(seconds) ? seconds * 1000 : stat.mtimeMs).toISOString(), task: await read('task') };
}
export async function listTrash(home: string): Promise<TrashEntry[]> {
  const root = join(home, 'trash');
  if (!await present(root)) return [];
  const entries: TrashEntry[] = [];
  for (const id of (await readdir(root)).sort()) { try { entries.push(await entry(home, id)); } catch { /* Unknown entries stay untouched. */ } }
  return entries;
}
export async function restoreTrash(home: string, id: string): Promise<string> {
  const item = await entry(home, id), dir = join(home, 'trash', id);
  if (await present(join(dir, '.pending'))) throw new Error('条目仍在搬运中，稍后重试');
  if (!isAbsolute(item.origin) || item.origin === '/') throw new Error('条目缺少有效原路径，保留暂存');
  if (await present(item.origin)) throw new Error(`原处已有东西，拒绝覆盖：${item.origin}`);
  const data = join(dir, 'data'), modern = await present(data);
  if (modern && (!(await lstat(data)).isDirectory() || (await lstat(data)).isSymbolicLink())) throw new Error('暂存数据不是目录');
  const source = join(modern ? data : dir, basename(item.origin));
  const stat = await lstat(source);
  if (stat.isDirectory()) {
    // Reserve the destination atomically. rename can replace only our empty directory.
    const { mkdir } = await import('node:fs/promises');
    await mkdir(item.origin, { mode: 0o700 });
    try { await rename(source, item.origin); } catch (error) { await rmdir(item.origin).catch(() => {}); throw error; }
  } else if (stat.isSymbolicLink()) { await symlink(await readlink(source), item.origin); await unlink(source); }
  else { await link(source, item.origin); await unlink(source); }
  // Keep unfamiliar metadata; never recursively remove anything on restore.
  for (const name of ['origin', 'size', 'deleted-at', 'task']) await unlink(join(dir, name)).catch(() => {});
  if (modern) await rmdir(data).catch(() => {});
  await rmdir(dir).catch(() => {});
  return item.origin;
}
export async function trashCli(home: string, args: string[]): Promise<void> {
  if (args.length === 1 && args[0] === 'list') {
    for (const item of await listTrash(home)) console.log(JSON.stringify(item));
  } else if (args.length === 2 && args[0] === 'restore') console.log(`已放回：${await restoreTrash(home, args[1])}`);
  else throw new Error('用法：heya trash list | heya trash restore <条目>');
}
