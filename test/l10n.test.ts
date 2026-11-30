import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lang, noteDeviceLang, parseLang, resetLangForTest, say, sayIn, useStoredLang, LANG_KEY } from '../src/l10n/index.ts';
import { zh } from '../src/l10n/zh.ts';
import { en } from '../src/l10n/en.ts';

const memory = () => {
  const map = new Map<string, unknown>();
  return { map, readMetadata: (key: string) => map.get(key), metadata: (key: string, value: unknown) => { map.set(key, value); } };
};

test('l10n: tags a device may send', () => {
  assert.equal(parseLang('zh-Hans'), 'zh-Hans');
  assert.equal(parseLang('zh-Hant-TW'), 'zh-Hans');
  assert.equal(parseLang('en-US'), 'en');
  assert.equal(parseLang(['en', 'zh']), 'en');
  assert.equal(parseLang('fr'), undefined);
  assert.equal(parseLang('english'), undefined);
  assert.equal(parseLang(undefined), undefined);
  assert.equal(parseLang('en-' + 'x'.repeat(40)), undefined);
});

test('l10n: every sentence is written in both languages, with the same parameters', () => {
  assert.deepEqual(Object.keys(en).sort(), Object.keys(zh).sort());
  for (const [key, value] of Object.entries(zh) as [keyof typeof zh, unknown][]) {
    const other: unknown = en[key];
    assert.equal(typeof other, typeof value, key);
    if (typeof value === 'function') assert.equal((other as (...a: unknown[]) => string).length, value.length, key);
    else { assert.ok(String(value).trim(), key); assert.ok(String(other).trim(), key); }
  }
});

test('l10n: the daemon follows a device whose language changes, not every request', t => {
  t.after(() => resetLangForTest());
  resetLangForTest();
  const store = memory();
  assert.equal(say().seatErrorTimeout, '超时', 'Chinese until a device says otherwise');
  noteDeviceLang(store, 'mac', 'en');
  assert.equal(lang(), 'en', 'the first device heard sets it when none is kept');
  assert.equal(say().seatErrorTimeout, 'Timed out');
  noteDeviceLang(store, 'phone', 'zh-Hans');
  assert.equal(lang(), 'en', 'a second device heard for the first time does not move it');
  noteDeviceLang(store, 'mac', 'en');
  noteDeviceLang(store, 'phone', 'zh-Hans');
  assert.equal(lang(), 'en', 'two devices in two languages do not flip it');
  noteDeviceLang(store, 'phone', 'en');
  noteDeviceLang(store, 'phone', 'zh-Hans');
  assert.equal(lang(), 'zh-Hans', 'a change on a device moves it');
  assert.equal(store.map.get(LANG_KEY), 'zh-Hans');
  noteDeviceLang(store, 'mac', 'fr');
  noteDeviceLang(store, 'mac', undefined);
  assert.equal(lang(), 'zh-Hans', 'an old App, or a language heya is not written in, changes nothing');
  // After a restart: what devices said is read back, so the Mac's unchanged English moves nothing.
  resetLangForTest();
  useStoredLang(store);
  assert.equal(lang(), 'zh-Hans');
  noteDeviceLang(store, 'mac', 'en');
  assert.equal(lang(), 'zh-Hans');
  assert.equal(sayIn('en').seatErrorQuota, 'Out of quota');
});

// Exercise the real presentation boundaries. Import before choosing a language so a
// module-load translation cannot accidentally make these assertions pass.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { approvalCard } from '../src/agent/approval-card.ts';
import { buildGuard } from '../src/agent/guard.ts';
import { approvalWhy } from '../src/agent/hook-server.ts';
import { approvalResult, questionResult } from '../src/store/approvals.ts';
import { taskErrorText, taskStuck } from '../src/channels/app/tasks.ts';
import { lockNotice } from '../src/agent/task-lock.ts';
import { AgentRouter } from '../src/agent/router.ts';
import { Store } from '../src/store/index.ts';
import { AccountsApi } from '../src/channels/app/accounts.ts';
import type { AppRequest, AppResponse } from '../src/channels/app/http.ts';
import { pickTeam } from '../src/team/pick.ts';
import { defaultPolicy } from '../src/team/policy.ts';
import { AppDigest } from '../src/channels/app/digest.ts';
import { OwnerSessions } from '../src/channels/app/owner-sessions.ts';
import { notifyDigest } from '../src/channels/app/notify.ts';
import { toolkitAlert } from '../src/toolkit/index.ts';
import { starterConfig } from '../src/setup/init.ts';
import { formatPrivacy } from '../src/setup/privacy.ts';
import { formatChecks } from '../src/setup/index.ts';
import { alertViews } from '../src/agent/claude-auth.ts';
import { takeoverText } from '../src/store/task-takeovers.ts';

