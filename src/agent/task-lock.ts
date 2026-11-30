import { redirectTargets } from './shadow-act.ts';
import { homedir } from 'node:os';
import { personalDirectory, personalHome } from './personal.ts';
import { habitsSupplement } from './habits.ts';
import { paragraphRenderer } from './paragraphs.ts';
import { heyaBin, repoSyncBin, repoSyncLine, composeTaskPrompt, taskRedLines, taskRuleIndex, taskAllowLine, HANDSOFF_WORK_LINE } from './task-paragraphs.ts';
import { callName } from './personal.ts';
import { say } from '../l10n/index.ts';
// Locked tasks: a task the owner opens in Heya for work only some
// model makers may see (government work that may only go to DeepSeek). The owner picks
// the lead seat and the makers; the lock is written once with the task and never changes.
// Every check on it goes through this file, so a new path asks one question: taskLock().
//
// Where the lock is enforced (docs/design/tasks.md「锁定任务」):
//   K1 the main session's queue: rows about a task are recorded, never sent (agent-requests.ts,; tested here)
//   K2 session start: a locked task's seat must be one of its makers' (session.ts), and no fallback seat (router.ts)
//   K3 tool calls: every tool call of a locked session goes to the daemon (hook-cli.ts), which refuses
//      dispatches outside the lock and commands that hand content elsewhere (lockedToolRefusal)
//   K4 exits to other models and to the main session: no small-model title, no handoff, no model review,
//      the main session's task list hides it, `heya task allow/send` refuse it
//   K5 batch readers: the daily review, `heya reflect`, `heya history` leave locked tasks out (lockedTaskIds)
import { basename } from 'node:path';
import type { Seat, SeatTable } from '../config/index.ts';
import type { Store } from '../store/index.ts';
import { taskLock } from '../store/task-locks.ts';
import { commandTexts } from './guard.ts';
import type { TaskAllow } from './tasks.ts';
// A maker is who serves the model (`seats.<name>.maker`): 'deepseek', 'openai', 'anthropic', 'qwen'.
export const MAKER = /^[a-z0-9][a-z0-9-]{0,31}$/;
export type TaskLock = { makers: readonly string[] };
const inLock = (lock: TaskLock, seat: Seat | undefined): boolean => !!seat?.maker && lock.makers.includes(seat.maker);
// Leads a task as it may lead any (tasks.ts parseTaskStart, switchTaskSeat): Claude Code or Codex.
// Shared (private:false) seats lead locked tasks too, consistent with:
// the xhz account pool is a private:false Claude Code seat that leads its own maker's lock.
const leads = (seat: Seat): boolean => seat.adapter === 'claude' || seat.adapter === 'codex';
// Dispatched to with `aiw <seat>`: aiw's own seats and Codex (aiw runs it too); a Claude Code seat
// here is a session heya starts (claude-opus, a local model, a relay), not one of aiw's.
const dispatched = (seat: Seat): boolean => seat.adapter !== 'claude';
// The seats a lock lets in: switched on, with a maker in the lock. A seat without a maker
// is never in (fails closed: a seat added later does not slip into old locked tasks).
export function lockSeats(lock: TaskLock, seats: SeatTable | undefined, disabled: ReadonlySet<string>): string[] {
  return Object.entries(seats ?? {}).filter(([name, seat]) => !disabled.has(name) && inLock(lock, seat)).map(([name]) => name);
}
// The seats a locked task may dispatch to: its allow (the roles the owner chose, or at the
// start every lock seat that aiw serves) within lockSeats. The only formula; the owner's
// words in the task never widen it, nor do the global dispatch order or `heya task allow`.
export function lockedDispatchSeats(lock: TaskLock, allow: TaskAllow | null, seats: SeatTable | undefined, disabled: ReadonlySet<string>): string[] {
  const named = new Set(Object.values(allow ?? {}).flatMap(value => typeof value === 'string' ? value.split('+') : []));
  return lockSeats(lock, seats, disabled).filter(name => named.has(name) && dispatched(seats![name]!));
}
// lockedDispatchSeats for the task as it is in the store now (the guard reads it on every call).
export function lockedSeats(store: Pick<Store, 'agentTask'>, id: number, lock: TaskLock, seats: SeatTable | undefined, disabled: ReadonlySet<string>): string[] {
  const allow = store.agentTask(id)?.allow;
  let parsed: TaskAllow | null = null;
  try { parsed = allow ? JSON.parse(allow) as TaskAllow : null; } catch { /* None: nothing to dispatch to. */ }
  return lockedDispatchSeats(lock, parsed, seats, disabled);
}

