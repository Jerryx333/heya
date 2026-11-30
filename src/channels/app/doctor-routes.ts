import type { DoctorReport } from '../../setup/heya-doctor.ts';
import type { AppChannel } from './index.ts';
import type { AppRequest, AppResponse } from './http.ts';
import { jsonObject, only } from './input.ts';

// POST /api/doctor: Heya's Checkup area asks the daemon to run the same
// ten checks `heya doctor --heya` runs. `answer: true` also tries one short turn
// (the Checkup page's separate「试答一句」button, which uses tokens).
export type DoctorRunner = (options: { answer?: boolean; signal?: AbortSignal }) => Promise<DoctorReport>;

export async function doctorRequest(channel: AppChannel, request: AppRequest, response: AppResponse, signal: AbortSignal): Promise<void> {
  const runner = channel.options.doctor;
  if (!runner) { response.error(503, 'busy'); return; }
  // An empty body is the normal request; an object may only carry `answer`.
  const body = request.body.length === 0 ? {} : jsonObject(request.body);
  if (!body || !only(body, ['answer']) || (body.answer !== undefined && typeof body.answer !== 'boolean')) { response.error(400, 'invalid'); return; }
  try {
    response.json(200, await runner({ ...(body.answer === true ? { answer: true } : {}), signal }));
  } catch { response.error(500, 'unavailable'); }
}
