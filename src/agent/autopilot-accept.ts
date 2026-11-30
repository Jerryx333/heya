import { realpathSync } from 'node:fs';
import { autopilotDispatches, autopilotRoundStart, reviewBinding, reviewRejected } from '../store/autopilot-dispatch.ts';
import { approvedAutopilotDrops, lastAutopilotWrite } from '../store/autopilot.ts';
import { taskDestinationRound } from '../store/task-destinations.ts';
import { taskOrders } from '../store/task-orders.ts';
import { orderRuns } from '../store/task-order-runs.ts';
import { taskPlanState } from '../store/task-plans.ts';
import { reportEvidencePage } from './round-checks.ts';
import { modelMaker } from '../team/roster.ts';
import { captureArtifactVersion } from '../team/artifact-version.ts';
import { redact } from '../security/redact.ts';
import type { DatabaseSync } from 'node:sqlite';

type ReviewFacts = { passed: boolean; reviewerVendor?: string; executorVendors: string[]; afterLastWrite: boolean; unverified?: boolean };

export type AcceptanceFacts = {
  round: number;
  steps: { n: number; state: 'done' | 'open' | 'dropped'; proof?: 'check' | 'evidence' | 'unverified' }[];
  review: ReviewFacts;
  additionalReviews?: ReviewFacts[];
  codeChanged: boolean;
  evidencePage?: string;
};

export type Missing = `open-step:${number}` | `unverified-step:${number}` |
  'no-plan' | 'no-review' | 'review-unverified' | 'acceptance-error' | 'review-not-independent' | 'review-stale' | 'evidence';
export type Verdict = { passed: true } | { passed: false; missing: Missing[] };

