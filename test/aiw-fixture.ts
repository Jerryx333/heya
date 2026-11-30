import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// Hooks now read aiw's effective table. Existing tests have no fallback unless
// they explicitly supply one; never discover the developer's installed table.
export function emptyAiwConfig(home: string): string {
  const dir = join(home, 'hook-aiw'); mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'seats.json'), JSON.stringify({ seats: {}, fallback: {} }));
  const path = join(dir, 'seats.local.json'); writeFileSync(path, '{}'); return path;
}

// A dispatch table the task prompt's seat list can verify against: the seats listed here
// count as registered on this Mac. Points HEYA_AIW_BIN at a stub beside it; restored after the test.
export function registeredAiwConfig(t: { after: (fn: () => void) => void }, home: string, seats: Record<string, unknown>): string {
  const dir = join(home, 'registered-aiw'); mkdirSync(join(dir, 'bin'), { recursive: true });
  writeFileSync(join(dir, 'bin', 'aiw'), '');
  writeFileSync(join(dir, 'seats.json'), JSON.stringify({ seats, fallback: {} }));
  // The local file repeats the seats: heya's legacy roster reads only this file for a seat's aiw row.
  const path = join(dir, 'seats.local.json'); writeFileSync(path, JSON.stringify({ seats }));
  const previous = process.env.HEYA_AIW_BIN; process.env.HEYA_AIW_BIN = join(dir, 'bin', 'aiw');
  t.after(() => { if (previous === undefined) delete process.env.HEYA_AIW_BIN; else process.env.HEYA_AIW_BIN = previous; });
  return path;
}
