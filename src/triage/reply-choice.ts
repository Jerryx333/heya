import type { Store } from '../store/index.ts';
import { triageEvent, type NewProposal } from '../store/triage.ts';
import { eventNumber } from './github.ts';
import { proposalCardText } from './proposals.ts';
import type { TriageEvent } from './types.ts';

const PREFIX = 'watch:triage-reply:';

export function replyChoices(store: Store, event: TriageEvent, outlet: string, ttl: number, now: number): string {
  return store.createAgentQuestion({ callId: PREFIX + event.id, logical: 'triage:reply', destination: outlet, kind: 'ask',
    questions: [{ question: `${event.url}\n未生成回复草稿。要怎么处理？`, multiSelect: false,
      options: [{ label: '开任务处理' }, { label: '关闭', description: '只关闭问题，不发表评论' }, { label: '略过' }] }] }, ttl, now).id;
}

export function settleReplyChoices(store: Store, now: number, ttl: number, outlet: string): void {
  for (const row of store.prepare("SELECT id,callId FROM agent_questions WHERE status='answered' AND callId LIKE ?").all(PREFIX + '%')) {
    const id = String(row.id), key = `triage:reply-choice:${id}`;
    if (store.readMetadata(key)) continue;
    const q = store.agentQuestion(id)!;
    const e = triageEvent(store, Number(String(row.callId).slice(PREFIX.length)));
    const choice = q.answers[0]?.selected[0];
    store.transaction(() => {
      store.metadata(key, true);
      if (!e || q.expiresAt <= now || (choice !== 0 && choice !== 1)) return;
      const p: NewProposal = { eventId: e.id, kind: choice === 1 ? 'close' : 'open-task', trial: false,
        args: { repo: e.repo, number: eventNumber(e), ...(choice === 0 ? { role: 'fix' } : {}) } };
      const proposal = store.proposalCreate(p, proposalCardText(p, e), q.expiresAt - now, now, outlet);
      // An explicit owner selection authorizes this exact proposal. The normal
      // publisher still checks its digest, expiry, repository and target.
      const owner = store.eventOutlets?.ownerUserId;
      if (!owner || !store.decideApproval(proposal.approvalId, 'approve', owner, owner, now, undefined, outlet === 'app' ? 'app' : 'discord'))
        throw new Error('Unable to settle owner selection');
      store.triageAdvance(e.id, 'done', { state: 'done', outcome: { kind: 'card', proposalId: proposal.id } }, now);
    });
  }
}
