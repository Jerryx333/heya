import test from 'node:test';
import assert from 'node:assert/strict';
import { taskErrorText, taskStuck } from '../src/channels/app/tasks.ts';
import { taskReportText } from '../src/agent/tasks.ts';
import { sayIn, setLang } from '../src/l10n/index.ts';

// a friend on the free source saw「模型接口出错」three times and never why.
const notice = (detail: string) => taskReportText({ id: 2, title: '你好' } as never, 'error',
  `heya 这一轮因为 API 出错中断（invalid_request），结果未知，没有自动重试；需要的话请重发。${detail ? `\n${detail}` : ''}`);

for (const language of ['zh-Hans', 'en'] as const) test(`review S4: exhausted and cancelled continuations have known task errors (${language})`, () => {
  setLang(language);
  try {
    const s = sayIn(language), failed = s.taskContinueFailed('server_error');
    assert.equal(taskErrorText(2, `${failed}\nAPI Error: 500 service unavailable`), `${s.taskErrorKnown(failed.replace(/[。.]$/, ''))}\n\n${s.taskErrorApiSaid('service unavailable')}`);
  } finally { setLang('zh-Hans'); }
});
for (const language of ['zh-Hans', 'en'] as const) test(`review S4: cancelled continuation is a known stuck reason (${language})`, () => {
  setLang(language);
  try { assert.equal(taskStuck(2, sayIn(language).taskContinueCancelled), sayIn(language).taskContinueCancelled); }
  finally { setLang('zh-Hans'); }
});
test('review S3/S4: two continuations do not change a later error into server_error', () => {
  setLang('en');
  try {
    assert.match(taskErrorText(2, `${sayIn('en').taskContinueInterrupted('invalid_request', 2)}\nAPI Error: 400 bad input`), /the request was refused/);
  } finally { setLang('zh-Hans'); }
});

test('an API error on the task page carries what the model service said', () => {
  const limited = '小浣熊的免费额度暂时被限了（一般半小时左右恢复），过一会儿再让任务接着做。没有换用别的模型，也没有花钱。';
  assert.equal(taskErrorText(2, notice(`API Error: 400 ${limited}`)), `这一轮没做完：模型接口出错，发一句话重试。\n\n模型那边说：${limited}`);
  assert.equal(taskErrorText(2, notice(`API Error: 400 {"type":"error","error":{"type":"invalid_request_error","message":"${limited}"}}`)),
    `这一轮没做完：模型接口出错，发一句话重试。\n\n模型那边说：${limited}`, 'a JSON error body gives its message');
  assert.equal(taskErrorText(2, notice('API Error: Connection lost mid-response.')), '这一轮没做完：模型接口出错，发一句话重试。\n\n模型那边说：Connection lost mid-response.');
  assert.equal(taskErrorText(2, notice('')), '这一轮没做完：模型接口出错，发一句话重试。', 'nothing said, nothing added');
  assert.equal(Array.from(taskErrorText(2, notice(`API Error: 500 ${'长'.repeat(900)}`))).length < 340, true, 'a long one is cut');
  assert.equal(taskStuck(2, notice(`API Error: 400 ${limited}`)), '模型接口出错，发一句话重试', 'the list keeps its one line');
  assert.equal(taskErrorText(2, notice('Login expired · Please run /login').replace('invalid_request', 'authentication_failed')),
    '这一轮没做完：Claude 这次请求被拒了（认证出错），多半是一时的，发一句话重试；连着几次都这样才是真掉登录。', 'other known reasons stay as they were');
});

test('v3: continuation errors have one sentence terminator and correct singular', () => {
  for (const language of ['zh-Hans', 'en'] as const) {
    setLang(language);
    try {
      const s = sayIn(language);
      for (const text of [s.taskContinueCancelled, s.taskContinueFailed('server_error'), s.taskContinueInterrupted('invalid_request', 1)]) {
        assert.doesNotMatch(taskErrorText(2, text), /。。|\.\.|1 automatic continuations/);
      }
      if (language === 'en') assert.match(taskErrorText(2, s.taskContinueInterrupted('invalid_request', 1)), /after 1 automatic continuation\./);
    } finally { setLang('zh-Hans'); }
  }
});

test(': a continuation notice reads the same in its old code and its new words', () => {
  const old = 'heya 这一轮因为 API 出错中断（rate_limit），已自动接过 1 次，结果未知；需要的话请重发。';
  const now = sayIn('zh-Hans').taskContinueInterrupted('rate_limit', 1);
  assert.match(now, /^Heya 这一轮因为 API 出错中断（请求太多，被限流了）/);
  assert.equal(taskErrorText(2, old), taskErrorText(2, now));
  assert.doesNotMatch(taskErrorText(2, old), /rate_limit|heya/);
});

test(': an uncertain delivery reads the same written by heya before and by Heya now', () => {
  for (const who of ['heya', 'Heya']) {
    assert.equal(taskErrorText(1, `这几条消息不确定 ${who} 收到没有，没有自动重发；需要的话请重发：继续`).includes('继续'), true, who);
    assert.equal(taskStuck(1, `这几条消息不确定 ${who} 收到没有，没有自动重发；需要的话请重发：继续`), '会话断了，最后的话可能没送到，发「继续」接着做', who);
  }
});
