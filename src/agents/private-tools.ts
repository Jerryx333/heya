// Extract explicit execution recipes; credentials remain account/environment references.
import { createHash } from 'node:crypto';
import { atomicWritePrivate } from '../store/atomic.ts';
import { object, validateRun } from './catalog.ts';
import type { AiwConfig, AiwDefinition } from './aiw-input.ts';

export type ToolFile = { version: 1; capabilities: string[]; tools: Record<string, AiwDefinition> };
const keys = ['kind', 'adapter', 'bin', 'bin_env', 'argv_rw', 'argv_ro', 'model_args', 'version_args', 'preflight',
  'provider', 'workspace', 'free_only', 'free_guard', 'expects_credits', 'require_no_tools', 'local_only', 'max_concurrency',
  'models', 'ro_only', 'force_mode', 'disabled_by_user'];
const canonical = (value: unknown): string => Array.isArray(value) ? `[${value.map(canonical).join(',')}]`
  : object(value) ? `{${Object.keys(value).sort().filter(k => value[k] !== undefined).map(k => `${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}` : JSON.stringify(value) ?? 'null';

export function privateTools(input: AiwConfig, shipped?: ToolFile): { aiw: AiwConfig; templates: ToolFile; retired: Record<string, AiwDefinition> } {
  const aiw = structuredClone(input), templates: ToolFile = { version: 1, capabilities: ['tool-templates-v1'], tools: Object.create(null) };
  const retired: Record<string, AiwDefinition> = Object.create(null);
  for (const [name, row] of Object.entries(aiw.seats)) {
    if (row.env !== undefined) validateRun({ env: row.env });
    if (row.account !== undefined) validateRun({ account: row.account });
    const recipe = Object.fromEntries(keys.filter(k => row[k] !== undefined).map(k => [k, row[k]]));
    if (!['cli', 'agent_use'].includes(String(recipe.kind))) throw new Error('private-template-kind');
    if (recipe.kind === 'cli' && (typeof recipe.bin !== 'string' || !Array.isArray(recipe.argv_rw))) throw new Error('private-template-command');
    const standard = Object.entries(shipped?.tools ?? {}).find(([, def]) => canonical(def) === canonical(recipe))?.[0];
    const id = standard ?? `private-${createHash('sha256').update(canonical(recipe)).digest('hex').slice(0, 24)}`;
    if (!standard) templates.tools[id] = recipe;
    row.template = id;
    if (!row.model && row.disabled === true) {
      // No model is invented for a retired alias; it remains explicitly disabled.
      retired[name] = { ...recipe, model: '', disabled: true };
      delete aiw.seats[name];
    }
  }
  return { aiw, templates, retired };
}

export function mergeTools(shipped: ToolFile, personal: ToolFile): ToolFile {
  if (shipped.version !== 1 || personal.version !== 1 || !shipped.capabilities.includes('tool-templates-v1') || !personal.capabilities.includes('tool-templates-v1')) throw new Error('private-template-version');
  for (const name of Object.keys(personal.tools)) if (Object.hasOwn(shipped.tools, name)) throw new Error('private-template-collision');
  return { version: 1, capabilities: ['tool-templates-v1'], tools: { ...structuredClone(shipped.tools), ...structuredClone(personal.tools) } };
}
export function writePrivateTools(path: string, templates: ToolFile): void {
  atomicWritePrivate(path, `${JSON.stringify(templates, null, 2)}\n`);
}
