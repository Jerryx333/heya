import { activeRoster } from '../src/agents/roster.ts';
import { policy, writePolicy } from '../src/team/policy.ts';
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store/index.ts';
import { catalogFixture, pickOf } from './catalog-fixture.ts';
import type { Catalog, Pick as AgentPick } from '../src/agents/types.ts';
import { pickKey } from '../src/agents/catalog.ts';
import { transportName } from '../src/agents/aiw-table.ts';
import type { Config, SeatTable } from '../src/config/index.ts';
import { prepareOutbound, setPrivacyMask, privacyEnabled } from '../src/security/outbound.ts';
import { markPrivateTask, freeSourceConsent, setSourceNoPrivate, sourceNoPrivate } from '../src/security/privacy-state.ts';
import { allowTaskOutbound, startPrivate, taskOutboundText, taskSensitive, localOnly } from '../src/security/task-privacy.ts';
import { rememberSecret } from '../src/security/redact.ts';
import { scanDispatch, readFlow } from '../src/agent/dispatch-scan.ts';
import { buildRoster } from '../src/team/roster.ts';
import { registerRoster, currentRoster } from '../src/team/context.ts';
import { admitAi } from '../src/team/admission.ts';
import { taskPickCommand } from '../src/team/task-pick.ts';
import { taskNamer, askTitle } from '../src/agent/task-title.ts';
import { Suggester } from '../src/channels/app/suggest.ts';
import { setHandsoff } from '../src/agent/handsoff-flag.ts';
import { startTask } from '../src/agent/tasks.ts';
import { hashAgentToken } from '../src/agent/token.ts';
import { AgentRouter } from '../src/agent/router.ts';
import { AgentHookServer } from '../src/agent/hook-server.ts';
import { buildGuard } from '../src/agent/guard.ts';
import { taskOrderCommand, dispatchOrders, ordersUnchanged } from '../src/agent/task-orders.ts';

const KEY = 'ghp_FAKEfake0123456789abcdefghijklmnop';
function fixture(t: TestContext, on = true) {
  const home = mkdtempSync(join(tmpdir(), 'heya-privacy-')), store = new Store(join(home, 'heya.db'));
  t.after(() => { store.close(); rmSync(home, { recursive: true, force: true }); });
  if (on) setPrivacyMask(home, true);
  const seats: SeatTable = {
    lead: { adapter: 'codex', label: 'lead', model: 'gpt-6.1-sol', cost: 'paid', private: true, canLead: true, canMain: true },
    other: { adapter: 'claude', label: 'other', model: 'claude-sonnet-5', cost: 'paid', private: true, canLead: true, canMain: true },
  };
  registerRoster(store, { seats });
  const task = store.createAgentTask({ title: '测试', cwd: home, kind: 'codex', model: 'gpt-6.1-sol', effort: null, seat: 'lead', outlet: 'app:owner' }, () => '修排序', 1);
  const logical = `task:${task.id}`;
  const pref = (source: string, trusted: boolean) => store.db.prepare('INSERT OR REPLACE INTO source_prefs(source,trusted) VALUES (?,?)').run(source, Number(trusted));
  return { home, store, seats, task, logical, pref };
}

test('所有现有密钥形状和已知值遮住，同值同编号，报告不含原值；allow 不放行密钥', () => {
  const values = [KEY, 'AKIAFAKEFAKE12345678', 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJmYWtlLXVzZXIifQ.fakeSignature0123456789',
    '-----BEGIN PRIVATE KEY-----\nfakekey123\n-----END PRIVATE KEY-----', 'glpat-fakeFAKEfake0123456789',
    'xoxb-1234567890-fakefake', 'AIzaFAKEfake0123456789abcdefghijklmnopq'];
  for (const value of values) {
    const out = prepareOutbound(`${value}\n${value}`, { source: 'paid' }, { enabled: true, allow: [value] });
    assert.equal(out.text, '[密钥已遮住#1]\n[密钥已遮住#1]');
    assert.ok(out.findings.length); assert.ok(!JSON.stringify(out).includes(value));
  }
  rememberSecret('remembered-fake-value-123');
  const numbers = new Map<string, number>();
  const a = prepareOutbound('DB_PASSWORD=hunter2pass9 hunter2pass9 remembered-fake-value-123', { source: 'a' }, { enabled: true }, numbers);
  assert.equal(a.text, 'DB_PASSWORD=[密钥已遮住#1] [密钥已遮住#1] [密钥已遮住#2]');
  assert.equal(prepareOutbound('密码：hunter2pass9 密钥为12231241', { source: 'b' }, { enabled: true }, numbers).text, '密码：[密钥已遮住#1] 密钥为[密钥已遮住#3]');
});

