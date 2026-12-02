import type { DatabaseSync } from 'node:sqlite';
import { handoffCommand } from './handoff.ts';
import { reportEnd } from './report-end.ts';
import { cardApprovalOnly, ownerParagraph, reportParts } from './report-parts.ts';
import { effectiveStoredDestination, type TaskDestination } from '../store/task-destinations.ts';
import { redact } from '../security/redact.ts';
import { say } from '../l10n/index.ts';
import { handoffRequest } from '../store/task-handoff-reports.ts';

// What a report says it did with this round (): 收工 is done; a line opening with
// 要你定 / 问你 is ask; 要你做, or a 交给 Heya not pressed, is do; an unfinished schedule of its
// own is external. Only used when the task did not say so with `heya task end`.
export type DestinationSignals = { done?: boolean; asks?: boolean; does?: boolean; scheduled?: boolean; background?: boolean; reportAt?: number; askItem?: string; doItem?: string; handoffItem?: string };

// Need first: a report that asks the owner never hides that behind a 收工 line.
export function recognizedDestination(s: DestinationSignals): TaskDestination | undefined {
  if (s.asks) return 'ask';
  if (s.does) return 'do';
  if (s.scheduled) return 'external';
  if (s.done) return 'done';
  return undefined;
}

// What the latest report says on its own, read from the same words the task page shows
// (reportParts, reportEnd). A 交给 Heya that was already pressed asks nothing of the owner.
export function reportSignals(db: DatabaseSync, taskId: number, requestId: string, content: string, scheduled: boolean, reportAt: number, includeCard = false): DestinationSignals {
  const ended = reportEnd(reportParts(taskId, content)[0]);
  const handoff = handoffCommand(ended.text);
  const sent = handoff ? handoffRequest(db, `report:${requestId}`) : undefined;
  const handedOff = !!sent && (db.prepare('SELECT 1 FROM accepted_requests WHERE requestId=?').get(sent) !== undefined
    || db.prepare('SELECT 1 FROM agent_requests WHERE requestId=?').get(sent) !== undefined);
  const handoffItem = handoff && !handedOff ? say().taskYouPressHandoff : undefined;
  let askItem = ownerParagraph(ended.text, 'ask', undefined, includeCard);
  let doItem = ownerParagraph(ended.text, 'do');
  if (includeCard && !askItem && !doItem && !handoffItem) {
    askItem = ownerParagraph(ended.text, 'ask');
    doItem = ownerParagraph(ended.text, 'do', undefined, false);
  }
  return {
    reportAt, askItem, doItem,
    handoffItem,
    done: ended.done === true,
    asks: !!askItem,
    does: !!doItem || (!!handoff && !handedOff),
    scheduled,
  };
}

export type EffectiveDestination = { destination: TaskDestination; source: 'task' | 'text'; item?: string; at?: number; unbacked?: true; inferredItem?: true; approvalOnly?: true };

// The destination that counts: what the task reported, else what its report plainly says.
// A done or an external the command reported, while the report still asks, leaves the ask
// standing (an owner must not lose a question to a hurried command).
export function effectiveDestination(db: DatabaseSync, taskId: number, signals: DestinationSignals, now = Date.now()): EffectiveDestination | undefined {
  const explicit = effectiveStoredDestination(db, taskId, signals.scheduled === true, signals.background === true, now);
  const mentioned = recognizedDestination(signals);
  const textItem = mentioned === 'ask' ? signals.askItem : mentioned === 'do' ? signals.doItem ?? signals.handoffItem : undefined;
  const approvalOnly = !!textItem && cardApprovalOnly(textItem);
  const explicitApproval = !!explicit && (explicit.destination === 'ask' || explicit.destination === 'do')
    && cardApprovalOnly(explicit.item);
  const ownerTextWins = explicit && textItem && !approvalOnly && (explicit.destination === 'done' || explicit.destination === 'external'
    || explicitApproval && (signals.reportAt ?? 0) >= explicit.at);
  if (!explicit || ownerTextWins) {
    return mentioned ? { destination: mentioned, source: 'text', ...(textItem ? { item: ownerItem(textItem), inferredItem: true, ...(approvalOnly ? { approvalOnly: true } : {}) } : {}) } : undefined;
  }
  if (explicit.destination === 'ask' || explicit.destination === 'do') {
    const declared = explicit.item.trim();
    if (signals.reportAt === undefined) return { destination: explicit.destination, source: 'task', item: declared, at: explicit.at, ...(explicitApproval ? { approvalOnly: true } : {}) };
    const reportItem = signals.reportAt >= explicit.at
      ? (explicit.destination === 'ask' ? signals.askItem : signals.doItem ?? signals.handoffItem) : undefined;
    const item = declared || reportItem;
    if (item) return { destination: explicit.destination, source: 'task', item: declared || ownerItem(item),
      at: explicit.at, ...(cardApprovalOnly(item) ? { approvalOnly: true } : {}), ...(!declared ? { inferredItem: true } : {}) };
    return { destination: signals.scheduled || signals.background ? 'external' : 'done', source: 'task',
      at: explicit.at, unbacked: true };
  }
  return { destination: explicit.destination, source: 'task', at: explicit.at };
}

export function ownerItem(item: string): string {
  const chars = Array.from(redact(item).replace(/\s+/g, ' ').trim());
  return chars.length > 120 ? chars.slice(0, 119).join('') + '…' : chars.join('');
}
