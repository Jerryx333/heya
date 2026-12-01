import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store/index.ts';
import type { SeatTable } from '../src/config/index.ts';
import { registerRoster } from '../src/team/context.ts';
import { policy, writePolicy } from '../src/team/policy.ts';
import { privacyMaskCli, setPrivacyMask, prepareOutbound } from '../src/security/outbound.ts';
import { allowTaskOutbound, startPrivate, taskOutboundText } from '../src/security/task-privacy.ts';
import { setSourceNoPrivate } from '../src/security/privacy-state.ts';
import { scanDispatch } from '../src/agent/dispatch-scan.ts';
import { startTask } from '../src/agent/tasks.ts';
import { Suggester } from '../src/channels/app/suggest.ts';
import { redact } from '../src/security/redact.ts';
import { taskTimeline } from '../src/channels/app/tasks.ts';

function fixture(t: TestContext, free = false, alternative = true) {
  const home = mkdtempSync(join(tmpdir(), 'heya-privacy-review-')), store = new Store(join(home, 'heya.db'));
  t.after(() => { store.close(); rmSync(home, { recursive: true, force: true }); });
  setPrivacyMask(home, true);
  store.setEventOutlets({ ownerUserId: 'owner' });
  const seats: SeatTable = {
    lead: { adapter: 'claude', label: 'lead', model: 'test', cost: 'paid', private: true, canMain: true, canLead: true, ...(free ? { account: 'free' } : {}) },
    ...(alternative ? { other: { adapter: 'codex', label: 'other', model: 'test', cost: 'paid', private: true, canMain: true, canLead: true } as const } : {}),
  };
  registerRoster(store, { seats, ...(free ? { accounts: { free: { kind: 'api' as const, agent: 'claude' as const, label: '免费来源', free: 'xhz' as const,
    baseUrl: 'http://127.0.0.1:9999/free/xhz', apiKeyCommand: ['false'] } } } : {}) });
  const task = store.createAgentTask({ title: '测试', cwd: home, kind: 'claude', model: 'test', effort: null, seat: 'lead', outlet: 'app' }, () => '整理资料', 1);
  const logical = `task:${task.id}`, batch = () => store.queuedAgentRequests(logical);
  const allow = (seat = 'lead') => allowTaskOutbound(store, logical, batch(), seats, seat, new Set(), 10);
  const attach = (path: string) => store.db.prepare("INSERT INTO app_attachments(id,direction,deviceId,path,mime,size,sha256,createdAt,usedBy,usedAt,name,kind) VALUES ('a','in','d',?,'text/plain',8,'fake',1,?,1,'a.txt','file')").run(path, batch()[0]!.requestId);
  return { home, store, seats, task, logical, batch, allow, attach };
}

for (const rejected of [false, true]) test(`P1-1 ${rejected ? '拒绝' : '未回答'}免费说明时自动换可用来源`, t => {
  const f = fixture(t, true);
  if (rejected) {
    f.allow();
    const a = f.store.approvalForCall('privacy-free:account:free')!;
    f.store.decideApproval(a.id, 'reject', 'owner', 'owner', 11);
  }
  assert.equal(f.allow(), false);
  assert.equal(f.store.agentTask(f.task.id)?.seat, 'other');
  assert.equal(f.allow('other'), true);
});

test('P1-1 无其他来源时等待和拒绝均明确提示，reset 可重新说明', t => {
  const f = fixture(t, true, false);
  f.allow();
  const notices = () => f.store.db.prepare("SELECT content FROM outbox WHERE sourceReplyId LIKE 'privacy:%'").all().map(r => String(r.content)).join('\n');
  assert.match(notices(), /等你同意免费来源说明/);
  assert.ok(taskTimeline(f.store, f.task.id).some(row => /等你同意免费来源说明/.test(String(row.text))));
  const a = f.store.approvalForCall('privacy-free:account:free')!;
  f.store.decideApproval(a.id, 'reject', 'owner', 'owner', 11);
  f.allow(); f.allow();
  assert.match(notices(), /未同意.*来源/);
  privacyMaskCli(['consent', 'reset', 'account:free'], f.home);
  f.allow();
  assert.equal(f.store.db.prepare("SELECT count(*) AS n FROM approvals WHERE tool='privacy-free'").get()?.n, 2);
});

test('P1-1 原来源标了 noPrivate 也不再被排除，内容照常送出', t => {
  const f = fixture(t, true);
  f.store.sendAgentTask(f.task.id, '联系 li.wei@acme-corp.cn', 2);
  setSourceNoPrivate(f.store, 'tool:codex', true);
  assert.equal(f.allow('other'), true);
  assert.equal(f.store.db.prepare("SELECT content FROM outbox WHERE sourceReplyId LIKE 'privacy:%'").all().length, 0);
});

