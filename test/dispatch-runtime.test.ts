// What dispatch needs on a friend's Mac: aiw from the engine, a Python
// downloaded, checked and unpacked into $HEYA_HOME/runtime. Offline: a fake Python, a fake aiw.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { aiwArgv, bundledAiw, dispatchEnv, dispatchPaths, dispatchReady, DispatchInstallError, installDispatch, PYTHON, sessionDispatchEnv, writeAiwCommand } from '../src/seats/runtime.ts';

test('显式会话配置与守卫一致，未配置时不偷读默认表', () => {
  assert.deepEqual(sessionDispatchEnv({ aiwConfig: '/virtual/selected.json' }, '/virtual', '/virtual'), { AIW_CONFIG: '/virtual/selected.json' });
  assert.deepEqual(sessionDispatchEnv({}, '/virtual', '/virtual'), {});
});

function setup(t: TestContext, aiwExit = 0) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'heya-runtime-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const heyaHome = join(root, 'heya-home'), repoRoot = join(root, 'engine', 'heya');
  mkdirSync(repoRoot, { recursive: true });
  // The engine's aiw: it runs its Python, as aiw's version check does.
  mkdirSync(join(root, 'engine', 'aiw', 'bin'), { recursive: true });
  writeFileSync(join(root, 'engine', 'engine.json'), '{}\n');
  const aiw = join(root, 'engine', 'aiw', 'bin', 'aiw');
  writeFileSync(aiw, `#!/bin/sh\n[ "\${HEYA_AGENT_TOKEN:-}" != "fake-inherited-token" ] || exit 99\n"$AIW_PYTHON" || exit 1\necho "$AIW_PYTHON|$AIW_STATE|$AIW_CONFIG|$PYTHONDONTWRITEBYTECODE"\nexit ${aiwExit}\n`);
  chmodSync(aiw, 0o755);
  // A Python package as the download directory has it: python/bin/python3.
  const src = join(root, 'pkg');
  mkdirSync(join(src, 'python', 'bin'), { recursive: true });
  writeFileSync(join(src, 'python', 'bin', 'python3'), '#!/bin/sh\nexit 0\n');
  chmodSync(join(src, 'python', 'bin', 'python3'), 0o755);
  const tarball = execFileSync('tar', ['-czf', '-', '-C', src, 'python']);
  const python = { file: 'python test+1.tar.gz', sha256: createHash('sha256').update(tarball).digest('hex'), bytes: tarball.length };
  const asked: string[] = [];
  const serve = (body: Buffer, status = 200): typeof fetch => (async (url: string | URL | Request) => { asked.push(String(url)); return new Response(new Uint8Array(body), { status }); }) as typeof fetch;
  return { heyaHome, repoRoot, tarball, python, asked, serve, url: 'https://dl.example/runtime' };
}

