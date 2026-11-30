import type { RepoMeta } from './github.ts';
import type { JevVerdict } from './jev.ts';
import type { RawEvent, Scope, TriageEvent } from './types.ts';

export type Limits = { tasksPerHour: number; tasksPerDay: number; repoTasksPerHour: number; repoTasksPerDay: number;
  cardsPerHour: number; jevPerHour: number; burst: { events: number; minutes: number } };
export type Policy = { owner: string; ignoreAuthors: string[]; ownerAuthored: 'ignore' | 'triage';
  repoOverrides: Record<string, { ownerAuthored?: 'ignore' | 'triage' }>; minConfidence: number; limits: Limits };
export type Counts = { tasksLastHour: number; tasksToday: number; repoTasksLastHour: number; repoTasksToday: number;
  cardsLastHour: number; jevLastHour: number; repoEventsRecent: number; openTaskForWorkflow?: number };
export type Action =
  | { kind: 'ignore'; reason: string }
  | { kind: 'start-task'; role: 'fix' | 'review' }
  | { kind: 'join-task'; taskId: number }
  | { kind: 'card'; card: 'reply-draft' | 'open-task?' | 'unclassified' | 'digest' }
  | { kind: 'hold'; reason: 'quota' | 'paused' | 'burst'; until: number };

export function screen(e: RawEvent, meta: RepoMeta, p: Policy): { scope: Scope; reason: string } {
  if (e.kind !== 'ci') {
    const author = e.author.toLowerCase();
    if (e.authorIsBot || author.endsWith('[bot]') || p.ignoreAuthors.some(name => name.toLowerCase() === author))
      return { scope: 'ignore', reason: 'bot or ignored author' };
    if (author === p.owner.toLowerCase() &&
      (p.repoOverrides[e.repo.toLowerCase()]?.ownerAuthored ?? p.ownerAuthored) === 'ignore')
      return { scope: 'ignore', reason: 'owner authored' };
  }
  if (meta.archived || meta.fork || meta.ownerType !== 'User' || meta.owner.toLowerCase() !== p.owner.toLowerCase())
    return { scope: 'ignore', reason: 'repository outside allowed scope' };
  return meta.private ? { scope: 'auto', reason: 'owned private repository' } : { scope: 'ask-first', reason: 'public repository' };
}

export function decide(e: TriageEvent, scope: Scope, verdict: JevVerdict | null, c: Counts, p: Policy, paused: boolean, now: number): Action {
  if (scope === 'ignore') return { kind: 'ignore', reason: 'rule gate' };
  const l = p.limits;
  const hold = (reason: 'quota' | 'paused'): Action => ({ kind: 'hold', reason, until: now + 60_000 });
  const card = (card: Extract<Action, {kind: 'card'}>['card']): Action =>
    c.cardsLastHour >= l.cardsPerHour ? hold('quota') : { kind: 'card', card };
  if (paused) return hold('paused');
  if (verdict?.ok && verdict.confidence >= p.minConfidence && verdict.category === 'ignore') return { kind: 'ignore', reason: 'Jev ignored' };
  if (c.repoEventsRecent > l.burst.events) return card('digest');
  if (!verdict?.ok || verdict.confidence < p.minConfidence) return card('unclassified');
  const role = verdict.category;
  if (role === 'reply_close') return e.kind === 'issue' ? card('reply-draft') : card('unclassified');
  if ((role === 'review' && e.kind !== 'pr') || (role === 'fix' && e.kind === 'pr')) return card('unclassified');
  if (scope === 'ask-first') return card('open-task?');
  if (e.kind === 'ci' && c.openTaskForWorkflow !== undefined) return { kind: 'join-task', taskId: c.openTaskForWorkflow };
  if (c.tasksLastHour >= l.tasksPerHour || c.tasksToday >= l.tasksPerDay ||
      c.repoTasksLastHour >= l.repoTasksPerHour || c.repoTasksToday >= l.repoTasksPerDay) return hold('quota');
  return role === 'fix' || role === 'review' ? { kind: 'start-task', role } : { kind: 'ignore', reason: 'Jev ignored' };
}
