import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store/index.ts';
import type { SeatTable } from '../src/config/index.ts';
import { registerRoster } from '../src/team/context.ts';
import { setPrivacyMask, prepareOutbound } from '../src/security/outbound.ts';
import { freeSourceConsent, noteUnscanned } from '../src/security/privacy-state.ts';
import { allowTaskOutbound, taskOutboundText } from '../src/security/task-privacy.ts';
import { scanDispatch } from '../src/agent/dispatch-scan.ts';
import { AgentHookServer } from '../src/agent/hook-server.ts';
import { AgentRouter } from '../src/agent/router.ts';
import { buildGuard } from '../src/agent/guard.ts';
import { hashAgentToken } from '../src/agent/token.ts';
import { startTask, taskPrompt } from '../src/agent/tasks.ts';
import { HANDSOFF_PROMPT, LEGACY_HANDSOFF_PROMPTS, setHandsoff } from '../src/agent/handsoff-flag.ts';
import { taskTimeline } from '../src/channels/app/tasks.ts';
import { refusedSecret } from '../src/channels/app/task-routes.ts';
import type { AppChannel } from '../src/channels/app/index.ts';
import type { AppResponse } from '../src/channels/app/http.ts';

const KEY = 'ghp_FAKEfake0123456789abcdefghijklmnop';
const URL = 'https://example.com/list?keyword=rust&code=1';
function fixture(t: TestContext, mask = true) {
  const home = mkdtempSync(join(tmpdir(), 'heya-privacy-final-')), store = new Store(join(home, 'heya.db'));
  t.after(() => { store.close(); rmSync(home, { recursive: true, force: true }); });
  if (mask) setPrivacyMask(home, true);
  store.setEventOutlets({ ownerUserId: 'owner' });
  const seats: SeatTable = {
    free: { adapter: 'claude', label: 'free', model: 'test', cost: 'free', private: false, canMain: true, canLead: true },
    own: { adapter: 'codex', label: 'own', model: 'test', cost: 'paid', private: true, canMain: true, canLead: true },
  };
  registerRoster(store, { seats });
  const deps = { store, seats, defaultCwd: home, kinds: ['claude', 'codex'] as ('claude' | 'codex')[], now: () => 10, poke() {}, destination: () => 'app' };
  const task = () => store.createAgentTask({ title: '测试', cwd: home, kind: 'codex', model: 'test', effort: null, seat: 'own', outlet: 'app' }, () => '整理', 1);
  const attach = (id: number, path: string) => store.db.prepare("INSERT INTO app_attachments(id,direction,deviceId,path,mime,size,sha256,createdAt,usedBy,usedAt,name,kind) VALUES ('a','in','d',?,'text/plain',8,'fake',1,?,1,'big.txt','file')").run(path, `task:${id}:1`);
  return { home, store, seats, deps, task, attach };
}

test('F1 三开关默认关闭：普通查询 URL 免费派单放行', t => {
  const f = fixture(t, false), path = join(f.home, 'brief.md'); writeFileSync(path, URL);
  assert.equal(scanDispatch(`aiw free ${f.home} 600 ${path}`, f.home, () => false, {}).action, 'pass');
  assert.equal(readFileSync(path, 'utf8'), URL);
  assert.equal(prepareOutbound(URL, { source: 'free' }, { enabled: false }).text, URL);
});

test('F1 三开关默认关闭：App 免费开单检查放行普通 URL', t => {
  const f = fixture(t, false);
  const app = { store: f.store, options: { seats: f.seats }, log() {} } as unknown as AppChannel;
  assert.equal(refusedSecret(app, 'free', URL, 'd', 'new', { json() {}, error() {} } as unknown as AppResponse), false);
});

for (const action of ['start', 'send']) test(`F1 三开关默认关闭：CLI task ${action} 放行普通 URL`, async t => {
  const f = fixture(t, false), token = 'f'.repeat(64);
  const session = f.store.createAgentSession({ logical: 'main', kind: 'codex', seat: 'own', agentName: 'main', cwd: f.home, tokenHash: hashAgentToken(token) }, 1);
  f.store.setAgentSessionStatus(session.id, 'active', 2);
  const server = new AgentHookServer({ store: f.store, seats: f.seats, tasks: f.deps, now: () => 10, ownerUserId: 'owner',
    guard: buildGuard({}, [], 1000, { seats: true }), destination: () => 'app', log() {} });
  const call = (payload: Record<string, unknown>) => server.handle({ v: 1, op: 'task', token, payload }, new AbortController().signal);
  const made = await call({ action: 'start', title: '查资料', prompt: action === 'start' ? URL : '整理', seat: 'free' });
  assert.equal(made.ok, true, JSON.stringify(made));
  if (action === 'send') assert.equal((await call({ action: 'send', id: made.id, text: URL })).ok, true);
});

