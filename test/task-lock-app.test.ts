// Locked tasks in Heya's API: what a lock offers, the lock on the task, no 「交给 heya」,
// no move to a seat outside it.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AppChannel } from '../src/channels/app/index.ts';
import type { AppHandler, AppResponse } from '../src/channels/app/http.ts';
import { fingerprint, RequestVerifier } from '../src/channels/app/auth.ts';
import { Store, appCodeHash } from '../src/store/index.ts';
import { taskData, taskReportText } from '../src/agent/tasks.ts';
import { lockNotice } from '../src/agent/task-lock.ts';
import type { SeatTable } from '../src/config/index.ts';
import { deviceKey, signedHeaders } from './app-helpers.ts';

const seats: SeatTable = {
  'deepseek-lead': { adapter: 'claude', label: 'DeepSeek', model: 'deepseek-v4-pro', private: true, cost: 'paid', canMain: true, canLead: true, maker: 'deepseek' },
  deepseek: { adapter: 'aiw', label: 'DeepSeek V4 Pro', private: false, cost: 'paid', canMain: false, canLead: false, maker: 'deepseek' },
  codex: { adapter: 'codex', label: 'Codex', model: 'gpt-x', private: true, cost: 'paid', canMain: true, canLead: true, maker: 'openai' },
  'claude-opus': { adapter: 'claude', label: 'Opus', model: 'opus', private: true, cost: 'paid', canMain: true, canLead: true, maker: 'anthropic' },
  qoder: { adapter: 'aiw', label: 'Qoder', private: false, cost: 'free', canMain: false, canLead: false },
};

function fixture(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'heya-lock-app-')), previous = process.env.HEYA_HOME;
  process.env.HEYA_HOME = home;
  const store = new Store(join(home, 'heya.db')), now = 1_000_000;
  const channel = new AppChannel({ store, config: { port: 0 }, now: () => now, seats, mainSeat: 'claude-opus', seatRoles: { write: ['codex', 'qoder'], review: [], draft: [] },
    taskData: () => taskData(store.agentTasksSince(0)),
    taskStart: { defaultCwd: home, kinds: ['claude', 'codex'], heyaHome: home, destination: () => 'app', poke: () => {} } });
  const key = deviceKey(), device = 'l'.repeat(22);
  store.createAppPairing(appCodeHash('code'), now + 1000, now);
  store.claimAppPairing(appCodeHash('code'), { id: device, name: 'mac', publicKey: key.publicKey, fingerprint: fingerprint(key.publicKey) }, now);
  store.setAppDeviceStatus(device, 'active');
  const internals = channel as unknown as { verifier: RequestVerifier; handle: AppHandler };
  internals.verifier = new RequestVerifier({ now: () => now, startedAt: 0 });
  t.after(() => { channel.stop(); store.close(); rmSync(home, { recursive: true, force: true });
    if (previous === undefined) delete process.env.HEYA_HOME; else process.env.HEYA_HOME = previous; });
  const call = async (method: string, pathname: string, body?: unknown) => {
    const text = body === undefined ? '' : JSON.stringify(body);
    let result!: { status: number; body: any };
    const response = { json: (status: number, body: unknown) => { result = { status, body }; },
      error: (status: number, error: string) => { result = { status, body: { error } }; } } as AppResponse;
    await internals.handle({ via: 'proxy', method, path: pathname, pathname, query: new URLSearchParams(), body: Buffer.from(text),
      headers: signedHeaders(key, method, pathname, { device, timestamp: now, body: text }) }, response, new AbortController().signal);
    return result;
  };
  return { home, store, call, now };
}

test('Heya: the lock offered, a locked task shown as locked, its report with no 「交给 heya」, no seat outside the lock', async t => {
  const f = fixture(t);
  assert.deepEqual(await f.call('GET', '/api/tasks/lock'), { status: 200, body: { notice: lockNotice(), makers: [
    { maker: 'deepseek', label: 'DeepSeek', lead: ['deepseek-lead'], dispatch: ['deepseek'] },
    { maker: 'openai', label: 'OpenAI', lead: ['codex'], dispatch: ['codex'] },
    { maker: 'anthropic', label: 'Anthropic', lead: ['claude-opus'], dispatch: [] }] } });
  writeFileSync(join(f.home, 'brief.md'), 'x');
  const started = await f.call('POST', '/api/tasks', { prompt: '只给 DeepSeek 看的材料', seat: 'deepseek-lead', lock: { makers: ['deepseek'] } });
  assert.equal(started.status, 200);
  const id = started.body.id as number, plain = (await f.call('POST', '/api/tasks', { prompt: '普通单', seat: 'codex' })).body.id as number;
  assert.equal((await f.call('POST', '/api/tasks', { prompt: 'x', seat: 'codex', lock: { makers: ['deepseek'] } })).status, 400, 'its seat outside the lock');
  const task = f.store.agentTask(id)!;
  assert.deepEqual((await f.call('GET', `/api/tasks/${id}`)).body.task.locked, { makers: ['deepseek'] });
  assert.equal((await f.call('GET', `/api/tasks/${plain}`)).body.task.locked, undefined);
  const command = "heya schedule add --title x --daily 09:00 'y'";
  f.store.reportAgentTask('lock-r1', [`task:${id}:1`], id, taskReportText(task, 'report', `做完了。\n\n交给 heya：\n\`\`\`bash\n${command}\n\`\`\``), 'answered', f.now + 1);
  const report = (await f.call('GET', `/api/tasks/${id}`)).body.timeline.find((row: { kind: string }) => row.kind === 'report');
  assert.equal(report.handoff, undefined, 'no 「交给 heya」 on a locked task');
  assert.deepEqual(await f.call('POST', '/api/messages', { clientId: randomUUID(), text: 'x', handoff: { task: id, ref: report.ref } }), { status: 409, body: { error: 'locked' } });
  assert.deepEqual(await f.call('PUT', `/api/tasks/${id}/seat`, { seat: 'codex' }), { status: 400, body: { error: 'lock-seat' } });
  assert.equal((await f.call('PUT', `/api/tasks/${plain}/seat`, { seat: 'claude-opus' })).status, 200, 'an ordinary task moves as before');
});
