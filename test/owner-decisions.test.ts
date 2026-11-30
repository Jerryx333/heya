import { taskRules } from '../src/agent/task-rules.ts';
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Store } from '../src/store/index.ts';

const cli = fileURLToPath(new URL('../src/cli.ts', import.meta.url));
const SECRET = 'sk-fakeDecisionSecret123';
function fixture(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'heya-decision-')); t.after(() => rmSync(home, { recursive: true, force: true }));
  const store = new Store(join(home, 'heya.db')); t.after(() => store.close());
  const run = (...args: string[]) => {
    const r = spawnSync(process.execPath, [cli, 'decision', ...args], { encoding: 'utf8', env: { ...process.env, HOME: home, HEYA_HOME: home, NODE_NO_WARNINGS: '1' }, timeout: 10000 });
    for (const output of [r.stdout, r.stderr]) assert.ok(!output.includes(SECRET));
    return { code: r.status, out: r.stdout.trim(), err: r.stderr.trim() };
  };
  return { store, run };
}

test('owner decisions: add validates and redacts, search ranks, archive hides', t => {
  const { store } = fixture(t);
  const first = store.addDecision('do', '  重启 heya daemon 不用等空闲  ', `「直接重启」 token ${SECRET}`, '#140 重启', 10);
  const second = store.addDecision('dont', '推特自动发帖', '老板：「调研不发推」', '', 20);
  assert.deepEqual(store.decisions().map(row => row.id), [second, first]);
  assert.deepEqual({ ...store.decisions()[1] }, { id: first, verdict: 'do', subject: '重启 heya daemon 不用等空闲', content: '「直接重启」 token ***', source: '#140 重启', createdAt: 10, archivedAt: null });
  for (const [verdict, subject, content, source, pattern] of [
    ['yes', 's', 'c', '', /^Error: Invalid decision verdict/], ['do', '', 'c', '', /^Error: Invalid decision subject/],
    ['do', 'a\nb', 'c', '', /^Error: Invalid decision subject/], ['do', 's', ' ', '', /^Error: Invalid decision content/],
    ['do', 's', 'x'.repeat(2001), '', /^Error: Invalid decision content/], ['do', 's', 'c', 'a\nb', /^Error: Invalid decision source/],
  ] as const) assert.throws(() => store.addDecision(verdict, subject, content, source), pattern);
  assert.deepEqual(store.searchDecisions('推特 发帖').map(row => row.id), [second]);
  assert.deepEqual(store.searchDecisions('重启').map(row => row.id), [first]);
  assert.deepEqual(store.searchDecisions('  '), []);
  store.archiveDecision(first);
  assert.throws(() => store.archiveDecision(first), /^Error: Decision not found$/);
  assert.deepEqual(store.searchDecisions('重启'), []);
  assert.deepEqual(store.decisions(true).map(row => row.id), [second, first]);
});

test('owner decisions: the CLI adds, searches, lists and archives; errors stay sanitized', t => {
  const { run } = fixture(t);
  const added = run('add', 'dont', '-订酒店只看 2025 年前开业的', `不要老店 ${SECRET}`, '#99 酒店');
  assert.equal(added.code, 0, added.err);
  const { id } = JSON.parse(added.out) as { id: number };
  const found = run('search', '订酒店', '开业');
  assert.equal(found.code, 0, found.err);
  assert.match(found.out, new RegExp(`^#${id} 定了不做：-订酒店只看 2025 年前开业的（\\d{4}-\\d{2}-\\d{2}，#99 酒店）\\n不要老店 \\*\\*\\*$`));
  assert.equal(run('search', '机票').out, '没有找到，用户没定过这件事');
  assert.match(run('list').out, /^#\d+ 定了不做/);
  assert.deepEqual(JSON.parse(run('archive', String(id)).out), { id, archived: true });
  assert.equal(run('list').out, '还没有记下的决定');
  assert.deepEqual(run('archive', String(id)), { code: 1, out: '', err: 'Decision not found' });
  assert.equal(run('archive', 'x').err, 'Invalid decision id: expected a positive integer');
  assert.equal(run('add', 'maybe', 's', 'c').err, 'Invalid decision verdict: expected do or dont');
});

test('owner decisions: both task headers tell the task to look before asking and to record what the owner settles', () => {
  const prompt = taskRules('decision', 'heya')!;
  {
    assert.match(prompt, /写「要你定：」前先用 `[^`]*bin\/heya decision search <关键词>` 查；定了要做的，核实适用范围后沿用/);
    assert.match(prompt, /`[^`]*bin\/heya decision add do\|dont <主题> <原话及做法> "#<本任务编号> <任务标题>"`/);
  }
});
