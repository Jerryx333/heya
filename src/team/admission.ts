import type { Store } from '../store/index.ts';
import { say } from '../l10n/index.ts';
import type { ModelSeat, Roster } from './types.ts';

// The pause state a roster row already carries (agent/account/model targets on an active catalog,
// or the old seat/source targets on a legacy roster built for the migration and old CLIs).
export function pausedSeats(_store: Pick<Store, 'db'>, roster: { models: Pick<ModelSeat, 'seat' | 'source'>[] }): Set<string> {
  return new Set(roster.models.filter(model => (model as ModelSeat).paused).map(model => model.seat));
}
// 点名、换人、重开是用户自己指定的，不按计费拦；heya 现在只按 Agent 页的顺序挑人。
// code: which refusal it is, for code to tell apart. reason: the same in Chinese, for a model to read (a
// guard's refusal); what Heya shows is said from the code (admissionWords), in its language.
export type AdmissionCode = 'missing' | 'paused' | 'locked';
export function admitAi(seat: string, ctx: { store: Store; roster: Roster; lock?: unknown }): { ok: true } | { ok: false; code: AdmissionCode; reason: string } {
  const model = ctx.roster.models.find(model => model.seat === seat);
  if (!model) return { ok: false, code: 'missing', reason: '没有这个 AI' };
  if (pausedSeats(ctx.store, ctx.roster).has(seat) || model.paused) return { ok: false, code: 'paused', reason: '已暂停' };
  const makers = (ctx.lock as { makers?: unknown } | undefined)?.makers;
  if (ctx.lock && (!Array.isArray(makers) || !model.maker || !makers.includes(model.maker))) return { ok: false, code: 'locked', reason: '不在这单锁定的厂商里' };
  return { ok: true };
}
export const admissionWords = (code: AdmissionCode): string =>
  code === 'missing' ? say().admissionMissing : code === 'paused' ? say().admissionPaused : say().admissionLocked;