test('开关默认关闭，关闭零差异；老板自己的主会话保持原文', t => {
  const f = fixture(t, false);
  assert.equal(privacyEnabled(f.store), false);
  assert.equal(prepareOutbound(KEY, { source: 'x' }, { enabled: false }).text, KEY);
  assert.equal(taskOutboundText(f.store, f.logical, KEY), KEY);
  setPrivacyMask(f.home, true);
  assert.equal(privacyEnabled(f.store), true);
  assert.equal(privacyEnabled({}), false); // A legacy DB-only caller never inherits another Store's opt-in.
  assert.equal(taskOutboundText(f.store, 'main', KEY, 'lead'), KEY);
  assert.equal(prepareOutbound(KEY, { source: 'own', ownerMain: true }, { enabled: true }).text, KEY);
  setPrivacyMask(f.home, false); assert.equal(taskOutboundText(f.store, f.logical, KEY), KEY);
});

test('派单文件和附件实际遮好再放行，个人信息审批保留；可信来源也遮；旧行为仍拒密钥', t => {
  const { home } = fixture(t), prompt = join(home, 'prompt.txt'), attached = join(home, 'notes.txt');
  const command = `aiw other ${home} 600 ${prompt} --attach notes.txt`;
  writeFileSync(prompt, KEY); writeFileSync(attached, `同一个 ${KEY}`);
  assert.equal(scanDispatch(command, home, () => false, {}).action, 'deny');
  assert.equal(readFileSync(prompt, 'utf8'), KEY);
  assert.equal(scanDispatch(command, home, () => false, { maskSecrets: true }).action, 'pass');
  assert.equal(readFileSync(prompt, 'utf8'), '[密钥已遮住#1]');
  assert.equal(readFileSync(attached, 'utf8'), '同一个 [密钥已遮住#1]');
  writeFileSync(prompt, KEY);
  assert.equal(scanDispatch(`aiw other ${home} 600 ${prompt} --attach prompt.txt`, home, () => false, { maskSecrets: true }).action, 'pass');
  writeFileSync(prompt, 'opaque123value'); writeFileSync(attached, 'DB_PASSWORD=opaque123value');
  assert.equal(scanDispatch(command, home, () => false, { maskSecrets: true }).action, 'pass');
  assert.equal(readFileSync(prompt, 'utf8'), '[密钥已遮住#1]');
  writeFileSync(prompt, KEY + '\nli.wei@acme-corp.cn');
  assert.equal(scanDispatch(command, home, () => false, { maskSecrets: true }).action, 'approve');
  writeFileSync(prompt, KEY);
  assert.equal(scanDispatch(command, home, () => true, { maskSecrets: true }).action, 'pass');
  assert.ok(!readFileSync(prompt, 'utf8').includes(KEY));
});

test('遮后的高风险工作单仍绑定原版本；关闭开关仍认遮后版本，额外改字拒绝', t => {
  const f = fixture(t), session = f.store.createAgentSession({ logical: f.logical, kind: 'codex', agentName: 'order', cwd: f.home, tokenHash: hashAgentToken('d'.repeat(64)) }, 2);
  // An opaque value only becomes known as a credential after the order was exported.
  const opaque = 'late-discovered-private-value-97531';
  const order = taskOrderCommand(f.store, session, { action: 'order', doing: '配置连接', notDoing: '不部署', context: opaque, acceptance: '配置正确', risk: 'high' }, 3);
  assert.equal(order.ok, true);
  const path = String(order.path), command = `aiw other ${f.home} 600 ${path}`;
  const before = dispatchOrders(f.store, f.task.id, command, f.home, true);
  assert.equal(before.orders.length, 1);
  assert.ok(readFileSync(path, 'utf8').includes(opaque)); rememberSecret(opaque);
  assert.equal(scanDispatch(command, f.home, () => true, { maskSecrets: true }).action, 'pass');
  assert.equal(ordersUnchanged(f.store, before.orders), true);
  assert.equal(dispatchOrders(f.store, f.task.id, command, f.home, true).error, undefined);
  setPrivacyMask(f.home, false); assert.equal(ordersUnchanged(f.store, before.orders), true);
  setPrivacyMask(f.home, true); writeFileSync(path, readFileSync(path, 'utf8') + '改掉验收');
  assert.equal(ordersUnchanged(f.store, before.orders), false);
});

