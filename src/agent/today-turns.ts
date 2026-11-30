import type { Interval } from './today.ts';

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => v !== null && typeof v === 'object' && !Array.isArray(v) ? v as Obj : {};
type OpenTurn = { start: number; last: number; reply: number | null; id: string | null };
export type TodayTurns = { turns: Interval[]; open: OpenTurn | null; from: number; kind: 'claude' | 'codex'; lastUser: string | null };
export const newTodayTurns = (kind: 'claude' | 'codex', from: number): TodayTurns => ({ turns: [], open: null, from, kind, lastUser: null });
function finish(state: TodayTurns, end: number): void {
  if (state.open && end > state.open.start && end > state.from) state.turns.push({ start: state.open.start, end });
  state.open = null;
}

// 只留时间与轮 ID。工具输入/输出、正文、token 和模型名都不进缓存。
export function todayTurnLine(state: TodayTurns, value: unknown): void {
  const e = obj(value), p = obj(e.payload), m = obj(e.message);
  const at = typeof e.timestamp === 'string' ? Date.parse(e.timestamp) : NaN;
  if (!Number.isFinite(at) || e.isSidechain === true || e.isMeta === true || e.isCompactSummary === true) return;
  if (state.kind === 'codex') {
    if (e.type === 'event_msg' && p.type === 'task_started') {
      const id = typeof p.turn_id === 'string' ? p.turn_id : null;
      if (state.open && id && state.open.id === id) return;
      if (state.open) finish(state, Math.min(at, state.open.last));
      state.open = { start: at, last: at, reply: null, id };
    } else if (e.type === 'event_msg' && (p.type === 'task_complete' || p.type === 'turn_aborted')) {
      if (!state.open || (typeof p.turn_id === 'string' && state.open.id && p.turn_id !== state.open.id)) return;
      finish(state, at);
    } else if (state.open) state.open.last = Math.max(state.open.last, at);
    return;
  }
  if (e.type === 'user') {
    const content = m.content;
    const prompt = typeof content === 'string' ? content.trim().length > 0
      : Array.isArray(content) && content.some(c => ['text', 'image'].includes(String(obj(c).type)))
        && !content.some(c => obj(c).type === 'tool_result');
    if (prompt) {
      const id = typeof e.uuid === 'string' ? e.uuid : null;
      if (id && state.lastUser === id) return;
      if (state.open) finish(state, Math.min(at, state.open.reply ?? state.open.last));
      state.lastUser = id; state.open = { start: at, last: at, reply: null, id };
    } else if (state.open) state.open.last = Math.max(state.open.last, at);
  } else if (e.type === 'assistant' && state.open) {
    state.open.last = Math.max(state.open.last, at); state.open.reply = at;
  } else if (e.type === 'system' && e.subtype === 'turn_duration') {
    if (!state.open) return;
    const duration = e.durationMs;
    // duration 校准起点；结束仍是最后回复，避免 Stop/记账延迟变成工作时间。
    const end = state.open.reply ?? at;
    if (typeof duration === 'number' && Number.isFinite(duration) && duration > 0) state.open.start = Math.max(state.open.start, end - duration);
    finish(state, end);
  } else if (state.open) state.open.last = Math.max(state.open.last, at);
}

export function todayTurnIntervals(state: TodayTurns, now: number, active: boolean): { turns: Interval[]; incomplete: boolean } {
  const turns = state.turns.filter(t => t.start < now).map(t => ({ start: t.start, end: Math.min(t.end, now) }));
  const open = state.open;
  if (open && open.start < now) {
    const end = active ? now : Math.min(now, open.last);
    if (end > open.start) turns.push({ start: open.start, end });
  }
  return { turns, incomplete: !!open && !active && open.reply === null && open.last > state.from };
}
