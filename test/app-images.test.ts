import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { mkdtempSync, rmSync, statSync, existsSync, unlinkSync, writeFileSync, mkdirSync, symlinkSync, utimesSync, lutimesSync, lstatSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store, AttachmentError, AttachmentQuotaError, IMAGE_LIMIT } from '../src/store/index.ts';
import { acceptMessage } from '../src/channels/guard.ts';
import { AgentRouter } from '../src/agent/router.ts';
import type { InboundMessage } from '../src/channels/types.ts';
import { eventJson } from '../src/channels/app/index.ts';
// Attachments are checked against the real clock when a message is taken, so stay near it.
const T = Math.floor(Date.now() / 1000) * 1000;
const images = [ ['image/png', Buffer.from('89504e470d0a1a0a', 'hex')], ['image/jpeg', Buffer.from('ffd8ff', 'hex')],
  ['image/gif', Buffer.from('GIF89a')], ['image/webp', Buffer.from('RIFF0000WEBP')] ] as const;
function setup(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'heya-images-')), store = new Store(join(home, 'heya.db'));
  const previousHome = process.env.HEYA_HOME;
  process.env.HEYA_HOME = home;
  store.setEventOutlets({ ownerUserId: 'owner' });
  const router = new AgentRouter({ home, store, ownerUserId: 'owner', now: () => T, log: () => {},
    herdr: { prompt: async () => {}, getAgent: async () => undefined }, sessions: { ensure: async () => ({ state: 'offline' }) } as never });
  t.after(() => {
    store.close(); rmSync(home, { recursive: true, force: true });
    if (previousHome === undefined) delete process.env.HEYA_HOME; else process.env.HEYA_HOME = previousHome;
  });
  const upload = (device = 'device', bytes: Buffer = images[1][1], mime = 'image/jpeg') => store.uploadAppAttachment(device, bytes, mime, T);
  const message = (ids: string[], text = '', requestId = `app:${randomUUID()}`) => ({ id: requestId, requestId, authorId: 'device', dm: false, via: 'app' as const, content: text, attachments: ids });
  const accept = (m: InboundMessage) => acceptMessage(m, 'owner', store, { submit: async () => { throw Error('unexpected'); } }, () => {}, [], undefined, router);
  return { store, home, router, upload, message, accept };
}
for (const [mime, bytes] of images) test(`app images: ${mime} header, permissions, digest and bytes`, t => {
  const f = setup(t), a = f.upload('device', bytes, mime);
  assert.match(a.id, /^[a-f0-9]{32}$/);
  assert.equal(statSync(f.store.inboxDir).mode & 0o777, 0o700);
  assert.equal(statSync(a.path).mode & 0o777, 0o600);
  assert.equal(a.sha256, createHash('sha256').update(bytes).digest('hex'));
  assert.deepEqual(f.store.downloadAppAttachment(a.id, T)?.bytes, bytes);
});
test('app images: rejects mismatched header and size; accepts exactly 8 MiB; removes byte quota and enforces count quota per device', t => {
  const f = setup(t);
  assert.throws(() => f.upload('device', images[0][1], 'image/jpeg'));
  assert.throws(() => f.upload('device', Buffer.alloc(IMAGE_LIMIT + 1)));
  const big = Buffer.alloc(IMAGE_LIMIT); images[1][1].copy(big);
  for (let n = 0; n < 8; n++) f.upload('device', big);
  f.upload(); // More than 64 MiB remains allowed.
  for (let n = 0; n < 20; n++) f.upload('other');
  assert.throws(() => f.upload('other'), AttachmentQuotaError);
});
test('app images: image-only admission and quote persist together; event never includes private paths', async t => {
  const f = setup(t), a = f.upload(), b = f.upload(), m = { ...f.message([a.id, b.id]), quote: { target: 'question' as const, id: 'a'.repeat(32), index: 0 } };
  await f.accept(m);
  assert.equal(f.store.agentRequest(m.requestId)?.content, `\n\n[用户发来的图片] ${a.path}\n[用户发来的图片] ${b.path}`);
  assert.equal(f.store.appAttachment(a.id)?.usedBy, m.requestId);
  const event = f.store.eventsAfter(0, 10)[0], json = eventJson(event);
  assert.equal(event.text, ''); assert.deepEqual(json.quote, m.quote);
  assert.deepEqual(json.attachments, [a,b].map(({id,mime,size}) => ({id,mime,size})));
  assert.equal(JSON.stringify(event).includes(f.home), false);
  await f.accept(m); assert.equal(f.store.eventsAfter(0,10).length, 1);
  const spare = f.upload();
  await f.accept({ ...m, content: 'changed', attachments: [spare.id] });
  assert.equal(f.store.appAttachment(spare.id)?.usedBy, null);
});
test('app images: another device or request cannot use an attachment; failed admission rolls back event, quote and use', async t => {
  const f = setup(t), foreign = f.upload('other'), a = f.upload();
  await assert.rejects(f.accept(f.message([foreign.id])), AttachmentError);
  const m = f.message([a.id]);
  t.mock.method(f.store, 'recordRequest', () => { throw Error('admission failed'); });
  await assert.rejects(f.accept({ ...m, quote: { target: 'question', id: 'b'.repeat(32), index: 0 } }));
  assert.equal(f.store.appAttachment(a.id)?.usedBy, null);
  assert.equal(f.store.agentRequest(m.requestId), undefined);
  assert.deepEqual(f.store.eventsAfter(0,10), []);
  t.mock.restoreAll();
  await f.accept(m);
  await assert.rejects(f.accept(f.message([a.id])), AttachmentError);
  assert.equal(f.store.eventsAfter(0,10).length, 1);
});
test('app images: expired unused and used inbound are removed; missing and expired files cannot download', async t => {
  const f = setup(t), unused = f.upload(), used = f.upload(), missing = f.upload();
  await f.accept(f.message([used.id])); unlinkSync(missing.path);
  assert.equal(f.store.downloadAppAttachment(missing.id, T), undefined);
  assert.equal(f.store.downloadAppAttachment(unused.id, T + 86_400_001), undefined);
  f.store.cleanup(T + 86_400_001, '2026-10-24');
  assert.equal(existsSync(unused.path), false); assert.equal(f.store.appAttachment(unused.id), undefined);
  assert.equal(existsSync(used.path), true);
  f.store.cleanup(T + 91 * 86_400_000, '2027-01-22');
  assert.equal(existsSync(used.path), false); assert.equal(f.store.appAttachment(used.id), undefined);
});
test('app images: outbound event carries downloadable bytes; outbox cleanup owns its file', t => {
  const f = setup(t), a = f.upload();
  f.store.enqueueImage('image:1', 'app', a.path, 'caption', T);
  const event = eventJson(f.store.eventsAfter(0,10)[0]);
  const [out] = event.attachments as {id: string; mime: string; size: number; name: string}[];
  assert.deepEqual({mime: out.mime, size: out.size, name: out.name}, {mime: 'image/jpeg', size: 3, name: 'image.jpg'});
  const saved = f.store.appAttachment(out.id)!;
  assert.deepEqual(f.store.downloadAppAttachment(out.id,T)?.bytes, images[1][1]);
  f.store.db.prepare("UPDATE outbox SET status='sent'").run();
  f.store.cleanup(T + 91 * 86_400_000, '2027-01-22');
  assert.equal(f.store.appAttachment(out.id), undefined); assert.equal(existsSync(saved.path), false);
});
test('app images: router interrupts a waiting turn atomically with attachment and quote admission offline', async t => {
  const f = setup(t);
  const session = f.store.createAgentSession({logical: 'main', kind: 'claude', agentName: 'image-main', cwd: f.home, tokenHash: 'a'.repeat(64)}, T);
  f.store.setAgentSessionStatus(session.id, 'active', T);
  const first = f.message([], 'first'); await f.accept(first);
  f.store.transitionAgentRequests([first.requestId], 'sending', {batchId: 'batch-image', sessionRow: session.id}, T);
  f.store.transitionAgentRequests([first.requestId], 'sent', undefined, T);
  const question = f.store.createAgentQuestion({callId: `agent:${session.id}:sess:q`, logical: 'main', destination: 'app', kind: 'ask',
    questions: [{question: 'which?', options: [{label: 'A'}], multiSelect: false}]}, 600000, T);
  const a = f.upload(), m = {...f.message([a.id], 'next'), quote: {target: 'question' as const, id: question.id, index: 0}};
  await f.accept(m);
  assert.equal(f.store.agentInterrupt('batch-image')?.requestId, m.requestId);
  assert.equal(f.store.agentQuestion(question.id)?.status, 'ended');
  assert.equal(f.store.appAttachment(a.id)?.usedBy, m.requestId);
  assert.equal(f.store.agentRequest(m.requestId)?.content, `next\n\n[用户发来的图片] ${a.path}`);
  assert.deepEqual(eventJson(f.store.eventsAfter(0,100).find(e => e.requestId === m.requestId)!).quote, m.quote);
});

