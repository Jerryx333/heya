import { readRoundToolsByHash } from './round-journal.ts';
import { mergeRoundTools } from './round-checks.ts';
import { storeHome } from './task-orders.ts';
import { cardApprovalOnly } from './report-parts.ts';
import { backgroundItems } from './background.ts';
import { pendingFamilyApproval } from '../store/task-approval-evidence.ts';
import { planLeft } from '../store/task-plans.ts';
import { redact } from '../security/redact.ts';
import { TASK_DESTINATION_NOTE_MAX, TASK_DESTINATIONS, effectiveStoredDestination, type TaskDestination } from '../store/task-destinations.ts';
import { isTaskLogical, taskIdOf } from './tasks.ts';
import { autopilotOn, saveVerdict } from '../store/autopilot.ts';
import { acceptanceFacts, judgeAcceptance } from './autopilot-accept.ts';
import type { Store } from '../store/index.ts';

export type TaskEndResponse = { ok: true; id: number; destination: TaskDestination; note?: string } | { ok: false; error: string; note?: string };
// `heya task end …`, from the task's own session only: where this round left. `external`
// is checked when displayed: Stop has not recorded this turn's new background work yet.
export function reportTaskEnd(store: Store, logical: string, payload: Record<string, unknown>, now = Date.now()): TaskEndResponse {
  if (!isTaskLogical(logical)) return { ok: false, error: 'not-task' };
  const id = taskIdOf(logical);
  const destination = payload.destination;
  if (typeof destination !== 'string' || !TASK_DESTINATIONS.includes(destination as TaskDestination)) return { ok: false, error: 'destination' };
  const note = typeof payload.note === 'string' ? redact(payload.note).trim() : '';
  const item = typeof payload.item === 'string' ? redact(payload.item).trim() : '';
  if (Array.from(item).length > TASK_DESTINATION_NOTE_MAX) return { ok: false, error: 'item' };
  if (Array.from(note).length > TASK_DESTINATION_NOTE_MAX) return { ok: false, error: 'note' };
  const task = store.agentTask(id);
  if (!task || (task.status !== 'running' && task.status !== 'idle')) return { ok: false, error: 'closed' };
  const approvalItem = (destination === 'ask' || destination === 'do') && cardApprovalOnly(item);
  const pendingApproval = (approvalItem || destination === 'external') && pendingFamilyApproval(store.db, id, now);
  if (approvalItem) {
    const next = pendingApproval ? '当前有待批卡（审批卡或 plan 提问卡），请改报 external。' : '当前没有待批卡，请改报 done。';
    return { ok: false, error: 'approval-item', note: `审批卡会自己出现在「需要你」。${next}` };
  }
  if (destination === 'external' && (store.currentAgentSession(logical)?.kind ?? task.kind) === 'codex'
    && !pendingApproval && !store.agentTaskHasOpenSchedule(id)) return { ok: false, error: 'external-no-schedule' };
  const left = destination === 'done' ? planLeft(store.db, id) : [];
  const automatic = autopilotOn(store.db, id);
  if (left.length && !automatic) return { ok: false, error: 'plan-incomplete', note: `计划还差第 ${left.join('、')} 步；完成并附验收，或用 heya task plan --drop <第几步> 标记不用做，再报 end done。` };
  store.transaction(() => {
    const row = store.setTaskDestination(id, destination as TaskDestination, note, now, undefined, item);
    if (automatic && destination === 'done') {
      let verdict: ReturnType<typeof judgeAcceptance>, evidencePage: string | undefined;
      try {
        refreshAutopilotRound(store, id);
        const facts = acceptanceFacts(store.db, id, note);
        verdict = judgeAcceptance(facts);
        evidencePage = facts.evidencePage;
      } catch (error) {
        console.error(`autopilot: task #${id} end acceptance failed (${error instanceof Error ? error.name : 'error'})`);
        verdict = { passed: false, missing: ['acceptance-error'] };
      }
      saveVerdict(store.db, id, row.round, now, verdict, evidencePage, false);
    }
  });
  const warn = destination === 'external' && !pendingApproval && !store.agentTaskHasOpenSchedule(id)
    && !backgroundItems(store.currentAgentSession(logical)?.background, now)?.some(item => !item.service);
  return { ok: true, id, destination: destination as TaskDestination, ...(warn ? { note: '如果本轮刚派了执行方或后台命令，可以忽略这条。否则这一轮没有待批卡、后台活或定时，external 会被当作没报去向：在等别的任务或别人，先 heya schedule add 排一个复查定时；自己这部分已交出去，改报 done 并写明交给了谁' } : {}) };
}

// A task's final report supplies the evidence line and fixes the time used by
// the digest. Recheck the same round before the store marks its requests answered.
export function finishAutopilotReport(store: Store, taskId: number, report: string, at: number): void {
  let round: number | undefined;
  try {
    if (!autopilotOn(store.db, taskId)) return;
    const destination = effectiveStoredDestination(store.db, taskId, false);
    if (destination?.destination !== 'done') return;
    round = destination.round;
    refreshAutopilotRound(store, taskId);
    const facts = acceptanceFacts(store.db, taskId, report + '\n' + destination.note);
    if (facts.round !== round) return;
    saveVerdict(store.db, taskId, round, at, judgeAcceptance(facts), facts.evidencePage);
  } catch (error) {
    console.error(`autopilot: task #${taskId} report acceptance failed (${error instanceof Error ? error.name : 'error'})`);
    if (round === undefined) return;
    try { saveVerdict(store.db, taskId, round, at, { passed: false, missing: ['acceptance-error'] }); }
    catch { console.error(`autopilot: task #${taskId} failed verdict could not be saved`); }
  }
}

function refreshAutopilotRound(store: Store, id: number): void {
  const session = store.currentAgentSession(`task:${id}`);
  if (session) mergeRoundTools(store, session, readRoundToolsByHash(storeHome(store), session.tokenHash));
}
