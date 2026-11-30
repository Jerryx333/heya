import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import type { execFileSync } from 'node:child_process';
import { localProgram, manualDaemon, heyaStateHome, protectStateDirectory } from '../src/platform/index.ts';
import { createWindowsProcesses, windowsProcess } from '../src/platform/processes.ts';
import { findWindowsExecutable } from '../src/platform/windows.ts';
import { isPrivateWindowsDacl, windowsFileProtection } from '../src/platform/windows-private.ts';
import { ensureRelayService } from '../src/relay/install.ts';

test('Windows taskkill uses the system executable and a validated positive PID', () => {
  const calls: unknown[][] = [];
  const run = ((...args: unknown[]) => calls.push(args)) as unknown as typeof execFileSync;
  const processes = createWindowsProcesses({ SystemRoot: 'C:\\Windows' }, run);
  processes.killTree(31, 'SIGTERM');
  assert.deepEqual(calls, [['C:\\Windows\\System32\\taskkill.exe', ['/T', '/F', '/PID', '31'],
    { windowsHide: true, stdio: 'ignore', timeout: 5000 }]]);
  assert.throws(() => processes.killTree(-31, 'SIGKILL'));
  assert.equal(calls.length, 1);
});

test('Windows searches PATH and PATHEXT, POSIX preserves the original path', () => {
  const env = { Path: 'relative;C:\\one;D:\\two', Pathext: '.COM;.EXE' };
  assert.equal(findWindowsExecutable('git', env, path => path === 'D:\\two\\git.EXE'), 'D:\\two\\git.EXE');
  assert.equal(findWindowsExecutable('git', env, () => false), undefined);
  assert.equal(localProgram('/usr/bin/git', 'git', false), '/usr/bin/git');
  assert.equal(heyaStateHome({ LOCALAPPDATA: 'C:\\Local' }, 'C:\\Home', true), 'C:\\Local\\Heya\\heya');
  assert.equal(heyaStateHome({ HEYA_HOME: 'D:\\custom', LOCALAPPDATA: 'C:\\Local' }, 'C:\\Home', true), 'D:\\custom');
});

test('Windows process queries keep missing identity unknown', () => {
  const env = { SystemRoot: 'C:\\Windows' };
  const output = (value: string) => (() => value) as unknown as typeof execFileSync;
  assert.deepEqual(windowsProcess(31, env, output('{"ProcessId":31,"ParentProcessId":12}')),
    { pid: 31, ppid: 12, command: null, created: null });
  assert.equal(windowsProcess(31, env, output('')), undefined);
  assert.equal(windowsProcess(31, env, output('{"ProcessId":2,"ParentProcessId":1}')), undefined);
});

test('Windows skips relay installation before reading or rendering the plist', () => {
  const messages: string[] = [];
  const unexpected = () => { throw new Error('意外调用 launchctl'); };
  assert.equal(ensureRelayService({ home: '', plist: '', windows: true, log: line => messages.push(line),
    launchd: { loaded: unexpected, bootstrap: unexpected, bootout: unexpected, kickstart: unexpected }, render: unexpected }), 'skipped');
  assert.deepEqual(messages, [manualDaemon]);
});

