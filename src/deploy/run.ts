import { redact } from '../security/redact.ts';
import { setTimeout as delay } from 'node:timers/promises';
import type { DatabaseSync } from 'node:sqlite';
import { deploy, lastGood, previousTarget, setApp, setHost, setStep, type AppRow, type DeployOptions, type DeployStatus, type HostRow } from '../store/deploys.ts';
import { checkPlan, isTested, runCheck } from './check.ts';
import { checkCompatibility } from './compatibility.ts';
import { parseHeyaCommit, swapHeya } from './heya.ts';
import { daemonFrom, readDaemon, prepareReleaseRepo, releaseFrom, releaseRepo, type Daemon, type Host, type HostStep, type StepOut } from './hosts.ts';
import { diagnose, heal } from './drift.ts';
import { phoneStatus, setIosTarget } from './phones.ts';
import { assertDeployable, changedAreas, git, hasSourceCommit, Refused, resolveTarget, SHA } from './target.ts';

type Time = { now(): number; sleep(ms: number): Promise<void> };
const wall: Time = { now: Date.now, sleep: delay };
const reason = (error: unknown) => redact(error instanceof Error ? error.message : String(error)).slice(-2500);
const peerAborted = new Error('因另一台失败而中止');
const waitRestartMs = 20 * 60_000;
const stableMs = 90_000;
const pollMs = 5000;
const shouldUpdate = (mode: DeployOptions['ios'], changed: boolean) => mode === 'always' || (mode === 'auto' && changed);
const exits: Partial<Record<DeployStatus, number>> = { done: 0, partial: 3, failed: 4, rolledback: 1, refused: 2 };

export type DeployDeps = {
  db: DatabaseSync; hosts: [Host, Host]; repo: string; step: HostStep; log(line: string): void;
  time?: Time; check?: typeof runCheck; compatibility?: typeof checkCompatibility; heya?: typeof swapHeya;
  alert?(message: string): Promise<void>;
  testSlot?<T>(fn: () => Promise<T>): Promise<T>;
};

export async function preflight(deps: Pick<DeployDeps, 'hosts' | 'db' | 'step'>, operation = deps.step) {
  return allHosts(deps.hosts, async host => {
    const last = lastGood(deps.db, host.name);
    const pending = last?.status === 'pending';
    const out = await operation(host, 'preflight', last?.target ? [last.target, ...(last.releaseDigest ? [last.releaseDigest] : [])] : []);
    const d = daemonFrom(out);
    const state = releaseFrom(out);
    const heyaCommit = parseHeyaCommit(out.heyaCommit);
    if (!d) throw new Refused(`${host.name} 后台无法核实`);
    const known = d.commit && SHA.test(d.commit) ? d.commit : null;
    if (!known && !(last?.daemonCommit === state.head && out.commitSupport === 'legacy')) {
      throw new Refused(`${host.name} 后台未报告启动提交，须先完成首次启用核验`);
    }
    const drift = diagnose(host.name, last && { host: host.name, ...last }, state, pending && known === last.daemonCommit ? null : known);
    const head = last?.target ?? known ?? state.head;
    if (!head) throw new Refused(`${host.name} 无法核实基线`);
    return { host, daemon: d, head, state, drift, releaseDigest: out.releaseDigest,
      runningCommit: known ?? head, pendingFrom: pending ? last.daemonCommit : undefined, relay: out.relay ?? '未知', relayPid: out.relayPid, heyaCommit };
  }).catch(error => { throw new Refused(reason(error)); });
}

