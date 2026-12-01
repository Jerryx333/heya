import { canonicalMergeRemote, mergePatch, mergeRepo } from './identity.ts';
import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { acquireLock, AlreadyRunningError } from '../daemon/lock.ts';
import { checked } from '../deploy/command.ts';
import { mergeSlotWaitMs, TestSlotTimeout, withMergeTestSlot } from '../deploy/lock.ts';
import { redact } from '../security/redact.ts';
import { FullMergeTimeout, MergeTimeout } from './errors.ts';
import { checkStagedMerge, mainContains, type MergeInput } from './local.ts';

const hour = 60 * 60_000;
export const focusedRetryDetail = '全量门槛超时，已改用聚焦门槛重跑';
const active = "'queued','syncing','testing','pushing'";
const interrupted = "'syncing','testing','pushing'";
export const terminal = (status: MergeRow['status']) => !['queued', 'syncing', 'testing', 'pushing'].includes(status);
export const stagingRef = /^refs\/heads\/merge\/[a-zA-Z0-9_-]{1,64}-[0-9]{1,29}$/;
export const sha = /^[0-9a-f]{40}$/;
export type MergeRow = {
  id: number; branch: string; head: string; task: number | null; host: string;
  status: 'queued' | 'syncing' | 'testing' | 'pushing' | 'merged' | 'conflict' | 'regression' | 'timeout' | 'failed' | 'reapproval';
  patch: string | null; repository: string | null;
  base: string | null; result: string | null; detail: string | null;
  created: number; updated: number; retries: number; focusedRetries: number; reported: number; cleaned: number; known: number;
};

export function openMerges(home: string) {
  mkdirSync(home, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(home, 'heya.db'), { timeout: 5000 });
  try {
    db.exec(`BEGIN IMMEDIATE;
    CREATE TABLE IF NOT EXISTS merges (
      id INTEGER PRIMARY KEY, branch TEXT NOT NULL UNIQUE, head TEXT NOT NULL,
      base TEXT, result TEXT, status TEXT NOT NULL, task INTEGER, host TEXT NOT NULL,
      detail TEXT, created INTEGER NOT NULL, updated INTEGER NOT NULL, retries INTEGER NOT NULL DEFAULT 0,
      focusedRetries INTEGER NOT NULL DEFAULT 0,
      reported INTEGER NOT NULL DEFAULT 0, cleaned INTEGER NOT NULL DEFAULT 0, known INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS merge_policy (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS merges_queue ON merges(status,retries DESC,id);
    CREATE TABLE IF NOT EXISTS merge_steps (
      mergeId INTEGER NOT NULL, seq INTEGER NOT NULL, step TEXT NOT NULL,
      startedAt INTEGER NOT NULL, finishedAt INTEGER, ok INTEGER, detail TEXT,
      PRIMARY KEY (mergeId, seq)
    );`);
    if (!db.prepare("SELECT 1 FROM pragma_table_info('merges') WHERE name='focusedRetries'").get())
      db.exec('ALTER TABLE merges ADD COLUMN focusedRetries INTEGER NOT NULL DEFAULT 0');
    if (!db.prepare("SELECT 1 FROM pragma_table_info('merges') WHERE name='patch'").get())
      db.exec('ALTER TABLE merges ADD COLUMN patch TEXT; ALTER TABLE merges ADD COLUMN repository TEXT');
    db.exec('COMMIT');
  } catch (error) { db.close(); throw error; }
  return db;
}

export const mergeQueue = (home: string) => join(home, 'merge-queue');

export function submitMerge(db: DatabaseSync, home: string, input: Required<MergeInput>, host: string, task?: number) {
  if (!stagingRef.test(input.staging) || !sha.test(input.head)) throw new Error('合入中转分支或提交号不合法');
  if (!mergePatch.test(input.patch) || !mergeRepo.test(input.repository)) throw new Error('缺少有效的合入 patch-id 或仓库');
  const queue = mergeQueue(home);
  mkdirSync(queue, { recursive: true, mode: 0o700 });
  const now = Date.now();
  const row = db.prepare(`INSERT INTO merges(branch,head,task,host,patch,repository,status,created,updated)
    VALUES (?,?,?,?,?,?,'queued',?,?) ON CONFLICT(branch) DO NOTHING RETURNING id`)
    .get(input.staging, input.head, task ?? null, host, input.patch, input.repository, now, now);
  const saved = row ?? db.prepare('SELECT id FROM merges WHERE branch=? AND head=? AND task IS ? AND host=? AND patch=? AND repository=?')
    .get(input.staging, input.head, task ?? null, host, input.patch, input.repository);
  if (!saved) throw new Error('中转分支已登记给另一单');
  const id = Number(saved.id);
  // Write after registration so a worker never discards a marker for a row it cannot see.
  try { writeFileSync(join(queue, String(id)), '', { mode: 0o600 }); }
  catch (error) {
    if (!row || db.prepare("UPDATE merges SET status='failed',updated=?,detail=? WHERE id=? AND status='queued'")
      .run(Date.now(), '无法写入合入队列唤醒标记', id).changes)
      throw new Error(`无法写入合入队列唤醒标记（#${id}）：${describe(error)}`);
    // A worker already took the row while this submission was writing the marker.
  }
  return id;
}

