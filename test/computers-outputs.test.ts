import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import childProcess, { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { reportOutputs } from '../src/computers/report-outputs.ts';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { Writable } from 'node:stream';
import { Store, appCodeHash } from '../src/store/index.ts';
import { Handoff } from '../src/computers/handoff.ts';
import { buildGuard } from '../src/agent/guard.ts';
import { taskReportText } from '../src/agent/tasks.ts';
import { due, fits, BATCH_BYTES, type Envelope } from '../src/computers/outbox.ts';
import { OUTPUT_BYTES, outputZip } from '../src/computers/output-zip.ts';
import { mirrorOutputs, mirroredOutput, resolveOutput, OUTPUT_CACHE_BYTES, OUTPUT_CACHE_ENTRIES } from '../src/store/outputs.ts';
import { taskOutputs } from '../src/channels/app/pages.ts';
import { AppChannel } from '../src/channels/app/index.ts';
import { RequestVerifier, fingerprint } from '../src/channels/app/auth.ts';
import type { AppHandler, AppResponse } from '../src/channels/app/http.ts';
import { deviceKey, signedHeaders } from './app-helpers.ts';

function pair(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'heya-outputs-')), ah = join(root, 'a'), bh = join(root, 'b');
  mkdirSync(ah); mkdirSync(bh);
  const a = new Store(join(ah, 'heya.db')), b = new Store(join(bh, 'heya.db'));
  for (const store of [a, b]) store.setEventOutlets({ ownerUserId: 'owner' });
  const logs: string[] = [];
  const base = { now: () => 1000, kinds: ['claude'], log: (line: string) => logs.push(line), outlet: () => 'app', poke: () => {}, taskAction: async () => {},
    policy: () => buildGuard({}, [], 60_000), send: async () => [] };
  const ha = new Handoff({ ...base, store: a, heyaHome: ah, taskDir: () => ah, nameOf: () => 'Work Mac' });
  const heyaHome = join(bh, '.heya-peer'); mkdirSync(heyaHome);
  const hb = new Handoff({ ...base, store: b, heyaHome, home: bh, taskDir: () => bh });
  b.taskReportRelays.add(hb.relay.bind(hb));
  const task = a.createAgentTask({ title: '成果', cwd: ah, kind: 'claude', model: null, effort: null, outlet: 'app', machine: 'peer:B' }, () => '写文件', 1000);
  ha.forward(task);
  hb.inbox('A', { envelopes: due(a.db, 'B') });
  const hosted = b.openAgentTasks()[0]!;
  assert.ok(hosted);
  let n = 0;
  const relay = (text: string) => {
    const source = `report-${++n}`;
    b.reportAgentTask(source, [], hosted.id, taskReportText(hosted, 'report', text), 'answered', 1000 + n);
    return due(b.db, 'A').find(e => e.kind === 'report' && e.source === source)!;
  };
  const key = deviceKey(), device = 'abcdefghijklmnopqrstuv';
  a.createAppPairing(appCodeHash('test-code'), 2000, 1000);
  a.claimAppPairing(appCodeHash('test-code'), { id: device, name: 'Mac', publicKey: key.publicKey, fingerprint: fingerprint(key.publicKey) }, 1000);
  a.setAppDeviceStatus(device, 'active');
  const channel = new AppChannel({ store: a, config: { port: 0 }, now: () => 1000, startedAt: -120000, timezone: 'UTC' });
  const app = channel as unknown as { verifier: RequestVerifier; handle: AppHandler };
  app.verifier = new RequestVerifier({ now: () => 1000, startedAt: -120000 });
  const fetch = async (file: string) => {
    const path = `/api/outputs/file?path=${encodeURIComponent(file)}`, url = new URL(path, 'http://test'), chunks: Buffer[] = [];
    let status = 0;
    const raw = new Writable({ write(chunk, _encoding, done) { chunks.push(Buffer.from(chunk)); done(); } }) as Writable & { writeHead: (code: number) => void };
    raw.writeHead = code => { status = code; };
    const response = { raw, error(code: number) { status = code; }, json(code: number) { status = code; } } as unknown as AppResponse;
    await app.handle({ method: 'GET', path, pathname: url.pathname, query: url.searchParams, via: 'local', remoteAddress: '127.0.0.1',
      headers: signedHeaders(key, 'GET', path, { device, timestamp: 1000, body: '' }), body: Buffer.from('') }, response, new AbortController().signal);
    return { status, body: Buffer.concat(chunks) };
  };
  t.after(async () => { await ha.tick(); await hb.tick(); channel.stop(); a.close(); b.close(); rmSync(root, { recursive: true, force: true }); });
  const apply = (e: Envelope) => { assert.ok((ha.inbox('B', { envelopes: [e] }).body as { stored: string[] }).stored.includes(e.id)); };
  return { a, b, ha, ah, bh, heyaHome, logs, task, hosted, relay, apply, fetch, agent: join(ah, 'agent') };
}
function file(path: string, text = '原内容\n') { mkdirSync(join(path, '..'), { recursive: true }); writeFileSync(path, text); return path; }
function largeFile(path: string, size: number) { file(path, ''); truncateSync(path, size); return path; }

