import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { readConfig } from '../src/config/index.ts';

const RUNTIME = { runtime: 'hc', hcBin: join(homedir(), '.local', 'bin', 'herdr-core') };

const SECRET = 'fake-agent-config-secret-89ac';
const ROTATE = { contextRatio: 0.6, windowTokens: 200_000, idleHours: 6 };

test('agent config: defaults, optional fields, validation and sanitized errors', t => {
  const home = mkdtempSync(join(tmpdir(), 'heya-agent-config-'));
  const previous = process.env.HEYA_HOME;
  process.env.HEYA_HOME = home;
  t.after(() => {
    if (previous === undefined) delete process.env.HEYA_HOME; else process.env.HEYA_HOME = previous;
    rmSync(home, { recursive: true, force: true });
  });
  const base = {
    model: { provider: 'faux', responses: [] },
    discord: { transport: 'file', ownerUserId: '111', inbox: join(home, 'in'), outbox: join(home, 'out') },
  };
  const read = (value: unknown) => {
    writeFileSync(join(home, 'config.json'), JSON.stringify(value));
    return readConfig(home);
  };
  assert.equal(read(base).agent, undefined);
  // The herdr runtime is gone: a config from then is told what to write, never switched silently.
  for (const agent of [{ kind: 'claude' }, { kind: 'claude', runtime: 'herdr' }, { kind: 'codex', hcBin: '/opt/hc' }])
    assert.throws(() => read({ ...base, agent }), /^Error: Invalid config: agent\.runtime 必须写 "hc"：旧的 herdr 托管方式已移除.*"runtime": "hc"$/);
  assert.throws(() => read({ ...base, agent: { kind: 'claude', runtime: 'hc', herdrBin: '/opt/homebrew/bin/herdr' } }), /agent\.herdrBin 已不用.*删掉这一项/);
  assert.deepEqual(read({ ...base, agent: { kind: 'claude', runtime: 'hc' } }).agent,
    { kind: 'claude', herdrSession: 'heya', ...RUNTIME, guard: { rules: [] }, rotate: ROTATE, transcripts: { keepDays: 365, maxMiB: 1024 } });
  for (const effort of ['low', 'medium', 'high', 'xhigh', 'max']) {
    for (const model of ['opus', 'claude-opus-5-5', 'x'.repeat(100)]) {
      assert.deepEqual(read({ ...base, instructions: 'identity', agent: { kind: 'claude', runtime: 'hc', model, effort } }).agent,
        { kind: 'claude', model, effort, herdrSession: 'heya', ...RUNTIME, guard: { rules: [] }, rotate: ROTATE, transcripts: { keepDays: 365, maxMiB: 1024 } });
    }
  }
  assert.equal(read({ ...base, instructions: 'identity', agent: { kind: 'claude', runtime: 'hc' } }).instructions, 'identity');
  const cases: [string, unknown[]][] = [
    ['kind', [undefined, null, '', SECRET, 'gemini', 1, {}]],
    ['model', [null, '', ' ', `${SECRET} x`, `${SECRET}\n`, `${SECRET}\0`, `${SECRET}\u007f`, `${SECRET}\u0085`, 'x'.repeat(101), 1, {}]],
    ['effort', [null, '', SECRET, 'HIGH', 1, {}]],
    ['herdrSession', [null, '', SECRET.toUpperCase(), '1pal', 'heya/name', 'a'.repeat(33), `${SECRET}\n`, 1, {}]],
    ['herdrBin', [null, '', SECRET, `/${SECRET}\0`, 1, {}]],
    ['runtime', [null, '', SECRET, 'HC', 1, {}]],
    ['hcBin', [null, '', SECRET, `/${SECRET}\0`, 1, {}]],
  ];
  const rejects = (agent: unknown, field: string) => assert.throws(() => read({ ...base, agent }), (error: Error) => {
    assert.ok(error.message.startsWith(`Invalid config: agent.${field} `) || error.message.startsWith(`Invalid config: agent.${field}.`));
    assert.ok(!String(error).includes(SECRET));
    return true;
  });
  for (const [field, values] of cases) for (const value of values) rejects({ kind: 'claude', [field]: value }, field);
  // a custom herdr-core session name is allowed, so the daemon can keep two on one Mac.
  assert.equal(read({ ...base, agent: { kind: 'claude', runtime: 'hc', herdrSession: 'other' } }).agent?.herdrSession, 'other');
  // Skill whitelist and the rtk hook switch are kept only when given.
  assert.deepEqual(read({ ...base, agent: { kind: 'claude', runtime: 'hc', skills: ['chrome-use', 'memory_use', 'a.b'], rtkHook: false } }).agent,
    { kind: 'claude', herdrSession: 'heya', ...RUNTIME, guard: { rules: [] }, rotate: ROTATE, transcripts: { keepDays: 365, maxMiB: 1024 },
      skills: ['chrome-use', 'memory_use', 'a.b'], rtkHook: false });
  assert.deepEqual(read({ ...base, agent: { kind: 'claude', runtime: 'hc', skills: [] } }).agent?.skills, []);
  for (const skills of [null, SECRET, {}, [1], [''], ['.hidden'], ['../x'], ['a/b'], [`${SECRET}\n`], ['x'.repeat(65)], ['a', 'a'], Array(101).fill(0).map((_, i) => `s${i}`)])
    rejects({ kind: 'claude', skills }, 'skills');
  for (const rtkHook of [null, 1, 'true', SECRET]) rejects({ kind: 'claude', rtkHook }, 'rtkHook');
  // Claude's long-lived token comes from a command; the fallback seat must be a private codex one.
  const tokenCommand = ['/usr/bin/security', 'find-generic-password', '-s', 'heya-claude-oauth', '-w'];
  assert.deepEqual(read({ ...base, agent: { kind: 'claude', runtime: 'hc', claudeTokenCommand: tokenCommand } }).agent?.claudeTokenCommand, tokenCommand);
  for (const claudeTokenCommand of [null, [], SECRET, ['security', '-w'], [`/${SECRET}\0`], [1]]) rejects({ kind: 'claude', claudeTokenCommand }, 'claudeTokenCommand');
  const seats = { opus: { adapter: 'claude', label: 'Opus', model: 'opus', private: true, cost: 'paid' },
    codex: { adapter: 'codex', label: 'Codex', model: 'gpt', private: true, cost: 'paid' }, open: { adapter: 'codex', label: 'Open', model: 'gpt', private: false, cost: 'paid' } };
  assert.equal(read({ ...base, seats, agent: { seat: 'opus', runtime: 'hc', fallbackSeat: 'codex' } }).agent?.fallbackSeat, 'codex');
  for (const fallbackSeat of ['opus', 'open', 'missing', 1, SECRET])
    assert.throws(() => read({ ...base, seats, agent: { seat: 'opus', runtime: 'hc', fallbackSeat } }), /agent\.fallbackSeat must reference a private codex seat/);
  rejects({ kind: 'claude', fallbackSeat: 'codex' }, 'fallbackSeat');
  for (const value of [null, [], SECRET, 1]) rejects(value, 'config');
  rejects({ kind: 'claude', [SECRET]: SECRET }, 'fields');
  assert.deepEqual(read({ ...base, agent: { kind: 'claude', runtime: 'hc', hcBin: '/opt/hc' } }).agent,
    { kind: 'claude', herdrSession: 'heya', runtime: 'hc', hcBin: '/opt/hc', guard: { rules: [] }, rotate: ROTATE, transcripts: { keepDays: 365, maxMiB: 1024 } });
  const rule = { label: 'deploy', tool: '^Bash$', command: '^deploy\\b' };
  assert.deepEqual(read({ ...base, agent: { kind: 'claude', runtime: 'hc', guard: { rules: [rule, { label: 'mcp', tool: '^mcp__', input: 'send' }] } } }).agent?.guard,
    { rules: [rule, { label: 'mcp', tool: '^mcp__', input: 'send' }] });
  for (const guard of [null, [], SECRET, { [SECRET]: [] }, { rules: SECRET }, { rules: [null] }, { rules: [{ ...rule, [SECRET]: 1 }] },
    { rules: [{ ...rule, label: '' }] }, { rules: [{ ...rule, tool: `(${SECRET}` }] }, { rules: [{ ...rule, command: `(${SECRET}` }] },
    { rules: [{ label: 'x', tool: '^Bash$' }] }, { rules: [{ ...rule, input: 'x' }] }, { rules: Array(201).fill(rule) },
    { rules: [{ ...rule, why: '' }] }, { rules: [{ ...rule, why: `两行\n${SECRET}` }] }, { rules: [{ ...rule, why: 'x'.repeat(201) }] }, { rules: [{ ...rule, why: 1 }] },
    // An id is a lowercase name that heya's own rules and other config rules do not use.
    { rules: [{ ...rule, id: 'sudo' }] }, { rules: [{ ...rule, id: 'aiw-seat' }] }, { rules: [{ ...rule, id: 'Mail' }] }, { rules: [{ ...rule, id: 'config:0' }] },
    { rules: [{ ...rule, id: 'mail-send' }, { ...rule, id: 'mail-send' }] }])
    rejects({ kind: 'claude', guard }, 'guard');
  // A rule may say in plain words what its step would do, for the approval card.
  assert.deepEqual(read({ ...base, agent: { kind: 'claude', runtime: 'hc', guard: { rules: [{ ...rule, why: ' 会上线新版本 ' }] } } }).agent?.guard,
    { rules: [{ ...rule, why: '会上线新版本' }] });
  assert.deepEqual(read({ ...base, agent: { kind: 'claude', runtime: 'hc', guard: { rules: [{ id: 'deploy-prod', ...rule }] } } }).agent?.guard,
    { rules: [{ id: 'deploy-prod', ...rule }] });
  // Since the guard shipped (phase 2), the agent runs with the real Discord transport too.
  assert.equal(read({ ...base, agent: { kind: 'claude', runtime: 'hc' },
    discord: { transport: 'discord', ownerUserId: '111', tokenEnv: 'DISCORD_TOKEN' } }).agent?.kind, 'claude');
});