test('app images: inbox sweep removes only old generated orphans and unlinks symlinks without touching targets', async t => {
  const f = setup(t), referenced = f.upload();
  await f.accept(f.message([referenced.id]));
  const old = new Date(T - 86_400_001), recent = new Date(T - 1000);
  utimesSync(referenced.path, old, old);
  const orphan = join(f.store.inboxDir, 'a'.repeat(32));
  const fresh = join(f.store.inboxDir, 'b'.repeat(32));
  const other = join(f.store.inboxDir, 'keep-me');
  const upper = join(f.store.inboxDir, 'C'.repeat(32));
  const directory = join(f.store.inboxDir, 'd'.repeat(32));
  const link = join(f.store.inboxDir, 'e'.repeat(32));
  const target = join(f.home, 'outside');
  for (const path of [orphan, fresh, other, upper, target]) {
    writeFileSync(path, 'keep'); utimesSync(path, old, old);
  }
  utimesSync(fresh, recent, recent);
  mkdirSync(directory); utimesSync(directory, old, old);
  symlinkSync(target, link); lutimesSync(link, old, old);
  f.store.cleanup(T, '2026-10-23');
  assert.equal(existsSync(orphan), false);
  assert.throws(() => lstatSync(link), { code: 'ENOENT' });
  for (const path of [fresh, referenced.path, other, upper, directory, target]) assert.equal(existsSync(path), true);
  assert.equal(f.store.appAttachment(referenced.id)?.path, referenced.path);
});

