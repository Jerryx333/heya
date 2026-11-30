import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { Store } from '../src/store/index.ts';
import { HISTORY_NOTICE, historyEntries, searchHistory, showHistory } from '../src/agent/history.ts';
import { archiveTranscripts, readArchive, transcriptArchiveDir, transcriptArchiver } from '../src/agent/transcript-archive.ts';
import { hashAgentToken } from '../src/agent/token.ts';
import { rememberSecret } from '../src/security/redact.ts';

const DAY = 86_400_000;
const now = Date.parse('2026-10-26T08:00:00Z');
const RETAIN = { keepDays: 365, maxMiB: 1024 };
const heya = join(import.meta.dirname, '..', 'bin', 'heya');
const line = (o: object, at = '2026-10-24T03:04:00Z') => JSON.stringify({ timestamp: at, ...o });
const user = (text: string) => line({ type: 'user', message: { content: text } });
const reply = (text: string) => line({ type: 'assistant', message: { content: [{ type: 'text', text }] } });

function fixture(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'heya-archive-'));
  const store = new Store(join(home, 'heya.db'));
  t.after(() => { store.close(); rmSync(home, { recursive: true, force: true }); });
  const logs: string[] = [];
  let serial = 0;
  // A main (or other logical) session with its transcript; ended unless `current`.
  const session = (lines: string[], options: { logical?: string; endedAt?: number; current?: boolean; file?: string } = {}) => {
    const n = ++serial, path = join(home, 'transcripts-src', options.file ?? `s${n}.jsonl`);
    mkdirSync(join(home, 'transcripts-src'), { recursive: true });
    writeFileSync(path, lines.join('\n') + '\n');
    const row = store.createAgentSession({ logical: options.logical ?? 'main', kind: 'claude', agentName: `heya-${n}`, cwd: home, tokenHash: hashAgentToken(`token-${n}`) }, now - 400 * DAY);
    store.setAgentTranscript(row.id, path);
    if (!options.current) store.setAgentSessionStatus(row.id, 'ended', options.endedAt ?? now - DAY);
    return { id: row.id, path };
  };
  const archive = (retention = RETAIN, at = now) => archiveTranscripts(store, home, retention, at, entry => logs.push(entry));
  return { home, store, logs, session, archive, dir: transcriptArchiveDir(home) };
}

test('archive: ended main sessions are copied gzipped, 0700 directory and 0600 files; current, channel and symlinked ones are not', async t => {
  const f = fixture(t);
  const claude = f.session([user('派单前先检查说明'), reply('好的')]);
  const codex = f.session([line({ type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '脱敏规则改了吗' }] } })],
    { file: 'rollout-2026-10-25.jsonl' });
  const channel = f.session([user('频道里的话')], { logical: 'channel:9' });
  const linked = f.session([user('x')]);
  rmSync(linked.path);
  symlinkSync(claude.path, linked.path);
  const current = f.session([user('还在聊')], { current: true });
  assert.deepEqual(await f.archive(), { copied: 2, pruned: 0 });
  assert.equal(statSync(f.dir).mode & 0o777, 0o700);
  assert.deepEqual(readdirSync(f.dir).sort(), [`${claude.id}.jsonl.gz`, `${codex.id}.jsonl.gz`].sort());
  for (const name of readdirSync(f.dir)) assert.equal(statSync(join(f.dir, name)).mode & 0o777, 0o600, name);
  assert.equal(gunzipSync(readFileSync(join(f.dir, `${claude.id}.jsonl.gz`))).toString(), readFileSync(claude.path, 'utf8'));
  const rows = f.store.transcriptArchives();
  assert.deepEqual(rows.map(row => [row.sessionRow, row.sourcePath, row.sourceSize]),
    [[claude.id, claude.path, statSync(claude.path).size], [codex.id, codex.path, statSync(codex.path).size]]);
  assert.ok(!rows.some(row => [current.id, channel.id, linked.id].includes(row.sessionRow)));
  // Unchanged sources are not copied again; one that grew is.
  assert.deepEqual(await f.archive(), { copied: 0, pruned: 0 });
  appendFileSync(claude.path, reply('补一句') + '\n');
  assert.deepEqual(await f.archive(), { copied: 1, pruned: 0 });
  assert.match(gunzipSync(readFileSync(join(f.dir, `${claude.id}.jsonl.gz`))).toString(), /补一句/);
  // A copy that went missing is made again from the original.
  rmSync(join(f.dir, `${codex.id}.jsonl.gz`));
  assert.deepEqual(await f.archive(), { copied: 1, pruned: 0 });
  assert.ok(existsSync(join(f.dir, `${codex.id}.jsonl.gz`)));
  // A leftover temporary file from a crash is removed.
  writeFileSync(join(f.dir, '.tmp-1-2-3'), 'partial');
  await f.archive();
  assert.ok(!existsSync(join(f.dir, '.tmp-1-2-3')));
  assert.deepEqual(f.logs, []);
});

