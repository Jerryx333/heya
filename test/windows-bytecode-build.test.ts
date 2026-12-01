import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { compileCachedBundles } from '../scripts/engine-bytecode.ts';
import { engineHash, fileHash, smokeChecks } from '../scripts/windows-bytecode-receipt.ts';

function scratch(t: TestContext): string {
  const root = mkdtempSync(join(tmpdir(), 'heya-windows-build-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

test('Windows bytecode is reproducible across different compile directories', async t => {
  const root = scratch(t);
  const bundle = 'function add(x) { return x + 1; } console.log(add(1));';
  for (const name of ['first', 'second']) {
    const cwd = join(root, name);
    mkdirSync(cwd);
    writeFileSync(join(cwd, 'cli.cjs'), bundle);
    compileCachedBundles(process.execPath, ['src/cli.ts'], cwd, '.cjs', '.', {
      cwd, nodeArgs: ['--random-seed=42'],
    });
  }
  const cache = readFileSync(join(root, 'first', 'cli.jsc'));
  assert.deepEqual(cache, readFileSync(join(root, 'second', 'cli.jsc')));
  assert.ok(!cache.includes(Buffer.from(root)));
  const result = spawnSync(process.execPath, ['-e',
    'require(process.argv[1])("cli")', join(root, 'first', 'load.cjs')], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), '2');
});

const shellStubs = `
git() {
  case "$*" in
    *--show-toplevel*) echo "$BUILD_FIXTURE";;
    *rev-parse*) echo aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa;;
    *cat-file*) return 0;;
    *show*) echo 2026-11-26T00:00:00Z;;
    *) return 99;;
  esac
}
go() {
  if [[ "$1" == run ]]; then
    touch "\${@: -3:1}/release.json"
    echo release-id
    return
  fi
  while [[ "$1" != -o ]]; do shift; done
  touch "$2"
}
env() {
  while [[ "$1" == *=* ]]; do shift; done
  "$@"
}
makensis() { touch HeyaSetup.exe; }
node() {
  if [[ "$1" == -e && "\${3:-}" == 编译与冒烟 && "$BUILD_CASE" == timeout ]]; then
    command node "$1" "$2" "$3" 0.5 "\${@:5}"
  else
    command node "$@"
  fi
}
`;

const sshStub = `
const { appendFileSync, readFileSync, statSync, writeFileSync } = require('node:fs');
const { createHash } = require('node:crypto');
const { join } = require('node:path');
const root = process.env.BUILD_FIXTURE;
const scenario = process.env.BUILD_CASE;
const invocation = process.argv.at(-1);
if (!invocation.includes('-OutputFormat Text -EncodedCommand ')) process.exit(99);
const command = Buffer.from(invocation.split(' ').at(-1), 'base64').toString('utf16le');
const log = line => appendFileSync(join(root, 'events'), line + '\\n');
if (command.includes('GetTempPath')) {
  console.log('C:/Temp');
} else if (command.includes('New-Item')) {
  if (!command.includes('AddHours(-1)')) process.exit(99);
  log('sweep');
} else if (command.includes('WaitForExit(900000)')) {
  if (!command.includes('taskkill.exe') || !command.includes('finally')) process.exit(99);
  if (!command.includes('-OutputFormat Text -ExecutionPolicy Bypass -File build.ps1')) process.exit(99);
  log('build');
  if (scenario === 'timeout') {
    setTimeout(() => process.exit(99), 20000);
  } else {
    if (['exit-handle', 'exit-unavailable', 'exit-nonzero'].includes(scenario)) {
      // Model the PowerShell 5.1 process object that loses ExitCode unless Handle was cached.
      const start = command.indexOf('-NoNewWindow -PassThru');
      const cache = command.indexOf('$null = $job.Handle');
      const wait = command.indexOf('$job.WaitForExit(900000)');
      const exitCode = start >= 0 && start < cache && cache < wait && scenario !== 'exit-unavailable'
        ? (scenario === 'exit-nonzero' ? 7 : 0)
        : null;
      if (exitCode === null) {
        const missing = "if ($null -eq $exitCode) { throw 'Windows bytecode build exit code unavailable' }";
        console.error(command.includes(missing) ? 'Windows bytecode build exit code unavailable' : 'Windows bytecode build exited: ');
        process.exit(1);
      }
      if (exitCode !== 0 && command.includes('if ($exitCode -ne 0)')) {
        console.error('Windows bytecode build exited: ' + exitCode);
        process.exit(1);
      }
    }
    const receipt = JSON.parse(readFileSync(join(root, 'receipt-template.json')));
    receipt.inputSha256 = createHash('sha256').update(readFileSync(join(root, 'input.tar'))).digest('hex');
    if (scenario === 'input') receipt.inputSha256 = '0'.repeat(64);
    if (scenario === 'smoke') receipt.smoke.pop();
    if (scenario === 'engine') receipt.engineSha256 = '0'.repeat(64);
    if (scenario === 'archive') receipt.archiveSha256 = '0'.repeat(64);
    writeFileSync(join(root, 'receipt.json'), JSON.stringify(receipt));
  }
} else if (command.includes('engine.tar') && command.includes('.Length')) {
  console.log(statSync(join(root, 'engine.tar')).size);
} else if (command.includes('Remove-Item')) {
  log('cleanup');
  if (scenario === 'cleanup-disconnected') process.exit(255);
} else {
  process.exit(99);
}
`;

const scpStub = `
const { copyFileSync } = require('node:fs');
const { join } = require('node:path');
const root = process.env.BUILD_FIXTURE;
const [src, dest] = process.argv.slice(-2);
if (dest.endsWith('input.tar')) copyFileSync(src, join(root, 'input.tar'));
else if (src.endsWith('receipt.json')) copyFileSync(join(root, 'receipt.json'), dest);
else if (src.endsWith('engine.tar')) {
  if (['disconnect', 'cleanup-disconnected'].includes(process.env.BUILD_CASE)) {
    console.error('Connection closed');
    process.exit(255);
  }
  copyFileSync(join(root, 'engine.tar'), dest);
} else process.exit(99);
`;

async function build(t: TestContext, scenario: string, retry = false) {
  const root = scratch(t);
  for (const dir of ['apps/desktop/scripts', 'apps/desktop/resources', 'node_modules', 'scripts', 'bin', 'engine']) {
    mkdirSync(join(root, dir), { recursive: true });
  }
  for (const path of ['apps/desktop/scripts/build-dist-windows.sh', 'scripts/windows-bytecode-probe.ts',
    'scripts/windows-bytecode-receipt.ts', 'scripts/engine-bytecode.ts', 'scripts/engine-entries.ts']) {
    copyFileSync(new URL(`../${path}`, import.meta.url), join(root, path));
  }
  writeFileSync(join(root, 'apps/desktop/scripts/installer-windows.nsi'), '');
  writeFileSync(join(root, 'apps/desktop/resources/Heya.ico'), '');
  writeFileSync(join(root, 'apps/desktop/mygo.json'), '{"version":"1.2.3"}');
  writeFileSync(join(root, 'apps/desktop/main.go'), 'const appVersion = "1.2.3"\n');
  writeFileSync(join(root, 'scripts/engine.ts'), `
    import { mkdirSync, writeFileSync } from 'node:fs';
    const out = process.argv[3];
    mkdirSync(out);
    writeFileSync(out + '/engine.json', '{"bytecode":false}');
  `);
  writeFileSync(join(root, 'engine/engine.json'), '{"bytecode":true}');
  const tar = spawnSync('tar', ['-cf', 'engine.tar', 'engine'], { cwd: root, encoding: 'utf8' });
  assert.equal(tar.status, 0, tar.stderr);
  writeFileSync(join(root, 'receipt-template.json'), JSON.stringify({
    engineSha256: await engineHash(join(root, 'engine')),
    archiveSha256: await fileHash(join(root, 'engine.tar')),
    smoke: smokeChecks,
  }));
  for (const [name, body] of [['ssh', sshStub], ['scp', scpStub]]) {
    writeFileSync(join(root, 'bin', name), `#!${process.execPath}\n${body}`, { mode: 0o755 });
  }
  const shellEnv = join(root, 'shell-env');
  writeFileSync(shellEnv, shellStubs);
  const payload = join(root, 'payload');
  if (scenario === 'nonempty' || scenario === 'success') mkdirSync(payload);
  if (scenario === 'nonempty') writeFileSync(join(payload, '.old'), 'old');
  const dist = join(root, 'dist');
  const script = join(root, 'apps/desktop/scripts/build-dist-windows.sh');
  // Exercise CLI entry detection when the source path contains a symlink.
  const repoAlias = join(root, 'repo-alias');
  symlinkSync(root, repoAlias, 'dir');
  const run = (scenario: string) => spawnSync('/bin/bash', [script], {
    cwd: dirname(script), encoding: 'utf8', timeout: 12_000, env: {
      ...process.env, PATH: join(root, 'bin') + ':' + process.env.PATH,
      BUILD_FIXTURE: repoAlias, BUILD_CASE: scenario, BASH_ENV: shellEnv,
      HEYA_WINDOWS_TEST_PACKAGE: '1', HEYA_WINDOWS_BYTECODE_HOST: 'fixture', HEYA_CLOUD_NODES: '',
      HEYA_WINDOWS_UPDATE_PUBLIC_KEY_FILE: '/dev/null', HEYA_WINDOWS_UPDATE_BASE: '',
      HEYA_ENGINE_CACHE: join(root, 'cache'),
      HEYA_WINDOWS_TEST_LABEL: '', HEYA_WINDOWS_PAYLOAD_OUT: payload, HEYA_WINDOWS_DIST_OUT: dist,
    },
  });
  const result = run(scenario);
  assert.ifError(result.error);
  if (retry) {
    assert.equal(result.status, 255, result.stderr);
    assert.match(result.stderr, /Windows 构建临时目录清理失败/);
    const resumed = run('success');
    assert.ifError(resumed.error);
    assert.equal(resumed.status, 0, resumed.stderr);
  }
  return { result, payload, dist, events: existsSync(join(root, 'events')) ? readFileSync(join(root, 'events'), 'utf8') : '' };
}

for (const [scenario, diagnostic, status] of [
  ['timeout', /Windows 编译与冒烟超时/, 124],
  ['exit-unavailable', /Windows bytecode build exit code unavailable/, 1],
  ['exit-nonzero', /Windows bytecode build exited: 7/, 1],
  ['disconnect', /Connection closed[\s\S]*字节码归档下载失败（255）/, 255],
  ['input', /Windows 回执输入归档 SHA-256 不匹配/, 1],
  ['smoke', /Windows 回执冒烟未全部通过/, 1],
  ['archive', /Windows 字节码归档 SHA-256 不匹配/, 1],
  ['engine', /Windows 字节码目录 SHA-256 不匹配/, 1],
] as const) {
  test(`Windows bytecode SSH fixture rejects ${scenario} and cleans the remote workspace`, async t => {
    if (process.platform === 'win32') return t.skip('构建脚本使用 /bin/bash');
    const { result, events, payload, dist } = await build(t, scenario);
    assert.equal(result.status, status, result.stderr);
    assert.match(result.stderr, diagnostic);
    assert.equal(events, 'sweep\nbuild\ncleanup\n');
    assert.ok(!existsSync(payload) && !existsSync(dist));
    t.diagnostic(result.stderr.split('\n').filter(line => line.startsWith('Error:') || line.startsWith('Windows ') ||
      line === 'Connection closed').join(' / '));
  });
}

test('Windows bytecode SSH fixture exports a verified engine to an empty payload directory', async t => {
  if (process.platform === 'win32') return t.skip('构建脚本使用 /bin/bash');
  const { result, events, payload, dist } = await build(t, 'success');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(events, 'sweep\nbuild\ncleanup\n');
  assert.equal(readFileSync(join(payload, 'engine/engine.json'), 'utf8'), '{"bytecode":true}');
  assert.equal(readFileSync(join(payload, 'engine/cloud-nodes.txt'), 'utf8').trim(),
    'cn=https://heya.hiyinni.cn,intl=https://relay.hiyinni.com');
  assert.ok(existsSync(join(dist, 'HeyaSetup-release-id-win-x64.exe')));
});

test('Windows bytecode SSH fixture recovers an otherwise empty ExitCode by caching the process handle', async t => {
  if (process.platform === 'win32') return t.skip('构建脚本使用 /bin/bash');
  const { result, dist } = await build(t, 'exit-handle');
  assert.equal(result.status, 0, result.stderr);
  assert.ok(existsSync(join(dist, 'HeyaSetup-release-id-win-x64.exe')));
});

test('Windows bytecode SSH fixture retries abandoned cleanup on the next build', async t => {
  if (process.platform === 'win32') return t.skip('构建脚本使用 /bin/bash');
  const { events, dist } = await build(t, 'cleanup-disconnected', true);
  assert.equal(events, 'sweep\nbuild\ncleanup\ncleanup\nsweep\nbuild\ncleanup\n');
  assert.ok(existsSync(join(dist, 'HeyaSetup-release-id-win-x64.exe')));
});

test('Windows build rejects a nonempty payload export directory before SSH', async t => {
  if (process.platform === 'win32') return t.skip('构建脚本使用 /bin/bash');
  const { result, events, payload, dist } = await build(t, 'nonempty');
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /HEYA_WINDOWS_PAYLOAD_OUT 必须是新目录或空目录/);
  assert.equal(events, '');
  assert.equal(readFileSync(join(payload, '.old'), 'utf8'), 'old');
  assert.ok(!existsSync(dist));
});
