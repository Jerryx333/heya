import { redact } from '../security/redact.ts';

// Moved out of index.ts to keep it under its line baseline.
// Every string argument in full, in order, up to FULL_LIMIT code points in all; longer ones are cut and marked.
const FULL_LIMIT = 20_000;
export function fullArgs(args: Record<string, unknown>): { fields: { name: string; value: string }[]; truncated?: true } | undefined {
  const fields: { name: string; value: string }[] = [];
  let left = FULL_LIMIT, truncated = false;
  for (const [name, value] of Object.entries(args)) {
    if (typeof value !== 'string') continue;
    const chars = Array.from(redact(value));
    if (chars.length > left) truncated = true;
    fields.push({ name, value: chars.slice(0, Math.max(left, 0)).join('') });
    left -= chars.length;
  }
  return fields.length ? { fields, ...(truncated ? { truncated: true as const } : {}) } : undefined;
}