// The allow a locked task starts with when the owner named none: every lock seat aiw
// serves, in each role.
export function lockedDefaultAllow(lock: TaskLock, seats: SeatTable | undefined, disabled: ReadonlySet<string>): TaskAllow {
  const names = lockSeats(lock, seats, disabled).filter(name => dispatched(seats![name]!));
  const all = names.length ? names.join('+') : null;
  return { write: all, review: all, draft: all };
}
// An allow the owner named, kept to the lock: a seat outside it is dropped, not refused (the
// dispatch menu may still hold the seats of the last task).
export function lockedAllow(allow: TaskAllow, lock: TaskLock, seats: SeatTable | undefined, disabled: ReadonlySet<string>): TaskAllow {
  const keep = new Set(lockSeats(lock, seats, disabled).filter(name => dispatched(seats![name]!)));
  const role = (value: string | null) => { const names = (value ?? '').split('+').filter(name => keep.has(name)); return names.length ? names.join('+') : null; };
  return { write: role(allow.write), review: role(allow.review), draft: role(allow.draft) };
}

// POST /api/tasks `lock`: { makers: string[] }. Only the owner's New task (byOwner, via app)
// opens one; never a session (the main session's Claude has seen what it would write).
// The lead seat must be named, lead, be on and have a maker in the lock.
export function checkLockStart(value: unknown, seatName: unknown, seats: SeatTable | undefined, disabled: ReadonlySet<string>, byOwner: boolean):
  TaskLock | { error: 'lock' | 'lock-seat' | 'lock-owner' } {
  if (!byOwner) return { error: 'lock-owner' };
  if (value === null || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => key !== 'makers')) return { error: 'lock' };
  const makers = (value as { makers?: unknown }).makers;
  if (!Array.isArray(makers) || !makers.length || makers.length > 10 || makers.some(maker => typeof maker !== 'string' || !MAKER.test(maker))
    || new Set(makers).size !== makers.length) return { error: 'lock' };
  const known = new Set(Object.values(seats ?? {}).flatMap(seat => seat.maker ? [seat.maker] : []));
  if (makers.some(maker => !known.has(maker))) return { error: 'lock' };
  const lock = { makers: makers as string[] };
  const seat = typeof seatName === 'string' && seats && Object.hasOwn(seats, seatName) ? seats[seatName] : undefined;
  if (!seat || !leads(seat) || disabled.has(seatName as string) || !inLock(lock, seat)) return { error: 'lock-seat' };
  return lock;
}

// The seats Heya offers for a lock: makers with their seats, the lead ones apart.
export type LockChoice = { maker: string; label: string; lead: string[]; dispatch: string[] };
const MAKER_LABELS: Record<string, string> = { deepseek: 'DeepSeek', openai: 'OpenAI', anthropic: 'Anthropic', qwen: 'Qwen', moonshot: 'Kimi', zhipu: 'GLM', minimax: 'MiniMax', // 小浣熊账号池是「小浣熊」出
  xhz: '小浣熊', get bytedance() { return say().taskMakerDoubao; }, get tencent() { return say().taskMakerHunyuan; } };
export function lockChoices(seats: SeatTable | undefined, disabled: ReadonlySet<string>): LockChoice[] {
  const choices = new Map<string, LockChoice>();
  for (const [name, seat] of Object.entries(seats ?? {})) {
    if (!seat.maker || disabled.has(name)) continue;
    const choice = choices.get(seat.maker) ?? { maker: seat.maker, label: MAKER_LABELS[seat.maker] ?? seat.maker, lead: [], dispatch: [] };
    if (leads(seat)) choice.lead.push(name);
    if (dispatched(seat)) choice.dispatch.push(name);
    choices.set(seat.maker, choice);
  }
  return [...choices.values()];
}

// What a lock cannot stop, shown before the owner opens one and in the task (GET /api/tasks/lock).
export function lockNotice(): string[] {
  return [
    say().taskLockScope,
    say().taskLockBeforeTyping,
    say().taskLockIsolation,
  ];
}

// K2: a locked task's session may start on this seat only. Undefined when it may.
export function lockedSeatRefusal(lock: TaskLock | undefined, seatName: string | null, seat: Seat | undefined): string | undefined {
  if (!lock) return undefined;
  if (seatName && seat && leads(seat) && inLock(lock, seat)) return undefined;
  return `锁定的单只能由 ${lock.makers.join('、')} 的座位主导，${seatName ?? '没指定座位'} 不行`;
}

