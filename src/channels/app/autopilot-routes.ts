import { refreshReviewFlags } from '../../agent/autopilot-dispatch.ts';
import { autopilotOn, autopilotGrants, currentAutopilotVerdict, setAutopilot } from '../../store/autopilot.ts';
import { taskLock } from '../../store/task-locks.ts';
import { isPeerMachine } from '../../computers/machine.ts';
import { deliveryFacts } from './task-columns.ts';
import { taskBackgroundInDb } from '../../agent/task-background.ts';
import { openDescendants } from '../../agent/task-owner-close.ts';
import { jsonObject, only } from './input.ts';
import type { AppChannel } from './index.ts';
import type { AppRequest, AppResponse } from './http.ts';
import { AutopilotReporter, type ReportItem } from './autopilot-report.ts';
import { defaultTimezone } from '../../config/index.ts';
import { notifyDigest } from './notify.ts';

const reporters = new WeakMap<AppChannel, AutopilotReporter>();
export function startAutopilotReporter(app: AppChannel, every: (ms: number, check: () => void) => void): AutopilotReporter {
  const { options, now, log, store } = app;
  const reporter = new AutopilotReporter({ db: store.db, timezone: options.timezone ?? defaultTimezone(), now,
    reportAt: options.config.autopilot?.reportAt, log, send: report => {
      if (options.config.notify) notifyDigest(options.config.notify, { date: report.date, slot: 'autopilot', now: now(),
        summary: `自动驾驶日报 · 做完 ${report.done.length} · 放行 ${report.granted.length} · 卡住 ${report.held.length} · 失败 ${report.failed.length}` }, log);
    } });
  reporters.set(app, reporter);
  void reporter.check();
  every(30_000, () => { void reporter.check(); });
  return reporter;
}

export function autopilotTask(app: AppChannel, id: number) {
  const task = app.store.agentTask(id);
  if (!task || isPeerMachine(task.machine) || app.store.hostedForOther(id)) return undefined;
  if (taskLock(app.store.db, id)) return undefined;
  return { enabled: autopilotOn(app.store.db, id), editable: ['idle', 'running'].includes(task.status),
    grants: autopilotGrants(app.store.db, id).map(({ id, at, kind, summary }) => ({ id, at, kind, summary })) };
}

export function autopilotSwitch(app: AppChannel, id: number, request: AppRequest, response: AppResponse): void {
  const body = jsonObject(request.body);
  if (!body || !only(body, ['enabled']) || typeof body.enabled !== 'boolean') { response.error(400, 'invalid'); return; }
  const task = autopilotTask(app, id);
  if (!task?.editable) { response.error(409, 'task-state'); return; }
  setAutopilot(app.store.db, id, body.enabled, 'owner', app.now());
  if (!body.enabled) refreshReviewFlags(app);
  response.json(200, { enabled: body.enabled });
  app.push();
}

function closeBlock(app: AppChannel, item: ReportItem): string | undefined {
  const { store } = app, id = item.taskId, task = store.agentTask(id), verdict = currentAutopilotVerdict(store.db, id);
  if (!task || !verdict?.passed || verdict.round !== item.round || verdict.at !== item.endedAt) return '任务已有新一轮';
  if (task.status !== 'idle' || deliveryFacts(store.db, task, app.now()).executing
    || taskBackgroundInDb(store.db, task, app.now()).some(work => !work.service) || openDescendants(store, id).length) return '任务或子任务仍未结束';
  if (store.appPending(app.now()).some(card => card.task === id && !card.answered)) return '仍有待处理的卡片';
  return undefined;
}

export async function autopilotReportRequest(app: AppChannel, request: AppRequest, response: AppResponse): Promise<void> {
  const reporter = reporters.get(app);
  if (request.method === 'GET') {
    response.json(200, { report: reporter?.view() ?? null });
    return;
  }
  const body = jsonObject(request.body);
  if (!body || !only(body, ['date', 'ids']) || typeof body.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(body.date)
    || !Array.isArray(body.ids) || !body.ids.length || body.ids.length > 100 || body.ids.some(id => typeof id !== 'number' || !Number.isSafeInteger(id) || id < 1)) {
    response.error(400, 'invalid'); return;
  }
  const report = reporter?.view(body.date);
  if (!report || !app.options.taskAction) { response.error(409, 'busy'); return; }
  const results = [];
  for (const id of new Set<number>(body.ids)) {
    const item = report.done.find(item => item.taskId === id);
    if (!item) { results.push({ id, why: '任务未列入这份日报的已完成项' }); continue; }
    const result = await app.options.taskAction(id, 'close', false, () => closeBlock(app, item));
    results.push(result && !result.error ? { id, status: result.status } : { id, why: result?.note ?? '任务状态已变化' });
  }
  response.json(200, { results });
  app.push();
}
