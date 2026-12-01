import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mainParagraphs } from '../src/agent/main-paragraphs.ts';
import { scheduleInstant, scheduleList, scheduleMessage } from '../src/agent/schedules.ts';
import { taskRules } from '../src/agent/task-rules.ts';
import { decidedMessage } from '../src/store/approvals.ts';

const timezone = 'Asia/Shanghai';
const now = Date.parse('2026-11-28T22:00Z');
const add = { title: '复查', rule: { at: '2026-11-29 07:10' }, prompt: '复查结果' };
const cause = { ownerWords: '明早复查一下', source: '系统消息' };

test('#1466 上海 07:10 对应 #158 实际触发的雅加达 06:10', () => {
  const instant = scheduleInstant(add.rule.at, timezone)!;
  assert.equal(instant, Date.parse('2026-11-29T06:10:00+07:00'));
  assert.equal(instant, Math.floor(1795907400601 / 60_000) * 60_000);
});

test('#1466 定时规则指出配置时区和生成时刻', () => {
  assert.match(taskRules('schedule', 'heya', timezone, now)!, /北京时间 Asia\/Shanghai，当前 2026-11-29 06:00.*date.*时区/);
});

test('#1466 主会话定时说明显示配置时区并引导查询当前时刻', () => {
  const persona = mainParagraphs('/repo', undefined, undefined, undefined, undefined, true, true, timezone);
  assert.match(persona, /定时按配置时区 北京时间 Asia\/Shanghai。本机 .*date.*别的时区，排之前以 .*schedule list.* 的当前时刻为准。/);
  assert.doesNotMatch(persona, /当前 \d{4}-\d{2}-\d{2} \d{2}:\d{2}/);
});

test('#1466 审批时间仅在时区不同时加本机对照', () => {
  const previous = process.env.TZ;
  process.env.TZ = 'Asia/Jakarta';
  try {
    const card = scheduleMessage(add, cause, timezone, now, 5);
    const time = /下一次是 2026-11-29 07:10（Asia\/Shanghai） = 本机 06:10 Asia\/Jakarta/;
    assert.match(card, time);
    assert.match(decidedMessage(card, '已批准'), time);
    assert.match(scheduleMessage({ ...add, rule: { daily: '00:10' } }, cause, timezone, now, 5),
      /下一次是 2026-11-29 00:10（Asia\/Shanghai） = 本机 2026-11-28 23:10 Asia\/Jakarta/);
    assert.match(scheduleMessage({ ...add, rule: { after: 158 } }, cause, timezone, now, 5),
      /时间：任务 #158 做完后，只跑一次\n/);
    assert.match(scheduleMessage(add, cause, 'Asia/Jakarta', now, 5), /下一次是 2026-11-29 07:10（Asia\/Jakarta）\n/);
  } finally {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  }
});

test('#1466 空定时列表也显示配置时区和当前时刻', () => {
  assert.match(scheduleList([], timezone, now), /^\*\*定时事项\*\*\n配置时区 北京时间 Asia\/Shanghai，当前 2026-11-29 06:00\n/);
});
