import { sharesClaudeAlert } from './task-wait-reason.ts';
import { taskLock } from '../../store/task-locks.ts';
import { handoffRequest, rememberHandoff } from '../../store/task-handoff-reports.ts';
import { handoffCommand, handoffMessage } from '../../agent/handoff.ts';
import { taskReplyTarget } from './tasks.ts';
import { answerQuestion } from './questions.ts';
import { approvalCard, eventJson, outletName, questionCard, shownInApp } from './event-json.ts';
import { codePoints, index, jsonObject, messageInput, only, historyQuery, wellFormed } from './input.ts';
import { redact } from '../../security/redact.ts';
import { AttachmentError } from '../../store/index.ts';
import type { AppRequest, AppResponse } from './http.ts';
import type { AppChannel } from './index.ts';
import { cardTask } from './task-family-view.ts';

// The conversation: the owner's messages into the main session (and 「交给 heya」 handoffs),
// answers to approval and question cards, the pending cards, and the history.

// Messages waiting for the daemon; past this a new one gets 503 busy.
const QUEUE_LIMIT = 100;

export async function messageRequest(app: AppChannel, request: AppRequest, response: AppResponse, signal: AbortSignal, deviceId: string): Promise<void> {
  // `handoff`: the owner clicked 「交给 heya」 under a task's report; the command
  // is read from that report here, not taken from the App, and the click approves it.
  const body = jsonObject(request.body), handoff = body?.handoff;
  const input = messageInput(body && Object.fromEntries(Object.entries(body).filter(([key]) => key !== 'handoff')));
  if (!input || (handoff !== undefined && !(typeof handoff === 'object' && handoff && only(handoff as Record<string, unknown>, ['task', 'ref'])
    && Number.isSafeInteger((handoff as { task: unknown }).task) && (handoff as { task: number }).task > 0
    && typeof (handoff as { ref: unknown }).ref === 'string' && /^report:[^\0]{1,200}$/.test((handoff as { ref: string }).ref)))) { response.error(400, 'invalid'); return; }
  let requestId = `app:${input.clientId}`;
  let handed: { task: number; command: string; ref: string } | undefined;
  if (handoff !== undefined) {
    const { task, ref } = handoff as { task: number; ref: string };
    if (taskLock(app.store.db, task)) { response.error(409, 'locked'); return; } // A locked task never hands to heya.
    const target = taskReplyTarget(app.store, task, ref), command = target && handoffCommand(target.text);
    if (!command) { response.error(409, 'handoff'); return; }
    requestId = handoffRequest(app.store.db, ref) ?? requestId; handed = { task, command, ref };
  }
  const answer = (result: string) => { app.log(`app: message from device ${deviceId} ${result}`); };
  // Taken before (in the main session's queue, or handled as a command or an
  // answer): the first one stands.
  if (app.store.hasRequest(requestId) || app.store.agentRequest(requestId)) {
    answer('already taken');
    response.json(200, { requestId });
    return;
  }
  let item = app.waiting.get(requestId);
  if (!item) {
    try { app.store.checkAppAttachments(input.attachments ?? [], deviceId, requestId, app.now()); }
    catch (error) { if (error instanceof AttachmentError) { response.error(409, 'attachment'); return; } throw error; }
    if (app.queue.length >= QUEUE_LIMIT) { answer('busy'); response.error(503, 'busy'); return; }
    // The owner's words go as written;
    // a handoff carries heya's own command, which stays redacted.
    if (handed) { app.store.addHandoff(requestId, handed.task, handed.command, app.now()); if (!handoffRequest(app.store.db, handed.ref)) rememberHandoff(app.store.db, handed.ref, requestId); }
    item = app.enqueue({ id: requestId, requestId, authorId: deviceId, dm: false, via: 'app', content: handed ? redact(handoffMessage(handed.task, handed.command)) : input.text, ...(input.attachments ? { attachments: input.attachments } : {}), ...(input.quote ? { quote: input.quote } : {}) });
  }
  const outcome = await app.wait(item, signal);
  if (outcome === 'aborted') { answer('abandoned by the client'); return; }
  if (outcome === 'accepted') { answer('accepted'); response.json(200, { requestId }); }
  else if (outcome === 'attachment') { answer('attachment unavailable'); response.error(409, 'attachment'); }
  else if (outcome === 'rejected') { answer('rejected'); response.error(400, 'invalid'); }
  else { answer(outcome === 'timeout' ? 'not taken in time' : 'not taken, admission stopped'); response.error(503, 'busy'); }
}

export function decide(app: AppChannel, kind: 'approval' | 'question', id: string, request: AppRequest, response: AppResponse, deviceId: string): void {
  const body = jsonObject(request.body);
  const text = (value: unknown, limit: number) => typeof value === 'string' && !!value.trim() && wellFormed(value)
    && !value.includes('\0') && codePoints(value) <= limit;
  if (!body) { response.error(400, 'invalid'); return; }
  if (kind === 'approval') {
    if (!only(body, ['decision', 'reason']) || (typeof body.decision !== 'string' || !['approve', 'reject'].includes(body.decision))
      || (body.reason !== undefined && (body.decision !== 'reject' || !text(body.reason, 500)))) { response.error(400, 'invalid'); return; }
    const decided = app.store.decideAppApproval(id, body.decision as 'approve' | 'reject', body.reason as string | undefined, app.now());
    const status = decided === 'used' ? 'approved' : decided;
    if (!status) response.error(404, 'not-found');
    else if (status === (body.decision === 'approve' ? 'approved' : 'rejected')) response.json(200, { status });
    else response.json(409, { error: 'decided', status, ...app.store.appDecisionText('approval', id) });
  } else {
    // Answers in words may carry pictures: questions.ts checks and attaches them.
    const [status, json] = answerQuestion(app.store, id, body, deviceId, app.now());
    response.json(status, json);
  }
  app.options.cardDecided?.();
  app.push();
}

export function historyRequest(app: AppChannel, request: AppRequest, response: AppResponse): void {
  const query = historyQuery(request.query);
  if (!query) { response.error(400, 'invalid'); return; }
  const events = app.store.eventsBefore(query.before, query.limit).filter(shownInApp).map(eventJson);
  // Read after the page, so the watermark covers every event in it.
  const { oldest, watermark } = app.store.eventBounds();
  response.json(200, { events, oldest, watermark });
}

export function pendingItems(app: AppChannel) {
  // A child's card hangs on its top ancestor, `child` saying whose it is.
  const claude = app.options.alerts ? app.store.claudeAlert() : undefined;
  return app.store.appPending(app.now()).map(item => {
    const task = claude && item.target === 'question' && item.task ? app.store.agentTask(item.task) : undefined;
    return { ...item, ...cardTask(app.store, item.task), outlet: outletName(item.outlet),
      ...(task && claude && sharesClaudeAlert(app.store, task, claude, item.id) ? { claudeAlert: true } : {}),
      ...(item.approval ? { approval: approvalCard(item.approval) } : { question: questionCard(item.question) }) };
  });
}