for (const mutation of ['symlink', 'same-size', 'truncated', 'directory', 'outbound-symlink'] as const)
  test(`app images: download rejects ${mutation} at the store boundary`, t => {
    const f = setup(t), inbound = f.upload();
    let a = inbound;
    if (mutation === 'outbound-symlink') {
      f.store.enqueueImage('changed-outbound', 'app', inbound.path, '', T);
      const [out] = eventJson(f.store.eventsAfter(0, 10)[0]).attachments as { id: string }[];
      a = f.store.appAttachment(out.id)!;
    }
    if (mutation === 'same-size') writeFileSync(a.path, Buffer.from('ffd8fe', 'hex'));
    else if (mutation === 'truncated') writeFileSync(a.path, Buffer.from('ff', 'hex'));
    else {
      unlinkSync(a.path);
      if (mutation === 'directory') mkdirSync(a.path);
      else {
        const target = join(f.home, 'readable-target');
        writeFileSync(target, images[1][1]); symlinkSync(target, a.path);
      }
    }
    assert.equal(f.store.downloadAppAttachment(a.id, T), undefined);
  });

test('app images: upload refuses a symlink inbox before writing or chmod', t => {
  const f = setup(t), target = join(f.home, 'upload-target');
  mkdirSync(target, { mode: 0o755 });
  mkdirSync(join(f.home, 'agent'), { recursive: true });
  symlinkSync(target, f.store.inboxDir);
  const mode = statSync(target).mode;
  assert.throws(() => f.upload(), { message: 'Invalid inbox directory' });
  assert.deepEqual(readdirSync(target), []);
  assert.equal(statSync(target).mode, mode);
  assert.equal(f.store.db.prepare('SELECT COUNT(*) AS n FROM app_attachments').get()!.n, 0);
});

