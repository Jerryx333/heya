import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { neutralize } from '../agent/provenance.ts';
import { checked, command } from '../deploy/command.ts';
import { deployHosts, readDeployConfig } from '../deploy/config.ts';
import { hostStep, HostStepError, liveRoot, releaseRepo } from '../deploy/hosts.ts';
import { redact } from '../security/redact.ts';
import { Store } from '../store/index.ts';
import { BODY_MAX, enqueueResourceAlert, privateHome } from '../store/local-alerts.ts';
import { MergeRefused } from './errors.ts';
import { stageMerge } from './local.ts';
import { focusedRetryDetail, mergeRow, openMerges, runMergeQueue, sha, stagingRef, submitMerge, terminal, type MergeRow } from './queue.ts';

const usage = '用法为 heya merge [<分支|worktree>] [--from <任务号>] [--no-wait] [--json] 或 heya merge status [id] [--json]';
const numeric = (value?: string) => /^[1-9]\d*$/.test(value ?? '') && Number.isSafeInteger(Number(value));
const print = (row: MergeRow, json: boolean) => console.log(redact(json ? JSON.stringify(row) : format(row)));
const format = (row: MergeRow) => {
  const label = { queued: '排队', syncing: '同步', testing: '测试', pushing: '推送', merged: '已合入',
    conflict: '冲突', regression: '新增失败', timeout: '超时', failed: '失败' }[row.status];
  return [`合入 #${row.id} ${label} · ${row.branch} · ${row.head}`, row.result, row.focusedRetries ? focusedRetryDetail : null, row.detail].filter(Boolean).join('\n');
};
const label = () => `gui/${process.getuid?.()}/ai.heya.merge`;
const kick = () => command('launchctl', ['kickstart', label()]);
const wire = (value: string) => Buffer.from(value).toString('base64url');
const unwire = (value: string) => Buffer.from(value, 'base64url').toString('utf8');

function parse(args: string[]) {
  const [action] = args;
  const status = action === 'status';
  const rest = status ? args.slice(1) : [...args];
  let input: string | undefined, task: number | undefined, json = false, noWait = false;
  while (rest.length) {
    const arg = rest.shift()!;
    if (arg === '--json' && !json) json = true;
    else if (arg === '--no-wait' && !status && !noWait) noWait = true;
    else if (arg === '--from' && !status && task === undefined && numeric(rest[0])) task = Number(rest.shift());
    else if (!arg.startsWith('-') && input === undefined && (!status || numeric(arg))) input = arg;
    else throw new MergeRefused(usage);
  }
  return { status, input, task, json, noWait };
}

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

export async function runServiceCli(args: string[], home: string): Promise<number> {
  const config = readDeployConfig(home);
  const [action, first, second, third] = args;
  if (action === '--receive-report') {
    if (args.length !== 4 || !numeric(first) || !numeric(second) || !/^[\w-]{1,24000}$/.test(third ?? ''))
      throw new MergeRefused(usage);
    taskReport(home, Number(first), `merge:${second}`, redact(unwire(third!)));
    return 0;
  }
  if (action === '--run-queued' && args.length === 1) {
    if (!config.peer) throw new MergeRefused('该实例不是编排机');
    const live = liveRoot();
    const repo = existsSync(join(live, '.git')) ? live : releaseRepo();
    const abort = new AbortController();
    const stop = () => abort.abort();
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
    const db = openMerges(home);
    try {
      const upstream = (await checked('git', ['remote', 'get-url', 'origin'], { cwd: repo, signal: abort.signal })).trim();
      const remote = existsSync(resolve(repo, upstream)) ? resolve(repo, upstream) : upstream;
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
            : `合入 #${row.id} ${row.status === 'conflict' ? '冲突' : '失败'}`;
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
  const coordinator = { name: config.host, ssh: config.host, home: '.heya', label: 'ai.heya.daemon' } as const;
  try {
    const enqueue = async (staging: string, head: string, host: string, task?: number) => {
      if (!db) throw new MergeRefused('该实例不是编排机');
      if ((await command('launchctl', ['print', label()])).code) throw new MergeRefused('编排机未装 ai.heya.merge');
      const id = submitMerge(db, home, { staging, head }, host, task);
      await kick(); // QueueDirectories also wakes the service if kickstart races an active worker.
      return id;
    };
    if (action === '--submit-only') {
      if (!config.peer || (args.length !== 3 && args.length !== 4) || !stagingRef.test(first ?? '') ||
          !sha.test(second ?? '') || (args.length === 4 && !numeric(third))) throw new MergeRefused(usage);
      const id = await enqueue(first!, second!, config.peer, third === undefined ? undefined : Number(third));
      console.log(JSON.stringify({ id }));
      return 0;
    }
    const parsed = parse(args);
    async function load(id?: number) {
      if (db) return mergeRow(db, id);
      const out = await hostStep(coordinator, 'merge-status', id === undefined ? [] : [String(id)]);
      if (!out.merge) throw new Error('编排机未返回合入状态');
      return JSON.parse(out.merge) as MergeRow;
    }
    if (parsed.status) {
      const row = await load(parsed.input === undefined ? undefined : Number(parsed.input));
      if (!row) throw new MergeRefused('没有匹配的合入记录');
      print(row, parsed.json);
      return 0;
    }
    if (db && (await command('launchctl', ['print', label()])).code) throw new MergeRefused('编排机未装 ai.heya.merge');
    const staged = await stageMerge(process.cwd(), parsed.input);
    let id: number;
    if (db) id = await enqueue(staged.staging, staged.head, config.host, parsed.task);
    else {
      const out = await hostStep(coordinator, 'merge-submit',
        [staged.staging, staged.head, ...(parsed.task === undefined ? [] : [String(parsed.task)])]);
      if (!numeric(out.id)) throw new Error('编排机未返回合入单号');
      id = Number(out.id);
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
