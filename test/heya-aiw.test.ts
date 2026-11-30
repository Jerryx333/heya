import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SEATS = 'codex:1200:rw,codex-sol:900,workbuddy:600,workbuddy-cn:600,qoder:600,opencode:600,doubao:600,qianwen:600';

const wrapper = fileURLToPath(new URL('../bin/heya-aiw', import.meta.url));
const fakeSecret = 'fake-heya-aiw-secret-875';

function fixture() {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'heya-aiw-')));
  const workdir = join(home, 'code', 'project with spaces');
  const temp = join(home, 'tmp');
  const record = join(home, 'record.json');
  const aiw = join(home, '.local', 'bin', 'aiw');
  mkdirSync(workdir, { recursive: true });
  mkdirSync(temp);
  mkdirSync(dirname(aiw), { recursive: true });
  // Invoke Node explicitly so the fake remains independent of shebang path quoting.
  const recorder = join(home, 'recorder.cjs');
  writeFileSync(recorder, `
    const fs = require('node:fs');
    const args = process.argv.slice(2);
    fs.writeFileSync(process.env.AIW_RECORD, JSON.stringify({
      hasAgentToken: Object.hasOwn(process.env, "HEYA_AGENT_TOKEN"), args, prompt: fs.readFileSync(args[3], 'utf8'),
      mode: fs.statSync(args[3]).mode & 0o777,
      directoryMode: fs.statSync(require('node:path').dirname(args[3])).mode & 0o777,
    }));
    process.stdout.write('aiw stdout\\n');
    process.stderr.write('aiw stderr\\n');
    process.exit(Number(process.env.AIW_EXIT));
  `);
  const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";
  writeFileSync(aiw, `#!/bin/bash\nexec ${quote(process.execPath)} ${quote(recorder)} "$@"\n`, { mode: 0o755 });
  const run = (args: string[], exitCode = 0, useDefault = false, seats = SEATS) => {
    const result = spawnSync(wrapper, args, {
      encoding: 'utf8', cwd: home,
      env: {
        PATH: process.env.PATH, HOME: home, HEYA_HOME: join(home, '.heya'),
        TMPDIR: temp, LANG: 'C', AIW_RECORD: record, AIW_EXIT: String(exitCode),
        HEYA_TEST_KEY: fakeSecret, HEYA_AGENT_TOKEN: fakeSecret, ...(useDefault ? {} : { HEYA_AIW_BIN: aiw }),
        // As the owner's config passes it: seat:timeout[:rw].
        HEYA_AIW_SEATS: seats,
      },
    });
    assert.ifError(result.error);
    assert.ok(!(result.stdout + result.stderr).includes(fakeSecret));
    return result;
  };
  return { home, workdir, temp, record, run, cleanup: () => rmSync(home, { recursive: true, force: true }) };
}

test('K1 executable bash wrapper', () => {
  assert.ok(statSync(wrapper).mode & 0o111);
  assert.match(readFileSync(wrapper, 'utf8'), /^#!\/bin\/bash\nset -euo pipefail\n/);
});
test('跨机消费者可以确认只执行点名接收者的能力', () => {
  const result = spawnSync(wrapper, ['--capabilities'], { encoding: 'utf8', env: { PATH: process.env.PATH } });
  assert.equal(result.status, 0);
  assert.equal(result.stdout.trim(), 'named-receiver-v1');
});

for (const [seat, timeout] of [
  ['codex', '1200'], ['codex-sol', '900'],
  ['workbuddy', '600'], ['workbuddy-cn', '600'], ['qoder', '600'], ['opencode', '600'],
  ['doubao', '600'], ['qianwen', '600'],
]) {
  test(`K1 ${seat} arguments, exact prompt, private file and successful cleanup`, () => {
    const f = fixture();
    try {
      const prompt = '  中文🙂\n\t"quotes" \'single\' \\ %s $HOME $(touch injected); --ro\r\n\n';
      const alias = join(f.home, 'code', 'alias');
      symlinkSync(f.workdir, alias);
      const result = f.run([seat, alias, prompt]);
      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.stdout, 'aiw stdout\n');
      assert.equal(result.stderr, 'aiw stderr\n');
      const record = JSON.parse(readFileSync(f.record, 'utf8'));
      assert.deepEqual(record.args, [seat, f.workdir, timeout, record.args[3], '--no-fallback', '--no-findings', ...(seat === 'codex' ? [] : ['--ro'])]);
      assert.equal(dirname(dirname(record.args[3])), f.temp);
      assert.equal(record.prompt, prompt);
      assert.equal(record.hasAgentToken, false);
      assert.equal(record.mode, 0o600);
      assert.equal(record.directoryMode, 0o700);
      assert.ok(!existsSync(record.args[3]));
      assert.ok(!existsSync(dirname(record.args[3])));
      assert.ok(!existsSync(join(f.home, 'injected')));
      assert.deepEqual(readdirSync(f.temp), []);
    } finally { f.cleanup(); }
  });
}

