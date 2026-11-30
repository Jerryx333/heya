// Cutover gate: never replace a legacy execution recipe without equivalence evidence.
import { isDeepStrictEqual } from 'node:util';
import type { AiwConfig, AiwDefinition } from './aiw-input.ts';
import type { RuntimeTable } from './aiw-table.ts';
import { object } from './catalog.ts';

export function assertRuntimeCompatibility(before: AiwConfig, after: RuntimeTable): void {
  for (const [name, original] of Object.entries(before.seats)) {
    const generated = after.seats[name];
    if (!generated) throw new Error('runtime-legacy-name-missing');
    const keys = ['kind', 'adapter', 'bin', 'bin_env', 'argv_ro', 'model_args', 'provider', 'workspace', 'account', 'env',
      'local_only', 'free_only', 'free_guard', 'expects_credits', 'require_no_tools', 'max_concurrency', 'models', 'preflight', 'disabled_by_user'];
    for (const key of keys) {
      if (!isDeepStrictEqual(original[key], generated[key])) throw new Error(`runtime-legacy-mismatch:${key}`);
    }
    const command = (row: AiwDefinition) => row.force_mode === 'ro' || row.force_mode === 'text' || row.ro_only === true ? row.argv_ro : row.argv_rw;
    const mode = (row: AiwDefinition) => row.require_no_tools === true || row.force_mode === 'text' ? 2 : row.ro_only === true || row.force_mode === 'ro' ? 1 : 0;
    if (mode(generated) < mode(original)) throw new Error('runtime-legacy-mismatch:mode');
    if ((original.model ?? '') !== (generated.model ?? '')) throw new Error('runtime-legacy-mismatch:model');
    if (original.effort !== generated.effort && !(original.effort === undefined && generated.effort === '' &&
      !(original.model && Array.isArray(original.model_args) && original.model_args.some(arg => typeof arg === 'string' && arg.includes('{effort}'))))) throw new Error('runtime-legacy-mismatch:effort');
    if (original.kind === 'cli' && !isDeepStrictEqual(command(original), command(generated))) throw new Error('runtime-legacy-mismatch:argv_rw');
    if (original.disabled === true && generated.disabled !== true) throw new Error('runtime-legacy-mismatch:disabled');
    if (object(original.env) && Object.values(original.env).some(v => typeof v !== 'string' || !/^\$\{[A-Z_][A-Z0-9_]*\}$/.test(v))) throw new Error('runtime-legacy-inline-env');
  }
}
