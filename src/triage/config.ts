import defaults from '../config/triage-defaults.json' with { type: 'json' };
import type { Policy, Limits } from './policy.ts';

export const DEFAULT_LIMITS: Limits = { tasksPerHour: 3, tasksPerDay: 10, repoTasksPerHour: 1, repoTasksPerDay: 4,
  cardsPerHour: 6, jevPerHour: 120, burst: { events: 5, minutes: 10 } };
export type TriageConfig = { policy: Policy; pollSeconds: number; ciPollSeconds: number; ciActiveDays: number;
  timeoutMs: number; cardTtlHours: number; cwdRoot: string; duty: { default: string; staleMinutes: number } };
function object(value: unknown, keys: string[], at: string): Record<string, unknown> {
  if (value === undefined) return {};
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !keys.includes(key)))
    throw new Error(`Invalid config: triage.${at}`);
  return value as Record<string, unknown>;
}
function int(value: unknown, fallback: number, at: string): number {
  if (value === undefined) return fallback;
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0 || value > 1_000_000)
    throw new Error(`Invalid config: triage.${at}`);
  return value;
}
function ownerAuthored(value: unknown): 'ignore' | 'triage' {
  if (value === undefined || value === 'ignore') return 'ignore';
  if (value === 'triage') return 'triage';
  throw new Error('Invalid config: triage.github.ownerAuthored');
}
export function validateTriage(value: unknown): TriageConfig | undefined {
  if (value === undefined) return;
  const v = object(value, ['enabled', 'github', 'jev', 'limits', 'cardTtlHours', 'cwdRoot', 'duty'], 'section');
  if (v.enabled === false) return;
  if (v.enabled !== true) throw new Error('Invalid config: triage.enabled');
  const g = object(v.github, ['owner', 'pollSeconds', 'ciPollSeconds', 'ciActiveDays', 'ignoreAuthors', 'ownerAuthored', 'repos'], 'github');
  if (typeof g.owner !== 'string' || !/^[a-z\d][a-z\d-]{0,38}$/i.test(g.owner)) throw new Error('Invalid config: triage.github.owner');
  const ignoreAuthors = g.ignoreAuthors ?? ['dependabot[bot]'];
  if (!Array.isArray(ignoreAuthors) || !ignoreAuthors.every(author => typeof author === 'string')) throw new Error('Invalid config: triage.github.ignoreAuthors');
  const repoOverrides: Policy['repoOverrides'] = Object.create(null);
  const repos = object(g.repos, Object.keys(g.repos ?? {}), 'github.repos');
  for (const [repo, raw] of Object.entries(repos)) {
    if (!/^[a-z\d-]+\/[a-z\d_.-]+$/i.test(repo)) throw new Error('Invalid config: triage.github.repos');
    repoOverrides[repo.toLowerCase()] = { ownerAuthored: ownerAuthored(object(raw, ['ownerAuthored'], 'github.repos').ownerAuthored ?? g.ownerAuthored) };
  }
  const l = object(v.limits, Object.keys(DEFAULT_LIMITS), 'limits'), b = object(l.burst, ['events', 'minutes'], 'limits.burst');
  const limits = { ...DEFAULT_LIMITS, burst: { events: int(b.events, 5, 'limits.burst.events'), minutes: int(b.minutes, 10, 'limits.burst.minutes') } };
  for (const key of ['tasksPerHour', 'tasksPerDay', 'repoTasksPerHour', 'repoTasksPerDay', 'cardsPerHour', 'jevPerHour'] as const)
    limits[key] = int(l[key], DEFAULT_LIMITS[key], `limits.${key}`);
  const j = object(v.jev, ['timeoutMs', 'minConfidence'], 'jev'), minConfidence = j.minConfidence ?? 0.8;
  if (typeof minConfidence !== 'number' || !Number.isFinite(minConfidence) || minConfidence < 0 || minConfidence > 1)
    throw new Error('Invalid config: triage.jev.minConfidence');
  const cwdRoot = v.cwdRoot ?? '~/code';
  if (typeof cwdRoot !== 'string' || !/^(?:~\/|\/)/.test(cwdRoot) || cwdRoot.includes('\0')) throw new Error('Invalid config: triage.cwdRoot');
  const duty = object(v.duty, ['default', 'staleMinutes'], 'duty');
  if (duty.default !== undefined && (typeof duty.default !== 'string' || !duty.default.trim() || duty.default.length > 256))
    throw new Error('Invalid config: triage.duty.default');
  return { duty: { default: (duty.default as string | undefined) ?? defaults.triage.duty.default, staleMinutes: int(duty.staleMinutes, defaults.triage.duty.staleMinutes, 'duty.staleMinutes') }, policy: { owner: g.owner, ignoreAuthors, ownerAuthored: ownerAuthored(g.ownerAuthored), repoOverrides, minConfidence, limits },
    timeoutMs: int(j.timeoutMs, 3000, 'jev.timeoutMs'), cardTtlHours: int(v.cardTtlHours, 168, 'cardTtlHours'), cwdRoot,
    pollSeconds: int(g.pollSeconds, 60, 'github.pollSeconds'), ciPollSeconds: int(g.ciPollSeconds, 180, 'github.ciPollSeconds'),
    ciActiveDays: int(g.ciActiveDays, 7, 'github.ciActiveDays') };
}
