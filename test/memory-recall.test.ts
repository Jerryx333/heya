import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store/index.ts';
import { parseQuery, terms } from '../src/store/terms.ts';
import { readSearchSettings, validateMemoryAliases } from '../src/config/index.ts';
import { checkTaskHistoryAccess, checkHistoryAccess, fallbackHandoff, HISTORY_NOTICE, historyEntries, searchHistory, showHistory, taskHistory, taskTrace } from '../src/agent/history.ts';
import { REPORT_BODIES } from '../src/agent/owner-labels.ts';
import { hashAgentToken } from '../src/agent/token.ts';
import { rememberSecret } from '../src/security/redact.ts';

const now = Date.parse('2026-10-26T08:00:00Z');
const UTC = { timezone: 'UTC' };
const heya = join(import.meta.dirname, '..', 'bin', 'heya');

function temp(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'heya-recall-'));
  const store = new Store(join(home, 'heya.db'));
  t.after(() => { store.close(); rmSync(home, { recursive: true, force: true }); });
  return { home, store };
}
function run(home: string, args: string[], env: Record<string, string> = {}) {
  const result = spawnSync(heya, args, { encoding: 'utf8',
    env: { PATH: process.env.PATH ?? '', HOME: home, HEYA_HOME: home, ...env } });
  return { code: result.status, out: result.stdout, err: result.stderr };
}
const line = (o: object, at = '2026-10-24T03:04:00Z') => JSON.stringify({ timestamp: at, ...o });

test('terms: Han bigrams cover jargon the word segmenter splits into characters; stop words and single characters drop', () => {
  // ICU splits 派单 and 脱敏 into single characters; the bigrams bring them back.
  assert.deepEqual(terms('派单 脱敏').sort(), ['派单', '脱敏'].sort());
  const found = terms('老板怎么派给免费座位');
  for (const word of ['老板', '免费', '座位', '派给']) assert.ok(found.includes(word), word);
  assert.ok(!found.includes('怎么') && !found.some(word => [...word].length < 2));
  assert.deepEqual(terms('Redact the API-key'), ['redact', 'api', 'key']);
  assert.deepEqual(terms('ＮＡＳ'), ['nas'], 'NFKC folds full-width letters');
  // A query of single characters still searches for what was typed.
  assert.deepEqual(parseQuery('猫 狗'), { words: ['猫', '狗'], terms: ['猫', '狗'] });
  assert.deepEqual(parseQuery(' \n '), { words: [], terms: [] });
  assert.equal(parseQuery('a b c d e f g h i j').words.length, 8);
  // An alias group joins in whole when any member appears.
  const query = parseQuery('脱敏 规则', { 脱敏: ['redact', '打码'] });
  for (const word of ['脱敏', 'redact', '打码', '规则']) assert.ok(query.terms.includes(word), word);
  assert.ok(!parseQuery('规则', { 脱敏: ['redact'] }).terms.includes('redact'));
});

test('memory search: any word may hit, cards hitting every word come first, then subject over hint over content', t => {
  const { store } = temp(t);
  const ids = [
    store.addCard('preference', '派单规则', '派给免费座位前先检查说明，有密钥直接拒绝', now, '派单前；说明里有没有密钥'),
    store.addCard('fact', '回复脱敏', '回复经 redact 处理后再发给老板', now + 1),
    store.addCard('fact', '咖啡', '早上只喝美式', now + 2),
    store.addCard('event', '周会', '周一开会，讨论派单流程', now + 3),
  ];
  // Owner-reported miss: no card holds both words, yet both cards come back
  // (each hits one word in its subject; a tie goes to the newer card).
  assert.deepEqual(store.searchCards('派单 脱敏').map(c => c.id), [ids[1], ids[0], ids[3]]);
  assert.deepEqual(store.searchCards('派单 规则').map(c => c.id)[0], ids[0], 'every word hit ranks first');
  // Same single hit: subject (3) beats content (1), whatever the age.
  assert.deepEqual(store.searchCards('派单').map(c => c.id), [ids[0], ids[3]]);
  assert.deepEqual(store.searchCards('密钥').map(c => c.id), [ids[0]], 'recall hint and content both count once');
  assert.deepEqual(store.searchCards('拿铁 台北'), []);
  // Without the alias 打码 finds nothing; with it, the redact card.
  assert.deepEqual(store.searchCards('打码'), []);
  assert.deepEqual(store.searchCards('打码', 20, { 脱敏: ['redact', '打码'] }).map(c => c.id), [ids[1]]);
  store.archiveCard(ids[1], now + 10);
  assert.deepEqual(store.searchCards('脱敏'), []);
  assert.equal(store.searchCards('派单', 1).length, 1);
});

