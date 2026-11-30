import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';

test('Windows bootstrap caches per release outside the immutable tree', () => {
  // ESM resolves the bootstrap through the real path, even when TMPDIR is /tmp on macOS.
  const local = mkdtempSync(join(realpathSync(tmpdir()), 'heya-cache-'));
  try {
    const install = join(local, 'Heya');
    const release = join(install, 'versions', 'v1.2.3-test');
    const heya = join(release, 'engine', 'heya');
    const bin = join(heya, 'bin');
    const src = join(heya, 'src');
    mkdirSync(bin, { recursive: true });
    mkdirSync(src);
    writeFileSync(join(heya, 'package.json'), '{"type":"module"}');
    writeFileSync(join(src, 'compile-cache.ts'), 'export {};');
    writeFileSync(join(src, 'cli.ts'), 'export {};');
    const bootstrap = join(bin, 'heya-bootstrap.mjs');
    copyFileSync(new URL('../bin/heya-bootstrap.mjs', import.meta.url), bootstrap);
    const before = readdirSync(release, { recursive: true }).sort();
    const child = spawnSync(process.execPath, ['--input-type=module', '--eval', `
      import { createRequire, syncBuiltinESMExports } from 'node:module';
      const module = createRequire(import.meta.url)('node:module');
      const cacheDirs = [];
      module.enableCompileCache = directory => { cacheDirs.push(directory); };
      syncBuiltinESMExports();
      Object.defineProperty(process, 'platform', { value: 'win32' });
      await import(${JSON.stringify(pathToFileURL(bootstrap).href)});
      console.log(JSON.stringify(cacheDirs));
    `], { env: { SystemRoot: process.env.SystemRoot, LOCALAPPDATA: local, HEYA_HOME: join(local, 'state') }, encoding: 'utf8' });
    assert.equal(child.status, 0, child.stderr);
    assert.deepEqual(readdirSync(release, { recursive: true }).sort(), before);
    assert.deepEqual(JSON.parse(child.stdout), [join(install, 'cache', 'v1.2.3-test')]);
  } finally {
    rmSync(local, { recursive: true, force: true });
  }
});
