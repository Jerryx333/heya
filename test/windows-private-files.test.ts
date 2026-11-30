import assert from 'node:assert/strict';
import { type execFileSync } from 'node:child_process';
import fs, { type BigIntStats } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join, win32 } from 'node:path';
import { test, type TestContext } from 'node:test';
import { isWindows } from '../src/platform/os.ts';
import { readProviderKey } from '../src/providers/file-keys.ts';
import { readInitKeyCli } from '../src/setup/init-key.ts';

const missing = () => Object.assign(new Error('missing'), { code: 'ENOENT' });
function home(t: TestContext): string {
  const path = fs.mkdtempSync(join(tmpdir(), 'heya-中文 space #%()-'));
  t.after(() => fs.rmSync(path, { recursive: true, force: true }));
  return path;
}

test('provider reader rejects hard links and oversized keys', t => {
  const root = home(t);
  const dir = join(root, 'provider-keys');
  fs.mkdirSync(dir);
  const key = join(dir, 'key-test.secret');
  assert.equal(readProviderKey(root, 'test'), undefined);
  fs.writeFileSync(key, 'fake\r\n');
  assert.equal(readProviderKey(root, 'test'), 'fake');
  const link = join(root, 'alias');
  fs.linkSync(key, link);
  assert.throws(() => readProviderKey(root, 'test'), /无法读取供应商密钥文件/);
  fs.unlinkSync(link);
  fs.writeFileSync(key, Buffer.alloc(64 * 1024 + 1));
  assert.throws(() => readProviderKey(root, 'test'), /无法读取供应商密钥文件/);
});

test('init reader rejects linked and oversized keys without printing secrets', t => {
  const root = home(t);
  const key = join(root, 'init-api-key-123456abcdef');
  const stdout = t.mock.method(process.stdout, 'write', () => true);
  const stderr = t.mock.method(process.stderr, 'write', () => true);
  fs.writeFileSync(key, 'fake\r\n');
  assert.equal(readInitKeyCli(root, [key]), 0);
  assert.deepEqual(stdout.mock.calls.map(call => call.arguments), [['fake']]);
  fs.linkSync(key, join(root, 'alias'));
  assert.equal(readInitKeyCli(root, [key]), 1);
  fs.unlinkSync(join(root, 'alias'));
  fs.writeFileSync(key, Buffer.alloc(4097));
  assert.equal(readInitKeyCli(root, [key]), 1);
  assert.equal(stdout.mock.callCount(), 1);
  assert.equal(stderr.mock.callCount(), 2);
});

test('private reader keeps the same fd and rejects growth past the bound', async t => {
  const { readPrivateFile } = await import('../src/platform/private-read.ts');
  const root = home(t);
  const key = join(root, 'secret');
  const read = fs.readSync;
  fs.writeFileSync(key, 'old');
  assert.equal(readPrivateFile(key, 3, false, true), 'old');
  const replacement = join(root, 'new');
  fs.writeFileSync(replacement, 'new');
  const swap = t.mock.method(fs, 'readSync', function (...args: Parameters<typeof read>) {
    if (fs.existsSync(replacement)) {
      if (process.platform === 'win32') {
        assert.throws(() => fs.renameSync(replacement, key), { code: 'EPERM' });
      } else {
        fs.renameSync(replacement, key);
      }
    }
    return Reflect.apply(read, fs, args) as number;
  });
  syncBuiltinESMExports();
  try {
    assert.equal(readPrivateFile(key, 3, false, true), 'old');
    swap.mock.restore();
    t.mock.method(fs, 'readSync', function (...args: Parameters<typeof read>) {
      if (fs.statSync(key).size === 3) fs.appendFileSync(key, 'overflow');
      return Reflect.apply(read, fs, args) as number;
    });
    syncBuiltinESMExports();
    assert.throws(() => readPrivateFile(key, 3, false, true), /超出大小上限/);
  } finally {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  }
});