export function mergeRow(db: DatabaseSync, id?: number) {
  return (id === undefined ? db.prepare('SELECT * FROM merges ORDER BY id DESC LIMIT 1').get()
    : db.prepare('SELECT * FROM merges WHERE id=?').get(id)) as MergeRow | undefined;
}

export function resetInterruptedMerges(db: DatabaseSync) {
  db.prepare(`UPDATE merges SET status='queued',updated=? WHERE status IN (${interrupted})`).run(Date.now());
  db.prepare("UPDATE merge_steps SET finishedAt=?,ok=0,detail='服务中断' WHERE finishedAt IS NULL").run(Date.now());
}

class MainMoved extends Error {}

async function runOne(db: DatabaseSync, row: MergeRow, deps: WorkerOptions) {
  let focused = !deps.gates && (row.focusedRetries > 0 || Boolean(db.prepare("SELECT 1 FROM merge_policy WHERE key='focused'").get()));
  const slowFull = () => db.prepare("INSERT OR IGNORE INTO merge_policy VALUES ('focused','1')").run();
  let remaining = deps.timeout ?? hour;
  let waitRemaining = deps.slotWait ?? mergeSlotWaitMs;
  let deadline: AbortSignal | undefined;
  const transition = (status: MergeRow['status'], detail?: string) =>
    db.prepare('UPDATE merges SET status=?,updated=?,detail=coalesce(?,detail) WHERE id=?').run(status, Date.now(), detail ?? null, row.id);
  let step: number | undefined, published: string | undefined;
  const endStep = (ok: boolean, detail?: string) => {
    if (step !== undefined) db.prepare('UPDATE merge_steps SET finishedAt=?,ok=?,detail=? WHERE mergeId=? AND seq=?')
      .run(Date.now(), Number(ok), detail ?? null, row.id, step);
    step = undefined;
  };
  const startStep = (status: 'syncing' | 'testing' | 'pushing', title: string) => {
    endStep(true);
    transition(status);
    step = Number(db.prepare(`INSERT INTO merge_steps(mergeId,seq,step,startedAt)
      SELECT ?,coalesce(max(seq),0)+1,?,? FROM merge_steps WHERE mergeId=? RETURNING seq`)
      .get(row.id, title, Date.now(), row.id)?.seq);
  };

  try {
    for (;;) {
      try {
        deadline = undefined;
        startStep('syncing', '同步主线');
        const waitingSince = performance.now();
        const result = await withMergeTestSlot(deps.home, Math.max(0, waitRemaining), async () => {
          const started = performance.now();
          waitRemaining -= started - waitingSince;
          const execution = deadline = AbortSignal.timeout(Math.max(0, Math.ceil(remaining)));
          const signal = deps.signal ? AbortSignal.any([execution, deps.signal]) : execution;
          try {
            return await checkStagedMerge(deps.home, deps.cwd, deps.remote, { head: row.head, staging: row.branch, patch: row.patch ?? undefined, repository: row.repository ?? undefined }, {
              gates: deps.gates, signal, log: deps.log, focused, slowFull, service: true,
              priorResult: row.result,
              synced: base => {
                db.prepare('UPDATE merges SET base=?,result=NULL,detail=NULL WHERE id=?').run(base, row.id);
                startStep('testing', '门槛基线对照');
              },
              publish: async (git, base, candidate, comparison) => {
                // The candidate is pinned before running any checks. Publication never uses HEAD.
                if (await git('remote', 'get-url', '--push', '--all', 'origin') !== deps.remote)
                  throw new Error('专用克隆的 origin 推送地址已变化');
                await git('merge-base', '--is-ancestor', base, candidate);
                signal.throwIfAborted();
                startStep('pushing', '快进推送');
                const detail = comparisonDetail(comparison);
                db.prepare('UPDATE merges SET result=?,known=?,detail=? WHERE id=?')
                  .run(candidate, comparison.known, detail, row.id);
                try {
                  await git('-c', 'push.followTags=false', '-c', 'push.recurseSubmodules=no',
                    'push', `--force-with-lease=main:${base}`, 'origin', `${candidate}:main`);
                } catch (error) {
                  await git('fetch', '--no-tags', 'origin', '+refs/heads/main:refs/remotes/origin/main');
                  const current = await git('rev-parse', 'refs/remotes/origin/main');
                  if (current !== candidate && (await git('merge-base', current, candidate).catch(() => '')) !== candidate) {
                    if (current !== base) throw new MainMoved('主线在校验期间已变化');
                    throw error;
                  }
                }
                published = detail;
              },
            });
          } finally { remaining -= performance.now() - started; }
        }, deps.signal);
        if (result.status === 'baseline') throw new Error('合入单未取得候选');
        if (result.status === 'reapproval') {
          db.prepare('UPDATE merges SET base=? WHERE id=?').run(result.base, row.id);
          const detail = '合入补丁已变化或旧合入单缺少审批记录，需要重新审批。请同步主线并重新提交 heya merge。';
          endStep(false, detail);
          transition('reapproval', detail);
        } else if (result.status === 'conflict') {
          db.prepare('UPDATE merges SET base=? WHERE id=?').run(result.base, row.id);
          const detail = redact(`变基冲突：${JSON.stringify(result.conflicts)}。解决冲突后重新提交 heya merge 并审批。`);
          endStep(false, detail);
          transition('conflict', detail);
        } else if (result.status === 'failed') {
          const detail = comparisonDetail(result);
          endStep(false, detail);
          db.prepare("UPDATE merges SET status='regression',result=?,known=?,updated=?,detail=? WHERE id=?")
            .run(result.candidate, result.known, Date.now(), detail, row.id);
        } else {
          endStep(true);
          transition('merged', result.status === 'recovered' ? (row.detail ?? '已核实上次推送') : comparisonDetail(result));
        }
        return;
      } catch (error) {
        const canRetry = remaining > 0 && !deadline?.aborted && !deps.signal?.aborted;
        if (error instanceof FullMergeTimeout && !focused && row.focusedRetries === 0) {
          if (!canRetry) { slowFull(); throw error; }
          const failedStep = step;
          db.exec('BEGIN IMMEDIATE');
          try {
            slowFull();
            endStep(false, error.message);
            db.prepare("UPDATE merges SET status='queued',result=NULL,focusedRetries=1,updated=?,detail=NULL WHERE id=?")
              .run(Date.now(), row.id);
            db.exec('COMMIT');
          } catch (retryError) {
            db.exec('ROLLBACK');
            step = failedStep;
            throw retryError;
          }
          row.focusedRetries++;
          row.result = null;
          focused = true;
          deps.log(`合入 #${row.id} ${focusedRetryDetail}`);
          continue;
        }
        if (!canRetry || !(error instanceof MainMoved) || row.retries !== 0) throw error;
        endStep(false, error.message);
        row.retries++;
        row.result = null;
        db.prepare("UPDATE merges SET status='queued',result=NULL,retries=1,updated=?,detail=? WHERE id=?")
          .run(Date.now(), error.message, row.id);
      }
    }
  } catch (error) {
    const journal = mergeRow(db, row.id);
    if (published === undefined && journal?.result && await mainContains(deps.home, deps.cwd, deps.remote, journal.result).catch(probeError => {
      deps.log(`合入 #${row.id} 核实主线失败：${describe(probeError)}`);
      return false;
    })) published = journal.detail ?? '已核实推送';
    if (published !== undefined) {
      endStep(true);
      transition('merged', published);
      deps.log(`合入 #${row.id} 已发布，执行期间遇到错误：${describe(error)}`);
      return;
    }
    if (deps.signal?.aborted) return; // Leave the marker and publication journal for launchd recovery.
    const detail = deadline?.aborted ? '合入执行超过 60 分钟' : describe(error);
    endStep(false, detail);
    transition(deadline?.aborted || error instanceof MergeTimeout || error instanceof TestSlotTimeout ? 'timeout' : 'failed', detail);
  }
}

