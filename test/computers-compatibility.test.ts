import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ts from 'typescript';
import { Store } from '../src/store/index.ts';
import { canSendEnvelope, compatibility, kinds, UNSUPPORTED_FEATURE } from '../src/computers/compatibility.ts';
import { buildGuard } from '../src/agent/guard.ts';
import { Handoff } from '../src/computers/handoff.ts';
import { due, enqueue, flush, type Envelope } from '../src/computers/outbox.ts';
import { forwardedRows, forwardedState, recordForwarded } from '../src/computers/forwarded.ts';
import { legacyPeer } from './helpers/computer-legacy-peer.ts';

function stores(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'heya-compatibility-'));
  const old = process.env.HEYA_HOME;
  process.env.HEYA_HOME = home;
  const a = new Store(join(home, 'a.db')), b = new Store(join(home, 'b.db'));
  t.after(() => {
    a.close(); b.close(); rmSync(home, { force: true, recursive: true });
    if (old === undefined) delete process.env.HEYA_HOME;
    else process.env.HEYA_HOME = old;
  });
  return { home, a, b };
}

test('主版本区间交集、两个过旧方向、缺失和非法读数', () => {
  assert.equal(compatibility({ protocol: 1 }), 'compatible');
  assert.equal(compatibility({ protocol: 3, minProtocol: 1 }), 'compatible');
  assert.equal(compatibility({ protocol: 1 }, { protocol: 3, minProtocol: 2 }), 'peer-too-old');
  assert.equal(compatibility({ protocol: 2 }), 'local-too-old');
  for (const malformed of [{}, { protocol: 0 }, { protocol: 1, minProtocol: 2 }, { protocol: 1, minProtocol: null }, { protocol: 1.5 }])
    assert.equal(compatibility(malformed), 'invalid');
  assert.equal(compatibility(undefined), 'unknown');
});

test('当前 main 的冻结收件表完整通过守门，#984 前只发送基线信封', async t => {
  const { a, b } = stores(t);
  for (const version of ['main', 'before-984'] as const) {
    const peer = legacyPeer(version, b);
    for (const kind of Object.keys(kinds)) enqueue(a.db, 'B', { task: 1, epoch: 0, kind }, 1000);
    const wire: string[] = [];
    await flush(a.db, async (_peer, batch) => {
      const allowed = batch.filter(e => canSendEnvelope(peer.status.features, e));
      wire.push(...allowed.map(e => e.kind));
      peer.inbox('A', allowed, 1000);
      return batch.map(e => e.id);
    }, ['B'], 1000);
    assert.deepEqual(new Set(wire), peer.known);
    assert.deepEqual(peer.handled.map(e => e.kind), wire);
  }
});

test('新旧双向和新新交接实际发送开单与补话', async t => {
  const { home, a, b } = stores(t);
  const main = legacyPeer('main', b);
  const current = [...main.status.features!, UNSUPPORTED_FEATURE];
  let target: Handoff, source: Handoff;
  let legacyReceive = false;
  let peerFeatures: string[] = main.status.features!;
  const outbound: string[] = [];
  const base = { heyaHome: home, now: () => 1000, kinds: ['claude'], log: () => {}, outlet: () => 'app',
    taskDir: () => home, poke: () => {}, taskAction: async () => {}, policy: () => buildGuard({}, [], 60_000) };
  target = new Handoff({ ...base, store: b, featuresOf: () => peerFeatures,
    send: async (_peer, envelopes) => (source.inbox('B', { envelopes }).body as { stored: string[] }).stored });
  source = new Handoff({ ...base, store: a, featuresOf: () => peerFeatures,
    send: async (_peer, envelopes) => {
      const allowed = envelopes.filter(e => canSendEnvelope(peerFeatures, e));
      outbound.push(...allowed.map(e => e.kind));
      if (legacyReceive) {
        assert.ok(allowed.every(e => main.known.has(e.kind)));
        // The frozen whitelist applies at the wire, then the legacy business handlers run.
        return (target.inbox('A', { envelopes: allowed.filter(e => main.known.has(e.kind)) }).body as { stored: string[] }).stored;
      }
      return (target.inbox('A', { envelopes: allowed }).body as { stored: string[] }).stored;
    } });
  for (const combination of ['new-to-main', 'main-to-new', 'new-to-new']) {
    legacyReceive = combination === 'new-to-main';
    peerFeatures = combination === 'new-to-new' ? current : main.status.features!;
    const task = a.createAgentTask({ title: combination, cwd: home, kind: 'claude', model: null, effort: null, outlet: 'app', machine: 'peer:B' }, () => '开单', 1000);
    source.forward(task);
    await source.tick(); await target.tick();
    const remote = a.prepare('SELECT remote FROM computer_away WHERE task=?').get(task.id)?.remote;
    assert.equal(typeof remote, 'number', combination);
    a.sendAgentTask(task.id, '补话', 1001);
    source.forward(a.agentTask(task.id)!);
    await source.tick(); await target.tick();
    assert.ok(b.queuedAgentRequests(`task:${remote}`).some(r => r.content.includes('补话')), combination);
  }
  assert.deepEqual(outbound.filter(kind => kind === 'start' || kind === 'message'), ['start', 'message', 'start', 'message', 'start', 'message']);
});