export function acceptanceFacts(db: DatabaseSync, taskId: number, reportText: string): AcceptanceFacts {
  const logical = `task:${taskId}`;
  const { round } = taskDestinationRound(db, taskId);
  const request = db.prepare('SELECT createdAt,sessionRow,batchId,requestId FROM agent_requests WHERE rowid=?').get(round);
  const since = autopilotRoundStart(db, taskId, round);
  const session = db.prepare("SELECT * FROM agent_sessions WHERE logical=? AND status!='ended' ORDER BY id DESC LIMIT 1").get(logical);
  const task = db.prepare('SELECT cwd,kind,model FROM agent_tasks WHERE id=?').get(taskId);
  const cwd = String(session?.cwd ?? task?.cwd ?? '/');
  const model = session?.model ?? task?.model;
  const lead = typeof model === 'string' && model ? modelMaker(model) ?? '' : ({ claude: 'anthropic', codex: 'openai' } as Record<string, string>)[String(session?.kind ?? task?.kind)] ?? '';
  const plan = taskPlanState(db, taskId);
  const dropped = plan ? approvedAutopilotDrops(db, taskId, plan.reportedAt) : new Set<number>();
  const steps: AcceptanceFacts['steps'] = plan && plan.reportedAt >= since ? plan.steps.map((step, index) => ({
    n: index + 1, state: step.done ? 'done' : step.dropped && dropped.has(index + 1) ? 'dropped' : 'open', proof: step.acceptance?.kind,
  })) : [];
  const orders = taskOrders(db, taskId);
  const runs = orders.flatMap(order => orderRuns(db, order.id).filter(run => run.at >= since)
    .map(run => ({ ...run, current: run.version === order.version && run.acceptance === order.acceptance })));
  const dispatches = autopilotDispatches(db, taskId, round, since);
  const writes = dispatches.filter(dispatch => !dispatch.review);
  const writeRuns = runs.filter(run => !run.review);
  const executorVendors = [...new Set([lead, ...writes.flatMap(write => JSON.parse(write.vendors) as string[])])];
  if (writeRuns.some(run => !writes.some(dispatch => dispatch.orderId === run.orderId))) executorVendors.push('');
  const writtenAt = [...writes, ...writeRuns].reduce((at, run) => Math.max(at, run.at), lastAutopilotWrite(db, taskId, round));
  const has = (name: string) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE name=? AND type='table'").get(name);
  const prefix = `${session?.id}:${request?.batchId ?? request?.requestId}:%`;
  const matches = (table: string, what: string) => has(table) && !!db.prepare(`SELECT 1 FROM ${table} WHERE round LIKE ? AND ${what} LIMIT 1`).get(prefix);
  const codeChanged = writtenAt > 0 || matches('agent_round_checks', 'changed=1') || matches('agent_round_path_edits', '1=1');
  const artifactPaths = new Map<string, string>();
  const checkedArtifacts = new Map<string, ReturnType<typeof captureArtifactVersion>>();
  const reviewRuns = runs.filter(run => run.review && run.current).sort((a, b) => b.at - a.at || b.id - a.id);
  const forOrder = (orderId?: number): ReviewFacts => {
    const candidates = reviewRuns.filter(run => orderId === undefined || run.orderId === orderId);
    const review = candidates.find(run => run.result && reviewBinding(db, run.orderId, run.run));
    const binding = review && reviewBinding(db, review.orderId, review.run);
    const dispatch = binding && dispatches.find(row => row.id === binding.dispatchId);
    if (!review || !binding || !dispatch) {
      const unverified = candidates.some(run => !reviewBinding(db, run.orderId, run.run))
        || orders.some(order => (orderId === undefined || order.id === orderId) && reviewRejected(db, order.id, since));
      return { passed: false, executorVendors, afterLastWrite: false, unverified };
    }
    if (review.result !== 'pass') return { passed: false, executorVendors, afterLastWrite: false };
    let artifactMatches = !codeChanged;
    if (codeChanged && review.workdir) {
      const workdir = review.workdir;
      if (!artifactPaths.has(workdir)) {
        try { artifactPaths.set(workdir, realpathSync(workdir)); }
        catch { artifactPaths.set(workdir, workdir); }
      }
      const key = artifactPaths.get(workdir)!;
      if (!checkedArtifacts.has(key) && checkedArtifacts.size < 4) checkedArtifacts.set(key, captureArtifactVersion(workdir, true));
      const artifact = checkedArtifacts.get(key);
      artifactMatches = !!artifact && !artifact.artifactReason && artifact.artifactVersion === dispatch.artifact;
    }
    return { passed: true, reviewerVendor: modelMaker(binding.model) ?? undefined, executorVendors,
      afterLastWrite: binding.startedAt > writtenAt && artifactMatches };
  };
  const required = [...new Set([...writes.map(write => write.orderId), ...writeRuns.map(run => run.orderId)])];
  const reviews = (required.length ? required.map(forOrder) : [forOrder()]);
  const evidence = reportEvidencePage(reportText, cwd, true);
  return { round, steps, codeChanged, ...(evidence ? { evidencePage: redact(evidence) } : {}),
    review: reviews[0]!, additionalReviews: reviews.slice(1) };
}

export function judgeAcceptance(facts: AcceptanceFacts): Verdict {
  const missing: Missing[] = [];
  if (!facts.steps.length) missing.push('no-plan');
  for (const step of facts.steps) {
    if (step.state === 'open') missing.push(`open-step:${step.n}`);
    if (step.state === 'done' && step.proof !== 'check' && step.proof !== 'evidence') missing.push(`unverified-step:${step.n}`);
  }
  for (const review of [facts.review, ...(facts.additionalReviews ?? [])]) {
    if (!review.passed) missing.push(review.unverified ? 'review-unverified' : 'no-review');
    else {
      const { reviewerVendor, executorVendors, afterLastWrite } = review;
      if (!reviewerVendor || executorVendors.some(vendor => !vendor || vendor === reviewerVendor)) missing.push('review-not-independent');
      if (!afterLastWrite) missing.push('review-stale');
    }
  }
  if (facts.codeChanged && !facts.evidencePage) missing.push('evidence');
  return missing.length ? { passed: false, missing: [...new Set(missing)] } : { passed: true };
}