test('agent.rotate and schedules.agentPrompt validate and default', () => {
  const root = mkdtempSync(join(tmpdir(), 'heya-rotate-config-'));
  try {
    const read = (extra: object) => {
      writeFileSync(join(root, 'config.json'), JSON.stringify({ model: { provider: 'faux', responses: [] },
        discord: { transport: 'file', ownerUserId: '111', inbox: join(root, 'in'), outbox: join(root, 'out') }, ...extra }));
      return readConfig(root);
    };
    assert.deepEqual(read({ agent: { kind: 'claude', runtime: 'hc', rotate: { contextRatio: 0.5 } } }).agent?.rotate, { ...ROTATE, contextRatio: 0.5 });
    for (const rotate of [{ contextRatio: 0 }, { contextRatio: 1.5 }, { windowTokens: 100 }, { idleHours: 0 }, { other: 1 }, 'x'])
      assert.throws(() => read({ agent: { kind: 'claude', runtime: 'hc', rotate } }), /agent\.rotate/);
  // An old config that still sets agent.tasks.idleHours loads; the value is ignored.
  for (const idleHours of [0.5, 0, 200, '2'])
    assert.deepEqual(read({ agent: { kind: 'claude', runtime: 'hc', tasks: { idleHours } } }).agent, read({ agent: { kind: 'claude', runtime: 'hc' } }).agent);
  assert.equal(read({ agent: { kind: 'codex', runtime: 'hc' } }).agent?.kind, 'codex');
  // added native-api, so an unknown kind is now refused with the shorter message.
  assert.throws(() => read({ agent: { kind: 'gemini' } }), /agent\.kind is invalid/);
  for (const tasks of [{ other: 1 }, [], 'x'])
    assert.throws(() => read({ agent: { kind: 'claude', runtime: 'hc', tasks } }), /agent\.tasks/);
  assert.deepEqual(read({ agent: { kind: 'claude', runtime: 'hc' } }).agent?.transcripts, { keepDays: 365, maxMiB: 1024 });
  assert.deepEqual(read({ agent: { kind: 'claude', runtime: 'hc', transcripts: { keepDays: 30 } } }).agent?.transcripts, { keepDays: 30, maxMiB: 1024 });
  for (const transcripts of [{ keepDays: 6 }, { keepDays: 3651 }, { keepDays: 30.5 }, { maxMiB: 15 }, { maxMiB: 102_401 }, { maxMiB: '64' }, { other: 1 }, []])
    assert.throws(() => read({ agent: { kind: 'claude', runtime: 'hc', transcripts } }), /agent\.transcripts/);
    const job = { id: 'memory_digest', at: '22:30', prompt: 'p' };
    assert.equal(read({ schedules: [job] }).schedules![0].agentPrompt, undefined);
    assert.equal(read({ schedules: [{ ...job, agentPrompt: 'a' }] }).schedules![0].agentPrompt, 'a');
    assert.throws(() => read({ schedules: [{ ...job, agentPrompt: ' ' }] }), /agentPrompt/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('seats: parsed capabilities, endpoints and strict validation; legacy config stays unchanged', t => {
  const home = mkdtempSync(join(tmpdir(), 'heya-seats-config-'));
  const previous = process.env.HEYA_HOME;
  process.env.HEYA_HOME = home;
  t.after(() => { if (previous === undefined) delete process.env.HEYA_HOME; else process.env.HEYA_HOME = previous; rmSync(home, { recursive: true, force: true }); });
  const main = { adapter: 'claude', label: '主座位', private: true, cost: 'paid', model: 'opus', effort: 'high', contextWindow: 32000,
    endpoint: { sshHost: 'local-host', remotePort: 11434, localPort: 11435 } };
  const seats = { main, codex: { adapter: 'codex', label: 'Codex', private: true, cost: 'paid' },
    free: { adapter: 'claude', label: '免费', private: false, cost: 'free' }, aiw: { adapter: 'aiw', label: '派单', private: false, cost: 'free' } };
  const read = (extra: object) => {
    writeFileSync(join(home, 'config.json'), JSON.stringify({ model: { provider: 'faux', responses: [] },
      discord: { transport: 'file', ownerUserId: '111', inbox: join(home, 'in'), outbox: join(home, 'out') }, ...extra }));
    return readConfig(home);
  };
  const parsed = read({ seats, agent: { seat: 'main', runtime: 'hc' } });
  assert.deepEqual(parsed.seats?.main, { ...main, canMain: true, canLead: true });
  assert.equal(read({ seats: { main: { ...main, cost: 'free' } }, agent: { seat: 'main', runtime: 'hc' } }).seats?.main?.canMain, true);
  assert.throws(() => read({ seats: { main: { ...main, cost: 'free', endpoint: undefined } }, agent: { seat: 'main', runtime: 'hc' } }),
    /seats\.cost free with private=true requires endpoint/);
  assert.equal(parsed.seats?.free?.canMain, false);
  assert.equal(parsed.seats?.free?.canLead, true);
  assert.equal(parsed.seats?.aiw?.canLead, false);
  assert.equal(parsed.agent?.kind, 'claude');
  assert.equal(parsed.agent?.seat, 'main');
  for (const seat of ['aiw', 'free', 'missing']) assert.throws(() => read({ seats, agent: { seat } }), /agent.seat/);
  for (const agent of [undefined, {}, { seat: 'main', kind: 'claude' }, { seat: 'main', model: 'x' }, { seat: 'main', effort: 'high' }])
    assert.throws(() => read({ seats, agent }), /agent.seat/);
  assert.throws(() => read({ agent: { seat: 'main', runtime: 'hc' } }), /requires seats/);
  for (const patch of [{ private: undefined }, { cost: undefined }, { label: '' }, { label: '字'.repeat(41) },
    { adapter: 'other' }, { effort: 'turbo' }, { model: 'a b' }, { other: SECRET }, { contextWindow: 9999 }, { contextWindow: 10000001 }, { contextWindow: 10000.5 },
    { adapter: 'codex' }, { endpoint: { ...main.endpoint, localPort: 0 } }, { endpoint: { ...main.endpoint, remotePort: 65536 } },
    { endpoint: { ...main.endpoint, remotePort: 1.5 } }, { endpoint: { ...main.endpoint, sshHost: '' } }, { endpoint: { ...main.endpoint, other: SECRET } }]) {
    assert.throws(() => read({ seats: { main: { ...main, ...patch } }, agent: { seat: 'main', runtime: 'hc' } }), (error: Error) => {
      assert.match(error.message, /Invalid config: seats/); assert.ok(!error.message.includes(SECRET)); return true;
    });
  }
  for (const name of ['Upper', '-bad', 'a'.repeat(33), 'has space']) assert.throws(() => read({ seats: { [name]: main }, agent: { seat: name, runtime: 'hc' } }), /seats name/);
  assert.equal(read({ agent: { kind: 'codex', runtime: 'hc', model: 'legacy', effort: 'low' } }).agent?.model, 'legacy');
});
