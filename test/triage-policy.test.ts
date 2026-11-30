import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validateTriage } from '../src/triage/config.ts';
import { decide, screen, type Counts } from '../src/triage/policy.ts';
import type { JevVerdict } from '../src/triage/jev.ts';
import type { Category, TriageEvent } from '../src/triage/types.ts';

const policy = validateTriage({ enabled: true, github: { owner: 'Owner' } })!.policy;
const event: TriageEvent = { id: 1, state: 'classified', attempts: 1, receivedAt: 1, updatedAt: 1, occurredAt: 1, source: 'github',
  kind: 'issue', key: 'issue:owner/r#1', repo: 'Owner/r', url: 'https://github.com/Owner/r/issues/1', author: 'collaborator',
  authorIsBot: false, repoOwner: 'Owner', repoFork: false, repoPrivate: true, title: 'test', body: '' };
const counts: Counts = { tasksLastHour: 0, tasksToday: 0, repoTasksLastHour: 0, repoTasksToday: 0, cardsLastHour: 0, jevLastHour: 0, repoEventsRecent: 0 };

test('policy clamps results to scope, event kind and confidence', () => {
  const verdict = (category: Category, confidence = 0.99): JevVerdict => ({ ok: true, category, confidence, ms: 1 });
  const decision = (answer: JevVerdict | null, scope: 'auto' | 'ask-first' | 'ignore' = 'auto') =>
    decide(event, scope, answer, counts, policy, false, 1);
  const unclassified = { kind: 'card', card: 'unclassified' };
  assert.deepEqual(decision(null), unclassified);
  assert.deepEqual(decision({ ok: false, error: 'invalid', ms: 1 }), unclassified);
  assert.deepEqual(decision(verdict('fix', 0.79)), unclassified);
  assert.deepEqual(decision(verdict('review')), unclassified);
  assert.deepEqual(decide({ ...event, kind: 'pr' }, 'auto', verdict('fix'), counts, policy, false, 1), unclassified);
  assert.deepEqual(decision(verdict('reply_close')), { kind: 'card', card: 'reply-draft' });
  assert.equal(decision(verdict('fix'), 'ignore').kind, 'ignore');
  assert.deepEqual(decision(verdict('fix'), 'ask-first'), { kind: 'card', card: 'open-task?' });
  const meta = { owner: 'Owner', ownerType: 'User', private: true, fork: false, archived: false } as const;
  assert.equal(screen({ ...event, kind: 'ci', authorIsBot: true, author: 'Owner' }, meta, policy).scope, 'auto');
  assert.equal(screen(event, { ...meta, private: false }, policy).scope, 'ask-first');
});

test('policy holds each task or card quota and groups bursts', () => {
  const verdict = { ok: true, category: 'fix', confidence: 0.99, ms: 1 } as const;
  for (const [key, value] of [['tasksLastHour', 3], ['tasksToday', 10], ['repoTasksLastHour', 1], ['repoTasksToday', 4]] as const)
    assert.equal(decide(event, 'auto', verdict, { ...counts, [key]: value }, policy, false, 1).kind, 'hold');
  assert.equal(decide(event, 'auto', null, { ...counts, cardsLastHour: 6 }, policy, false, 1).kind, 'hold');
  assert.deepEqual(decide(event, 'auto', verdict, { ...counts, repoEventsRecent: 6 }, policy, false, 1), { kind: 'card', card: 'digest' });
  assert.equal(decide(event, 'auto', verdict, counts, policy, true, 1).kind, 'hold');
});

test('CI failures are found without GitHub status filter, which lagged a fresh failure by 20+ minutes live', async () => {
  const { GitHubSource } = await import('../src/triage/github.ts');
  const now = Date.UTC(2026, 10, 23, 14, 0);
  const at = (ms: number) => new Date(ms).toISOString();
  const runs = [
    { id: 1, workflow_id: 9, head_sha: 'a'.repeat(40), run_attempt: 1, status: 'completed', conclusion: 'failure', created_at: at(now - 300_000), updated_at: at(now - 290_000) },
    { id: 2, workflow_id: 9, head_sha: 'b'.repeat(40), run_attempt: 1, status: 'in_progress', conclusion: null, created_at: at(now - 60_000), updated_at: at(now - 60_000) },
    { id: 3, workflow_id: 9, head_sha: 'c'.repeat(40), run_attempt: 1, status: 'completed', conclusion: 'success', created_at: at(now - 200_000), updated_at: at(now - 190_000) },
  ];
  const asked: string[] = [];
  const gh = async (args: string[]) => {
    const path = args[1]; asked.push(path);
    const body = path.startsWith('user/repos') ? (path.includes('page=1') ? [{ full_name: 'Owner/repo', pushed_at: at(now - 60_000), owner: { login: 'Owner' } }] : [])
      : /actions\/runs\?/.test(path) ? { workflow_runs: path.includes('status=failure') ? [] : runs }   // the lagging filtered list
      : path.endsWith('/jobs') || path.includes('/jobs?') ? { jobs: [] }
      : { owner: { login: 'Owner', type: 'User' }, private: true, fork: false, archived: false };
    return { status: 200, stdout: JSON.stringify(body), headers: {} };
  };
  const source = new GitHubSource({ gh, owner: 'Owner', ciActiveDays: 7, now: () => now });
  const { events } = await source.poll({ search: { since: now }, ci: { since: now - 180_000 } }, 'ci');
  assert.deepEqual(events.map(e => e.key), [`ci:owner/repo:9:${'a'.repeat(40)}`]);
  assert.ok(!asked.some(p => p.includes('status=failure')));
});
