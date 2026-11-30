import { callName } from '../agent/personal.ts';
import { Type } from '@earendil-works/pi-ai';
import { defineExtension, defineTool, hook, ToolTask } from '@earendil-works/pi-durable';
import type { ToolConfig } from '../config/index.ts';
import { executeTool } from '../tools/index.ts';
import { redactValue } from '../security/redact.ts';
import type { Store } from '../store/index.ts';
import { argsDigest, waitForApproval } from '../store/approval.ts';
export type ToolOutcome = 'not_run' | 'started' | 'done' | 'unknown';

// shadow：影子判断，只记不拦：审批有了结果（放行或拦下）之后记一笔，它抛什么错都不影响这个结果。
export function commandTools(config: Record<string, ToolConfig>, approval?: { store: Store; owner: string; ttlMs: number },
  shadow?: (id: string, name: string, tool: ToolConfig | undefined, args: unknown, ran: boolean) => void) {
  return defineExtension({ name: 'heya.commands', hooks: [hook(ToolTask, {
    beforeTool: async (call, _api, context) => {
      const gate = async () => {
        if (config[call.name]?.level !== 'danger') return;
        if (!approval) return { block: '审批不可用' };
        const row = approval.store.createApproval(call.id, call.name, call.arguments, approval.owner, approval.ttlMs);
        if (row.tool !== call.name || row.argsDigest !== argsDigest(call.arguments)) return { block: '审批参数不一致' };
        const decided = await waitForApproval(approval.store, row.id, context.abortSignal);
        if (decided.status === 'approved') return;
        return { block: decided.status === 'rejected' ? `${callName()}拒绝` : decided.status === 'expired' ? '审批已过期' : '审批已使用' };
      };
      const blocked = await gate();
      try { shadow?.(call.id, call.name, config[call.name], call.arguments, blocked === undefined); } catch { /* 只记不拦。 */ }
      return blocked;
    },
  })], tools: Object.entries(config).map(([name, tool]) => {
    const properties = Object.fromEntries(Object.entries(tool.parameters).map(([key, parameter]) => {
      const schema = Type.String(parameter.description === undefined ? {} : { description: parameter.description });
      return [key, tool.required.includes(key) ? schema : Type.Optional(schema)];
    }));
    return defineTool({ name, description: tool.description,
      parameters: Type.Object(properties, { additionalProperties: false }),
      replay: tool.level === 'read' ? 'safe' : 'unsafe',
      execute: async (args, api, context) => {
        let outcome: ToolOutcome = 'not_run';
        const result = await executeTool(tool, args, context.abortSignal,
          approval ? { store: approval.store, callId: api.callId, tool: name } : undefined, ran => { outcome = ran; },
          // Durable before any side effect, so an interrupted or aborted result shows the process may have run.
          () => api.details({ heya: 'started' }, context));
        // `details` stays out of model context; failure notices read it to report side effects.
        return redactValue({ content: [{ type: 'text' as const, text: JSON.stringify(result) }], isError: result.isError, details: { heya: outcome } });
      },
    });
  }) });
}