const english = (text: string) => { assert.ok(text.trim()); assert.doesNotMatch(text, /\p{Script=Han}/u); };

test('l10n s1: approval cards, built-in guards and decision results read the current language', t => {
  t.after(() => resetLangForTest());
  resetLangForTest('en');
  const card = approvalCard('Write', { file_path: '/tmp/file.txt', content: 'hello\n' });
  assert.equal(card.detail, 'Write /tmp/file.txt (1 line)'); english(card.detail);
  const rule = buildGuard({}, [], 60_000).rules.find(rule => rule.id === 'git-force-push')!;
  assert.equal(rule.label, 'Force push'); english(rule.why!);
  assert.equal(approvalResult('approved'), '✅ Approved'); english(approvalResult('expired'));
  assert.equal(questionResult('answered', 'Yes'), '✅ Answered: Yes');
  english(approvalWhy(undefined, true, 'script', ''));
  resetLangForTest();
  assert.equal(rule.label, '强推', 'built-in labels are not cached at import or build time');
  assert.equal(approvalCard('Write', { file_path: '/tmp/file.txt', content: '\n' }).detail, '写入 /tmp/file.txt（共 1 行）');
});

test('l10n s1: task errors and lock notices are English without changing error matching', t => {
  t.after(() => resetLangForTest()); resetLangForTest('en');
  assert.equal(taskStuck(1, 'authentication_failed'), 'Claude rejected this request (auth error). Usually a one-off: send a message to retry. If it keeps happening, sign in again');
  english(taskErrorText(1, 'authentication_failed'));
  english(taskErrorText(1, '不确定 heya 收到没有：hello'));
  english(lockNotice().join('\n'));
  assert.equal(takeoverText({ startedAt: 0, endedAt: 80_000 }), 'You took over this Task’s terminal in Heya for 1 min 20 sec');
  english(takeoverText({ startedAt: 0, endedAt: null }));
});

test('l10n s1: a real chat command stores an English notice and keeps it after switching', t => {
  const home = mkdtempSync(join(tmpdir(), 'heya-l10n-notice-')), previous = process.env.HEYA_HOME;
  process.env.HEYA_HOME = home;
  const store = new Store(join(home, 'heya.db'));
  t.after(() => { store.close(); rmSync(home, { recursive: true, force: true }); resetLangForTest();
    if (previous === undefined) delete process.env.HEYA_HOME; else process.env.HEYA_HOME = previous; });
  const router = new AgentRouter({ home, store, ownerUserId: 'owner', now: () => 1, log() {},
    herdr: { async prompt() {}, async getAgent() { return undefined; } },
    sessions: { async ensure() { throw new Error('not called'); } } });
  t.after(() => router.close());
  resetLangForTest('en');
  router.answer({ id: 'command', requestId: 'app:command', authorId: 'owner', content: '/model', dm: true });
  const row = store.db.prepare('SELECT content FROM outbox').get()!;
  assert.equal(row.content, 'Heya has no Session yet. Send a message to start one.'); english(String(row.content));
  resetLangForTest(); assert.equal(store.db.prepare('SELECT content FROM outbox').get()!.content, row.content);
});

test('l10n s1: account API messages use English, with stable error codes', async t => {
  t.after(() => resetLangForTest()); resetLangForTest('en');
  const api = new AccountsApi({ heyaHome: '/unused', repoRoot: '/unused', changed() {}, restarting: () => false, log() {}, now: () => 1 });
  api.stop();
  let code = 0, data: { error: string; message: string } | undefined;
  await api.handle({ method: 'POST', pathname: '/api/accounts' } as AppRequest, {},
    { json(status: number, value: typeof data) { code = status; data = value; } } as AppResponse);
  assert.equal(code, 409); assert.equal(data?.error, 'busy');
  assert.equal(data?.message, 'Heya is stopping. Try again after it restarts'); english(data!.message);
});

test('l10n s1: team pick reasons are English; a default lane is told by its mark, not its words', t => {
  t.after(() => resetLangForTest()); resetLangForTest('en');
  const input = { kind: null, policy: defaultPolicy(), roster: { sources: [], models: [] }, dispatchOff: true };
  const picked = pickTeam(input);
  assert.equal(picked.why.lanes.write.reason, 'Automatic handoffs are off. You can still choose an AI');
  english(picked.why.lanes.write.reason);
  assert.deepEqual(pickTeam({ ...input, dispatchOff: false }).why.lanes.write, { seat: null, reason: 'Could not tell what kind of work this is. Using Default roles', byDefault: true });
  resetLangForTest();
  assert.equal(pickTeam({ ...input, dispatchOff: false }).why.lanes.write.reason, '没判出是什么活，用默认分工');
});

