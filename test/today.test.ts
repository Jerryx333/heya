import { test, after, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, chmodSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store, appCodeHash } from '../src/store/index.ts';
import { machineDay, mergeDays, todayWindow, type TodaySources, type TodayRun } from '../src/agent/today.ts';
import { TodayReader } from '../src/agent/today-sources.ts';
import { TodayFiles } from '../src/agent/today-files.ts';
import { validMachineDay } from '../src/computers/today.ts';
import { todayAiwState, seatHealthSource } from '../src/team/seat-health.ts';
import { dispatchPaths } from '../src/seats/runtime.ts';
import { newTodayTurns, todayTurnIntervals, todayTurnLine } from '../src/agent/today-turns.ts';
import { TodayCache, todayRequest } from '../src/channels/app/today-routes.ts';
import type { AppResponse } from '../src/channels/app/http.ts';
import { AppChannel } from '../src/channels/app/index.ts';
import { fingerprint } from '../src/channels/app/auth.ts';
import { call, deviceKey, signedHeaders } from './app-helpers.ts';

const testHome = mkdtempSync(join(tmpdir(), 'heya-today-tests-')), previousHome = process.env.HEYA_HOME;
const previousAiwState = process.env.AIW_STATE;
process.env.HEYA_HOME = testHome;
process.env.AIW_STATE = join(testHome, 'missing-aiw');
after(() => {
  if (previousHome === undefined) delete process.env.HEYA_HOME; else process.env.HEYA_HOME = previousHome;
  if (previousAiwState === undefined) delete process.env.AIW_STATE; else process.env.AIW_STATE = previousAiwState;
  rmSync(testHome, { recursive: true, force: true });
});
const FROM = new Date(2026, 10, 18).getTime(), SECOND = 1000, DAY = 86_400_000;
const SID = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222', '33333333-3333-4333-8333-333333333333'];
const iso = (ms: number) => new Date(ms).toISOString();
const window = (seconds = 3600) => ({ from: FROM, to: FROM + seconds * SECOND, dayEnd: FROM + DAY });
const span = (start: number, end: number) => ({ start: FROM + start * SECOND, end: FROM + end * SECOND });
const empty = (): TodaySources => ({ machine: 'test', sessions: [], runs: [], approvals: [], issues: [] });
const run = (id: string, start: number, end: number, extra: Partial<TodayRun> = {}): TodayRun =>
  ({ ...span(start, end), session: SID[0], runDir: id, key: 'codex', name: 'Codex', kind: 'ok', declared: 'success', ...extra });
const total = (a: number[]) => a.reduce((a, b) => a + b, 0);

// 独立逐秒枚举，不调用产品区间算法；并行派单分别加，Heya 每会话每秒只落一类。
function reference(s: TodaySources, seconds: number) {
  const cells: Record<string, number[]> = { heya: Array(96).fill(0) }, wait = Array(96).fill(0);
  let h = 0, p = 0, w = 0, turns = 0;
  const contains = (x: { start: number; end: number }, at: number) => at >= x.start && at < x.end;
  for (let sec = 0; sec < seconds; sec++) {
    const at = FROM + sec * SECOND, cell = Math.floor(sec / 900);
    for (const session of s.sessions) if (session.turns.some(t => contains(t, at))) {
      turns += SECOND;
      if (s.approvals.some(a => a.session === session.session && contains(a, at))) { p += SECOND; wait[cell] += SECOND; }
      else if (s.runs.some(r => r.session === session.session && contains(r, at))) w += SECOND;
      else { h += SECOND; cells.heya[cell] += SECOND; }
    }
    for (const r of s.runs) if (contains(r, at)) { cells[r.key] ??= Array(96).fill(0); cells[r.key][cell] += SECOND; }
  }
  const sums = Array.from({ length: 96 }, (_, i) => total(Object.values(cells).map(c => c[i])));
  return { cells, wait, h, p, w, turns, busiest: { cell: sums.indexOf(Math.max(...sums)), ms: Math.max(...sums) } };
}

