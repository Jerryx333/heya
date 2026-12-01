import { AgentRouter } from '../src/agent/router.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dueSchedules, submitSchedule } from '../src/schedule/index.ts';
import { Core } from '../src/core/index.ts';
import { defaultTimezone, readConfig, type ScheduleConfig } from '../src/config/index.ts';
import { Store } from '../src/store/index.ts';

const job: ScheduleConfig = { id: 'morning', at: '08:00', days: 'daily', prompt: '早报' };
const due = (iso: string, jobs = [job], runs: { jobId: string; date: string }[] = []) =>
  dueSchedules(jobs, 'Asia/Shanghai', new Date(iso), runs);

test('H6 计划前、到点和计划后（秒精度）', () => {
  assert.deepEqual(due('2026-10-12T07:59:59+08:00'), []);
  assert.deepEqual(due('2026-10-12T08:00:00+08:00'), [{ jobId: 'morning', date: '2026-10-12' }]);
  assert.equal(due('2026-10-12T23:59:59+08:00').length, 1);
  const jobs = [{ ...job, at: '08:00:05' }];
  assert.equal(due('2026-10-12T08:00:04+08:00', jobs).length, 0);
  assert.equal(due('2026-10-12T08:00:05+08:00', jobs).length, 1);
});
test('H6 提交后记录前崩溃，重开后补交且 durable 只保留一个输入和回复', async () => {
  const home = mkdtempSync(join(tmpdir(), 'heya-schedule-crash-'));
  let store = new Store(join(home, 'heya.db'));
  let core: Core | undefined;
  const model = { provider: 'faux' as const, responses: ['早报'], tokensPerSecond: 0 };
  try {
    core = await Core.open(join(home, 'state.db'), model, undefined, store);
    await assert.rejects(submitSchedule(job, '2026-10-12', '111', core, {
      recordDestination: store.recordDestination.bind(store),
      claimSchedule() { throw new Error('simulated crash before recording'); },
    }), /simulated crash/);
    assert.deepEqual(store.scheduleRuns(), []);
    await core.close(); core = undefined; store.close();
    store = new Store(join(home, 'heya.db'));
    core = await Core.open(join(home, 'state.db'), model, undefined, store);
    const runs = due('2026-10-12T12:00:00+08:00', [job], store.scheduleRuns());
    assert.equal(runs.length, 1);
    await submitSchedule(job, runs[0].date, '111', core, store);
    assert.deepEqual(due('2026-10-12T12:00:00+08:00', [job], store.scheduleRuns()), []);
    core.resume();
    const deadline = Date.now() + 10_000;
    while (store.list().length === 0 && Date.now() < deadline) {
      await core.reconcile(store, '111');
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    await core.reconcile(store, '111');
    assert.equal(store.list().length, 1);
    assert.equal(store.list()[0].replyTo, 'cron:morning:2026-10-12');
    assert.equal(store.list()[0].content, '早报');
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(join(home, 'state.db'), { readOnly: true });
    try {
      // Count durable admissions directly, including ones not yet processed.
      assert.equal(db.prepare('SELECT count(*) AS n FROM submissions WHERE request_id IS NOT NULL').get()!.n, 1);
    } finally { db.close(); }
  } finally { await core?.close(); store.close(); rmSync(home, { recursive: true, force: true }); }
});
test('H6 提交失败不记录，下次到点检查仍可补交', async () => {
  let recorded = false;
  await assert.rejects(submitSchedule(job, '2026-10-12', '111', {
    async submit() { throw new Error('submission failed'); },
  }, { recordDestination() {}, claimSchedule() { recorded = true; return true; } }), /submission failed/);
  assert.equal(recorded, false);
});
test('H6 跨午夜和前一天错过不补', () => {
  assert.deepEqual(due('2026-10-13T00:00:00+08:00'), []);
  assert.deepEqual(due('2026-10-13T08:00:00+08:00'), [{ jobId: 'morning', date: '2026-10-13' }]);
  assert.deepEqual(due('2026-10-13T00:00:00+08:00', [{ ...job, at: '00:00' }]), [{ jobId: 'morning', date: '2026-10-13' }]);
});
test('H6 weekdays 周六周日不运行，周一补跑', () => {
  const jobs = [{ ...job, days: 'weekdays' as const }];
  for (const day of ['10', '11']) assert.deepEqual(due(`2026-10-${day}T12:00:00+08:00`, jobs), []);
  assert.equal(due('2026-10-12T12:00:00+08:00', jobs).length, 1);
  assert.equal(due('2026-10-11T12:00:00+08:00').length, 1);
});
test('H6 同一天原子认领一次，重开数据库仍不重复', () => {
  const home = mkdtempSync(join(tmpdir(), 'heya-schedule-'));
  let store = new Store(join(home, 'heya.db'));
  try {
    assert.equal(store.claimSchedule(job.id, '2026-10-12'), true);
    assert.equal(store.claimSchedule(job.id, '2026-10-12'), false);
    store.close(); store = new Store(join(home, 'heya.db'));
    assert.deepEqual(due('2026-10-12T12:00:00+08:00', [job], store.scheduleRuns()), []);
    assert.equal(due('2026-10-13T12:00:00+08:00', [job], store.scheduleRuns()).length, 1);
  } finally { store.close(); rmSync(home, { recursive: true, force: true }); }
});
test('H6 配置时区独立于系统时区，包括当地日期和星期', () => {
  const previous = process.env.TZ;
  try {
    process.env.TZ = 'America/Los_Angeles';
    const now = new Date('2026-10-11T23:30:00Z');
    assert.equal(now.getDate(), 11);
    assert.deepEqual(dueSchedules([{ ...job, at: '07:00', days: 'weekdays' }], 'Asia/Shanghai', now, []),
      [{ jobId: 'morning', date: '2026-10-12' }]);
    assert.deepEqual(dueSchedules([job], 'America/Los_Angeles', new Date('2026-10-12T14:00:00Z'), []), []);
  } finally { if (previous === undefined) delete process.env.TZ; else process.env.TZ = previous; }
});
test('H6 配置默认值和无效配置启动拒绝，错误不回显密钥', () => {
  const home = mkdtempSync(join(tmpdir(), 'heya-schedule-config-'));
  const secret = 'fake-schedule-secret-f917';
  const config = { model: { provider: 'faux', responses: ['ok'] },
    discord: { transport: 'file', ownerUserId: '111', inbox: join(home, 'in'), outbox: join(home, 'out') } };
  const read = (extra: object) => {
    writeFileSync(join(home, 'config.json'), JSON.stringify({ ...config, ...extra }));
    return readConfig(home);
  };
  try {
    assert.equal(read({}).timezone, defaultTimezone());
    assert.equal(read({ timezone: 'Asia/Shanghai' }).timezone, 'Asia/Shanghai');
    assert.deepEqual(read({}).backup, { at: '04:00', everyDays: 1, keep: 14, keepManual: 3 });
    for (const keepManual of [1, 3, 100]) assert.equal(read({ backup: { keepManual } }).backup!.keepManual, keepManual);
    for (const keepManual of [0, 101, 1.5, '3', null]) {
      assert.throws(() => read({ backup: { keepManual } }),
        { message: 'Invalid config: backup.keepManual must be an integer from 1 to 100' });
    }
    for (const everyDays of [1, 3, 30]) assert.equal(read({ backup: { everyDays } }).backup!.everyDays, everyDays);
    for (const everyDays of [0, 31, 1.5, '3', null]) {
      assert.throws(() => read({ backup: { everyDays } }),
        { message: 'Invalid config: backup.everyDays must be an integer from 1 to 30' });
    }
    const { days, ...withoutDays } = job;
    assert.equal(read({ schedules: [withoutDays] }).schedules![0].days, 'daily');
    for (const extra of [
      { timezone: secret }, { timezone: '' }, { timezone: null }, { schedules: {} }, { schedules: [job, job] },
      ...['24:00', '8:00', '08:60', '08:00:60', secret].map(at => ({ schedules: [{ ...job, at }] })),
      { schedules: [{ ...job, days: secret }] }, { schedules: [{ ...job, days: null }] }, { schedules: [{ ...job, prompt: '' }] },
      { schedules: [{ ...job, id: '' }] }, { backup: [] }, { backup: { at: secret } }, { backup: { at: null } },
      ...[0, -1, 1.5, null, secret].map(keep => ({ backup: { keep } })),
    ]) assert.throws(() => read(extra), (error: Error) => {
      assert.match(error.message, /^Invalid config:/); assert.ok(!error.message.includes(secret)); return true;
    });
  } finally { rmSync(home, { recursive: true, force: true }); }
});


test('agent schedule passes quiet admission and persists it without in event', async () => {
  const home = mkdtempSync(join(tmpdir(), 'heya-schedule-quiet-')), store = new Store(join(home, 'heya.db'));
  try {
    store.setEventOutlets({ ownerUserId: '111' });
    const router = new AgentRouter({ home, store, ownerUserId: '111', now: () => 1000, log() {},
      herdr: { async prompt() {}, async getAgent() { return undefined; } }, sessions: { async ensure() { return { state: 'offline' }; } } });
    // Keep this test at the durable admission boundary, without starting an agent.
    router.poke = () => {};
    for (const quiet of [true, false]) {
      const scheduled = { ...job, id: quiet ? 'quiet' : 'normal', quiet };
      await submitSchedule(scheduled, '2026-10-23', '111',
        { submit: message => router.admitScheduled(message, scheduled.quiet === true) }, store);
      const id = `cron:${scheduled.id}:2026-10-23`;
      assert.equal(store.isQuietRequest(id), quiet);
      assert.equal(store.agentRequest(id)!.status, 'queued');
      assert.equal(store.db.prepare("SELECT * FROM conversation_events WHERE kind='in' AND requestId=?").all(id).length, quiet ? 0 : 1);
    }
  } finally { store.close(); rmSync(home, { recursive: true, force: true }); }
});