test('l10n s1: digest view and push use English, with singular and plural reports', async t => {
  const home = mkdtempSync(join(tmpdir(), 'heya-l10n-digest-')), store = new Store(join(home, 'heya.db'));
  t.after(() => { store.close(); rmSync(home, { recursive: true, force: true }); resetLangForTest(); });
  resetLangForTest('en');
  const now = () => Date.parse('2026-11-11T13:00:00+07:00');
  const reader = new OwnerSessions({ home, now });
  t.mock.method(reader, 'digestSince', async () => ({ sessions: [], completed: [], unreachable: [] }));
  const digest = new AppDigest({ store, reader, now, timezone: 'Asia/Jakarta', connected: () => false, stopped: () => false, log() {},
    config: { url: 'https://example.invalid', source: 'heya', recipients: [], digest: ['12:30'] } });
  assert.equal((await digest.view())!.summary, 'This morning: nothing new'); english((await digest.view())!.summary);
  assert.equal(say().digestReports(1), '1 Heya Task report'); assert.equal(say().digestReports(2), '2 Heya Task reports');
});

test('l10n s1: notification payload and Toolkit alert use English, not protocol keys', t => {
  t.after(() => resetLangForTest()); resetLangForTest('en');
  let payload: { event_type: string; message: { headline: string; summary: string; action: { instruction: string } } } | undefined;
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => { payload = JSON.parse(String(init.body)); return new Response(null, { status: 202 }); });
  notifyDigest({ url: 'https://example.invalid', source: 'heya', recipients: [] }, { date: '2026-11-27', slot: '12:00', summary: 'One report', now: 1 }, () => {});
  assert.equal(payload?.event_type, 'heya.digest'); assert.equal(payload?.message.headline, say().pushDigest);
  english(payload!.message.summary); english(payload!.message.action.instruction);
  assert.equal(toolkitAlert(['Tool 1 → 2']).title, '1 Toolkit update available'); english(toolkitAlert(['Tool 1 → 2']).body);
});

test('l10n s1: first-run configuration and progress use English; dates follow the language', t => {
  t.after(() => resetLangForTest()); resetLangForTest('en');
  const config = starterConfig({ agent: 'claude', home: '/fake' });
  assert.equal((config.accounts as { main: { label: string } }).main.label, 'Claude Subscription');
  assert.equal(formatChecks([{ name: 'Node', ok: true }]), '✓ Node\nThe check passed');
  const at = Date.parse('2026-11-11T12:00:00Z');
  const privacy = formatPrivacy([{ responsible: 'Heya', checkedAt: at,
    permissions: { fullDiskAccess: 'granted', screenRecording: 'denied', accessibility: 'unknown' } }]);
  english(privacy); assert.ok(privacy.includes(new Date(at).toLocaleString('en-US', { hour12: false })));
  const alerts = alertViews(undefined, { expires: '2026-11-12', setAt: 1 }, at);
  english(alerts[0]!.title); english(alerts[0]!.fix);
});

test('a new approval in English names what is sent, why a rule asks and what the review found in English', async () => {
  const { approvalCard } = await import('../src/agent/approval-card.ts');
  const { ruleEffect, approvalWhy } = await import('../src/agent/hook-server.ts');
  const { reviewLabel } = await import('../src/agent/review.ts');
  const { setLang, resetLangForTest } = await import('../src/l10n/index.ts');
  const command = 'mail-use email send --to alice@example.com --subject hello --body world';
  const rule = { id: 'custom', label: 'custom', tool: '^Bash$', command: 'send' };
  try {
    assert.equal(approvalCard('Bash', { command }).detail, '发给：alice@example.com\n主题：hello\n正文：world');
    assert.equal(reviewLabel({ risk: 'high', decision: 'deny' } as never), '模型复核：高风险；缺少明确授权，请用户确认');
    setLang('en');
    assert.equal(approvalCard('Bash', { command }).detail, 'To: alice@example.com\nSubject: hello\nBody: world');
    assert.doesNotMatch(ruleEffect(rule as never), /[一-鿿]/);
    const label = reviewLabel({ risk: 'high', decision: 'deny' } as never);
    assert.equal(label, 'AI review: High risk; No clear authorization. Please confirm');
    // The card's reason still tells a finished review from one that never answered, whatever language wrote the label.
    assert.equal(approvalWhy(undefined, false, 'review', label), approvalWhy(undefined, false, 'review', '模型复核：高风险'));
  } finally { resetLangForTest(); }
});