test('今天：逐秒参考复算三卡、96 格、排行、最忙及三条守恒', () => {
  const s = empty();
  s.sessions = [{ session: SID[0], task: 80, turns: [span(-60, 1000), span(900, 2000)] },
    { session: SID[1], task: null, turns: [span(500, 1500)] }];
  s.runs = [run('a', -60, 180), run('b', 200, 700), run('c', 250, 900, { declared: 'failure' }),
    run('d', 920, 1000, { key: 'claude', name: 'Claude', kind: 'quota', declared: undefined }),
    run('e', 1800, 1980, { kind: 'ok', declared: undefined }), run('f', 2010, 2100, { kind: 'transient', declared: undefined }),
    run('g', 2200, 2300, { kind: 'unknown-code', declared: undefined }),
    run('h', 2400, 3600, { running: true, kind: 'running', declared: undefined })];
  s.approvals = [{ session: SID[0], ...span(-100, 50) }, { session: SID[0], ...span(400, 650) },
    { session: SID[0], ...span(600, 750) }, { session: SID[1], ...span(1000, 1100) }];
  const expected = reference(s, 3600), day = machineDay(s, window()), view = mergeDays([day]);
  for (const ring of view.rings) assert.deepEqual(ring.cells, expected.cells[ring.key]);
  assert.deepEqual(view.rings[0].wait, expected.wait);
  assert.deepEqual([day.heya.workMs, day.heya.waitAgentMs, day.heya.waitApprovalMs], [expected.h, expected.w, expected.p]);
  assert.equal(expected.h + expected.w + expected.p, expected.turns);
  assert.equal(total(day.rings[0].cells), day.heya.workMs);
  for (const agent of view.agents) assert.equal(total(view.rings.find(r => r.key === agent.key)!.cells), agent.ms);
  assert.deepEqual(view.busiest, expected.busiest);
  assert.deepEqual(view.agents.map(a => a.key), ['codex', 'claude']);
  assert.equal(day.agentCount, 2); assert.equal(view.agentCount, 2);
  assert.deepEqual(view.familyNames, ['claude', 'codex']);
  assert.deepEqual(view.results, { done: 1, partial: 1, notStarted: 3, unknown: 1, running: 1, reasons: { quota: 1, network: 1, other: 1 } });
  const { reasons: _, ...counts } = view.results;
  assert.equal(total(Object.values(counts)), total(view.agents.map(a => a.runs)));
  assert.deepEqual(view.heya.tasks, [80]); assert.equal(view.heya.main, true);
  assert.deepEqual(view.rings[0].tasks[0], [80]);
});

test('今天：多组确定性随机区间与逐秒参考一致', () => {
  let seed = 81;
  const random = (max: number) => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed % max; };
  for (let sample = 0; sample < 20; sample++) {
    const s = empty(); s.sessions = [{ session: SID[0], task: 1, turns: [] }];
    for (let i = 0; i < 15; i++) {
      const start = random(1600) - 100;
      s.sessions[0].turns.push(span(start, start + random(400)));
      s.runs.push(run(`${i}`, start, start + random(500)));
      s.approvals.push({ session: SID[0], ...span(start + 20, start + 100 + random(500)) });
    }
    const actual = machineDay(s, window(1800)), expected = reference(s, 1800);
    assert.deepEqual(actual.rings[0].cells, expected.cells.heya);
    assert.deepEqual(actual.rings[0].wait, expected.wait);
    assert.equal(actual.heya.workMs + actual.heya.waitAgentMs + actual.heya.waitApprovalMs, expected.turns);
    assert.deepEqual(actual.rings[1].cells, expected.cells.codex);
  }
});

test('今天：跨午夜、零秒失败、跳过、同 run_dir 去重、结果声明优先', () => {
  const s = empty(); s.runs = [run('midnight', -60, 60), run('zero', 2, 2, { kind: 'timeout', declared: 'failure' }),
    run('skip', 3, 4, { kind: 'locked' }), run('skip2', 4, 5, { kind: 'skipped_breaker' })];
  s.runs.push(run('midnight', -60, 60));
  s.runs.push(run('midnight', -60, 120, { running: true }));
  const current = machineDay(s, window(120));
  assert.equal(current.agents[0].ms, 60_000); assert.equal(current.agents[0].runs, 1); assert.equal(current.results.partial, 1);
  const yesterday = machineDay(s, { from: FROM - DAY, to: FROM, dayEnd: FROM });
  assert.equal(yesterday.agents[0].ms, 60_000); assert.equal(yesterday.agents[0].runs, 1);
});

