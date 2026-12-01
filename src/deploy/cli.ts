import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { hashAgentToken } from '../agent/token.ts';
import { launchdJobPid } from '../daemon/launchd.ts';
import { requestRestart } from '../daemon/restart-queue.ts';
import { isWindows } from '../platform/index.ts';
import { redact } from '../security/redact.ts';
import { addDeploy, deploy, ensureDeploys, lastGood, pruneDeploys, setApp, type DeployOptions } from '../store/deploys.ts';
import { checkPlan, isTested, runCheck } from './check.ts';
import { checked, command, terminateCommandGroups } from './command.ts';
import { deployHosts, readDeployConfig } from './config.ts';
import { liveRoot, releaseRepo, prepareReleaseRepo, releaseFrom, makeHostStep } from './hosts.ts';
import { deploySlotWaitMs, withDeployLock, withTestSlot } from './lock.ts';
import { phoneStatus } from './phones.ts';
import { alertRollback, formatReport } from './report.ts';
import { deployExit, preflight, runDeploy } from './run.ts';
import { assertDeployable, changedAreas, Refused, resolveTarget } from './target.ts';

const INSTRUCTIONS = '用法：heya deploy [ref] [--heya auto|always|skip] [--ios auto|always|skip] [--now] [--allow-schema] [--migrate <主机>] [--no-wait] [--json] | deploy [ref] --dry-run | deploy check [ref] | deploy status [id] [--json] | deploy rollback [--to <commit>] [--allow-schema] [--no-wait] [--json]';
const defaultRef = 'origin/main';
const job = 'ai.heya.deploy';
const lockMs = 45 * 60_000;
const remoteWaitMs = 3 * 60 * 60_000;
const safeRef = /^[a-zA-Z0-9][a-zA-Z0-9_./~^@{}+-]{0,200}$/;
const safeName = /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/;
const numeric = (s?: string) => /^[1-9]\d*$/.test(s ?? '') && Number.isSafeInteger(Number(s));
const errorText = (error: unknown) => redact(error instanceof Error ? error.message : String(error));
const labelAddress = (label: string) => `gui/${process.getuid!()}/${label}`;

function parse(args: string[]) {
  const rest = args.slice();
  const action = ['check', 'status', 'rollback'].includes(rest[0] ?? '') ? rest.shift()! : 'deploy';
  const options: DeployOptions = { heya: 'auto', ios: 'auto', now: false };
  if (action === 'rollback') options.rollback = true;
  let ref: string | undefined, id: number | undefined, noWait = false, json = false, dry = false, submit = false, origin: string | undefined;
  const seen = new Set<string>();
  while (rest.length) {
    const arg = rest.shift()!;
    if (arg.startsWith('-') && seen.has(arg)) throw new Refused(INSTRUCTIONS);
    seen.add(arg);
    if (arg === '--json') json = true;
    else if (arg === '--dry-run' && action === 'deploy') dry = true;
    else if (arg === '--no-wait' && (action === 'deploy' || action === 'rollback')) noWait = true;
    else if (arg === '--submit-only' && (action === 'deploy' || action === 'rollback')) submit = true;
    else if (arg === '--from' && (action === 'deploy' || action === 'rollback')) {
      origin = rest.shift();
      if (!origin || !safeName.test(origin)) throw new Refused(INSTRUCTIONS);
    } else if (arg === '--allow-schema' && ['deploy', 'rollback'].includes(action)) options.allowSchema = true;
    else if (arg === '--now' && action === 'deploy') options.now = true;
    else if (arg === '--migrate' && action === 'deploy') {
      options.migrate = rest.shift();
      if (!options.migrate || !safeName.test(options.migrate)) throw new Refused(INSTRUCTIONS);
    }
    else if ((arg === '--heya' || arg === '--ios') && action === 'deploy') {
      const mode = rest.shift();
      if (mode !== 'auto' && mode !== 'always' && mode !== 'skip') throw new Refused(INSTRUCTIONS);
      options[arg === '--heya' ? 'heya' : 'ios'] = mode;
    } else if (arg === '--to' && action === 'rollback') {
      ref = rest.shift();
      if (!ref || !safeRef.test(ref)) throw new Refused(INSTRUCTIONS);
    } else if (action === 'status' && id === undefined && numeric(arg)) id = Number(arg);
    else if ((action === 'deploy' || action === 'check') && ref === undefined && safeRef.test(arg)) ref = arg;
    else throw new Refused(INSTRUCTIONS);
  }
  if (origin && !submit) throw new Refused(INSTRUCTIONS);
  // check 和预演只出文字，收下 --json 再给文字会让调用方解析失败。
  if (json && (action === 'check' || dry)) throw new Refused(INSTRUCTIONS);
  return { action, options, ref: ref ?? (action === 'rollback' ? '' : defaultRef), id, noWait, json, dry, submit, origin };
}