test('Windows protects the state directory through PrivateFiles and propagates failure', () => {
  const home = mkdtempSync(join(tmpdir(), 'sample-private-platform-'));
  try {
    const calls: unknown[][] = [];
    const path = join(home, 'agent');
    const files = { protect: (...args: unknown[]) => { calls.push(args); }, write: () => {} };
    protectStateDirectory(path, files, true);
    protectStateDirectory(path, files, false);
    assert.deepEqual(calls, [[path, 0o700]]);
    assert.throws(() => protectStateDirectory(path, { ...files, protect: () => { throw new Error('icacls'); } }, true), /icacls/);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('Windows icacls grants inheritable rights on directories and file-only rights on files', () => {
  const home = mkdtempSync(join(tmpdir(), 'heya-中文 空格 #%()-'));
  try {
    const calls: unknown[][] = [];
    const run = ((...args: unknown[]) => {
      calls.push(args);
      const [, command] = args as [string, string[]];
      if (command[1] === '/save') {
        writeFileSync(command[2]!, '\uFEFFsecret\r\nD:P(A;;FA;;;S-1-5-21-42)\r\n', 'utf16le');
      }
      return '"user","S-1-5-21-42"';
    }) as unknown as typeof execFileSync;
    const protect = windowsFileProtection({ SystemRoot: 'C:\\Windows' }, run);
    const file = join(home, 'secret');
    writeFileSync(file, '');
    protect(home, false);
    protect(file, true);
    assert.deepEqual(calls.slice(0, 5).map(([program, args]) => [program, args]), [
      ['C:\\Windows\\System32\\whoami.exe', ['/user', '/fo', 'csv', '/nh']],
      ['C:\\Windows\\System32\\icacls.exe', [home, '/setowner', '*S-1-5-21-42', '/L']],
      ['C:\\Windows\\System32\\icacls.exe', [home, '/inheritance:r', '/grant:r', '*S-1-5-21-42:(OI)(CI)F', '/remove:g', '*S-1-5-32-544', '/L']],
      ['C:\\Windows\\System32\\icacls.exe', [file, '/setowner', '*S-1-5-21-42', '/L']],
      ['C:\\Windows\\System32\\icacls.exe', [file, '/inheritance:r', '/grant:r', '*S-1-5-21-42:F', '/remove:g', '*S-1-5-32-544', '/L']],
    ]);
    const [program, args] = calls[5] as [string, string[]];
    assert.equal(program, 'C:\\Windows\\System32\\icacls.exe');
    assert.deepEqual(args.slice(0, 2), [file, '/save']);
    assert.equal(existsSync(dirname(args[2]!)), false);

    const cause = new Error('icacls /save failed');
    const failingRun = ((program: string, args: string[]) => {
      if (args[1] === '/save') {
        assert.equal(existsSync(dirname(args[2]!)), true);
        throw cause;
      }
      return run(program, args);
    }) as typeof execFileSync;
    assert.throws(() => windowsFileProtection({ SystemRoot: 'C:\\Windows' }, failingRun)(file, true),
      { message: '无法用 icacls 将 Windows 私有文件限制为当前用户', cause });
  } finally { rmSync(home, { recursive: true, force: true }); }
});

const sid = 'S-1-5-21-46659060-3908559462-1143582367-1001';
const own = '(A;;FA;;;' + sid + ')';
const system = '(A;OICI;FA;;;SY)';

test('Windows DACL accepts protected owner grants and rejects deny entries', () => {
  assert.equal(isPrivateWindowsDacl('D:PAI' + own + system + '(A;OICI;FA;;;' + sid + ')', sid, true), true);
  assert.equal(isPrivateWindowsDacl('D:P(D;;FA;;;WD)' + own, sid), false);
});

test('Windows DACL accepts the protected directory saved by icacls with a SACL tail', () => {
  const sid = 'S-1-5-21-123-456-789-1001';
  const dacl = `D:PAI(A;OICI;FA;;;SY)(A;OICI;FA;;;${sid})`;
  assert.equal(isPrivateWindowsDacl(dacl + 'S:PAINO_ACCESS_CONTROL', sid, true), true);
  assert.equal(isPrivateWindowsDacl(dacl + '(A;OICI;FA;;;WD)S:PAINO_ACCESS_CONTROL', sid, true), false);
});

test('Windows DACL rejects missing protection, foreign grants and missing owner grants', () => {
  assert.equal(isPrivateWindowsDacl('D:(A;;FA;;;SY)(A;;FA;;;BA)' + own, sid), false);
  assert.equal(isPrivateWindowsDacl('D:P' + own + '(A;;FA;;;S-1-5-21-42)', sid), false);
  assert.equal(isPrivateWindowsDacl('D:P' + system, sid), false);
  assert.equal(isPrivateWindowsDacl('D:P' + own + '(XA;;FA;;;WD;(condition))', sid), false);
  assert.equal(isPrivateWindowsDacl('D:P' + own + '(A;;FA;;;BA)', sid), false);
  assert.equal(isPrivateWindowsDacl('D:P' + own + '(A;;FA;;;S-1-5-32-544)', sid), false);
  assert.equal(isPrivateWindowsDacl('D:P' + own + '(A;;FA;;;S-1-5-18)', sid), true);
  assert.equal(isPrivateWindowsDacl('D:P' + own + 'garbage', sid), false);
});
