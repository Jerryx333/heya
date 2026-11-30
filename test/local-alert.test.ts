// `heya alert`: the owner's background scripts on this Mac put an alert into
// 待处理 on Heya's 要事 page by writing heya.db themselves — no socket, no port, no
// agent token; only who can write ~/.heya can call it. Deduped per key while it stands,
// rate-limited, never a request to the main session.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Store } from '../src/store/index.ts';
import { enqueueLocalAlert, privateHome, HOURLY_MAX, KEY_GAP_MS } from '../src/store/local-alerts.ts';
import { categorize } from '../src/store/categories.ts';
import { dismissAlert, highlightsView } from '../src/channels/app/highlights.ts';

const CLI = fileURLToPath(new URL('../src/cli.ts', import.meta.url));
const OWNER = '111', minute = 60_000, hour = 60 * minute, now = Date.parse('2026-11-06T12:00:00Z');

function setup(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'heya-local-alert-'));
  const store = new Store(join(home, 'heya.db'));
  store.setEventOutlets({ ownerUserId: OWNER });
  t.after(() => { store.close(); rmSync(home, { recursive: true, force: true }); });
  const view = (at: number) => highlightsView(store, { now: at, timezone: 'UTC', cards: [], live: [] });
  const alert = (key: string, at: number, title = 'CPU 巡检：负载持续偏高', body = '5 分钟平均负载 80') => enqueueLocalAlert(store, { key, title, body, outlet: 'app' }, at);
  return { home, store, view, alert };
}

test('an alert stands in 待处理 until marked seen, and is never a request to the main session', t => {
  const { store, view, alert } = setup(t);
  assert.deepEqual(alert('cpu-watchdog', now), { status: 'queued', source: `local-alert:cpu-watchdog:${now}` });
  const pending = view(now + minute).pending.alerts;
  assert.equal(pending.length, 1);
  assert.equal(pending[0]!.line, 'CPU 巡检：负载持续偏高');
  assert.match(pending[0]!.text, /负载 80/);
  // Goes out like heya's notices; nothing for the agent or a model.
  assert.equal(store.list().length, 1);
  assert.equal((store.db.prepare('SELECT count(*) AS n FROM agent_requests').get() as { n: number }).n, 0);
  // heya answering normally later does not end it: only 知道了 or a day does.
  store.enqueueNotice('agent:reply-x', { to: 'app', content: '好的', replyTo: 'x', chunk: 0, chunks: 1 }, now + 2 * minute);
  store.db.prepare("UPDATE conversation_events SET data=json_set(data,'$.type','reply') WHERE key='out:agent:reply-x'").run();
  assert.equal(view(now + 3 * minute).pending.alerts.length, 1);
  assert.equal(view(now + 25 * hour).pending.alerts.length, 0);
  assert.equal(dismissAlert(store, { eventId: pending[0]!.eventId }, now + 4 * minute), 'ok');
  assert.equal(view(now + 5 * minute).pending.alerts.length, 0);
});

test('the same key is deduped while it stands, then rate-limited per key and per hour', t => {
  const { view, alert, store } = setup(t);
  alert('load', now);
  const eventId = view(now).pending.alerts[0]!.eventId;
  assert.deepEqual(alert('load', now + 30 * minute, '别的标题'), { status: 'deduped', eventId });
  assert.equal(view(now + 30 * minute).pending.alerts.length, 1);
  // Seen: a new one may come, but not within 10 minutes of the last.
  dismissAlert(store, { eventId }, now + minute);
  assert.deepEqual(alert('load', now + 5 * minute), { status: 'rate-limited', reason: 'key', retryAfterMs: KEY_GAP_MS - 5 * minute });
  assert.equal(alert('load', now + KEY_GAP_MS).status, 'queued');
  // A day on, the old one no longer stands: a new one is not deduped.
  assert.equal(alert('stuck', now).status, 'queued');
  assert.equal(alert('stuck', now + 25 * hour).status, 'queued');
  // All keys together: at most HOURLY_MAX an hour.
  const start = now + 2 * 24 * hour;
  for (let i = 0; i < HOURLY_MAX; i++) assert.equal(alert(`k${i}`, start + i).status, 'queued');
  assert.deepEqual(alert('one-more', start + HOURLY_MAX), { status: 'rate-limited', reason: 'hourly', retryAfterMs: hour - HOURLY_MAX });
  assert.equal(alert('one-more', start + hour).status, 'queued');
});

