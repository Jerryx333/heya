// fetch stays on HTTP/1.1: a request aborted while its body waits
// on the peer's flow control must not stop the event loop (nodejs/node#67363).
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, fork } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createSecureServer } from 'node:http2';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const child = fileURLToPath(new URL('./fixtures/http1-abort-child.ts', import.meta.url));

// A server that speaks both protocols, grants a 1 KiB window and reads nothing for 1.5 s: the
// client's 4 KB body is still queued when it aborts at 600 ms, and window arrives afterwards.
async function run(t: TestContext, mode: 'fix' | 'raw') {
  const dir = mkdtempSync(join(tmpdir(), 'heya-http1-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', join(dir, 'key.pem'), '-out', join(dir, 'cert.pem'), '-days', '1', '-subj', '/CN=127.0.0.1'], { stdio: 'ignore' });
  const server = createSecureServer({ allowHTTP1: true, settings: { initialWindowSize: 1024 }, key: readFileSync(join(dir, 'key.pem')), cert: readFileSync(join(dir, 'cert.pem')) });
  const protocols = new Set<string>();
  server.on('secureConnection', socket => { protocols.add(String(socket.alpnProtocol)); socket.on('error', () => {}); });
  server.on('session', session => session.on('error', () => {}));
  server.on('request', (request, response) => {
    request.on('error', () => {}); response.on('error', () => {});
    setTimeout(() => { request.resume(); request.on('end', () => { try { response.end('{}'); } catch { /* reset */ } }); }, 1_500);
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const client = fork(child, [String((server.address() as AddressInfo).port), mode], { stdio: 'ignore' });
  t.after(() => { client.kill('SIGKILL'); server.close(); });
  let lastTick = Date.now(), silent = 0, rss = 0;
  client.on('message', () => { lastTick = Date.now(); });
  const started = Date.now();
  while (Date.now() - started < 4_000) {
    await new Promise(resolve => setTimeout(resolve, 100));
    silent = Math.max(silent, Date.now() - lastTick);
    rss = Math.max(rss, Number(execFileSync('ps', ['-o', 'rss=', '-p', String(client.pid)]).toString().trim() || 0) / 1024);
    if (rss > 800) break; // a runaway grows about a gigabyte a second: stop it here
  }
  client.kill('SIGKILL');
  return { protocols: [...protocols], silent, rss };
}

test('an aborted upload over the pinned HTTP/1.1 dispatcher leaves the event loop running', { timeout: 30_000 }, async t => {
  const seen = await run(t, 'fix');
  assert.deepEqual(seen.protocols, ['http/1.1']);
  assert.ok(seen.silent < 1_500, `event loop silent for ${seen.silent} ms`);
  assert.ok(seen.rss < 400, `client grew to ${Math.round(seen.rss)} MiB`);
});

// What the pin is for, kept runnable: on a Node without nodejs/node#67372 the same abort over
// HTTP/2 stops the loop. When this starts failing the Node in use is fixed and the pin can go.
test('without the pin the same abort over HTTP/2 stops the event loop (Node defect)', { timeout: 30_000, skip: process.env.HEYA_TEST_HEAVY !== '1' }, async t => {
  const seen = await run(t, 'raw');
  assert.deepEqual(seen.protocols, ['h2']);
  assert.ok(seen.silent >= 1_500 || seen.rss > 800, `silent ${seen.silent} ms, ${Math.round(seen.rss)} MiB`);
});
