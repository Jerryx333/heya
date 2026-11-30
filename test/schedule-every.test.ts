import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readConfig, type ScheduleConfig } from '../src/config/index.ts';
import { dueSchedules, submitSchedule } from '../src/schedule/index.ts';
import { Store } from '../src/store/index.ts';

const job: ScheduleConfig = {
  id: 'arch-review', at: '10:00', days: { every: 3, from: '2026-10-13' }, prompt: '巡检',
};
const due = (iso: string, days = job.days, timezone = 'Asia/Jakarta') =>
  dueSchedules([{ ...job, days }], timezone, new Date(iso), []);
const run = (date: string) => [{ jobId: job.id, date }];

test('Q1 from 当天与 from+N 天应跑，中间日与 from 之前不跑', () => {
  assert.deepEqual(due('2026-10-13T09:59:59+07:00'), []);
  assert.deepEqual(due('2026-10-13T10:00:00+07:00'), run('2026-10-13'));
  assert.deepEqual(due('2026-10-16T10:00:00+07:00'), run('2026-10-16'));
  assert.deepEqual(due('2026-10-19T23:59:59+07:00'), run('2026-10-19'));
  for (const date of ['2026-10-10', '2026-10-12', '2026-10-14', '2026-10-15']) {
    assert.deepEqual(due(`${date}T12:00:00+07:00`), []);
  }
});

test('Q1 跨月、跨年与闰年按日历天数计算', () => {
  for (const [from, date, every] of [
    ['2026-10-30', '2026-11-02', 3],
    ['2026-12-30', '2027-01-02', 3],
    ['2024-02-28', '2024-03-01', 2],
    ['2026-02-28', '2026-03-02', 2],
    ['2026-12-15', '2027-01-14', 30],
  ] as const) {
    assert.deepEqual(due(`${date}T12:00:00+07:00`, { every, from }), run(date));
  }
  assert.deepEqual(due('2024-03-02T12:00:00+07:00', { every: 2, from: '2024-02-28' }), []);
});

test('Q1 配置时区的日期边界与夏令时不改变间隔', () => {
  const boundaryJob = { ...job, at: '00:00' };
  const now = new Date('2026-10-12T17:00:00Z');
  assert.deepEqual(dueSchedules([boundaryJob], 'Asia/Jakarta', now, []), run('2026-10-13'));
  assert.deepEqual(dueSchedules([boundaryJob], 'UTC', now, []), []);
  assert.deepEqual(dueSchedules([boundaryJob], 'Asia/Jakarta', new Date('2026-10-12T16:59:59Z'), []), []);
  assert.deepEqual(due('2026-10-13T00:30:00Z'), []); // WIB 当天尚未到 10:00
  assert.deepEqual(due('2026-03-09T12:00:00-04:00', { every: 2, from: '2026-03-07' }, 'America/New_York'), run('2026-03-09'));
  assert.deepEqual(due('2026-11-02T12:00:00-05:00', { every: 2, from: '2026-10-31' }, 'America/New_York'), run('2026-11-02'));
});

test('Q1 当天补跑一次且重开后不重复，错过的日子不顺延', async () => {
  const home = mkdtempSync(join(tmpdir(), 'heya-every-runs-'));
  const previous = process.env.HEYA_HOME;
  process.env.HEYA_HOME = home;
  let store: Store | undefined;
  try {
    store = new Store(join(home, 'heya.db'));
    const now = new Date('2026-10-16T23:00:00+07:00');
    assert.deepEqual(dueSchedules([job], 'Asia/Jakarta', now, store.scheduleRuns()), run('2026-10-16'));
    const submissions: unknown[] = [];
    await submitSchedule(job, '2026-10-16', 'owner', {
      async submit(message) { submissions.push(message); },
    }, store);
    assert.deepEqual(submissions, [{
      id: 'cron:arch-review:2026-10-16', requestId: 'cron:arch-review:2026-10-16',
      authorId: 'owner', dm: true, content: '[定时任务 arch-review] 巡检',
    }]);
    assert.deepEqual(store.scheduleRuns().map(row => ({ ...row })), run('2026-10-16'));
    store.close(); store = new Store(join(home, 'heya.db'));
    assert.deepEqual(dueSchedules([job], 'Asia/Jakarta', now, store.scheduleRuns()), []);
    assert.deepEqual(due('2026-10-17T12:00:00+07:00'), []);
    assert.deepEqual(dueSchedules([job], 'Asia/Jakarta', new Date('2026-10-19T12:00:00+07:00'), store.scheduleRuns()), run('2026-10-19'));
  } finally {
    store?.close();
    if (previous === undefined) delete process.env.HEYA_HOME; else process.env.HEYA_HOME = previous;
    rmSync(home, { recursive: true, force: true });
  }
});

