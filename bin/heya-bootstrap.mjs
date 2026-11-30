import { enableCompileCache } from 'node:module';
import { basename, dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

// The Windows installer hashes the entire version directory. Cache only
// outside that tree, and skip caching for installer service commands.
if (process.platform === 'win32' && process.env.LOCALAPPDATA &&
    !(process.argv[2] === 'service' && process.argv[3] !== 'run')) {
  const version = resolve(import.meta.dirname, '../../..');
  const root = resolve(process.env.LOCALAPPDATA, 'Heya');
  if (dirname(version).toLowerCase() === resolve(root, 'versions').toLowerCase()) {
    enableCompileCache(resolve(root, 'cache', basename(version)));
  }
}

const src = resolve(import.meta.dirname, '..', 'src');
process.argv[1] = resolve(src, 'cli.ts');
await import(pathToFileURL(resolve(src, 'compile-cache.ts')).href);
await import(pathToFileURL(process.argv[1]).href);
