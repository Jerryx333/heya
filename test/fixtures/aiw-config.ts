import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
// Every fixture opts into its own effective table; never read the operator's aiw install.
export function fakeAiwConfig(home: string, seats: object) {
  const aiwConfig = join(home, 'aiw-local.json'), aiwPublicConfig = join(home, 'aiw-public.json');
  writeFileSync(aiwConfig, '{}');
  const aiwBin = join(home, 'aiw'); writeFileSync(aiwBin, '#!/bin/sh\nexit 0\n');
  writeFileSync(aiwPublicConfig, JSON.stringify({ seats: Object.fromEntries(Object.keys(seats).map(name => [name, {}])), fallback: {} }));
  return { aiwConfig, aiwPublicConfig, aiwBin };
}
