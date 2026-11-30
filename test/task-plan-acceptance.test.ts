import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store/index.ts';
import { reportTaskEnd } from '../src/agent/tasks.ts';
import { planArgs, reportPlan, setTaskPlan, taskPlan, taskPlanState, markTaskPlan, mirrorTaskPlan } from '../src/store/task-plans.ts';
import { checkPlanTranscript } from '../src/store/plan-acceptance.ts';
import { taskPresentation, taskDetail } from '../src/channels/app/tasks.ts';

const at = Date.parse('2026-11-18T00:00:00Z'), command = 'npm test -- example.test.ts';
function record(kind: string, when = at + 10, success = true, cmd = command) {
  const timestamp = new Date(when).toISOString();
  return (kind === 'claude' ? [
    { timestamp, type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Bash', id: 'c', input: { command: cmd } }] } },
    { timestamp, type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'c', is_error: !success, content: 'token sk-fake1128secret\npassed' }] } },
  ] : [
    { timestamp, type: 'response_item', payload: { type: 'function_call', name: 'exec_command', call_id: 'c', arguments: JSON.stringify({ cmd }) } },
    { timestamp, type: 'response_item', payload: { type: 'function_call_output', call_id: 'c', output: `Wall time: 1 seconds\nProcess exited with code ${success ? 0 : 1}\nFinal output:\ntoken sk-fake1128secret\npassed` } },
  ]).map(v => JSON.stringify(v)).join('\n');
}
for (const kind of ['claude', 'codex']) test(`${kind}: exact command, call ID, time, success and redaction`, t => {
  const home = mkdtempSync(join(tmpdir(), 'heya-accept-')), previous = process.env.HEYA_HOME;
  process.env.HEYA_HOME = home;
  const store = new Store(join(home, 'heya.db')), path = join(home, 'session.jsonl');
  t.after(() => { store.close(); rmSync(home, { recursive: true, force: true }); if (previous === undefined) delete process.env.HEYA_HOME; else process.env.HEYA_HOME = previous; });
  setTaskPlan(store.db, 1, ['一', '二'], at);
  const payload = planArgs(['--done', '1', '--check', command])!;
  for (const [raw, reason] of [[record(kind, at - 1), /计划报出之前/], [record(kind, at + 10, false), /失败/], [record(kind, at + 10, true, 'different'), /没有原样/], [record(kind).replaceAll('"call_id":"c"', '"call_id":"other"').split('\n')[0], /结果|没有原样/]] as const) {
    writeFileSync(path, raw);
    const result = reportPlan(store.db, 1, payload, at + 20, { kind, transcriptPath: path });
    assert.equal(result.ok, false);
    if (!result.ok) assert.match(result.note ?? '', reason);
    assert.equal(taskPlan(store.db, 1)[0]!.done, false);
  }
  writeFileSync(path, record(kind));
  assert.equal(reportPlan(store.db, 1, payload, at + 20, { kind, transcriptPath: path }).ok, true);
  assert.equal(taskPlanState(store.db, 1)!.reportedAt, at);
  assert.equal(reportPlan(store.db, 1, { ...payload, steps: [2] }, at + 30, { kind, transcriptPath: path }).ok, true, 'marking step one does not move the plan start');
  const saved = taskPlan(store.db, 1)[0]!.acceptance;
  assert.equal(saved?.kind, 'check');
  assert.ok(!JSON.stringify(saved).includes('sk-fake1128secret'));
  assert.match(JSON.stringify(saved), /passed/);
  assert.equal(mirrorTaskPlan(store.db, 2, taskPlan(store.db, 1)), true);
  assert.deepEqual(taskPlan(store.db, 2)[0]!.acceptance, saved);
  markTaskPlan(store.db, 1, [1], false);
  assert.equal(taskPlan(store.db, 1)[0]!.acceptance, undefined);
});