test('a/e/g: relay file → origin mirror → list and signed GET, including after taking task home; local unchanged', async t => {
  const f = pair(t), path = file(join(f.bh, 'Documents', '报告.md'));
  const e = f.relay(`成果：${path}`);
  assert.equal((e.outputs as any[])[0].data, Buffer.from('原内容\n').toString('base64'));
  rmSync(path); // The two real computers do not share their producer filesystem.
  f.apply(e);
  assert.equal(readFileSync(mirroredOutput(f.agent, 'peer:B', path, f.task.id)!, 'utf8'), '原内容\n');
  const output = taskOutputs(f.a)[0]!;
  assert.equal(output.path, path); assert.equal(output.missing, undefined); assert.equal(output.size, 10);
  assert.deepEqual(await f.fetch(path), { status: 200, body: Buffer.from('原内容\n') });
  f.a.prepare('UPDATE agent_tasks SET machine=NULL WHERE id=?').run(f.task.id);
  assert.equal(taskOutputs(f.a)[0]!.missing, undefined);
  assert.equal((await f.fetch(path)).body.toString(), '原内容\n');
  file(path, '本机版本');
  assert.equal((await f.fetch(path)).body.toString(), '本机版本');
});

test('b: a directory is carried with its parent, downloaded as ZIP, and replaced without leftover children', async t => {
  const f = pair(t), folder = join(f.bh, 'Documents', '文件夹');
  file(join(folder, 'sub', 'a.txt'), 'hello'); mkdirSync(join(folder, 'empty'));
  const e = f.relay(`成果：${folder}`);
  assert.ok((e.outputs as any[])[0]?.data);
  rmSync(folder, { recursive: true }); f.apply(e);
  assert.equal(taskOutputs(f.a)[0]!.folder, true);
  const response = await f.fetch(folder);
  assert.equal(response.status, 200);
  const entries = outputZip(response.body, basename(folder));
  assert.equal(entries.find(e => e.path === '文件夹/sub/a.txt')?.data?.toString(), 'hello');
  file(join(folder, 'new.txt'), 'new');
  const next = f.relay(`成果：${folder}`); rmSync(folder, { recursive: true }); f.apply(next);
  const mirror = mirroredOutput(f.agent, 'peer:B', folder, f.task.id)!;
  assert.equal(existsSync(join(mirror, 'sub/a.txt')), false); assert.equal(readFileSync(join(mirror, 'new.txt'), 'utf8'), 'new');
  f.apply(next); // redelivery is harmless
});