test('未知信、stored 与回执可重发，原信去重且旧 epoch 只确认收件', async t => {
  const { home, a, b } = stores(t);
  const logs: string[] = [];
  const handoff = (store: Store, features: string[]) => new Handoff({ store, heyaHome: home, now: () => 1000, kinds: [],
    log: line => logs.push(line), outlet: () => 'app', taskDir: () => home, poke: () => {},
    taskAction: async () => {}, featuresOf: () => features, send: async () => [] });
  const ha = handoff(a, [UNSUPPORTED_FEATURE]), hb = handoff(b, [UNSUPPORTED_FEATURE]);
  const task = a.createAgentTask({ title: '测试', cwd: home, kind: 'claude', model: null, effort: null, outlet: 'app', machine: 'peer:B' }, () => '开始', 1000);
  a.prepare('INSERT INTO computer_away(task,peer,epoch,at) VALUES (?,?,0,?)').run(task.id, 'B', 1000);
  const future = (id: string) => ({ id, task: task.id, epoch: 0, kind: 'future-kind', privateText: 'never-in-log' });
  enqueue(a.db, 'B', future('old'), 1000);
  enqueue(a.db, 'B', future('first'), 1000);
  recordForwarded(a.db, task.id, 'request', 'first', 1000);
  let attempts = 0;
  const send = async (_peer: string, envelopes: Envelope[]) => {
    if (++attempts === 1) return []; // original lost
    const reply = hb.inbox('A', { envelopes }).body as { stored: string[] };
    return attempts === 2 ? [] : reply.stored; // stored lost
  };
  for (let i = 0; i < 3; i++) await flush(a.db, send, ['B'], 1000);
  assert.deepEqual(due(a.db, 'B'), []);
  assert.equal(logs.length, 2);
  assert.ok(logs.every(line => !line.includes('never-in-log')));
  const restarted = handoff(b, [UNSUPPORTED_FEATURE]);
  assert.equal(restarted.inbox('A', { envelopes: [future('first')] }).status, 200);
  const [old, first] = due(b.db, 'A');
  assert.ok(old && first);
  await flush(b.db, async () => [], ['A'], 1000); // receipt lost
  ha.inbox('B', { envelopes: [first, first, { ...first, id: 'another-receipt' }] });
  assert.equal(forwardedRows(a.db, task.id)[0]?.unsupportedAt, 1000);
  assert.deepEqual(forwardedState(a.db, task.id, 1000).undeliveredAt, []);
  a.prepare('UPDATE computer_away SET epoch=1 WHERE task=?').run(task.id);
  assert.deepEqual(ha.inbox('B', { envelopes: [old] }).body, { stored: [old.id], pauses: [] });
  assert.equal(a.prepare("SELECT COUNT(*) n FROM agent_requests WHERE content LIKE '%对方版本太旧%'").get()?.n, 1);
  assert.deepEqual(due(a.db, 'B'), []);
  assert.deepEqual(handoff(b, []).inbox('old-peer', { envelopes: [future('legacy')] }).body, { stored: ['legacy'], pauses: [] });
  assert.deepEqual(due(b.db, 'old-peer'), []);
});