// Model command lines heya knows of: each reaches some maker's model by itself.
const MODEL_CLIS = new Set(['claude', 'codex', 'gemini', 'pi', 'ocs', 'ikaga', 'opencode', 'qoder', 'qodercli', 'llm', 'aider', 'ollama', 'cursor-agent', 'kimi', 'qwen', 'crush', 'goose', 'amp', 'droid', 'image-use', 'research', 'jev']);
import { classifyAiw } from './aiw-command.ts';
// Task-local commands and read-only help may run without exporting task content.
// Package runners fetch and run a CLI by its package (`npx @openai/codex`, `uvx llm`): any word
// naming a model CLI or its package refuses the call. Over-refusing a runner is fine.
const RUNNERS = new Set(['npx', 'pnpx', 'bunx', 'uvx', 'pipx', 'npm', 'pnpm', 'yarn', 'bun', 'uv', 'deno']);
const MODEL_PACKAGES = new Set(['claude-code', 'gemini-cli', 'qwen-code', 'opencode-ai', 'codex-cli', 'cursor-agent', 'kimi-cli', 'aider-chat', 'llm', 'goose-cli', 'crush']);
const packageName = (word: string) => word.replace(/^(?:npm:|jsr:)/, '').replace(/^@[^/]+\//, '').replace(/@[^@/]*$/, '').replace(/^--?[a-z-]+=/, '');
const runsModel = (argv: readonly string[]) => argv.slice(1).some(word => { const name = basename(packageName(word)); return MODEL_CLIS.has(name) || MODEL_PACKAGES.has(name); });
const HEYA_TASK_LOCAL = ['title', 'order', 'self', 'pick', 'tier', 'rules', 'end', 'plan'];
const HEYA_OK = (argv: readonly string[]) => argv[1] === 'where' || (argv[1] === 'task' && [...HEYA_TASK_LOCAL, '--help', '-h'].includes(argv[2] ?? ''));

// K3: a locked session's tool call. `aiw <seat> …` only to `dispatch` seats and with
// --no-fallback and --no-findings (aiw would otherwise move a failed run to another seat,
// or keep findings the main session triages); `aiw status|--help` pass. Refused: the other
// aiw commands (panel, map, flow, handoff, errand, triage, findings), the model CLIs heya
// knows, and heya itself except `heya where` and HEYA_TASK_LOCAL. A deny list: a command that
// reaches another maker's API some other way gets through (lockNotice says so).
// Undefined when the call may go on to the usual guard.
export function lockedToolRefusal(lock: TaskLock, dispatch: readonly string[], tool: string, input: Record<string, unknown>): string | undefined {
  const plain = (text: string) => text.replace(/["']/g, '').replace(/~/g, homedir());
  const protectedPath = (text: string) => {
    const value = plain(text);
    return /habits\.md|past-call-names/.test(value) || value.includes(personalDirectory());
  };
  const writes = (text: string) => redirectTargets(text).length > 0
    || /(?:^|[\s;&|])(?:tee|cp|mv)\s|\bsed\s+[^;&|]*-i/.test(text);
  if ((typeof input.command === 'string' && (protectedPath(input.command)
      || (writes(input.command) && [personalHome(), '$HEYA_HOME', '${HEYA_HOME}'].some(path => plain(input.command as string).includes(path)))))
    || (['Write', 'Edit'].includes(tool) && typeof input.file_path === 'string' && (protectedPath(input.file_path) || plain(input.file_path).startsWith(personalHome() + '/'))))
    return '锁定任务不能读写共享习惯、私人说明或历史称呼文件；这条没有执行';
  const command = input.command;
  if (typeof command !== 'string') return undefined;
  void tool;
  const texts = commandTexts(command);
  if (!texts) return '锁定的单里，命令要写得 heya 看得懂（不用嵌套、eval 之类），这条没有执行';
  const allowed = dispatch.length ? dispatch.join('、') : '无';
  for (const argv of texts) {
    if (!argv.length) continue;
    // A program heya cannot read from the line (a variable, eval or source of one) could be any of the below.
    if (/[$`]/.test(argv[0]!) || (['eval', 'source', '.'].includes(argv[0]!) && argv.slice(1).some(word => /[$`]/.test(word)))) return '锁定的单里，命令要写得 heya 看得懂（不用变量当命令、不 eval 变量），这条没有执行';
    const program = basename(argv[0]!);
    if (MODEL_CLIS.has(program) || (RUNNERS.has(program) && runsModel(argv))) return `这一单锁定为只用 ${lock.makers.join('、')}，不能直接调 ${program}；要派单用 aiw 点名能用的座位：${allowed}`;
    if (program === 'aiw') {
      const call = classifyAiw(argv);
      if (call?.kind === 'query' && call.locked) continue;
      if (call?.kind !== 'dispatch') return '锁定任务不能用这个派单入口；这条没有执行';
      const sub = call.seat;
      if (!dispatch.includes(sub)) return `这一单锁定为只用 ${lock.makers.join('、')}，不能派给 ${sub.slice(0, 40)}，能用的是：${allowed}`;
      if (call.chain && call.chain[0] !== sub) return '显式备用链首项必须与点名座位一致；这条没有执行';
      if (!call.flags.has('--no-fallback') || !call.flags.has('--no-findings')) return '锁定的单派单要带 --no-fallback --no-findings，免得失败时换到别家、或把记录留给别的会话';
      continue;
    }
    if (program === 'heya' || program === 'heya-aiw') {
      if (program === 'heya' && HEYA_OK(argv)) continue;
      return `锁定的单里只能用 heya where 和 heya task ${HEYA_TASK_LOCAL.join('/')}；开新任务、转给别的任务、记记忆、记决定、排定时、发网页都不行（会把内容带出这一单）`;
    }
  }
  return undefined;
}

// The first prompt's header of a locked task, instead of ownerTaskHead: the reply shows to the
// owner as it is; no 交给 heya, no decision/memory/schedule, no web publishing; dispatch flags.
export function lockedTaskHead(id: number, makers: readonly string[], dispatch: readonly string[], pickWhenDispatch = false): string[] {
  return [
    `[heya 任务 #${id}] 这是${callName()}在 Heya 里直接开的锁定任务（涉密，只允许 ${makers.join('、')} 的模型接触）；你的最终回复会原样显示在这个任务里给${callName()}看，不经过任何别的模型。`,
    ...taskRedLines(true), taskRuleIndex(true),
    '锁定优先：要换家评审先确认锁定范围内有合规的异厂商座位，缺就停在合入上线前。',
    '本单内容不得交给其他模型或会话。不要写「交给 heya：」，不要开新任务、不要往别的任务转话，不要记记忆、记决定、排定时，不要发布网页，不要用别家模型的命令行或接口（heya 会拦下已知的这些）。',
    pickWhenDispatch ? '先 heya task order，再 heya task pick 挑锁定厂商内的座位；派单仍须 --no-fallback --no-findings。' : dispatch.length
      ? `要派单只能派给：${dispatch.join('、')}，写成 \`aiw <座位> <目录> <超时秒> <说明文件> --no-fallback --no-findings\`；不用 aiw panel/map/flow。`
      : '这一单不派单，自己做。',
  ];
}

// A locked task's whole first prompt: the header, the owner's words, the repository's spec.
// `nameIt`: it names itself (no small model names a locked task).
export function lockedPrompt(id: number, prompt: string, lock: TaskLock, dispatch: readonly string[], spec: string | undefined, nameIt: boolean, peers: readonly string[], pickWhenDispatch = false, allow?: TaskAllow): string {
  const [head, ...rules] = lockedTaskHead(id, lock.makers, dispatch, pickWhenDispatch);
  const names = dispatch.join('+') || null;
  // No dispatch at all: the head already says 自己做, so no list line repeats it.
  return composeTaskPrompt(head!, prompt, spec, pickWhenDispatch || !dispatch.length ? undefined : taskAllowLine(allow ?? { write: names, review: names, draft: names }), [
    ...rules,
    pickWhenDispatch ? HANDSOFF_WORK_LINE : '',
    repoSyncLine(repoSyncBin, peers, true),
    ...(nameIt ? [`开工前跑一次 \`${heyaBin} task title "<标题>"\`，一句话，不超过 20 字；只起一次。`] : []),
    paragraphRenderer('task').extra('任务流程以刚报的档位为准。').trim().replace(/\n\n+/g, '\n'),
    habitsSupplement(true).trim(),
  ]);
}
// The title a locked task has until it names itself: Heya shows it, no model reads it (the main session gets LOCKED_TITLE).
export const lockedStandIn = (): string => say().taskLockedStandIn;
// How a locked task shows to the main session (`heya task list`): number and state only.
export const LOCKED_TITLE = '（锁定任务）';

// Whether task `id` is an unlocked child of `parent`'s: what the parent may answer on no word of the owner's.
export function parentOf(store: Store, id: unknown, parent: number): boolean {
  const child = typeof id === 'number' ? store.agentTask(id) : undefined;
  return child?.parent === parent && !taskLock(store.db, child.id);
}
