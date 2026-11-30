// PreToolUse answers. codex 0.163 rejects `permissionDecision: "allow"` as
// unsupported (and then runs the call anyway), so a codex allow carries only
// the context; a deny is the same in both dialects.
export function preToolUseOutput(decision: 'allow' | 'deny' | undefined, codex: boolean, reason?: string, context?: string) {
  return { hookSpecificOutput: { hookEventName: 'PreToolUse',
    ...(decision === undefined || decision === 'allow' && codex ? {} : { permissionDecision: decision }), ...(reason === undefined ? {} : { permissionDecisionReason: reason }),
    ...(context === undefined ? {} : { additionalContext: context }) } };
}
