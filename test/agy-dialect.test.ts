import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import { translate, type AgyRaw, type AgyTurnState } from '../src/agent/runners/agy-dialect.ts';

const conversationId = '760fae0f-f1ce-48af-ba51-005bfb851012';
const common = { conversationId, cwd: '/w', modelName: 'gemini-3.8-flash-low', lastUserInput: 'First run the shell command: echo probe-ok . Then reply with exactly: DONE [heya-delivery:v1:test123]' };

test('one invocation becomes one Heya prompt, even with multiple tool steps', () => {
  let state: AgyTurnState | null = null;
  const step = (hookEventName: string, fields: Partial<AgyRaw> = {}) => {
    const result = translate({ ...common, hookEventName, ...fields }, state, 1);
    state = result.nextState;
    return result.events;
  };
  assert.equal(step('SessionStart')[0].payload.source, 'startup');
  assert.equal(step('PreInvocation', { invocationNum: 0, initialNumSteps: 1 })[0].payload.prompt_id, conversationId + ':1');
  assert.deepEqual(step('PreToolUse', { stepIdx: 2, toolCall: { name: 'run_command', id: 'call_9985073455057867264', args: { CommandLine: 'echo probe-ok', WaitMsBeforeAsync: 5000, toolSummary: 'Echo probe test' } } })[0].payload.tool_input, { command: 'echo probe-ok' });
  assert.deepEqual(step('PostToolUse'), []);
  assert.deepEqual(step('PostInvocation', { invocationNum: 0 }), []);
  assert.deepEqual(step('PreInvocation', { invocationNum: 1 }), []);
  assert.deepEqual(step('PostInvocation', { invocationNum: 1 }), []);
  assert.equal(step('Stop', { terminationReason: 'NO_TOOL_CALL' })[0].event, 'Stop');
  assert.equal(state, null);
  assert.equal(step('Stop', { terminationReason: 'ERROR', error: 'Quota exhausted' })[0].event, 'StopFailure');
  assert.equal(step('Stop', { terminationReason: 'USER_CANCELED' })[0].payload.is_interrupt, true);
});

test('tool mappings retain parameters and distinguish unregistered tools', () => {
  for (const [name, args, tool, input] of [
    ['read_file', { Path: '/w' }, 'Read', { file_path: '/w' }],
    ['write_file', { Path: '/w', Content: 'hi' }, 'Write', { file_path: '/w', content: 'hi' }],
    ['edit_file', { Path: '/w', Target: 'x', Replacement: 'y' }, 'Edit', { file_path: '/w', old_string: 'x', new_string: 'y' }],
    ['search_web', { term: 'hello' }, 'WebSearch', { query: 'hello' }],
    ['search_web', { Summary: 'x', query: 'hello' }, 'WebSearch', { query: 'hello' }],
    ['browser_click', { x: 2 }, 'agy:browser_click', { x: 2 }],
  ] as const) {
    const [event] = translate({ ...common, hookEventName: 'PreToolUse', toolCall: { name, args } }, null, 1).events;
    assert.equal(event.payload.tool_name, tool);
    assert.deepEqual(event.payload.tool_input, input);
  }
});

test('unmanaged agy returns an empty decision without reading stdin', () => {
  assert.equal(execFileSync('./bin/heya-hook', ['agy', 'PreToolUse'], { env: {}, input: 'bad', encoding: 'utf8' }).trim(), '{}');
});

test('managed agy denies questions and malformed tool payloads in its own dialect', async t => {
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const home = mkdtempSync(join(tmpdir(), 'agy-managed-hook-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const run = (payload: unknown) => JSON.parse(execFileSync('./bin/heya-hook', ['agy', 'PreToolUse'], {
    env: { HOME: home, HEYA_HOME: home, HEYA_NODE: process.execPath, HEYA_HOOK_BIN: './bin/heya-hook', HEYA_AGENT_TOKEN: 'fixture', HEYA_HOOK_TTL: '1',
      NODE_COMPILE_CACHE: join(home, 'cache') },
    input: JSON.stringify(payload), encoding: 'utf8',
  }));
  for (const name of ['ask_question', 'ask_permission']) assert.deepEqual(run({ ...common, hookEventName: 'PreToolUse', toolCall: { name, args: {} } }),
    { decision: 'deny', reason: '用文字写清问题和选项后结束这一轮' });
  assert.equal(run({ ...common, hookEventName: 'PreToolUse' }).decision, 'deny');
});
