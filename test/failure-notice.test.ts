import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Core, context, Harness } from '../src/core/index.ts';
import { protectedStreams } from '../src/core/model.ts';
import { Store } from '../src/store/index.ts';
import { deliver } from '../src/outbox/index.ts';
import { DiscordChannel } from '../src/channels/discord/index.ts';
import { modelErrorHint, rememberSecret } from '../src/security/redact.ts';
import type { Config, ToolConfig } from '../src/config/index.ts';
import { FakeDiscord } from './prelaunch-helpers.ts';

const secret = 'fake-failure-notice-secret-5521';
rememberSecret(secret);

const node = (script: string, level: ToolConfig['level'], timeoutMs = 5000): ToolConfig => ({
  description: 'test', argv: [process.execPath, '-e', script, '{body}'], parameters: { body: { type: 'string' } }, required: ['body'],
  level, timeoutMs, maxOutputChars: 1000,
});

// Run one owner DM through Core, approve every danger call, then deliver the reply to a fake Discord.
async function run(responses: Extract<Config['model'], { provider: 'faux' }>['responses'], tools: Record<string, ToolConfig>,
  decide: 'approve' | 'reject' | 'abort' = 'approve') {
  const home = mkdtempSync(join(tmpdir(), 'heya-failure-notice-'));
  const store = new Store(join(home, 'heya.db'));
  const core = await Core.open(join(home, 'state.db'), { provider: 'faux', responses, tokensPerSecond: 0 }, undefined, store,
    tools, { owner: '111', ttlMs: 60_000 });
  const client = new FakeDiscord();
  const channel = new DiscordChannel({ transport: 'discord', ownerUserId: '111', tokenEnv: 'FAKE_TOKEN' }, client, () => {}, store);
  try {
    core.resume();
    await core.submit({ id: 'm1', authorId: '111', dm: true, content: 'go', requestId: 'discord:m1' });
    for (let n = 0; n < 500; n++) {
      for (const { id } of store.db.prepare("SELECT id FROM approvals WHERE status='pending'").all() as { id: string }[]) {
        if (decide === 'abort') await core.root.abort(context);
        else store.decideApproval(id, decide, '111', '111');
      }
      await core.reconcile(store, '111');
      if (store.list().some(row => row.replyTo === 'm1' && !row.approvalId)) break;
      await delay(20);
    }
    for (let n = 0; n < 5; n++) await deliver(store, channel, 10);
    const reply = store.list().find(row => row.replyTo === 'm1' && !row.approvalId);
    assert.ok(reply, 'no reply enqueued');
    assert.ok(client.sends.includes(reply.content), 'reply not sent to Discord');
    const submissions = await core.storage.scanSubmissions({ conversationId: core.root.id }, 100, undefined, context);
    return { content: reply.content, sends: client.sends, submissions: submissions.items };
  } finally {
    await channel.close();
    await core.close();
    store.close();
    rmSync(home, { recursive: true, force: true });
  }
}

