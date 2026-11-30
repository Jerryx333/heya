import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { mkdtempSync, rmSync, writeFileSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store/index.ts';
import { ReviewRunner, type ReviewSpawn } from '../src/review/runner.ts';
import type { ReviewConfig } from '../src/config/index.ts';
import { homeWithConfig, start, waitFor } from './prelaunch-helpers.ts';

const DAY = 86400000, HOUR = 3600000, SECRET = 'fake-review-daemon-secret';
class Child extends EventEmitter {
  stdout = new PassThrough(); stderr = new PassThrough(); signals: string[] = [];
  kill(signal: string) { this.signals.push(signal); return true; }
  finish(code = 0) { this.stdout.write(JSON.stringify({ secret: SECRET }) + '\n'); this.stderr.write('/private/path ' + SECRET); this.emit('close', code); }
}
function fixture(t: TestContext, overrides: Partial<ReviewConfig> = {}, outlet = '111') {
  const home = mkdtempSync(join(tmpdir(), 'heya-review-daemon-')), store = new Store(join(home, 'heya.db'));
  const previous = process.env.HEYA_HOME; process.env.HEYA_HOME = home;
  t.after(() => { store.close(); rmSync(home, { recursive: true, force: true }); if (previous === undefined) delete process.env.HEYA_HOME; else process.env.HEYA_HOME = previous; });
  let clock = Date.parse('2026-10-23T04:29:59+07:00');
  const children: Child[] = [], logs: string[] = [];
  const review: ReviewConfig = { at: '04:30', sources: [{ name: 'mac-a', kind: 'local' }], staleDays: 7, backfillDays: 30, ...overrides };
  const spawn: ReviewSpawn = (command, args, options) => {
    assert.equal(command, process.execPath); assert.deepEqual(args.slice(-2), ['review', 'collect']);
    assert.ok(args.at(-3)!.endsWith('/src/cli.ts')); assert.equal(options.env, process.env);
    assert.deepEqual(options.stdio, ['ignore', 'pipe', 'pipe']);
    const child = new Child(); children.push(child); return child as unknown as ReturnType<ReviewSpawn>;
  };
  const runner = new ReviewRunner({ review, timezone: 'Asia/Jakarta', store, now: () => clock, log: line => logs.push(line), outlet, spawn });
  const received = (date: string, source = 'mac-a') => store.recordReviewDays([{ source, date, sessions: 0, turns: 0, digestBytes: 0, archiveBytes: 0 }], clock);
  return { runner, store, children, logs, received, advance: (ms: number) => { clock += ms; }, at: () => clock };
}
test('due time, single child, hourly retry, collected days, and lagging mirror', t => {
  const f = fixture(t, { mirror: { host: 'mirror-mac', path: 'private-path' } });
  f.runner.tick(); assert.equal(f.children.length, 0);
  f.advance(1000); f.runner.tick(); assert.equal(f.children.length, 1);
  assert.equal(f.store.readMetadata('reviewFirstDueAt'), f.at());
  f.advance(HOUR); f.runner.tick(); assert.equal(f.children.length, 1);
  f.children[0].finish(1); f.runner.tick(); assert.equal(f.children.length, 2);
  f.children[1].finish(); f.advance(HOUR - 1); f.runner.tick(); assert.equal(f.children.length, 2);
  f.received('2026-10-22'); f.advance(1); f.runner.tick(); assert.equal(f.children.length, 2);
  f.store.metadata('reviewChangedAt', f.at()); f.runner.tick(); assert.equal(f.children.length, 3);
  f.store.metadata('reviewMirroredAt', f.at()); f.children[2].finish(); f.advance(HOUR); f.runner.tick(); assert.equal(f.children.length, 3);
  assert.doesNotMatch(JSON.stringify(f.logs), new RegExp(SECRET));
  assert.deepEqual(new Set(f.logs), new Set(['Review collect failed', 'Review collect finished']));
});
test('timeout and idempotent stop signal immediately without waiting for child exit', t => {
  const f = fixture(t); f.advance(1000); f.runner.tick();
  f.advance(2 * HOUR - 1); f.runner.tick(); assert.deepEqual(f.children[0].signals, []);
  f.advance(1); f.runner.tick(); assert.deepEqual(f.children[0].signals, ['SIGTERM']);
  f.runner.stop(); f.runner.stop(); assert.deepEqual(f.children[0].signals, ['SIGTERM']);
  const g = fixture(t); g.advance(1000); g.runner.tick(); g.runner.stop(); g.runner.stop();
  assert.deepEqual(g.children[0].signals, ['SIGTERM']); g.advance(DAY); g.runner.tick(); assert.equal(g.children.length, 1);
});
test('stale threshold, weekly deduplication, recovery and never received baseline, both outlets', t => {
  for (const outlet of ['111', 'channel:home']) {
    const f = fixture(t, {}, outlet); f.advance(1000); f.runner.tick(); f.children.at(-1)!.finish();
    f.advance(6 * DAY); f.runner.tick(); f.children.at(-1)!.finish(1); assert.equal(f.store.list().length, 0);
    f.advance(DAY); f.runner.tick(); f.children.at(-1)!.finish(1); assert.equal(f.store.list().length, 1);
    assert.equal(f.store.list()[0].to, outlet); assert.match(f.store.list()[0].content, /7 天.*还没收到过.*还没跑成/);
    f.advance(DAY); f.runner.tick(); f.children.at(-1)!.finish(); assert.equal(f.store.list().length, 1);
    f.advance(6 * DAY); f.runner.tick(); f.children.at(-1)!.finish(); assert.equal(f.store.list().length, 2);
    assert.ok(f.store.hasReply('review-stale:mac-a:none:1'));
    f.received('2026-11-05'); f.advance(HOUR); f.runner.tick(); assert.equal(f.children.length, 5);
  }
});
test('source date lag, ChatGPT advice and mirror text never expose private configuration or output', t => {
  for (const [category, advice] of [['not-signed-in', '登录 chatgpt.com'], ['rate-limited', '过几天会自动再试'], ['unreachable', 'Chrome 开着'], ['failed', '更新读取插件']]) {
    const f = fixture(t, { sources: [{ name: 'chatgpt', kind: 'chatgpt', chromeUseBin: '/private/' + SECRET }, { name: 'remote', kind: 'ssh', host: 'remote-mac' }], mirror: { host: 'mirror-mac', path: 'private-' + SECRET } });
    f.advance(1000); f.runner.tick(); f.children[0].finish(1);
    f.received('2026-10-22', 'remote');
    f.store.metadata('reviewFailure:chatgpt', { at: f.at(), category });
    f.store.metadata('reviewFailure:remote', { at: f.at(), category: 'timeout' });
    f.store.metadata('reviewChangedAt', f.at()); f.store.metadata('reviewMirrorFailure', { at: f.at(), category: 'unreachable' });
    f.advance(8 * DAY); f.runner.tick(); f.children.at(-1)!.finish(1);
    const text = f.store.list().map(row => row.content).join('\n');
    assert.match(text, new RegExp(advice)); assert.match(text, /晚点收也不会丢/);
    assert.match(text, /remote 已经 8 天.*最近一份是 10-22，超时/);
    assert.match(text, /工作记录已经 8 天没同步到 mirror-mac（连不上），请检查 SSH/);
    assert.doesNotMatch(JSON.stringify([text, f.logs]), new RegExp(SECRET + '|/private/'));
  }
});
test('spawn failures and callback errors never escape tick', t => {
  const f = fixture(t); const r = new ReviewRunner({ review: { at: '00:00', sources: [{ name: 'local', kind: 'local' }], staleDays: 7, backfillDays: 30 }, timezone: 'UTC', store: f.store,
    now: f.at, outlet: '111', log() { throw new Error(SECRET); }, spawn() { throw new Error(SECRET); } });
  assert.doesNotThrow(() => r.tick()); assert.doesNotThrow(() => r.stop());
});

test('daemon injects review spawn and stops it without waiting; absent review never spawns', { timeout: 15000 }, async () => {
  for (const enabled of [true, false]) {
    const home = homeWithConfig({ timezone: 'Asia/Jakarta', ...(enabled ? { review: { at: '04:30', sources: [{ name: 'mac-a', kind: 'local' }] } } : {}) });
    const driver = join(home, 'driver.ts');
    writeFileSync(driver, `
import { daemon } from ${JSON.stringify(join(process.cwd(), 'src/daemon/index.ts'))};
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { writeFileSync } from 'node:fs';
const home = process.env.HEYA_HOME!;
await daemon(home, { now: () => new Date('2026-10-23T04:30:00+07:00'),
  spawn() { const child = new EventEmitter(); Object.assign(child, { stdout: new PassThrough(), stderr: new PassThrough(),
    kill(signal) { writeFileSync(home + '/killed', signal); return true; } });
    writeFileSync(home + '/spawned', 'yes'); return child as never; },
  channel: () => ({ async receive() { writeFileSync(home + '/ready', 'yes'); await new Promise(() => {}); }, async send() {}, stop() {} }),
  shutdownTimeoutMs: 100 });
`);
    const p = start(home, driver);
    try {
      await waitFor(() => { if (p.child.exitCode !== null) assert.fail(p.stderr()); return existsSync(join(home, 'ready')); }, 5000);
      assert.equal(existsSync(join(home, 'spawned')), enabled);
      p.child.kill('SIGTERM'); await p.exited;
      assert.equal(existsSync(join(home, 'killed')), enabled);
      if (enabled) assert.equal(readFileSync(join(home, 'killed'), 'utf8'), 'SIGTERM');
    } finally { p.child.kill('SIGKILL'); await p.exited; rmSync(home, { recursive: true, force: true }); }
  }
});

test('daily check works without a child; mirror success date determines lag and key', t => {
  const f = fixture(t, { mirror: { host: 'mirror-mac', path: 'private-path' } });
  f.advance(1000); f.runner.tick(); f.children[0].finish();
  const first = f.store.readMetadata('reviewFirstDueAt');
  f.store.metadata('reviewChangedAt', f.at() - 1);
  f.store.metadata('reviewMirroredAt', f.at());
  f.advance(7 * DAY); f.received('2026-10-29');
  f.runner.tick();
  assert.equal(f.children.length, 1);
  assert.equal(f.store.readMetadata('reviewFirstDueAt'), first);
  assert.ok(f.store.hasReply('review-stale:mirror:2026-10-23:0'));
  assert.equal(f.store.list().length, 1);
  f.store.metadata('reviewMirroredAt', f.at());
  f.advance(DAY); f.received('2026-10-30'); f.runner.tick();
  assert.equal(f.store.list().length, 1);
});