test('history reads the original first and heya\'s copy once it is gone, with the same entry numbers', async t => {
  const f = fixture(t);
  const secret = 'fake-archive-secret-5521';
  rememberSecret(secret);
  const first = f.session([user('把备份改成每三天一次'), reply(`改好了，令牌 ${secret} 没写进配置`), user('再查一下 launchd')]);
  await f.archive();
  const options = { timezone: 'UTC', archiveDir: f.dir };
  const before = historyEntries(first.path);
  // The copy is what is read only when the original is missing: changing the original shows which one is read.
  writeFileSync(first.path, [user('原文里的新内容 launchd')].join('\n') + '\n');
  assert.match(searchHistory(f.store, 'launchd', options), /原文里的新内容/);
  rmSync(first.path);
  assert.deepEqual(historyEntries(first.path, join(f.dir, `${first.id}.jsonl.gz`)), before);
  const found = searchHistory(f.store, 'launchd', options);
  assert.match(found, new RegExp(`会话 #${first.id} · 第 3 条 · .* · 消息：再查一下 launchd`));
  assert.ok(!found.includes('读不到'), found);
  const page = showHistory(f.store, first.id, 1, options);
  assert.ok(page.startsWith(HISTORY_NOTICE));
  assert.match(page, /### 第 2 条 .* 回复\n改好了/);
  assert.ok(!page.includes(secret), 'the copy is redacted on output like the original');
  // Without the archive directory, or with the copy pruned, the session is unreadable again.
  assert.match(searchHistory(f.store, 'launchd', { timezone: 'UTC' }), /有 1 个旧会话的记录读不到/);
  f.store.pruneTranscriptArchive(first.id, now);
  assert.match(searchHistory(f.store, 'launchd', options), /有 1 个旧会话的记录读不到/);
  assert.throws(() => showHistory(f.store, first.id, 1, options), /history: transcript unavailable/);
});

test('readArchive refuses symlinks, non-gzip data and missing files', t => {
  const f = fixture(t);
  mkdirSync(f.dir, { recursive: true });
  writeFileSync(join(f.dir, '7.jsonl.gz'), 'not gzip');
  assert.equal(readArchive(join(f.dir, '7.jsonl.gz')), undefined);
  assert.equal(readArchive(join(f.dir, '8.jsonl.gz')), undefined);
  assert.equal(readArchive(undefined), undefined);
  symlinkSync(join(f.dir, '7.jsonl.gz'), join(f.dir, '9.jsonl.gz'));
  assert.equal(readArchive(join(f.dir, '9.jsonl.gz')), undefined);
});

test('retention: sessions ended before keepDays and the oldest beyond maxMiB are pruned and never copied again; stray copies go', async t => {
  const f = fixture(t);
  const old = f.session([user('很久以前')], { endedAt: now - 40 * DAY });
  const middle = f.session([user('上个月'.repeat(2000))], { endedAt: now - 20 * DAY });
  const recent = f.session([user('昨天'.repeat(2000))], { endedAt: now - DAY });
  // Sessions already past keepDays when first seen are not copied at all.
  assert.deepEqual(await f.archive({ keepDays: 30, maxMiB: 1024 }), { copied: 2, pruned: 0 });
  assert.ok(!existsSync(join(f.dir, `${old.id}.jsonl.gz`)));
  // Time passes: the middle one is now older than keepDays.
  assert.deepEqual(await f.archive({ keepDays: 30, maxMiB: 1024 }, now + 15 * DAY), { copied: 0, pruned: 1 });
  assert.deepEqual(readdirSync(f.dir), [`${recent.id}.jsonl.gz`]);
  // A pruned session is not copied again although its original is still there.
  assert.deepEqual(await f.archive({ keepDays: 3650, maxMiB: 1024 }, now + 15 * DAY), { copied: 1, pruned: 0 }, 'only the old one, never seen before');
  assert.ok(!existsSync(join(f.dir, `${middle.id}.jsonl.gz`)));
  // Over the size limit the oldest copies go first, until it fits.
  const sizes = f.store.transcriptArchives().map(row => row.bytes);
  assert.deepEqual(await f.archive({ keepDays: 3650, maxMiB: (sizes.at(-1)! + 1) / 1024 / 1024 }, now + 15 * DAY), { copied: 0, pruned: 1 });
  assert.deepEqual(readdirSync(f.dir), [`${recent.id}.jsonl.gz`]);
  // A copy with no row (a restored heya.db) is removed so it cannot escape the limit.
  writeFileSync(join(f.dir, '999.jsonl.gz'), 'stray');
  writeFileSync(join(f.dir, 'notes.txt'), 'not ours');
  await f.archive();
  assert.deepEqual(readdirSync(f.dir).sort(), [`${recent.id}.jsonl.gz`, 'notes.txt']);
});

test('archiver: one run at a time; a request during a run runs once more after it', async () => {
  let runs = 0, release!: () => void;
  const archiver = transcriptArchiver(async () => { runs++; if (runs === 1) await new Promise<void>(resolve => { release = resolve; }); }, () => {});
  const first = archiver.request();
  void archiver.request(); void archiver.request();
  assert.equal(runs, 1);
  release();
  await first;
  assert.equal(runs, 2);
  await archiver.settled();
  const failing = transcriptArchiver(async () => { throw new Error('boom'); }, entry => assert.equal(entry, 'transcript archive failed'));
  await failing.request();
});

test('history CLI falls back to heya\'s copy', async t => {
  const f = fixture(t);
  const first = f.session([user('换会话时自存一份转录')]);
  await f.archive();
  rmSync(first.path);
  const result = spawnSync(heya, ['history', 'search', '转录'], { encoding: 'utf8',
    env: { PATH: process.env.PATH ?? '', HOME: f.home, HEYA_HOME: f.home } });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, new RegExp(`会话 #${first.id} · 第 1 条 .*消息：换会话时自存一份转录`));
});

test('history counts what the owner sent while Claude worked, once, in order', async t => {
  const f = fixture(t);
  const queued = (text: string) => JSON.stringify({ type: 'attachment', timestamp: '2026-10-29T08:00:00Z', attachment: { type: 'queued_command', prompt: text } });
  const operation = JSON.stringify({ type: 'queue-operation', operation: 'enqueue', content: '先别查了，改发图' });
  const s = f.session([user('看看热更新'), operation, queued('先别查了，改发图'), reply('好，改发图')]);
  assert.deepEqual(historyEntries(s.path)!.map(e => [e.role, e.text]), [['消息', '看看热更新'], ['消息', '先别查了，改发图'], ['回复', '好，改发图']]);
  assert.match(searchHistory(f.store, '发图', { timezone: 'UTC' }), /第 2 条 · .* · 消息：先别查了，改发图/);
});