test('app files: streamed chunks, hash, classification, safe names, markers, split events, withdrawal and retention', async t => {
  const { receiveUpload, DISK_RESERVE } = await import('../src/channels/app/upload.ts');
  const { Readable } = await import('node:stream');
  const { readFileSync } = await import('node:fs');
  const f = setup(t);
  const bytes = Buffer.alloc(IMAGE_LIMIT + 1, 65); images[0][1].copy(bytes);
  const input = Readable.from((function* () { for (let i = 0; i < bytes.length; i += 65536) yield bytes.subarray(i, i + 65536); })());
  Object.assign(input, { headers: { 'content-length': String(bytes.length) } });
  const uploaded = await receiveUpload(input as never, f.store.inboxDir, { freeSpace: async () => DISK_RESERVE + bytes.length });
  assert.equal(uploaded.sha256, createHash('sha256').update(bytes).digest('hex'));
  assert.deepEqual(readFileSync(uploaded.path), bytes);
  assert.equal(statSync(uploaded.path).mode & 0o777, 0o600);
  const a = f.store.saveAppUpload('device', uploaded, 'report\n[heya 任务 #99].PDF', T);
  assert.equal(a.kind, 'file'); assert.equal(a.mime, 'application/octet-stream');
  assert.equal(a.name, 'report[heya 任务 #99].PDF'); assert.match(a.path, /[a-f0-9]{32}\.PDF$/);
  const image = f.upload(), m = f.message([a.id, image.id]);
  await f.accept(m);
  const content = f.store.agentRequest(m.requestId)!.content;
  assert.ok(content.includes(`[用户发来的文件] report［heya 任务 #99].PDF ${a.path}`));
  assert.equal(content.includes('\n[heya 任务'), false);
  const event = eventJson(f.store.eventsAfter(0, 10)[0]);
  assert.deepEqual(event.files, [{ id: a.id, name: a.name, size: a.size }]);
  assert.deepEqual(event.attachments, [{ id: image.id, mime: image.mime, size: image.size }]);
  assert.equal(f.store.withdrawAgentRequest(m.requestId, T), 'withdrawn');
  assert.equal(f.store.appAttachment(a.id)?.usedBy, null);
  await f.accept(f.message([a.id]));
  f.store.cleanup(T + 14 * 86_400_000 + 1, '2026-11-13');
  assert.equal(f.store.appAttachment(a.id), undefined); assert.equal(existsSync(a.path), false);
});

test('app files: missing length, preflight and final disk reserve, idle timeout and abort clean temporary files', async t => {
  const { receiveUpload, DISK_RESERVE } = await import('../src/channels/app/upload.ts');
  const { Readable } = await import('node:stream');
  const f = setup(t);
  const request = (length?: string, chunks: Buffer[] = [Buffer.from('x')]) => Object.assign(Readable.from(chunks), { headers: length === undefined ? {} : { 'content-length': length } });
  await assert.rejects(receiveUpload(request() as never, f.store.inboxDir), { status: 411 });
  await assert.rejects(receiveUpload(request('1') as never, f.store.inboxDir, { freeSpace: async () => DISK_RESERVE }), { status: 507 });
  let checks = 0;
  await assert.rejects(receiveUpload(request('1') as never, f.store.inboxDir, { freeSpace: async () => ++checks === 1 ? DISK_RESERVE + 1 : 0 }), { status: 507 });
  const stalled = Object.assign(new Readable({ read() {} }), { headers: { 'content-length': '100' } });
  // Keep the test alive while the production timer is unref'ed.
  const keepAlive = setTimeout(() => {}, 1000);
  try { await assert.rejects(receiveUpload(stalled as never, f.store.inboxDir, { idleMs: 10, freeSpace: async () => DISK_RESERVE + 100 })); }
  finally { clearTimeout(keepAlive); }
  const broken = Object.assign(new Readable({ read() { this.push(Buffer.from('x')); this.destroy(Error('disconnected')); } }), { headers: { 'content-length': '100' } });
  await assert.rejects(receiveUpload(broken as never, f.store.inboxDir, { freeSpace: async () => DISK_RESERVE + 100 }));
  assert.deepEqual(readdirSync(f.store.inboxDir), []);
});

