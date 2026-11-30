// Stable model identity, independent of this computer's account and runner.
import type { AccountDef, AgentDef, ModelDef } from '../agents/types.ts';
import type { Config } from '../config/index.ts';
import { CLAUDE_MODELS } from '../seats/models.ts';
import type { ModelRef, Selection } from './types.ts';

// One model however a computer spells it: 「GPT-6-Astra」 and 「gpt-6-astra」 are one row and one binding.
import { agyMaker } from '../agent/runners/agy.ts';

export const choiceKey = (model: ModelRef): string => `${model.ns}/${model.id.toLowerCase()}`;
export const selectionKey = (selection: Selection): string => JSON.stringify([selection.model.ns, selection.model.id.toLowerCase(), selection.effort]);
export function modelIdentity(model: ModelDef, account: AccountDef, agent: AgentDef, accounts: Config['accounts'] = {}): ModelRef | null {
  let id = model.id;
  if (id === '@default') {
    const concrete = account.models.filter(m => m.id !== '@default' && !['opus', 'sonnet', 'fable', 'haiku'].includes(m.id));
    if (concrete.length !== 1) return null;
    model = concrete[0]!;
    id = concrete[0]!.id;
  }
  const credential = account.credential ? accounts?.[account.credential] : undefined;
  let official: string | undefined;
  if (credential?.kind === 'api' || credential?.kind === 'native-api') {
    try {
      const host = new URL(credential.baseUrl).hostname;
      official = host === 'api.anthropic.com' ? 'anthropic' : host === 'api.openai.com' ? 'openai' : host === 'api.deepseek.com' ? 'deepseek' : undefined;
    } catch { return null; }
  }
  const relay = credential?.kind === 'api' && !official;
  if (['opus', 'sonnet', 'fable', 'haiku'].includes(id)) {
    if (relay || account.endpoint) return null;
    const expanded = CLAUDE_MODELS.find(m => m.id.startsWith(`claude-${id}-`));
    if (!expanded) return null;
    id = expanded.id;
  }
  if (id.startsWith('@') || id === 'default') return null;
  if (account.endpoint) return { ns: 'local', id };
  const ns = model.maker ?? official ?? (relay ? null : agent.runner === 'claude' || agent.runner === 'native-api' ? 'anthropic' : agent.runner === 'codex' ? 'openai' : agent.runner === 'agy' ? agyMaker(model.id) : null);
  return ns ? { ns, id } : null;
}
export function parseSelection(value: unknown): Selection | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const s = value as Record<string, unknown>, m = s.model as Record<string, unknown> | null;
  if (Object.keys(s).some(k => !['model', 'effort'].includes(k)) || !m || typeof m !== 'object' || Array.isArray(m)
    || Object.keys(m).some(k => !['ns', 'id'].includes(k)) || typeof m.ns !== 'string' || typeof m.id !== 'string'
    || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(m.ns) || !/^[A-Za-z0-9][A-Za-z0-9._:/\[\]-]{0,199}$/.test(m.id)
    || !(s.effort === null || ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'].includes(String(s.effort)))) return null;
  return { model: { ns: m.ns, id: m.id }, effort: s.effort as Selection['effort'] };
}
