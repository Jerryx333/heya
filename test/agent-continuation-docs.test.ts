import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('review S5: StopFailure documents the continuation exception and app links to its owner', () => {
  const agent = readFileSync(new URL('../docs/design/agent.md', import.meta.url), 'utf8');
  const rule = agent.split('\n').find(line => line.includes('收到 StopFailure（归属规则同 Stop）'))!;
  assert.match(rule, /server_error 自动续接/);
  const app = readFileSync(new URL('../docs/design/app.md', import.meta.url), 'utf8').split('## Claude 网络断线自动续接')[1]!;
  assert.match(app, /agent\.md/);
  assert.doesNotMatch(app, /agent_continue_members/);
});
