import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync, existsSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { protectedStreams, realProvider } from '../src/core/model.ts';
import { once } from 'node:events';
import { rememberSecret } from '../src/security/redact.ts';
import { DatabaseSync } from 'node:sqlite';

const secret = 'fake-shutdown-key-719';
function model() {
  return realProvider({ provider: 'openai-completions', modelId: 'offline', baseUrl: 'https://model.invalid',
    apiKeyEnv: 'HEYA_UNUSED_KEY', reasoning: false, contextWindow: 1000, maxTokens: 100 }, secret).getModels()[0];
}

test('abort ends both wrapped streams within 500ms even when the iterator never finishes, without timers or listeners', { timeout: 2000 }, async t => {
  rememberSecret(secret);
  for (const method of ['stream', 'streamSimple'] as const) {
    const controller = new AbortController();
    const removed = t.mock.method(controller.signal, 'removeEventListener');
    let underlyingSignal: AbortSignal | undefined;
    let entered = false;
    const run: Parameters<typeof protectedStreams>[0]['streamSimple'] = (_model, _context, options) => {
      underlyingSignal = options?.signal;
      return { [Symbol.asyncIterator]: async function* () { entered = true; await new Promise(() => {}); } } as never;
    };
    const timersBefore = process.getActiveResourcesInfo().filter(r => r === 'Timeout').length;
    const streams = protectedStreams({ stream: run, streamSimple: run }, 30_000);
    const output = streams[method](model(), { messages: [] } as never, { signal: controller.signal });
    const events: unknown[] = [];
    const drained = (async () => { for await (const event of output) events.push(event); })();
    assert.equal(entered, true);
    assert.equal(process.getActiveResourcesInfo().filter(r => r === 'Timeout').length, timersBefore + 1);
    const started = performance.now();
    controller.abort();
    await drained;
    const result = await output.result();
    assert.ok(performance.now() - started < 500);
    assert.equal(underlyingSignal?.aborted, true);
    assert.equal(result.stopReason, 'error');
    assert.ok(!JSON.stringify([events, result]).includes(secret));
    assert.equal(process.getActiveResourcesInfo().filter(r => r === 'Timeout').length, timersBefore);
    assert.equal(removed.mock.callCount(), 1);
  }
});

test('already aborted stream does not start the underlying provider or leave a timer', async () => {
  const controller = new AbortController(); controller.abort();
  const run = () => { assert.fail('provider called after abort'); };
  const streams = protectedStreams({ stream: run, streamSimple: run }, 30_000);
  const timers = process.getActiveResourcesInfo().filter(r => r === 'Timeout').length;
  const result = await streams.streamSimple(model(), { messages: [] } as never, { signal: controller.signal }).result();
  assert.equal(result.stopReason, 'error');
  assert.equal(process.getActiveResourcesInfo().filter(r => r === 'Timeout').length, timers);
});

test('G5 abort calls underlying return and clears its interval even when next ignores abort', async () => {
  for (const method of ['stream', 'streamSimple'] as const) {
    const controller = new AbortController();
    const timers = process.getActiveResourcesInfo().filter(r => r === 'Timeout').length;
    let interval: ReturnType<typeof setInterval> | undefined;
    let returns = 0;
    const run: Parameters<typeof protectedStreams>[0]['streamSimple'] = () => {
      interval = setInterval(() => {}, 1000);
      return { [Symbol.asyncIterator]: () => ({
        next: () => new Promise(() => {}),
        return: () => {
          returns++;
          clearInterval(interval); interval = undefined;
          // Release completed, but the protocol promise itself never settles.
          return new Promise(() => {});
        },
      }) } as never;
    };
    try {
      const output = protectedStreams({ stream: run, streamSimple: run }, 30_000)[method](model(), { messages: [] } as never, { signal: controller.signal });
      assert.ok(interval);
      controller.abort();
      const result = await output.result();
      assert.equal(returns, 1);
      assert.equal(interval, undefined);
      assert.equal(process.getActiveResourcesInfo().filter(r => r === 'Timeout').length, timers);
      assert.ok(!JSON.stringify(result).includes(secret));
    } finally { clearInterval(interval); }
  }
});

