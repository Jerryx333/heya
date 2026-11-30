export const SIGNAL_KEYS = ['active', 'day', 'today', 'streak'] as const;
export type Signal = { active: 0 | 1; day: number; today: number; streak: number };

export function parseSignal(header: string | undefined): Signal | null {
  if (!header) return null;
  const values: Record<string, number> = {};
  for (const field of header.split(';')) {
    const match = /^\s*([a-z]+)\s*=\s*([0-9]+)\s*$/.exec(field);
    if (!match || !SIGNAL_KEYS.includes(match[1] as typeof SIGNAL_KEYS[number]) || Object.hasOwn(values, match[1])) return null;
    const value = Number(match[2]);
    if (!Number.isSafeInteger(value)) return null;
    values[match[1]] = value;
  }
  if (Object.keys(values).length !== 4 || values.active > 1 || values.today > 100000 || values.streak > 100000) return null;
  const day = String(values.day);
  if (!/^[1-9][0-9]{7}$/.test(day)) return null;
  const date = new Date(`${day.slice(0, 4)}-${day.slice(4, 6)}-${day.slice(6)}T00:00:00Z`);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10).replaceAll('-', '') !== day) return null;
  return values as Signal;
}