for (const state of ['active', 'none', 'ended']) for (const alternative of [false, true]) test(`F2 主会话 ${state} 拒绝后提示并${alternative ? '换可用来源' : '保留队列'}`, async t => {
  const f = fixture(t); f.seats.free!.account = 'hosted';
  if (!alternative) delete f.seats.own;
  registerRoster(f.store, { seats: f.seats, accounts: { hosted: { kind: 'api', agent: 'claude', label: '免费', free: 'xhz', baseUrl: 'http://127.0.0.1:9999/free/xhz', apiKeyCommand: ['false'] } } });
  if (state !== 'none') {
    const session = f.store.createAgentSession({ logical: 'main', kind: 'claude', seat: 'free', agentName: 'main', cwd: f.home, tokenHash: hashAgentToken('a'.repeat(64)) }, 1);
    f.store.setAgentSessionStatus(session.id, state === 'ended' ? 'ended' : 'active', 2);
  }
  freeSourceConsent(f.store, 'account:hosted', 'owner', 3);
  f.store.decideApproval(f.store.approvalForCall('privacy-free:account:hosted')!.id, 'reject', 'owner', 'owner', 4);
  const sent: string[] = [];
  const router = new AgentRouter({ home: f.home, store: f.store, seats: f.seats, seat: 'free', ownerUserId: 'owner', now: () => 10, log() {},
    herdr: { async prompt(name) { sent.push(name); }, async getAgent() { return { agent_status: 'idle' }; } },
    sessions: {
      async end(row) { f.store.setAgentSessionStatus(row.id, 'ended', 10); },
      async ensure() {
        let row = f.store.currentAgentSession('main');
        if (!row) {
          const seat = f.store.previousAgentOptions('main')?.seat ?? 'free';
          row = f.store.createAgentSession({ logical: 'main', kind: seat === 'free' ? 'claude' : 'codex', seat, agentName: seat!, cwd: f.home, tokenHash: hashAgentToken(`new-session:${seat}`) }, 10);
          f.store.setAgentSessionStatus(row.id, 'active', 10);
        }
        return { state: 'ready', session: row, agentName: row.agentName };
      },
    } });
  t.after(() => router.close());
  router.admit({ id: 'reply', requestId: 'discord:reply', authorId: 'owner', dm: true, content: '继续整理' });
  await router.pump(); await router.pump(); await router.pump();
  const notices = f.store.db.prepare("SELECT content FROM outbox WHERE sourceReplyId LIKE 'privacy:%'").all();
  assert.equal(notices.filter(r => String(r.content).includes('heya privacy-mask consent reset account:hosted')).length, 1);
  assert.deepEqual(sent, alternative ? ['own'] : []);
  if (!alternative) assert.equal(f.store.agentRequest('discord:reply')?.status, 'queued');
});

for (const mode of ['brief', 'attach', 'remote', 'task']) test(`F3 1 MiB 以上文本仍遮罩：${mode}`, t => {
  const f = fixture(t), path = join(f.home, 'big.txt'), text = '普通记录\n'.repeat(100_000) + KEY + '\n' + URL;
  assert.ok(Buffer.byteLength(text) > 1024 * 1024); writeFileSync(path, text);
  let output: string;
  if (mode === 'task') {
    const task = f.task(); f.attach(task.id, path);
    output = taskOutboundText(f.store, `task:${task.id}`, `文件 ${path}`, 'own');
    assert.ok(!output.includes(path)); assert.equal(readFileSync(path, 'utf8'), text);
  } else {
    const brief = join(f.home, 'brief.txt'); writeFileSync(brief, '整理资料');
    const command = mode === 'remote' ? `heya computer dispatch peer free project ${path}`
      : `aiw free ${f.home} 600 ${mode === 'attach' ? brief + ' --attach big.txt' : path}`;
    const scan = scanDispatch(command, f.home, () => false, { maskSecrets: true });
    assert.equal(scan.action, 'pass'); assert.ok(!('unscanned' in scan) || !scan.unscanned?.length);
    output = readFileSync(path, 'utf8');
  }
  assert.ok(!output.includes(KEY)); assert.ok(output.includes('keyword=rust&code=[密钥已遮住#')); assert.match(output, /密钥已遮住/);
});