test('今天：全局合并后再算其他、至多六家、正在跑的小家保留、四分位与同值最忙', () => {
  const a = empty(), b = empty(); b.machine = 'second';
  a.runs = [run('tiny', 0, 2, { key: 'tiny', name: 'Tiny' }), run('ongoing', 0, 2, { key: 'live', name: 'Live', running: true }),
    run('split', 0, 40, { key: 'split', name: 'Split' })];
  b.runs = [run('split2', 900, 940, { key: 'split', name: 'Split' })];
  const view = mergeDays([machineDay(a, window()), machineDay(b, window())]);
  assert.deepEqual(new Set(view.agents.map(a => a.key)), new Set(['other', 'live', 'split']));
  // 被并进「其他」的 tiny、两台都有的 split 都按家名去重，仍算进 agentCount。
  assert.deepEqual(view.familyNames, ['live', 'split', 'tiny']); assert.equal(view.agentCount, 3);
  assert.equal(view.agents[0].ms, 80_000); assert.deepEqual(view.levels, [2000, 21000, 40000]);
  assert.deepEqual(view.busiest, { cell: 0, ms: 44_000 }); assert.equal(view.machines.length, 2);
  a.runs = Array.from({ length: 8 }, (_, n) => run(`r${n}`, 0, 100 + n, { key: `k${n}`, name: `K${n}` }));
  const capped = mergeDays([machineDay(a, window())]);
  assert.equal(capped.rings.length, 8); assert.equal(capped.agents.find(a => a.key === 'other')!.runs, 2);
  assert.equal(capped.agentCount, 8); // 上限以外的家并进「其他」，家数仍按去重后的家名算
  a.runs = [run('first', 0, 60), run('second', 900, 960)];
  assert.equal(mergeDays([machineDay(a, window())]).busiest!.cell, 0);
  const blank = mergeDays([machineDay(empty(), window())]);
  assert.equal(blank.busiest, null); assert.deepEqual(blank.levels, []); assert.equal(blank.rings.length, 1);
});

test('今天轮：Claude 排除 sidechain/meta/tool_result/压缩摘要，分块与 duration 校准', () => {
  const state = newTodayTurns('claude', FROM);
  const line = (type: string, seconds: number, fields: Record<string, unknown> = {}) =>
    todayTurnLine(state, { type, timestamp: iso(FROM + seconds * SECOND), ...fields });
  line('user', -60, { uuid: 'first', message: { content: '开始' } });
  line('user', 1, { isSidechain: true, message: { content: '子代理' } });
  line('user', 2, { isMeta: true, message: { content: '提示' } });
  line('user', 3, { isCompactSummary: true, message: { content: '摘要' } });
  line('user', 4, { message: { content: [{ type: 'tool_result' }] } });
  line('user', 5, { uuid: 'first', message: { content: '重复' } });
  line('assistant', 60, { message: { id: 'reply', content: [] } });
  line('assistant', 60, { message: { id: 'reply', content: [] } });
  line('system', 65, { subtype: 'turn_duration', durationMs: 100_000 });
  line('user', 100, { message: { content: [{ type: 'text', text: '继续' }] } });
  line('assistant', 120);
  assert.deepEqual(todayTurnIntervals(state, FROM + 200_000, false).turns, [span(-40, 60), span(100, 120)]);
  assert.deepEqual(todayTurnIntervals(state, FROM + 200_000, true).turns, [span(-40, 60), span(100, 200)]);
});

test('今天轮：Codex 明确终止、打断、重复开始、失活冻结和进行中到 now', () => {
  const state = newTodayTurns('codex', FROM);
  const event = (type: string, sec: number, turn_id = 'a') => todayTurnLine(state,
    { type: 'event_msg', timestamp: iso(FROM + sec * SECOND), payload: { type, turn_id } });
  event('task_started', -60); event('task_started', -30); event('task_complete', 60);
  event('task_started', 100, 'b'); event('turn_aborted', 120, 'wrong'); event('turn_aborted', 140, 'b');
  event('task_started', 200, 'c'); event('token_count', 210, 'c');
  assert.deepEqual(todayTurnIntervals(state, FROM + 300_000, false), { turns: [span(-60, 60), span(100, 140), span(200, 210)], incomplete: true });
  assert.deepEqual(todayTurnIntervals(state, FROM + 300_000, true).turns, [span(-60, 60), span(100, 140), span(200, 300)]);
});

function fixture(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'heya-today-')), store = new Store(join(home, 'heya.db'));
  const aiwState = join(home, 'aiw', 'state'); mkdirSync(join(aiwState, 'inflight'), { recursive: true });
  writeFileSync(join(home, 'aiw', 'seats.json'), JSON.stringify({ seats: { codex: { label: 'Codex · sol' }, tiny: { label: 'Tiny · small' } } }));
  t.after(() => { store.close(); rmSync(home, { recursive: true, force: true }); });
  let n = 0;
  const session = (id: string, logical = 'task:1', kind = 'codex', lines: unknown[] = []) => {
    n++;
    const s = store.createAgentSession({ logical, kind, agentName: `heya-test${n}`, cwd: home, tokenHash: String(n).padStart(64, '0') }, FROM - 3600_000);
    const path = join(home, `${id}.jsonl`);
    writeFileSync(path, lines.map(l => JSON.stringify(l) + '\n').join(''));
    store.updateAgentSessionIds(s.id, { sessionId: id }); store.setAgentTranscript(s.id, path);
    return { row: s.id, path };
  };
  const ledger = (id: string, end: number, secs: number, fields: Record<string, unknown> = {}) => appendFileSync(join(aiwState, 'seat-ledger.jsonl'),
    JSON.stringify({ ts: iso(FROM + end * SECOND), secs, session: id, seat: 'codex', run_dir: `run-${end}`, kind: 'ok', declared: 'success', ...fields }) + '\n');
  return { home, store, aiwState, session, ledger };
}
const event = (type: string, sec: number) => ({ type: 'event_msg', timestamp: iso(FROM + sec * SECOND), payload: { type } });

