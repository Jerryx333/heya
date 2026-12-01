import { parseSelection } from '../models/identity.ts';

// The highest and lowest implemented wire major. features describe optional semantics.
export const PROTOCOL = 1, MIN_PROTOCOL = 1;
export const UNSUPPORTED_FEATURE = 'unsupported-receipt-v1', TASK_QUEUE_NOW_FEATURE = 'task-queue-now-v1';
export const TASK_AUTO_QUEUE_NOW_FEATURE = 'task-auto-queue-now-v1';
export const NO_DEADLINE_ASK_FEATURE = 'no-deadline-ask';
export type Compatibility = 'compatible' | 'peer-too-old' | 'local-too-old' | 'invalid' | 'unknown';

export function compatibility(peer: { protocol?: unknown; minProtocol?: unknown } | undefined,
  local = { protocol: PROTOCOL, minProtocol: MIN_PROTOCOL }): Compatibility {
  if (!peer) return 'unknown';
  const max = peer.protocol, min = peer.minProtocol === undefined ? max : peer.minProtocol;
  if (typeof max !== 'number' || typeof min !== 'number' || !Number.isSafeInteger(max) || !Number.isSafeInteger(min) || min < 1 || max < min) return 'invalid';
  if (max < local.minProtocol) return 'peer-too-old';
  if (min > local.protocol) return 'local-too-old';
  return 'compatible';
}

export const incompatible = (result: Compatibility) => result === 'peer-too-old' || result === 'local-too-old';

type Direction = 'host' | 'origin' | 'both';
const baseline = (direction: Direction, name: string) => ({ direction, name, feature: undefined, missing: '拒绝发送' });
const gated = (direction: Direction, name: string, feature: string, missing: string) => ({ direction, name, feature, missing });
// 02f49c0d, de966753, 3d67eafe, 731ce15c and aaa3b4f6 precede 918d154e.
const settings = 'settings-sync-v1';
export const kinds = {
  start: baseline('host', '任务开单'),
  'start-exact': gated('host', '任务开单', 'exact-model-v1', '保留模型与电脑，停止派发'),
  message: baseline('host', '任务补话'),
  selection: gated('host', '更换模型', settings, '保留原选择'),
  action: baseline('host', '任务操作'),
  'queue-now': gated('host', '重新投递任务消息', TASK_QUEUE_NOW_FEATURE, '在执行电脑重新投递'),
  answer: baseline('host', '审批答复'),
  abandon: baseline('host', '退役任务'),
  'question-answer': gated('host', '提问答复', settings, '在执行电脑回答'),
  'question-dropped': gated('host', '关闭提问', settings, '等待卡片到期'),
  started: baseline('origin', '开单确认'),
  refused: baseline('origin', '开单拒绝'),
  'selection-refused': baseline('origin', '换模型拒绝'),
  'message-refused': baseline('origin', '补话拒绝'),
  report: baseline('origin', '任务回报'),
  'delivery-corrected': gated('origin', '送达更正', settings, '仅在本机更正'),
  state: baseline('origin', '任务状态'),
  ask: baseline('origin', '审批请求'),
  'ask-ended': baseline('origin', '审批结束'),
  question: gated('origin', '任务提问', settings, '在执行电脑回答'),
  'question-ended': gated('origin', '提问结束', settings, '等待卡片到期'),
  'owner-write': baseline('origin', '决定或记忆'),
  undo: gated('origin', '撤销任务回合', settings, '拒绝跨机撤销'),
  pause: gated('both', '暂停同步', 'pause-sync-v1', '保留待同步状态'),
  setting: gated('both', '设置同步', settings, '保留待同步状态'),
  unsupported: gated('both', '版本回执', UNSUPPORTED_FEATURE, '仅确认收件'),
};

export function kindInfo(kind: string) {
  return Object.hasOwn(kinds, kind) ? kinds[kind as keyof typeof kinds] : undefined;
}

export function canSend(features: readonly string[] | undefined, kind: string): boolean {
  const info = kindInfo(kind);
  return !!info && (!info.feature || Array.isArray(features) && features.includes(info.feature));
}

export function canSendEnvelope(features: readonly string[] | undefined, envelope: { kind: string; selection?: unknown; automatic?: unknown }): boolean {
  return canSend(features, envelope.kind) &&
    (envelope.kind !== 'queue-now' || envelope.automatic !== true || features?.includes(TASK_AUTO_QUEUE_NOW_FEATURE) === true) &&
    (envelope.kind !== 'message' || !parseSelection(envelope.selection) || canSend(features, 'start-exact'));
}

// Duty used its status payload as a capability marker before features were registered here.
const rpcCapabilities: Record<string, (status: { features?: readonly string[]; triageDuty?: unknown }) => boolean> = {
  '/api/computer/undo': status => canSend(status.features, 'undo'),
  '/api/computer/undo-offer': status => canSend(status.features, 'undo'),
  '/api/computer/triage/mirror': status => status.triageDuty !== undefined,
  '/api/computer/triage/handover': status => status.triageDuty !== undefined,
};

export function canSendRpc(status: Parameters<(typeof rpcCapabilities)[string]>[0], path: string): boolean {
  return Object.hasOwn(rpcCapabilities, path) && rpcCapabilities[path]!(status);
}
