import type { Act } from './shadow-act.ts';

export type GrantKind = 'schedule-add' | 'github-write-private' | 'repository-write-private' | 'browser-read';

export const AUTO_RULES: Readonly<Record<string, GrantKind>> = {
  'schedule-add': 'schedule-add',
  'github-write': 'github-write-private',
  'repository-write': 'repository-write-private',
  'browser-read': 'browser-read',
};
export const NEVER_ACTS: readonly Act[] = ['pay', 'send', 'deploy', 'merge', 'delete'];
export const NEVER_RULES: readonly string[] = [
  'aiw-state-write', 'task-close', 'git-force-push', 'keychain-read', 'sudo', 'remote-sudo', 'release',
  'git-reset-hard', 'git-clean', 'feishu-send', 'password-read', 'unparseable', 'switch-change', 'autopilot-on',
];

export type GrantInput = {
  rules: readonly string[];
  acts: readonly Act[];
  personal: boolean;
  locked: boolean;
  highOrders: number;
  review: false | 'review' | 'delete' | 'script' | 'both';
  reviewFailed: boolean;
  privateRepo: boolean;
  compound: boolean;
};

export function autopilotGrant(input: GrantInput): { grant: true; kind: GrantKind } | { grant: false; why: string } {
  if (autopilotHardStop(input.acts, input.rules)) return { grant: false, why: 'hard-stop' };
  if (input.personal || input.locked || input.highOrders || input.reviewFailed || input.compound
    || input.review === 'delete' || input.review === 'both' || input.review === 'script') return { grant: false, why: 'guarded' };
  const kinds = input.rules.map(rule => Object.hasOwn(AUTO_RULES, rule) ? AUTO_RULES[rule] : undefined);
  const kind = kinds[0];
  if (!kind || kinds.some(value => value !== kind && !(kind === 'github-write-private' && value === 'repository-write-private'))) return { grant: false, why: 'not-allowlisted' };
  if (kind.endsWith('-private') && !input.privateRepo) return { grant: false, why: 'repository-unverified' };
  if (kind === 'browser-read' && input.review !== 'review') return { grant: false, why: 'review-required' };
  return { grant: true, kind };
}

export function autopilotHardStop(acts: readonly Act[], rules: readonly string[]): boolean {
  return acts.some(act => NEVER_ACTS.includes(act)) || rules.some(rule => NEVER_RULES.includes(rule));
}
