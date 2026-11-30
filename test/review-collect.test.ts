import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readdirSync, statSync, existsSync, readFileSync, utimesSync, chmodSync, openSync, closeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { collect, midnight, type CollectDeps, type ExecResult } from '../src/review/collect.ts';
import { Store } from '../src/store/index.ts';
import { acquireLock } from '../src/daemon/lock.ts';
import { readArchive } from '../src/review/archive.ts';
const now = Date.parse('2026-10-23T05:30:00Z');
const ok = (): ExecResult => ({ code: 0, signal: null, stdout: '', stderr: '' });
function fixture(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'heya-collect-')); t.after(() => rmSync(home, { recursive: true, force: true }));
  const calls: { file: string; args: string[]; options: { timeoutMs: number; stdoutFile?: string } }[] = [];
  const deps: CollectDeps = { homeDir: join(home, 'fake-home'), now: () => now, sleep: async () => {}, exec: async (file, args, options) => { calls.push({ file, args, options }); return ok(); } };
  const config = { timezone: 'Asia/Jakarta', review: { at: '04:30', staleDays: 7, backfillDays: 30, sources: [{ name: 'local', kind: 'local' as const }] } };
  const open = () => new Store(join(home, 'heya.db'));
  return { home, calls, deps, config, open };
}
function put(base: string, day = '2026-10-22') {
  const dir = join(base, '.claude', 'projects', 'project'); mkdirSync(dir, { recursive: true });
  const file = join(dir, 'id.jsonl');
  writeFileSync(file, [
    { type: 'user', timestamp: day + 'T08:00:00Z', origin: { kind: 'human' }, cwd: '/Users/fake/code', gitBranch: 'HEAD', message: { content: 'ask sk-fakeCollectSecret123' } },
    { type: 'assistant', timestamp: day + 'T08:00:01Z', message: { content: [{ type: 'text', text: 'done' }] } },
  ].map(r => JSON.stringify(r)).join('\n'));
  utimesSync(file, new Date(now), new Date(now));
}
function files(root: string): string[] {
  return readdirSync(root, { withFileTypes: true }).flatMap(d => d.isDirectory() ? files(join(root, d.name)) : [join(root, d.name)]);
}
function privateTree(root: string) {
  assert.equal(statSync(root).mode & 0o777, 0o700, root);
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const path = join(root, entry.name);
    if (entry.isDirectory()) privateTree(path);
    else assert.equal(statSync(path).mode & 0o777, 0o600, path);
  }
}
function remoteExec(remote: string, afterExtract: (base: string) => void = () => {}): CollectDeps['exec'] {
  return async (file, args, options) => {
    assert.equal(process.umask(), 0o077);
    if (file === '/usr/bin/ssh') {
      assert.ok(options.stdoutFile);
      const fd = openSync(options.stdoutFile, 'w');
      try {
        const r = spawnSync('/bin/zsh', ['-c', args.at(-1)!], {
          env: { HOME: remote, PATH: '/usr/bin:/bin' }, stdio: ['ignore', fd, 'pipe'],
        });
        assert.ifError(r.error);
        return { ...ok(), code: r.status, signal: r.signal, stderr: r.stderr.toString() };
      } finally { closeSync(fd); }
    }
    assert.equal(file, '/usr/bin/tar');
    assert.equal(args[0], '-xf');
    const r = spawnSync(file, args);
    assert.ifError(r.error);
    assert.equal(r.status, 0, r.stderr.toString());
    afterExtract(args[3]);
    return { ...ok(), code: r.status, signal: r.signal };
  };
}
for (const layout of ['both', 'claude-only', 'neither', 'unreadable'] as const) test(`SSH zsh command: ${layout}, private extraction and complete-source accounting`, async t => {
  const f = fixture(t), remote = join(f.home, 'fake-remote'); mkdirSync(remote);
  if (layout !== 'neither') {
    put(remote);
    for (const dir of ['.claude', '.claude/projects', '.claude/projects/project']) chmodSync(join(remote, dir), 0o755);
    const transcript = join(remote, '.claude/projects/project/id.jsonl');
    chmodSync(transcript, 0o644);
    // The fake SSH runs real find -mmin against the system clock.
    const recent = new Date();
    utimesSync(transcript, recent, recent);
  }
  if (layout === 'both') {
    const dir = join(remote, '.codex/sessions'); mkdirSync(dir, { recursive: true, mode: 0o755 });
    writeFileSync(join(dir, 'id.jsonl'), JSON.stringify({ type: 'session_meta', timestamp: '2026-10-22T08:00:00Z', payload: { id: 'fake', source: 'exec' } }), { mode: 0o644 });
    chmodSync(join(remote, '.codex'), 0o755); chmodSync(dir, 0o755); chmodSync(join(dir, 'id.jsonl'), 0o644);
  }
  const blocked = join(remote, '.claude/projects/blocked');
  if (layout === 'unreadable') { mkdirSync(blocked); chmodSync(blocked, 0o000); }
  let extracted = false;
  f.deps.exec = remoteExec(remote, base => {
    extracted = true; privateTree(base);
    if (layout === 'neither') assert.deepEqual(readdirSync(base), []);
    else assert.ok(existsSync(join(base, '.claude/projects/project/id.jsonl')));
    if (layout === 'both') assert.ok(existsSync(join(base, '.codex/sessions/id.jsonl')));
  });
  const config = { ...f.config, review: { ...f.config.review, sources: [{ name: 'remote', kind: 'ssh' as const, host: 'fake-host' }] } };
  const original = process.umask(0o022);
  try {
    const r = await collect(f.home, config, f.deps);
    assert.equal(process.umask(), 0o022);
    const db = f.open(); t.after(() => db.close());
    if (layout === 'unreadable') {
      assert.equal(r.sources[0].failure, 'failed'); assert.deepEqual(r.sources[0].days, []);
      assert.deepEqual(db.reviewDays('remote'), []); assert.equal(extracted, false);
      assert.deepEqual(db.readMetadata('reviewFailure:remote'), { at: now, category: 'failed' });
    } else {
      assert.equal(r.sources[0].failure, null); assert.equal(r.sources[0].days.length, 30); assert.equal(extracted, true);
      const rows = db.reviewDays('remote'); assert.equal(rows.length, 30);
      assert.equal(rows.at(-1)!.turns, layout === 'neither' ? 0 : 1);
      if (layout === 'neither') assert.ok(rows.every(row => row.turns === 0 && row.archiveBytes === 0 && row.digestBytes === 0));
    }
    assert.deepEqual(readdirSync(join(f.home, 'review/staging')), []);
    assert.ok(files(join(f.home, 'review')).every(file => !file.endsWith('.tmp')));
  } finally {
    process.umask(original);
    if (layout === 'unreadable') chmodSync(blocked, 0o700);
  }
});
test('umask is restored on validation, lock and setup errors', async t => {
  const f = fixture(t), original = process.umask(0o022);
  try {
    await assert.rejects(collect(f.home, {}, f.deps), /review: not configured/);
    assert.equal(process.umask(), 0o022);
    await assert.rejects(collect(f.home, f.config, f.deps, { from: 'invalid' }), /review: invalid date/);
    assert.equal(process.umask(), 0o022);
    mkdirSync(join(f.home, 'review'));
    const release = acquireLock(join(f.home, 'review/collect.lock'));
    try {
      await assert.rejects(collect(f.home, f.config, f.deps), /review collect already running/);
      assert.equal(process.umask(), 0o022);
    } finally { release(); }
    f.deps.now = () => { throw new Error('fake setup error'); };
    await assert.rejects(collect(f.home, f.config, f.deps), /fake setup error/);
    assert.equal(process.umask(), 0o022);
  } finally { process.umask(original); }
});
test('first 30 days, streaming files, bytes, permissions, metadata, no second collection', async t => {
  const f = fixture(t); put(f.deps.homeDir);
  mkdirSync(join(f.home, 'review', 'staging'), { recursive: true }); writeFileSync(join(f.home, 'review', 'staging', 'old'), 'old');
  mkdirSync(join(f.home, 'review', 'archive', 'old'), { recursive: true }); writeFileSync(join(f.home, 'review', 'archive', 'old', 'left.tmp'), 'old');
  const r = await collect(f.home, f.config, f.deps);
  assert.equal(r.sources[0].days.length, 30); assert.equal(r.sources[0].days[0], '2026-09-23'); assert.equal(r.sources[0].failure, null); assert.equal(r.mirror, null);
  const db = f.open(); t.after(() => db.close());
  const rows = db.reviewDays(); assert.equal(rows.length, 30);
  const row = rows.at(-1)!; assert.equal(row.turns, 1); assert.equal(row.sessions, 1);
  const archive = join(f.home, 'review', 'archive', 'local', '2026', '10', '2026-10-22.jsonl.zst');
  const digest = join(f.home, 'review', 'digests', 'local', '2026-10-22.md');
  assert.equal(row.archiveBytes, statSync(archive).size); assert.equal(row.digestBytes, statSync(digest).size);
  assert.ok(!readArchive(archive).join('').includes('sk-fakeCollectSecret123')); assert.ok(!readFileSync(digest, 'utf8').includes('sk-fakeCollectSecret123'));
  assert.ok(rows.slice(0, -1).every(r => r.turns === 0 && r.archiveBytes === 0 && r.digestBytes === 0));
  assert.equal(files(join(f.home, 'review', 'archive')).length, 1); assert.deepEqual(readdirSync(join(f.home, 'review', 'staging')), []);
  for (const file of files(join(f.home, 'review'))) { assert.ok(!file.endsWith('.tmp')); assert.equal(statSync(file).mode & 0o777, 0o600); }
  for (const dir of ['review', 'review/archive', 'review/archive/local', 'review/archive/local/2026', 'review/archive/local/2026/10', 'review/digests/local', 'review/staging']) assert.equal(statSync(join(f.home, dir)).mode & 0o777, 0o700);
  assert.equal(db.readMetadata('reviewChangedAt'), now); assert.equal(db.readMetadata('reviewFailure:local'), null);
  const again = await collect(f.home, f.config, f.deps); assert.deepEqual(again.sources[0].days, []); assert.equal(again.sources[0].skipped, true);
});
test('existing rows fill only gaps; from advances start; absent home is empty success', async t => {
  const f = fixture(t), db = f.open(); t.after(() => db.close());
  db.recordReviewDays(['2026-10-20', '2026-10-22'].map(date => ({ source: 'local', date, sessions: 0, turns: 0, digestBytes: 0, archiveBytes: 0 })), now);
  assert.deepEqual((await collect(f.home, f.config, f.deps)).sources[0].days, ['2026-10-21']);
  assert.deepEqual((await collect(f.home, f.config, f.deps, { from: '2026-10-18' })).sources[0].days, ['2026-10-18', '2026-10-19']);
  assert.equal(db.reviewDays().length, 5);
});
test('held lock rejects and leaves staging untouched', async t => {
  const f = fixture(t); mkdirSync(join(f.home, 'review')); const release = acquireLock(join(f.home, 'review', 'collect.lock'));
  try { await assert.rejects(collect(f.home, f.config, f.deps), /^Error: review collect already running$/); } finally { release(); }
});
test('SSH complete command, empty tar, mirror ordering and lag retry', async t => {
  const f = fixture(t), empty = join(f.home, 'empty'); mkdirSync(empty);
  const config = { ...f.config, review: { ...f.config.review, sources: [{ name: 'remote', kind: 'ssh' as const, host: 'fake-host' }], mirror: { host: 'mirror-host', path: '.heya-mirror' } } };
  const record = f.deps.exec;
  f.deps.exec = async (file, args, options) => {
    await record(file, args, options);
    if (file === '/usr/bin/ssh' && args.includes('-C')) { const r = spawnSync('/usr/bin/tar', ['-cf', options.stdoutFile!, '-C', empty, '.']); assert.equal(r.status, 0); }
    if (file === '/usr/bin/tar') { const r = spawnSync(file, args); return { ...ok(), code: r.status }; }
    return ok();
  };
  const r = await collect(f.home, config, f.deps);
  assert.equal(r.sources[0].days.length, 30); assert.equal(r.mirror, 'skipped');
  const minutes = Math.ceil((now - midnight('2026-09-23', 'Asia/Jakarta') + 3600000) / 60000);
  assert.equal(f.calls[0].file, '/usr/bin/ssh');
  assert.deepEqual(f.calls[0].args, ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15', '-C', 'fake-host', `cd && set -o pipefail && set -- && for x in .claude/projects .codex/sessions; do if [ -d "$x" ]; then set -- "$@" "$x"; fi; done && if [ $# -eq 0 ]; then tar -cf - -T /dev/null; else find "$@" -type f -name "*.jsonl" -mmin -${minutes} -print0 | tar --null -T - -cf -; fi`]);
  assert.deepEqual(f.calls[1].args, ['-xf', join(f.home, 'review', 'staging', 'remote.tar'), '-C', join(f.home, 'review', 'staging', 'remote')]);
  const db = f.open(); t.after(() => db.close()); db.metadata('reviewChangedAt', now); db.metadata('reviewMirroredAt', now - 1);
  assert.equal((await collect(f.home, config, f.deps)).mirror, 'ok');
  assert.deepEqual(f.calls[2].args, ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15', 'mirror-host', 'mkdir', '-p', '-m', '700', '.heya-mirror']);
  assert.equal(f.calls[3].file, '/usr/bin/rsync');
  assert.deepEqual(f.calls[3].args, ['-a', '-e', '/usr/bin/ssh -o BatchMode=yes -o ConnectTimeout=15', join(f.home, 'review', 'digests'), join(f.home, 'review', 'archive'), 'mirror-host:.heya-mirror/']);
  assert.equal(db.readMetadata('reviewMirroredAt'), now); assert.equal(db.readMetadata('reviewMirrorFailure'), null);
  assert.equal((await collect(f.home, config, f.deps)).mirror, 'skipped');
});
for (const [code, failure, expected] of [[255, undefined, 'unreachable'], [null, 'timeout', 'timeout'], [1, undefined, 'failed']] as const) test(`SSH ${expected} is isolated, sanitized and cleaned`, async t => {
  const f = fixture(t);
  const config = { ...f.config, review: { ...f.config.review, sources: [{ name: 'remote', kind: 'ssh' as const, host: 'fake-host' }, ...f.config.review.sources] } };
  f.deps.exec = async (_file, _args, options) => { if (options.stdoutFile) writeFileSync(options.stdoutFile, 'partial'); return { ...ok(), code, failure, stderr: 'fake@example.test fake-profile sk-fakeSecret123' }; };
  const r = await collect(f.home, config, f.deps); assert.equal(r.sources[0].failure, expected); assert.equal(r.sources[1].days.length, 30);
  const db = f.open(); t.after(() => db.close()); assert.deepEqual(db.reviewDays('remote'), []); assert.deepEqual(db.readMetadata('reviewFailure:remote'), { at: now, category: expected });
  assert.ok(!JSON.stringify(r).includes('fake@')); assert.deepEqual(readdirSync(join(f.home, 'review', 'staging')), []);
});
test('tar error fails source and removes staging', async t => {
  const f = fixture(t); const config = { ...f.config, review: { ...f.config.review, sources: [{ name: 'remote', kind: 'ssh' as const, host: 'host' }] } };
  f.deps.exec = async (file, _args, options) => { if (options.stdoutFile) writeFileSync(options.stdoutFile, 'bad'); return { ...ok(), code: file === '/usr/bin/tar' ? 1 : 0 }; };
  assert.equal((await collect(f.home, config, f.deps)).sources[0].failure, 'failed');
  assert.deepEqual(readdirSync(join(f.home, 'review', 'staging')), []); assert.ok(!existsSync(join(f.home, 'review', 'archive', 'remote')));
});
test('SSH archive fixture uses relative paths, mirror failure retries without recollecting', async t => {
  const f = fixture(t), remote = join(f.home, 'fake-remote'); put(remote);
  const config = { ...f.config, review: { ...f.config.review, sources: [{ name: 'remote', kind: 'ssh' as const, host: 'host' }], mirror: { host: 'mirror', path: '.mirror' } } };
  let mirrorFails = true; const record = f.deps.exec;
  f.deps.exec = async (file, args, options) => {
    await record(file, args, options);
    if (options.stdoutFile) {
      assert.equal(spawnSync('/usr/bin/tar', ['-cf', options.stdoutFile, '-C', remote, '.claude']).status, 0);
    } else if (file === '/usr/bin/tar') return { ...ok(), code: spawnSync(file, args).status };
    else if (file === '/usr/bin/rsync' && mirrorFails) return { ...ok(), code: 255 };
    return ok();
  };
  const first = await collect(f.home, config, f.deps); assert.equal(first.sources[0].failure, null); assert.equal(first.mirror, 'unreachable');
  const archive = join(f.home, 'review', 'archive', 'remote', '2026', '10', '2026-10-22.jsonl.zst');
  assert.equal(JSON.parse(readArchive(archive)[0]).f, 'projects/project/id.jsonl');
  const db = f.open(); t.after(() => db.close()); assert.deepEqual(db.readMetadata('reviewMirrorFailure'), { at: now, category: 'unreachable' });
  const before = f.calls.length; mirrorFails = false;
  const second = await collect(f.home, config, f.deps); assert.equal(second.sources[0].skipped, true); assert.equal(second.mirror, 'ok');
  assert.equal(f.calls.length - before, 2); assert.equal(db.readMetadata('reviewMirrorFailure'), null);
});
test('a locked task\'s session records (and its subagents\') stay out of the daily review', async t => {
  const f = fixture(t);
  put(f.deps.homeDir);
  const dir = join(f.deps.homeDir, '.claude', 'projects', 'project');
  const line = (text: string) => [{ type: 'user', timestamp: '2026-10-22T09:00:00Z', origin: { kind: 'human' }, cwd: '/Users/fake/code', message: { content: text } },
    { type: 'assistant', timestamp: '2026-10-22T09:00:01Z', message: { content: [{ type: 'text', text: 'ok' }] } }].map(r => JSON.stringify(r)).join('\n');
  writeFileSync(join(dir, 'locked-sid.jsonl'), line('LOCKED-MAIN'));
  mkdirSync(join(dir, 'locked-sid', 'subagents'), { recursive: true });
  writeFileSync(join(dir, 'locked-sid', 'subagents', 'agent-a.jsonl'), line('LOCKED-SUB'));
  for (const file of [join(dir, 'locked-sid.jsonl'), join(dir, 'locked-sid', 'subagents', 'agent-a.jsonl')]) utimesSync(file, new Date(now), new Date(now));
  const db = f.open();
  const task = db.createAgentTask({ title: 't', cwd: f.home, kind: 'claude', model: null, effort: null, outlet: 'app', lock: { makers: ['deepseek'] } }, () => 'p', now);
  const session = db.createAgentSession({ logical: `task:${task.id}`, kind: 'claude', cwd: f.home, agentName: 'a', tokenHash: 'b'.repeat(64) }, now);
  db.updateAgentSessionIds(session.id, { sessionId: 'locked-sid' });
  db.close();
  await collect(f.home, f.config, f.deps);
  const text = files(join(f.home, 'review')).filter(file => !file.endsWith('.lock')).map(file => readFileSync(file, 'utf8')).join('\n');
  assert.match(text, /ask/, 'the ordinary session is collected');
  assert.doesNotMatch(text, /LOCKED-MAIN|LOCKED-SUB/);
});