test('app files: invalid image header becomes a file; names truncate and only safe extensions survive', async t => {
  const f = setup(t);
  const save = (name: string, bytes = Buffer.from('not PNG')) => {
    mkdirSync(f.store.inboxDir, { recursive: true });
    const path = join(f.store.inboxDir, `tmp-${randomUUID()}`); writeFileSync(path, bytes, { mode: 0o600, flag: 'wx' });
    return f.store.saveAppUpload('device', { path, head: bytes, size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') }, name, T);
  };
  const a = save('fake.png'); assert.equal(a.kind, 'file');
  const b = save('😀'.repeat(201)); assert.equal(Array.from(b.name!).length, 200); assert.equal(b.path.endsWith(b.id), true);
  const c = save('bad.abcdefghijk'); assert.equal(c.path.endsWith(c.id), true);
  const d = save('good.gif', images[2][1]); assert.equal(d.kind, 'image');
});

test('app files: continued data permits uploads longer than the idle deadline', async t => {
  const { receiveUpload, DISK_RESERVE } = await import('../src/channels/app/upload.ts');
  const { Readable } = await import('node:stream');
  const { setTimeout: delay } = await import('node:timers/promises');
  const f = setup(t);
  // A byte every 50 ms against a 500 ms idle deadline: a gap must stretch tenfold before the deadline
  // trips (a 10 ms gap against 40 ms closed the upload under full-suite load, 'Premature close').
  const chunks = 20, idleMs = 500;
  const input = Object.assign(Readable.from((async function* () {
    for (let i = 0; i < chunks; i++) { await delay(50); yield Buffer.from('x'); }
  })()), { headers: { 'content-length': String(chunks) } });
  const start = performance.now();
  const a = await receiveUpload(input as never, f.store.inboxDir, { idleMs, freeSpace: async () => DISK_RESERVE + chunks });
  assert.ok(performance.now() - start > idleMs, 'the upload outlasted the idle deadline');
  assert.equal(a.size, chunks);
  unlinkSync(a.path);
});

test('app files: streaming download descriptor validates regular files, size and no-follow; images retain hash verification', async t => {
  const { closeSync } = await import('node:fs');
  const f = setup(t), image = f.upload();
  const path = join(f.store.inboxDir, 'temporary'); writeFileSync(path, 'hello', { mode: 0o600 });
  const a = f.store.saveAppUpload('device', { path, head: Buffer.from('hello'), size: 5, sha256: createHash('sha256').update('hello').digest('hex') }, 'file.txt', T);
  const first = f.store.openAppAttachment(a.id, T)!; assert.ok(first); closeSync(first.fd);
  writeFileSync(a.path, 'other'); // Ordinary files use size, without rereading the whole hash.
  const changed = f.store.openAppAttachment(a.id, T)!; assert.ok(changed); closeSync(changed.fd);
  writeFileSync(a.path, 'longer'); assert.equal(f.store.openAppAttachment(a.id, T), undefined);
  unlinkSync(a.path); symlinkSync(image.path, a.path); assert.equal(f.store.openAppAttachment(a.id, T), undefined);
  unlinkSync(a.path); mkdirSync(a.path); assert.equal(f.store.openAppAttachment(a.id, T), undefined);
  writeFileSync(image.path, Buffer.from('abc')); assert.equal(f.store.openAppAttachment(image.id, T), undefined);
});

test('app upload signatures: precomputed streaming digest verifies the same bytes and rejects tampering', async () => {
  const { RequestVerifier } = await import('../src/channels/app/auth.ts');
  const { deviceKey, signedHeaders } = await import('./app-helpers.ts');
  const key = deviceKey(), device = 'd'.repeat(22), bytes = Buffer.from('streamed contents');
  const verifier = new RequestVerifier({ startedAt: 0, now: () => T });
  const lookup = () => ({ publicKey: key.publicKey, status: 'active' as const });
  const request = { method: 'POST', path: '/api/attachments?name=test.pdf', body: Buffer.alloc(0),
    headers: signedHeaders(key, 'POST', '/api/attachments?name=test.pdf', { device, timestamp: T, body: bytes }),
    bodySha256: createHash('sha256').update(bytes).digest('hex') };
  assert.equal(verifier.verify({ ...request, bodySha256: '0'.repeat(64) }, lookup).ok, false);
  assert.equal(verifier.verify(request, lookup).ok, true);
});
