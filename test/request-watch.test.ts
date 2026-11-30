import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RequestWatch } from '../src/channels/app/request-watch.ts';

function watch(options: { refusedMax?: number; totalMax?: number; slowMax?: number; graceMs?: number } = {}) {
  let now = 1_000_000;
  const alerts: { title: string; body: string }[] = [];
  const w = new RequestWatch({ now: () => now, alert: (title, body) => alerts.push({ title, body }), graceMs: 0, ...options });
  return { w, alerts, tick: (ms: number) => { now += ms; } };
}

// 2026-11-12 #797: about 1000 refused reads a second for three hours, and nothing told the owner.
test('request watch: limits, the quiet minute, and ordinary traffic', () => {
  // 600 refused in the first minute, told at the first request of the next.
  let f = watch();
  for (let i = 0; i < 600; i++) { f.w.note(i % 3 ? 'GET /api/todos' : 'GET /api/pending', 503, 1); f.tick(100); }
  assert.equal(f.alerts.length, 0);
  f.w.note('GET /api/me', 200, 1);
  assert.equal(f.alerts.length, 1);
  assert.match(f.alerts[0].body, /600 个请求被后台拒掉/);
  assert.match(f.alerts[0].body, /GET \/api\/todos 400 次，GET \/api\/pending 200 次/);
  // The next minute is ordinary: nothing more.
  for (let i = 0; i < 120; i++) { f.w.note('GET /api/pending', 200, 2); f.tick(500); }
  f.w.note('GET /api/me', 200, 1);
  assert.equal(f.alerts.length, 1);

  // An ordinary minute, and the minute after a start (a few `starting` 503s): no alert.
  f = watch();
  for (let i = 0; i < 100; i++) { f.w.note('GET /api/tasks', i < 20 ? 503 : 200, 5); f.tick(600); }
  f.w.note('GET /api/me', 200, 1);
  assert.equal(f.alerts.length, 0);

  // Too many requests, none refused.
  f = watch({ totalMax: 50 });
  for (let i = 0; i < 59; i++) { f.w.note('GET /api/todos', 200, 1); f.tick(1_000); }
  f.tick(1_000); f.w.note('GET /api/me', 200, 1);
  assert.match(f.alerts[0].body, /共收到 59 个请求/);

  // Slow reads count; a stream or a model's answer that takes long does not.
  f = watch({ slowMax: 3 });
  for (let i = 0; i < 5; i++) { f.w.note('GET /api/events', 200, 600_000); f.w.note('POST /api/suggest', 200, 9_000); f.tick(1_000); }
  for (let i = 0; i < 3; i++) { f.w.note('GET /api/tasks/:id', 200, 4_000); f.tick(1_000); }
  f.tick(60_000); f.w.note('GET /api/me', 200, 1);
  assert.equal(f.alerts.length, 1);
  assert.match(f.alerts[0].body, /3 个读取超过 3 秒才答完/);
  assert.doesNotMatch(f.alerts[0].body, /太忙|共收到/);

  // Told late rather than never: a burst at the end of a minute, the next request minutes on (codex review).
  f = watch({ refusedMax: 300 });
  f.tick(59_000); for (let i = 0; i < 300; i++) f.w.note('GET /api/pending', 503, 1);
  f.tick(10 * 60_000); f.w.note('GET /api/me', 200, 1);
  assert.equal(f.alerts.length, 1);
  // One under each limit says nothing; the limit itself does.
  for (const [count, ms, told] of [[5_999, 1, 0], [6_000, 1, 1], [29, 3_000, 0], [30, 3_000, 1]] as const) {
    f = watch();
    for (let i = 0; i < count; i++) f.w.note('GET /api/tasks/:id', 200, ms);
    f.tick(60_000); f.w.note('GET /api/me', 200, 1);
    assert.equal(f.alerts.length, told, `${count} requests of ${ms} ms`);
  }
  // After a start every client is answered 503 starting: those minutes are not told, the ones after are.
  f = watch({ graceMs: 120_000, refusedMax: 5 });
  for (let minute = 0; minute < 2; minute++) { for (let i = 0; i < 10; i++) f.w.note('GET /api/tasks', 503, 1); f.tick(60_000); }
  f.w.note('GET /api/me', 200, 1);
  assert.equal(f.alerts.length, 0);
  for (let i = 0; i < 10; i++) f.w.note('GET /api/tasks', 503, 1);
  f.tick(60_000); f.w.note('GET /api/me', 200, 1);
  assert.equal(f.alerts.length, 1);

  // A failing alert does not stop the count.
  let calls = 0, now = 0;
  const w = new RequestWatch({ now: () => now, alert: () => { calls++; throw new Error('down'); }, refusedMax: 1, graceMs: 0 });
  for (let round = 0; round < 2; round++) { w.note('GET /api/todos', 503, 1); now += 60_000; w.note('GET /api/todos', 503, 1); }
  assert.equal(calls, 2);
});
