import { isAbsolute } from 'node:path';
import type { Lane, ModelSeat, Roster } from './types.ts';

export const SELF_PICK = '没有可用的别家座位，按 heya task self 自己做';
export type WorkCandidate = { seat: string; reason: string };
export type WorkExclusion = { seat: string; label: string; reason: string };
export type WorkPick = { candidates: WorkCandidate[]; excluded: WorkExclusion[]; message: string; continued?: boolean };
export const workLane = (need: string[], review: boolean): Lane => review ? 'review' : need.includes('write') ? 'write' : 'draft';
export const validPickDir = (dir: unknown): dir is string => typeof dir === 'string' && isAbsolute(dir) && dir.length <= 2000 && !/[\p{Cc}]/u.test(dir);
export function pickArgs(args: readonly string[]): Record<string, unknown> | undefined {
  const result: Record<string, unknown> = { action: 'pick' };
  for (let i = 0; i < args.length; i++) {
    const key = ({ '--order': 'order', '--need': 'need', '--review': 'review', '--dir': 'dir', '--no-net': 'noNet' } as Record<string, string>)[args[i]!];
    if (!key || Object.hasOwn(result, key)) return;
    if (key === 'review' || key === 'noNet') { result[key] = true; continue; }
    const value = args[++i]; if (!value) return;
    if (key === 'order') { if (!/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(Number(value))) return; result.order = Number(value); }
    else if (key === 'dir') { if (!validPickDir(value)) return; result.dir = value; }
    else { if (!/^[a-z]+(?:,[a-z]+)*$/.test(value)) return; result.need = value.split(','); }
  }
  return result;
}

// Why a named capability is missing, in the owner's words. socket/screenshot
// are only ever proven by the seat row itself; image is inferred in work-capabilities.
const capabilityGap = (need: string): string => ({ socket: '没有座位声明能跑本地 socket 测试', screenshot: '没有座位声明能截图' } as Record<string, string>)[need]
  ?? `所需能力不具备或未核实：${need}`;
const reviewGap = (seat: ModelSeat, writerMaker: string | null | undefined): string | undefined => {
  if (!writerMaker) return '评审要先 heya task order --run 登记执行座位';
  if (!seat.maker) return '评审须与工作单执行异厂商（座位厂商未核实）';
  if (seat.maker === writerMaker) return '评审须与工作单执行异厂商（同厂商）';
};
// Reason groups for the message. Empty picks name the first few seats with their
// labels (seat names are mostly agent-<hash>); non-empty picks only count them.
function exclusionText(excluded: WorkExclusion[], detailed: boolean): string {
  const groups = new Map<string, WorkExclusion[]>();
  for (const item of excluded) groups.set(item.reason, [...groups.get(item.reason) ?? [], item]);
  if (!groups.size) return '';
  const parts = [...groups].map(([reason, items]) => {
    if (!detailed) return `${reason} ${items.length}`;
    const names = items.slice(0, 3).map(item => item.label && item.label !== item.seat ? `${item.label}（${item.seat}）` : item.seat);
    return `${reason} ${items.length} 个（${names.join('、')}${items.length > 3 ? ' 等' : ''}）`;
  });
  return detailed ? `排除原因：${parts.join('；')}。` : `已排除 ${excluded.length} 个座位（${parts.join('、')}）`;
}

