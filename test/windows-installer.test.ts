import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

const template = readFileSync(new URL('../apps/desktop/scripts/installer-windows.nsi', import.meta.url), 'utf8');
const release = 'v1.2.3-' + 'a'.repeat(40);

test('Windows installer uses the per-user Host, HKCU and opt-in data cleanup', () => {
  assert.match(template, /^Unicode true\nRequestExecutionLevel user$/m);
  assert.ok(template.includes('StrCpy $INSTDIR "$LOCALAPPDATA\\Heya"'));
  assert.match(template, /WriteRegStr HKCU .* "DisplayVersion" "\$\{VERSION\}"/);
  const shortcuts = [...template.matchAll(/^\s*CreateShortCut "(\$\w+\\Heya\.lnk)" "\$INSTDIR\\HeyaHost\.exe" "desktop" "\$INSTDIR\\HeyaHost\.exe" 0$/gm)];
  assert.deepEqual(shortcuts.map(match => match[1]).sort(), ['$DESKTOP\\Heya.lnk', '$SMPROGRAMS\\Heya.lnk']);
  const activate = template.indexOf(' setup-activate ');
  const install = template.indexOf('" install-service --installer-log=install');
  const startDesktop = template.indexOf(' desktop autostart-deferred');
  assert.ok(activate > 0 && activate < install && install < startDesktop);
  assert.ok(template.includes('setup-remove $DeleteDataFlag'));
  assert.match(template, /\$\{If\} \$0 == \$\{BST_CHECKED\}\n\s+StrCpy \$DeleteDataFlag "delete-data"/);
  assert.doesNotMatch(template, /HKLM|RequestExecutionLevel admin|RMDir \/r "\$INSTDIR"/);
});

test('Windows installer leaves the extracted directory before the Host activates it', () => {
  const extraction = template.indexOf('File /r "payload/*"');
  const activation = template.indexOf(' setup-activate ');
  assert.ok(extraction > 0 && activation > extraction);
  assert.ok(template.slice(extraction, activation).includes('SetOutPath "$PLUGINSDIR"'));
  assert.match(template, /nsExec::ExecToStack/);
  assert.ok(template.includes('StrCpy $LogPath "$INSTDIR\\install.log"'));
  assert.ok(template.includes('StrCpy $LogPath "$INSTDIR\\uninstall.log"'));
});

test('Windows installer template renders a Unicode PE with makensis', t => {
  const compiler = spawnSync('makensis', ['-VERSION'], { encoding: 'utf8' });
  if ((compiler.error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT') {
    t.skip('makensis unavailable');
    return;
  }
  assert.equal(compiler.status, 0, compiler.stderr);
  const dir = mkdtempSync(join(tmpdir(), 'heya-nsis-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, 'payload', 'engine', 'heya', 'bin'), { recursive: true });
  for (const path of ['HeyaHost.exe', 'payload/Heya.exe', 'payload/release.json',
    'payload/engine/node.exe', 'payload/engine/heya/bin/heya-bootstrap.mjs']) {
    writeFileSync(join(dir, path), path);
  }
  writeFileSync(join(dir, 'installer-windows.nsi'), template);
  copyFileSync(new URL('../apps/desktop/resources/Heya.ico', import.meta.url), join(dir, 'Heya.ico'));
  const result = spawnSync('makensis', ['-INPUTCHARSET', 'UTF8', '-DRELEASE_ID=' + release,
    '-DVERSION=1.2.3', 'installer-windows.nsi'], { cwd: dir, encoding: 'utf8', timeout: 20_000 });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /x86-unicode/);
  assert.equal(readFileSync(join(dir, 'HeyaSetup.exe')).subarray(0, 2).toString('ascii'), 'MZ');
});

test('Windows release build requires a public update key', t => {
  if (process.platform === 'win32') return t.skip('构建脚本使用 /bin/bash');
  const directory = mkdtempSync(join(tmpdir(), 'heya-missing-public-key-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const result = spawnSync('/bin/bash', ['apps/desktop/scripts/build-dist-windows.sh'], {
    env: { ...process.env, HEYA_WINDOWS_TEST_PACKAGE: '0', HEYA_WINDOWS_BYTECODE_HOST: 'test-host', HEYA_WINDOWS_UPDATE_PUBLIC_KEY_FILE: join(directory, 'missing.pub') },
    encoding: 'utf8',
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Windows 发布构建缺少更新公钥/);
});

test('Windows release build requires a bytecode host', t => {
  if (process.platform === 'win32') return t.skip('构建脚本使用 /bin/bash');
  const result = spawnSync('/bin/bash', ['apps/desktop/scripts/build-dist-windows.sh'], {
    env: { ...process.env, HEYA_WINDOWS_TEST_PACKAGE: '0', HEYA_WINDOWS_BYTECODE_HOST: '' },
    encoding: 'utf8',
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Windows 发布构建必须设置 HEYA_WINDOWS_BYTECODE_HOST/);
});
