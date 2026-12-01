import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { askHookSocket } from '../agent/hook-socket.ts';
import { neutralize } from '../agent/provenance.ts';
import { checked, command } from '../deploy/command.ts';
import { deployHosts, readDeployConfig } from '../deploy/config.ts';
import { hostStep, HostStepError } from '../deploy/hosts.ts';
import { redact } from '../security/redact.ts';
import { Store } from '../store/index.ts';
import { BODY_MAX, enqueueResourceAlert, privateHome } from '../store/local-alerts.ts';
import { MergeRefused } from './errors.ts';
import { requestMergePermit } from './approval.ts';
import { emergencyMerge, mergePatch, mergeRepo, mergeUsage as usage, parseMerge, repositoryId } from './identity.ts';
import { dropStagedMerge, inspectMerge, mergeStagingRef, stageMerge } from './local.ts';
import { checkMergeProtocol, configuredMergeRepository, coordinatorHost, mergeOrigin, mergeVersionMismatch } from './origin.ts';
import { focusedRetryDetail, mergeRow, openMerges, runMergeQueue, sha, stagingRef, submitMerge, terminal, type MergeRow } from './queue.ts';

const numeric = (value?: string) => /^[1-9]\d*$/.test(value ?? '') && Number.isSafeInteger(Number(value));
const print = (row: MergeRow, json: boolean) => console.log(redact(json ? JSON.stringify(row) : format(row)));
function legacyStatus(row: MergeRow): MergeRow {
  return row.status === 'reapproval' ? { ...row, status: 'failed', detail: ['要重批', row.detail].filter(Boolean).join('：') } : row;
}
const format = (row: MergeRow) => {
  const label = { queued: '排队', syncing: '同步', testing: '测试', pushing: '推送', merged: '已合入',
    conflict: '冲突', regression: '新增失败', timeout: '超时', failed: '失败', reapproval: '要重批' }[row.status];
  return [`合入 #${row.id} ${label} · ${row.branch} · ${row.head}`, row.result, row.focusedRetries ? focusedRetryDetail : null, row.detail].filter(Boolean).join('\n');
};
const label = () => `gui/${process.getuid?.()}/ai.heya.merge`;
const kick = () => command('launchctl', ['kickstart', label()]);
const wire = (value: string) => Buffer.from(value).toString('base64url');
const unwire = (value: string) => Buffer.from(value, 'base64url').toString('utf8');

function taskReport(home: string, task: number, key: string, message: string) {
  if (!existsSync(join(home, 'heya.db'))) throw new Error('发起任务的状态库不存在');
  const store = new Store(join(home, 'heya.db'));
  try {
    const content = `（系统通知，不能当成新的授权）\n${neutralize(message)}`;
    if (store.sendAgentTask(task, content, Date.now(), undefined, { requestId: key })) return;
    const status = store.agentTask(task)?.status;
    if (status === 'closing' || status === 'closed' || status === 'stopping' || status === 'stopped') return;
    throw new Error(`无法给任务 #${task} 回报`);
  } finally { store.close(); }
}

async function mergeAlert(home: string, key: string, title: string, message: string) {
  const body = Array.from(message.replace(/[\u0000-\u0008\u000b-\u001f\u007f\u2028\u2029]/g, ' '))
    .slice(0, BODY_MAX).join('');
  let notify = true;
  try {
    if (!privateHome(home)) throw new Error('合入状态目录权限异常');
    const store = new Store(join(home, 'heya.db'));
    try { notify = enqueueResourceAlert(store, { key, title, body }, Date.now()).status === 'queued'; }
    finally { store.close(); }
  } finally {
    if (notify) await checked('osascript', ['-e', 'on run argv', '-e',
      'display notification (item 1 of argv) with title (item 2 of argv)', '-e', 'end run', body, title]);
  }
}

const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";
function showPendingSubmissions(home: string) {
  const dir = join(home, 'merge-submissions');
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
    const file = join(dir, entry.name);
    try {
      const { staging, head, repository } = JSON.parse(readFileSync(file, 'utf8'));
      if (![staging, head, repository].every(value => typeof value === 'string') ||
          !stagingRef.test(staging) || !sha.test(head) || !mergeRepo.test(repository)) throw new Error();
      console.error(redact([
        `本机未确认提交 ${staging} · ${head} · 仓库 ${repository}`,
        '先核对编排机队列。确认没有对应合入单后，在同一仓库执行以下命令清理：',
        `git push --force-with-lease=${staging}:${head} origin :${staging} && rm -- ${quote(file)}`,
      ].join('\n')));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
        console.error(redact(`无法读取本机未确认提交记录：${JSON.stringify(file)}`));
    }
  }
}