function comparisonDetail(result: { failures: string[]; flaky: string[]; known: number }) {
  return redact([
    result.known ? `主线有 ${result.known} 个稳定失败` : '主线无稳定失败',
    ...(result.failures.length ? [`新增失败：${JSON.stringify(result.failures)}`] : []),
    ...(result.flaky.length ? [`首跑挂、重跑过：${JSON.stringify(result.flaky)}`] : []),
  ].join('\n'));
}

const describe = (error: unknown) => redact(error instanceof Error ? error.message : String(error));
type WorkerOptions = {
  home: string; cwd: string; remote: string; signal?: AbortSignal; timeout?: number; slotWait?: number; gates?: string[][];
  log(line: string): void; report(row: MergeRow): Promise<void>; alert?(row: MergeRow): Promise<void>; nightly?(detail: string, failed: boolean): Promise<void>;
};

export async function runMergeQueue(db: DatabaseSync, deps: WorkerOptions) {
  deps = { ...deps, remote: await canonicalMergeRemote(deps.remote, deps.cwd) };
  const queue = mergeQueue(deps.home);
  mkdirSync(queue, { recursive: true, mode: 0o700 });
  let release;
  try { release = acquireLock(join(deps.home, 'merge.lock')); }
  catch (error) { if (error instanceof AlreadyRunningError) return; throw error; }
  try {
    resetInterruptedMerges(db);
    const maintain = async (id?: number) => {
      const rows = db.prepare(`SELECT * FROM merges WHERE status NOT IN (${active}) AND
        (reported=0 OR (cleaned=0 AND (status='merged' OR updated<=?))) AND (? IS NULL OR id=?) ORDER BY id`)
        .all(Date.now() - 7 * 24 * hour, id ?? null, id ?? null) as MergeRow[];
      for (const row of rows) {
        if (deps.signal?.aborted) return;
        if (!row.reported) {
          try {
            await deps.report(row);
            // Persist the receipt before emitting the one-shot desktop notification.
            db.prepare('UPDATE merges SET reported=1 WHERE id=?').run(row.id);
            await deps.alert?.(row).catch(error => deps.log(`合入 #${row.id} 告警失败：${describe(error)}`));
          } catch (error) { deps.log(`合入 #${row.id} 回报失败：${describe(error)}`); }
        }
        if (!row.cleaned && (row.status === 'merged' || row.updated <= Date.now() - 7 * 24 * hour)) {
          try {
            await cleanupBranch(deps.cwd, deps.remote, row, deps.signal);
            db.prepare('UPDATE merges SET cleaned=1 WHERE id=?').run(row.id);
          } catch (error) { deps.log(`合入 #${row.id} 清理失败：${describe(error)}`); }
        }
      }
    };
    await maintain();
    while (!deps.signal?.aborted) {
      // A submission that races this cleanup keeps its launchd marker.
      for (const file of readdirSync(queue)) if (/^\d+$/.test(file)) {
        const row = mergeRow(db, Number(file));
        if (!row || terminal(row.status)) rmSync(join(queue, file), { force: true });
      }
      const row = db.prepare("SELECT * FROM merges WHERE status='queued' ORDER BY retries DESC,id LIMIT 1").get() as MergeRow | undefined;
      if (!row) { await nightlyBaseline(db, deps); return; }
      await runOne(db, row, deps);
      await maintain(row.id);
    }
  } finally { release(); }
}

