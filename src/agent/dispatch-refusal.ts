import type { HookResponse } from './hook-socket.ts';

// Preparation repairs are caller guidance, never an approval or an automatic retry.
// Every new tool call traverses the complete guard again.
export function dispatchRefusal(response: HookResponse): HookResponse {
  if (response.decision !== 'deny' || typeof response.result !== 'string' || !response.result.startsWith('dispatch-')) return response;
  const attachmentRepair = (response.repair as { scope?: unknown } | undefined)?.scope === 'exported-attachment-path-only';
  const readonlyRepair = (response.repair as { scope?: unknown } | undefined)?.scope === 'readonly-mode-flag-only';
  const transportRepair = (response.repair as { scope?: unknown } | undefined)?.scope === 'seat-transport-name-only';
  const repair = response.result === 'dispatch-shape' ? (readonlyRepair ? 'readonly-mode-flag-only' : transportRepair ? 'seat-transport-name-only' : attachmentRepair ? 'exported-attachment-path-only' : 'format-only')
    : response.result === 'dispatch-spec' ? 'spec-path-only' : undefined;
  return { ...response, executed: false, ...(repair ? { repair: { scope: repair, maxRetries: 1 } } : {}) };
}
export function refusalReason(response: HookResponse | undefined, fallback: string): string {
  const reason = typeof response?.reason === 'string' && response.reason ? response.reason : fallback;
  if (response?.executed !== false || typeof response.result !== 'string') return reason;
  const repair = response.repair as { scope?: unknown; maxRetries?: unknown } | undefined;
  const scope = repair?.scope === 'readonly-mode-flag-only' ? '仅补 --ro 或 --text（纯文字旧名须用 --text），座位、目录、正文、附件和其他选项不变'
    : repair?.scope === 'seat-transport-name-only' ? '仅把座位名换成提示里的 aiw 座位名，目录、说明、附件和其他选项不变'
    : repair?.scope === 'format-only' ? '仅修正传递格式，座位、目录、正文、附件和选项不变'
    : repair?.scope === 'spec-path-only' ? '仅在说明补上缺少的规格路径，不改变任务语义、座位、目录、附件和选项'
    : repair?.scope === 'exported-attachment-path-only' ? '仅将内容未改的附件路径改为提示中的目录内副本，座位、目录、说明、其他附件与选项不变' : undefined;
  return `[${response.result}; executed=false] ${reason}${scope && repair?.maxRetries === 1
    ? ` 允许${scope}后完整重检一次；若仍被拒，按新的具体原因处理。` : ' 请先处理上述原因；后续派单仍须通过完整检查，不得绕过隐私、暂停或授权限制。'}`;
}