// The order comes from the one selector (pick.ts resolveLane / taskLaneChoice). This function only
// applies current evidence: unusable seats are skipped and listed with why, appends go back to the
// same executor, and a second failure on the same acceptance moves to the next seat in that order.
export function pickWork(input: { roster: Roster; lane: Lane; order: string[]; need: string[]; review: boolean; crossVendor: boolean;
  by?: 'named' | 'rule' | 'page'; writerMaker?: string | null; previous?: { seat: string; failures: number };
  blocked?(seat: ModelSeat): string | undefined; capable(seat: ModelSeat, need: string): boolean; failed?: ReadonlySet<string>;
  // Seat health from aiw's state: seat or dispatch name -> reason it is skipped.
  health?: ReadonlyMap<string, string>; environmentUnmet?(seat: ModelSeat): readonly string[] }): WorkPick {
  const { roster, previous } = input, lane = input.lane;
  const nameOf = (seat: ModelSeat) => seat.dispatchNames?.[lane] ?? seat.seat;
  const find = (name: string) => roster.models.find(s => !s.compatibilityOnly && (s.seat === name || nameOf(s) === name))
    ?? roster.models.find(s => s.seat === name || nameOf(s) === name);
  const broken = (seat: ModelSeat) => input.failed?.has(seat.seat) || input.failed?.has(nameOf(seat)) || seat.state === 'error';
  const hard = (seat: ModelSeat): string | undefined => {
    const health = input.health?.get(seat.seat) ?? input.health?.get(nameOf(seat));
    if (health) return health;
    if (seat.paused || seat.state === 'paused' || roster.sources.find(s => s.id === seat.source)?.paused) return '已暂停或停用';
    if (seat.dispatchable === false || seat.dispatchNames && !seat.dispatchNames[lane]) return '不能派到该座位';
    if (broken(seat)) return '额度或运行出错，当前不可用';
    const blocked = input.blocked?.(seat); if (blocked) return blocked;
    const missing = input.need.filter(need => !input.capable(seat, need));
    if (missing.length) return missing.map(capabilityGap).join('；');
    if (input.review && input.crossVendor) return reviewGap(seat, input.writerMaker);
  };
  const ordered: ModelSeat[] = [], excluded: WorkExclusion[] = [];
  for (const name of input.order) {
    const seat = find(name);
    if (!seat) excluded.push({ seat: name, label: name, reason: '未登记' });
    else if (!ordered.includes(seat)) ordered.push(seat);
  }
  const usable: ModelSeat[] = [];
  for (const seat of ordered) {
    const reason = hard(seat);
    if (reason) excluded.push({ seat: nameOf(seat), label: seat.label || seat.seat, reason }); else usable.push(seat);
  }
  const previousModel = previous && find(previous.seat);
  let candidates = usable, continued = false;
  let reason = input.by === 'named' ? '按老板点名派单' : input.by === 'rule' ? '按派单规则' : '按 Agent 页的分工顺序';
  if (previousModel && previous!.failures >= 2) {
    const index = ordered.indexOf(previousModel);
    candidates = usable.filter(seat => ordered.indexOf(seat) > index);
    reason = candidates.length ? '同一条验收两次不过，换到顺序里的下一个；带上前一位运行目录的输出笔记'
      : '同一条验收两次不过，顺序里没有下一个可用座位';
  } else if (previousModel && usable.includes(previousModel)) {
    candidates = [previousModel, ...usable.filter(seat => seat !== previousModel)];
    continued = true; reason = '追加交回同一执行座位，并附上上次运行输出';
  } else if (previousModel) {
    // Onward only: a seat before it may be one this piece already moved away from.
    const index = ordered.indexOf(previousModel);
    candidates = usable.filter(seat => ordered.indexOf(seat) > index);
    reason = candidates.length ? '上次执行不可用，换到顺序里的下一个' : '上次执行不可用，顺序里没有下一个可用座位';
  }
  // Sort only inside the range permitted by the existing history and filters,
  // before the three-seat limit (a fourth seat may satisfy the environment).
  if (input.environmentUnmet) {
    const missing = new Map(candidates.map(seat => [seat, input.environmentUnmet!(seat)]));
    const ready = candidates.filter(seat => !missing.get(seat)!.length), pending = candidates.filter(seat => missing.get(seat)!.length);
    if (ready.length && pending.length) {
      const first = candidates[0];
      candidates = [...ready, ...pending];
      if (candidates[0] !== first) {
        if (continued) reason = '原计划追加交回同一执行座位，并附上上次运行输出';
        continued = false;
        reason += `；${nameOf(first!)} 缺少验收环境：${missing.get(first!)!.join('、')}；优先满足验收环境的可用座位`;
      }
    }
  }
  const names = candidates.slice(0, 3).map(seat => nameOf(seat));
  if (names.length) {
    const summary = exclusionText(excluded, false);
    return { candidates: names.map((seat, index) => ({ seat, reason: index === 0 ? reason : '按顺序的备选座位' })), excluded,
      message: summary ? `${reason}；${summary}` : reason, continued };
  }
  // Review without a registered execution cannot know the writer's vendor; say
  // which command registers it instead of looking like「没有可用座位」.
  const missingExecution = input.review && input.crossVendor && !input.writerMaker ? '评审要先 heya task order --run 登记执行座位。' : '';
  const stuck = previousModel && !continued ? `${reason}。` : '';
  const said = exclusionText(excluded, true);
  return { candidates: [], excluded, message: `${missingExecution}${stuck}${SELF_PICK}${said ? `。${said}` : ''}`, continued };
}