test('F3 超 20 MiB 文本原样放行，未扫描事件在任务页可见且幂等', t => {
  const f = fixture(t), task = f.task(), path = join(f.home, 'big.txt');
  writeFileSync(path, 'x'.repeat(20 * 1024 * 1024 + 1) + KEY); f.attach(task.id, path);
  const scan = scanDispatch(`aiw free ${f.home} 600 ${path}`, f.home, () => false, { maskSecrets: true });
  assert.equal(scan.action, 'pass'); assert.ok('unscanned' in scan && scan.unscanned?.includes('big.txt'));
  for (let i = 0; i < 2; i++) {
    assert.equal(taskOutboundText(f.store, `task:${task.id}`, path, 'own'), path);
    noteUnscanned(f.store, `task:${task.id}`, 'dispatch', ['big.txt'], 10);
  }
  assert.ok(taskTimeline(f.store, task.id).some(row => String(row.text).includes('附件未扫描：big.txt')));
  assert.equal(f.store.db.prepare("SELECT count(*) n FROM conversation_events WHERE key='privacy-attachment:dispatch:big.txt'").get()?.n, 1);
});

test('F3 任务页未扫描记录隔离其他任务，并兼容旧的非 JSON 事件', t => {
  const f = fixture(t), task = f.task(), other = f.task();
  noteUnscanned(f.store, `task:${task.id}`, 'here', ['本单.txt'], 10);
  noteUnscanned(f.store, `task:${other.id}`, 'other', ['别单.txt'], 11);
  f.store.writeEvent('old-event', 'out', 'app', null, '历史', {}, 12);
  f.store.db.prepare("UPDATE conversation_events SET data='not-json' WHERE key='old-event'").run();
  const timeline = taskTimeline(f.store, task.id).map(row => String(row.text)).join('\n');
  assert.ok(timeline.includes('本单.txt')); assert.ok(!timeline.includes('别单.txt'));
});

test('F3 恰好 20 MiB 文本遮罩；关闭时仍使用原 1 MiB 守卫上限', t => {
  const f = fixture(t), path = join(f.home, 'boundary.txt');
  const prefix = '一行记录\n'.repeat(100_000), size = 20 * 1024 * 1024;
  writeFileSync(path, prefix + ' '.repeat(size - Buffer.byteLength(prefix) - KEY.length) + KEY);
  const command = `aiw free ${f.home} 600 ${path}`;
  assert.equal(scanDispatch(command, f.home, () => false, {}).action, 'deny');
  const scan = scanDispatch(command, f.home, () => false, { maskSecrets: true });
  assert.equal(scan.action, 'pass'); assert.ok(!('unscanned' in scan) || !scan.unscanned?.length);
  assert.ok(!readFileSync(path, 'utf8').includes(KEY));
});

test('F4 仅审批表存在时 privacy-free 批准不回滚，之后同意自愈', t => {
  const f = fixture(t);
  const a = f.store.createApproval('privacy-free:hosted', 'privacy-free', { source: 'hosted' }, 'owner', 1000, 1, () => '免费来源说明');
  assert.equal(f.store.decideApproval(a.id, 'approve', 'owner', 'owner', 2), true);
  assert.equal(f.store.approval(a.id)?.status, 'approved');
  assert.equal(freeSourceConsent(f.store, 'hosted', 'owner', 3), true);
  f.store.expireApprovals(2000);
  assert.equal(freeSourceConsent(f.store, 'hosted', 'owner', 2001), true);
});

// 'ssh' (a computer reached only over SSH) takes no new task since #164: refused before any prompt is written.
test('F5 handsoff：SSH 直连的电脑不再开新任务', async t => {
  const f = fixture(t); setHandsoff(f.home, true);
  assert.deepEqual(await startTask({ title: '整理', prompt: '整理资料', seat: 'own', machine: 'ssh' }, { ...f.deps, machine: () => ({ host: 'remote', home: '/tmp/remote' }) }), { error: 'machine-ssh' });
});
for (const machine of ['peer:remote', 'local']) test(`F5 handsoff 说明仅本机执行任务添加：${machine}`, async t => {
  const f = fixture(t); setHandsoff(f.home, true);
  const result = await startTask({ title: '整理', prompt: '整理资料', seat: 'own', machine }, { ...f.deps,
    machine: () => ({ host: 'remote', home: '/tmp/remote' }), pin: () => ({ name: '另一台' }) });
  assert.ok('id' in result, JSON.stringify(result));
  assert.equal(f.store.agentRequest(`task:${result.id}:1`)!.content.includes(HANDSOFF_PROMPT), machine === 'local');
});

test('F5 任务首条时间线剥掉改版前的 handsoff 说明', t => {
  const { home, store } = fixture(t);
  const prompt = '整理资料';
  const [legacy] = LEGACY_HANDSOFF_PROMPTS;
  assert.notEqual(legacy, HANDSOFF_PROMPT);
  const task = store.createAgentTask({ title: '整理', cwd: home, kind: 'codex', model: 'test', effort: null, seat: 'own', outlet: 'app', handsOff: false },
    id => taskPrompt(id, prompt) + legacy, 1);
  assert.equal(taskTimeline(store, task.id)[0]?.text, prompt);
});
