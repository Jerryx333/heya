import { test } from 'node:test';
import assert from 'node:assert/strict';
import { claudeParser, codexParser, chatgptParse, localDate, toMillis } from '../src/review/parse.ts';
const days = new Set(['2026-10-20', '2026-10-21']);
const ctx = { file: 'projects/p/uuid.jsonl', timezone: 'Asia/Shanghai', days };
const before = '2026-10-20T15:59:00Z', after = '2026-10-20T16:00:00Z';
const user = (content: unknown, extra = {}) => ({ type: 'user', timestamp: before, origin: { kind: 'human' }, cwd: '/Users/u/x', gitBranch: 'main', message: { content }, ...extra });
const assistant = (content: unknown, extra = {}) => ({ type: 'assistant', timestamp: after, message: { content }, ...extra });
const feed = (p: ReturnType<typeof claudeParser>, lines: unknown[]) => { for (const line of lines) p.push(JSON.stringify(line)); return p.end(); };
test('date conversion, carry date, leading undated, partial line, midnight turn', () => {
  assert.equal(localDate(Date.parse(before), ctx.timezone), '2026-10-20');
  assert.equal(localDate(Date.parse(after), ctx.timezone), '2026-10-21');
  assert.equal(toMillis(1792500000), 1792500000000);
  assert.equal(toMillis(1792500000000), 1792500000000);
  for (const value of [null, {}, Infinity, 'invalid']) assert.equal(toMillis(value), undefined);
  const p = claudeParser({ ...ctx, days: new Set(['2026-10-20']) });
  p.push('{"unfinished":');
  const r = feed(p, [{ type: 'header' }, user('ask'), assistant([{ type: 'text', text: 'next day' }]), { type: 'extra' }]);
  assert.equal(r.archive.get('2026-10-20')!.length, 2);
  assert.equal(r.archive.has('2026-10-21'), false);
  assert.equal(r.sessions.get('2026-10-20')!.turns[0].reply, 'next day');
  assert.equal(r.sessions.has('2026-10-21'), false);
  const leading = feed(claudeParser(ctx), [user('leading', { timestamp: undefined }), assistant([{ type: 'text', text: 'reply' }])]);
  assert.equal(leading.sessions.get('2026-10-21')!.turns[0].reply, 'reply');
  const carried = feed(claudeParser(ctx), [user('ask'), { type: 'extra' }]);
  assert.equal(carried.archive.get('2026-10-20')!.length, 2);
});
test('Claude owner and skip rules, archive-only task and subagent files', () => {
  const skipped = [
    user('robot', { origin: { kind: 'agent' } }),
    user('sdk', { origin: {}, promptSource: 'sdk', entrypoint: 'sdk-ts', cwd: '/Users/u/.chrome-use/agent-panel/x' }),
    user('meta', { isMeta: true }), user([{ type: 'tool_result', content: 'tool' }]),
    ...['<task-notification>x','<local-command-stdout>x','<local-command-caveat>x','[定时任务 x','[heya 交接]x','[heya 任务 #1]x','[heya 定时 #1]x','<system-reminder>x</system-reminder>'].map(s => user(s)),
  ];
  const r = feed(claudeParser(ctx), skipped);
  assert.equal(r.sessions.size, 0); assert.equal(r.archive.get('2026-10-20')!.length, skipped.length);
  for (const file of ['projects/p/id/subagents/agent-1.jsonl', 'projects/p/id/deep.jsonl']) assert.equal(feed(claudeParser({ ...ctx, file }), [user('ask')]).sessions.size, 0);
  const panel = feed(claudeParser(ctx), [user('panel', { origin: {}, promptSource: 'sdk', entrypoint: 'other', cwd: '/Users/u/.chrome-use/agent-panel/x' })]);
  assert.equal(panel.sessions.get('2026-10-20')!.turns[0].prompt, 'panel');
  for (const cwd of ['/Users/u/.heya/agent/home', '/custom/agent']) assert.equal(feed(claudeParser({ ...ctx, agentHome: '/custom/agent' }), [user('ask', { cwd })]).sessions.get('2026-10-20')!.tool, 'heya');
});
test('Claude text transformations, reply, commands, interruption and errors', () => {
  const long = 'git commit ' + 'x'.repeat(200);
  const r = feed(claudeParser(ctx), [user([{ type: 'text', text: '<system-reminder>hide</system-reminder>ask <pasted_content x="a">😀ab</pasted_content>' }, { type: 'image' }]),
    assistant([{ type: 'text', text: 'first' }, { type: 'text', text: 'second' }, ...[long, long, 'npm test\necho other', 'echo ignored'].map(command => ({ type: 'tool_use', name: 'Bash', input: { command } }))]),
    user('[Request interrupted by user]'), assistant([{ type: 'text', text: 'last' }], { isApiErrorMessage: true }),
    user('<command-name>/compact</command-name>details')]);
  const [t, slash] = r.sessions.get('2026-10-20')!.turns;
  assert.equal(t.prompt, 'ask [粘贴内容 3 字]\n[附图]');
  assert.equal(t.reply, 'last'); assert.equal(t.failed, true);
  assert.deepEqual(t.commands, [long.slice(0, 160), 'npm test']); assert.equal(slash.prompt, '[命令 /compact]');
});
const meta = (source: unknown = 'cli') => ({ timestamp: before, type: 'session_meta', payload: { source, cwd: '/Users/u/code', git: { branch: 'feature' } } });
const response = (payload: unknown, timestamp = before) => ({ timestamp, type: 'response_item', payload });
const question = (s: string) => response({ type: 'message', role: 'user', content: [{ type: 'input_text', text: s }] });
test('Codex sources, injection, duplicated daily meta, replies and commands', () => {
  for (const source of ['exec', { subagent: 'x' }]) {
    const r = feed(codexParser(ctx), [meta(source), question('ask')]); assert.equal(r.sessions.size, 0); assert.ok(r.archive.size);
  }
  const rows = [meta('vscode'), ...['<environment_context>x','# AGENTS.md x','<user_instructions>x','<permissions x','[heya 任务 #2]x','[heya 定时 #2]x'].map(question), question('ask'),
    response({ type: 'function_call', arguments: '{broken' }),
    ...['git push', ['bash','-lc','git push'], 'npm run typecheck'].map(command => response({ type: 'function_call', arguments: JSON.stringify({ command }) })),
    response({ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'fallback' }] }),
    { timestamp: after, type: 'event_msg', payload: { type: 'task_complete', last_agent_message: 'final' } },
    response({ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'late fallback' }] }, after),
    { timestamp: after, type: 'event_msg', payload: { type: 'turn_aborted' } }];
  const r = feed(codexParser(ctx), rows);
  for (const lines of r.archive.values()) assert.equal(JSON.parse(lines[0]).o.type, 'session_meta');
  assert.equal(r.archive.size, 2);
  const s = r.sessions.get('2026-10-20')!, t = s.turns[0];
  assert.equal(s.branch, 'feature'); assert.equal(t.reply, 'final'); assert.equal(t.failed, true); assert.equal(s.turns.length, 1); assert.equal(t.commands.length, 3);
  const fallback = feed(codexParser(ctx), [meta(), question('ask'), response({ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'fallback' }] })]);
  assert.equal(fallback.sessions.get('2026-10-20')!.turns[0].reply, 'fallback');
});
test('ChatGPT timestamps, end_turn preference, missing reply and heya skips', () => {
  const r = chatgptParse({ id: 'fake-id', title: 'Title', messages: [
    { role: 'user', text: 'first', created: Date.parse(before) / 1000 },
    { role: 'assistant', text: 'fallback', created: before },
    { role: 'assistant', text: 'chosen', end_turn: true, created: after },
    { role: 'assistant', text: 'ignored', created: after },
    { role: 'user', text: '[heya 交接]skip', created: after },
    { role: 'assistant', text: 'skip reply', created: after },
    { role: 'user', text: 'no reply', created: after },
  ] }, ctx);
  assert.equal(r.sessions.get('2026-10-20')!.turns[0].reply, 'chosen');
  assert.equal(r.sessions.get('2026-10-21')!.turns[0].reply, '');
  assert.equal(r.sessions.get('2026-10-21')!.tool, 'ChatGPT');
  assert.equal(JSON.parse(r.archive.get('2026-10-20')![0]).c, 'fake-id');
});
test('Codex code mode literals, legacy cmd and matching command line', () => {
  const p = codexParser(ctx);
  const r = feed(p, [meta(), question('ask'),
    response({ type: 'custom_tool_call', name: 'exec', input: 'await tools.exec_command({cmd:"cd /x && make\\ngit push origin main"}); await tools.exec_command({cmd:\'npm test\'}); await tools.exec_command({cmd:`gh pr view`}); await tools.exec_command({cmd:"npm test"});' }),
    response({ type: 'custom_tool_call', name: 'exec', input: 'git commit -m fallback' }),
    response({ type: 'function_call', name: 'exec_command', arguments: JSON.stringify({ cmd: 'echo preparing\ngit tag v1' }) }),
    response({ type: 'custom_tool_call', name: 'other', input: 'git reset' }),
  ]);
  assert.deepEqual(r.sessions.get('2026-10-20')!.turns[0].commands, ['git push origin main', 'npm test', 'gh pr view', 'git commit -m fallback', 'git tag v1']);
});
test('stream archive callback keeps daily Codex metadata and redaction', () => {
  const rows = new Map<string, string[]>();
  const r = feed(codexParser({ ...ctx, archiveLine: (day, line) => rows.set(day, [...rows.get(day) ?? [], line]) }), [meta(), question('sk-fakeStreamingSecret123'), response({ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'answer' }] }, after)]);
  assert.ok([...r.archive.values()].every(a => a.length === 0));
  assert.equal(rows.size, 2);
  for (const lines of rows.values()) { assert.equal(JSON.parse(lines[0]).o.type, 'session_meta'); assert.ok(!lines.join('').includes('sk-fakeStreamingSecret123')); }
});

test('system temporary directories are archive only for both tools, including exact roots', () => {
  for (const root of ['/tmp', '/private/tmp', '/var/folders', '/private/var/folders']) {
    for (const cwd of [root, `${root}/heya-accept.x/agent/home`]) {
      const c = feed(claudeParser(ctx), [user('test prompt', { cwd }), assistant('reply')]);
      const x = feed(codexParser(ctx), [
        { type: 'session_meta', timestamp: before, payload: { source: 'cli', cwd } },
        { type: 'response_item', timestamp: before, payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'test prompt' }] } },
      ]);
      for (const result of [c, x]) { assert.equal(result.sessions.size, 0); assert.ok(result.archive.size > 0); }
    }
  }
  for (const cwd of ['/Users/u/repo', '/tmp-repo']) {
    assert.equal(feed(claudeParser(ctx), [user('ask', { cwd })]).sessions.size, 1);
    assert.equal(feed(codexParser(ctx), [
      { type: 'session_meta', timestamp: before, payload: { source: 'cli', cwd } },
      { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'ask' }] } },
    ]).sessions.size, 1);
  }
});
