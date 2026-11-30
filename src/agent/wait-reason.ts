export const WAIT_KINDS = ['auth', 'approval', 'question', 'do', 'error', 'stuck', 'external'] as const;
export type WaitKind = typeof WAIT_KINDS[number];
export type WaitReason = { kind: WaitKind; machineName?: string; stale?: true };

export function cleanWaitReason(value: unknown): WaitReason | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return;
  const { kind, machineName } = value as Record<string, unknown>;
  if (!WAIT_KINDS.includes(kind as WaitKind)) return;
  if (kind === 'auth') {
    if (typeof machineName !== 'string' || !machineName.trim() || machineName.length > 200) return;
    return { kind, machineName: machineName.trim() };
  }
  return { kind: kind as WaitKind };
}