test('K1 usage, seat whitelist and fixed validation errors without leaking input', () => {
  const f = fixture();
  try {
    for (const args of [[], ['codex'], ['codex', f.workdir], ['codex', f.workdir, 'ok', fakeSecret]]) {
      const result = f.run(args);
      assert.equal(result.status, 64);
      assert.equal(result.stdout, '');
      assert.equal(result.stderr, 'usage: heya-aiw <seat> <workdir> <prompt>\n');
    }
    for (const seat of ['', 'claude', 'antigravity', 'Codex', '--ro', 'codex-sol; true', fakeSecret]) {
      const result = f.run([seat, f.workdir, 'ok']);
      assert.equal(result.status, 64);
      assert.equal(result.stdout, '');
      assert.equal(result.stderr, 'invalid seat\n');
    }
    // The list comes from the config: none refuses every seat, a malformed one is refused as a whole.
    assert.equal(f.run(['codex', f.workdir, 'ok'], 0, false, '').stderr, 'invalid seat\n');
    for (const seats of ['codex', 'codex:0', 'codex:12x', 'codex:60:ro', 'codex:60:rw:x', 'Codex:60', 'codex:60,,qoder:60'])
      assert.equal(f.run(['codex', f.workdir, 'ok'], 0, false, seats).stderr, 'invalid HEYA_AIW_SEATS\n', seats);
    assert.ok(!existsSync(f.record));
    assert.deepEqual(readdirSync(f.temp), []);
  } finally { f.cleanup(); }
});

test('K1 reject relative, missing, non-directory, outside and symlink escaping workdirs', () => {
  const f = fixture();
  try {
    const sibling = join(f.home, 'code-other');
    mkdirSync(sibling);
    const file = join(f.home, 'code', 'file');
    writeFileSync(file, 'file');
    const escape = join(f.home, 'code', 'escape');
    symlinkSync(sibling, escape);
    for (const workdir of ['code/project with spaces', '', join(f.home, 'code', 'missing'), file, f.home, join(f.home, 'code'), sibling, escape, join(f.workdir, '..', '..'), join(f.home, fakeSecret)]) {
      const result = f.run(['codex', workdir, 'ok']);
      assert.equal(result.status, 64);
      assert.equal(result.stdout, '');
      assert.equal(result.stderr, 'invalid workdir\n');
    }
    assert.ok(!existsSync(f.record));
    assert.deepEqual(readdirSync(f.temp), []);
  } finally { f.cleanup(); }
});

test('K1 canonicalize an allowed symlink workdir', () => {
  const f = fixture();
  try {
    const alias = join(f.home, 'code', 'alias');
    symlinkSync(f.workdir, alias);
    assert.equal(f.run(['codex', alias, 'ok']).status, 0);
    assert.equal(JSON.parse(readFileSync(f.record, 'utf8')).args[1], f.workdir);
  } finally { f.cleanup(); }
});

test('K1 empty and oversized prompts rejected; 50000 Unicode characters accepted', () => {
  const f = fixture();
  try {
    for (const prompt of ['', 'x'.repeat(50001), '中'.repeat(50001)]) {
      const result = f.run(['codex', f.workdir, prompt]);
      assert.equal(result.status, 64);
      assert.equal(result.stdout, '');
      assert.equal(result.stderr, 'invalid prompt\n');
      assert.ok(!existsSync(f.record));
      assert.deepEqual(readdirSync(f.temp), []);
    }
    for (const prompt of ['x'.repeat(50000), '中'.repeat(49999) + '🙂', ' \n']) {
      assert.equal(f.run(['codex', f.workdir, prompt]).status, 0);
      assert.equal(JSON.parse(readFileSync(f.record, 'utf8')).prompt, prompt);
      assert.deepEqual(readdirSync(f.temp), []);
    }
  } finally { f.cleanup(); }
});

test('K1 aiw failure status and output pass through with temporary files deleted', () => {
  const f = fixture();
  try {
    for (const exitCode of [1, 42, 64, 126, 127, 255]) {
      const result = f.run(['codex-sol', f.workdir, 'failure prompt'], exitCode);
      assert.equal(result.status, exitCode);
      assert.equal(result.stdout, 'aiw stdout\n');
      assert.equal(result.stderr, 'aiw stderr\n');
      const record = JSON.parse(readFileSync(f.record, 'utf8'));
      assert.ok(!existsSync(record.args[3]));
      assert.ok(!existsSync(dirname(record.args[3])));
      assert.deepEqual(readdirSync(f.temp), []);
    }
  } finally { f.cleanup(); }
});

test('K1 default aiw path is under the temporary HOME', () => {
  const f = fixture();
  try {
    assert.equal(f.run(['codex', f.workdir, 'default'], 0, true).status, 0);
    assert.equal(JSON.parse(readFileSync(f.record, 'utf8')).prompt, 'default');
    assert.deepEqual(readdirSync(f.temp), []);
  } finally { f.cleanup(); }
});

test('K1 missing aiw reports a fixed error and cleans the prompt', () => {
  const f = fixture();
  try {
    rmSync(join(f.home, '.local', 'bin', 'aiw'));
    const result = f.run(['codex', f.workdir, fakeSecret]);
    assert.equal(result.status, 126);
    assert.equal(result.stdout, '');
    assert.equal(result.stderr, 'aiw unavailable\n');
    assert.ok(!existsSync(f.record));
    assert.deepEqual(readdirSync(f.temp), []);
  } finally { f.cleanup(); }
});
