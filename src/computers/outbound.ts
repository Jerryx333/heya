import type { Store } from '../store/index.ts';
import { canSendEnvelope, compatibility, kindInfo } from './compatibility.ts';
import { enqueue, type Envelope } from './outbox.ts';
import type { ComputerStatus } from './types.ts';
import { compatibilitySource } from './unsupported.ts';

type TaskEnvelope = Pick<Envelope, 'task' | 'epoch' | 'kind'> & { selection?: unknown; automatic?: unknown };

function localTask(store: Store, peer: string, envelope: TaskEnvelope): number | undefined {
  if (envelope.task === 0 || envelope.kind === 'unsupported') return;
  const task = kindInfo(envelope.kind)?.direction === 'origin'
    ? store.prepare('SELECT task FROM computer_hosted WHERE origin=? AND originTask=? AND epoch=? AND epoch>=0')
      .get(peer, envelope.task, envelope.epoch)?.task
    : envelope.task;
  return typeof task === 'number' && store.agentTask(task) ? task : undefined;
}

export function noteProtocolBlock(store: Store, peer: string, envelope: TaskEnvelope,
  now: number, result: 'local-too-old' | 'peer-too-old' | 'invalid'): void {
  const task = localTask(store, peer, envelope);
  if (task === undefined) return;
  const source = `${compatibilitySource}protocol:${task}`;
  if (store.hasReply(source)) return;
  const instruction = result === 'local-too-old' ? '请更新本机后台' : result === 'peer-too-old' ? '请更新对方后台' : '请检查对方后台版本';
  store.reportAgentTask(source, [], task, `跨电脑任务消息暂缓发送，后台协议不兼容。${instruction}。`, 'uncertain', now, 'error', undefined, 'other', false, true);
}

export type TaskSendGate = (peer: string, envelope: TaskEnvelope, hold?: 'hold') => boolean;

export function taskSendGate(store: Store, statusOf: (peer: string) => ComputerStatus | undefined, now: () => number,
  featuresOf?: (peer: string) => readonly string[] | undefined, judge = compatibility): TaskSendGate {
  return (peer, envelope, hold) => {
    const status = statusOf(peer), result = judge(status);
    if (result !== 'unknown' && result !== 'compatible') {
      noteProtocolBlock(store, peer, envelope, now(), result);
      if (hold !== 'hold') return false;
    }
    const features = status ? status.features ?? [] : featuresOf?.(peer);
    if (canSendEnvelope(features, envelope) || features === undefined && kindInfo(envelope.kind)) return true;
    const task = envelope.kind === 'start-exact' ? undefined : localTask(store, peer, envelope);
    if (task !== undefined) {
      const source = `${compatibilitySource}feature:${task}:${peer}:${envelope.epoch}:${envelope.kind}`;
      if (!store.hasReply(source)) store.reportAgentTask(source, [], task,
        `对方版本太旧，没能处理 ${kindInfo(envelope.kind)?.name ?? '这条跨电脑消息'}`, 'uncertain', now(), 'error', undefined, 'other', false, true);
    }
    return false;
  };
}

export function enqueueTaskReply(store: Store, gate: TaskSendGate, peer: string, message: Omit<Envelope, 'id'>, now: number): void {
  if (gate(peer, message as Envelope, 'hold')) enqueue(store.db, peer, message, now);
}
