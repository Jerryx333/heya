import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dispatchRefusal, refusalReason } from '../src/agent/dispatch-refusal.ts';
test('只有确认未执行的白名单准备错误可限定修正一次', () => {
  for (const code of ['dispatch-shape', 'dispatch-spec']) {
    const response = dispatchRefusal({ decision: 'deny', result: code, reason: '没有执行' });
    assert.equal(response.executed, false);
    assert.equal((response.repair as { maxRetries: number }).maxRetries, 1);
    assert.match(refusalReason(response, '未知'), /完整重检一次/);
    assert.match(refusalReason(response, '未知'), new RegExp(code));
    assert.doesNotMatch(refusalReason(response, '未知'), /不许重试|不授予重试|立即停止/);
  }
  for (const code of ['dispatch-secret', 'dispatch-unreadable', 'dispatch-admission', 'locked', 'rejected', 'disconnected']) {
    const response = dispatchRefusal({ decision: 'deny', result: code, reason: '拒绝' });
    assert.equal(response.repair, undefined);
    assert.doesNotMatch(refusalReason(response, '未知'), /允许/);
    assert.doesNotMatch(refusalReason(response, '未知'), /不许重试|不授予重试/);
  }
  assert.equal(refusalReason(undefined, '未知'), '未知');
});

test('附件修复只允许替换内容未改的附件路径且完整重检一次', () => {
  const response = dispatchRefusal({ decision: 'deny', result: 'dispatch-shape',
    repair: { scope: 'exported-attachment-path-only', maxRetries: 1 } });
  assert.equal(response.executed, false);
  assert.deepEqual(response.repair, { scope: 'exported-attachment-path-only', maxRetries: 1 });
  const reason = refusalReason(response, '未执行');
  assert.match(reason, /仅将内容未改的附件路径/);
  assert.match(reason, /座位、目录、说明、其他附件与选项不变/);
  assert.match(reason, /完整重检一次/);
  assert.doesNotMatch(reason, /已核验/);
});