test('今天来源：pi 按账号名分家，其他标签仍取首段，名称和 key 一致', async t => {
  const f = fixture(t); f.session(SID[0]);
  const seats = {
    raccoon: { label: 'pi · 小浣熊 · model-a' },
    raccoon2: { label: 'pi · 小浣熊 · model-b' },
    another: { label: 'pi · 另一个账号 · model-a' },
    repeated: { label: 'pi · pi · DeepSeek V4 Pro 官方接口' },
    empty: { label: 'pi ·  · DeepSeek V4 Pro 官方接口' },
    missing: { label: 'pi · pi' },
    reserved: { label: 'pi · pi · Heya model' },
    reservedAccount: { label: 'pi · Other · model' },
    reservedFirst: { label: 'HEYA · model' },
    codex: { label: 'Codex · 账号 · model-c' },
  };
  for (const [index, seat] of Object.keys(seats).entries()) f.ledger(SID[0], 120 + index, 60, { seat });
  const source = await new TodayReader().read({ db: f.store.db, aiwState: f.aiwState, seats }, window());
  const reserved = source.runs.filter(r => ['run-126', 'run-127', 'run-128'].includes(r.runDir));
  assert.equal(reserved.length, 3);
  assert.ok(reserved.every(r => r.key === 'other' && r.name === '其他'));
  const day = machineDay(source, window());
  assert.equal(validMachineDay(day), true);
  assert.equal(day.agentCount, 4); assert.ok(day.familyNames.every(key => key !== 'heya' && key !== 'other'));
  const agents = mergeDays([day]).agents;
  assert.deepEqual(new Map(agents.map(({ key, name, runs }) => [key, { name, runs }])), new Map([
    ['小浣熊', { name: '小浣熊', runs: 2 }],
    ['另一个账号', { name: '另一个账号', runs: 1 }],
    ['codex', { name: 'Codex', runs: 1 }],
    ['deepseek', { name: 'DeepSeek', runs: 2 }],
    ['other', { name: '其他', runs: 4 }],
  ]));
});

test('今天来源：失活轮截到最后记录，只留诊断；真实读源错误仍不完整', async t => {
  const f = fixture(t), reader = new TodayReader();
  f.session(SID[0], 'main', 'codex', [event('task_started', 10), event('token_count', 20)]);
  const source = await reader.read({ db: f.store.db }, window(120));
  assert.deepEqual(source.issues, ['unfinished-turn']);
  const day = machineDay(source, window(120));
  assert.equal(day.heya.workMs, 10_000); assert.equal(day.complete, true);
  assert.deepEqual(day.issues, ['unfinished-turn']); assert.equal(mergeDays([day]).complete, true);
  const legacy = { ...day, complete: false };
  assert.equal(mergeDays([legacy]).complete, true);
  assert.equal(mergeDays([legacy]).machines[0].ok, true);
  assert.deepEqual(mergeDays([legacy]).issues, ['unfinished-turn']);
  assert.equal(mergeDays([{ ...legacy, issues: [] }]).complete, false);
  for (const issue of ['file-unreadable', 'partial-record', 'invalid-ledger', 'unsupported-session', 'source-limit']) {
    assert.equal(machineDay({ ...source, issues: [...source.issues, issue] }, window(120)).complete, false);
    assert.equal(mergeDays([{ ...legacy, issues: [...legacy.issues, issue] }]).complete, false);
  }
});

