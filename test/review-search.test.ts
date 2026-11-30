import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Store } from '../src/store/index.ts';
import { renderDigest } from '../src/review/digest.ts';
import { localDate } from '../src/review/parse.ts';
import { shiftDay } from '../src/review/collect.ts';
import { digestTurns, REVIEW_SEARCH_NOTICE, searchDigests } from '../src/review/search.ts';
import { hashAgentToken } from '../src/agent/token.ts';

const cli = fileURLToPath(new URL('../src/cli.ts', import.meta.url));
const SECRET = 'sk-fakeSearchSecret123';
const TODAY = '2026-10-29';
type Turn = { at: number; prompt: string; reply: string };
function digest(source: string, date: string, sessions: { cwd: string; turns: Turn[] }[]) {
  return renderDigest({ source, date, timezone: 'UTC', sessions: sessions.map((s, i) => ({ tool: 'Claude Code', file: `f${i}.jsonl`, cwd: s.cwd, branch: 'main', title: null,
    turns: s.turns.map(t => ({ ...t, commands: [], failed: false })) })) }).text;
}
const at = (date: string, hhmm: string) => Date.parse(`${date}T${hhmm}:00Z`);
function fixture(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'heya-review-search-')); t.after(() => rmSync(home, { recursive: true, force: true }));
  const write = (source: string, date: string, text: string) => {
    mkdirSync(join(home, 'review', 'digests', source), { recursive: true });
    writeFileSync(join(home, 'review', 'digests', source, `${date}.md`), text);
  };
  return { home, write, dir: join(home, 'review') };
}

test('digest turns: one per owner turn with its section header and 1-based starting line', () => {
  const text = digest('mac-a', TODAY, [
    { cwd: '/Users/me/code/rereel', turns: [{ at: at(TODAY, '09:00'), prompt: '采集程序放哪了', reply: '在外置盘' }, { at: at(TODAY, '09:10'), prompt: '再跑一轮', reply: '989 个成功' }] },
    { cwd: '/Users/me/code/tk-trends', turns: [{ at: at(TODAY, '10:00'), prompt: '建表', reply: '好了' }] },
  ]);
  const turns = digestTurns(text), lines = text.split('\n');
  assert.deepEqual(turns.map(t => [t.header.split(' · ')[1], t.time]), [['~/code/rereel', '09:00'], ['~/code/rereel', '09:10'], ['~/code/tk-trends', '10:00']]);
  for (const turn of turns) assert.ok(lines[turn.line - 1].startsWith(`**${turn.time} 用户**：`), String(turn.line));
  assert.match(turns[0].text, /在外置盘/);
  assert.doesNotMatch(turns[0].text, /再跑一轮/);
});

test('review search: ranking, day window, symlinks skipped, limits, redaction and errors', t => {
  const { home, write, dir } = fixture(t);
  assert.throws(() => searchDigests(dir, '采集', { today: TODAY }), /^Error: review: no work records$/);
  write('mac-a', TODAY, digest('mac-a', TODAY, [{ cwd: '/Users/me/code/rereel', turns: [{ at: at(TODAY, '09:00'), prompt: `采集程序在哪 ${SECRET}`, reply: '在 /Volumes/T7/rereel' }] }]));
  write('mac-b', shiftDay(TODAY, -3), digest('mac-b', shiftDay(TODAY, -3), [{ cwd: '/Users/me/code/dev', turns: [{ at: at(shiftDay(TODAY, -3), '08:00'), prompt: '数据库配置', reply: '采集程序的结果写进 Postgres' }] }]));
  write('mac-a', shiftDay(TODAY, -100), digest('mac-a', shiftDay(TODAY, -100), [{ cwd: '/x', turns: [{ at: at(shiftDay(TODAY, -100), '08:00'), prompt: '采集程序 老记录', reply: '' }] }]));
  write('mac-a', shiftDay(TODAY, 1), digest('mac-a', shiftDay(TODAY, 1), [{ cwd: '/x', turns: [{ at: at(shiftDay(TODAY, 1), '08:00'), prompt: '采集程序 明天', reply: '' }] }]));
  write('mac-a', 'notes', '**09:00 用户**：采集程序');
  const outside = join(home, 'outside'); mkdirSync(outside);
  writeFileSync(join(outside, `${TODAY}.md`), '## x\n**09:00 用户**：采集程序 链接进来的');
  symlinkSync(outside, join(dir, 'digests', 'linked'));

  const found = searchDigests(dir, '采集程序', { today: TODAY });
  assert.ok(found.startsWith(REVIEW_SEARCH_NOTICE));
  const hits = found.split('\n').filter(line => line.startsWith('- '));
  assert.equal(hits.length, 2, found);
  assert.match(hits[0], new RegExp(`^- mac-a · ${TODAY} · Claude Code · ~/code/rereel · main · 09:00–09:00 · 1 轮 · 第 6 行：`));
  assert.match(hits[1], /^- mac-b · .* · ~\/code\/dev · .*采集程序的结果写进 Postgres/);
  assert.ok(!found.includes(SECRET));
  assert.doesNotMatch(found, /老记录|明天|链接进来的/);
  assert.match(found, /摘要文件：.*\/review\/digests\/<来源>\/<日期>\.md$/);
  assert.match(searchDigests(dir, '采集程序', { today: TODAY, days: 120 }), /老记录/, '--days widens the window');
  assert.equal(searchDigests(dir, '采集程序', { today: TODAY, limit: 1 }).split('\n').filter(l => l.startsWith('- ')).length, 1);
  assert.equal(searchDigests(dir, '采集程序', { today: TODAY, maxChars: 10 }).split('\n').filter(l => l.startsWith('- ')).length, 1, 'the first hit always fits');
  assert.match(searchDigests(dir, '天气预报', { today: TODAY }), /没有找到/);
  assert.throws(() => searchDigests(dir, '  ', { today: TODAY }), /^Error: review: nothing to search for$/);
});

