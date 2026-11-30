import type { NativeRuntimeDeps } from './runtime.ts';
import type { NativeState } from '../../store/native-state.ts';

// A declined/expired card ends this attempt. Only a new owner request can ask again.
export function recoveryApproval(deps: NativeRuntimeDeps, state: NativeState, id: number, logical: string): 'resolved' | 'waiting' | 'declined' {
  const { store, config, now } = deps, request = store.queuedAgentRequests(logical)[0];
  if (!request) return 'waiting';
  const args = state.recoverArgs(id), call = `agent:${id}:native-recovery:${state.get(id)!.epoch}:${request.requestId}`;
  const detail = state.calls(id).filter(call => call.status === 'unknown').map(call => call.summary || call.name).join('\n').slice(0, 6000)
    || '模型请求或备份恢复的结果待核实；没有可确定的工具执行结果。';
  let approval = store.approvalForCall(call) ?? store.createApproval(call, 'NativeRecovery', args, request.destination,
    config.approval?.ttlMs ?? 300000, now(),
    () => `Claude 接口上一步结果未知。请先核实外部结果；批准表示保留已发生的结果、跳过未知步骤再继续。拒绝则保持暂停。\n${detail}`,
    { label: '核实未知操作后继续', summary: '跳过未知步骤，不自动重做', why: '执行结果无法确定，需要你核实后明确确认。', detail });
  if (approval.expiresAt <= now() && (approval.status === 'pending' || approval.status === 'approved')) {
    store.expireApproval(approval.id, now()); approval = store.approval(approval.id)!;
  }
  if (approval.status === 'approved') {
    store.transaction(() => {
      if (!store.useApproval(call, 'NativeRecovery', args, now())) throw new Error('恢复确认已失效');
      state.resolve(id);
    });
    return 'resolved';
  }
  return approval.status === 'pending' ? 'waiting' : 'declined';
}
