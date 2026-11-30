import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { agyActualModel, agyContextTokens, agyOutcome, agyUsage } from '../src/agent/runners/agy-transcript.ts';

test('transcript distinguishes a tool-only round from a final planner response', t => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-transcript-')), path = join(dir, 'transcript_full.jsonl');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const promptId = '760fae0f-f1ce-48af-ba51-005bfb851012:1';
  const steps = [
    { step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE', content: '<USER_REQUEST>\nFirst run ... [heya-delivery:v1:test123]\n</USER_REQUEST>' },
    { step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', model: 'gemini-3.8-flash-low', input_tokens: 24696, cache_read_tokens: 0, output_tokens: 148, tool_calls: [{ name: 'run_command', args: { CommandLine: 'echo probe-ok' } }] },
    { step_index: 2, source: 'MODEL', type: 'GENERIC', status: 'DONE', content: 'Command exited with code 0.\n\nCommand output:\nprobe-ok\r\n' },
    { step_index: 3, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', model: 'gemini-3.8-flash-low', input_tokens: 2287, cache_read_tokens: 22646, output_tokens: 40, content: 'DONE [heya-delivery:v1:test123]' },
  ];
  const write = (n: number) => writeFileSync(path, steps.slice(0, n).map(step => JSON.stringify(step)).join('\n') + '\n');
  write(3);
  assert.deepEqual(agyOutcome(path, promptId), { kind: 'aborted', promptId });
  write(4);
  assert.deepEqual(agyOutcome(path, promptId), { kind: 'done', promptId, text: 'DONE [heya-delivery:v1:test123]' });
  assert.equal(agyContextTokens(path), 24933);
  assert.equal(agyUsage(path).output, 188);
  assert.equal(agyActualModel(path)?.model, 'gemini-3.8-flash-low');
});