test('review search: a hit on every word outranks a newer partial hit', t => {
  const { write, dir } = fixture(t);
  const old = shiftDay(TODAY, -5);
  write('mac-a', old, digest('mac-a', old, [{ cwd: '/a', turns: [{ at: at(old, '08:00'), prompt: '外置硬盘 采集脚本', reply: '' }] }]));
  write('mac-a', TODAY, digest('mac-a', TODAY, [{ cwd: '/b', turns: [{ at: at(TODAY, '08:00'), prompt: '外置硬盘 坏了', reply: '' }] }]));
  const hits = searchDigests(dir, '外置硬盘 采集脚本', { today: TODAY }).split('\n').filter(l => l.startsWith('- '));
  assert.match(hits[0], new RegExp(`· ${old} ·`));
});

test('review search CLI: the owner and the private main session only; --days checked; needs review configured', t => {
  const { home, write } = fixture(t);
  const run = (args: string[], env: Record<string, string> = {}) => {
    const r = spawnSync(process.execPath, [cli, 'review', 'search', ...args], { encoding: 'utf8', env: { ...process.env, HOME: home, HEYA_HOME: home, NODE_NO_WARNINGS: '1', HEYA_AGENT_TOKEN: '', ...env }, timeout: 10000 });
    for (const output of [r.stdout, r.stderr]) assert.ok(!output.includes(SECRET));
    return { code: r.status, out: r.stdout.trim(), err: r.stderr.trim() };
  };
  const base = { timezone: 'UTC', model: { provider: 'faux', responses: [] }, discord: { transport: 'file', ownerUserId: '111', inbox: join(home, 'in'), outbox: join(home, 'out') } };
  writeFileSync(join(home, 'config.json'), JSON.stringify(base));
  assert.equal(run(['采集']).err, 'review: no work records');
  writeFileSync(join(home, 'config.json'), JSON.stringify({ ...base, review: { sources: [{ name: 'mac-a', kind: 'local' }] } }));
  const today = localDate(Date.now(), 'UTC');
  write('mac-a', today, digest('mac-a', today, [{ cwd: '/Users/me/code/rereel', turns: [{ at: Date.now(), prompt: `采集程序 ${SECRET}`, reply: '外置盘' }] }]));
  const owner = run(['采集程序']);
  assert.equal(owner.code, 0, owner.err);
  assert.match(owner.out, /~\/code\/rereel/);
  assert.match(run(['--days', '1', '采集程序']).out, /~\/code\/rereel/);
  for (const bad of [['--days', '0', '采集'], ['--days', '3651', '采集'], ['--days', 'x', '采集']]) assert.equal(run(bad).err, 'review: --days expects 1 to 3650');
  assert.equal(run(['--days', '7']).err, 'review: invalid arguments');
  const store = new Store(join(home, 'heya.db'));
  try {
    store.createAgentSession({ logical: 'main', kind: 'claude', agentName: 'heya-main', cwd: '/tmp', tokenHash: hashAgentToken('token-main') }, 1);
    store.createAgentSession({ logical: 'task:1', kind: 'claude', agentName: 'heya-task-1', cwd: '/tmp', tokenHash: hashAgentToken('token-task') }, 1);
  } finally { store.close(); }
  assert.equal(run(['采集程序'], { HEYA_AGENT_TOKEN: 'token-main' }).code, 0, 'main session');
  for (const token of ['token-task', 'unknown']) {
    const denied = run(['采集程序'], { HEYA_AGENT_TOKEN: token });
    assert.equal(denied.code, 1);
    assert.equal(denied.err, 'review: only the main session can search work records');
  }
});

test('digest turns: unconfigured former names no longer start a user turn', () => {
  const turns = digestTurns('## 09:00 · ~/code/x\n\n**09:00 主人**：旧的一轮\n\n**回复**：好\n\n**09:05 用户**：新的一轮\n');
  assert.deepEqual(turns.map(t => t.time), ['09:05']);
});