// Shorter than SHUTDOWN_TIMEOUT_MS so the three cases do not each wait eight seconds.
const DEADLINE = 1500;
for (const stuck of ['receive', 'harness', 'channel']) {
  test(`G4 unified deadline covers stuck ${stuck} and starts Core close immediately`, { timeout: 20_000 }, async t => {
    const home = mkdtempSync(join(tmpdir(), 'heya-deadline-'));
    writeFileSync(join(home, 'config.json'), JSON.stringify({
      model: { provider: 'faux', responses: ['offline'] },
      discord: { transport: 'file', ownerUserId: '111', inbox: join(home, 'in'), outbox: join(home, 'out') },
    }));
    const daemonModule = new URL('../src/daemon/index.ts', import.meta.url).href;
    const coreModule = new URL('../src/core/index.ts', import.meta.url).href;
    const fileModule = new URL('../src/channels/file/index.ts', import.meta.url).href;
    const child = spawn(process.execPath, ['--input-type=module', '-e', `
      import { daemon } from ${JSON.stringify(daemonModule)};
      import { Core } from ${JSON.stringify(coreModule)};
      import { FileChannel } from ${JSON.stringify(fileModule)};
      import { writeSync } from 'node:fs';
      process.on('message', () => {}); // Keep the fake stuck transport alive.
      const close = Core.prototype.close;
      Core.prototype.close = function() {
        // Use the same stream as the deadline log to compare order under load.
        writeSync(2, 'Core closing\\n');
        process.send('closing');
        return process.argv[2] === 'harness' ? new Promise(() => {}) : close.call(this);
      };
      let announced = false;
      FileChannel.prototype.receive = async function() {
        if (!announced) { announced = true; process.send('ready'); }
        if (process.argv[2] === 'receive') await new Promise(() => {});
      };
      if (process.argv[2] === 'channel') FileChannel.prototype.close = () => new Promise(() => {});
      await daemon(process.argv[1], { shutdownTimeoutMs: Number(process.argv[3]) });
    `, home, stuck, String(DEADLINE)], { env: { ...process.env, HEYA_HOME: home }, stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
    let stderr = '';
    child.stderr!.on('data', chunk => { stderr += chunk; });
    const exited = once(child, 'exit');
    const closed = once(child, 'close');
    t.after(async () => {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      await exited;
      rmSync(home, { recursive: true, force: true });
    });
    assert.equal((await once(child, 'message'))[0], 'ready');
    const closing = once(child, 'message');
    const start = performance.now();
    child.kill('SIGTERM');
    assert.equal((await closing)[0], 'closing');
    child.kill('SIGTERM'); // A repeated signal must not reset the deadline.
    assert.deepEqual(await exited, [0, null]);
    assert.ok(performance.now() - start < DEADLINE + 2000);
    await closed;
    assert.equal(stderr.split('\n').filter(line => line.includes('shutdown deadline exceeded')).length, 1);
    assert.match(stderr, /Core closing\n[\s\S]*shutdown deadline exceeded/, 'Core close waited for the deadline');
    assert.ok(!stderr.includes(secret));
  });
}

test('daemon SIGTERM during slow faux generation exits successfully within ten seconds', { timeout: 90_000 }, async t => {
  const home = mkdtempSync(join(tmpdir(), 'heya-shutdown-'));
  writeFileSync(join(home, 'config.json'), JSON.stringify({
    model: { provider: 'faux', responses: ['slow reply '.repeat(100)], tokensPerSecond: 1 },
    discord: { transport: 'file', ownerUserId: '111', inbox: join(home, 'inbox.jsonl'), outbox: join(home, 'outbox.jsonl') },
  }));
  writeFileSync(join(home, 'inbox.jsonl'), JSON.stringify({ id: 'm1', authorId: '111', dm: true, content: 'hi' }) + '\n');
  const child = spawn(join(process.cwd(), 'bin/heya'), ['daemon'], { env: { ...process.env, HEYA_HOME: home }, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  child.stdout.on('data', d => { output += d; }); child.stderr.on('data', d => { output += d; });
  const exited = new Promise<{ code: number | null; signal: string | null }>((resolve, reject) => {
    child.once('exit', (code, signal) => resolve({ code, signal })); child.once('error', reject);
  });
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    await exited;
    rmSync(home, { recursive: true, force: true });
  });
  // Durable admission confirms the daemon accepted this input; the slow reply cannot finish yet.
  // Allow for slow daemon startup under load before measuring shutdown.
  let accepted = false;
  const deadline = Date.now() + 60_000;
  while (!accepted) {
    assert.equal(child.exitCode, null, output);
    assert.equal(child.signalCode, null, output);
    assert.ok(Date.now() < deadline, `daemon did not admit the input: ${output}`);
    if (existsSync(join(home, 'heya.db'))) {
      const db = new DatabaseSync(join(home, 'heya.db'), { readOnly: true });
      try {
        // The daemon may hold the write lock while creating heya.db or switching it to WAL; wait instead of failing.
        db.exec('PRAGMA busy_timeout=5000');
        const table = db.prepare("SELECT name FROM sqlite_master WHERE name='accepted_requests'").get();
        if (table) accepted = Boolean(db.prepare("SELECT 1 FROM accepted_requests WHERE requestId='discord:m1'").get());
      } finally { db.close(); }
    }
    if (!accepted) await delay(25);
  }
  await delay(250);
  // No reply yet. The outbox may already hold the daemon's own alert about uncommitted changes
  // in the checkout it runs from (src/daemon/checkout.ts), so look for the reply, not the file.
  const outbox = join(home, 'outbox.jsonl');
  assert.ok(!existsSync(outbox) || !readFileSync(outbox, 'utf8').includes('slow reply'), output);
  const start = performance.now();
  child.kill('SIGTERM');
  const result = await exited;
  assert.deepEqual(result, { code: 0, signal: null }, output);
  assert.ok(performance.now() - start < 10_000);
  assert.ok(!output.includes(secret));
});

// a daemon that fails (here its receive throws) has the deadline for its cleanup too, and
// exits as a failure, so launchd (KeepAlive SuccessfulExit false) starts it again.
test('a failing daemon whose cleanup hangs exits with 1 at the shutdown deadline', { timeout: 90_000 }, async t => {
  const home = mkdtempSync(join(tmpdir(), 'heya-deadline-'));
  writeFileSync(join(home, 'config.json'), JSON.stringify({
    model: { provider: 'faux', responses: ['offline'] },
    discord: { transport: 'file', ownerUserId: '111', inbox: join(home, 'in'), outbox: join(home, 'out') },
  }));
  const child = spawn(process.execPath, ['--input-type=module', '-e', `
    import { daemon } from ${JSON.stringify(new URL('../src/daemon/index.ts', import.meta.url).href)};
    import { FileChannel } from ${JSON.stringify(new URL('../src/channels/file/index.ts', import.meta.url).href)};
    setInterval(() => {}, 1000); // whatever else holds the process
    FileChannel.prototype.receive = async function() {
      process.stderr.write('receive-broke ' + Date.now() + '\\n');
      throw new Error('receive broke');
    };
    FileChannel.prototype.close = () => new Promise(() => {});
    await daemon(process.argv[1], { shutdownTimeoutMs: ${DEADLINE} });
  `, home], { env: { ...process.env, HEYA_HOME: home }, stdio: ['ignore', 'ignore', 'pipe'] });
  let stderr = '';
  // The clock starts when the child's receive fails, in the child's own time (one machine, one
  // wall clock): node startup is not part of the deadline, and a parent that reads the line late
  // under load cannot hide an overrun (it can only make the measured time longer).
  child.stderr!.on('data', chunk => { stderr += chunk; });
  let exitedAt = 0;
  const exited = once(child, 'exit').then(result => { exitedAt = Date.now(); return result; });
  const closed = once(child, 'close'); // stderr read to the end
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    await exited;
    rmSync(home, { recursive: true, force: true });
  });
  // Hang guard only (startup under full-suite load included); the deadline is checked below.
  const guard = new AbortController();
  const result = await Promise.race([exited, delay(60_000, 'still running', { signal: guard.signal })]).finally(() => guard.abort());
  assert.deepEqual(result, [1, null], stderr);
  await closed;
  const start = Number(/receive-broke (\d+)\n/.exec(stderr)?.[1]);
  assert.ok(start > 0, `daemon did not reach receive: ${stderr}`);
  assert.ok(exitedAt - start < DEADLINE + 6000, `exited ${exitedAt - start} ms after receive failed`);
  assert.match(stderr, /shutdown deadline exceeded/);
});