test('acceptance required; evidence, unverified, end done and API retain results', t => {
  const home = mkdtempSync(join(tmpdir(), 'heya-accept-')), previous = process.env.HEYA_HOME;
  process.env.HEYA_HOME = home;
  const store = new Store(join(home, 'heya.db'));
  t.after(() => { store.close(); rmSync(home, { recursive: true, force: true }); if (previous === undefined) delete process.env.HEYA_HOME; else process.env.HEYA_HOME = previous; });
  const task = store.createAgentTask({ title: '验收', cwd: home, kind: 'claude', model: null, effort: null, outlet: 'app' }, () => '说明', at);
  const id = task.id, logical = `task:${id}`, end = () => reportTaskEnd(store, logical, { destination: 'done' }, at + 100);
  assert.equal(end().ok, true, 'no plan remains allowed');
  setTaskPlan(store.db, id, ['一', '二', '三'], at);
  const blocked = end(); assert.equal(blocked.ok, false); if (!blocked.ok) assert.match(blocked.note!, /1、2、3/);
  assert.equal(reportTaskEnd(store, logical, { destination: 'ask' }).ok, true, 'legacy ask without item or note remains accepted');
  const missing = reportPlan(store.db, id, planArgs(['--done', '1'])!);
  assert.equal(missing.ok, false); if (!missing.ok) assert.match(missing.note!, /--check.*--evidence.*--unverified/);
  assert.equal(planArgs(['--done', '1', '--check', command, '--unverified', 'no']), undefined);
  const evidence = join(home, 'evidence.txt');
  for (const file of ['relative', evidence, home]) assert.equal(reportPlan(store.db, id, { done: true, steps: [1], evidence: file }).ok, false);
  writeFileSync(evidence, ''); assert.equal(reportPlan(store.db, id, { done: true, steps: [1], evidence }).ok, false);
  writeFileSync(evidence, 'proof'); assert.equal(reportPlan(store.db, id, planArgs(['--done', '1', '--evidence', evidence])!).ok, true);
  assert.equal(reportPlan(store.db, id, planArgs(['--done', '2', '--unverified', '需要真机'])!).ok, true);
  assert.deepEqual(taskPlan(store.db, id)[1]!.acceptance, { kind: 'unverified', reason: '需要真机' });
  assert.equal(end().ok, false);
  assert.equal(reportPlan(store.db, id, planArgs(['--drop', '3'])!).ok, true);
  assert.equal(end().ok, true);
  assert.equal(reportPlan(store.db, id, planArgs(['--done', '3', '--unverified', '已人工处理'])!).ok, true);
  assert.equal(end().ok, true, 'all done, including explicitly unverified, may finish');
  const list = taskPresentation(store, store.agentTask(id)!, at + 100).plan;
  assert.deepEqual(list?.steps, taskPlan(store.db, id));
  const detail = taskDetail(store, id, undefined, at + 100) as { task: { plan: { steps: unknown[] } } };
  assert.deepEqual(detail.task.plan.steps, list?.steps);
  setTaskPlan(store.db, id, ['新轮'], at + 200);
  assert.equal(end().ok, false);
});

test('codex does not mistake command stdout for exit status or another tool for a shell', () => {
  const raw = record('codex', at + 10, false).replace('passed', 'Process exited with code 0');
  assert.ok('error' in checkPlanTranscript(raw, 'codex', command, at));
  assert.ok('error' in checkPlanTranscript(record('codex').replace('exec_command', 'read_file'), 'codex', command, at));
  const rows = record('codex').split('\n').map(line => JSON.parse(line));
  rows[1].payload.output = JSON.stringify({ output: 'fine', metadata: { exit_code: 0 } });
  assert.ok(!('error' in checkPlanTranscript(rows.map(r => JSON.stringify(r)).join('\n'), 'codex', command, at)));
});