function open(home: string, readonly = false) {
  const file = join(home, 'heya.db');
  if (!readonly) {
    const db = new DatabaseSync(file);
    ensureDeploys(db);
    return db;
  }
  if (existsSync(file)) {
    const hasWal = existsSync(file + '-wal') && existsSync(file + '-shm');
    const db = new DatabaseSync(hasWal ? file : `${pathToFileURL(file).href}?immutable=1`, { readOnly: true });
    if (db.prepare("SELECT 1 FROM sqlite_master WHERE name='deploys'").get()) return db;
    db.close();
  }
  const memory = new DatabaseSync(':memory:');
  ensureDeploys(memory);
  return memory;
}

function logger(home: string, file: string) {
  const dir = join(home, 'deploys');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return (line: string) => appendFileSync(join(dir, file), `${new Date().toISOString()} ${redact(line)}\n`, { mode: 0o600 });
}

async function request(args: string[], home: string) {
  const [id, label, mode] = args;
  if (args.length !== 3 || !numeric(id) || (label !== 'ai.heya.daemon' && label !== 'ai.heya.peer-daemon') || (mode !== 'idle' && mode !== 'now')) {
    throw new Refused(INSTRUCTIONS);
  }
  if (mode === 'now' && process.env.HEYA_LESSON_OK !== 'daemon-restart-now') throw new Refused('--now 需要事故放行');
  const path = join(home, 'deploy-host', `pause-${id}`);
  const pause = readFileSync(path, 'utf8');
  if (pause !== readFileSync(join(home, 'watchdog.pause'), 'utf8') || Number(pause) <= Date.now() / 1000) throw new Refused('部署暂停无效');
  const result = await command('launchctl', ['print', labelAddress(label)]);
  return requestRestart(home, { now: Date.now, label,
    launchdPid: () => launchdJobPid(result.code === 0 ? result.out : null), requestedBy: `deploy#${id}`,
    clock: ms => new Date(ms).toLocaleTimeString('zh-CN'), out: console.error, err: console.error,
    immediate: mode === 'now', deferImmediate: () => console.log('deferred=1'),
    recorded: (requestId, dueAt) => console.log(`requestId=${requestId}\ndueAt=${dueAt}\nhostNow=${Date.now()}`) }, false);
}