test('c: over the actual single-item limit carries metadata only, displays computer and invalidates an old mirror', async t => {
  const f = pair(t), path = file(join(f.bh, 'big.bin'));
  f.apply(f.relay(`成果：${path}`));
  largeFile(path, OUTPUT_BYTES + 1);
  const e = f.relay(`成果：${path}`), item = (e.outputs as any[])[0];
  assert.equal(item.data, undefined); assert.equal(item.reason, 'too-large'); assert.equal(item.size, OUTPUT_BYTES + 1);
  rmSync(path); f.apply(e);
  assert.equal(existsSync(mirroredOutput(f.agent, 'peer:B', path, f.task.id)!), false);
  const output = taskOutputs(f.a)[0]!;
  assert.deepEqual([output.missing, output.reason, output.elsewhere, output.size], [true, 'too-large', 'Work Mac', OUTPUT_BYTES + 1]);
  assert.equal((await f.fetch(path)).status, 404);
  f.a.prepare('UPDATE agent_tasks SET machine=NULL WHERE id=?').run(f.task.id);
  assert.equal(taskOutputs(f.a)[0]!.reason, 'too-large');
});

test('d: private, missing, outside-home, private image, directory members and links never carry contents or metadata', t => {
  const f = pair(t), secret = file(join(f.bh, '.ssh', 'x.png'), 'fake-secret');
  const alias = join(f.bh, 'alias.png'); symlinkSync(secret, alias);
  const dir = join(f.bh, 'bundle'); mkdirSync(dir); symlinkSync(secret, join(dir, 'link'));
  const outside = file(join(f.ah, 'outside.txt')), token = file(join(f.bh, '.aws', 'credentials'), 'fake-secret');
  for (const path of [secret, alias, dir, outside, token, join(f.bh, '.ssh'), join(f.bh, 'missing')]) {
    const e = f.relay(`成果：${path}`);
    assert.deepEqual(e.outputs, [], path); assert.deepEqual(e.images, [], path);
    assert.ok(!JSON.stringify(e).includes(Buffer.from('fake-secret').toString('base64')));
  }
});

test('f: traversal paths, machine names, existing mirror links and ZIP links are refused', t => {
  const f = pair(t), path = join(f.bh, 'ok.txt'), data = Buffer.from('x').toString('base64');
  for (const bad of [`${f.bh}/../escape`, '/a/./b', '/a/../../escape']) {
    mirrorOutputs(f.agent, 'peer:B', 'Mac', [{ path: bad, size: 1, folder: false, data }], 1000, f.task.id);
    assert.equal(mirroredOutput(f.agent, 'peer:B', bad, f.task.id), undefined);
  }
  assert.equal(mirroredOutput(f.agent, '../escape', path, f.task.id), undefined);
  const mirror = mirroredOutput(f.agent, 'peer:B', path, f.task.id)!;
  mkdirSync(join(mirror, '..'), { recursive: true });
  const outside = file(join(f.ah, 'outside.txt'), 'keep'); symlinkSync(outside, mirror);
  mirrorOutputs(f.agent, 'peer:B', 'Mac', [{ path, size: 1, folder: false, data }], 1000, f.task.id);
  assert.equal(readFileSync(outside, 'utf8'), 'keep');
  const folder = join(f.bh, 'bundle'); mkdirSync(folder); symlinkSync(outside, join(folder, 'link'));
  const zip = execFileSync('/usr/bin/ditto', ['-c', '-k', '--keepParent', '--norsrc', folder, '-']);
  assert.throws(() => outputZip(zip, 'bundle'), /unsafe/);
  const corrupt = Buffer.from(zip);
  const offset = corrupt.indexOf(Buffer.from('bundle/link')); corrupt.write('../outside!', offset, 'utf8');
  assert.throws(() => outputZip(corrupt, 'bundle'));
});

test('files and images share the actual base64 envelope budget, with images first', t => {
  const f = pair(t);
  const image = largeFile(join(f.bh, 'image.png'), 6 * 1024 * 1024);
  const first = largeFile(join(f.bh, 'first.bin'), 9 * 1024 * 1024), second = largeFile(join(f.bh, 'second.bin'), 9 * 1024 * 1024);
  const e = f.relay(`图片 ${image}\n成果：${first}\n成果：${second}`), items = e.outputs as any[];
  assert.equal((e.images as any[]).length, 1); assert.ok(items[0].data); assert.equal(items[1].reason, 'too-large');
  assert.equal(items[1].data, undefined); assert.ok(fits(e)); assert.ok(Buffer.byteLength(JSON.stringify({ envelopes: [e] })) < BATCH_BYTES);
});