test('生产 enqueue 的常量、展开对象和动态 kind 全部登记', () => {
  const root = join(import.meta.dirname, '../src');
  const found = new Set<string>();
  // Each raw writer is paired with its gate. These two sync writers intentionally
  // accept peers from their gated callers and are held again at the send boundary.
  const approved = new Map(Object.entries({
    'outbound.ts': ['message'],
    'forwarded.ts': ['message', 'message'],
    'handoff.ts': ["fits(start) ? start : { ...start, files: [] }", "fits(message) ? message : { ...message, files: [] }",
      'selection', 'action', 'answer', 'report', 'state', 'ask', 'ask-ended'],
    'handoff-asks.ts': ['question-answer', 'question-dropped', 'question', 'question-ended'],
    'owner-writes.ts': ['owner-write'],
    'move.ts': ['fits(start) ? start : { ...start, files: [] }', 'abandon'],
    'settings-sync.ts': ['setting'],
    'pause-sync.ts': ['pause'],
    'task-undo.ts': ['undo'],
    'unsupported.ts': ['unsupported'],
  }));
  const rawCalls = new Map<string, string[]>();
  for (const name of readdirSync(root, { recursive: true, encoding: 'utf8' }).filter(name => name.endsWith('.ts'))) {
    const file = ts.createSourceFile(name, readFileSync(join(root, name), 'utf8'), ts.ScriptTarget.Latest, true);
    const initializers = new Map<string, ts.Expression[]>();
    const calls: ts.Expression[] = [];
    const writers = new Set<string>(), namespaces = new Set<string>(), helpers = new Set<string>();
    for (const node of file.statements) {
      if (!ts.isImportDeclaration(node) || !ts.isStringLiteral(node.moduleSpecifier)) continue;
      const source = node.moduleSpecifier.text;
      const bindings = node.importClause?.namedBindings;
      if (source.endsWith('outbound.ts') && bindings && ts.isNamedImports(bindings))
        for (const element of bindings.elements)
          if ((element.propertyName ?? element.name).text === 'enqueueTaskReply') helpers.add(element.name.text);
      if (source !== './outbox.ts' && !source.endsWith('/computers/outbox.ts') ||
          source === './outbox.ts' && !name.startsWith('computers/')) continue;
      if (bindings && ts.isNamespaceImport(bindings)) namespaces.add(bindings.name.text);
      if (bindings && ts.isNamedImports(bindings))
        for (const element of bindings.elements)
          if ((element.propertyName ?? element.name).text === 'enqueue') writers.add(element.name.text);
    }
    const raw: ts.Expression[] = [];
    const visit = (node: ts.Node) => {
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer)
        initializers.set(node.name.text, [...initializers.get(node.name.text) ?? [], node.initializer]);
      if (ts.isCallExpression(node)) {
        const callee = node.expression.getText(file);
        if (writers.has(callee) || [...namespaces].some(namespace => callee === `${namespace}.enqueue`))
          raw.push(node.arguments[2]!);
        if (helpers.has(callee)) calls.push(node.arguments[3]!);
      }
      ts.forEachChild(node, visit);
    };
    visit(file);
    const resolve = (node: ts.Expression, object: boolean): string[] => {
      if (ts.isStringLiteral(node) && !object) return [node.text];
      if (ts.isConditionalExpression(node)) return [...resolve(node.whenTrue, object), ...resolve(node.whenFalse, object)];
      if (ts.isIdentifier(node)) {
        const values = initializers.get(node.text);
        assert.ok(values?.length, `${name}: ${node.text}`);
        return values.flatMap(value => resolve(value, object));
      }
      if (object && ts.isObjectLiteralExpression(node)) {
        const kind = node.properties.find(p => ts.isPropertyAssignment(p) && p.name.getText(file) === 'kind');
        if (kind && ts.isPropertyAssignment(kind)) return resolve(kind.initializer, false);
        return node.properties.filter(ts.isSpreadAssignment).flatMap(p => resolve(p.expression, true));
      }
      if (object && ts.isAsExpression(node)) return resolve(node.expression, object);
      assert.fail(`${name}: unresolved kind in ${node.getText(file)}`);
    };
    if (raw.length) rawCalls.set(name, raw.map(call => {
      const label = ts.isObjectLiteralExpression(call) ? [...new Set(resolve(call, true))].join(',') : call.getText(file);
      // Sync writers and move's private start writer have gates in their callers.
      if (['computers/settings-sync.ts', 'computers/pause-sync.ts'].includes(name) ||
          (name === 'computers/move.ts' && label.startsWith('fits(start)'))) return label;
      const guards: string[] = [];
      for (let node: ts.Node = call; node.parent && !ts.isMethodDeclaration(node.parent) && !ts.isFunctionDeclaration(node.parent); node = node.parent) {
        const parent = node.parent;
        if (ts.isIfStatement(parent)) guards.push(parent.expression.getText(file));
        if (ts.isBlock(parent)) {
          for (const previous of parent.statements) {
            if (previous === node) break;
            if (ts.isIfStatement(previous) && ts.isReturnStatement(previous.thenStatement))
              guards.push(previous.expression.getText(file));
          }
        }
      }
      assert.match(guards.join(' '), /\b(?:canQueue|gate|canAbandon)\(/, `${name}: ${label} 缺少入队守门`);
      return label;
    }));
    if (name !== 'computers/outbound.ts') calls.push(...raw);
    for (const call of calls) {
      const names = resolve(call, true);
      assert.ok(names.length, `${name}: ${call.getText(file)}`);
      for (const kind of names) found.add(kind);
    }
  }
  assert.deepEqual(rawCalls, new Map([...approved].map(([file, entries]) => [`computers/${file}`, entries])));
  assert.deepEqual(found, new Set(Object.keys(kinds)));
});