test('memory.aliases: validated in config, read alone by the CLI, never required', t => {
  const { home } = temp(t);
  assert.equal(validateMemoryAliases(undefined), undefined);
  assert.deepEqual(validateMemoryAliases({ 脱敏: ['redact', '打码'] }), { 脱敏: ['redact', '打码'] });
  for (const bad of [[], 'x', { a: [] }, { a: 'b' }, { a: [''] }, { a: ['b c'] }, { 'a b': ['c'] }, { a: ['x'.repeat(41)] },
    { a: Array(11).fill('b') }, Object.fromEntries(Array.from({ length: 201 }, (_, i) => [`w${i}`, ['x']]))]) {
    assert.throws(() => validateMemoryAliases(bad), /^Error: Invalid config: memory\.aliases /);
  }
  assert.deepEqual(readSearchSettings(home), { aliases: {}, timezone: 'Asia/Shanghai' }, 'no config.json');
  writeFileSync(join(home, 'config.json'), JSON.stringify({ timezone: 'UTC', memory: { aliases: { 派单: ['aiw'] } } }));
  assert.deepEqual(readSearchSettings(home), { aliases: { 派单: ['aiw'] }, timezone: 'UTC' });
});

test('memory search CLI: several words as separate arguments, aliases from config.json, bad aliases refused', t => {
  const { home, store } = temp(t);
  store.addCard('preference', '派单规则', '派给免费座位前先检查说明', now);
  store.addCard('fact', '回复处理', '回复经 redact 处理后再发', now + 1);
  const unquoted = run(home, ['memory', 'search', '派单', '脱敏']);
  assert.equal(unquoted.code, 0, unquoted.err);
  assert.deepEqual(JSON.parse(unquoted.out).map((c: { subject: string }) => c.subject), ['派单规则']);
  writeFileSync(join(home, 'config.json'), JSON.stringify({ memory: { aliases: { 脱敏: ['redact'] } } }));
  assert.deepEqual(JSON.parse(run(home, ['memory', 'search', '派单', '脱敏']).out).map((c: { subject: string }) => c.subject), ['派单规则', '回复处理']);
  writeFileSync(join(home, 'config.json'), JSON.stringify({ memory: { aliases: { 脱敏: 'redact' } } }));
  const bad = run(home, ['memory', 'search', '脱敏']);
  assert.equal(bad.code, 1);
  assert.match(bad.err, /^Invalid config: memory\.aliases /);
  assert.equal(run(home, ['memory', 'search']).code, 1, 'no words: usage');
});

