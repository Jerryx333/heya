import { randomBytes } from 'node:crypto';
import type { AgentSession } from '../store/agent-sessions.ts';
import { DELIVERY_PROTOCOL, extractDeliveryMarkers, type DeliveryClaim } from '../store/agent-deliveries.ts';
import { requestProvenance, type AgentRequest } from '../store/agent-requests.ts';
import { taskReportId } from '../store/agent-tasks.ts';
import type { Store } from '../store/index.ts';
import { HANDOFF_OUTLET } from './rotation.ts';
import { isTaskLogical, taskIdOf } from './tasks.ts';

// Numbered delivery: heya appends an ASCII marker to the very
// text it types into a session's terminal, writes the marker's receipt before
// typing, and later claims the turn only from the UserPromptSubmit that carries
// the marker. No shape of the submitted words is compared, and no activity is
// taken as proof of delivery: a batch is delivered when its own submission
// names it, and answered when that turn's Stop names the same prompt/turn ID.

export const deliveryMarker = (): string => `[heya-delivery:v1:${randomBytes(16).toString('hex')}]`;

export const hasDeliveryMarkers = (text: string): boolean => extractDeliveryMarkers(text).length > 0;

// A batch typed before  (no marker, no hook delivery record) is named by a
// turn end only when both IDs exist and match; one side without an ID can never
// claim it. Once the agent is idle the watch ends it uncertain instead of letting
// it hold the queue forever (, upgrade window).
export function unclaimableSentBatch(store: Store, batch: readonly AgentRequest[]): boolean {
  const batchId = batch[0]?.batchId;
  return batch.length > 0 && batchId != null && batch.every(request => request.status === 'sent')
    && store.agentDeliveryMarkers(batchId).length === 0 && !store.hookDeliveredBatch(batchId);
}

// What the owner hears when such a batch's turn ends: it is off the queue, and
// the reply (if any) went to the default outlet because no turn named the batch.
export const UPGRADE_BATCH_UNCLAIMED = '这批消息是升级前送进终端的，heya 认不出它属于哪一轮；这一轮已经结束，结果未知，没有自动重做；需要的话请重发。';

// A pure lookup for ownTurn ( rebinding): which of the prompt's markers were
// written for this very session row and start generation. A marker of another
// session or generation is not this session's own submission.
export function deliveryMarkersForSession(store: Store, session: Pick<AgentSession, 'id' | 'logical' | 'startGen'>, prompt: string): string[] {
  return extractDeliveryMarkers(prompt).filter(marker => {
    const receipt = store.agentDeliveryReceipt(marker);
    return receipt !== undefined && receipt.status === 'pending' && receipt.protocol === DELIVERY_PROTOCOL
      && receipt.logical === session.logical && receipt.sessionRow === session.id && receipt.startGen === session.startGen;
  });
}

// The marker goes on a line of its own at the very end, without changing a
// character of what the owner and the task see: a submission that only took the
// first part of the text never names the batch. The line before it tells the
// model it is transport, so its reply does not repeat it.
export const DELIVERY_NOTE = '（下一行是传输记号，不用回应，也不要复述）';
export const withDeliveryMarker = (text: string, marker: string): string => `${text}\n${DELIVERY_NOTE}\n${marker}`;

export type DeliveryClaimResult = DeliveryClaim & { taskIds: number[] };

// The submission's markers, claimed for this session row and start generation.
// A prompt with no marker at all names no batch; one whose markers match nothing
// claims nothing either.
export function claimSubmittedDeliveries(store: Store, session: Pick<AgentSession, 'id' | 'logical' | 'startGen'>,
  prompt: string, promptId: string | undefined, now: number): DeliveryClaimResult | undefined {
  const markers = extractDeliveryMarkers(prompt);
  if (!markers.length) return undefined;
  const claim = promptId === undefined ? { markers: [], submitted: 0, claimed: 0, recovered: [] }
    : store.claimAgentDeliveries(session, markers, promptId, now);
  const taskIds = isTaskLogical(session.logical) ? [taskIdOf(session.logical)] : [];
  return { ...claim, taskIds };
}

const CORRECTED = '更正：刚才那条「不确定 Heya 收到没有」是误报，消息其实已经送到，这一轮已经接着记下，并和这一轮一起收尾。';

// The sources of the recovered requests: each names the report its misreport
// became (`task-report:sha256(source)`), so only that very report may be undone.
const recoverySources = (claim: DeliveryClaim): string[] =>
  [...new Set(claim.recovered.flatMap(item => item.uncertainSource ? [item.uncertainSource] : []))];
export const deliveryReportIds = (sources: Iterable<string>): Set<string> => new Set([...sources].map(taskReportId));

// Only a delivery misreport may be undone, and only its display: the latest
// report must still be that one, marked delivery at the time it was recorded,
// and — when the recovery names it — the very report this recovery recovered.
// A later real error stays the latest and is left alone; a stopped or closed
// task is not reopened (a closing task is not corrected either: its correction
// report is not recorded once it left running/idle, so the page would still
// show the old error).
export function revokeDeliveryMisreport(store: Store, taskId: number, expected: ReadonlySet<string> | undefined, now = Date.now()): boolean {
  const latest = store.latestAppTaskReport(taskId);
  if (latest === null || (expected !== undefined && !expected.has(latest))) return false;
  const report = store.agentRequest(latest);
  const provenance = report ? requestProvenance(report) : undefined;
  if (!report || !provenance || provenance.kind !== 'task' || provenance.event !== 'error' || provenance.delivery !== true) return false;
  const task = store.agentTask(taskId);
  if (!task || (task.status !== 'running' && task.status !== 'idle')) return false;
  // A correction is recorded for the task's page only (a main-session request
  // answered on arrival, as every task report is), never sent to the owner.
  store.reportAgentTask(`delivery-recovered:${taskId}:${report.createdAt}`, [], taskId, CORRECTED, 'answered', now, 'report');
  return true;
}

// A task on another Mac sends the sources whose misreports it recovered: its
// origin undoes a report only when that report is still the target.
export type DeliveryCorrectionDeps = { defaultDestination?(logical: string): string; deliveryRecovered?(taskId: number, sources: string[]): void };

// The submission brought back requests whose delivery was misreported: correct
// the display of that one report, keep the sent reminder as history, and let a
// task running on another Mac send its validated correction back to its origin.
export function correctDeliveryRecovery(store: Store, claim: DeliveryClaimResult, promptId: string, now: number, deps: DeliveryCorrectionDeps = {}): void {
  if (!claim.recovered.length) return;
  const sources = recoverySources(claim);
  if (isTaskLogical(claim.recovered[0]!.logical)) {
    // Without a source the report cannot be named: a blind correction could hit
    // a later, still true error (the old behaviour).
    if (!sources.length) return;
    for (const taskId of claim.taskIds) {
      revokeDeliveryMisreport(store, taskId, deliveryReportIds(sources), now);
      deps.deliveryRecovered?.(taskId, sources);
    }
    return;
  }
  const destination = claim.recovered.at(-1)?.destination;
  if (!destination || destination === HANDOFF_OUTLET) return;
  const source = `agent-notice:delivery-recovered:${promptId}`;
  if (!store.hasReply(source)) store.enqueue(source, { to: destination, content: CORRECTED, replyTo: source, chunk: 0, chunks: 1 });
}

export { DELIVERY_PROTOCOL };