test('Q1 daily/weekdays 的到点、周末与已运行行为不变', () => {
  for (const date of ['2026-10-16', '2026-10-17', '2026-10-18', '2026-10-19']) {
    assert.deepEqual(due(`${date}T12:00:00+07:00`, 'daily'), run(date));
    assert.deepEqual(due(`${date}T09:59:59+07:00`, 'daily'), []);
    assert.deepEqual(dueSchedules([{ ...job, days: 'daily' }], 'Asia/Jakarta',
      new Date(`${date}T12:00:00+07:00`), run(date)), []);
  }
  for (const date of ['2026-10-17', '2026-10-18']) assert.deepEqual(due(`${date}T12:00:00+07:00`, 'weekdays'), []);
  assert.deepEqual(due('2026-10-19T12:00:00+07:00', 'weekdays'), run('2026-10-19'));
  assert.deepEqual(due('2026-10-19T09:59:59+07:00', 'weekdays'), []);
  assert.deepEqual(dueSchedules([{ ...job, days: 'weekdays' }], 'Asia/Jakarta',
    new Date('2026-10-19T12:00:00+07:00'), run('2026-10-19')), []);
});

test('Q1 配置接受合法间隔和日期，非法配置拒绝且不回显假密钥', () => {
  const home = mkdtempSync(join(tmpdir(), 'heya-every-config-'));
  const previous = process.env.HEYA_HOME;
  process.env.HEYA_HOME = home;
  const secret = 'fake-every-secret-918';
  const read = (days: unknown) => {
    writeFileSync(join(home, 'config.json'), JSON.stringify({
      model: { provider: 'faux', responses: ['ok'] },
      discord: { transport: 'file', ownerUserId: 'owner', inbox: join(home, 'in'), outbox: join(home, 'out') },
      schedules: [{ ...job, days }],
    }));
    return readConfig(home).schedules![0].days;
  };
  try {
    for (const every of [2, 3, 30]) {
      for (const from of ['2026-10-13', '2024-02-29', '2000-02-29', '0099-01-01']) {
        assert.deepEqual(read({ every, from }), { every, from });
      }
    }
    assert.equal(read(undefined), 'daily');
    assert.equal(read('daily'), 'daily');
    assert.equal(read('weekdays'), 'weekdays');
    const invalid: unknown[] = [null, [], true, 3, secret, {}, { every: 3 }, { from: '2026-10-13' },
      ...[1, 31, 0, -3, 2.5, '3', null, true, secret].map(every => ({ every, from: '2026-10-13' })),
      ...['2026-02-29', '1900-02-29', '2026-04-31', '2026-00-01', '2026-13-01', '2026-01-00',
        '2026-01-32', '2026-1-01', '26-01-01', '2026-10-13T00:00:00Z', '2026-10-13 ', '', secret,
        null, 20261013, true, {}, []].map(from => ({ every: 3, from }))];
    for (const days of invalid) assert.throws(() => read(days), (error: Error) => {
      assert.match(error.message, /^Invalid config: schedules.days/);
      assert.ok(!error.message.includes(secret));
      return true;
    });
  } finally {
    if (previous === undefined) delete process.env.HEYA_HOME; else process.env.HEYA_HOME = previous;
    rmSync(home, { recursive: true, force: true });
  }
});