test('same path gets a fresh version, including file/folder changes and too-large → small', async t => {
  const f = pair(t), path = join(f.bh, 'artifact');
  file(path, 'old'); f.apply(f.relay(`成果：${path}`));
  file(path, 'new'); const next = f.relay(`成果：${path}`); rmSync(path); f.apply(next);
  assert.equal((await f.fetch(path)).body.toString(), 'new');
  file(join(path, 'inner.txt'), 'folder'); const folder = f.relay(`成果：${path}`); rmSync(path, { recursive: true }); f.apply(folder);
  assert.equal(taskOutputs(f.a)[0]!.folder, true);
  largeFile(path, OUTPUT_BYTES + 1); const big = f.relay(`成果：${path}`); rmSync(path); f.apply(big);
  assert.equal(taskOutputs(f.a)[0]!.reason, 'too-large');
  file(path, ''); const empty = f.relay(`成果：${path}`); rmSync(path); f.apply(empty);
  assert.equal(taskOutputs(f.a)[0]!.missing, undefined);
  assert.deepEqual(await f.fetch(path), { status: 200, body: Buffer.alloc(0) });
});

test('folder size counts uncompressed contents; an over-limit directory never rides a tiny ZIP', t => {
  const f = pair(t), path = join(f.bh, 'big-folder');
  largeFile(join(path, 'zeros'), OUTPUT_BYTES + 1);
  const item = (f.relay(`成果：${path}`).outputs as any[])[0];
  assert.deepEqual([item.folder, item.size, item.reason, item.data], [true, OUTPUT_BYTES + 1, 'too-large', undefined]);
});

test('a mirror can be found on a previous computer; current computer takes precedence', async t => {
  const f = pair(t), path = file(join(f.bh, 'a.txt'), 'B');
  const e = f.relay(`成果：${path}`); rmSync(path); f.apply(e);
  mirrorOutputs(f.agent, 'peer:C', 'Other Mac', [{ path, size: 1, folder: false, data: Buffer.from('C').toString('base64') }], 2000, f.task.id);
  assert.equal((await f.fetch(path)).body.toString(), 'B');
  f.a.prepare('UPDATE agent_tasks SET machine=NULL WHERE id=?').run(f.task.id);
  assert.equal((await f.fetch(path)).body.toString(), 'C');
});

test('malformed ZIP entries do not escape or prevent the remaining report from arriving', t => {
  const f = pair(t), path = join(f.bh, 'bundle'); file(join(path, 'aa.txt'), 'payload');
  const e = f.relay(`成果：${path}`), item = (e.outputs as any[])[0];
  const original = Buffer.from(item.data, 'base64');
  for (const mutate of [
    (zip: Buffer) => { for (let i = 0; i < zip.length - 14; i++) if (zip.subarray(i, i + 13).toString() === 'bundle/aa.txt') zip.write('../escape.txt', i); },
    (zip: Buffer) => { const offset = zip.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02])); zip.writeUInt32LE(OUTPUT_BYTES + 1, offset + 24); },
    (zip: Buffer) => { zip[0] = 0; },
  ]) {
    const zip = Buffer.from(original); mutate(zip);
    assert.throws(() => outputZip(zip, 'bundle'));
    const bad = { ...e, id: `bad-${zip.toString('hex').slice(0, 16)}-${Math.random()}`, outputs: [{ ...item, data: zip.toString('base64') }] };
    f.apply(bad);
    assert.equal(existsSync(mirroredOutput(f.agent, 'peer:B', path, f.task.id)!), false);
  }
  assert.equal(existsSync(join(f.agent, 'remote', 'peer:B', 'escape.txt')), false);
});


