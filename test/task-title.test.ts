import { test } from 'node:test';
import assert from 'node:assert/strict';
import { askTitle, cleanTitle, taskNamer, TITLE_INPUT_CHARS, TITLE_MAX } from '../src/agent/task-title.ts';
import type { ReviewModel } from '../src/core/review.ts';
import { rememberSecret } from '../src/security/redact.ts';

test('cleanTitle keeps the first line without a label, wrapping quotes or a closing stop, and cuts a long one', () => {
  const cases: Array<[string, string | undefined]> = [
    ['把登录页报错改成中文', '把登录页报错改成中文'],
    ['\n  标题：「Heya 任务分组」。\n下面是解释', 'Heya 任务分组'],
    ['任务：整理周报', '整理周报'],
    ['Title: "Fix login errors".', 'Fix login errors'],
    ['**修复 iOS 崩溃**', '修复 iOS 崩溃'],
    ['<task>\n整理  周报\n</task>', '整理 周报'],
    ['"A" 和 "B" 对比', '"A" 和 "B" 对比'],
    ['为什么登录失败？', '为什么登录失败'],
    ['升级 Node 到 26.1', '升级 Node 到 26.1'],
    ['长'.repeat(TITLE_MAX), '长'.repeat(TITLE_MAX)],
    ['长'.repeat(TITLE_MAX + 1), `${'长'.repeat(TITLE_MAX)}…`],
    ['', undefined], ['  \n ', undefined], ['「」', undefined], ['。', undefined], ['标题：', undefined],
  ];
  for (const [answer, title] of cases) assert.equal(cleanTitle(answer), title, JSON.stringify(answer));
});

test('askTitle sends only the redacted start of what to do and gives up on a failure, an empty answer or the timeout', async () => {
  const seen: string[] = [];
  const model: ReviewModel = async (_system, user) => { seen.push(user()); return '修好登录'; };
  const secret = `sk-${'a'.repeat(40)}`;
  assert.equal(await askTitle(model, `用 ${secret} 修好登录\n${'细'.repeat(TITLE_INPUT_CHARS)}`), '修好登录');
  assert.equal(seen.length, 1);
  assert.equal(seen[0]!.includes(secret), false);
  assert.ok(Array.from(seen[0]!).length <= TITLE_INPUT_CHARS + '<task>\n\n</task>'.length);
  // A known secret across the cut is masked whole before the cut, so no part of it goes.
  const known = 'Zq81vLm0Tr4sXy7Wb2Kc';
  rememberSecret(known);
  assert.equal(await askTitle(model, `${'细'.repeat(TITLE_INPUT_CHARS - 10)}${known} 之后`), '修好登录');
  assert.equal(seen.at(-1)!.includes(known.slice(0, 6)), false);
  assert.equal(await askTitle(model, '  \n '), undefined);
  assert.equal(seen.length, 2);
  assert.equal(await askTitle(async () => { throw new Error('down'); }, '做事'), undefined);
  assert.equal(await askTitle(async () => ' \n', '做事'), undefined);
  assert.equal((await askTitle(async () => `修 ${secret}`, '做事'))?.includes('aaaa'), false);
  let aborted = false;
  const slow: ReviewModel = (_system, _user, signal) => new Promise((_resolve, reject) =>
    signal.addEventListener('abort', () => { aborted = true; reject(new Error('aborted')); }));
  assert.equal(await askTitle(slow, '做事', 5), undefined);
  assert.equal(aborted, true);
});

test('taskNamer names a task once, tries once more after a miss, never over a title it has, and logs no words', async () => {
  const named: Array<[number, string]> = [], logs: string[] = [];
  const store = { nameAgentTask: (id: number, title: string) => {
    if (id === 6) throw new Error('closed');
    named.push([id, title]); return id !== 9;
  } };
  const options = { retryMs: 1, now: () => 5_000 }, log = (line: string) => { logs.push(line); };
  let calls = 0;
  await taskNamer(async () => { if (++calls === 1) throw new Error('down'); return '整理周报'; }, store, log, options)(7, '帮我整理这周的周报');
  assert.equal(calls, 2);
  await taskNamer(async () => '另一个', store, log, options)(9, '已经起过名的');
  let tries = 0;
  await taskNamer(async () => { tries++; return '。'; }, store, log, options)(8, '做事');
  assert.equal(tries, 2);
  await taskNamer(async () => '起不了', store, log, options)(6, '库关了');
  assert.deepEqual(named, [[7, '整理周报'], [9, '另一个']]);
  assert.deepEqual(logs, ['task title #7 named 0ms', 'task title #9 kept 0ms', 'task title #8 missed 0ms', 'task title #6 failed']);
});

test('a stop drops the question in flight: no retry, nothing written or logged, and no new question', async () => {
  const stop = new AbortController(), logs: string[] = [], named: number[] = [];
  let calls = 0, sawAbort = false;
  const model: ReviewModel = (_system, _user, signal) => { calls++; return new Promise((_resolve, reject) =>
    signal.addEventListener('abort', () => { sawAbort = true; reject(new Error('aborted')); })); };
  const store = { nameAgentTask: (id: number) => { named.push(id); return true; } };
  const naming = taskNamer(model, store, line => { logs.push(line); }, { retryMs: 1, timeoutMs: 60_000, stop: stop.signal })(3, '做事');
  stop.abort();
  await naming;
  assert.deepEqual({ calls, sawAbort, named, logs }, { calls: 1, sawAbort: true, named: [], logs: [] });
  assert.equal(await askTitle(async () => { calls++; return '不会问'; }, '做事', 1000, stop.signal), undefined);
  assert.equal(calls, 1);
});