test('failure notice names approved danger and write tools that ran, never their arguments', async () => {
  const marker = (name: string) => `require('node:fs').appendFileSync(process.argv[1] + ${JSON.stringify(name)}, 'x')`;
  const home = mkdtempSync(join(tmpdir(), 'heya-failure-marker-'));
  try {
    const prefix = join(home, 'ran-');
    const tools = {
      mail_send: node(marker('mail'), 'danger'),
      phone_tap: node(marker('tap'), 'write'),
      mail_list: node(marker('list'), 'read'),
    };
    const call = (name: string) => ({ toolCall: { name, arguments: { body: prefix } } });
    const baseline = await run([], tools);
    const result = await run([call('mail_list'), call('phone_tap'), call('phone_tap'),
      { toolCall: { name: 'mail_send', arguments: { body: prefix + secret } } }], tools);
    assert.equal(readFileSync(prefix + 'list', 'utf8'), 'x');
    assert.equal(readFileSync(prefix + 'tap', 'utf8'), 'xx');
    // The model's arguments are redacted before execution; the danger tool still ran once.
    assert.equal(readdirSync(home).filter(name => name.endsWith('mail')).length, 1);
    assert.equal(result.content, `${baseline.content}\n失败前本次请求已执行：phone_tap×2、mail_send。`);
    assert.ok(!result.content.includes(prefix));
    for (const text of result.sends) assert.ok(!text.includes(secret));
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('failure notice keeps the original text when no side-effecting tool ran', async () => {
  const tools = { mail_send: node('', 'danger'), mail_list: node('', 'read') };
  const baseline = await run([], tools);
  assert.match(baseline.content, /^模型调用失败：[^\n]+请稍后重试。$/);
  for (const [responses, decide] of [[[], 'approve'], [[{ toolCall: { name: 'mail_list', arguments: { body: 'x' } } }], 'approve'],
    [[{ toolCall: { name: 'mail_send', arguments: { body: secret } } }], 'reject']] as const) {
    const result = await run([...responses], tools, decide);
    assert.equal(result.content, baseline.content);
  }
});

test('unanswered model timeout keeps its reason and names write tools that ran', async t => {
  const open = Harness.open;
  t.mock.method(Harness, 'open', async (...args: Parameters<typeof Harness.open>) => {
    const models = args[1].models;
    const provider = models.getProviders()[0];
    const originalStream = provider.streamSimple.bind(provider);
    const stream: Parameters<typeof protectedStreams>[0]['streamSimple'] = (model, transcript, options) => {
      if (transcript.messages.some(message => message.role === 'toolResult')) throw new Error(`timeout ${secret}`);
      return originalStream(model, transcript, options);
    };
    const streams = protectedStreams({ stream, streamSimple: stream }, 100, { backoffMs: [1, 2] });
    t.mock.method(provider, 'stream', streams.stream);
    t.mock.method(provider, 'streamSimple', streams.streamSimple);
    return open(...args);
  });
  const home = mkdtempSync(join(tmpdir(), 'heya-failure-timeout-'));
  try {
    const marker = join(home, 'ran');
    const tools = { phone_tap: node("require('node:fs').writeFileSync(process.argv[1], 'x')", 'write') };
    const result = await run([{ toolCall: { name: 'phone_tap', arguments: { body: marker } } }], tools);
    assert.equal(readFileSync(marker, 'utf8'), 'x');
    assert.equal(result.submissions.length, 1);
    const submission = result.submissions[0];
    assert.equal(submission.status, 'unanswered');
    if (submission.status !== 'unanswered') assert.fail('expected unanswered submission');
    assert.equal(submission.reason, 'model_error');
    assert.equal(submission.detail, '模型调用失败：请求超时，请稍后重试。');
    assert.equal(result.content, '模型调用失败：请求超时，请稍后重试。\n失败前本次请求已执行：phone_tap。');
    for (const text of result.sends) assert.ok(!text.includes(secret));
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('failure notice marks a timed-out side-effecting tool as result unknown', async () => {
  const tools = { phone_unlock: node('setTimeout(() => {}, 30_000)', 'write', 200) };
  const result = await run([{ toolCall: { name: 'phone_unlock', arguments: { body: secret } } }], tools);
  assert.match(result.content, /结果未知（可能已执行）：phone_unlock。/);
  assert.doesNotMatch(result.content, /已执行：phone_unlock/);
  assert.ok(!result.content.includes(secret));
});

test('failure notice marks a tool killed by an outside signal as result unknown', async () => {
  const tools = { phone_tap: node("process.kill(process.pid, 'SIGKILL')", 'write') };
  const result = await run([{ toolCall: { name: 'phone_tap', arguments: { body: 'x' } } }], tools);
  assert.match(result.content, /\n结果未知（可能已执行）：phone_tap。$/);
});

test('an aborted call that never started is not reported', async () => {
  const home = mkdtempSync(join(tmpdir(), 'heya-failure-abort-'));
  try {
    const marker = join(home, 'ran');
    const tools = { mail_send: node("require('node:fs').writeFileSync(process.argv[1], 'x')", 'danger') };
    const result = await run([{ toolCall: { name: 'mail_send', arguments: { body: marker } } }], tools, 'abort');
    assert.deepEqual(readdirSync(home), []);
    assert.equal(result.content, modelErrorHint('unanswered'));
  } finally { rmSync(home, { recursive: true, force: true }); }
});