test('今天路由：未配置 aiwState 也定位安装账本，环境和显式路径优先且不改配置', async t => {
  const f = fixture(t); f.session(SID[0]); f.ledger(SID[0], 120, 60);
  const aiwRoot = join(f.home, 'aiw'), configPath = join(aiwRoot, 'seats.json');
  mkdirSync(join(aiwRoot, 'bin')); writeFileSync(join(aiwRoot, 'bin', 'aiw'), '');
  const installA = join(f.home, 'install-a');
  mkdirSync(join(installA, 'bin'), { recursive: true }); mkdirSync(join(installA, 'state'));
  writeFileSync(join(installA, 'bin', 'aiw'), ''); writeFileSync(join(installA, 'seats.json'), '{}');
  const oldState = process.env.AIW_STATE, oldBin = process.env.HEYA_AIW_BIN;
  try {
    for (const mode of ['config', 'program', 'different-install', 'env', 'explicit']) {
      process.env.HEYA_AIW_BIN = mode === 'config' ? join(f.home, 'missing-bin')
        : join(mode === 'env' || mode === 'explicit' ? installA : aiwRoot, 'bin', 'aiw');
      if (mode === 'config' || mode === 'program' || mode === 'different-install') delete process.env.AIW_STATE;
      else process.env.AIW_STATE = mode === 'env' ? f.aiwState : join(f.home, 'wrong');
      const selectedConfig = ['different-install', 'env', 'explicit'].includes(mode) ? join(installA, 'seats.json') : mode === 'program' ? undefined : configPath;
      const explicitState = mode === 'explicit' ? f.aiwState : undefined;
      const resolved = todayAiwState({ aiwConfig: selectedConfig, app: { aiwState: explicitState } }, f.home);
      // 安装定位会解开符号链接（macOS 的 /tmp → /private/tmp），按真实路径比。
      assert.equal(resolved && realpathSync(resolved), realpathSync(f.aiwState), mode);
      assert.equal(resolved, seatHealthSource(explicitState, { aiwConfig: selectedConfig, aiwBin: process.env.HEYA_AIW_BIN }).stateDir);
      const app = new AppChannel({ store: f.store, config: { port: 0 }, now: () => window().to, log: () => {},
        ...(selectedConfig ? { aiwConfig: { path: selectedConfig, home: f.home } } : {}),
        ...(mode === 'explicit' ? { aiwState: f.aiwState } : {}) });
      let view: ReturnType<typeof mergeDays> | undefined;
      await todayRequest(app, { json: (status, body) => { assert.equal(status, 200); view = body as typeof view; } } as AppResponse);
      assert.equal(view?.agents[0]?.name, 'Codex', mode); assert.equal(view?.agents[0]?.ms, 60_000, mode);
      assert.equal(view?.complete, true, mode);
      assert.equal(app.options.aiwState, mode === 'explicit' ? f.aiwState : undefined);
    }
  } finally {
    if (oldState === undefined) delete process.env.AIW_STATE; else process.env.AIW_STATE = oldState;
    if (oldBin === undefined) delete process.env.HEYA_AIW_BIN; else process.env.HEYA_AIW_BIN = oldBin;
  }
});

test('今天账本：plannedSeats 没有 app 配置也读运行时账本，App 兜底复用已算路径', async t => {
  const f = fixture(t); f.session(SID[0]); f.ledger(SID[0], 120, 60);
  const paths = dispatchPaths(f.home);
  mkdirSync(paths.runtime, { recursive: true });
  renameSync(f.aiwState, paths.state);
  writeFileSync(paths.aiwConfig, JSON.stringify({ seats: { codex: { label: 'Codex · sol' } } }));
  const config = { plannedSeats: true as const, aiwConfig: paths.aiwConfig };
  const before = JSON.stringify(config), aiwState = todayAiwState(config, f.home);
  assert.equal(aiwState, paths.state); // 环境 AIW_STATE 仍指向另一处，也不能覆盖内置运行时。
  assert.equal(todayAiwState({ ...config, app: { aiwState: join(f.home, 'wrong') } }, f.home), paths.state);
  const app = new AppChannel({ store: f.store, config: { port: 0 }, now: () => window().to, log: () => {},
    aiwConfig: { path: paths.aiwConfig, home: f.home }, todayAiwState: aiwState });
  let view: ReturnType<typeof mergeDays> | undefined;
  await todayRequest(app, { json: (status, body) => { assert.equal(status, 200); view = body as typeof view; } } as AppResponse);
  assert.equal(view?.agents[0]?.ms, 60_000); assert.equal(view?.agents[0]?.name, 'Codex');
  assert.equal(view?.complete, true); assert.equal(JSON.stringify(config), before);
});

test('今天来源：空 HEYA_HOME 只有 Heya；读不到与原生会话显式不完整', async t => {
  const f = fixture(t), reader = new TodayReader();
  let source = await reader.read({ aiwState: join(f.home, 'missing') }, window());
  let view = mergeDays([machineDay(source, window())]);
  assert.equal(view.complete, true); assert.equal(view.rings.length, 1);
  f.session(SID[0], 'main', 'native-api');
  source = await reader.read({ db: f.store.db, aiwState: f.aiwState }, window());
  view = mergeDays([machineDay(source, window())]);
  assert.equal(view.complete, false); assert.ok(view.issues.includes('unsupported-session'));
});