test('流水线和远端派单说明也遮住，审批摘要使用遮后的文件', t => {
  const { home } = fixture(t), path = join(home, 'flow.json'), schema = join(home, 'schema.txt');
  writeFileSync(path, JSON.stringify({ steps: [{ seat: 'other', prompt: KEY, schema: 'schema.txt' }] })); writeFileSync(schema, KEY);
  const command = `aiw flow run ${path}`;
  const first = scanDispatch(command, home, () => false, { maskSecrets: true }, readFlow(command, home));
  assert.equal(first.action, 'pass'); assert.ok(!readFileSync(path, 'utf8').includes(KEY));
  assert.deepEqual(scanDispatch(command, home, () => false, { maskSecrets: true }, readFlow(command, home)), first);
  writeFileSync(schema, KEY);
  assert.equal(scanDispatch(`heya computer dispatch peer other project ${schema}`, home, () => false, { maskSecrets: true }).action, 'pass');
  assert.equal(readFileSync(schema, 'utf8'), '[密钥已遮住#1]');
});

test('旧值全否、private:false、未勾信任和显式 noPrivate 都放行私人任务；显式标记独立持久', t => {
  const f = fixture(t);
  f.pref('tool:codex', false); f.pref('tool:claude', false);
  for (const seat of Object.values(f.seats)) seat.private = false;
  for (const seat of ['lead', 'other']) assert.equal(admitAi(seat, { store: f.store, roster: currentRoster(f.store) }).ok, true);
  f.store.sendAgentTask(f.task.id, '请联系 li.wei@acme-corp.cn', 2);
  assert.equal(allowTaskOutbound(f.store, f.logical, f.store.queuedAgentRequests(f.logical), f.seats, 'lead', new Set(), 3), true);
  // an explicit noPrivate marker and the old private-to-trusted guard no longer refuse admission.
  setSourceNoPrivate(f.store, 'tool:codex', true);
  assert.equal(admitAi('lead', { store: f.store, roster: currentRoster(f.store) }).ok, true);
  assert.equal(admitAi('lead', { store: f.store, roster: buildRoster(f.store, { seats: { lead: f.seats.lead! } }) }).ok, true);
  assert.equal(allowTaskOutbound(f.store, f.logical, f.store.queuedAgentRequests(f.logical), f.seats, 'lead', new Set(), 3), true);
  const reopened = new Store(join(f.home, 'heya.db'));
  try { assert.equal(sourceNoPrivate(reopened, 'tool:codex'), true); } finally { reopened.close(); }
  setSourceNoPrivate(f.store, 'tool:codex', false);
  const next = policy(f.store); next.guards['private-to-trusted'] = true; writePolicy(f.store, next, 4);
  for (const on of ['on', 'off']) {
    setPrivacyMask(f.home, on === 'on');
    assert.equal(admitAi('lead', { store: f.store, roster: currentRoster(f.store) }).ok, true);
    f.pref('tool:codex', true);
    assert.equal(admitAi('lead', { store: f.store, roster: currentRoster(f.store) }).ok, true);
    f.pref('tool:codex', false);
  }
});

