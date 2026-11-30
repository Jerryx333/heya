import type { ProviderFault } from '../provider-fault.ts';

export function agyFault(text: string): ProviderFault | null {
  if (/authentication (?:required|expired)/i.test(text)) return { source: 'agy', kind: 'auth' };
  if (/credits balance is too low|quota exhausted|out of credits/i.test(text)) return { source: 'agy', kind: 'quota' };
  return null;
}