export async function waitDaemon(host: Host, initial: Daemon | null, commit: string, until: number, time: Time,
  step: HostStep, allowPending: boolean, signal?: AbortSignal, legacy = false) {
  let candidate: Daemon | undefined, firstSeen = 0, restarted = false, missingSince: number | undefined;
  const unstable = () => new Error(`${host.name} 新后台在观察期内重启、停止或提交改变`);
  while (true) {
    signal?.throwIfAborted();
    const current = await readDaemon(host, step).catch(() => null);
    const d = current?.daemon;
    const now = time.now();
    signal?.throwIfAborted();
    if (current && current.head !== commit) throw unstable();
    if (candidate && current && !d) missingSince ??= now;
    if (missingSince !== undefined && now - missingSince >= 30_000) throw unstable();
    if (d && d.pid !== initial?.pid) {
      if (d.commit !== commit && !(legacy && !d.commit && current?.head === commit)) {
        throw new Error(`${host.name} 重启后 commit=${d.commit ?? '未知'}，预期 ${commit}`);
      }
      const boot = d.deployBoot?.pid === d.pid ? d.deployBoot : undefined;
      const previousBoot = candidate?.deployBoot;
      const replaced = candidate && (d.pid !== candidate.pid || d.startedAt !== candidate.startedAt);
      const skippedFirst = !candidate && initial?.commit !== commit && boot && boot.sequence > 1;
      if (replaced || skippedFirst) {
        const exit = boot?.lastExit;
        if (restarted || !boot || boot.commit !== commit
          || exit?.reason !== 'accounts-changed' || exit.code !== 75 || exit.cleanupError || exit.pid === d.pid
          || exit.sequence !== boot.sequence - 1
          || (candidate ? !previousBoot || previousBoot.pid !== exit.pid || previousBoot.sequence !== exit.sequence
            : boot.sequence !== 2)) throw unstable();
        restarted = true;
      } else if (missingSince !== undefined) throw unstable();
      if (!candidate || replaced) { candidate = d; firstSeen = now; }
      missingSince = undefined;
      if (now - firstSeen >= stableMs) return { daemon: d, stable: true, relay: current!.relay };
    }
    const deadline = candidate ? Math.max(firstSeen + stableMs + 3 * pollMs, (missingSince ?? -Infinity) + 30_000) : until;
    if (now >= deadline) {
      if (!candidate && allowPending && d && d.pid === initial?.pid && d.commit === initial.commit) {
        return { daemon: d, stable: false, relay: current!.relay };
      }
      if (!candidate && !current && now < deadline + 3 * pollMs) {
        await time.sleep(pollMs); continue;
      }
      throw new Error(`${host.name} 后台未在期限内完成重启或稳定性核验`);
    }
    await time.sleep(pollMs);
  }
}

async function verifyRelay(host: Host, before: string | undefined, id: number, time: Time, step: HostStep) {
  if (!before) return '部署前未运行独立 relay，未主动重启';
  let current: StepOut = {};
  const settleUntil = time.now() + 15_000;
  do {
    current = await step(host, 'status', ['relay']).catch(() => ({}));
    if (current.relayPid && current.relayCode && current.relayCode === current.relayExpected) break;
    if (time.now() >= settleUntil) break;
    await time.sleep(pollMs);
  } while (true);
  const expected = current.relayExpected;
  if (!expected) throw new Error('运行中的 relay 未报告目标代码指纹');
  if (current.relayPid && current.relayCode === expected) {
    return current.relayPid === before ? `代码指纹 ${expected} 已核实，未重启` : `已由后台重启，代码指纹 ${expected} 已核实`;
  }
  await step(host, 'relay-reload', [String(id)]);
  const until = time.now() + 60_000;
  while (time.now() < until) {
    const read = await step(host, 'status', ['relay']).catch(() => null);
    if (read) current = read;
    if (current.relayPid && current.relayCode === expected) return `已换版，代码指纹 ${expected} 已核实`;
    await time.sleep(pollMs);
  }
  throw new Error('relay 重启后未核实目标代码指纹');
}

async function allHosts<T, U>(items: T[], fn: (item: T, index: number) => Promise<U>) {
  const settled = await Promise.allSettled(items.map(fn));
  const failures = settled.filter(result => result.status === 'rejected');
  const errors = failures.flatMap(result => result.reason === peerAborted ? [] : [reason(result.reason)]);
  if (errors.length) throw new Error(errors.join('；'));
  return settled.flatMap(result => result.status === 'fulfilled' ? [result.value] : []);
}

