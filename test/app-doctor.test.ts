import { test } from 'node:test';
import assert from 'node:assert/strict';
import { doctorRequest, type DoctorRunner } from '../src/channels/app/doctor-routes.ts';
import type { AppChannel } from '../src/channels/app/index.ts';
import type { AppRequest, AppResponse } from '../src/channels/app/http.ts';

// POST /api/doctor: Heya's Checkup area gets the same ten checks the CLI runs.
function call(doctor: DoctorRunner | undefined, body: string) {
  const replies: { status: number; body?: unknown; error?: string }[] = [];
  const response: AppResponse = {
    raw: {} as AppResponse['raw'],
    json(status, value) { replies.push({ status, body: value }); },
    error(status, code) { replies.push({ status, error: code }); },
  };
  const channel = { options: { ...(doctor === undefined ? {} : { doctor }) } } as unknown as AppChannel;
  const request = { body: Buffer.from(body) } as unknown as AppRequest;
  return doctorRequest(channel, request, response, new AbortController().signal).then(() => replies);
}

test('POST /api/doctor returns the checkup, and passes answer only when asked', async () => {
  const seen: (boolean | undefined)[] = [];
  const report = { at: '2026-11-16T00:00:00.000Z', version: '0.3.25', checks: [{ id: 'daemon', status: 'ok' as const, title: '后台', detail: '后台在跑。' }] };
  const doctor: DoctorRunner = async options => { seen.push(options.answer); return report; };
  assert.deepEqual(await call(doctor, ''), [{ status: 200, body: report }]);
  assert.deepEqual(await call(doctor, '{"answer":true}'), [{ status: 200, body: report }]);
  assert.deepEqual(seen, [undefined, true]);
});

test('POST /api/doctor refuses an unknown field or a non-boolean answer, and a missing runner', async () => {
  const doctor: DoctorRunner = async () => ({ at: '', version: '0.3.25', checks: [] });
  assert.deepEqual(await call(doctor, '{"answer":"yes"}'), [{ status: 400, error: 'invalid' }]);
  assert.deepEqual(await call(doctor, '{"answer":true,"other":1}'), [{ status: 400, error: 'invalid' }]);
  assert.deepEqual(await call(doctor, '[]'), [{ status: 400, error: 'invalid' }]);
  assert.deepEqual(await call(undefined, ''), [{ status: 503, error: 'busy' }]);
});
