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
  assert.ok(template.includes('StrCpy $LogPath "$TEMP\\Heya-uninstall.log"'));
});

test('Windows uninstall logs the explicit choice and keeps the executables on Host failure', () => {
  const page = template.indexOf('UninstPage custom un.DataPage un.DataPageLeave');
  assert.ok(page > 0 && page < template.indexOf('MUI_UNPAGE_INSTFILES'));
  const leave = template.match(/Function un\.DataPageLeave\n([\s\S]*?)\nFunctionEnd/)?.[1] ?? '';
  assert.deepEqual([...leave.matchAll(/StrCpy \$DeleteDataFlag "([^"]+)"/g)].map(match => match[1]),
    ['keep-data', 'delete-data']);
  const uninstall = template.slice(template.indexOf('Section "Uninstall"'));
  assert.match(template, /Function \$\{PREFIX\}\.onInit[\s\S]*?!if "\$\{PREFIX\}" == "un"\s+StrCpy \$DeleteDataFlag "keep-data"/);
  assert.match(uninstall, /data selection=\$DeleteDataFlag[\s\S]*?setup-remove \$DeleteDataFlag --installer-log=uninstall/);
  assert.match(uninstall, /\$HostStatus == 23[\s\S]*?IfSilent failed[\s\S]*?IDRETRY remove\s+StrCpy \$LogLine "CANCEL uninstall \(desktop running\)"\s+Call un\.WriteLog\s+SetErrorLevel 1\s+Abort\s+\$\{EndIf\}/);
  assert.match(uninstall, /\$HostStatus == 24[\s\S]*?\$HostOutput != ""[\s\S]*?\$\(RemoveBlocked\)/);
  assert.match(template, /LangString RemoveBlocked .*\$HostOutput/);
  for (const exe of ['HeyaHost.exe', 'Uninstall.exe']) {
    const deletion = uninstall.indexOf('Delete "$INSTDIR\\' + exe + '"');
    assert.ok(deletion > uninstall.indexOf('StrCmp $HostStatus 0 0 failed'));
    assert.ok(deletion < uninstall.indexOf('DeleteRegKey HKCU'));
  }
  assert.match(uninstall, /RMDir "\$INSTDIR"\s+\$\{If\} \$\{Errors\}\s+StrCpy \$LogLine "WARN \$Step \(directory remains\)"/);
  const skip = uninstall.match(/\$\{If\} \$0 == -1\s+\$\{AndIf\} \$1 == 2([\s\S]*?)\$\{EndIf\}/)?.[1] ?? '';
  for (const name of ['versions', 'active.json']) {
    assert.ok(skip.includes('GetFileAttributesW(w "$INSTDIR\\' + name + '") i .r0 ?e' + "'" + '\n' +
      '    Pop $1\n    StrCmp $0 -1 0 failed\n    StrCmp $1 2 0 failed'));
  }
  assert.match(skip, /Goto cleanup/);
  assert.match(uninstall, /StrCmp \$HostStatus 0 0 failed[\s\S]*?\ncleanup:/);
  assert.match(uninstall, /--- Uninstall: \$INSTDIR \$2-\$1-\$0 \$4:\$5:\$6 ---/);
});

test('Windows installer logging uses numeric comparisons for attributes', () => {
  const log = template.match(/Function \$\{PREFIX\}WriteLog\n([\s\S]*?)\nFunctionEnd/)?.[1] ?? '';
  assert.match(log, /IntOp \$0 \$0 & 0x410\n\s+IntCmp \$0 0x10 /);
  assert.match(log, /IntOp \$0 \$0 & 0x410\n\s+IntCmp \$0 0 /);
  assert.doesNotMatch(log, /StrCmp \$0 (?:0x[\da-f]+|0)\b/i);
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
  // Same locale as build-dist-windows.sh: makensis 3.13 aborts (std::bad_alloc) under the C locale, which is
  // what launchd jobs like the deploy gate run with (#1429).
  assert.match(readFileSync(new URL('../apps/desktop/scripts/build-dist-windows.sh', import.meta.url), 'utf8'),
    /\n\s*LC_ALL=en_US\.UTF-8 makensis -INPUTCHARSET UTF8 /);
  const result = spawnSync('makensis', ['-INPUTCHARSET', 'UTF8', '-DRELEASE_ID=' + release,
    '-DVERSION=1.2.3', 'installer-windows.nsi'], { cwd: dir, encoding: 'utf8', timeout: 20_000,
    env: { ...process.env, LANG: undefined, LC_CTYPE: undefined, LC_ALL: 'en_US.UTF-8' } });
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