// A main session that rotated (#1, Claude transcript) and the current one (#2, codex rollout).
function sessions(t: TestContext) {
  const f = temp(t);
  const secret = 'fake-history-secret-9137';
  rememberSecret(secret);
  const claude = join(f.home, 'claude.jsonl'), codex = join(f.home, 'codex.jsonl');
  writeFileSync(claude, [
    line({ type: 'user', message: { content: '<system-reminder>SYSTEM-NOISE 派单</system-reminder>\n<pasted_content id="a1">\n派单前先检查说明有没有密钥\n</pasted_content id="a1">' } }),
    line({ type: 'assistant', message: { content: [{ type: 'text', text: '好的，派单前会先跑 dispatch-scan。' },
      { type: 'tool_use', name: 'Bash', input: { command: 'node scripts/dispatch-scan.mjs --check' } }] } }),
    line({ type: 'user', message: { content: [{ type: 'tool_result', content: `TOOL-RESULT 派单 ${secret}` }] } }),
    line({ type: 'assistant', isSidechain: true, message: { content: [{ type: 'text', text: 'SIDECHAIN 派单' }] } }),
    line({ type: 'user', isMeta: true, message: { content: 'META 派单' } }),
    line({ type: 'assistant', message: { content: [{ type: 'text', text: `提交号 2d70e57，令牌 ${secret}` }] } }, '2026-10-24T05:00:00Z'),
    'not json',
  ].join('\n') + '\n');
  writeFileSync(codex, [
    line({ type: 'session_meta', payload: { cwd: f.home } }),
    line({ type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '<environment_context>x</environment_context>' }] } }),
    line({ type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '脱敏规则改了吗' }] } }, '2026-10-25T01:00:00Z'),
    line({ type: 'response_item', payload: { type: 'function_call', arguments: JSON.stringify({ cmd: 'git log --oneline -3' }) } }, '2026-10-25T01:01:00Z'),
    line({ type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '改了，redact 补了密钥类规则' }] } }, '2026-10-25T01:02:00Z'),
  ].join('\n') + '\n');
  const create = (logical: string, n: number) => f.store.createAgentSession({ logical, kind: 'claude', agentName: `heya-${n}`, cwd: f.home, tokenHash: hashAgentToken(`token-${n}`) }, now);
  const first = create('main', 1);
  f.store.setAgentTranscript(first.id, claude);
  f.store.writeAgentHandoff('main', first.id, '没做完：记忆检索。可查关键词：派单、脱敏', now + 5);
  f.store.setAgentSessionStatus(first.id, 'ended', now + 6);
  const second = create('main', 2);
  f.store.setAgentTranscript(second.id, codex);
  const channel = create('channel:9', 3);
  f.store.setAgentTranscript(channel.id, claude);
  return { ...f, secret, first, second, claude, codex };
}

test('history entries: messages, replies and shell commands; no tool results, sidechains, meta rows or system reminders', t => {
  const { claude, codex, secret } = sessions(t);
  assert.deepEqual(historyEntries(claude)!.map(e => [e.seq, e.role, e.text]), [
    [1, '消息', '派单前先检查说明有没有密钥'], [2, '回复', '好的，派单前会先跑 dispatch-scan。'], [3, '命令', 'node scripts/dispatch-scan.mjs --check'],
    [4, '回复', `提交号 2d70e57，令牌 ${secret}`],
  ], 'entries are raw; search and show redact what they print');
  assert.deepEqual(historyEntries(codex)!.map(e => [e.role, e.text]), [['消息', '脱敏规则改了吗'], ['命令', 'git log --oneline -3'], ['回复', '改了，redact 补了密钥类规则']]);
  assert.equal(historyEntries('relative.jsonl'), undefined);
  assert.equal(historyEntries(join(tmpdir(), 'missing-heya-history.jsonl')), undefined);
  const link = join(tmpdir(), `heya-history-link-${process.pid}.jsonl`);
  symlinkSync(claude, link);
  t.after(() => rmSync(link, { force: true }));
  assert.equal(historyEntries(link), undefined, 'symlinks are not followed');
});

test('history search: main sessions and handoffs, every-word hits first, bounded, redacted, scoped by --session', t => {
  const { store, secret, first, second } = sessions(t);
  const text = searchHistory(store, '派单 密钥', UTC);
  const lines = text.split('\n');
  assert.equal(lines[0], HISTORY_NOTICE);
  assert.match(lines[2], new RegExp(`^- 会话 #${first.id} · 第 1 条 · 2026-10-24 03:04 · 消息：派单前先检查说明有没有密钥`));
  assert.ok(lines.some(l => l.startsWith(`- 会话 #${first.id} · 交接摘要`)));
  assert.ok(!/SYSTEM-NOISE|TOOL-RESULT|SIDECHAIN|META/.test(text), text);
  assert.ok(!searchHistory(store, '令牌', UTC).includes(secret));
  assert.match(searchHistory(store, '2d70e57', UTC), /提交号 2d70e57/);
  // The codex session; the channel session's copy of the transcript is never searched.
  assert.match(searchHistory(store, '脱敏规则', UTC), new RegExp(`会话 #${second.id} · 第 1 条`));
  assert.ok(!searchHistory(store, '2d70e57', UTC).includes('#3'));
  const scoped = searchHistory(store, '脱敏', { ...UTC, session: second.id });
  assert.ok(scoped.includes(`#${second.id}`) && !scoped.includes(`#${first.id} `), scoped);
  assert.match(searchHistory(store, '台北', UTC), /没有命中/);
  assert.throws(() => searchHistory(store, '派单', { ...UTC, session: 99 }), /^Error: history: session not found$/);
  assert.equal(searchHistory(store, '派单', { ...UTC, limit: 1 }).split('\n').length, 3);
  // Most of the terms must hit: one bigram of a long query is not enough.
  assert.match(searchHistory(store, '派单 天气 预报 明天', UTC), /没有命中/);
});