test('keys, titles and bodies are checked; the category comes from the source', t => {
  const { alert } = setup(t);
  for (const key of ['', 'Upper', '-dash', 'a b', 'x'.repeat(41), '中文']) assert.deepEqual(alert(key, now), { status: 'invalid', reason: 'key' });
  for (const title of ['', '  ', 'two\nlines', 'x'.repeat(101), 'bell\u0007']) assert.deepEqual(alert('ok', now, title), { status: 'invalid', reason: 'title' });
  for (const body of ['', 'x'.repeat(2001), 'esc\u001b[31m']) assert.deepEqual(alert('ok', now, 't', body), { status: 'invalid', reason: 'body' });
  assert.equal(alert('ok', now, '标'.repeat(100), '正\n文'.repeat(600)).status, 'queued');
  const store = new Store(':memory:');
  t.after(() => store.close());
  assert.equal(categorize(store.db, { source: 'local-alert:cpu:1', type: 'notice', content: 'x' }).category, 'alert');
});

function cli(t: TestContext, config: Record<string, unknown> | null) {
  const home = mkdtempSync(join(tmpdir(), 'heya-local-alert-cli-'));
  t.after(() => { chmodSync(home, 0o700); rmSync(home, { recursive: true, force: true }); });
  if (config) writeFileSync(join(home, 'config.json'), JSON.stringify({ model: { provider: 'faux', responses: ['ok'] },
    discord: { transport: 'file', ownerUserId: OWNER, inbox: join(home, 'in'), outbox: join(home, 'out') }, ...config }));
  const run = (args: string[], input?: string) => {
    const r = spawnSync(process.execPath, [CLI, 'alert', ...args], { input, encoding: 'utf8', timeout: 20_000,
      env: { PATH: process.env.PATH, HOME: home, HEYA_HOME: home, NODE_NO_WARNINGS: '1' } });
    for (const output of [r.stdout, r.stderr]) assert.ok(!output.includes('sk-fakeAlertSecret123'));
    return { code: r.status, stdout: r.stdout, stderr: r.stderr };
  };
  return { home, run };
}

test('heya alert needs no agent token and goes to the App outlet; exit codes tell the caller what happened', t => {
  const { home, run } = cli(t, { app: { port: 8790 }, agent: { kind: 'claude', runtime: 'hc' } });
  // No daemon here: stored, exit 2 so the script can notify another way too.
  let r = run(['cpu-watchdog', 'CPU 巡检：负载持续偏高', '-'], '负载 80，key sk-fakeAlertSecret123');
  assert.equal(r.code, 2, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout), { queued: true, daemon: false });
  r = run(['cpu-watchdog', 'again', 'body']);
  assert.equal(r.code, 2);
  assert.equal(JSON.parse(r.stdout).deduped, true);
  const store = new Store(join(home, 'heya.db'));
  try {
    const rows = store.list();
    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.to, 'app');
    // The raw rows, not a read that redacts again.
    for (const sql of ['SELECT content AS v FROM outbox', 'SELECT text AS v FROM conversation_events'])
      for (const row of store.db.prepare(sql).all() as { v: string }[]) assert.ok(!row.v.includes('sk-fakeAlertSecret123'));
  } finally { store.close(); }
  for (const args of [['Bad', 't', 'b'], ['k', 't'], ['k', '', 'b'], ['k', 't', 'b', '--task', '999']]) {
    r = run(args);
    assert.equal(r.code, 1);
    assert.match(r.stderr, /^alert: /);
  }
});

test('without the App the alert goes to the Discord outlet; without config or write access it is refused', t => {
  const discord = cli(t, {});
  assert.equal(discord.run(['k', 't', 'b']).code, 2);
  const store = new Store(join(discord.home, 'heya.db'));
  try { assert.equal(store.list()[0]!.to, OWNER); } finally { store.close(); }
  const bare = cli(t, null);
  const r = bare.run(['k', 't', 'b']);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /还没有配置/);
  // Another user cannot write ~/.heya (0700); a home this process cannot write stands in for that.
  const locked = cli(t, {});
  chmodSync(locked.home, 0o500);
  const denied = locked.run(['k', 't', 'b']);
  assert.equal(denied.code, 1);
  assert.equal(denied.stdout, '');
  // The state directory must be this user's alone: group or other access, or another owner, is refused.
  const open = cli(t, {});
  chmodSync(open.home, 0o770);
  const shared = open.run(['k', 't', 'b']);
  assert.equal(shared.code, 1);
  assert.match(shared.stderr, /只有本人能读写/);
  chmodSync(open.home, 0o700);
  assert.equal(privateHome(open.home), true);
  assert.equal(privateHome(open.home, process.getuid!() + 1), false);
  assert.equal(privateHome(join(open.home, 'missing')), false);
});