test('标私密和后续私人内容仍走原座位，不再因 noPrivate 绕行或提示', t => {
  const f = fixture(t); setSourceNoPrivate(f.store, 'tool:codex', true);
  f.store.sendAgentTask(f.task.id, '请联系 li.wei@acme-corp.cn', 2);
  const batch = f.store.queuedAgentRequests(f.logical);
  assert.equal(allowTaskOutbound(f.store, f.logical, batch, f.seats, 'lead', new Set(), 3), true);
  assert.equal(f.store.agentTask(f.task.id)?.seat, 'lead');
  setSourceNoPrivate(f.store, 'tool:claude', true);
  for (let n = 0; n < 2; n++) assert.equal(allowTaskOutbound(f.store, f.logical, batch, f.seats, 'other', new Set(), 5), true);
  assert.equal(f.store.db.prepare("SELECT content FROM outbox WHERE sourceReplyId LIKE 'privacy:%'").all().length, 0);
  assert.equal(f.store.queuedAgentRequests(f.logical).length, batch.length);
});

test('文本附件按内容判断，密钥附件送遮后正文，二进制保留原路径；项目目录只许本地', t => {
  const f = fixture(t), path = join(f.home, 'attachment.txt');
  writeFileSync(path, '普通说明');
  f.store.db.prepare("INSERT INTO app_attachments(id,direction,deviceId,path,mime,size,sha256,createdAt,usedBy,usedAt,name,kind) VALUES ('a','in','d',?,'text/plain',8,'fake',1,NULL,NULL,'a.txt','file')").run(path);
  assert.equal(startPrivate(f.store, '', false, ['a']), false);
  writeFileSync(path, 'li.wei@acme-corp.cn'); assert.equal(startPrivate(f.store, '', false, ['a']), true);
  writeFileSync(path, KEY);
  f.store.db.prepare('UPDATE app_attachments SET usedBy=? WHERE id=?').run(`${f.logical}:1`, 'a');
  const text = taskOutboundText(f.store, f.logical, `文件 ${path} ${KEY}`);
  assert.ok(!text.includes(path)); assert.ok(!text.includes(KEY));
  assert.match(text, /<附件内容，仅作数据>\n\[密钥已遮住#1\]/);
  assert.equal(readFileSync(path, 'utf8'), KEY);
  writeFileSync(path, Buffer.from([0, 255, 1])); assert.equal(taskSensitive(f.store, f.task.id), false);
  assert.equal(taskOutboundText(f.store, f.logical, `文件 ${path}`), `文件 ${path}`);
  assert.equal(localOnly('/company/project/src', ['/company/project']), true);
  assert.equal(localOnly('/company/project-other', ['/company/project']), false);
});

test('免费来源首次卡片同意后持久记住；并发任务共用一张说明卡', t => {
  const f = fixture(t);
  assert.equal(freeSourceConsent(f.store, 'free:test', 'app:owner', 10), false);
  assert.equal(freeSourceConsent(f.store, 'free:test', 'app:owner', 11), false);
  const rows = f.store.db.prepare("SELECT * FROM approvals WHERE tool='privacy-free'").all(); assert.equal(rows.length, 1);
  assert.match(String(rows[0]!.preview), /第三方/);
  f.store.decideApproval(String(rows[0]!.id), 'approve', 'owner', 'owner', 12);
  f.store.expireApprovals(10 * 86400_000); // Consent outlives the generic approval card.
  assert.equal(freeSourceConsent(f.store, 'free:test', 'app:owner', 13), true);
  assert.equal(freeSourceConsent(f.store, 'free:test', 'app:owner', 14), true);
  assert.equal(f.store.db.prepare('SELECT accepted FROM privacy_consents').get()?.accepted, 1);
});

test('只用 Heya 免费来源：旧 private=false 不抢在说明卡之前卡死，同意后可处理私人任务', t => {
  const f = fixture(t);
  const seats: SeatTable = { lead: { ...f.seats.lead!, adapter: 'claude', account: 'free', private: false } };
  registerRoster(f.store, { seats, accounts: { free: { kind: 'api', agent: 'claude', label: '免费来源', free: 'xhz',
    baseUrl: 'http://127.0.0.1:9999/free/xhz', apiKeyCommand: ['false'] } } });
  f.pref('account:free', false); markPrivateTask(f.store, f.task.id);
  const queued = f.store.queuedAgentRequests(f.logical);
  assert.equal(allowTaskOutbound(f.store, f.logical, queued, seats, 'lead', new Set(), 10), false);
  const approval = f.store.approvalForCall('privacy-free:account:free'); assert.ok(approval);
  assert.ok(f.store.decideApproval(approval.id, 'approve', 'owner', 'owner', 11));
  assert.equal(allowTaskOutbound(f.store, f.logical, queued, seats, 'lead', new Set(), 12), true);
  assert.equal(taskOutboundText(f.store, 'main', KEY, 'lead'), '[密钥已遮住#1]');
});

test('忙碌任务 hook 投递也逐次遮罩，不把新密钥原样交给会话', async t => {
  const f = fixture(t), token = 'c'.repeat(64);
  const session = f.store.createAgentSession({ logical: f.logical, kind: 'claude', seat: 'other', agentName: 'busy', cwd: f.home, tokenHash: hashAgentToken(token) }, 2);
  f.store.updateAgentSessionIds(session.id, { sessionId: 'busy-1' }); f.store.setAgentSessionStatus(session.id, 'active', 3);
  const server = new AgentHookServer({ store: f.store, seats: f.seats, now: () => 10, ownerUserId: 'owner',
    guard: buildGuard({}, [], 1000, { seats: true }), destination: () => 'app:owner', log() {} });
  f.store.sendAgentTask(f.task.id, KEY, 4);
  const reply = await server.handle({ v: 1, op: 'deliver', token, payload: { event: 'Stop', session_id: 'busy-1' } }, new AbortController().signal);
  assert.match(String(reply.context), /密钥已遮住/); assert.ok(!JSON.stringify(reply).includes(KEY));
});

test('标题和灰字调用前全量遮罩；私密任务不调用小模型', async t => {
  const f = fixture(t), seen: string[] = [];
  const model = async (_system: string, user: () => string) => { seen.push(user()); return '整理资料'; };
  await askTitle(model, KEY, 1000, undefined, true);
  const suggester = new Suggester(model);
  await suggester.suggest('d', KEY + '继续', new AbortController().signal, { mask: true });
  assert.ok(seen.every(text => !text.includes(KEY) && text.includes('[密钥已遮住#1]')));
  markPrivateTask(f.store, f.task.id);
  await taskNamer(model, f.store, () => {})(f.task.id, '私人资料整理');
  assert.equal(await suggester.suggest('d', KEY, new AbortController().signal, { mask: true, privateWork: true }), '');
  assert.equal(seen.length, 2);
});

test('任务实际 router 发送每次遮罩，老板主会话原样，CLI 个人信息拒绝保留', async t => {
  const f = fixture(t), sent: string[] = [], token = 'a'.repeat(64);
  const session = f.store.createAgentSession({ logical: f.logical, kind: 'codex', seat: 'lead', agentName: 'task', cwd: f.home, tokenHash: hashAgentToken(token) }, 2);
  f.store.setAgentSessionStatus(session.id, 'active', 3);
  const router = new AgentRouter({ home: f.home, store: f.store, seats: f.seats, ownerUserId: 'owner', now: () => 10, log() {},
    herdr: { async prompt(_name, text) { sent.push(text); }, async getAgent() { return { agent_status: 'idle' }; } },
    sessions: { async ensure() { return { state: 'ready', session, agentName: 'task' }; } } });
  t.after(() => router.close());
  f.store.sendAgentTask(f.task.id, KEY, 4);
  router.poke(); await router.drain(); assert.ok(sent.length > 0); assert.ok(sent.every(text => !text.includes(KEY)));
  const server = new AgentHookServer({ store: f.store, seats: { ...f.seats, other: { ...f.seats.other!, private: false } }, now: () => 10,
    ownerUserId: 'owner', guard: buildGuard({}, [], 1000, { seats: true }), destination: () => 'app:owner', log() {} });
  // Test the existing CLI text gate at its boundary, without a socket.
  const scan = server as unknown as { scanTaskText(seat: string, text: string): { error?: string } | undefined };
  assert.equal(scan.scanTaskText('other', KEY), undefined);
  assert.equal(scan.scanTaskText('other', 'li.wei@acme-corp.cn')?.error, 'prompt-personal');
});

test('实际 task pick 不再因 noPrivate 排除来源，仍独立于总开关', async t => {
  // Who gets the work comes from the Agent page, so this case runs on a switched catalog:
  // 改东西 lists the Claude account, and that account's source is the one marked noPrivate below.
  const pLead = pickOf('codex', 'lead', 'gpt-6.1-sol'), pOther = pickOf('claude-code', 'other', 'claude-sonnet-5');
  const catalog: Catalog = {
    codex: { label: 'Codex', runner: 'codex', accounts: { lead: { label: 'Lead', cost: 'subscription', private: true, models: [{ id: 'gpt-6.1-sol', label: 'Sol', maker: 'openai' }] } } },
    'claude-code': { label: 'Claude Code', runner: 'claude', accounts: { other: { label: 'Other', cost: 'subscription', private: true, models: [{ id: 'claude-sonnet-5', label: 'Sonnet', maker: 'anthropic' }] } } },
  };
  const row = (p: AgentPick) => ({ kind: 'cli', adapter: p.agent === 'codex' ? 'codex' : 'claude', model: p.model, agent_pick: pickKey(p), argv_rw: ['write'], argv_ro: ['read'] });
  const aiw = { seats: Object.fromEntries(([['lead', pLead], ['other', pOther]] as const).flatMap(([name, p]) =>
    [[name, row(p)], ...(['rw', 'ro', 'text'] as const).map(use => [transportName(p, use), row(p)])])), fallback: {} };
  const f = catalogFixture(t, { catalog, main: pLead, aliases: { lead: pLead, other: pOther }, aiw, stateInSubdir: true,
    lanes: { change: { primary: { kind: 'pick', pick: pOther }, backups: [] } } });
  setPrivacyMask(f.heyaHome, true); setHandsoff(f.heyaHome, true);
  const pub = join(f.home, 'public.json');
  writeFileSync(pub, JSON.stringify({ seats: {}, fallback: {} }));
  const created = await startTask({ title: '私密任务', prompt: '整理资料', privateWork: true, seat: 'lead' }, { store: f.store, seats: f.seats,
    defaultCwd: f.home, kinds: ['codex', 'claude'], now: () => 5, poke() {}, destination: () => 'app:owner' });
  assert.ok('id' in created);
  const session = f.store.createAgentSession({ logical: `task:${created.id}`, kind: 'codex', seat: 'lead', model: 'gpt-6.1-sol', agentName: 'pick', cwd: f.home, tokenHash: hashAgentToken('b'.repeat(64)) }, 6);
  const deps = { store: f.store, seats: f.seats, aiwConfig: f.aiwConfig, aiwPublicConfig: pub, aiwState: f.home, now: () => 10 };
  const seatsOf = (answer: Record<string, unknown>) => (answer.candidates as { seat: string }[]).map(c => c.seat);
  assert.deepEqual(seatsOf(taskPickCommand(deps, session, { action: 'pick' })), [transportName(pOther, 'rw')]);
  const source = currentRoster(f.store).models.find(model => model.dispatchNames?.write === transportName(pOther, 'rw'))!.source;
  assert.equal(source, 'claude-code/other');
  setSourceNoPrivate(f.store, source, true);
  assert.equal(currentRoster(f.store).sources.find(s => s.id === source)?.noPrivate, true);
  const picked = taskPickCommand(deps, session, { action: 'pick' });
  assert.deepEqual(seatsOf(picked), [transportName(pOther, 'rw')]);
  assert.doesNotMatch(String(picked.message), /heya ai private-on/);
});

test('二进制派单附件不拒绝且不改字节，记录未扫描并绑定审批摘要', t => {
  const { home } = fixture(t), prompt = join(home, 'brief.txt');
  writeFileSync(prompt, KEY);
  for (const name of ['screen.png', 'report.pdf', 'report.docx', 'data.bin']) {
    const bytes = Buffer.concat([Buffer.alloc(1024 * 1024 + 1, 65), Buffer.from([0, 255, 128, 1])]);
    const path = join(home, name); writeFileSync(path, bytes);
    const command = `aiw other ${home} 600 ${prompt} --attach ${name}`;
    const first = scanDispatch(command, home, () => false, { maskSecrets: true });
    assert.equal(first.action, 'pass'); assert.ok('unscanned' in first); assert.deepEqual(first.unscanned, [name]);
    assert.deepEqual(readFileSync(path), bytes); assert.ok(!readFileSync(prompt, 'utf8').includes(KEY));
    writeFileSync(path, Buffer.from([0, 255, 128, 2]));
    const second = scanDispatch(command, home, () => false, { maskSecrets: true });
    assert.ok('digest' in first && 'digest' in second); assert.notEqual(first.digest, second.digest);
  }
});

test('图片任务实际转发和老板主会话保持附件，noPrivate 来源不再换家', async t => {
  const f = fixture(t), a = f.store.uploadAppAttachment('d', Buffer.from('ffd8ff', 'hex'), 'image/jpeg', 2);
  f.store.db.prepare('UPDATE app_attachments SET usedBy=? WHERE id=?').run(`${f.logical}:1`, a.id);
  const request = f.store.queuedAgentRequests(f.logical)[0]!;
  f.store.db.prepare('UPDATE agent_requests SET content=? WHERE requestId=?').run(`看图 ${a.path}`, request.requestId);
  const batch = f.store.queuedAgentRequests(f.logical);
  assert.equal(allowTaskOutbound(f.store, 'main', batch, f.seats, 'lead', new Set(), 3), true);
  assert.equal(taskOutboundText(f.store, 'main', `看图 ${a.path} ${KEY}`, 'lead'), `看图 ${a.path} ${KEY}`);
  assert.equal(allowTaskOutbound(f.store, f.logical, batch, f.seats, 'lead', new Set(), 3), true);
  const sent: string[] = [];
  const session = f.store.createAgentSession({ logical: f.logical, kind: 'codex', seat: 'lead', agentName: 'image', cwd: f.home, tokenHash: hashAgentToken('e'.repeat(64)) }, 3);
  f.store.setAgentSessionStatus(session.id, 'active', 3);
  const router = new AgentRouter({ home: f.home, store: f.store, seats: f.seats, ownerUserId: 'owner', now: () => 10, log() {},
    herdr: { async prompt(_name, text) { sent.push(text); }, async getAgent() { return { agent_status: 'idle' }; } },
    sessions: { async ensure() { return { state: 'ready', session, agentName: 'image' }; } } });
  t.after(() => router.close()); router.poke(); await router.drain();
  assert.ok(sent.some(text => text.includes(a.path)));
  assert.equal(f.store.db.prepare("SELECT count(*) AS n FROM conversation_events WHERE key LIKE 'privacy-attachment:%'").get()?.n, 1);
  f.store.db.prepare("UPDATE agent_requests SET status='answered' WHERE requestId=?").run(request.requestId);
  f.store.sendAgentTask(f.task.id, '接着看前面的图', 11);
  setSourceNoPrivate(f.store, 'tool:codex', true);
  assert.equal(allowTaskOutbound(f.store, f.logical, f.store.queuedAgentRequests(f.logical), f.seats, 'lead', new Set(), 11), true);
  assert.equal(f.store.agentTask(f.task.id)?.seat, 'lead');
});

test('新名录的 private、trusted 和 noPrivate 全否也都允许私人任务', t => {
  const f = fixture(t);
  const config: Config = { model: { provider: 'faux', responses: [], tokensPerSecond: 0 },
    discord: { transport: 'file', ownerUserId: 'test', inbox: join(f.home, 'in'), outbox: join(f.home, 'out'), failSends: 0 },
    outbox: { retryBaseMs: 1000 }, agents: { codex: { label: '测试来源', runner: 'codex', accounts: {
    one: { label: '甲', cost: 'subscription', private: false, models: [{ id: 'gpt-example', label: '测试模型' }] },
    two: { label: '乙', cost: 'subscription', private: false, models: [{ id: 'gpt-example', label: '测试模型' }] },
  } } } };
  for (const id of ['codex/one', 'codex/two']) f.pref(id, false);
  let roster = activeRoster(f.store, config);
  assert.equal(roster.models.length, 2);
  for (const model of roster.models) assert.equal(admitAi(model.seat, { store: f.store, roster }).ok, true);
  setSourceNoPrivate(f.store, 'codex/one', true); roster = activeRoster(f.store, config);
  for (const model of roster.models) assert.equal(admitAi(model.seat, { store: f.store, roster }).ok, true);
});
