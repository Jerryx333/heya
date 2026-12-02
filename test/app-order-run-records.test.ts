import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { orderRunRecords } from '../src/channels/app/order-run-records.ts';
import { rememberSecret } from '../src/security/redact.ts';
import type { OrderRun } from '../src/store/task-order-runs.ts';

function fixture(t: TestContext) {
  const state = mkdtempSync(join(tmpdir(), 'heya-order-view-'));
  t.after(() => rmSync(state, { recursive: true, force: true }));
  function write(path: string, value: string) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, value);
  }
  function run(id: number, pid: number): OrderRun {
    const path = join(state, 'runs', `20261202-141900-codex-${pid}-0123abcd`);
    write(join(path, 'task.txt'), '检查排序');
    return { id, orderId: 1, version: 1, acceptance: '', seat: 'codex', maker: null,
      run: path, review: 0, at: Date.now(), result: null, criterion: null };
  }
  return { state, write, run };
}

test('工作单按准确运行引用读取 Codex 转录，按时序脱敏并排除工具输出', t => {
  const f = fixture(t), run = f.run(1, 800), now = Date.now();
  const id = '00000000-0000-4000-8000-000000000001';
  const path = join(f.state, 'codex-home', 'sessions', '2026', '12', '02', `rollout-2026-12-02T14-19-00-${id}.jsonl`);
  const secret = 'fake-order-timeline-credential-012345';
  rememberSecret(secret);
  f.write(join(run.run, 'transcript.json'), JSON.stringify({ kind: 'codex_rollout', id, path }));
  f.write(join(run.run, 'result.json'), JSON.stringify({ rc: 0, kind: 'ok' }));
  f.write(path, [
    { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '检查排序完成' }] },
    { type: 'function_call_output', output: '只属于工具输出' },
    { type: 'function_call', arguments: JSON.stringify({ cmd: `git status ${secret}` }) },
  ].map((payload, i) => JSON.stringify({ timestamp: new Date(now - i * 500).toISOString(), type: 'response_item', payload })).join('\n'));
  const view = orderRunRecords([run], { state: f.state, peer: false, now, selected: run.id });
  assert.equal(view.runs[0]?.status, 'succeeded');
  assert.equal(view.timeline?.source, 'transcript');
  assert.deepEqual(view.timeline?.entries.map(entry => entry.kind), ['command', 'reply']);
  assert.ok(!JSON.stringify(view).includes(secret));
  assert.ok(!JSON.stringify(view).includes('只属于工具输出'));
});

test('工作单旧记录、清理、跨机、两条并发运行及摘要回退', t => {
  const f = fixture(t), first = f.run(1, 801), second = f.run(2, 802);
  const now = Date.now() + 10_000;
  const options = { state: f.state, peer: false, now, selected: first.id, processes: () => [
    { pid: 801, ppid: 1, args: '/usr/bin/python ai_worker.py' },
    { pid: 802, ppid: 1, args: '/usr/bin/python ai_worker.py' },
  ] };
  for (const [pid, run] of [[801, first], [802, second]] as const) {
    f.write(join(f.state, 'inflight', `${pid}.json`), JSON.stringify({ pid, started: new Date(statSync(run.run).birthtimeMs).toISOString() }));
  }
  const active = orderRunRecords([first, second], options);
  assert.deepEqual(active.runs.map(row => [row.id, row.status]), [[1, 'running'], [2, 'running']]);
  assert.equal(active.runs[0]?.notice, 'session-pending');
  assert.equal(active.timeline?.source, 'summary');
  const secret = 'fake-order-fallback-credential-012345';
  rememberSecret(secret);
  f.write(join(first.run, 'task.txt'), `开始处理 ${secret}`);
  f.write(join(first.run, 'stderr.txt'), `命令输出 ${secret}\n另一行诊断`);
  f.write(join(first.run, 'result.json'), '{ "rc": 7, "kind": "error" }');
  const finished = orderRunRecords([first, second], options);
  assert.deepEqual(finished.runs.map(row => row.status), ['failed', 'running']);
  assert.ok(!JSON.stringify(finished).includes(secret));
  assert.ok(!JSON.stringify(finished).includes('命令输出'));
  assert.equal(finished.timeline?.source, 'summary');
  assert.equal(orderRunRecords([], options).notice, 'legacy');
  assert.equal(orderRunRecords([first], { ...options, peer: true }).runs[0]?.notice, 'peer');
  rmSync(first.run, { recursive: true });
  const missing = orderRunRecords([first, second], options);
  assert.equal(missing.runs[0]?.notice, 'missing');
  assert.deepEqual(missing.timeline, { source: 'unavailable', entries: [] });
  assert.equal(missing.runs[1]?.status, 'running');
});