test('今天来源：两个 HEYA_HOME 共用账本；轮换和主聊天都在索引；镜像审批不算', async t => {
  const a = fixture(t), b = fixture(t);
  const first = a.session(SID[0], 'task:1', 'codex', [event('task_started', -60), event('task_complete', 120)]);
  a.store.setAgentSessionStatus(first.row, 'ended', FROM + 120_000);
  a.session(SID[1], 'task:1', 'codex', [event('task_started', 180), event('task_complete', 300)]);
  b.session(SID[2], 'main', 'codex', [event('task_started', -60), event('task_complete', 120)]);
  for (const id of SID) a.ledger(id, 110, 60, { run_dir: id });
  const addApproval = (store: Store, id: string, sid: string) => store.db.prepare(`INSERT INTO approvals
    (id,callId,tool,argsDigest,preview,status,createdAt,expiresAt,decidedAt) VALUES (?,?,?,?,?,'approved',?,?,?)`)
    .run(id, `agent:999:${sid}:tool`, 'shell', '', '不可出现在响应的私密内容', FROM - 60_000, FROM + 1000_000, FROM + 30_000);
  addApproval(a.store, 'own', SID[0]); addApproval(b.store, 'mirror', SID[0]); addApproval(b.store, 'own', SID[2]);
  const ra = new TodayReader(), rb = new TodayReader();
  const sa = await ra.read({ db: a.store.db, aiwState: a.aiwState }, window());
  const sb = await rb.read({ db: b.store.db, aiwState: a.aiwState }, window());
  assert.equal(sa.runs.length, 2); assert.equal(sb.runs.length, 1); assert.equal(sb.approvals.length, 1);
  const da = machineDay(sa, window()), db = machineDay(sb, window());
  assert.equal(da.heya.waitApprovalMs, 30_000); assert.equal(db.heya.waitApprovalMs, 30_000); assert.equal(db.heya.main, true);
  const view = mergeDays([da, db]); assert.equal(view.agents[0].runs, 3); assert.equal(view.agents[0].ms, 180_000);
  assert.ok(!JSON.stringify(view).includes('私密')); assert.ok(!JSON.stringify(view).includes(a.home));
});

test('今天来源：新增 inflight 60 秒内出现；终态优先；退出进程不算；旧格式歧义不翻倍', async t => {
  const f = fixture(t), reader = new TodayReader(); f.session(SID[0]);
  const options = { db: f.store.db, aiwState: f.aiwState, machine: 'test', alive: (pid: number) => pid === 7 };
  assert.equal((await reader.read(options, window(60))).runs.length, 0);
  const path = join(f.aiwState, 'inflight', 'live.json');
  const row = { session: SID[0], pid: 7, host: 'test', actual: 'codex', started: iso(FROM + 60_000), run_dir: 'same' };
  writeFileSync(path, JSON.stringify(row));
  let source = await reader.read(options, window(120)), view = mergeDays([machineDay(source, window(120))]);
  assert.equal(view.results.running, 1); assert.equal(view.agents[0].ms, 60_000);
  f.ledger(SID[0], 120, 60, { run_dir: 'same' });
  source = await reader.read(options, window(180));
  assert.equal(source.runs.length, 1); assert.equal(source.runs[0].running, undefined);
  writeFileSync(path, JSON.stringify({ ...row, pid: 8, run_dir: 'dead' }));
  assert.equal((await reader.read(options, window(180))).runs.length, 1);
  writeFileSync(path, JSON.stringify({ ...row, run_dir: undefined, started: (FROM + 60_000) / 1000 }));
  source = await reader.read(options, window(180)); assert.equal(source.runs.length, 1); assert.ok(source.issues.includes('ambiguous-inflight'));
});

test('今天来源：同会话同家两条无 run_dir 的在途都算，不误报歧义', async t => {
  const f = fixture(t), reader = new TodayReader(); f.session(SID[0]);
  const options = { db: f.store.db, aiwState: f.aiwState, machine: 'test', alive: () => true };
  for (const [name, pid] of [['a.json', 7], ['b.json', 8]] as const)
    writeFileSync(join(f.aiwState, 'inflight', name), JSON.stringify({
      session: SID[0], pid, host: 'test', actual: 'codex', started: iso(FROM + 10 * SECOND),
    }));
  const source = await reader.read(options, window(120));
  assert.equal(source.runs.length, 2);
  assert.ok(!source.issues.includes('ambiguous-inflight'));
});