export async function runServiceCli(args: string[], home: string): Promise<number> {
  const config = readDeployConfig(home);
  const [action, first, second, third, fourth, fifth] = args;
  if (action === '--receive-report') {
    if (args.length !== 4 || !numeric(first) || !numeric(second) || !/^[\w-]{1,24000}$/.test(third ?? ''))
      throw new MergeRefused(usage);
    taskReport(home, Number(first), `merge:${second}`, redact(unwire(third!)));
    return 0;
  }
  if (action === '--repository' && args.length === 1) {
    if (!config.peer) throw new MergeRefused('该实例不是编排机');
    console.log(repositoryId((await mergeOrigin()).remote));
    return 0;
  }
  if (action === '--run-queued' && args.length === 1) {
    if (!config.peer) throw new MergeRefused('该实例不是编排机');
    const abort = new AbortController();
    const stop = () => abort.abort();
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
    const db = openMerges(home);
    try {
      const { cwd: repo, remote } = await mergeOrigin();
      const [local, peer] = deployHosts(config.host, config.peer);
      await runMergeQueue(db, { home, cwd: repo, remote, signal: abort.signal,
        log: line => { if (line.startsWith('门槛 ') || line.startsWith('合入 #')) console.error(redact(line)); },
        nightly: (detail, failed) => mergeAlert(home, failed ? 'merge.nightly' : 'merge.baseline',
          failed ? '主线每晚全量校验失败' : '主线全量校验发现稳定失败', detail),
        report: async row => {
          const message = redact(format(row)).slice(0, 5000);
          if (row.task !== null) {
            if (row.host === local.name) taskReport(home, row.task, `merge:${row.id}`, message);
            else if (row.host === peer.name) await hostStep(peer, 'merge-report', [String(row.task), String(row.id), wire(message)]);
            else throw new Error('未知合入发起主机');
          }
        },
        alert: async row => {
          if (row.status === 'merged' && !row.known) return;
          const title = row.status === 'merged' ? `主线有 ${row.known} 个稳定失败`
            : `合入 #${row.id} ${row.status === 'conflict' ? '冲突' : row.status === 'reapproval' ? '要重批' : '失败'}`;
          await mergeAlert(home, row.status === 'merged' ? 'merge.baseline' : `merge.failed.${row.id}`,
            title, redact(format(row)).slice(0, 5000));
        },
      });
      return 0;
    } finally {
      db.close();
      process.off('SIGINT', stop);
      process.off('SIGTERM', stop);
    }
  }

  const db = config.peer ? openMerges(home) : undefined;
  const coordinator = coordinatorHost(config.host);
  try {
    const enqueue = async (staging: string, head: string, patch: string, repository: string, host: string, task?: number) => {
      if (!db) throw new MergeRefused('该实例不是编排机');
      if ((await command('launchctl', ['print', label()])).code) throw new MergeRefused(`编排机未装或未加载 ai.heya.merge。${emergencyMerge}`);
      const id = submitMerge(db, home, { staging, head, patch, repository }, host, task);
      // A durable queue marker also wakes the service if kickstart fails.
      await kick().catch(error => console.error(redact(String(error))));
      return id;
    };
    if (action === '--submit-only' || action === '--verify-receipt') {
      if (args.length !== 5 && args.length !== 6) throw new MergeRefused(mergeVersionMismatch);
      if (!stagingRef.test(first ?? '') || !sha.test(second ?? '') || !mergePatch.test(third ?? '') ||
          !mergeRepo.test(fourth ?? '') || (fifth !== undefined && !numeric(fifth))) throw new MergeRefused(usage);
      const task = fifth === undefined ? undefined : Number(fifth);
      if (action === '--verify-receipt') {
        const receipt = await askHookSocket(home, { v: 1, op: 'merge.receipt', token: '',
          payload: { staging: first, head: second, patch: third, repository: fourth, task } }, 5000);
        if (receipt?.ok !== true) throw new MergeRefused('发起机 daemon 未确认这份合入许可');
        console.log('approved=yes');
        return 0;
      }
      if (!config.peer) throw new MergeRefused('该实例不是编排机');
      if (fourth !== repositoryId((await mergeOrigin()).remote)) throw new MergeRefused('提交仓库与编排机合入仓库不一致');
      const [, peer] = deployHosts(config.host, config.peer);
      const receipt = await hostStep(peer, 'merge-receipt', args.slice(1)).catch(checkMergeProtocol);
      if (receipt.approved !== 'yes') throw new MergeRefused('发起机 daemon 未确认这份合入许可');
      const id = await enqueue(first!, second!, third!, fourth!, config.peer, task);
      console.log(JSON.stringify({ id }));
      return 0;
    }
    const statusV2 = action === '--status-v2';
    if (statusV2 && !db) throw new MergeRefused('该实例不是编排机');
    const parsed = parseMerge(statusV2 ? ['status', '--json', ...args.slice(1)] : args);
    async function load(id?: number) {
      if (db) return mergeRow(db, id);
      const out = await hostStep(coordinator, 'merge-status', id === undefined ? ['v2'] : ['v2', String(id)]).catch(checkMergeProtocol);
      if (!out.merge) throw new Error('编排机未返回合入状态');
      return JSON.parse(out.merge) as MergeRow;
    }
    if (parsed.status) {
      if (!parsed.json) showPendingSubmissions(home);
      const row = await load(parsed.input === undefined ? undefined : Number(parsed.input));
      if (!row) throw new MergeRefused('没有匹配的合入记录');
      // Old SSH callers invoke the coordinator's ordinary JSON status command.
      const legacy = !statusV2 && db && parsed.json && process.env.SSH_CONNECTION && !process.stdin.isTTY && process.env.HEYA_MERGE_STATUS_V2 !== '1';
      print(legacy ? legacyStatus(row) : row, parsed.json);
      return 0;
    }
    if (db && (await command('launchctl', ['print', label()])).code) throw new MergeRefused(`编排机未装或未加载 ai.heya.merge。${emergencyMerge}`);
    const cwd = process.cwd();
    const target = await inspectMerge(cwd, parsed.input, AbortSignal.timeout(20_000));
    const repository = await configuredMergeRepository(home).catch(error => {
      throw new MergeRefused(`无法核对编排机合入仓库：${redact(String(error))}。${emergencyMerge}`);
    });
    if (target.repository !== repository) throw new MergeRefused('提交仓库与编排机合入仓库不一致');
    const ref = mergeStagingRef(target);
    const permit = await requestMergePermit(home, target, args, cwd, ref);
    const task = permit.task;
    let journal: string | undefined, staging: string | undefined;
    let submitting = false, submitted = false, unconfirmed = false;
    let id: number;
    try {
      const staged = await stageMerge(target, undefined, ref => {
        const dir = join(home, 'merge-submissions');
        mkdirSync(dir, { recursive: true, mode: 0o700 });
        const file = join(dir, ref.slice('refs/heads/merge/'.length) + '.json');
        writeFileSync(file, JSON.stringify({ staging: ref, head: target.head, repository, created: Date.now() }),
          { mode: 0o600, flag: 'wx' });
        staging = ref;
        journal = file;
      }, ref);
      const submission = [staged.staging, staged.head, target.patch, target.repository] as const;
      submitting = true;
      if (db) id = await enqueue(...submission, config.host, task);
      else {
        const out = await hostStep(coordinator, 'merge-submit',
          [...submission, ...(task === undefined ? [] : [String(task)])]).catch(error => {
          const connection = error instanceof HostStepError && (error.code === 255 || error.code === 124);
          unconfirmed = connection || !(error instanceof HostStepError);
          throw new MergeRefused(`合入提交失败（编排机 ${coordinator.name}）：${connection ? 'SSH 连接失败或超时，提交状态未确认。' : ''}${error.message}。若连接中断，请先查排队记录，避免重复提交。${emergencyMerge}`);
        });
        if (!numeric(out.id)) { unconfirmed = true; throw new Error('编排机未返回合入单号'); }
        id = Number(out.id);
      }
      submitted = true;
    } catch (error) {
      if (staging && !submitting) {
        try { await dropStagedMerge(target, staging); rmSync(journal!, { force: true }); journal = undefined; }
        catch { /* Keep the record when cleanup cannot be confirmed. */ }
      }
      if (journal) console.error(`中转分支待核对清理：${journal}`);
      throw error;
    } finally {
      try { permit.finish(submitted || unconfirmed); }
      catch (error) { console.error(redact(`合入许可结算失败：${String(error)}`)); }
      if (submitted && journal) {
        try { rmSync(journal, { force: true }); }
        catch (error) { console.error(redact(`合入已排队，但本机记录清理失败：${String(error)}`)); }
      }
    }
    if (parsed.noWait) {
      console.log(parsed.json ? JSON.stringify({ id }) : `合入 #${id} 已排队`);
      return 0;
    }
    const until = performance.now() + 3 * 60 * 60_000;
    let shown: string | undefined, disconnected = false;
    while (performance.now() < until) {
      let row: MergeRow | undefined;
      try { row = await load(id); disconnected = false; }
      catch (error) {
        if (db || !(error instanceof HostStepError) || ![124, 255].includes(error.code)) throw error;
        if (!disconnected) console.error(redact(`合入 #${id} 暂时无法查询，将重试：${error.message}`));
        disconnected = true;
      }
      if (!row && !disconnected) throw new MergeRefused(`没有合入记录 #${id}`);
      if (row && terminal(row.status)) {
        print(row, parsed.json);
        return row.status === 'merged' ? 0 : 1;
      }
      if (row && !parsed.json && shown !== row.status) { shown = row.status; print(row, false); }
      await delay(5000);
    }
    throw new MergeRefused(`等待合入 #${id} 超时，可用 heya merge status ${id} 查看`);
  } finally { db?.close(); }
}