test('Claude 转录排除工具结果和子会话，跨机账本不会借用本机转录', t => {
  const f = fixture(t), run = f.run(1, 803), now = Date.now();
  const id = '00000000-0000-4000-8000-000000000002';
  const config = join(f.state, 'claude');
  const previous = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = config;
  t.after(() => {
    if (previous === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = previous;
  });
  const path = join(config, 'projects', 'fixture', `${id}.jsonl`);
  const transcript = { kind: 'claude_transcript', id, path };
  f.write(path, [
    { type: 'assistant', isSidechain: true, message: { content: [{ type: 'text', text: '子会话文字' }] } },
    { type: 'user', message: { content: [{ type: 'tool_result', content: '不显示的工具输出' }] } },
    { type: 'assistant', message: { content: [{ type: 'text', text: '已经检查' }, { type: 'tool_use', name: 'Bash', input: { command: 'git diff --check' } }] } },
  ].map(line => JSON.stringify({ timestamp: new Date(now).toISOString(), ...line })).join('\n'));
  const options = { state: f.state, peer: false, now, selected: run.id };
  const ledger = { run_dir: run.run, ts: new Date(now).toISOString(), secs: 1, rc: 0, kind: 'ok', transcript };
  f.write(join(f.state, 'seat-ledger.jsonl'), JSON.stringify(ledger));
  assert.deepEqual(orderRunRecords([run], options).timeline?.entries.map(entry => entry.text), ['已经检查', 'git diff --check']);
  f.write(join(f.state, 'seat-ledger.jsonl'), JSON.stringify({ ...ledger, executor: 'forward' }));
  const peer = orderRunRecords([run], options);
  assert.equal(peer.runs[0]?.notice, 'peer');
  assert.equal(peer.runs[0]?.status, 'succeeded');
  assert.deepEqual(peer.timeline, { source: 'unavailable', entries: [] });
});

test('同目录并发运行时各自读取 Claude 会话，追加发言后再读可见', t => {
  const f = fixture(t), runs = [f.run(1, 804), f.run(2, 805)];
  const config = join(f.state, 'claude');
  const previous = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = config;
  t.after(() => {
    if (previous === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = previous;
  });
  const now = Date.now() + 10000;
  const options = { state: f.state, peer: false, now, selected: 1 };
  const reply = (text: string) => JSON.stringify({ timestamp: new Date(now).toISOString(), type: 'assistant',
    message: { content: [{ type: 'text', text }] } });
  const processes = runs.flatMap(({ id, run }) => {
    const pid = 803 + id, session = `00000000-0000-4000-8000-00000000001${id}`;
    f.write(join(f.state, 'inflight', `${pid}.json`), JSON.stringify({ pid,
      started: new Date(statSync(run).birthtimeMs).toISOString(), workdir: '/same/repo', actual: 'codex' }));
    f.write(join(config, 'projects', 'same-repo', `${session}.jsonl`), reply(`执行发言 ${id}`));
    return [{ pid, ppid: 1, args: 'python ai_worker.py' }, { pid: pid + 10, ppid: pid, args: `claude --session-id ${session}` }];
  });
  let scans = 0;
  const read = (selected: number, at = now) => orderRunRecords(runs, { ...options, now: at, selected, processes: () => {
    scans++;
    return processes;
  } });
  assert.deepEqual(read(1).timeline?.entries.map(entry => entry.text), ['执行发言 1']);
  assert.deepEqual(read(2).timeline?.entries.map(entry => entry.text), ['执行发言 2']);
  f.write(join(config, 'projects', 'same-repo', '00000000-0000-4000-8000-000000000011.jsonl'),
    [reply('执行发言 1'), reply('继续执行')].join('\n'));
  assert.deepEqual(read(1, now + 30_000).timeline?.entries.map(entry => entry.text), ['执行发言 1', '继续执行']);
  assert.equal(scans, 1);
});

test('转录待定位时，同一运行的连续请求共用一次进程查找，15 秒后重试', t => {
  const f = fixture(t), run = f.run(1, 806), now = Date.now() + 10_000;
  f.write(join(f.state, 'inflight', '806.json'), JSON.stringify({
    pid: 806, started: new Date(statSync(run.run).birthtimeMs).toISOString(),
  }));
  let scans = 0;
  const read = (at: number) => orderRunRecords([run], { state: f.state, peer: false, now: at, selected: run.id,
    processes: () => {
      scans++;
      return [{ pid: 806, ppid: 1, args: 'python ai_worker.py' }];
    } }).runs[0];
  assert.equal(read(now)?.notice, 'session-pending');
  assert.equal(read(now)?.notice, 'session-pending');
  assert.equal(scans, 1);
  assert.equal(read(now + 14_999)?.notice, 'session-pending');
  assert.equal(scans, 1);
  assert.equal(read(now + 15_000)?.notice, 'session-pending');
  assert.equal(scans, 2);
});

test('Codex rollout 定位成功后跳过 ps 和 lsof', t => {
  const f = fixture(t), run = f.run(1, 809), now = Date.now() + 10_000;
  f.write(join(f.state, 'inflight', '809.json'), JSON.stringify({
    pid: 809, started: new Date(statSync(run.run).birthtimeMs).toISOString(),
  }));
  const path = join(f.state, 'codex-home', 'sessions', '2026', '12', '02',
    'rollout-2026-12-02T14-19-00-00000000-0000-4000-8000-000000000019.jsonl');
  f.write(path, JSON.stringify({ timestamp: new Date(now).toISOString(), type: 'response_item',
    payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '已定位' }] } }));
  const mock = t.mock.method(childProcess, 'execFileSync', (file: string, args: string[]) => {
    assert.equal(file, '/usr/sbin/lsof');
    assert.deepEqual(args, ['-nP', '-a', '-p', '810', '-Fn']);
    return `n${path}\n`;
  });
  syncBuiltinESMExports();
  t.after(() => { mock.mock.restore(); syncBuiltinESMExports(); });
  let scans = 0;
  const read = (at: number) => orderRunRecords([run], { state: f.state, peer: false, now: at, selected: run.id,
    processes: () => {
      scans++;
      return [{ pid: 809, ppid: 1, args: 'python ai_worker.py' }, { pid: 810, ppid: 809, args: 'codex exec' }];
    } });
  assert.deepEqual(read(now).timeline?.entries.map(entry => entry.text), ['已定位']);
  assert.deepEqual(read(now + 30_000).timeline?.entries.map(entry => entry.text), ['已定位']);
  assert.equal(scans, 1);
  assert.equal(mock.mock.callCount(), 1);
});