test('今天来源：活动会话延至 now，结束后停止，读过的记录消失仍不完整', async t => {
  const f = fixture(t), reader = new TodayReader(), s = f.session(SID[0], 'main', 'codex', [event('task_started', 10), event('token_count', 20)]);
  f.store.db.prepare("UPDATE agent_sessions SET status='active',promptAt=? WHERE id=?").run(FROM + 10_000, s.row);
  let source = await reader.read({ db: f.store.db }, window(60));
  assert.equal(machineDay(source, window(60)).heya.workMs, 50_000);
  appendFileSync(s.path, JSON.stringify(event('task_complete', 65)) + '\n');
  source = await reader.read({ db: f.store.db }, window(120));
  assert.equal(machineDay(source, window(120)).heya.workMs, 55_000);
  rmSync(s.path);
  for (const seconds of [180, 240]) {
    source = await reader.read({ db: f.store.db }, window(seconds));
    assert.deepEqual(source.issues, ['file-unreadable']);
    const day = machineDay(source, window(seconds));
    assert.equal(day.heya.workMs, 0);
    assert.equal(day.complete, false); assert.equal(mergeDays([day]).complete, false);
  }
  // 同一天里 peer 校时挪原点（这里挪 2.02 秒）只丢解析缓存，仍记得读过，照样不完整。
  const shifted = { ...window(300), from: FROM + 2020 };
  source = await reader.read({ db: f.store.db }, shifted);
  assert.deepEqual(source.issues, ['file-unreadable']);
  assert.equal(machineDay(source, shifted).complete, false);
  // 跨日才全清：新的一天从没读到过它，只记诊断。
  const next = { from: FROM + DAY, to: FROM + DAY + 60 * SECOND, dayEnd: FROM + 2 * DAY };
  source = await reader.read({ db: f.store.db }, next);
  assert.equal(source.issues.includes('file-unreadable'), false);
});

test('今天来源：本日从未读到的记录连续缺失只诊断，出现后再消失报不完整', async t => {
  const f = fixture(t), reader = new TodayReader(), s = f.session(SID[0]);
  rmSync(s.path);
  for (const seconds of [60, 120]) {
    const source = await reader.read({ db: f.store.db }, window(seconds));
    assert.deepEqual(source.issues, ['transcript-missing']);
    const day = machineDay(source, window(seconds));
    assert.equal(day.complete, true); assert.equal(mergeDays([day]).complete, true);
  }
  writeFileSync(s.path, [event('task_started', 10), event('task_complete', 65)].map(row => JSON.stringify(row)).join('\n') + '\n');
  const recovered = machineDay(await reader.read({ db: f.store.db }, window(180)), window(180));
  assert.equal(recovered.heya.workMs, 55_000); assert.equal(recovered.complete, true);
  rmSync(s.path);
  const lost = machineDay(await reader.read({ db: f.store.db }, window(240)), window(240));
  assert.deepEqual(lost.issues, ['file-unreadable']); assert.equal(lost.complete, false);
});

test('今天来源：远程对话文件缺失只诊断，权限错误与已读账本消失仍不完整', async t => {
  const f = fixture(t), reader = new TodayReader(), s = f.session(SID[0]);
  const options = { db: f.store.db, aiwState: f.aiwState };
  f.store.setAgentTranscript(s.row, join(f.home, 'agent', 'remote', 'other', `${SID[0]}.jsonl`));
  let source = await reader.read(options, window());
  assert.deepEqual(source.issues, ['transcript-missing']);
  const day = machineDay(source, window());
  assert.equal(day.complete, true); assert.equal(mergeDays([day]).complete, true);
  assert.equal(mergeDays([{ ...day, complete: false, issues: ['transcript-missing', 'unfinished-turn'] }]).complete, true);
  for (const issues of [[], ['missing-transcript'], ['transcript-missing', 'file-unreadable']]) {
    assert.equal(mergeDays([{ ...day, complete: false, issues }]).complete, false);
  }
  f.store.setAgentTranscript(s.row, s.path);
  chmodSync(s.path, 0);
  try {
    source = await reader.read(options, window());
    assert.deepEqual(source.issues, ['file-unreadable']);
    assert.equal(machineDay(source, window()).complete, false);
  } finally { chmodSync(s.path, 0o600); }
  f.ledger(SID[0], 120, 60);
  await reader.read(options, window());
  rmSync(join(f.aiwState, 'seat-ledger.jsonl'));
  source = await reader.read(options, window());
  assert.deepEqual(source.issues, ['file-unreadable']);
  assert.equal(machineDay(source, window()).complete, false);
});

