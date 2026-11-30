import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { EventEmitter } from 'node:events';
import { syncBuiltinESMExports } from 'node:module';
import { pluginProxy } from '../src/channels/app/plugins.ts';
import type { AppRequest, AppResponse } from '../src/channels/app/http.ts';
import { notifyCircle } from '../src/channels/app/notify.ts';
import { rememberSecret } from '../src/security/redact.ts';
import { AppChannel } from '../src/channels/app/index.ts';

test('proxy consumes valid signals, drops malformed signals, and hides every signal header', async t => {
  let header = 'active=1; day=20261111; today=13; streak=5';
  const report: unknown[] = [];
  t.mock.method(http, 'request', (_options: unknown, receive: (incoming: unknown) => void) => {
    const outgoing = new EventEmitter() as EventEmitter & { setTimeout: () => void; end: () => void };
    outgoing.setTimeout = () => {};
    outgoing.end = () => {
      const incoming = Object.assign(new EventEmitter(), { statusCode: 200, headers: { 'x-heya-signal': header, 'content-type': 'application/json' } });
      receive(incoming);
      incoming.emit('data', Buffer.from('{}')); incoming.emit('end');
    };
    return outgoing;
  });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  const request = { method: 'GET', path: '/api/plugins/notes/x', pathname: '/api/plugins/notes/x', headers: {}, body: Buffer.alloc(0) } as AppRequest;
  let headers: Record<string, string> = {};
  const response = { raw: { writeHead(status: number, h: Record<string, string>) { assert.equal(status, 200); headers = h; }, end() {} }, error() { assert.fail('unexpected error'); } } as unknown as AppResponse;
  const run = () => pluginProxy([{ name: 'notes', url: 'http://127.0.0.1:9' }], request, response, new AbortController().signal, (name, signal) => report.push({ name, signal }));
  await run();
  assert.deepEqual(report, [{ name: 'notes', signal: { active: 1, day: 20261111, today: 13, streak: 5 } }]);
  assert.equal(headers['x-heya-signal'], undefined);
  header += ';text=private-course'; await run(); assert.equal(report.length, 1);
  assert.ok(!JSON.stringify(report).includes('private-course'));
});

test('circle NotifyHub payload uses configured source and redacts secrets; fallback broadcasts notice', async t => {
  const payloads: any[] = [], logs: string[] = [];
  t.mock.method(globalThis, 'fetch', async (_url: unknown, init: RequestInit) => {
    payloads.push(JSON.parse(String(init.body))); return new Response(null, { status: 204 });
  });
  const secret = 'fake-circle-secret-4bca'; rememberSecret(secret);
  notifyCircle({ url: 'http://127.0.0.1:9', source: 'heya', recipients: ['test-recipient'] }, { title: '写笔记', body: `小王 开始写笔记了 ${secret}`, now: 123 }, line => logs.push(line));
  for (let i = 0; i < 10; i++) await Promise.resolve();
  assert.equal(payloads[0].event_type, 'heya.circle');
  assert.ok(payloads[0].message.summary.startsWith('小王 开始写笔记了'));
  assert.ok(!JSON.stringify(payloads).includes(secret)); assert.ok(!logs.join('').includes(secret));
  assert.equal(payloads[0].message.headline, '写笔记');
  assert.deepEqual(payloads[0].audience.recipient_keys, ['test-recipient']); assert.deepEqual(logs, []);
  const frames: unknown[] = [];
  AppChannel.prototype.notifyCircle.call({ options: { config: {} }, hub: { broadcast: (frame: unknown) => frames.push(frame) } } as unknown as AppChannel, '写笔记', '小王 开始写笔记了');
  assert.deepEqual(frames, [{ event: 'notice', data: { title: '写笔记', body: '小王 开始写笔记了' } }]);
});