// on 2026-11-12 a batched restart stopped the daemon (App port closed, daemon() returned)
// but a connection nobody closed kept the process alive, and launchd started no new one for
// three minutes. Here a preload leaves a TCP connection open that the daemon knows nothing of.
test('a daemon that stopped exits even with a connection left open, and says what was open', { timeout: 90_000 }, async t => {
  const home = mkdtempSync(join(tmpdir(), 'heya-linger-'));
  writeFileSync(join(home, 'config.json'), JSON.stringify({
    model: { provider: 'faux', responses: ['offline'] },
    discord: { transport: 'file', ownerUserId: '111', inbox: join(home, 'in'), outbox: join(home, 'out') },
  }));
  const leak = join(home, 'leak.mjs');
  writeFileSync(leak, `import { createServer, connect } from 'node:net';
    const server = createServer(() => {}).listen(0, '127.0.0.1', () => { connect(server.address().port, '127.0.0.1'); });\n`);
  const child = spawn(join(process.cwd(), 'bin/heya'), ['daemon'], {
    env: { ...process.env, HEYA_HOME: home, NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --import ${leak}` }, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  child.stdout.on('data', d => { output += d; }); child.stderr.on('data', d => { output += d; });
  const exited = new Promise<{ code: number | null; signal: string | null }>(resolve => child.once('exit', (code, signal) => resolve({ code, signal })));
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    await exited;
    rmSync(home, { recursive: true, force: true });
  });
  // Allow for slow daemon startup under load until it takes the lock and writes its pid.
  const ready = Date.now() + 60_000;
  for (;;) {
    assert.equal(child.exitCode, null, output);
    assert.equal(child.signalCode, null, output);
    if (existsSync(join(home, 'heya.db'))) {
      const db = new DatabaseSync(join(home, 'heya.db'), { readOnly: true });
      try { db.exec('PRAGMA busy_timeout=5000'); if (db.prepare("SELECT 1 FROM sqlite_master WHERE name='metadata'").get() && db.prepare("SELECT 1 FROM metadata WHERE key='pid'").get()) break; }
      catch { /* still being made */ } finally { db.close(); }
    }
    assert.ok(Date.now() < ready, `daemon did not start: ${output}`);
    await delay(50);
  }
  await delay(300);
  const start = performance.now();
  child.kill('SIGTERM');
  const result = await Promise.race([exited, delay(15_000).then(() => 'still running')]);
  assert.deepEqual(result, { code: 0, signal: null }, `the stopped daemon did not exit: ${output}`);
  assert.ok(performance.now() - start < 10_000);
  assert.match(output, /stopped 3000 ms ago but still running \(open: .*TCP.*\); exiting/);
});
