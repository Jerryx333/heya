// Drift between the ledger and what a host actually has (docs/design/deploy-releases.md「真相与自愈」).
// The ledger (last good deploy_hosts.target + releaseDigest) is the truth; the link and its manifest are the facts.
// Preflight no longer refuses on a mismatch: diagnose() says what to repair, heal() repairs it and words the report.
import { lastGood, setStep, type HostRow } from '../store/deploys.ts';
import { releaseFrom } from './hosts.ts';
import type { DeployDeps } from './run.ts';
import { Refused } from './target.ts';

export type ReleaseProblem = 'link-missing' | 'link-foreign' | 'manifest' | 'digest' | 'writable' | 'flags';

export type ReleaseState = {
  release: string | null;  // commit the live link points at; null when heya-live is still a git worktree (legacy) or missing
  legacy: boolean;         // heya-live is a real directory (before migration); then `head` is compared as before
  head: string | null;     // legacy HEAD, or the same as release
  intact: boolean;         // manifest commit, read-only, uchg and digest all match
  problems: ReleaseProblem[];
};

export type Drift =
  | { kind: 'link'; host: string; found: string | null; ledger: string }
  | { kind: 'damaged'; host: string; release: string; problems: ReleaseProblem[] }
  | { kind: 'unrecorded-daemon'; host: string; daemon: string; ledger: string }
  | { kind: 'no-ledger'; host: string; baseline: string; adopted: boolean };

/** Pure: what differs from the ledger. Empty means nothing to repair. Never throws for drift itself. */
export function diagnose(host: string, ledger: HostRow | undefined, state: ReleaseState, daemonCommit: string | null): Drift[] {
  const actual = state.legacy ? state.head : state.release;
  const target = ledger?.target;
  if (!target) {
    const baseline = daemonCommit ?? actual;
    if (!baseline) return [];
    // Never adopt a damaged release as the baseline: reinstall it from the repo first, then record it.
    const damaged: Drift[] = !state.legacy && !state.intact && baseline === actual
      ? [{ kind: 'damaged', host, release: baseline, problems: state.problems }] : [];
    return [...damaged, { kind: 'no-ledger', host, baseline, adopted: baseline !== actual }];
  }
  const drifts: Drift[] = [];
  if (actual !== target) drifts.push({ kind: 'link', host, found: actual, ledger: target });
  const problems = state.problems.filter(problem => problem !== 'link-missing' && problem !== 'link-foreign');
  if (!state.legacy && !state.intact && (actual === target || problems.length)) {
    drifts.push({ kind: 'damaged', host, release: target, problems });
  }
  if (daemonCommit && daemonCommit !== target) drifts.push({ kind: 'unrecorded-daemon', host, daemon: daemonCommit, ledger: target });
  return drifts;
}

export type Healed = { lines: string[]; verified: Map<string, { state: ReleaseState; digest?: string }> };

/** Repair through the host's `heal` step, then re-read `status release` against the ledger commit (and digest when the
 *  ledger has one); only a verified repair is recorded as a successful '自愈' step. Refuses when the ledger commit cannot
 *  be fetched, the heal step fails, or the re-read does not show the ledger commit intact. */
export async function heal(deps: Pick<DeployDeps, 'db' | 'step' | 'log' | 'hosts'>, id: number, drifts: Drift[]): Promise<Healed> {
  const lines: string[] = [];
  const verified: Healed['verified'] = new Map();
  let seq = Number(deps.db.prepare('SELECT coalesce(max(seq), 0) AS seq FROM deploy_steps WHERE deployId=?').get(id)?.seq);
  for (const drift of drifts) {
    const start = Date.now();
    try {
      const target = drift.kind === 'link' ? drift.ledger : drift.kind === 'damaged' ? drift.release
        : drift.kind === 'no-ledger' && drift.adopted ? drift.baseline : undefined;
      if (target && !verified.has(drift.host)) {
        const digest = lastGood(deps.db, drift.host)?.releaseDigest ?? undefined;
        const host = deps.hosts.find(host => host.name === drift.host);
        if (!host) throw new Error('未配置自愈主机');
        const out = await deps.step(host, 'heal', [String(id), target, ...(digest ? [digest] : [])]);
        if (out.healed !== target) throw new Error('自愈回执无效');
        // A rebuilt release may carry a new digest (npm ci is not byte-reproducible); the heal step reports it.
        const expected = out.releaseDigest || digest;
        const read = await deps.step(host, 'status', ['release', target, ...(expected ? [expected] : [])]);
        const state = releaseFrom(read);
        if (state.head !== target || !state.intact) throw new Error(`自愈后校验失败（${state.problems.join('、') || '版本不符'}）`);
        verified.set(drift.host, { state, digest: read.releaseDigest });
      }
      const line = drift.kind === 'link' ? `${drift.host} 链接指向 ${drift.found ?? '未知'}（账本 ${drift.ledger}），已拨回`
        : drift.kind === 'damaged' ? `${drift.host} ${drift.release} 校验不符（${drift.problems.join('、')}），已重装`
        : drift.kind === 'no-ledger' ? `${drift.host} 首次登记基线 ${drift.baseline}`
        : `${drift.host} 后台在跑 ${drift.daemon}（账本 ${drift.ledger}），本次重启后生效`;
      deps.log(line);
      lines.push(line);
      setStep(deps.db, id, ++seq, drift.host, '自愈', start, Date.now(), true, line);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      setStep(deps.db, id, ++seq, drift.host, '自愈', start, Date.now(), false, detail);
      throw new Refused(`${drift.host} 自愈失败：${detail}`);
    }
  }
  return { lines, verified };
}