test('开单收到真实 unsupported 后终结同批信，搬走的旧纪元也清队列', t => {
  const { home, a } = stores(t);
  const handoff = new Handoff({ store: a, heyaHome: home, now: () => 1000, kinds: [],
    log() {}, outlet: () => 'app', taskDir: () => home, poke() {},
    taskAction: async () => {}, send: async () => [] });
  for (const currentEpoch of [1, 2]) {
    const task = a.createAgentTask({ title: '开单', cwd: home, kind: 'claude', model: null, effort: null, outlet: 'app', machine: 'peer:B' }, () => '开始', 1000);
    a.prepare('INSERT INTO computer_away(task,peer,epoch,at) VALUES (?,?,?,?)').run(task.id, 'B', currentEpoch, 1000);
    const id = enqueue(a.db, 'B', { kind: 'start-exact', task: task.id, epoch: 1 }, 1000);
    const follower = enqueue(a.db, 'B', { kind: 'message', task: task.id, epoch: 1 }, 1000);
    recordForwarded(a.db, task.id, 'start', id, 1000);
    recordForwarded(a.db, task.id, 'message', follower, 1000);
    const receipt = { id: `receipt-${currentEpoch}`, kind: 'unsupported', originalId: id, originalKind: 'start-exact',
      task: task.id, epoch: 1, reason: 'unknown-kind' };
    assert.deepEqual(handoff.inbox('B', { envelopes: [receipt] }).body, { stored: [receipt.id], pauses: [] });
    assert.deepEqual(due(a.db, 'B'), []);
    assert.equal(a.agentTask(task.id)?.machine, 'peer:B');
    assert.equal(forwardedRows(a.db, task.id)[1]?.unsupportedAt, 1000);
    assert.equal(forwardedRows(a.db, task.id)[0]?.unsupportedAt, currentEpoch === 1 ? 1000 : null);
    if (currentEpoch === 1) {
      assert.deepEqual(forwardedState(a.db, task.id, 1000).undeliveredAt, []);
      assert.equal(a.agentTask(task.id)?.status, 'stopped');
    }
  }
});

test('结构非法的信有编号就确认，超长未知 kind 日志截断且回执保留原文', t => {
  const { home, a } = stores(t), logs: string[] = [];
  const handoff = new Handoff({ store: a, heyaHome: home, now: () => 1000, kinds: [],
    log: line => logs.push(line), outlet: () => 'app', taskDir: () => home, poke() {},
    taskAction: async () => {}, featuresOf: () => [UNSUPPORTED_FEATURE], send: async () => [] });
  const kind = 'future-'.repeat(20);
  const envelopes = [
    { id: 'invalid', task: -1, epoch: 0, kind: 'pause', text: 'never-log-content' },
    { id: 'long', task: 1, epoch: 0, kind, text: 'never-log-content' },
  ];
  for (let attempt = 0; attempt < 2; attempt++)
    assert.deepEqual(new Set((handoff.inbox('B', { envelopes }).body as { stored: string[] }).stored), new Set(['invalid', 'long']));
  assert.equal(logs.length, 2);
  assert.equal(JSON.parse(logs[0]!).kind, kind.slice(0, 100));
  assert.equal(JSON.parse(logs[1]!).event, 'computer-invalid-envelope');
  assert.ok(!logs.some(line => line.includes('never-log-content')));
  assert.deepEqual(due(a.db, 'B').map(e => [e.kind, e.originalId, e.originalKind]), [['unsupported', 'long', kind]]);
});