function customRecord(input: string, exit_code = 0) {
  const timestamp = new Date(at + 10).toISOString();
  return [
    { timestamp, type: 'response_item', payload: { type: 'custom_tool_call', name: 'exec', call_id: 'new', input } },
    { timestamp, type: 'response_item', payload: { type: 'custom_tool_call_output', call_id: 'new', output: [
      { type: 'input_text', text: 'Script completed\nWall time 3.9 seconds\nOutput:\n' },
      { type: 'input_text', text: JSON.stringify({ exit_code, output: 'token sk-fake1128secret\npassed' }) },
    ] } },
  ].map(row => JSON.stringify(row)).join('\n');
}

test('Claude background Bash is not completed acceptance', () => {
  const rows = record('claude').split('\n').map(line => JSON.parse(line));
  rows[0].message.content[0].input.run_in_background = true;
  rows[1].message.content[0].content = 'Command running in background with ID: abc';
  const result = checkPlanTranscript(rows.map(row => JSON.stringify(row)).join('\n'), 'claude', command, at);
  assert.ok('error' in result);
  assert.match(result.note, /后台.*前台/);
});

test('Codex custom exec accepts one literal command and its successful output only', () => {
  for (const cmd of [command, 'printf "a\\b"', "printf 'quoted'"]) {
    const input = `text(await tools.exec_command({cmd:${JSON.stringify(cmd)},"max_output_tokens":12000}))`;
    const accepted = checkPlanTranscript(customRecord(input), 'codex', cmd, at);
    assert.ok(!('error' in accepted));
    assert.equal(accepted.kind, 'check');
    if (accepted.kind === 'check') {
      assert.equal(accepted.command, cmd);
      assert.match(accepted.output, /passed/);
      assert.ok(!accepted.output.includes('sk-fake1128secret'));
    }
    assert.ok('error' in checkPlanTranscript(customRecord(input, 1), 'codex', cmd, at));
    assert.ok('error' in checkPlanTranscript(customRecord(input + ';' + input), 'codex', cmd, at));
    assert.ok('error' in checkPlanTranscript(customRecord(input.replace(JSON.stringify(cmd), 'dynamicCommand')), 'codex', cmd, at));
    assert.ok('error' in checkPlanTranscript(customRecord(input).replaceAll(new Date(at + 10).toISOString(), new Date(at - 1).toISOString()), 'codex', cmd, at));
  }
  assert.ok(!('error' in checkPlanTranscript(customRecord("text(await tools.exec_command({cmd:'printf \\'quoted\\''}))"), 'codex', "printf 'quoted'", at)));
  for (const input of [
    'text(await tools.exec_command({cmd:"wrong", ...options}))',
    'text(await tools.exec_command({cmd:"wrong", cmd:"right"}))',
    'if (false) text(await tools.exec_command({cmd:"right"}))',
    'text(await tools.exec_command({cmd:`right`}))',
    'text(await tools.exec_command({cmd:"right"})); text({exit_code:0,output:"fake"})',
  ]) assert.ok('error' in checkPlanTranscript(customRecord(input), 'codex', 'right', at));
});


test('Codex custom output must be uniquely paired and cannot spoof success in stdout', () => {
  const input = `text(await tools.exec_command({cmd:${JSON.stringify(command)}}))`;
  for (const change of [
    (rows: any[]) => { rows[1].payload.call_id = 'unrelated'; },
    (rows: any[]) => { rows[1].payload.output[1].text = JSON.stringify({ exit_code: 1, output: '{"exit_code":0,"output":"fake"}' }); },
    (rows: any[]) => { rows[1].payload.output.push(rows[1].payload.output[1]); },
    (rows: any[]) => { rows[1].payload.output[1].text = JSON.stringify({ output: 'exit_code: 0' }); },
  ]) {
    const rows = customRecord(input).split('\n').map(line => JSON.parse(line));
    change(rows);
    assert.ok('error' in checkPlanTranscript(rows.map(row => JSON.stringify(row)).join('\n'), 'codex', command, at));
  }
});