test('Windows: Heya\'s own python.exe and the engine\'s aiw.cmd; an installed Mac runtime does not count', async t => {
  const s = setup(t);
  const deps = { heyaHome: s.heyaHome, repoRoot: s.repoRoot, fetch: s.serve(s.tarball), url: s.url, python: s.python };
  // The engine has no aiw.cmd yet: nothing is downloaded.
  await assert.rejects(installDispatch(deps, true), { code: 'no-aiw' });
  assert.deepEqual(s.asked, []);
  await installDispatch(deps, false);
  assert.equal(dispatchReady(s.heyaHome, s.repoRoot, false), true);
  assert.equal(dispatchReady(s.heyaHome, s.repoRoot, true), false);
  const engine = join(s.repoRoot, '..');
  writeFileSync(join(engine, 'aiw', 'bin', 'aiw.cmd'), '@echo off\r\n');
  writeFileSync(join(engine, 'aiw', 'aiw_windows.py'), '');
  assert.equal(dispatchReady(s.heyaHome, s.repoRoot, true), false);
  const paths = dispatchPaths(s.heyaHome, true);
  assert.equal(paths.python, join(s.heyaHome, 'runtime', `python-${PYTHON.version}`, 'python.exe'));
  writeFileSync(paths.python, '');
  assert.equal(dispatchReady(s.heyaHome, s.repoRoot, true), true);
  assert.deepEqual(aiwArgv(join(engine, 'aiw', 'bin', 'aiw.cmd'), paths.python, ['status'], true),
    [paths.python, ['-X', 'utf8', join(engine, 'aiw', 'aiw_windows.py'), 'status']]);
  writeAiwCommand(s.heyaHome, s.repoRoot, true);
  const cmd = readFileSync(join(paths.bin, 'aiw.cmd'), 'utf8'), sh = readFileSync(join(paths.bin, 'aiw'), 'utf8');
  assert.match(cmd, /^@echo off\r\n/);
  // Paths start from what cmd expands itself, so the file stays ASCII whatever the user's name.
  const python = '%~dp0..' + paths.python.slice(join(s.heyaHome, 'runtime').length);
  assert.ok(cmd.includes(`set "AIW_PYTHON=${python}"\r\n`));
  assert.ok(cmd.includes('set "AIW_STATE=%~dp0..' + paths.state.slice(join(s.heyaHome, 'runtime').length) + '"\r\n'));
  assert.ok(cmd.includes('set "PYTHONUTF8=1"\r\nset "HEYA_AGENT_TOKEN="\r\n'));
  assert.ok(cmd.includes(`"${python}" -X utf8 "${join(engine, 'aiw', 'aiw_windows.py')}" %*\r\nexit /b %ERRORLEVEL%`));
  assert.doesNotMatch(cmd, /chcp/);
  assert.match(sh, /^#!\/bin\/sh\n/);
  assert.ok(sh.includes('\nunset HEYA_AGENT_TOKEN\nexec '));
  assert.ok(sh.includes(` -X utf8 '${join(engine, 'aiw', 'aiw_windows.py')}' "$@"\n`));
  // An engine path with other characters and no folder cmd knows: UTF-8 for this file, the code page put back.
  const odd = join(s.heyaHome, '..', '引擎');
  mkdirSync(join(odd, 'aiw', 'bin'), { recursive: true });
  writeFileSync(join(odd, 'engine.json'), '{}\n');
  writeFileSync(join(odd, 'aiw', 'bin', 'aiw.cmd'), '');
  mkdirSync(join(odd, 'heya'));
  writeAiwCommand(s.heyaHome, join(odd, 'heya'), true);
  const utf8 = readFileSync(join(paths.bin, 'aiw.cmd'), 'utf8');
  assert.match(utf8, /\r\nchcp 65001 >nul\r\n/);
  assert.ok(utf8.includes(`"${join(odd, 'aiw', 'aiw_windows.py')}" %*\r\nset "HEYA_RC=%ERRORLEVEL%"\r\nchcp %HEYA_CP% >nul\r\nexit /b %HEYA_RC%\r\n`));
});

test('installs the checked Python; aiw then runs on it, from the engine, with heya\'s own state', async t => {
  const s = setup(t);
  assert.equal(dispatchReady(s.heyaHome, s.repoRoot), false);
  assert.deepEqual(dispatchEnv(s.heyaHome, s.repoRoot), {});
  const seen: number[] = [];
  await installDispatch({ heyaHome: s.heyaHome, repoRoot: s.repoRoot, fetch: s.serve(s.tarball), url: s.url, python: s.python, progress: done => seen.push(done) });
  assert.deepEqual(s.asked, ['https://dl.example/runtime/python%20test%2B1.tar.gz']);
  assert.equal(seen.at(-1), s.tarball.length);
  assert.equal(dispatchReady(s.heyaHome, s.repoRoot), true);
  const paths = dispatchPaths(s.heyaHome);
  const vars = { AIW_PYTHON: paths.python, AIW_STATE: paths.state, AIW_CONFIG: paths.aiwConfig, PYTHONDONTWRITEBYTECODE: '1' };
  assert.deepEqual(dispatchEnv(s.heyaHome, s.repoRoot, '/usr/bin:/bin'), { ...vars, PATH: `${paths.bin}:/usr/bin:/bin` });
  // runtime/bin/aiw runs the engine's aiw with them, from any shell.
  const out = execFileSync(join(paths.bin, 'aiw'), [], { env: { PATH: '/usr/bin:/bin', HEYA_AGENT_TOKEN: 'fake-inherited-token' } }).toString();
  assert.equal(out, `${paths.python}|${paths.state}|${paths.aiwConfig}|1\n`);
  assert.equal(readFileSync(paths.marker, 'utf8'), `{"python":"${PYTHON.version}"}\n`);
  assert.deepEqual(readdirSync(paths.runtime).filter(name => name.startsWith('.')), [], 'nothing half-made is left');
});

test('a download that does not check out, does not come, or does not run leaves nothing; trying again works', async t => {
  const s = setup(t);
  const install = (fetcher: typeof fetch) => installDispatch({ heyaHome: s.heyaHome, repoRoot: s.repoRoot, fetch: fetcher, url: s.url, python: s.python });
  const bad = Buffer.from(s.tarball); bad[bad.length - 1]! ^= 1;
  await assert.rejects(install(s.serve(bad)), (error: DispatchInstallError) => error.code === 'checksum');
  await assert.rejects(install((async () => { throw new TypeError('fetch failed'); }) as typeof fetch), (error: DispatchInstallError) => error.code === 'offline');
  await assert.rejects(install(s.serve(s.tarball, 404)), (error: DispatchInstallError) => error.code === 'offline');
  const paths = dispatchPaths(s.heyaHome);
  assert.equal(existsSync(paths.marker), false);
  assert.deepEqual(readdirSync(paths.runtime), []);
  assert.equal(dispatchReady(s.heyaHome, s.repoRoot), false);
  await install(s.serve(s.tarball));
  assert.equal(dispatchReady(s.heyaHome, s.repoRoot), true);
});

test('an aiw that is not in an engine (the owner\'s checkout beside heya) is not the engine\'s', t => {
  const s = setup(t);
  rmSync(join(s.repoRoot, '..', 'engine.json'));
  assert.equal(bundledAiw(s.repoRoot), undefined);
});

test('a Python aiw cannot start on is not installed; without the engine\'s aiw nothing is downloaded', async t => {
  const s = setup(t, 3);
  await assert.rejects(installDispatch({ heyaHome: s.heyaHome, repoRoot: s.repoRoot, fetch: s.serve(s.tarball), url: s.url, python: s.python }),
    (error: DispatchInstallError) => error.code === 'broken');
  assert.deepEqual(readdirSync(dispatchPaths(s.heyaHome).runtime), []);
  rmSync(join(s.repoRoot, '..', 'aiw'), { recursive: true });
  s.asked.length = 0;
  await assert.rejects(installDispatch({ heyaHome: s.heyaHome, repoRoot: s.repoRoot, fetch: s.serve(s.tarball), url: s.url, python: s.python }),
    (error: DispatchInstallError) => error.code === 'no-aiw');
  assert.deepEqual(s.asked, []);
});

test('the aiw command not written: not installed, and trying again works (codex-sol #490)', async t => {
  const s = setup(t);
  const paths = dispatchPaths(s.heyaHome);
  mkdirSync(paths.runtime, { recursive: true });
  writeFileSync(paths.bin, 'in the way');
  const install = () => installDispatch({ heyaHome: s.heyaHome, repoRoot: s.repoRoot, fetch: s.serve(s.tarball), url: s.url, python: s.python });
  await assert.rejects(install(), (error: DispatchInstallError) => error.code === 'broken');
  assert.equal(existsSync(paths.marker), false);
  assert.equal(dispatchReady(s.heyaHome, s.repoRoot), false);
  rmSync(paths.bin);
  await install();
  assert.equal(dispatchReady(s.heyaHome, s.repoRoot), true);
});
