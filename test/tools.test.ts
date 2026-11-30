import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { validateTools, readConfig, type ToolConfig } from '../src/config/index.ts';
import { executeTool, stopTools, toolArgv, toolEnvironment, OUTPUT_TRUNCATED } from '../src/tools/index.ts';
import { rememberSecret } from '../src/security/redact.ts';

const command = (script: string, extra: Partial<ToolConfig> = {}): ToolConfig => ({
  description: 'test command', argv: [process.execPath, '-e', script], parameters: {}, required: [],
  level: 'read', timeoutMs: 5000, maxOutputChars: 20000, ...extra,
});

test('tools: argv replaces whole elements and preserves shell characters literally', async () => {
  const value = 'a; $(touch PWNED) `touch PWNED` "q" | cat';
  const tool = command('console.log(JSON.stringify(process.argv.slice(1)))', {
    argv: [process.execPath, '-e', 'console.log(JSON.stringify(process.argv.slice(1)))', '{text}', 'prefix-{text}', '{text}'],
    parameters: { text: { type: 'string' } }, required: ['text'],
  });
  assert.deepEqual(toolArgv(tool, { text: value }).slice(-3), [value, 'prefix-{text}', value]);
  const result = await executeTool(tool, { text: value });
  assert.equal(result.isError, false);
  assert.deepEqual(JSON.parse(result.stdout), [value, 'prefix-{text}', value]);
  assert.throws(() => toolArgv(tool, {}));
});

test('tools: environment contains only PATH HOME LANG HEYA_HOME and no daemon secrets', async () => {
  const home = mkdtempSync(join(tmpdir(), 'heya-tools-env-'));
  const priorHome = process.env.HEYA_HOME, priorKey = process.env.HEYA_TOOL_TEST_SECRET;
  const secret = 'fake-tool-env-secret-741';
  try {
    process.env.HEYA_HOME = home; process.env.HEYA_TOOL_TEST_SECRET = secret;
    assert.deepEqual(Object.keys(toolEnvironment()).sort(), ['PATH', 'HOME', 'LANG', 'HEYA_HOME'].filter(k => process.env[k] !== undefined).sort());
    const result = await executeTool(command('console.log(JSON.stringify(process.env))'), {});
    const env = JSON.parse(result.stdout);
    assert.equal(env.HEYA_HOME, home);
    // macOS injects this variable independently of the env passed to spawn.
    if (process.platform === 'darwin') delete env.__CF_USER_TEXT_ENCODING;
    assert.ok(Object.keys(env).every(k => ['PATH', 'HOME', 'LANG', 'HEYA_HOME'].includes(k)));
    assert.ok(!JSON.stringify(result).includes(secret));
  } finally {
    if (priorHome === undefined) delete process.env.HEYA_HOME; else process.env.HEYA_HOME = priorHome;
    if (priorKey === undefined) delete process.env.HEYA_TOOL_TEST_SECRET; else process.env.HEYA_TOOL_TEST_SECRET = priorKey;
    rmSync(home, { recursive: true, force: true });
  }
});

test('tools: stdout head, stderr tail, nonzero exit, and redaction before truncation', async () => {
  const secret = 'fake-tool-output-secret-936'; rememberSecret(secret);
  const result = await executeTool(command(`process.stdout.write(${JSON.stringify(secret)} + 'abcdefghij'); process.stderr.write('abcdefghij' + ${JSON.stringify(secret)}); process.exitCode = 7`, { maxOutputChars: 8 }), {});
  assert.equal(result.stdout, '***abcde' + OUTPUT_TRUNCATED); assert.equal(result.stderr, 'fghij***');
  assert.equal(result.exitCode, 7); assert.equal(result.isError, true);
  assert.ok(!JSON.stringify(result).includes(secret));
  const split = await executeTool(command(`process.stdout.write(${JSON.stringify(secret.slice(0, 10))}); setTimeout(() => process.stdout.write(${JSON.stringify(secret.slice(10))}), 20)`), {});
  assert.equal(split.stdout, '***');
  assert.ok(!JSON.stringify(split).includes(secret));
});