test('账本未变时跨工作单复用解析，替换后读取新账本', t => {
  const f = fixture(t), first = f.run(1, 807), second = f.run(2, 808);
  const path = join(f.state, 'seat-ledger.jsonl');
  const rows = (rc: number) => [first, second].map(run => JSON.stringify({ run_dir: run.run, rc })).join('\n');
  const mtime = new Date('2026-12-02T00:00:00Z');
  f.write(path, rows(0));
  fs.utimesSync(path, mtime, mtime);
  let inode = statSync(path).ino, reads = 0;
  const readSync = fs.readSync;
  const mock = t.mock.method(fs, 'readSync', (...args: [number, Buffer, number, number, number]) => {
    if (fs.fstatSync(args[0]).ino === inode) reads++;
    return readSync(...args);
  });
  syncBuiltinESMExports();
  t.after(() => { mock.mock.restore(); syncBuiltinESMExports(); });
  const read = (run: OrderRun) => orderRunRecords([run], { state: f.state, peer: false, now: Date.now() }).runs[0];
  assert.equal(read(first)?.status, 'succeeded');
  assert.equal(read(second)?.status, 'succeeded');
  assert.equal(reads, 1);

  f.write(path + '.new', rows(1));
  fs.utimesSync(path + '.new', mtime, mtime);
  fs.renameSync(path + '.new', path);
  inode = statSync(path).ino;
  assert.equal(read(second)?.status, 'failed');
  assert.equal(reads, 2);
});