test('P1-2 缺失附件的任务和免费主会话继续发送并记录未扫描', t => {
  const f = fixture(t), path = join(f.home, 'missing.txt'); f.attach(path);
  assert.equal(f.allow(), true);
  assert.equal(taskOutboundText(f.store, f.logical, `附件 ${path}`), `附件 ${path}`);
  const g = fixture(t, true, false); g.attach(join(g.home, 'missing.txt'));
  assert.doesNotThrow(() => allowTaskOutbound(g.store, 'main', g.batch(), g.seats, 'lead', new Set(), 10));
  assert.doesNotThrow(() => taskOutboundText(g.store, 'main', `附件 ${join(g.home, 'missing.txt')}`, 'lead'));
  assert.ok(f.store.db.prepare("SELECT 1 FROM conversation_events WHERE text LIKE '附件未扫描：%'").get());
});

test('P1-3 读不到或超限文本不拒绝开单/派单', async t => {
  const f = fixture(t), path = join(f.home, 'big.txt'); writeFileSync(path, 'x'.repeat(20 * 1024 * 1024 + 1)); f.attach(path);
  assert.equal(startPrivate(f.store, '', false, ['a', 'missing']), false);
  f.store.db.prepare('UPDATE app_attachments SET usedBy=NULL,usedAt=NULL WHERE id=?').run('a');
  const result = await startTask({ title: '大附件', prompt: '整理', seat: 'lead' }, { store: f.store, seats: f.seats, defaultCwd: f.home,
    kinds: ['claude', 'codex'], now: () => 10, poke() {}, destination: () => 'app' }, { attachments: ['a'], deviceId: 'd' });
  assert.ok('id' in result);
  const prompt = join(f.home, 'brief.txt'); writeFileSync(prompt, '整理');
  for (const attachment of ['big.txt', 'missing.txt']) {
    const scan = scanDispatch(`aiw lead ${f.home} 600 ${prompt} --attach ${attachment}`, f.home, () => true, { maskSecrets: true });
    assert.equal(scan.action, 'pass'); assert.ok('unscanned' in scan && scan.unscanned?.includes(attachment));
  }
  assert.equal(scanDispatch(`aiw lead ${f.home} 600 ${path}`, f.home, () => true, { maskSecrets: true }).action, 'pass');
});

test('P1-3/P1-4 远端私有派单同样保留写法和未扫描行为', t => {
  const f = fixture(t), path = join(f.home, 'brief.txt'), key = 'ghp_FAKEfake0123456789abcdefghijklmnop';
  writeFileSync(path, key);
  assert.equal(scanDispatch(`cd ${f.home} && heya computer dispatch peer lead project brief.txt`, f.home, () => true, { maskSecrets: true }).action, 'pass');
  assert.ok(!readFileSync(path, 'utf8').includes(key));
  for (const file of [path, join(f.home, 'missing.txt')]) {
    writeFileSync(path, 'x'.repeat(20 * 1024 * 1024 + 1));
    const scan = scanDispatch(`heya computer dispatch peer lead project ${file}`, f.home, () => true, { maskSecrets: true });
    assert.equal(scan.action, 'pass'); assert.ok('unscanned' in scan && scan.unscanned?.length);
  }
});

test('P1-4 私有座位支持 cd 和多条派单，并遮住内容；免费 shape 不变', t => {
  const f = fixture(t), key = 'ghp_FAKEfake0123456789abcdefghijklmnop', path = join(f.home, 'brief.txt');
  for (const command of [`cd ${f.home} && aiw lead ${f.home} 600 brief.txt`, `aiw lead ${f.home} 600 ${path}; aiw other ${f.home} 600 ${path}`]) {
    writeFileSync(path, key);
    assert.equal(scanDispatch(command, f.home, () => true, { maskSecrets: true }).action, 'pass');
    assert.ok(!readFileSync(path, 'utf8').includes(key));
    assert.equal(scanDispatch(command, f.home, () => false, { maskSecrets: true }).action, 'deny');
  }
});

test('P2-1 URL 参数遮罩保留普通参数，重复值共用编号', () => {
  for (const name of ['sig', 'code', 'pwd', 'session', 'sid', 'auth', 'key', 'ticket', 'jwt', 'cookie']) {
    const text = `https://x.test/cb?${name}=fake123value&normal=keep;token=fake123value`;
    const masked = prepareOutbound(text, { source: 'x' }, { enabled: true }).text;
    assert.equal(masked, `https://x.test/cb?${name}=[密钥已遮住#1]&normal=keep;token=[密钥已遮住#1]`);
    assert.ok(!masked.includes('fake123value'));
  }
});