async function nightlyBaseline(db: DatabaseSync, deps: WorkerOptions) {
  if (!deps.nightly || !db.prepare("SELECT 1 FROM merge_policy WHERE key='focused'").get()) return;
  const now = new Date();
  if (now.getHours() < 3) return;
  const day = now.toLocaleDateString('sv-SE');
  if (db.prepare("SELECT 1 FROM merge_policy WHERE key='nightly' AND value=?").get(day)) return;
  let detail: string | undefined, failed = false;
  try {
    const baseline = await withMergeTestSlot(deps.home, mergeSlotWaitMs, () => {
      const deadline = AbortSignal.timeout(hour);
      const signal = deps.signal ? AbortSignal.any([deadline, deps.signal]) : deadline;
      return checkStagedMerge(deps.home, deps.cwd, deps.remote, undefined, { signal, log: deps.log, service: true });
    }, deps.signal);
    if (baseline.status !== 'baseline') throw new Error('每晚基线校验未取得主线结果');
    if (baseline.known) detail = `主线有 ${baseline.known} 个稳定失败（${baseline.base}）`;
  } catch (error) {
    if (deps.signal?.aborted) return;
    detail = describe(error);
    failed = true;
  }
  db.prepare("INSERT OR REPLACE INTO merge_policy VALUES ('nightly',?)").run(day);
  if (detail) await deps.nightly(detail, failed).catch(error =>
    deps.log(`合入 #夜间校验回报失败：${describe(error)}`));
}

async function cleanupBranch(cwd: string, remote: string, row: MergeRow, signal?: AbortSignal) {
  if (!stagingRef.test(row.branch) || !sha.test(row.head)) throw new Error('队列记录的中转分支或提交号不合法');
  const options = { cwd, signal, processGroup: true };
  const current = await checked('git', ['ls-remote', '--refs', '--', remote, row.branch], options);
  if (current.trim() !== `${row.head}\t${row.branch}`) return;
  await checked('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'push.followTags=false', 'push',
    `--force-with-lease=${row.branch}:${row.head}`, '--', remote, `:${row.branch}`], options);
}