test('tools: timeout, abort, spawn failure and danger denial are error results', async () => {
  const slow = command('setInterval(() => {}, 1000)', { timeoutMs: 100 });
  assert.match((await executeTool(slow, {})).error!, /超时/);
  const controller = new AbortController();
  const pending = executeTool({ ...slow, timeoutMs: 5000 }, {}, controller.signal);
  controller.abort(); assert.match((await pending).error!, /中止/);
  assert.equal((await executeTool(command('', { argv: ['/heya-nonexistent-command'] }), {})).isError, true);
  const home = mkdtempSync(join(tmpdir(), 'heya-tools-danger-'));
  try {
    const marker = join(home, 'executed');
    const denied = await executeTool(command(`require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'x')`, { level: 'danger' }), {});
    assert.match(denied.error!, /审批校验失败/); assert.equal(denied.isError, true);
    assert.equal(existsSync(marker), false);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('tools: large streamed output retains only stdout head and stderr tail', async () => {
  const result = await executeTool(command(`
    process.stdout.write('head');
    for (let i = 0; i < 128; i++) {
      process.stdout.write('x'.repeat(65536));
      process.stderr.write('y'.repeat(65536));
    }
    process.stderr.write('tail');
  `, { maxOutputChars: 16, timeoutMs: 20000 }), {});
  assert.equal(result.isError, false);
  assert.equal(result.stdout, 'head' + 'x'.repeat(12) + OUTPUT_TRUNCATED);
  assert.equal(result.stderr, 'y'.repeat(12) + 'tail');
});

test('tools: redaction spans chunks and truncation boundaries', async () => {
  const secret = 'fake-stream-secret-653'; rememberSecret(secret);
  const parts = ['1234' + secret.slice(0, 7), secret.slice(7) + ' sk-', 'private Authorization: Bear', 'er private\nhttps://example.com?tok', 'en=private end'];
  const script = `const parts = ${JSON.stringify(parts)}; const timer = setInterval(() => {
    if (!parts.length) { clearInterval(timer); return; }
    const part = parts.shift(); process.stdout.write(part); process.stderr.write(part);
  }, 10);`;
  const full = await executeTool(command(script), {});
  assert.equal(full.stdout, '1234*** *** Authorization:***\nhttps://example.com?token=*** end');
  const short = await executeTool(command(script, { maxOutputChars: 5 }), {});
  assert.equal(short.stdout, '1234*' + OUTPUT_TRUNCATED);
  for (const result of [full, short]) {
    assert.ok(!JSON.stringify(result).includes(secret));
    assert.ok(!JSON.stringify(result).includes('private'));
  }
});

test('tools: config rejects invalid declarations without echoing secret values', () => {
  const valid = command('');
  assert.equal(validateTools({ echo: valid }).echo.level, 'read');
  assert.equal(validateTools({ echo: { ...valid, timeoutMs: undefined, maxOutputChars: undefined } }).echo.maxOutputChars, 20000);
  const secret = 'fake-invalid-tool-secret-983';
  for (const patch of [ { description: '' }, { argv: [] }, { argv: [secret + '\0'] },
    { parameters: null }, { parameters: { x: { type: 'number' } } }, { required: ['missing'] },
    { argv: ['node', '{missing}'] }, { level: secret }, { timeoutMs: 0 }, { timeoutMs: 0.5 },
    { maxOutputChars: -1 }, { required: ['x', 'x'], parameters: { x: { type: 'string' } } } ]) {
    assert.throws(() => validateTools({ echo: { ...valid, ...patch } }), (error: Error) => {
      assert.match(error.message, /Invalid config: tools/); assert.ok(!String(error).includes(secret)); return true;
    });
  }
  assert.throws(() => validateTools({ 'bad name': valid }));
  assert.throws(() => validateTools([]));
  const home = mkdtempSync(join(tmpdir(), 'heya-tools-config-'));
  try {
    writeFileSync(join(home, 'config.json'), JSON.stringify({ model: { provider: 'faux', responses: ['ok'] },
      discord: { transport: 'file', ownerUserId: '111', inbox: join(home, 'in'), outbox: join(home, 'out') }, tools: { echo: { ...valid, level: secret } } }));
    assert.throws(() => readConfig(home), /tools.level/);
  } finally { rmSync(home, { recursive: true, force: true }); }
});


test('tools: every whole argv placeholder must be declared and required', () => {
  const tool = command('', {
    argv: [process.execPath, '{query}', '{limit}', '{query}', 'prefix-{optional}'],
    parameters: { query: { type: 'string' }, limit: { type: 'string' }, optional: { type: 'string' } },
    required: ['query', 'limit'],
  });
  for (const required of [undefined, [], ['query'], ['limit']]) {
    const missing = required?.includes('query') ? 'limit' : 'query';
    assert.throws(() => validateTools({ search: { ...tool, required } }), {
      message: `Invalid config: tools.search.required must include ${missing}`,
    });
  }
  assert.throws(() => validateTools({ search: { ...tool, parameters: { query: { type: 'string' } }, required: ['query'] } }), {
    message: 'Invalid config: tools.search.parameters must declare limit',
  });
  const validated = validateTools({ search: tool }).search;
  assert.deepEqual(validated.required, ['query', 'limit']);
  assert.deepEqual(validated.argv, tool.argv);
});

test('tools: the example config passes readConfig', () => {
  const home = mkdtempSync(join(tmpdir(), 'heya-tools-deploy-config-'));
  const prior = process.env.HEYA_HOME;
  process.env.HEYA_HOME = home;
  try {
    writeFileSync(join(home, 'config.json'), readFileSync(new URL('../deploy/config.example.json', import.meta.url)));
    const config = readConfig(home);
    assert.ok(Object.keys(config.tools!).length > 0);
    assert.ok(!config.agent && !config.seats);
  } finally {
    if (prior === undefined) delete process.env.HEYA_HOME; else process.env.HEYA_HOME = prior;
    rmSync(home, { recursive: true, force: true });
  }
});

test('I1 argv[0] rejects whole and embedded placeholders without echoing values', () => {
  const secret = 'fake-executable-secret-523';
  for (const executable of ['{exe}', '/bin/{exe}', secret + '{exe}']) {
    assert.throws(() => validateTools({ run: command('', {
      argv: [executable], parameters: { exe: { type: 'string' } },
    }) }), (error: Error) => {
      assert.match(error.message, /argv\[0\].*placeholder/);
      assert.ok(!String(error).includes(secret));
      return true;
    });
  }
});

test('I1 leading dash is denied before spawn unless allowDash is explicitly true', async () => {
  const home = mkdtempSync(join(tmpdir(), 'heya-dash-'));
  try {
    const marker = join(home, 'ran');
    const tool = command('', { argv: [process.execPath, '-e',
      `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'x'); console.log(process.argv[1])`, '--', '{value}'],
      parameters: { value: { type: 'string' } }, required: ['value'] });
    for (const allowDash of [undefined, false]) {
      const validated = validateTools({ run: { ...tool, parameters: { value: { type: 'string', allowDash } } } }).run;
      const result = await executeTool(validated, { value: '-delete' });
      assert.equal(result.isError, true);
      assert.match(result.error!, /不得以 - 开头.*allowDash/);
      assert.equal(existsSync(marker), false);
    }
    const allowed = validateTools({ run: { ...tool, parameters: { value: { type: 'string', allowDash: true } } } }).run;
    const result = await executeTool(allowed, { value: '-delete' });
    assert.equal(result.isError, false); assert.equal(result.stdout.trim(), '-delete');
    assert.equal(existsSync(marker), true);
    assert.throws(() => validateTools({ run: { ...tool, parameters: { value: { type: 'string', allowDash: 'true' } } } }), /allowDash/);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

for (const mode of ['timeout', 'abort', 'shutdown'] as const) {
  test(`I2 ${mode} kills descendants with inherited pipes and prevents delayed side effects`, { timeout: 7000 }, async () => {
    const home = mkdtempSync(join(tmpdir(), 'heya-process-group-'));
    try {
      const marker = join(home, 'side-effect'), ready = join(home, 'ready');
      // Shell processes start within milliseconds; two Node startups can exceed the 400 ms window under load.
      // The background subshell inherits stdout/stderr pipes and writes the side effect after two seconds.
      const argv = ['/bin/sh', '-c', '(echo ready > "$1"; /bin/sleep 2; echo bad > "$2") & wait', 'sh', ready, marker];
      const controller = new AbortController();
      const start = performance.now();
      const pending = executeTool(command('', { argv, timeoutMs: mode === 'timeout' ? 500 : 5000 }), {}, controller.signal);
      const deadline = performance.now() + 400;
      while (!existsSync(ready) && performance.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10));
      assert.equal(existsSync(ready), true, 'descendant must start before cancellation');
      if (mode === 'abort') controller.abort();
      if (mode === 'shutdown') stopTools();
      const result = await pending;
      assert.equal(result.isError, true);
      assert.match(result.error!, mode === 'timeout' ? /超时/ : /中止/);
      assert.ok(performance.now() - start < 2000, 'result must finish within two seconds');
      await new Promise(resolve => setTimeout(resolve, 3000));
      assert.equal(existsSync(marker), false);
    } finally { rmSync(home, { recursive: true, force: true }); }
  });
}


test('I2 finalization has a deadline when an escaped descendant keeps pipes open and the group is gone', { timeout: 5000 }, async () => {
  const home = mkdtempSync(join(tmpdir(), 'heya-pipe-deadline-'));
  const pidFile = join(home, 'pid');
  try {
    // Perl forks without a second interpreter startup, so the descendant escapes well inside the 500 ms timeout.
    // The forked child leaves the tool's process group and keeps the inherited stdout/stderr pipes open.
    const escaped = 'if (fork() == 0) { setpgrp(0, 0); open(my $f, ">", $ARGV[0]) or die; print $f $$; close $f; sleep 10; exit 0 }';
    const start = performance.now();
    const result = await executeTool(command('', { argv: ['/usr/bin/perl', '-e', escaped, pidFile], timeoutMs: 500 }), {});
    assert.equal(existsSync(pidFile), true);
    assert.match(result.error!, /超时/);
    assert.ok(performance.now() - start < 2000);
  } finally {
    const pid = existsSync(pidFile) ? Number(readFileSync(pidFile, 'utf8')) : 0;
    if (pid > 0) {
      try { process.kill(pid, 'SIGKILL'); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error; }
    }
    rmSync(home, { recursive: true, force: true });
  }
});

test('I2 a group left with only unreaped zombies counts as terminated (macOS kill reports EPERM)', { timeout: 10_000 }, async () => {
  const home = mkdtempSync(join(tmpdir(), 'heya-zombie-group-'));
  try {
    const pidFile = join(home, 'pid');
    const pending = executeTool(command('', { argv: ['/bin/sh', '-c', 'echo $$ > "$1"', 'sh', pidFile] }), {});
    // Stay synchronous so Node cannot reap the exited tool before shutdown signals its group.
    const deadline = performance.now() + 8000;
    let state = '';
    while (state !== 'Z' && performance.now() < deadline) {
      if (!existsSync(pidFile) || !readFileSync(pidFile, 'utf8').endsWith('\n')) continue;
      const pid = readFileSync(pidFile, 'utf8').trim();
      state = spawnSync('/bin/ps', ['-o', 'stat=', '-p', pid], { encoding: 'utf8' }).stdout.trim().slice(0, 1);
    }
    assert.equal(state, 'Z', 'tool process must be an unreaped zombie when shutdown starts');
    stopTools();
    const result = await pending;
    assert.equal(result.error, 'daemon 关闭：工具执行已中止');
  } finally { rmSync(home, { recursive: true, force: true }); }
});