async function worker(home: string, db: DatabaseSync, hosts: ReturnType<typeof deployHosts>, repo: string) {
  return withDeployLock(home, lockMs, async () => {
    const queue = join(home, 'deploy-queue');
    mkdirSync(queue, { recursive: true, mode: 0o700 });
    db.prepare("UPDATE deploys SET status='failed',finishedAt=?,error=coalesce(error,'上次编排器异常退出，需核对两台线上 HEAD') WHERE status IN ('running','checking')").run(Date.now());
    for (;;) {
      const cutoff = Date.now() - lockMs;
      db.prepare("UPDATE deploys SET status='refused',finishedAt=?,error='等待部署锁超时' WHERE status='queued' AND requestedAt<?")
        .run(Date.now(), cutoff);
      // Preserve the launchd wakeup if a submit races the worker's last SELECT.
      const queued = db.prepare("SELECT 1 FROM deploys WHERE id=? AND status='queued'");
      for (const file of readdirSync(queue)) if (numeric(file) && !queued.get(Number(file))) rmSync(join(queue, file), { force: true });
      const row = db.prepare("SELECT id FROM deploys WHERE status='queued' ORDER BY id LIMIT 1").get();
      if (!row) return 0;
      const id = Number(row.id), log = logger(home, `${id}.log`);
      const interrupted = (signal: 'SIGTERM' | 'SIGINT') => {
        terminateCommandGroups();
        let reason = `收到 ${signal}（多半是 launchd bootout / heya setup 重装）`;
        try {
          if (db.prepare('SELECT status FROM deploys WHERE id=?').get(id)?.status === 'running') {
            reason += '；需核对两台线上 HEAD 与 launchd PID；对端 watchdog.pause 停止续期，等待到期';
          }
          db.prepare("UPDATE deploys SET error=? WHERE id=? AND status IN ('running','checking')").run(reason, id);
        } catch (error) { console.error(`部署 #${id} 中断原因写入账本失败：${errorText(error)}`); }
        try { log(reason); }
        catch (error) { console.error(`部署 #${id} 中断原因写入日志失败：${errorText(error)}`); }
        process.exit(signal === 'SIGTERM' ? 143 : 130);
      };
      process.on('SIGTERM', interrupted);
      process.on('SIGINT', interrupted);
      try {
        await runDeploy(id, { db, repo, hosts, step: makeHostStep(log), log,
          testSlot: fn => withTestSlot(home, deploySlotWaitMs, fn),
          alert: message => alertRollback(join(liveRoot(), 'bin/heya'), home, redact(message)) });
      } finally {
        process.off('SIGTERM', interrupted);
        process.off('SIGINT', interrupted);
      }
      const old = pruneDeploys(db, Date.now());
      for (const obsolete of old) rmSync(join(home, 'deploys', `${obsolete}.log`), { force: true });
    }
  });
}

async function refreshPhones(db: DatabaseSync, hosts: ReturnType<typeof deployHosts>, row: NonNullable<ReturnType<typeof deploy>>) {
  if (!row.finishedAt || !row.target || !row.apps.some(app => app.kind === 'ios' && app.status === 'pending')) return row;
  const target = row.target;
  const results = await Promise.allSettled(hosts.map(host => phoneStatus(host, target, makeHostStep())));
  for (const result of results) if (result.status === 'fulfilled' && result.value.some(app => app.device)) {
    const host = result.value[0]!.host;
    db.exec('BEGIN IMMEDIATE');
    try {
      db.prepare("DELETE FROM deploy_apps WHERE deployId=? AND kind='ios' AND host=?").run(row.id, host);
      for (const app of result.value) setApp(db, row.id, app);
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  }
  return deploy(db, row.id)!;
}

const output = (row: Parameters<typeof formatReport>[0], json: boolean) => console.log(redact(json ? JSON.stringify(row) : formatReport(row)));
const kick = () => command('launchctl', ['kickstart', labelAddress(job)]);

async function waitFor(id: number, load: () => Promise<ReturnType<typeof deploy> | null>, json: boolean, nudge?: () => Promise<unknown>, remoteDeadline = Infinity) {
  const shown = new Map<number, string>();
  const deadline = Date.now() + lockMs;
  for (;;) {
    const remaining = remoteDeadline - performance.now();
    if (remaining <= 0) {
      console.error(`等待部署 #${id} 超时，部署仍在进行，请用 heya deploy status ${id} 查看`);
      return 5;
    }
    const row = await load();
    if (row === null) { await delay(Math.min(5000, Math.max(0, remoteDeadline - performance.now()))); continue; }
    if (!row) throw new Error(`没有部署记录 #${id}`);
    if (row.finishedAt !== null) { output(row, json); return deployExit(row.status) ?? 4; }
    if (row.status === 'queued') {
      if (Date.now() >= deadline) throw new Refused(`部署 #${id} 排队超过 45 分钟`);
      await nudge?.();
    }
    if (!json) for (const step of row.steps) {
      const seq = Number(step.seq);
      const state = JSON.stringify([step.finishedAt, step.detail]);
      if (shown.get(seq) === state) continue;
      console.log(redact(`#${id} ${step.host || ''} ${step.step}${step.detail ? ` · ${step.detail}` : ''}`.trimEnd()));
      shown.set(seq, state);
    }
    await delay(Math.min(5000, Math.max(0, remoteDeadline - performance.now())));
  }
}

const sshHeya = (host: string, args: string[], now = false, timeout = 90_000) => checked('ssh',
  ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=5', host,
    `HEYA_HOME="$HOME/.heya" ${now ? 'HEYA_LESSON_OK=daemon-restart-now ' : ''}"$HOME/code/ai/heya-live/bin/heya" deploy ${args.join(' ')}`], { timeout });

