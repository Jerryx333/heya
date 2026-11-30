import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Store } from '../src/store/index.ts';
import { renderDigest } from '../src/review/digest.ts';
import { localDate } from '../src/review/parse.ts';
import { shiftDay } from '../src/review/collect.ts';
const cli = fileURLToPath(new URL('../src/cli.ts', import.meta.url));
function fixture(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'heya-review-cli-')); t.after(() => rmSync(home, { recursive: true, force: true }));
  const run = (...args: string[]) => {
    const r = spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', env: { ...process.env, HOME: home, HEYA_HOME: home, NODE_NO_WARNINGS: '1' }, timeout: 10000 });
    for (const output of [r.stdout, r.stderr]) assert.ok(!output.includes('sk-fakeCliSecret123'));
    return { code: r.status, stdout: r.stdout, stderr: r.stderr };
  };
  return { home, run };
}
test('todo lifecycle, positional arguments, redaction and fixed diagnostics', t => {
  const { run } = fixture(t);
  let r = run('todo', 'add', '-title', 'detail sk-fakeCliSecret123', 'origin'); assert.equal(r.code, 0); const { id } = JSON.parse(r.stdout);
  r = run('todo', 'list', '--json'); assert.equal(r.code, 0); assert.equal(JSON.parse(r.stdout)[0].title, '-title');
  r = run('todo', 'update', String(id), '-detail', '-renamed sk-fakeCliSecret123'); assert.equal(r.code, 0); assert.deepEqual(JSON.parse(r.stdout), { ok: true });
  assert.equal(JSON.parse(run('todo', 'list', '--json').stdout)[0].title, '-renamed ***');
  for (const args of [['update', String(id), 'detail', 'title', 'extra'], ['close', String(id), 'note', 'extra']]) assert.equal(run('todo', ...args).stderr.trim(), 'todo: invalid arguments');
  for (const args of [['update', String(id), '-detail'], ['close', String(id), 'verified'], ['rm', String(id)]]) { r = run('todo', ...args); assert.equal(r.code, 0); assert.deepEqual(JSON.parse(r.stdout), { ok: true }); }
  assert.deepEqual(JSON.parse(run('todo', 'list', '--json').stdout), []);
  for (const id of ['0', '-1', '1.5', '9007199254740992', 'sk-fakeCliSecret123']) { r = run('todo', 'rm', id); assert.equal(r.code, 1); assert.equal(r.stderr.trim(), 'todo: invalid id'); }
  assert.equal(run('todo', 'rm', '999').stderr.trim(), 'todo: item not found');
  assert.equal(run('todo', 'add', '', 'detail').code, 1);
});
test('review status/pending/done and aggregate status share data, missing digest omitted', t => {
  const { home, run } = fixture(t), db = new Store(join(home, 'heya.db')); t.after(() => db.close());
  const today = localDate(Date.now(), 'Asia/Shanghai'), date = shiftDay(today, -1), missing = shiftDay(today, -2);
  const digest = renderDigest({ source: 'local', date, timezone: 'Asia/Shanghai', sessions: [{ tool: 'Claude Code', file: 'fake.jsonl', cwd: '/fake', branch: null, title: null, turns: [{ at: Date.now(), prompt: 'ask', reply: 'answer', commands: [], failed: false }] }] });
  mkdirSync(join(home, 'review', 'digests', 'local'), { recursive: true }); const path = join(home, 'review', 'digests', 'local', date + '.md'); writeFileSync(path, digest.text);
  db.recordReviewDays([date, missing].map(date => ({ source: 'local', date, sessions: 1, turns: 1, digestBytes: 1, archiveBytes: 0 })), Date.now());
  const r = run('review', 'pending', '--json'); assert.equal(r.code, 0); assert.deepEqual(JSON.parse(r.stdout), [{ source: 'local', date, path, turns: 1, parts: digest.parts }]);
  const status = JSON.parse(run('review', 'status', '--json').stdout); assert.equal(status.sources[0].pending, 2); assert.equal(status.sources[0].latest, date);
  assert.deepEqual(JSON.parse(run('status', '--json').stdout).review, status);
  assert.deepEqual(JSON.parse(run('review', 'done', 'local', date).stdout), { ok: true });
  assert.equal(run('review', 'done', 'local', date).stderr.trim(), 'review: day not found or already reviewed');
  assert.equal(run('review', 'done', '../x', date).stderr.trim(), 'review: invalid source');
  assert.equal(run('review', 'done', 'local', '2026-02-30').stderr.trim(), 'review: invalid date');
  assert.deepEqual(JSON.parse(run('review', 'pending', '--json').stdout), []);
  db.db.exec('DROP TABLE review_days'); assert.equal(JSON.parse(run('status', '--json').stdout).review, null);
});
test('configured source order, mirror status and collect configuration error', t => {
  const { home, run } = fixture(t);
  writeFileSync(join(home, 'config.json'), JSON.stringify({ model: { provider: 'faux', responses: ['ok'] }, discord: { transport: 'file', ownerUserId: '111', inbox: join(home, 'in'), outbox: join(home, 'out') } }));
  assert.equal(run('review', 'collect').stderr.trim(), 'review: not configured');
  assert.deepEqual(JSON.parse(run('review', 'status', '--json').stdout).sources, []);
  const config = { model: { provider: 'faux', responses: ['ok'] }, discord: { transport: 'file', ownerUserId: '111', inbox: join(home, 'in'), outbox: join(home, 'out') }, review: { sources: [{ name: 'second', kind: 'ssh', host: 'fake' }, { name: 'first', kind: 'local' }], mirror: { host: 'fake', path: '.mirror' } } };
  writeFileSync(join(home, 'config.json'), JSON.stringify(config));
  const r = run('review', 'status', '--json'); assert.equal(r.code, 0); const status = JSON.parse(r.stdout);
  assert.deepEqual(status.sources.map((s: { name: string }) => s.name), ['second', 'first']); assert.deepEqual(status.mirror, { host: 'fake', path: '.mirror', mirroredAt: null, failure: null });
});
