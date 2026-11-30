// The App's GitHub page (老板 2026-11-03 #216「不怎么看 Discord」): GET /api/github-daily,
// pal's replies to the github_daily job as Discord got them.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store, appCodeHash } from '../src/store/index.ts';
import { AppChannel } from '../src/channels/app/index.ts';
import { RequestVerifier, fingerprint } from '../src/channels/app/auth.ts';
import type { AppHandler, AppResponse } from '../src/channels/app/http.ts';
import { closeTurn } from '../src/agent/tasks.ts';
import { hashAgentToken } from '../src/agent/token.ts';
import type { Provenance } from '../src/agent/provenance.ts';
import { deviceKey, signedHeaders } from './app-helpers.ts';

const day = 86_400_000, now = Date.parse('2026-11-03T03:00:00Z');
const DEVICE = 'abcdefghijklmnopqrstuv';

function setup(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'pal-github-daily-'));
  const store = new Store(join(home, 'pal.db')), key = deviceKey();
  store.setEventOutlets({ ownerUserId: '111' });
  store.createAppPairing(appCodeHash('test-code'), now + day, now);
  store.claimAppPairing(appCodeHash('test-code'), { id: DEVICE, name: 'Mac', publicKey: key.publicKey, fingerprint: fingerprint(key.publicKey) }, now);
  store.setAppDeviceStatus(DEVICE, 'active');
  const session = store.createAgentSession({ logical: 'main', kind: 'claude', agentName: 'pal-main-g', cwd: home, tokenHash: hashAgentToken('fake-github-token') });
  const intros = join(home, 'intros');
  const channel = new AppChannel({ store, config: { port: 0 }, now: () => now, startedAt: now - 120_000, timezone: 'UTC', githubIntros: intros });
  t.after(() => { channel.stop(); store.close(); rmSync(home, { recursive: true, force: true }); });
  const internals = channel as unknown as { verifier: RequestVerifier; handle: AppHandler };
  internals.verifier = new RequestVerifier({ now: () => now, startedAt: now - 120_000 });
  let turn = 0;
  // One turn: the requests go in as one batch (a scheduled one replies to itself), and pal answers them.
  const answer = (requests: { requestId: string; replyTo?: string; provenance?: Provenance }[], reply: string, at: number, status: 'answered' | 'uncertain' = 'answered') => {
    const batchId = `batch-${++turn}`;
    for (const { requestId, replyTo, provenance } of requests) {
      store.enqueueAgentRequest({ requestId, logical: 'main', destination: '111', replyTo: replyTo ?? requestId, content: '…', provenance }, at);
      store.transitionAgentRequests([requestId], 'sending', { batchId, sessionRow: session.id }, at);
      store.transitionAgentRequests([requestId], 'sent', undefined, at);
    }
    closeTurn(store, home, store.inFlightAgentRequests('main'), 'main', `stop-${turn}`, reply, status, at + 1000);
  };
  async function get(path: string) {
    let status = 0, data: any;
    const response = { json(code: number, value: unknown) { status = code; data = value; }, error(code: number, error: string) { status = code; data = { error }; } } as AppResponse;
    const url = new URL(path, 'http://test');
    await internals.handle({ method: 'GET', path, pathname: url.pathname, query: url.searchParams, via: 'proxy', remoteAddress: '192.168.1.2',
      headers: { ...signedHeaders(key, 'GET', path, { device: DEVICE, timestamp: now }), 'cf-ray': 'x' }, body: Buffer.alloc(0) }, response, new AbortController().signal);
    return { status, data };
  }
  const intro = (date: string, text: string) => { mkdirSync(intros, { recursive: true }); writeFileSync(join(intros, `${date}.json`), text); };
  return { store, answer, get, intro };
}

const job = (date: string) => ({ requestId: `cron:github_daily:${date}`, provenance: { kind: 'schedule', job: 'github_daily' } as const });

test('the GitHub page gets each day\'s picks, newest first, from anywhere the device is active', async t => {
  const { answer, get } = setup(t);
  assert.deepEqual(await get('/api/github-daily'), { status: 200, data: { days: [] } });
  answer([job('2026-11-01')], 'GitHub 精选 2026-11-01\n\n**和你相关**\nopenai/codex', now - 2 * day);
  // In one batch with another job, the reply goes to the batch's last request.
  answer([job('2026-11-02'), { requestId: 'later:6:2026-11-02', provenance: { kind: 'later', id: 6 } }], 'GitHub 精选 2026-11-02\n\n**和你相关**\nbeenuar/AiSOC', now - day);
  // Other jobs, the owner's words and a turn that ended without a reply are not picks.
  answer([{ requestId: 'cron:security_daily:2026-11-03', provenance: { kind: 'schedule', job: 'security_daily' } }], '安全速报', now - 3000);
  answer([{ requestId: 'discord:1', replyTo: '1' }], 'GitHub 精选 是什么', now - 2000);
  answer([job('2026-11-03')], 'x', now - 1500, 'uncertain');
  const { status, data } = await get('/api/github-daily');
  assert.equal(status, 200);
  assert.deepEqual(data.days.map((row: { date: string }) => row.date), ['2026-11-02', '2026-11-01']);
  assert.deepEqual(data.days[0], { date: '2026-11-02', text: 'GitHub 精选 2026-11-02\n\n**和你相关**\nbeenuar/AiSOC', createdAt: now - day + 1000 });
  assert.deepEqual((await get('/api/github-daily?x=1')).data, { error: 'invalid' });
});

test('the list stops at the limit and skips requests without a date', t => {
  const { store, answer } = setup(t);
  for (let i = 1; i <= 4; i++) answer([job(`2026-10-0${i}`)], `第 ${i} 天`, now - (10 - i) * day);
  answer([{ ...job('x'), requestId: 'cron:github_daily:manual' }], '手动跑的', now - 1000);
  assert.deepEqual(store.scheduleReplies('github_daily', 3).map(row => [row.date, row.text]), [['2026-10-04', '第 4 天'], ['2026-10-03', '第 3 天'], ['2026-10-02', '第 2 天']]);
});

test('a day comes with the intros the job wrote for it, if they are in shape', async t => {
  const { answer, get, intro } = setup(t);
  for (const date of ['2026-11-01', '2026-11-02', '2026-11-03']) answer([job(date)], `GitHub 精选 ${date}`, Date.parse(`${date}T01:00:00Z`));
  intro('2026-11-03', JSON.stringify({ repos: { 'vercel-labs/agent-desktop': '  给 AI agent 用的电脑操控命令行。\n用 Rust 写。  ', 'not a repo': 'x', 'a/b': 3, 'c/d': '', 'e/f': '长'.repeat(700) } }));
  intro('2026-11-02', '{ not json');
  const { data } = await get('/api/github-daily');
  assert.deepEqual(data.days[0].intros, { 'vercel-labs/agent-desktop': '给 AI agent 用的电脑操控命令行。\n用 Rust 写。', 'e/f': '长'.repeat(600) });
  assert.equal('intros' in data.days[1], false, 'a file not in shape gives none');
  assert.equal('intros' in data.days[2], false, 'no file, none');
});