async function forward(args: string[], parsed: ReturnType<typeof parse>, host: string, name: string) {
  if (parsed.submit) throw new Refused('该实例不是编排机');
  if (parsed.action === 'status' || parsed.action === 'check' || parsed.dry) {
    const result = await command('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=5', host,
      `HEYA_HOME="$HOME/.heya" "$HOME/code/ai/heya-live/bin/heya" deploy ${quoteArgs(args)}`],
    { timeout: parsed.action === 'check' ? 90 * 60_000 : 90_000 });
    if (result.out) process.stdout.write(redact(result.out));
    if (result.err) process.stderr.write(redact(result.err));
    return [124, 255].includes(result.code) ? 4 : result.code;
  }
  const remote = args.filter(arg => !['--json', '--no-wait'].includes(arg));
  const submitted = JSON.parse(await sshHeya(host, [quoteArgs(remote), '--submit-only', '--json', '--from', name], parsed.options.now)) as { id: number };
  if (!numeric(String(submitted.id))) throw new Error('远端提交未返回部署 id');
  if (parsed.noWait) { console.log(parsed.json ? JSON.stringify(submitted) : `部署 #${submitted.id} 已排队`); return 0; }
  let disconnected = false;
  const deadline = performance.now() + remoteWaitMs;
  return waitFor(submitted.id, async () => {
    const result = await command('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=5', host,
      `HEYA_HOME="$HOME/.heya" "$HOME/code/ai/heya-live/bin/heya" deploy status ${submitted.id} --json`], { timeout: Math.min(90_000, Math.max(1, deadline - performance.now())) });
    if (result.code === 255 || result.code === 124) {
      if (!disconnected) console.error(`编排机暂时失联，继续重试。也可用 heya deploy status ${submitted.id} 查看`);
      disconnected = true;
      return null;
    }
    disconnected = false;
    if (result.code) throw new Error(errorText(result.err || result.out));
    return JSON.parse(result.out);
  }, parsed.json, undefined, deadline);
}

const quoteArgs = (args: string[]) => args.map(arg => `'${arg.replaceAll("'", "'\\''")}'`).join(' ');