test('review 1: a task never reads another task or computer version; peer records precede origin files', async t => {
  const f = pair(t), path = file(join(f.bh, 'same.txt'), 'PEER');
  f.apply(f.relay(`成果：${path}`));
  file(path, 'ORIGIN');
  assert.equal((await f.fetch(path)).body.toString(), 'PEER');
  mirrorOutputs(f.agent, 'peer:C', 'Other', [{ path, size: 1, folder: false, data: 'Qw==' }], 2000, f.task.id);
  largeFile(path, OUTPUT_BYTES + 1);
  f.apply(f.relay(`成果：${path}`));
  assert.equal(taskOutputs(f.a)[0]!.reason, 'too-large');
  assert.equal((await f.fetch(path)).status, 404);
  rmSync(path);
  const local = f.a.createAgentTask({ title: 'local', cwd: f.ah, kind: 'claude', model: null, effort: null, outlet: 'app' }, () => 'x', 3000);
  f.a.reportAgentTask('local', [], local.id, `完成\n成果：${path}`, 'answered', 3001);
  assert.equal(taskOutputs(f.a)[0]!.missing, true);
  assert.equal(taskOutputs(f.a)[0]!.reason, undefined);
  assert.equal((await f.fetch(path)).status, 404);
  mirrorOutputs(f.agent, 'peer:C', 'Other', [{ path, size: 1, folder: false, data: 'RA==' }], 4000, local.id);
  assert.equal((await f.fetch(path)).body.toString(), 'D');
  const older = resolveOutput(f.agent, 'peer:C', path, f.task.id);
  assert.ok(older && 'file' in older);
  assert.equal(readFileSync(older.file, 'utf8'), 'C');
});

test('review 2: corrupt indexes and individual records cannot break reports or the page; write failure logs and delivers', t => {
  const f = pair(t), path = file(join(f.bh, 'a.txt'));
  f.apply(f.relay(`成果：${path}`)); rmSync(path);
  const index = join(f.agent, 'remote', 'peer:B', 'outputs.json');
  writeFileSync(index, '{bad');
  assert.doesNotThrow(() => taskOutputs(f.a));
  assert.equal(taskOutputs(f.a)[0]!.missing, true);
  file(path, 'new'); const next = f.relay(`成果：${path}`); rmSync(path); f.apply(next);
  const data = JSON.parse(readFileSync(index, 'utf8'));
  writeFileSync(index, JSON.stringify({ ...data, bad: null, worse: { task: f.task.id, path, size: 'wrong' } }));
  assert.equal(taskOutputs(f.a)[0]!.missing, undefined);
  const failed = file(join(f.bh, 'failed.png'), 'content');
  const e = f.relay(`成果：${failed}`); rmSync(failed);
  const write = fs.writeFileSync;
  const mock = t.mock.method(fs, 'writeFileSync', (...args: Parameters<typeof write>) => {
    if (String(args[0]).startsWith(f.agent)) throw Object.assign(new Error('disk full'), { code: 'ENOSPC' });
    return write(...args);
  });
  syncBuiltinESMExports();
  try { f.apply(e); } finally { mock.mock.restore(); syncBuiltinESMExports(); }
  assert.ok(f.logs.some(line => line.includes('output mirror failed')));
  assert.ok(f.logs.some(line => line.includes('report image mirror failed')));
  assert.equal(taskOutputs(f.a).find(o => o.path === failed)?.missing, true);
});

function seedIndex(agent: string, machine: string, task: number, count: number, size = 0, makeFiles = false) {
  const entries: Record<string, object> = {};
  for (let i = 0; i < count; i++) {
    const path = `/Users/example/output-${i}.txt`;
    entries[JSON.stringify([task, path])] = { task, path, machine, computer: 'Mac', size, at: i };
    if (makeFiles) largeFile(mirroredOutput(agent, machine, path, task)!, size);
  }
  const path = join(agent, 'remote', machine, 'outputs.json');
  file(path, JSON.stringify(entries));
  return path;
}

