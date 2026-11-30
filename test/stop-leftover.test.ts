import { test } from 'node:test';
import assert from 'node:assert/strict';
import { asksPlanLeft, leftoverReason, planLeftReason } from '../src/agent/stop-leftover.ts';

const done = '做完了。\n\n念：快捷键做好了，不用管。\n\n收工';
const grep = { id: 'bqrjruzzu', type: 'shell', status: 'running', description: '查看应用目录和快捷键相关文档', command: "grep -r x ~/code" };

test('a 收工 report over a command still running goes back once, naming it', () => {
  const reason = leftoverReason({ last_assistant_message: done, background_tasks: [grep] });
  assert.match(reason ?? '', /bqrjruzzu（查看应用目录和快捷键相关文档）/);
  assert.match(reason ?? '', /TaskStop/);
  // The Stop after it always goes on.
  assert.equal(leftoverReason({ stop_hook_active: true, last_assistant_message: done, background_tasks: [grep] }), undefined);
});

test('nothing goes back without 收工, without a running command, or for what holds nothing open', () => {
  assert.equal(leftoverReason({ last_assistant_message: '还在跑测试，好了再说。', background_tasks: [grep] }), undefined);
  assert.equal(leftoverReason({ last_assistant_message: '```\n收工\n```', background_tasks: [grep] }), undefined);
  assert.equal(leftoverReason({ last_assistant_message: done, background_tasks: [] }), undefined);
  assert.equal(leftoverReason({ last_assistant_message: done }), undefined);
  assert.equal(leftoverReason({ last_assistant_message: done, background_tasks: [{ ...grep, status: 'completed' }] }), undefined);
  assert.equal(leftoverReason({ last_assistant_message: done, background_tasks: [{ ...grep, type: 'unexpected' }] }), undefined);
  assert.equal(leftoverReason({ last_assistant_message: done, background_tasks: [{ id: 'a1', type: 'subagent', status: 'running', description: 'review' }] }), undefined);
  assert.equal(leftoverReason({ last_assistant_message: done, background_tasks: [{ id: 'w1', type: 'shell', status: 'running', description: 'live updates for artifact https://example.com/a' }] }), undefined);
});

test('a payload of the wrong shape is no reason', () => {
  for (const payload of [null, 'x', 1, [], {}, { last_assistant_message: 5 }, { last_assistant_message: done, background_tasks: 'x' }, { last_assistant_message: done, background_tasks: [null, 3] }])
    assert.equal(leftoverReason(payload), undefined);
});

test('plan left : only a 收工 Stop not sent back asks; the reason names the steps and how to tick them', () => {
  assert.equal(asksPlanLeft({ last_assistant_message: done }), true);
  assert.equal(asksPlanLeft({ last_assistant_message: done, stop_hook_active: true }), false);
  assert.equal(asksPlanLeft({ last_assistant_message: '还在做。' }), false);
  assert.equal(asksPlanLeft({ last_assistant_message: done, agent_id: 'a1' }), false);
  for (const payload of [null, 'x', [], {}, { last_assistant_message: 5 }]) assert.equal(asksPlanLeft(payload), false);
  assert.match(planLeftReason([1, 3]) ?? '', /第 1、3 步没打勾.*--done 1,3/);
  for (const left of [undefined, [], 'x', [0], [1.5], ['1'], [100]]) assert.equal(planLeftReason(left), undefined);
});