export async function runDeploy(id: number, deps: DeployDeps): Promise<number> {
  const { db, hosts, repo, step, log, time = wall } = deps;
  const requested = deploy(db, id);
  if (!requested || requested.status !== 'queued') throw new Error('部署记录不在队列中');
  const options = JSON.parse(requested.options) as DeployOptions;
  const t0 = time.now();
  let seq = 0, target = '', phase: DeployStatus = 'refused', error = '';
  let skippedApps: string | undefined;
  const iosTrigger: Record<string, string> = {};
  let switched = false, dataGate = '无需检查', testGate = '未运行', renewError: unknown;
  let timer: NodeJS.Timeout | undefined, renewing: Promise<void> | undefined;
  const paused: Host[] = [], rows = new Map<string, HostRow>(), relay: Record<string, string> = {};
  let initial: Awaited<ReturnType<typeof preflight>> = [];
  const pause = (h: Host, mode: string, outcome?: string) => step(h, 'status', ['pause', String(id), mode, ...(outcome ? [outcome] : [])]);
  const save = (host: string, row: Partial<HostRow>) => {
    const current = { ...rows.get(host)!, ...row };
    rows.set(host, current);
    setHost(db, id, current);
  };
  async function record<T>(name: string, host: string, fn: (reportProgress: (detail: string) => void) => Promise<T>, summary?: (value: T) => string) {
    if (renewError && !['回滚', '恢复后台', '核实回滚', '核实回滚 relay'].includes(name)) throw renewError;
    const n = ++seq, start = time.now();
    setStep(db, id, n, host, name, start);
    log(`#${id} ${host} ${name}`);
    try {
      const value = await fn(detail => setStep(db, id, n, host, name, start, undefined, undefined, detail));
      const detail = summary?.(value) ?? '完成';
      setStep(db, id, n, host, name, start, time.now(), true, detail);
      return value;
    } catch (failure) {
      setStep(db, id, n, host, name, start, time.now(), false, reason(failure));
      throw failure;
    }
  }
  const checkRelay = async (host: Host, relayPid: string | undefined, legacy: boolean, restoring = false) => {
    if (legacy) { relay[host.name] = '旧版回滚，未主动重启 relay'; return true; }
    try {
      relay[host.name] = await record(restoring ? '核实回滚 relay' : '核实 relay', host.name,
        () => verifyRelay(host, relayPid, id, time, step), value => value);
      return true;
    } catch (failure) {
      relay[host.name] = reason(failure);
      return false;
    }
  };
  const heyaBefore: Record<string, string | undefined> = {};
  const pre: HostStep = (h, op, args) => record('预检', h.name, () => step(h, op, args));
  const repair = async (items: Awaited<ReturnType<typeof preflight>>) => {
    for (const item of items) {
      const reported = rows.get(item.host.name)?.healed;
      const drifts = item.drift.filter(drift => drift.kind !== 'unrecorded-daemon' || !reported?.includes(drift.daemon));
      if (!drifts.length) continue;
      try {
        const { lines, verified } = await heal({ db, log, hosts, step }, id, drifts);
        const adopted = drifts.some(drift => drift.kind === 'no-ledger');
        const fixed = drifts.some(drift => drift.kind === 'link' || drift.kind === 'damaged' || (drift.kind === 'no-ledger' && drift.adopted));
        const checked = verified.get(item.host.name);
        if (checked) {
          if (checked.state.head !== item.head) throw new Refused(`${item.host.name} 自愈后版本与基线不符`);
          item.state = checked.state;
          if (checked.digest) item.releaseDigest = checked.digest;
        }
        const row = rows.get(item.host.name)!;
        save(item.host.name, { healed: [...new Set([...(row.healed?.split('；') ?? []), ...lines])].join('；'),
          adopted: row.adopted || Number(adopted),
          status: fixed || adopted ? 'healed' : rows.get(item.host.name)!.status,
          release: item.state.release, releaseDigest: item.releaseDigest });
      } finally {
        seq = Number(db.prepare('SELECT coalesce(max(seq), 0) AS seq FROM deploy_steps WHERE deployId=?').get(id)?.seq);
      }
    }
  };
  const currentHeya = async (h: Host) => parseHeyaCommit((await step(h, 'status', ['heya']).catch((): StepOut => ({}))).heyaCommit) ?? null;
  const reload = (h: Host, mode: string) => step(h, 'restart', [String(id), mode]);
  const writePhoneRows = (value: AppRow[]) => { for (const row of value) setApp(db, id, row); };
  db.prepare("UPDATE deploys SET status='checking', startedAt=? WHERE id=?").run(t0, id);
  try {
    initial = await preflight(deps, pre);
    const prev = initial.map(item => item.head);
    for (const item of initial) {
      relay[item.host.name] = item.relay;
      save(item.host.name, { host: item.host.name, prevCommit: item.head, status: 'checking', release: item.state.release, releaseDigest: item.releaseDigest,
        daemonCommit: item.daemon.commit, daemonStartedAt: item.daemon.startedAt });
    }
    await repair(initial);
    const planTarget = async () => {
      await record('解析目标', '', async () => {
        if (repo === releaseRepo()) await prepareReleaseRepo(repo);
        else await git(repo, 'fetch', '-q', 'origin');
        const fallback = options.rollback ? previousTarget(db) : undefined;
        const ref = options.rollback && !requested.ref ? fallback : requested.ref;
        if (!ref) throw new Refused('没有可手动回滚的上一次提交');
        const resolved = await resolveTarget(repo, ref);
        target = resolved.commit;
        db.prepare('UPDATE deploys SET target=?,subject=? WHERE id=?').run(target, resolved.subject, id);
        if (!options.rollback) await assertDeployable(repo, prev, target);
        else {
          for (const head of prev) if ((await git(repo, 'merge-base', target, head)).trim() !== target) {
            throw new Refused('回滚目标须是两台线上提交的祖先');
          }
        }
      });
      const versioned = (await git(repo, 'ls-tree', target, '--', 'src/release.ts')).trim() !== '';
      // A worktree host moves onto release dirs only when this deploy names it (--migrate), one Mac at a time;
      // every other worktree host keeps the git checkout, so an unnamed deploy never migrates anything.
      if (options.migrate && !hosts.some(h => h.name === options.migrate)) throw new Refused(`没有名为 ${options.migrate} 的主机`);
      if (options.migrate && !versioned) throw new Refused('目标提交还不支持版本目录，不能迁移');
      const migrates = (item: { host: Host; state: { legacy: boolean } }) => versioned && item.state.legacy && item.host.name === options.migrate;
      const releaseHost = (item: { host: Host; state: { legacy: boolean } }) => !item.state.legacy || migrates(item);
      if (initial.every(item => item.head === target && item.daemon.commit === target && !item.pendingFrom && !migrates(item))) {
        testGate = '两台已在目标提交，无事可做';
        for (const h of hosts) save(h.name, { status: 'done' });
        phase = 'done';
        return undefined;
      }
      const areas = await changedAreas(repo, prev, target);
      const appBase = initial.flatMap(item => item.pendingFrom ? [item.pendingFrom] : []);
      const apps = appBase.length ? await changedAreas(repo, appBase, target) : areas;
      if (!options.rollback) {
        testGate = await record('上线门槛', '', async () => {
          const gates = await checkPlan(repo, target, areas);
          if (isTested(db, target, gates)) return '已有同一提交和门槛的通过记录';
          const check = await (deps.check ?? runCheck)(target, { repo, db, gates, log });
          if (!check.ok) throw new Refused(`提交未通过门槛：${check.detail}`);
          return `${check.node} 通过`;
        }, value => value);
      } else testGate = '人工回滚模式';
      return { areas, apps, versioned, migrates, releaseHost };
    };
    const plan = !options.rollback && deps.testSlot ? await deps.testSlot(planTarget) : await planTarget();
    if (!plan) return 0;
    const { areas, apps, versioned, migrates, releaseHost } = plan;
    if (areas.schema || areas.fileMigration) {
      const startupNote = areas.startupMigration ? '；独立 cutover 需另行验证' : '';
      const rollbackNote = options.rollback && areas.irreversible ? `；回滚反向差异含可能不可逆的 DDL（${areas.irreversible}）` : '';
      dataGate = `需要 Store${areas.fileMigration ? ' 和启动迁移文件' : ''}副本演练${startupNote}${rollbackNote}`;
      await record('数据兼容闸门', '', async reportProgress => {
        if (areas.irreversible && !options.rollback && !options.allowSchema) throw new Refused(`检测到可能不可逆的数据库改动（${areas.irreversible}），人工确认后可用 --allow-schema`);
        await (deps.compatibility ?? checkCompatibility)(repo, hosts, prev, target, step, options.allowSchema, {
          files: areas.fileMigration, rollback: options.rollback, reportProgress,
        });
        dataGate = `新旧版本 Store 构造时的建表和改表已通过副本演练（运行时建表未演练）${areas.fileMigration ? '；已演练启动迁移文件读写' : ''}${startupNote}${rollbackNote}`;
      }, () => dataGate);
    }
    // Recheck after tests and rehearsal. Claim only a maintenance pause we own.
    const recent = await preflight(deps, pre);
    for (const [i, item] of recent.entries()) if (item.head !== prev[i]) throw new Refused(`${item.host.name} 门槛期间 HEAD 已变化`);
    await repair(recent);
    initial = recent;
    for (const item of recent) heyaBefore[item.host.name] = item.heyaCommit;
    await allHosts(hosts, async h => {
      try { await pause(h, 'begin'); paused.push(h); }
      catch (failure) { await pause(h, 'end').catch(() => {}); throw failure; }
    });
    timer = setInterval(() => {
      if (!renewing) renewing = allHosts(paused, h => pause(h, 'renew')).then(() => {}, failure => { renewError = failure; })
        .finally(() => { renewing = undefined; });
    }, 5 * 60_000);
    timer.unref();
    db.prepare("UPDATE deploys SET status='running' WHERE id=?").run(id);
    const releaseHosts = initial.filter(releaseHost).map(item => item.host);
    const useReleases = releaseHosts.length > 0;
    // The layout migration also moves heya-ios-main onto the release, whatever the iOS diff says (same-commit M->M too).
    const migrating = initial.some(migrates);
    if (useReleases) await allHosts(releaseHosts, async host => {
      const out = await record('准备版本', host.name, () => step(host, 'stage', [String(id), target]));
      save(host.name, { npmCi: Number(out.npmCi ?? '0') });
    });
    switched = true;
    await allHosts(initial, async item => {
      const { host, head } = item;
      if (releaseHost(item)) {
        const out = await record('换代码', host.name, () => step(host, 'switch', [String(id), head, target]));
        if (out.head !== target) throw new Error(`${host.name} switch 回执无效`);
        if (versioned && !/^sha256:[a-f0-9]{64}$/.test(out.releaseDigest ?? '')) throw new Error(`${host.name} switch 清单回执无效`);
        save(host.name, { release: versioned ? target : null, releaseDigest: out.releaseDigest });
        return;
      }
      if (head === target) return;
      const out = await record('换代码', host.name, () => step(host, 'checkout', [String(id), head, target, '0']));
      if (out.head !== target || !/^[01]$/.test(out.npmCi ?? '')) throw new Error(`${host.name} checkout 回执无效`);
      save(host.name, { npmCi: Number(out.npmCi) });
    });
    const legacy = options.rollback && !await hasSourceCommit(repo, target);
    const controller = new AbortController();
    const watched = await allHosts(initial, async item => {
      const { host, daemon, head, runningCommit } = item;
      try {
        // Same commit already running: only the Mac this deploy migrates needs a restart onto its release dir.
        if (daemon.commit === target && !migrates(item)) {
          const current = await readDaemon(host, step).catch(() => null);
          if (current?.daemon?.commit === target) {
            save(host.name, { status: 'done', daemonStartedAt: current.daemon.startedAt, daemonCommit: target });
            return true;
          }
        }
        let receipt: StepOut = {};
        const latest = await readDaemon(host, step).catch(() => null);
        if (!latest?.daemon || latest.daemon.pid === daemon.pid) {
          controller.signal.throwIfAborted();
          if (legacy) await record('恢复旧版后台', host.name, () => reload(host, 'recover'));
          else {
            receipt = await record('请求重启', host.name, () => reload(host, options.now ? 'now' : 'idle'),
              out => out.deferred === '1' ? '后台忙，已登记空闲重启' : `最早 ${new Date(Number(out.dueAt)).toLocaleTimeString('zh-CN')}`);
            if (!(Number(receipt.requestId) > 0) || !(Number(receipt.dueAt) > 0)) throw new Error(`${host.name} 重启回执无效`);
            save(host.name, { restartRequestId: Number(receipt.requestId), dueAt: Number(receipt.dueAt) });
          }
        }
        const waitUntil = time.now() + Math.max(0, Number(receipt.dueAt) - (Number(receipt.hostNow) || time.now()) || 0) + waitRestartMs;
        const state = await record('核实后台', host.name, () => waitDaemon(host, daemon, target, waitUntil, time, step, !legacy, controller.signal, legacy),
          value => value.stable ? (value.daemon.commit ? '提交正确，稳定 90 秒' : '旧版未报告提交，已核实 HEAD 和新 PID，稳定 90 秒') : '已合入，下次统一重启时生效');
        relay[host.name] = state.relay;
        save(host.name, { status: state.stable ? 'done' : 'pending', daemonStartedAt: state.daemon.startedAt,
          daemonCommit: state.daemon.commit ?? (state.stable && legacy ? target : runningCommit ?? head) });
        return state.stable;
      } catch (failure) {
        controller.abort(peerAborted);
        throw failure;
      }
    });
    let partial = watched.some(stable => !stable);
    phase = partial ? 'partial' : 'done';
    if (partial) for (const host of hosts) relay[host.name] = '有后台待重启，部署未主动重启 relay';
    else {
      const checked = await Promise.all(initial.map(({ host, relayPid }) => checkRelay(host, relayPid, !!legacy)));
      partial = checked.some(ok => !ok);
    }
    if (watched.some(stable => !stable)) skippedApps = '后台待重启，本次跳过 Heya 换版和手机部署';
    if (!skippedApps && !options.rollback) {
      if (shouldUpdate(options.heya, areas.mac || apps.mac)) {
        try {
          const result = await record('Heya', '', () => (deps.heya ?? swapHeya)(repo, target, t0, hosts[1].ssh!, log));
          for (const [index, host] of hosts.entries()) {
            const ok = index ? result.remote : result.local;
            setApp(db, id, { kind: 'heya', host: host.name, device: '', at: time.now(), commit: ok ? result.version : await currentHeya(host),
              status: ok ? 'done' : 'failed', ...(!ok ? { detail: '换版或在线校验失败' } : {}) });
            partial ||= !ok;
          }
        } catch (failure) {
          for (const host of hosts) setApp(db, id, { kind: 'heya', host: host.name, device: '', at: time.now(), commit: await currentHeya(host), status: 'failed', detail: reason(failure) });
          partial = true;
        }
      } else for (const host of hosts) {
        setApp(db, id, { kind: 'heya', host: host.name, device: '', at: time.now(), commit: heyaBefore[host.name] ?? null, status: 'unchanged' });
      }
      if (options.ios !== 'skip' && (shouldUpdate(options.ios, areas.ios || apps.ios) || migrating)) {
        await Promise.all(hosts.map(async h => {
          try {
            const out = await record('排队补装手机', h.name, () => setIosTarget(h, id, target, step), value => value.iosMode ?? '已登记目标');
            iosTrigger[h.name] = out.iosMode ?? '已登记目标';
          } catch (failure) { iosTrigger[h.name] = reason(failure); }
        }));
        const until = time.now() + 15 * 60_000;
        let phoneRows: AppRow[];
        do {
          phoneRows = (await Promise.all(hosts.map(async h => {
            try { return await phoneStatus(h, target, step, time.now()); }
            catch (failure) { return [{ kind: 'ios' as const, host: h.name, device: '', commit: null, status: 'pending', at: time.now(),
              detail: reason(failure) }]; }
          }))).flat();
          writePhoneRows(phoneRows);
          if (phoneRows.every(row => row.status === 'done') || time.now() >= until) break;
          await time.sleep(15_000);
        } while (true);
        partial ||= phoneRows.some(row => row.status === 'pending');
      }
    }
    if (migrating && options.ios !== 'skip' && (skippedApps || options.rollback)) await Promise.all(initial.filter(migrates).map(async ({ host: h }) => {
      try { iosTrigger[h.name] = (await record('迁移手机目录', h.name, () => setIosTarget(h, id, target, step), value => value.iosMode ?? '已登记目标')).iosMode ?? '已登记目标'; }
      catch (failure) { iosTrigger[h.name] = reason(failure); partial = true; }
    }));
    if (useReleases) await Promise.all(hosts.map(async (host, index) => {
      if (!releaseHosts.includes(host)) return;
      try {
        const active = rows.get(host.name)?.daemonCommit;
        const protect = [...new Set([prev[index]!, target, ...(active && SHA.test(active) ? [active] : [])])];
        await record('清理版本', host.name, () => step(host, 'prune', [String(id), ...protect]));
      }
      catch (failure) { partial = true; log(reason(failure)); }
    }));
    phase = partial ? 'partial' : 'done';
  } catch (failure) {
    error = reason(failure);
    if (switched && phase !== 'done' && phase !== 'partial') {
      try {
        const restored = await Promise.allSettled(initial.map(async item => {
          const { host, head } = item;
          const forceCi = rows.get(host.name)?.npmCi === 1 || (await changedAreas(repo, [head], target)).lock ? '1' : '0';
          await record('回滚', host.name, async () => {
            const out = await step(host, 'rollback', [String(id), target, head, forceCi, String(item.daemon.pid)]);
            if (out.head !== head) throw new Error(`${host.name} 回滚 checkout 无效`);
            save(host.name, { release: item.state.release, releaseDigest: item.releaseDigest });
            return out;
          }, value => value.migrationFiles ? `旧版副本演练覆盖 ${value.migrationFiles}，仅按需恢复供应商文件` : 'HEAD 已为原提交，跳过启动迁移文件演练');
          return item;
        }));
        await allHosts(restored, async item => {
          if (item.status === 'rejected') throw item.reason;
          const { host, head, relayPid, daemon, runningCommit, pendingFrom } = item.value;
          let current: Awaited<ReturnType<typeof readDaemon>> | undefined;
          for (let attempt = 0; attempt < 3 && !current; attempt++) {
            try { current = await readDaemon(host, step); }
            catch (failure) { if (attempt === 2) throw failure; await time.sleep(pollMs); }
          }
          const active = current?.daemon;
          if (pendingFrom && active && active.pid === daemon.pid && active.commit === runningCommit && runningCommit !== head) {
            save(host.name, { status: 'pending', daemonCommit: runningCommit, daemonStartedAt: active.startedAt });
            relay[host.name] = '后台仍待生效，部署未主动重启 relay';
            return;
          }
          const legacy = !await hasSourceCommit(repo, head);
          if (active && (active.commit === head || (legacy && !active.commit && active.pid === daemon.pid && runningCommit === head))) {
            save(host.name, { status: 'rolledback', daemonCommit: head, daemonStartedAt: active.startedAt });
            await checkRelay(host, relayPid, legacy, true);
            return;
          }
          await record('恢复后台', host.name, () => reload(host, 'recover'));
          const state = await record('核实回滚', host.name, () => waitDaemon(host, active ?? null, head,
            time.now() + 120_000, time, step, false, undefined, legacy),
            value => value.daemon.commit ? '提交正确，稳定 90 秒' : '旧版未报告提交，已核实 HEAD 和新 PID，稳定 90 秒');
          save(host.name, { status: 'rolledback', daemonCommit: state.daemon.commit ?? head, daemonStartedAt: state.daemon.startedAt });
          await checkRelay(host, relayPid, legacy, true);
        });
        phase = 'rolledback';
      } catch (rollback) {
        phase = 'failed';
        error = `回滚失败，人工核对两台的 HEAD、运行提交与 launchd PID，再按部署文档恢复。 ${reason(rollback)}；原错误：${error}`;
        await deps.alert?.(error).catch(alert => log(`告警失败：${reason(alert)}`));
      }
    } else if (phase === 'done' || phase === 'partial') phase = 'partial';
  } finally {
    if (timer) clearInterval(timer);
    await renewing;
    const ended = await Promise.allSettled(paused.map(h => pause(h, 'end', phase === 'done' ? 'success' : 'failure')));
    const warnings = ended.flatMap((item, i) => item.status === 'fulfilled' && item.value.snapshotPrune
      ? [`${paused[i]!.name} ${item.value.snapshotPrune}`] : []);
    for (const warning of warnings) log(warning);
    const cleanupErrors = ended.flatMap(item => item.status === 'rejected' ? [reason(item.reason)] : []);
    if (cleanupErrors.length) {
      error = [error, `watchdog.pause 清理失败，等到期：${cleanupErrors.join('；')}`].filter(Boolean).join('；');
      if (phase === 'done') phase = 'partial';
    }
    db.prepare('UPDATE deploys SET status=?,finishedAt=?,error=?,summary=? WHERE id=?')
      .run(phase, time.now(), error || null, JSON.stringify({ testGate, dataGate, relay, skippedApps, iosTrigger, heyaBefore, warnings,
        rollback: phase === 'rolledback' ? '已恢复代码，保留当前配置与数据库。钥匙串不回滚。' : options.rollback || (switched && phase === 'failed') ? '钥匙串不回滚。' : null }), id);
    if (error) log(error);
  }
  return exits[phase] ?? 4;
}

export function deployExit(status: DeployStatus) { return exits[status]; }