test('review 3: 3 × 5000 cached records keep 300 missing outputs within tens of milliseconds', t => {
  const f = pair(t);
  for (let i = 0; i < 300; i++) f.a.reportAgentTask(`perf-${i}`, [], f.task.id, `完成\n成果：/Users/nobody/gone-${i}.txt`, 'answered', 2000 + i);
  for (let i = 0; i < 3; i++) seedIndex(f.agent, `peer:M${i}`, f.task.id, 5000);
  taskOutputs(f.a); // warm the file cache, as on subsequent page refreshes
  const start = performance.now();
  for (let i = 0; i < 10; i++) assert.equal(taskOutputs(f.a).length, 300);
  const ms = (performance.now() - start) / 10;
  t.diagnostic(`3 × 5000 records, 300 paths: ${ms.toFixed(1)} ms per page`);
  assert.ok(ms < 80, `cached list took ${ms} ms`);
});

test('review 3: cleanup removes the oldest files and index records across computers at both caps', t => {
  const f = pair(t);
  const b = seedIndex(f.agent, 'peer:B', f.task.id, 1001);
  const c = seedIndex(f.agent, 'peer:C', f.task.id, 1001);
  const first = mirroredOutput(f.agent, 'peer:B', '/Users/example/output-0.txt', f.task.id)!;
  file(first, '');
  mirrorOutputs(f.agent, 'peer:B', 'Mac', [], 5000, f.task.id);
  const read = (path: string) => Object.values(JSON.parse(readFileSync(path, 'utf8'))) as { size: number }[];
  assert.equal(read(b).length + read(c).length, OUTPUT_CACHE_ENTRIES);
  assert.equal(existsSync(first), false);
  rmSync(join(f.agent, 'remote'), { recursive: true });
  seedIndex(f.agent, 'peer:B', f.task.id, 30, OUTPUT_BYTES, true);
  seedIndex(f.agent, 'peer:C', f.task.id, 30, OUTPUT_BYTES, true);
  mirrorOutputs(f.agent, 'peer:B', 'Mac', [], 5000, f.task.id);
  const entries = [...read(b), ...read(c)];
  assert.ok(entries.reduce((n, m) => n + m.size, 0) <= OUTPUT_CACHE_BYTES);
  assert.equal(existsSync(first), false);
});

test('review 4: links, too many entries, and failed/timeout packing keep unsupported metadata', t => {
  const f = pair(t), folder = join(f.bh, 'bundle');
  file(join(folder, 'pkg', 'index.js'), 'x'); symlinkSync('pkg/index.js', join(folder, 'link'));
  let e = f.relay(`成果：${folder}`);
  assert.equal((e.outputs as any[])[0]?.reason, 'unsupported'); f.apply(e);
  assert.equal(taskOutputs(f.a)[0]!.reason, 'unsupported');
  rmSync(join(folder, 'link'));
  symlinkSync('missing.txt', join(folder, 'broken'));
  assert.equal((f.relay(`成果：${folder}`).outputs as any[])[0]?.reason, 'unsupported');
  rmSync(join(folder, 'broken'));
  for (const code of ['ETIMEDOUT', 'EIO']) {
    const mock = t.mock.method(childProcess, 'execFileSync', () => { throw Object.assign(new Error('packing failed'), { code }); });
    syncBuiltinESMExports();
    try {
      e = f.relay(`成果：${folder}`);
      assert.equal((e.outputs as any[])[0]?.reason, 'unsupported');
    } finally { mock.mock.restore(); syncBuiltinESMExports(); }
  }
  const many = join(f.bh, 'many'); mkdirSync(many);
  for (let i = 0; i < 10001; i++) file(join(many, String(i)), '');
  const item = (f.relay(`成果：${many}`).outputs as any[])[0];
  assert.equal(item?.reason, 'unsupported'); assert.equal(item.data, undefined);
});

