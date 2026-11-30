import { callName } from './personal.ts';
// What heya tells about a task's words that wait on a session still at work (router.ts).
import type { AgentRequest, AgentTask, Store } from '../store/index.ts';
import { taskLogical } from '../store/index.ts';
import { settingLine } from './provenance.ts';
import { taskReportText } from './tasks.ts';
import { currentPausedSeats, defaultLead } from '../team/context.ts';
import type { SeatTable } from '../config/index.ts';
// What a busy task was sent has waited this long: the main session hears once
// that nothing was lost or restarted, and that it goes in once the session is free.
// true when it was told now.
export function busyNotice(store: Store, noticed: Map<string, string>, task: AgentTask, queued: AgentRequest[], now: number, limit: number): boolean {
  const logical = taskLogical(task.id), source = `task-busy:${task.id}:${queued[0].requestId}`;
  const waited = now - queued[0].createdAt;
  if (noticed.get(logical) === source || waited < limit) return false;
  noticed.set(logical, source);
  const text = taskReportText(task, 'busy', `排给它的 ${queued.length} 条消息等了 ${Math.floor(waited / 60_000)} 分钟还没送进去：会话一直在忙（多半是后台子代理还在跑，或者它自己接着做了一轮），不是起不来。heya 不打断、也不重启它，等它空下来就按顺序送进去，不用重发。`);
  return store.reportAgentTask(source, [], task.id, text, 'answered', now, 'busy');
}

// The seat the next turn of `logical` runs on (router.ts send), and whether it is paused: its words wait.
export function nextSeatOf(store: Store, logical: string, mainSeat: string | undefined): string | undefined {
  const session = store.currentAgentSession(logical);
  return (/^task:\d+$/.test(logical) ? store.agentTask(Number(logical.slice(5)))?.seat : session?.pendingSeat ?? session?.seat ?? store.previousAgentOptions(logical)?.seat) ?? mainSeat ?? defaultLead(store);
}
export const seatPaused = (store: Store, seat: string | undefined, seats: SeatTable | undefined, disabled: ReadonlySet<string> | undefined): seat is string =>
  !!seat && currentPausedSeats(store, seats, disabled).has(seat);
// A task whose seat is paused: its words wait, the start clock not running, and the owner hears once per
// first waiting message why nothing starts. Before, the clock ran on and the task, on another Mac, was given up as
// that Mac being off. true when it was told now.
export function seatPausedNotice(store: Store, logical: string, queued: AgentRequest[], seat: string, now: number): boolean {
  const task = /^task:\d+$/.test(logical) ? store.agentTask(Number(logical.slice(5))) : undefined;
  if (!task || !queued.length) return false;
  const text = taskReportText(task, 'blocked', `这单要用的模型（${seat}）现在是暂停的，所以会话没有启动；排给它的 ${queued.length} 条消息先留着，没有丢。到 Heya 里恢复这个模型，或者给这单换一个模型，就会接着送进去，不用重发。`);
  return store.reportAgentTask(`task-seat-paused:${task.id}:${queued[0]!.requestId}`, [], task.id, text, 'answered', now, 'blocked');
}

// Send now on a task whose switch (another directory or model) waits on work still running there:
// the words go in to the session as it is, told why; movedTo is the new directory when that is the switch.
export function deferredSwitchNote(movedTo: string | undefined): string {
  return settingLine(`${callName()}点了立即发送。这个会话还有后台的活没跑完，所以没换${movedTo ? `到新的工作目录 ${movedTo}` : '模型'}，消息先发到这里；等后台的活跑完，heya 会在之后的某一轮换会话。`);
}