test('P2-1b URL 参数名按单词匹配，含密钥词的部分才遮', () => {
  const keep = ['viewkey', 'keyword', 'passage', 'authors', 'episode', 'barcode', 'monkey', 'hotkey'];
  for (const name of keep) {
    const text = `https://x.test/cb?${name}=fake123value`;
    const masked = prepareOutbound(text, { source: 'x' }, { enabled: true }).text;
    assert.equal(masked, text);
  }
  const mask = ['access_token', 'api_key', 'X-Amz-Signature', 'accessKeyId', 'sessionId', 'client_secret', 'accesstoken', 'authtoken', 'clientsecret', 'secretkey'];
  for (const name of mask) {
    const text = `https://x.test/cb?${name}=fake123value&viewkey=keep`;
    const masked = prepareOutbound(text, { source: 'x' }, { enabled: true }).text;
    assert.equal(masked, `https://x.test/cb?${name}=[密钥已遮住#1]&viewkey=keep`);
    assert.ok(!masked.includes('fake123value'));
  }
});

test('F1 redact 恢复 main 的普通查询参数行为', () => {
  assert.equal(redact('https://example.com/list?keyword=rust&code=1'), 'https://example.com/list?keyword=***&code=***');
});

test('P2-2 遮罩开启时个人信息草稿不调用模型', async () => {
  let calls = 0; const model = new Suggester(async () => { calls++; return '继续'; });
  assert.equal(await model.suggest('d', '联系 li.wei@acme-corp.cn', new AbortController().signal, { mask: true }), '');
  assert.equal(calls, 0);
});

test('P2-2 Mac 灰字传递当前输入框的任务身份', () => {
  const api = readFileSync(new URL('../apps/desktop/internal/heyaapi/suggest.go', import.meta.url), 'utf8');
  assert.match(api, /json:"taskId,omitempty"/);
  const ui = readFileSync(new URL('../apps/desktop/ui_completion.go', import.meta.url), 'utf8');
  assert.match(ui, /a\.askGuess\(s, \*spec\.draft, spec\.taskId\)/);
});

test('P2-3 残缺私钥从 BEGIN 遮至末尾', () => {
  assert.equal(prepareOutbound('前言\n-----BEGIN RSA PRIVATE KEY-----\nfakePartial012345\n', { source: 'x' }, { enabled: true }).text, '前言\n[密钥已遮住#1]');
  assert.equal(prepareOutbound('-----BEGIN PRIVATE KEY-----\nfakePartial012345\nhttps://x.test/?token=fake123value', { source: 'x' }, { enabled: true }).text, '[密钥已遮住#1]');
});

test('P3-1 开单不再因旧信任底线或 noPrivate 拒绝', async t => {
  const f = fixture(t), p = policy(f.store); p.guards['private-to-trusted'] = true; writePolicy(f.store, p, 2);
  f.store.db.prepare('INSERT OR REPLACE INTO source_prefs(source,trusted) VALUES (?,0)').run('tool:claude');
  for (const noPrivate of [false, true]) {
    setSourceNoPrivate(f.store, 'tool:claude', noPrivate);
    const result = await startTask({ title: '私密', prompt: '联系 li.wei@acme-corp.cn', seat: 'lead' }, { store: f.store, seats: f.seats,
      defaultCwd: f.home, kinds: ['claude', 'codex'], now: () => 10, poke() {}, destination: () => 'app' });
    assert.ok('id' in result);
  }
});

test('P3-3 UUID 键值不遮', () => {
  for (const prefix of ['"key": ', 'API_KEY=', '密钥为 ']) {
    const text = `${prefix}"3f2504e0-4f89-11d3-9a0c-0305e82c3301"`;
    assert.equal(prepareOutbound(text, { source: 'x' }, { enabled: true }).text, text);
  }
});

test('P3-4 阻塞批次不反复读全历史；新请求和附件集合触发重扫', t => {
  const f = fixture(t, true, false); let reads = 0;
  const original = f.store.agentRequest.bind(f.store);
  f.store.agentRequest = id => { reads++; return original(id); };
  f.allow(); const first = reads; assert.ok(first > 0);
  f.allow(); f.allow(); assert.equal(reads, first);
  f.store.sendAgentTask(f.task.id, '新正文', 12); f.allow(); assert.ok(reads > first);
  const second = reads; f.attach(join(f.home, 'missing.txt')); f.allow(); assert.ok(reads > second);
});