test('history show: a page of entries with the next page, the handoff, bounded entries, redacted', t => {
  const { store, secret, first } = sessions(t);
  const page = showHistory(store, first.id, 2, { ...UTC, count: 2 });
  assert.match(page, /### 第 2 条 · 2026-10-24 03:04 · 回复\n好的，派单前会先跑 dispatch-scan。/);
  assert.match(page, /### 第 3 条 .* 命令\nnode scripts\/dispatch-scan.mjs --check/);
  assert.match(page, new RegExp(`下一页：heya history show ${first.id} 4$`));
  const last = showHistory(store, first.id, 4, UTC);
  assert.ok(!last.includes(secret));
  assert.match(last, /共 4 条，到头了/);
  assert.match(showHistory(store, first.id, 9, UTC), /从第 9 条起没有内容/);
  assert.match(showHistory(store, first.id, 1, { ...UTC, entryChars: 5 }), /派单前先检…/);
  assert.match(showHistory(store, first.id, '交接', UTC), /## 会话 #1 的交接摘要（2026-10-26 08:00）\n没做完：记忆检索/);
  assert.throws(() => showHistory(store, 99, 1, UTC), /^Error: history: session not found$/);
});

// the main session checks a long task turn's progress and recalls what a task settled.
test('history of a task: its prompt and latest entries, searched with --task, paged by session; the main search leaves it out', t => {
  const { store, home, secret } = sessions(t);
  const task = store.createAgentTask({ title: '跑测试', cwd: home, kind: 'claude', model: null, effort: null, outlet: 'channel:9' }, id => `任务 #${id}`, now);
  const empty = store.createAgentTask({ title: '还没开始', cwd: home, kind: 'claude', model: null, effort: null, outlet: 'channel:9' }, id => `任务 #${id}`, now);
  const first = join(home, 'task-1.jsonl'), second = join(home, 'task-2.jsonl');
  writeFileSync(first, [
    line({ type: 'user', message: { content: '把测试跑一遍，修掉失败的用例' } }, '2026-10-26T08:01:00Z'),
    line({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: 'npm test' } }] } }, '2026-10-26T08:02:00Z'),
    line({ type: 'assistant', message: { content: [{ type: 'text', text: '有 2 个用例失败：超时' }] } }, '2026-10-26T08:03:00Z'),
  ].join('\n') + '\n');
  writeFileSync(second, [
    line({ type: 'user', message: { content: '继续修超时' } }, '2026-10-26T10:00:00Z'),
    ...[1, 2, 3].map(n => line({ type: 'assistant', message: { content: [{ type: 'text', text: `第 ${n} 次重跑，还是超时，令牌 ${secret}` }] } }, `2026-10-26T10:0${n}:00Z`)),
  ].join('\n') + '\n');
  const create = (n: number, at: number) => store.createAgentSession({ logical: `task:${task.id}`, kind: 'claude', agentName: `heya-task-${n}`, cwd: home, tokenHash: hashAgentToken(`task-token-${n}`) }, at);
  const old = create(1, now + 60_000);
  store.setAgentTranscript(old.id, first);
  store.setAgentSessionStatus(old.id, 'ended', now + 3_600_000);
  const current = create(2, now + 7_200_000);
  store.setAgentTranscript(current.id, second);

  const text = taskHistory(store, task.id, UTC);
  assert.ok(text.startsWith(HISTORY_NOTICE));
  assert.ok(text.includes(`任务 #${task.id}「跑测试」：在做，开始于 2026-10-26 08:00，会话 #${old.id}（2026-10-26 08:01 起，2026-10-26 09:00 结束）、#${current.id}（2026-10-26 10:00 起）。`), text);
  assert.ok(text.includes(`## 任务说明（会话 #${old.id} 第 1 条）\n把测试跑一遍，修掉失败的用例`), text);
  assert.ok(text.includes(`## 会话 #${current.id} 最近 4 条（共 4 条）\n\n### 第 1 条 · 2026-10-26 10:00 · 消息\n继续修超时`), text);
  assert.ok(!text.includes(secret), 'redacted');
  assert.ok(!text.includes('往前翻'), 'all of it shown');
  const tail = taskHistory(store, task.id, { ...UTC, count: 2 });
  assert.match(tail, /最近 2 条（共 4 条）\n\n### 第 3 条/);
  assert.ok(tail.endsWith(`往前翻：heya history show ${current.id} 1；搜：heya history search --task ${task.id} <关键词>`), tail);
  assert.ok(taskHistory(store, empty.id, UTC).endsWith(`任务 #${empty.id}「还没开始」：在做，开始于 2026-10-26 08:00，还没有会话。`));
  assert.throws(() => taskHistory(store, 99, UTC), /^Error: history: task not found$/);

  // --task searches that task's sessions only; the main session's search leaves them out.
  const found = searchHistory(store, '超时', { ...UTC, task: task.id });
  assert.ok(found.includes(`- 任务 #${task.id} · 会话 #${old.id} · 第 3 条 · 2026-10-26 08:03 · 回复：有 2 个用例失败：超时`), found);
  assert.ok(found.includes(`- 任务 #${task.id} · 会话 #${current.id} · 第 2 条`), found);
  assert.ok(!found.includes(secret));
  assert.match(searchHistory(store, '超时', UTC), /没有命中/);
  assert.match(searchHistory(store, '派单', { ...UTC, task: task.id }), /没有命中/);
  assert.throws(() => searchHistory(store, '超时', { ...UTC, task: empty.id }), /^Error: history: task not found or never started$/);
  // show pages a task session like a main one; a channel's stays unreadable.
  assert.match(showHistory(store, old.id, 2, UTC), /### 第 2 条 · 2026-10-26 08:02 · 命令\nnpm test/);
  assert.throws(() => showHistory(store, store.historySessions('channel:9')[0].id, 1, UTC), /^Error: history: session not found$/);

  // The CLI: authenticated tasks can read ordinary task history.
  const owner = run(home, ['history', 'task', String(task.id)]);
  assert.equal(owner.code, 0, owner.err);
  assert.ok(owner.out.includes(`任务 #${task.id}「跑测试」`), owner.out);
  const search = run(home, ['history', 'search', '--task', String(task.id), '超时']);
  assert.equal(search.code, 0, search.err);
  assert.ok(search.out.includes(`- 任务 #${task.id} · 会话 #${old.id}`), search.out);
  store.createAgentSession({ logical: `task:${empty.id}`, kind: 'claude', agentName: 'other-task', cwd: home, tokenHash: hashAgentToken('other-task-token') }, now);
  for (const token of ['task-token-2', 'other-task-token']) {
    for (const args of [['task', String(task.id)], ['trace', String(task.id)], ['search', '--task', String(task.id), '超时'], ['show', String(current.id), '1']]) {
      const allowed = run(home, ['history', ...args], { HEYA_AGENT_TOKEN: token });
      assert.equal(allowed.code, 0, `${args.join(' ')}: ${allowed.err}`);
      assert.match(allowed.out, /超时|跑测试/);
    }
    for (const args of [['search', '派单'], ['show', '1', '1'], ['show', '1', '交接'], ['search', '--session', '1', '派单'], ['show', String(store.historySessions('channel:9')[0].id), '1'], ['search', '--task', '', '派单'], ['reflect'], ['review', 'search', '派单']]) {
      const denied = run(home, ['reflect', 'review'].includes(args[0]) ? args : ['history', ...args], { HEYA_AGENT_TOKEN: token });
      assert.equal(denied.code, 1, args.join(' '));
      assert.equal(denied.out, '');
    }
  }
  for (const token of ['token-3', 'unknown-token']) {
    assert.equal(run(home, ['history', 'task', String(task.id)], { HEYA_AGENT_TOKEN: token }).code, 1);
  }
  assert.throws(() => checkHistoryAccess(store, 'other-task-token'), /only the main session/);
  checkTaskHistoryAccess(store, 'other-task-token', { private: { private: true } }, 'private');
  assert.throws(() => checkTaskHistoryAccess(store, 'other-task-token', { free: { private: false } }, 'free'), /only the main session/);
});

test('history CLI: the owner and the main session only; unreadable transcripts are counted', t => {
  const { home, store, second } = sessions(t);
  const owner = run(home, ['history', 'search', '派单', '密钥']);
  assert.equal(owner.code, 0, owner.err);
  assert.ok(owner.out.startsWith(HISTORY_NOTICE));
  assert.equal(run(home, ['history', 'search', '派单'], { HEYA_AGENT_TOKEN: 'token-2' }).code, 0, 'main session');
  for (const token of ['token-3', 'unknown-token']) {
    const denied = run(home, ['history', 'search', '派单'], { HEYA_AGENT_TOKEN: token });
    assert.equal(denied.code, 1);
    assert.equal(denied.err.trim(), 'history: only the main session can read old sessions');
  }
  assert.throws(() => checkHistoryAccess(store, 'token-2', { free: { private: false } }, 'free'), /only the main session/);
  checkHistoryAccess(store, 'token-2', { main: { private: true } }, 'main');
  assert.match(run(home, ['history', 'search', '--session', String(second.id), '脱敏']).out, /脱敏规则改了吗/);
  assert.match(run(home, ['history', 'show', '1', '交接']).out, /可查关键词/);
  assert.match(run(home, ['history', 'show', '1', 'x']).err, /^history: expected a session id and an entry number/);
  assert.equal(run(home, ['history', 'show', '1']).code, 1, 'usage');
  rmSync(join(home, 'codex.jsonl'));
  assert.match(run(home, ['history', 'search', '派单']).out, /有 1 个旧会话的记录读不到/);
});

test('fallback handoff: recent messages and the last reply, verbatim and clipped; nothing when there is nothing', t => {
  const { claude, first } = sessions(t);
  const text = fallbackHandoff({ id: first.id, transcriptPath: claude }, [{ id: 4, title: '整理检索', status: 'idle' }], 'UTC')!;
  assert.match(text, /^【系统拼的，不是摘要】/);
  assert.match(text, /- 2026-10-24 03:04 派单前先检查说明有没有密钥/);
  assert.match(text, /最后一条回复（节选）：\n提交号 2d70e57/);
  assert.match(text, /- #4 整理检索（idle）/);
  assert.equal(fallbackHandoff({ id: 5, transcriptPath: null }, [], 'UTC'), undefined);
});

test('persona and handoff prompt: the recall policy, multi-word search, several phrasings and the keyword line', async () => {
  const { personaText } = await import('../src/agent/persona.ts');
  const { HANDOFF_PROMPT } = await import('../src/agent/rotation.ts');
  const persona = personaText('/repo');
  assert.match(persona, /## 旧会话原文与召回\n- 交接摘要、长期记忆和工作记录摘要都只是线索，不是原文。/);
  assert.match(persona, /\/repo\/bin\/heya history search \[--session <编号>\] <关键词>\.\.\./);
  assert.match(persona, /写 2～3 种用户可能的问法，用「；」隔开/);
  assert.match(HANDOFF_PROMPT, /\n5\. 最后单独一行写「可查关键词：」/);
});

// one task's whole run in one timeline, from what heya and the transcript keep.
test('trace of a task: what went in, the model, every tool call with its failure and approval, and the report, in time order', t => {
  const { store, home } = temp(t);
  const secret = 'fake-trace-secret-5521';
  rememberSecret(secret);
  const task = store.createAgentTask({ title: '查超时', cwd: home, kind: 'claude', model: null, effort: null, outlet: 'channel:9' }, id => `任务 #${id}`, now);
  const session = store.createAgentSession({ logical: `task:${task.id}`, kind: 'claude', agentName: 'heya-trace-1', cwd: home, tokenHash: hashAgentToken('trace-token') }, now + 1_000);
  const path = join(home, 'trace.jsonl');
  const tool = (id: string, name: string, input: object) => ({ type: 'tool_use', id, name, input });
  writeFileSync(path, [
    line({ type: 'assistant', effort: 'high', message: { model: 'claude-opus-5-5', content: [tool('toolu_a', 'Bash', { command: 'npm test' })] } }, '2026-10-26T08:01:00Z'),
    line({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_a', is_error: true, content: `TOOL-OUTPUT ${secret}` }] } }, '2026-10-26T08:01:30Z'),
    line({ type: 'system', subtype: 'model_refusal_fallback', originalModel: 'claude-opus-5-5', fallbackModel: 'claude-opus-4-8' }, '2026-10-26T08:02:00Z'),
    line({ type: 'assistant', effort: 'low', message: { model: 'claude-opus-4-8', content: [tool('toolu_b', 'Read', { file_path: '/repo/a.ts' }),
      tool('toolu_c', 'Agent', { subagent_type: 'Explore', description: '找超时的用例', prompt: 'long' }), tool('toolu_d', 'Bash', { command: `git push --token ${secret}` })] } }, '2026-10-26T08:03:00Z'),
    line({ type: 'assistant', isSidechain: true, message: { model: 'claude-haiku-5-5', content: [{ type: 'text', text: 'SIDECHAIN' }] } }, '2026-10-26T08:03:10Z'),
    line({ type: 'assistant', message: { model: 'claude-opus-4-8', content: [{ type: 'text', text: '超时修好了' }] } }, '2026-10-26T08:04:00Z'),
  ].join('\n') + '\n');
  store.setAgentTranscript(session.id, path);
  store.createApproval(`agent:${session.id}:sid:toolu_d`, 'Bash', { command: 'git push' }, 'channel:9', 60_000, Date.parse('2026-10-26T08:03:05Z'));
  store.reportAgentTask('turn-1', [`task:${task.id}:1`], task.id, `[heya 任务 #${task.id} 回报] 头\n${REPORT_BODIES[0]}超时修好了`, 'answered', Date.parse('2026-10-26T08:04:01Z'));

  const text = taskTrace(store, task.id, UTC);
  assert.ok(text.startsWith(HISTORY_NOTICE));
  const body = text.split('\n\n')[1].split('\n');
  assert.deepEqual(body.map(l => l.replace(/^\S+ \S+ /, '')), [
    '收到  heya（已答）：任务 #1',
    '会话  会话 #1 开始',
    '模型  会话 #1 用 claude-opus-5-5 · high',
    '工具  （失败）Bash：npm test',
    '模型  安全机制把会话 #1 从 claude-opus-5-5 换成了 claude-opus-4-8',
    '模型  会话 #1 用 claude-opus-4-8 · low',
    '工具  Read：/repo/a.ts',
    '工具  Agent：Explore：找超时的用例',
    '工具  Bash：git push --token ***（要审批：等批）',
    '回报  超时修好了',
  ], text);
  assert.match(body[3], /^2026-10-26 08:01:00 /);
  assert.ok(!text.includes(secret) && !text.includes('TOOL-OUTPUT') && !text.includes('SIDECHAIN'), text);
  assert.match(taskTrace(store, task.id, { ...UTC, count: 2 }), /共 10 步，列出最后 2 步（heya history trace 1 <步数> 看更多）/);
  assert.throws(() => taskTrace(store, 99, UTC), /^Error: history: task not found$/);
});

test('history CLI: a locked task  is the owner\'s alone; the main session gets neither its task, its trace, its search nor its sessions', t => {
  const { home, store, claude } = sessions(t);
  const task = store.createAgentTask({ title: '锁定', cwd: home, kind: 'claude', model: null, effort: null, outlet: 'app', lock: { makers: ['deepseek'] } }, () => 'p', now);
  const session = store.createAgentSession({ logical: `task:${task.id}`, kind: 'claude', agentName: 'heya-9', cwd: home, tokenHash: hashAgentToken('token-9') }, now);
  store.setAgentTranscript(session.id, claude);
  for (const args of [['task', String(task.id)], ['trace', String(task.id)], ['search', '--task', String(task.id), '派单'], ['show', String(session.id), '1'], ['show', String(session.id), '交接']]) {
    const denied = run(home, ['history', ...args], { HEYA_AGENT_TOKEN: 'token-2' });
    assert.equal(denied.code, 1, args.join(' '));
    assert.equal(denied.err.trim(), 'history: a locked task is the owner\'s alone');
    const taskDenied = run(home, ['history', ...args], { HEYA_AGENT_TOKEN: 'token-9' });
    assert.equal(taskDenied.code, 1);
    assert.equal(taskDenied.err.trim(), "history: a locked task is the owner's alone");
    assert.equal(run(home, ['history', ...args]).code, 0, `the owner: ${args.join(' ')}`);
  }
});