export async function runDeployCli(args: string[], home: string, env = process.env) {
  let db: DatabaseSync | undefined;
  try {
    if (isWindows || !process.getuid) throw new Refused('部署需要 macOS 图形会话');
    if (args[0] === '--request-restart') return await request(args.slice(1), home);
    const queued = args.length === 1 && args[0] === '--run-queued';
    const parsed = parse(queued ? [] : args);
    if (parsed.options.now && env.HEYA_LESSON_OK !== 'daemon-restart-now') throw new Refused('--now 需要 HEYA_LESSON_OK=daemon-restart-now');
    const config = readDeployConfig(home);
    if (!config.peer) {
      if (queued) throw new Refused('该实例不是编排机');
      const name = config.name ?? hostname();
      if (!safeName.test(name)) throw new Refused('配置 deploy.name 作为部署发起主机名');
      return await forward(args, parsed, config.host, name);
    }
    const hosts = deployHosts(config.host, config.peer);
    const repo = releaseRepo();
    db = open(home, parsed.dry);
    if (queued) return await worker(home, db, hosts, repo);
    if (parsed.action === 'status') {
      const row = deploy(db, parsed.id);
      if (!row) throw new Refused('没有匹配的部署记录');
      const refreshed = await refreshPhones(db, hosts, row);
      const step = makeHostStep();
      const releases = await Promise.all(hosts.map(async host => {
        try {
          const ledger = lastGood(db!, host.name);
          const out = await step(host, 'status', ['release', ...(ledger?.target && ledger.releaseDigest ? [ledger.target, ledger.releaseDigest] : [])]);
          return { host: host.name, ...releaseFrom(out) };
        } catch { return { host: host.name, release: null, legacy: false, head: null, intact: false, problems: ['未核实'] }; }
      }));
      output({ ...refreshed, releases }, parsed.json);
      return 0;
    }
    if (parsed.dry || parsed.action === 'check') {
      const step = makeHostStep(), initial = await preflight({ db, hosts, step });
      const prev = initial.map(item => item.head);
      const localRepo = parsed.dry && !existsSync(repo) ? liveRoot() : repo;
      if (!parsed.dry) await prepareReleaseRepo(repo);
      const target = await resolveTarget(localRepo, parsed.ref);
      await assertDeployable(localRepo, prev, target.commit);
      const areas = await changedAreas(localRepo, prev, target.commit), gates = await checkPlan(localRepo, target.commit, areas);
      if (parsed.dry) {
        console.log(redact([`部署预演 ${target.commit} ${target.subject}`, ...initial.map(item => `  ${item.host.name} ${item.head} → ${target.commit}（预检通过）`),
          `  测试门槛 ${isTested(db, target.commit, gates) ? '已有通过记录' : '部署时运行'}`, ...gates.map(gate => `    ${gate.join(' ')}`),
          `  数据兼容闸门 ${areas.schema ? '需要 Store 副本演练' : '无需 Store 副本演练'}${areas.fileMigration ? '，需要启动迁移文件副本演练' : ''}${areas.startupMigration ? '，独立 cutover 需另行验证' : ''}`,
          ...(areas.irreversible ? [`  可能不可逆的数据库改动（${areas.irreversible}），${parsed.options.allowSchema ? '已指定 --allow-schema，仍须通过副本演练' : '正式部署会拒绝，人工确认后可用 --allow-schema'}`] : []),
          `  Heya ${parsed.options.heya}，iOS ${parsed.options.ios}`,
          '  正式部署会暂停自愈、切换两台代码并请求空闲重启。'].join('\n')));
        return 0;
      }
      const database = db;
      return await withDeployLock(home, lockMs, async () => {
        const log = logger(home, `check-${target.commit}.log`);
        const result = await withTestSlot(home, deploySlotWaitMs, () => runCheck(target.commit, { repo, db: database, gates, log }));
        console.log(redact(`${target.commit} ${result.node} ${result.detail}`));
        return result.ok ? 0 : 2;
      });
    }
    const database = db;
    const jobState = await command('launchctl', ['print', labelAddress(job)]);
    if (jobState.code) throw new Refused('编排机未装 ai.heya.deploy');
    let requestedBy: string | undefined;
    if (env.HEYA_AGENT_TOKEN) {
      try {
        const row = database.prepare('SELECT logical FROM agent_sessions WHERE tokenHash=?').get(hashAgentToken(env.HEYA_AGENT_TOKEN));
        if (typeof row?.logical === 'string') requestedBy = row.logical;
      } catch { /* Detached invocation or an uninitialized task ledger. */ }
    }
    const queue = join(home, 'deploy-queue');
    mkdirSync(queue, { recursive: true, mode: 0o700 });
    const id = addDeploy(database, parsed.origin ?? config.host, parsed.ref, parsed.options, requestedBy);
    try { writeFileSync(join(queue, String(id)), '', { mode: 0o600 }); }
    catch (error) {
      database.prepare("UPDATE deploys SET status='refused',finishedAt=?,error=? WHERE id=? AND status='queued'")
        .run(Date.now(), errorText(error), id);
      throw new Refused(`无法写入部署队列（#${id}）`);
    }
    await kick();
    if (parsed.submit || parsed.noWait) {
      console.log(parsed.json ? JSON.stringify({ id }) : `部署 #${id} 已排队`);
      return 0;
    }
    return await waitFor(id, async () => deploy(database, id), parsed.json, kick);
  } catch (error) {
    console.error(errorText(error));
    return error instanceof Refused ? 2 : 4;
  } finally { db?.close(); }
}
