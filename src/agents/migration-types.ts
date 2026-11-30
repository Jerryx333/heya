import type { Config } from '../config/index.ts';
import type { AiwConfig } from './aiw-input.ts';
import type { Catalog, Mode, Team, Use } from './types.ts';

export type LegacyConfig = Pick<Config, 'seats' | 'accounts' | 'agent' | 'seatRoles' | 'aiwConfig' | 'agents' | 'plannedSeats'>;
export type MigrateInputs = { config: LegacyConfig; aiw: AiwConfig; historicalNames?: string[];
  // Only the explicit write path needs a config file. It retains all legacy fields in step 1.
  configPath?: string; backupPath?: string; legacyConfig?: LegacyConfig };
export type Alias = { name: string; use: Use | '*'; pickKey: string; ceiling?: Mode };
export type MigrationReport = {
  catalog: Catalog; aliases: Alias[]; team: Team;
  pauses: { from: string; target: string; since: number }[];
  prefs: { from: string; source: string; trusted: boolean }[];
  unresolved: string[];
  differences: { name: string; heya: { model?: string; effort?: string }; aiw: { model?: string; effort?: string } }[];
};