test('今天来源：路径 UUID 可归属，失活旧轮不被新 prompt 延长，坏账本热读仍不完整', async t => {
  const f = fixture(t), reader = new TodayReader(), s = f.session(SID[0], 'main', 'codex', [event('task_started', 10), event('token_count', 20)]);
  f.store.db.prepare("UPDATE agent_sessions SET sessionId=NULL,status='active',promptAt=?,lastTurnAt=? WHERE id=?")
    .run(FROM + 50_000, FROM + 30_000, s.row);
  f.ledger(SID[0].toUpperCase(), 60, 60);
  f.ledger(SID[0], 65, -1);
  const options = { db: f.store.db, aiwState: f.aiwState };
  for (let n = 0; n < 2; n++) {
    const source = await reader.read(options, window(120));
    assert.equal(source.runs.length, 1); assert.equal(source.sessions[0].turns[0].end, FROM + 20_000);
    assert.ok(source.issues.includes('invalid-ledger'));
  }
});

test('今天缓存：账本追加、换 inode、截断、UTF-8 分段、坏行、缓存上限都可观测', async t => {
  const f = fixture(t), reader = new TodayReader(); f.session(SID[0]); f.ledger(SID[0], 60, 60);
  const options = { db: f.store.db, aiwState: f.aiwState }, path = join(f.aiwState, 'seat-ledger.jsonl');
  assert.equal((await reader.read(options, window())).runs.length, 1);
  f.ledger(SID[0], 120, 60); assert.equal((await reader.read(options, window())).runs.length, 2);
  renameSync(path, `${path}.old`); f.ledger(SID[0], 180, 60);
  assert.equal((await reader.read(options, window())).runs.length, 1);
  writeFileSync(path, ''); assert.equal((await reader.read(options, window())).runs.length, 0);
  const cache = new TodayFiles(), text = Buffer.from('{"value":"汉字"}\n'), issues = new Set<string>();
  writeFileSync(path, text.subarray(0, 12));
  const take = (rows: unknown[], v: unknown) => { rows.push(v); };
  assert.deepEqual(await cache.read(path, () => [] as unknown[], take, issues), []);
  appendFileSync(path, text.subarray(12));
  assert.deepEqual(await cache.read(path, () => [] as unknown[], take, issues), [{ value: '汉字' }]);
  appendFileSync(path, 'broken\n'); await cache.read(path, () => [] as unknown[], take, issues); assert.ok(issues.has('invalid-record'));
  const limited = new TodayReader(new TodayFiles(10));
  assert.ok((await limited.read(options, window())).issues.includes('cache-limit'));
  const countLimited = new TodayReader(new TodayFiles(16 * 1024 * 1024, 0));
  assert.ok((await countLimited.read(options, window())).issues.includes('file-limit'));
  rmSync(path);
  for (let n = 0; n < 2; n++) assert.ok((await reader.read(options, window())).issues.includes('file-unreadable'));
});

test('今天请求缓存：30 秒、并发共用、跨日、失败可重试', async () => {
  const cache = new TodayCache(); let calls = 0;
  const compute = async (now: number) => { calls++; return mergeDays([machineDay(empty(), todayWindow(now))]); };
  const now = FROM + 60_000, a = cache.get(now, () => compute(now)), b = cache.get(now, () => compute(now));
  assert.equal(a, b); await a; await cache.get(now + 29_999, () => compute(now)); assert.equal(calls, 1);
  await cache.get(now + 30_000, () => compute(now + 30_000)); assert.equal(calls, 2);
  await cache.get(FROM + DAY, () => compute(FROM + DAY)); assert.equal(calls, 3);
  await assert.rejects(cache.get(FROM + DAY + 30_000, async () => { throw new Error('failed'); }));
  await cache.get(FROM + DAY + 30_000, () => compute(FROM + DAY + 30_000)); assert.equal(calls, 4);
});

test('今天路由：GET /app/today 沿用 App 签名鉴权，返回仅本机的 TodayView', async t => {
  const f = fixture(t), now = FROM + 3600_000;
  const app = new AppChannel({ store: f.store, config: { port: 0 }, now: () => now, startedAt: now - 120_000, log: () => {} });
  const port = await app.start(); t.after(() => app.close());
  assert.equal((await call(port, 'GET', '/app/today', {})).status, 401);
  const key = deviceKey(), id = 't'.repeat(22), code = 'today-fake-pairing';
  f.store.createAppPairing(appCodeHash(code), now + 300_000, now);
  f.store.claimAppPairing(appCodeHash(code), { id, name: 'Test Mac', publicKey: key.publicKey, fingerprint: fingerprint(key.publicKey) }, now);
  f.store.setAppDeviceStatus(id, 'active');
  const reply = await call(port, 'GET', '/app/today', signedHeaders(key, 'GET', '/app/today', { device: id, timestamp: now }));
  assert.equal(reply.status, 200);
  const view = reply.json as ReturnType<typeof mergeDays>;
  assert.equal(view.machines.length, 1); assert.equal(view.rings.length, 1); assert.equal(view.rings[0].cells.length, 96);
  assert.equal(view.complete, true); assert.ok(!reply.text.includes(code));
});
