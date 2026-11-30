import { existsSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';

// Match whole path words and common technical suffixes, not substrings such as
// author, monkey, async or synchronize. Splitting camel case also covers Swift.
const riskyWord = /^(?:auth|authn|authz|authentication|authorization|login|logins|oauth\d*|secrets?|keychain|credentials?|dispatch|guards?|permissions?|permits?|privacy|sync|backups?|migrat(?:e|es|ed|ing|ion|ions)?|hand(?:off|soff)s?|takeovers?|pairs?|pairing|accounts?|relay|crypto|trash|delet(?:e|es|ed|ing|ion|ions))$/;

// These trees implement cross-computer custody, privacy, and dispatch selection.
const heyaRiskTrees = ['src/computers/', 'src/security/', 'src/team/', 'src/seats/', 'src/relay/', 'src/cloud/'];
const heyaRiskFiles = new Set([
  // Command and hook entry points, ownership gates, and task handoff.
  'src/cli.ts', 'src/agent/approval-card.ts', 'src/agent/dir-lock.ts', 'src/agent/handsoff.ts',
  'src/agent/handsoff-flag.ts', 'src/agent/hook-cli.ts', 'src/agent/hook-server.ts', 'src/agent/hook-socket.ts',
  'src/agent/hook-ledger.ts', 'src/agent/hook-questions.ts', 'src/agent/lessons.ts', 'src/agent/remote-relay.ts',
  'src/agent/remote-session.ts', 'src/agent/remote-setup.ts', 'src/agent/remote-task.ts', 'src/agent/task-lock.ts',
  'src/agent/task-orders.ts', 'src/agent/task-seat-target.ts', 'src/agent/task-owner-close.ts', 'src/agent/task-worktree.ts',
  'src/agent/round-checks.ts', 'src/agent/round-journal.ts', 'src/agent/task-risk-paths.ts',
  // Guard classification, provenance, dispatch orders, and the task rules themselves ( 复查：改任务规矩本身算派单规则).
  'src/agent/shadow-act.ts', 'src/agent/shadow-changes.ts', 'src/agent/shadow-flag.ts', 'src/agent/shadow-hook.ts',
  'src/agent/shadow-report.ts', 'src/agent/shadow-rework.ts', 'src/agent/provenance.ts', 'src/agent/hook-dispatch.ts',
  'src/agent/order-attachment.ts', 'src/agent/order-attachment-repair.ts', 'src/agent/order-readonly.ts',
  'src/agent/task-paragraphs.ts', 'src/agent/task-rules.ts', 'src/agent/paragraphs.ts', 'src/agent/personal.ts',
  // Schema, atomic writes, approval, and task/request mutations can affect existing data.
  'src/store/index.ts', 'src/store/columns.ts', 'src/store/atomic.ts', 'src/store/agents.ts',
  'src/store/agent-tasks.ts', 'src/store/agent-sessions.ts', 'src/store/agent-requests.ts',
  'src/store/approval.ts', 'src/store/approvals.ts', 'src/store/task-locks.ts', 'src/store/task-orders.ts',
  'src/store/task-order-approvals.ts', 'src/store/task-pick-intents.ts', 'src/store/task-tiers.ts',
  'src/channels/app/pair-routes.ts', 'src/agent/tasks.ts', 'src/agent/router.ts', 'src/app/pairing.ts',
  'src/config/key.ts', 'src/agents/accounts.ts', 'src/store/task-takeovers.ts', 'src/store/task-handsoff.ts',
  'src/agent/habits-permits.ts', 'src/store/outbox.ts',
]);

export const isHeyaRiskRepo = (root: string): boolean => existsSync(resolve(root, 'src/agent/task-risk-paths.ts'));

export function highRiskTaskPath(path: string, heyaRepo = false): boolean {
  const normalized = path.replace(/\\/g, '/').replace(/^\.\//, '');
  if (heyaRepo && (heyaRiskFiles.has(normalized) || heyaRiskTrees.some(tree => normalized.startsWith(tree)) || /^src\/agent\/aiw-[^/]+\.ts$/.test(normalized))) return true;
  if (/^docs\/|\.md$|(?:^|\/)(?:l10n|locales)\//i.test(normalized)) return false;
  const words = normalized.replace(/([a-z\d])([A-Z])/g, '$1-$2').toLowerCase().split(/[/._-]+/);
  return words.some(word => riskyWord.test(word)) ||
    (words.some(word => /^tokens?$/.test(word)) && words.some(word => /^(?:auth\w*|secrets?|credentials?|keys?|api|access|refresh|bearer)$/.test(word)));
}

export const ROUND_PATH_LIMIT = 1024;
export const ROUND_PATH_COUNT = 16;
export function validRoundPath(path: unknown): path is string {
  return typeof path === 'string' && path.length > 0 && path.length <= ROUND_PATH_LIMIT && !/[\u0000-\u001f\u007f]/.test(path);
}

// Check repo-relative names so a checkout in a directory called "backup"
// does not classify all files as high risk.
export function roundRepoRoot(cwd: string): string | undefined {
  for (let dir = resolve(cwd), n = 0; n < 40; n++) {
    if (existsSync(resolve(dir, '.git'))) return dir;
    const next = dirname(dir);
    if (next === dir) return;
    dir = next;
  }
}

export function roundRepoPath(cwd: string, path: string): { name: string; root: string } | undefined {
  if (!validRoundPath(path) || /^[~$]/.test(path) || /[*?]/.test(path)) return;
  const target = resolve(cwd, path);
  const root = roundRepoRoot(dirname(target));
  if (!root) return;
  const name = relative(root, target);
  if (validRoundPath(name)) return { name, root };
}