test('Windows rename passes bounded sharing backoff and stops on native ACL denial', async t => {
  const { createWindowsPrivateFiles } = await import('../src/platform/windows-private.ts');
  const { replaceWindowsFile } = await import('../src/platform/windows-rename.ts');
  const root = home(t);
  const path = join(root, 'private');
  fs.writeFileSync(path, 'old');
  let outcome = '5';
  let probes = 0;
  const run = ((_: string, argv: string[], options: { env: NodeJS.ProcessEnv }) => {
    probes++;
    const env = options.env;
    assert.equal(env.HEYA_RENAME_DEST, isWindows ? win32.toNamespacedPath(path) : path);
    assert.equal(env.HEYA_RENAME_DELAYS, '55,105,205,405');
    const script = Buffer.from(argv.at(-1)!, 'base64').toString('utf16le');
    assert.match(script, /if \(\$code -ne 32 -and \$code -ne 33\) \{ break \}/);
    if (outcome === '0') fs.renameSync(env.HEYA_RENAME_SOURCE!, env.HEYA_RENAME_DEST!);
    return outcome;
  }) as typeof execFileSync;
  let errno = 'EACCES';
  const files = createWindowsPrivateFiles((path, verify) => {
    assert.equal(verify, true);
    assert.equal(fs.statSync(path).size, 0);
  }, (src, dst) => replaceWindowsFile(src, dst,
    () => { throw Object.assign(new Error('rename'), { code: errno }); },
    run, () => 0.5, { SystemRoot: 'C:\\Windows' }));
  for (const code of ['5', '32']) {
    outcome = code;
    assert.throws(() => files.write(path, 'new'), new RegExp(`Win32 ${code}`));
    assert.equal(fs.readFileSync(path, 'utf8'), 'old');
    assert.deepEqual(fs.readdirSync(root), ['private']);
  }
  outcome = '0';
  for (errno of ['EPERM', 'EBUSY', 'EACCES']) files.write(path, 'new');
  assert.equal(fs.readFileSync(path, 'utf8'), 'new');
  errno = 'ENOSPC';
  assert.throws(() => files.write(path, 'other'), { code: errno });
  assert.equal(probes, 5);
  assert.deepEqual(fs.readdirSync(root), ['private']);
});

test('Windows key cleanup compares bigint volume and file ID and retains every live reference', async () => {
  const { windowsAccountFiles } = await import('../src/setup/windows-account-files.ts');
  const root = 'C:\\中文 space #()';
  const alias = 'c:\\中文 SPACE #()';
  const file = win32.join(root, 'init-api-key-123456abcdef');
  const alternate = win32.join(alias, 'INIT-API-KEY-123456ABCDEF');
  const other = 'D:\\init-api-key-123456abcdef';
  const argv = (path: string) => ['C:\\node.exe', 'C:\\heya\\src\\cli.ts', 'read-key-file', path];
  const key = { kind: 'native-api', label: 'key', protocol: 'anthropic-messages', baseUrl: 'https://api.anthropic.com', apiKeyCommand: argv(alternate) } as const;
  const found = { ...key, apiKeyCommand: [...key.apiKeyCommand] };
  const stats = new Map([[root, [1n, 2n]], [alias, [1n, 2n]], [file, [1n, 2n ** 60n]],
    [alternate, [1n, 2n ** 60n]], [other, [2n, 2n ** 60n]]]);
  const stat = ((path: string, options: { bigint: boolean }) => {
    assert.equal(options.bigint, true);
    const id = stats.get(path);
    if (!id) throw missing();
    return { dev: id[0], ino: id[1], isFile: () => true } as BigIntStats;
  }) as typeof fs.statSync;
  const canonical = win32.join(root, win32.basename(alternate));
  stats.set(canonical, [1n, 2n ** 60n]);
  assert.deepEqual(windowsAccountFiles(root, found, [{ apiKeyCommand: argv(file) }], stat, stat, undefined, undefined, win32), {});
  assert.deepEqual(windowsAccountFiles(root, found, [{ apiKeyCommand: argv(other) }], stat, stat, undefined, undefined, win32), { key: canonical });
  stats.set(file, [1n, 2n ** 60n + 1n]);
  assert.deepEqual(windowsAccountFiles(root, found, [{ apiKeyCommand: argv(file) }], stat, stat, undefined, undefined, win32), { key: canonical });
});

test('Windows Codex cleanup retains a shared managed home until its last alias is removed', async () => {
  const { windowsAccountFiles } = await import('../src/setup/windows-account-files.ts');
  const root = 'C:\\中文 space #%()';
  const accounts = win32.join(root, 'accounts');
  const parent = win32.join(accounts, 'first');
  const codex = win32.join(parent, 'codex');
  const alias = 'c:\\中文 SPACE #%()\\ACCOUNTS\\FIRST\\CODEX';
  const local = 'C:\\user\\.codex';
  const dirs = new Map([[accounts, 1n], [parent, 2n], [codex, 3n], [alias, 3n], [local, 4n]]);
  const stat = ((path: string) => {
    const ino = dirs.get(path);
    if (!ino) throw missing();
    return { dev: 1n, ino, isDirectory: () => true } as BigIntStats;
  }) as typeof fs.statSync;
  const account = { kind: 'chatgpt', label: 'Codex', home: alias } as const;
  assert.deepEqual(windowsAccountFiles(root, account, [{ ...account, home: codex }], stat, stat, () => codex, local, win32), {});
  assert.deepEqual(windowsAccountFiles(root, account, [], stat, stat, () => codex, local, win32), { codexParent: parent });
  assert.deepEqual(windowsAccountFiles(root, { ...account, home: local }, [], stat, stat, () => local, local, win32), {});
});
