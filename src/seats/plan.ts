// Seats made from accounts ( stage 2, docs/proposals/friend-multi-ai.md 第 2 节; decisions
// ///): a config with accounts and no `seats` of its own gets its seats, its
// dispatch order and its main seat from them, the same every time for the same accounts.
// One account can make two seats (a subscription's large and small model), so dispatch goes
// by seats, not accounts. Only the raw config changes, in memory: config.json is never
// written, and a config with seats of its own (the owner's) is left exactly as it is.
//
// No seat is scored: the Agent page order is the answer, and the default order here
// follows the accounts themselves (main first, then the order they were added).
import { ACCOUNT_NAME } from '../config/accounts.ts';

export type Work = 'write' | 'review' | 'draft';
// A subscription's small model, its second seat: cheap work that does not need the large one.
const SMALL_CLAUDE = 'claude-haiku-5-5';

type RawAccount = { kind?: unknown; label?: unknown; disabled?: unknown; agent?: unknown; smallModel?: unknown };
type Planned = { name: string; account: string; agent: 'claude' | 'codex'; vendor: string; model?: string; effort?: unknown; small: boolean; main: boolean; order: number };
export type SeatPlan = { seats: Record<string, Record<string, unknown>>; seatRoles: Record<Work, string[]>; main: string };

const object = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
const agentOf = (account: RawAccount): 'claude' | 'codex' | undefined =>
  account.kind === 'claude' ? 'claude' : account.kind === 'chatgpt' ? 'codex' : account.kind === 'api' && (account.agent === 'claude' || account.agent === 'codex') ? account.agent : undefined;
// Who is behind it: a relay's maker cannot be told, so it is never「another maker」(第 2 节).
const vendorOf = (name: string, account: RawAccount) => account.kind === 'api' ? `api:${name}` : String(account.kind);
const SEAT_LABEL = 40;
const smallName = (name: string) => `${name.slice(0, 32 - '-small'.length)}-small`;

// The seats of these accounts; undefined when they make fewer than two (nothing to dispatch
// to: such a config stays as it is) or the config is not one to plan for.
export function planSeats(raw: Record<string, unknown>): SeatPlan | undefined {
  const accounts = object(raw.accounts), agent = object(raw.agent);
  if (!accounts || raw.seats !== undefined || raw.seatRoles !== undefined || !agent || typeof agent.account !== 'string') return undefined;
  const mainAccount = agent.account;
  const planned: Planned[] = [];
  for (const [name, value] of Object.entries(accounts)) {
    const account = object(value) as RawAccount | undefined;
    if (!account || !ACCOUNT_NAME.test(name)) continue;
    const kind = agentOf(account);
    if (!kind) continue;
    const main = name === mainAccount, order = planned.length;
    const model = main && typeof agent.model === 'string' ? agent.model : undefined;
    planned.push({ name, account: name, agent: kind, vendor: vendorOf(name, account), ...(model === undefined ? {} : { model }),
      ...(main && agent.effort !== undefined ? { effort: agent.effort } : {}), small: false, main, order });
    const small = account.kind === 'claude' ? SMALL_CLAUDE : account.kind === 'api' && typeof account.smallModel === 'string' && account.smallModel !== model ? account.smallModel : undefined;
    if (small !== undefined) planned.push({ name: smallName(name), account: name, agent: kind, vendor: vendorOf(name, account), model: small, small: true, main: false, order });
  }
  // An account's own seat comes first: a small seat whose name another account has is left out.
  const names = new Set(planned.filter(seat => !seat.small).map(seat => seat.name));
  const seats = planned.filter(seat => !seat.small || (!names.has(seat.name) && names.add(seat.name)));
  const main = seats.find(seat => seat.main);
  if (seats.length < 2 || !main) return undefined;
  // The main seat first, then the accounts in the order they were added; no model is scored.
  const rank = (first: (seat: Planned) => number = () => 0) => seats.filter(seat => object(accounts[seat.account])?.disabled !== true).sort((a, b) =>
    first(a) - first(b) || Number(b.main) - Number(a.main) || a.order - b.order || Number(a.small) - Number(b.small)).map(seat => seat.name);
  // Review: another maker first, which sees what the main one misses; a relay is no other maker.
  const otherMaker = (seat: Planned) => seat.vendor !== main.vendor && !seat.vendor.startsWith('api:') ? 0 : 1;
  const seatRoles: Record<Work, string[]> = {
    write: rank().filter(name => !seats.find(seat => seat.name === name)!.small),
    review: rank(otherMaker).filter(name => name !== main.name),
    draft: rank(seat => seat.small ? 0 : 1),
  };
  const table: SeatPlan['seats'] = {};
  for (const seat of seats) {
    const label = String(object(accounts[seat.account])!.label ?? seat.account);
    // The model names itself; the label keeps 40 (codex-sol).
    const tail = ` · ${[...(seat.model ?? '默认模型')].slice(0, 24).join('')}`;
    table[seat.name] = { adapter: seat.agent, label: [...label].slice(0, SEAT_LABEL - [...tail].length).join('') + tail, private: true, cost: 'paid', account: seat.account,
      ...(seat.model === undefined ? {} : { model: seat.model }), ...(seat.effort === undefined ? {} : { effort: seat.effort }) };
  }
  return { seats: table, seatRoles, main: main.name };
}

// The raw config with its planned seats, for readConfig, once dispatch can run here: then
// `dispatch` names aiw's seat table and state heya keeps for it (src/seats/runtime.ts). The
// main agent moves onto its seat: its model and effort go with it.
// aiwCommand: runtime/bin/aiw, by its full path: a login shell's profile may rebuild PATH
// (codex-sol); the guard reads a dispatch by the program's basename.
// In memory only: a hand-written config cannot opt into engine dispatch.
export const PLANNED_SEATS = Symbol('planned seats');
export function withPlannedSeats(raw: Record<string, unknown>, dispatch: false | { aiwConfig: string; aiwState: string; aiwCommand: string }): Record<string, unknown> {
  const plan = dispatch ? planSeats(raw) : undefined;
  if (!plan || !dispatch) return raw;
  const { kind: _, model: __, effort: ___, account: ____, ...agent } = object(raw.agent)!;
  const app = object(raw.app);
  const note = `派单时 aiw 写完整路径 \`${dispatch.aiwCommand}\`（这台 Mac 的 aiw 在 Heya 里，不在 PATH 上），例如 \`${dispatch.aiwCommand} <座位> <目录> <超时秒> <说明文件>\`。`;
  const instructions = typeof agent.instructions === 'string' ? `${agent.instructions.trim()}\n\n${note}` : note;
  return { ...raw, [PLANNED_SEATS]: true, seats: plan.seats, seatRoles: plan.seatRoles, aiwConfig: dispatch.aiwConfig, agent: { ...agent, seat: plan.main, instructions },
    ...(app ? { app: { aiwState: dispatch.aiwState, ...app } } : {}) };
}