test('review 5: real HEYA_HOME is private except task artifacts; aliases and image outputs cannot expose state', t => {
  const f = pair(t), secret = file(join(f.heyaHome, 'config.json'), 'fake-secret');
  const picture = file(join(f.heyaHome, 'config.png'), 'fake-secret');
  const alias = join(f.bh, 'alias'); symlinkSync(f.heyaHome, alias);
  for (const path of [secret, picture, join(alias, 'config.json'), join(f.heyaHome, 'agent', 'tasks')]) {
    const e = f.relay(`成果：${path}`);
    assert.deepEqual(e.outputs, []); assert.deepEqual(e.images, []);
    assert.ok(!JSON.stringify(e).includes(Buffer.from('fake-secret').toString('base64')));
  }
  const taskFile = file(join(f.heyaHome, 'agent', 'tasks', 'task-1', 'result.txt'), 'public');
  assert.ok((f.relay(`成果：${taskFile}`).outputs as any[])[0]?.data);
  const nestedSecret = join(f.heyaHome, 'agent', 'tasks', 'task-1', 'secret'); symlinkSync(secret, nestedSecret);
  assert.deepEqual(f.relay(`成果：${nestedSecret}`).outputs, []);
});

test('review 6: exact declared limit fits; over-limit and budget-exhausted files are never read', t => {
  const f = pair(t), exact = largeFile(join(f.bh, 'exact.bin'), OUTPUT_BYTES);
  const reads: number[] = [], read = fs.readSync;
  const mock = t.mock.method(fs, 'readSync', (...args: any[]) => {
    reads.push(args[0]); return (read as any)(...args);
  });
  syncBuiltinESMExports();
  try {
    const one = reportOutputs(f.hosted.id, `成果：${exact}`, { text: 'report' }, f.bh, f.heyaHome);
    assert.ok(one[0]?.data); assert.ok(fits({ text: 'report', outputs: one }));
    assert.ok(reads.length > 0); reads.length = 0;
    const over = largeFile(join(f.bh, 'over.bin'), OUTPUT_BYTES + 1);
    assert.equal(reportOutputs(f.hosted.id, `成果：${over}`, {}, f.bh, f.heyaHome)[0]?.reason, 'too-large');
    assert.equal(reads.length, 0);
    const paths = Array.from({ length: 20 }, (_, i) => largeFile(join(f.bh, `m${i}.bin`), 17 * 1024 * 1024));
    const result = reportOutputs(f.hosted.id, paths.map(p => `成果：${p}`).join('\n'), {}, f.bh, f.heyaHome);
    assert.equal(result.filter(o => o.data).length, 1);
    assert.equal(reads.length, 1);
    assert.ok(fits({ outputs: result }));
  } finally { mock.mock.restore(); syncBuiltinESMExports(); }
});


test('review 3: downloading one output never stats the rest of the page', async t => {
  const f = pair(t), paths = Array.from({ length: 20 }, (_, i) => file(join(f.bh, `only-${i}.txt`), 'x'));
  const e = f.relay(paths.map(path => `成果：${path}`).join('\n'));
  for (const path of paths) rmSync(path);
  f.apply(e);
  const stat = fs.statSync, touched: string[] = [];
  const mock = t.mock.method(fs, 'statSync', (...args: any[]) => { touched.push(String(args[0])); return (stat as any)(...args); });
  syncBuiltinESMExports();
  try { assert.equal((await f.fetch(paths[0]!)).status, 200); }
  finally { mock.mock.restore(); syncBuiltinESMExports(); }
  for (const path of paths.slice(1)) assert.ok(!touched.includes(mirroredOutput(f.agent, 'peer:B', path, f.task.id)!));
});

test('a parent-folder mirror and its separately named child never overwrite each other', t => {
  const f = pair(t), parent = join(f.bh, 'bundle'); file(join(parent, 'child.txt'), 'folder version');
  const e = f.relay(`成果：${parent}`); rmSync(parent, { recursive: true }); f.apply(e);
  const path = join(parent, 'child.txt');
  mirrorOutputs(f.agent, 'peer:B', 'Mac', [{ path, size: 1, folder: false, data: 'eA==' }], 2000, f.task.id);
  assert.equal(readFileSync(join(mirroredOutput(f.agent, 'peer:B', parent, f.task.id)!, 'child.txt'), 'utf8'), 'folder version');
  assert.equal(readFileSync(mirroredOutput(f.agent, 'peer:B', path, f.task.id)!, 'utf8'), 'x');
});
