import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import test, { type TestContext } from 'node:test';
import { spawnSync } from 'node:child_process';
import { acquireLock, lockHeld } from '../src/daemon/lock.ts';
import { openWindowsServiceLog, windowsServiceLogPath } from '../src/daemon/windows-service-log.ts';
import { windowsActivationChecks } from '../src/daemon/windows-activation.ts';
import { RESTART_DUE, RestartQueue } from '../src/daemon/restart-queue.ts';
import { installWindowsTask, restartInstalledWindowsTask, tailscaleUnattended, uninstallWindowsTask, waitForWindowsServiceReady, windowsService, windowsServiceDoctorFailed, windowsServiceStatus } from '../src/daemon/windows-service.ts';
import { WINDOWS_UPDATE_DUE, FAILURE_BUDGET, FatalWindowsServiceConfiguration, liveSupervisor, readSupervisor, superviseWindows, supervisorLock, type SupervisorDeps, type SupervisorSnapshot } from '../src/daemon/windows-supervisor.ts';
import { windowsPowerShell } from '../src/platform/windows-powershell.ts';
import { ensureIndependentHc } from '../src/platform/windows-hc-service.ts';
import { taskMatches, withWindowsAutostart, windowsTaskDefinition, windowsTaskName, windowsTaskInstallAccess, windowsTaskScheduler, windowsTaskStartDeferral, type TaskInspection } from '../src/platform/windows-task.ts';
import { rememberSecret } from '../src/security/redact.ts';
import { Store } from '../src/store/index.ts';
import { openRestartRequests } from '../src/store/restart-requests.ts';

const sid = 'S-1-5-21-111';
const state = 'D:\\用户 空格 # % ()\\heya';
const executable = 'C:\\Program Files\\nodejs\\node.exe';
const bootstrap = 'C:\\中文 & # % (dev)\\heya\\bin\\heya-bootstrap.mjs';
const expected = windowsTaskDefinition(state, sid, executable, bootstrap);
const created = '2026-11-25T03:00:00.0000000Z';
const snapshot = (generation = 'cccccccc-cccc-4ccc-accc-cccccccccccc', daemonReady = true): SupervisorSnapshot => ({
  generation, supervisor: { pid: 100, created }, daemon: { pid: 101, created }, daemonReady, hcReady: true, failures: 0, errorCode: null,
});

function home(t: TestContext): string {
  const path = mkdtempSync(join(tmpdir(), 'heya-service-'));
  mkdirSync(join(path, 'runtime'));
  t.after(() => rmSync(path, { recursive: true }));
  return path;
}

function fakeScheduler(initial: TaskInspection | null = null, changeOnRegister = false) {
  let current = initial;
  const ops: string[] = [];
  const nameForTest = initial?.definition.name ?? expected.name;
  return { ops, read: () => current,
    register(definition: typeof expected, replace = false) {
      assert.equal(current !== null, replace);
      ops.push('register');
      current = { definition: { ...definition, ...(changeOnRegister ? { level: 'Highest' } : {}) }, status: 'Ready', lastResult: 0 };
    },
    enable(name: string) {
      assert.equal(name, nameForTest); ops.push('enable');
      current = { ...current!, status: 'Ready', definition: { ...current!.definition, enabled: true } };
    },
    start(name: string) { assert.equal(name, nameForTest); ops.push('start'); current!.status = 'Running'; },
    stop(name: string) { assert.equal(name, nameForTest); ops.push('stop'); current!.status = 'Ready'; },
    remove(name: string) { assert.equal(name, nameForTest); ops.push('remove'); current = null; },
  };
}

test('Windows task identity and definition use fixed S4U boot settings and preserve literal Unicode paths', () => {
  assert.equal(windowsTaskName(state.toUpperCase() + '\\', sid), expected.name);
  assert.notEqual(windowsTaskName(state, 'S-1-5-21-222'), expected.name);
  assert.notEqual(windowsTaskName(state + '-other', sid), expected.name);
  assert.equal(expected.executable, executable);
  assert.equal(expected.args, '"' + bootstrap + '" service run ' + Buffer.from(state).toString('base64url'));
  assert.equal(expected.cwd, 'C:\\中文 & # % (dev)\\heya');
  assert.deepEqual({ sid: expected.sid, logon: expected.logon, level: expected.level, boot: expected.boot,
    delay: expected.delay, disallow: expected.disallowBattery, stop: expected.stopOnBattery, time: expected.timeLimit,
    instances: expected.instances, interval: expected.restartInterval, count: expected.restartCount },
  { sid, logon: 'S4U', level: 'Limited', boot: true, delay: 60, disallow: false, stop: false, time: 0, instances: 'IgnoreNew', interval: 60, count: 255 });
  assert.throws(() => windowsTaskDefinition(state, sid, 'C:\\%SYSTEMROOT%\\node.exe', bootstrap), /%变量%/);
});

test('Windows schedule adapter sends paths as data and reports elevation failures', () => {
  const calls: Array<{ script: string; input: object }> = [];
  const scheduler = windowsTaskScheduler(<T>(script: string, input: object) => {
    calls.push({ script, input });
    return { ok: false, denied: true, administrator: true } as T;
  });
  assert.throws(() => scheduler.register(expected), /已具有管理员权限.*有效策略/);
  assert.match(calls[0]!.script, /Register-ScheduledTask @key/);
  assert.equal(calls[0]!.script.includes(bootstrap), false);
  assert.deepEqual(calls[0]!.input, { ...expected, op: 'register' });
});

test('Windows access denial tells an ordinary user how to run manually', () => {
  const scheduler = windowsTaskScheduler(<T>() => ({ ok: false, denied: true, administrator: false }) as T);
  assert.throws(() => scheduler.read(expected.name), /普通用户.*手动启动 heya daemon/);
});

function inWindowsUserTerminal(t: TestContext): void {
  const previous = process.env.HEYA_AGENT_TOKEN;
  delete process.env.HEYA_AGENT_TOKEN;
  t.after(() => {
    if (previous !== undefined) process.env.HEYA_AGENT_TOKEN = previous;
  });
}

test('Windows doctor reports unknown batch logon policy separately from a standard token', () => {
  const access = windowsTaskInstallAccess(true, <T>(_script: string, input: object) => {
    assert.deepEqual(input, { checkOrdinaryPolicy: true });
    return { administrator: false, batchLogon: null } as T;
  });
  assert.equal(access.administrator, false);
  assert.equal(access.batchLogon, null);
  assert.equal(access.hint, null);
  assert.equal(access.autostart, 'logon');
});

test('Windows install registers without starting or waiting outside an interactive logon', async () => {
  const definition = withWindowsAutostart(expected, 'logon');
  for (const interactive of [false, true]) {
    const scheduler = fakeScheduler();
    const messages: string[] = [];
    let waits = 0;
    const ready = await installWindowsTask(definition, {
      scheduler, locked: action => action(), preflight: () => {},
      deferStart: () => windowsTaskStartDeferral(definition, true, () => interactive),
      ready: async () => { waits++; },
      out: line => messages.push(line),
    });
    assert.equal(ready, interactive);
    assert.equal(waits, interactive ? 1 : 0);
    assert.deepEqual(scheduler.ops, interactive ? ['register', 'start'] : ['register']);
    assert.equal(messages.includes('已设好，下次登录时启动'), !interactive);
  }
  const unused = () => assert.fail('S4U does not require an interactive logon');
  assert.equal(windowsTaskStartDeferral(expected, true, unused), undefined);
  assert.match(windowsTaskStartDeferral(expected, false, unused) ?? '', /完成 Heya 初始设置/);
});

test('Windows install registers Interactive logon for ordinary tokens and S4U boot for administrators', async () => {
  for (const administrator of [false, true]) {
    const access = windowsTaskInstallAccess(false, <T>() => ({ administrator, batchLogon: true }) as T);
    assert.equal(access.autostart, administrator ? 's4u' : 'logon');
    const definition = withWindowsAutostart(expected, access.autostart!);
    const scheduler = fakeScheduler();
    await installWindowsTask(definition, {
      scheduler, locked: action => action(), preflight: () => {},
      ready: async () => assert.equal(scheduler.read()?.status, 'Running'),
    });
    assert.deepEqual(scheduler.ops, ['register', 'start']);
    assert.equal(definition.logon, administrator ? 'S4U' : 'Interactive');
    assert.equal(definition.boot, administrator);
    assert.equal(definition.triggerSid, administrator ? null : sid);
    assert.equal(definition.delay, administrator ? 60 : 0);
    assert.equal(definition.level, 'Limited');
    assert.equal(definition.timeLimit, 0);
    assert.equal(definition.instances, 'IgnoreNew');
    const data = await windowsServiceStatus(state, { expectedTask: () => expected, scheduler,
      readSupervisor: () => null, liveSupervisor: () => null, endpoint: () => undefined,
      probe: async () => false, tailscaleUnattended: () => null });
    assert.equal(data.autostart, access.autostart);
    assert.equal(data.task.definitionMatches, true);
    assert.equal(data.autostartHint, administrator ? null : '这台电脑上 Heya 要登录后才运行（普通账号）');
  }
});

test('Windows packaged tasks bind stable HeyaHost across versions and reject action or trigger drift', () => {
  const local = String.raw`C:\用户 空格\AppData\Local`;
  const root = local + String.raw`\Heya`;
  const packaged = (version: string) => {
    const engine = root + '\\versions\\' + version + String.raw`\engine`;
    return windowsTaskDefinition(root + String.raw`\heya`, sid, engine + String.raw`\node.exe`,
      engine + String.raw`\heya\bin\heya-bootstrap.mjs`, local);
  };
  assert.deepEqual(packaged('1.0'), packaged('2.0'));
  const definition = withWindowsAutostart(packaged('1.0'), 'logon');
  assert.equal(definition.executable, root + String.raw`\HeyaHost.exe`);
  assert.equal(definition.cwd, root);
  assert.match(definition.args, /^service [0-9a-f]{32}$/);
  assert.equal(withWindowsAutostart(packaged('2.0'), 's4u').args, definition.args);
  assert.equal(taskMatches({ status: 'Ready', lastResult: 0, definition }, definition), true);
  for (const drift of [{ executable }, { args: 'desktop' }, { triggerSid: 'S-1-5-21-222' }, { triggerSid: null }]) {
    assert.equal(taskMatches({ status: 'Ready', lastResult: 0, definition: { ...definition, ...drift } }, definition), false);
  }
  assert.equal(windowsTaskDefinition(state, sid, executable, bootstrap, local).executable, executable);
});

test('Windows install queries LSA first and respects a conclusive batch logon decision', async t => {
  inWindowsUserTerminal(t);
  for (const batchLogon of [false, true]) {
    let calls = 0;
    const access = () => windowsTaskInstallAccess(false, <T>(script: string) => {
      calls++;
      assert.match(script, /LsaOpenPolicy/);
      assert.match(script, /LsaEnumerateAccountsWithUserRight/);
      assert.match(script, /ReadRight\(policy, "SeBatchLogonRight"\), ReadRight\(policy, "SeDenyBatchLogonRight"\)/);
      assert.match(script, /HasSid \$rights\[0\].*HasSid \$rights\[1\]/);
      return { administrator: true, batchLogon } as T;
    });
    if (!batchLogon) await assert.rejects(windowsService(home(t), ['install'], access), /批处理登录权/);
    else assert.equal(access().hint, null);
    assert.equal(calls, 1);
  }
});

test('Windows batch policy falls back after LSA errors and retries secedit without merged policy when the rights section is missing', () => {
  let calls = 0;
  const access = windowsTaskInstallAccess(false, <T>(script: string) => {
    if (++calls === 1) throw new Error('LSA failed');
    assert.match(script, /\[Privilege Rights\]/);
    assert.match(script, /if \(\$inRights\) \{ return \$rights \}/);
    assert.match(script, /\$rights = ExportRights -Merged\s+if \(\$null -eq \$rights\) \{ \$rights = ExportRights \}/);
    return { administrator: true, batchLogon: true } as T;
  });
  assert.equal(calls, 2);
  assert.equal(access.batchLogon, true);
});

test('Windows secedit fallback accepts account names and starred SIDs', () => {
  const access = windowsTaskInstallAccess(false, <T>(script: string) => {
    if (script.includes('LsaOpenPolicy')) throw new Error('LSA unavailable');
    assert.match(script, /TrimStart\('\*'\)/);
    assert.match(script, /SecurityIdentifier\]::new\(\$account\)/);
    assert.match(script, /NTAccount\]::new\(\$account\).Translate\(\[Security.Principal.SecurityIdentifier\]\)/);
    return { administrator: true, batchLogon: true } as T;
  });
  assert.equal(access.hint, null);
  assert.equal(access.warning, null);
});

test('Windows install warns and continues past the policy check for an administrator with unknown batch rights', async t => {
  inWindowsUserTerminal(t);
  const warn = t.mock.method(console, 'warn', () => {});
  const access = () => windowsTaskInstallAccess(false, <T>(script: string) => {
    if (script.includes('LsaOpenPolicy')) throw new Error('LSA unavailable');
    return { administrator: true, batchLogon: null } as T;
  });
  await assert.rejects(windowsService(join(home(t), 'missing'), ['install'], access), /缺少 Windows 安装目录/);
  assert.deepEqual(warn.mock.calls.map(call => call.arguments), [['heya service install：未能确认批处理登录权，按默认继续']]);
});

test('Windows service install CLI reports missing initialization for an ordinary token', t => {
  const path = home(t);
  const preload = join(path, 'windows-cli-fixture.mjs');
  writeFileSync(preload, `
import { registerHooks } from 'node:module';
registerHooks({
  load(url, context, nextLoad) {
    if (url.endsWith('/src/platform/os.ts')) {
      return { format: 'module', shortCircuit: true, source: 'export const isWindows = true;' };
    }
    if (url.endsWith('/src/platform/windows-powershell.ts')) {
      return { format: 'module', shortCircuit: true, source: "export function windowsPowerShell() { return { administrator: false, batchLogon: null }; }export function windowsQuotedPath(path) { return path; }" };
    }
    return nextLoad(url, context);
  }
});`);
  const env = { ...process.env, HEYA_HOME: join(path, 'missing') };
  delete (env as NodeJS.ProcessEnv).HEYA_AGENT_TOKEN;
  const child = spawnSync(process.execPath, ['--import', pathToFileURL(preload).href, 'src/cli.ts', 'service', 'install'],
    { cwd: new URL('..', import.meta.url), env, encoding: 'utf8', timeout: 20_000 });
  assert.ifError(child.error);
  assert.equal(child.status, 1, child.stderr);
  assert.match(child.stderr, /缺少 Windows 安装目录，请先运行 heya init/);
});

test('Windows install rereads before start, waits for readiness and is idempotent', async () => {
  const scheduler = fakeScheduler();
  const checked: boolean[] = [];
  const deps = { scheduler, locked: (action: () => void) => action(), preflight: (registered: boolean) => checked.push(registered),
    ready: async () => { assert.equal(scheduler.read()?.status, 'Running'); } };
  await installWindowsTask(expected, deps);
  await installWindowsTask(expected, deps);
  assert.deepEqual(scheduler.ops, ['register', 'start']);
  assert.deepEqual(checked, [false, true]);
  uninstallWindowsTask(expected.name, scheduler, sid);
  uninstallWindowsTask(expected.name, scheduler, sid);
  assert.deepEqual(scheduler.ops, ['register', 'start', 'stop', 'remove']);
});

test('Windows service uninstall stops independent hc only with --stop-hc, after unregistering', async t => {
  inWindowsUserTerminal(t);
  const path = home(t);
  for (const flags of [[], ['--stop-hc']]) {
    const definition = { ...expected, name: windowsTaskName(realpathSync(path), sid) };
    const scheduler = fakeScheduler({ definition, status: 'Running', lastResult: 0 });
    let hcStops = 0;
    const deps = {
      scheduler, currentSid: () => sid,
      async stopHc(_home: string, owner: string) {
        assert.equal(owner, sid);
        assert.deepEqual(scheduler.ops, ['stop', 'remove']);
        hcStops++;
        return false;
      },
    };
    assert.equal(await windowsService(path, ['uninstall', ...flags], undefined, deps), 0);
    assert.deepEqual(scheduler.ops, ['stop', 'remove']);
    assert.equal(hcStops, flags.length);
  }
  for (const args of [['uninstall', '--unknown'], ['uninstall', '--stop-hc', '--stop-hc'], ['install', '--stop-hc']])
    await assert.rejects(windowsService(path, args), /用法 heya service/);
});

test('Windows service uninstall reports a stop failure and returns nonzero', async t => {
  inWindowsUserTerminal(t);
  const warn = t.mock.method(console, 'warn', () => {});
  const status = await windowsService(home(t), ['uninstall', '--stop-hc'], undefined, {
    scheduler: fakeScheduler(), currentSid: () => sid,
    async stopHc() { throw new Error('hc 管道拒绝访问，需要提权停止'); },
  });
  assert.notEqual(status, 0);
  assert.match(String(warn.mock.calls[0]?.arguments[0]), /未能停独立 hc：hc 管道拒绝访问，需要提权停止/);
});

test('Windows install rejects changed task readback and leaves an existing manual daemon alone', async () => {
  const scheduler = fakeScheduler(null, true);
  const deps = { scheduler, locked: (action: () => void) => action(), preflight: () => {},
    ready: async () => { assert.fail('定义不符时不等待就绪'); } };
  await assert.rejects(installWindowsTask(expected, deps), /定义.*不一致/);
  assert.deepEqual(scheduler.ops, ['register']);
  await assert.rejects(installWindowsTask(expected, deps), /定义.*不一致/);
  const other = fakeScheduler();
  await assert.rejects(installWindowsTask(expected, { ...deps, scheduler: other, preflight: () => { throw new Error('手动后台正在运行'); } }), /手动后台/);
  assert.deepEqual(other.ops, []);
  for (const changed of [{ sid: 'S-1-5-21-222' }, { level: 'Highest' }, { args: 'cmd.exe' }, { triggerCount: 2 }, { delay: 10 }]) {
    assert.equal(taskMatches({ status: 'Ready', lastResult: 0, definition: { ...expected, ...changed } }, expected), false);
  }
});

test('Windows install re-enables an otherwise matching disabled task from the first trial', async () => {
  const disabled = { definition: { ...expected, enabled: false }, status: 'Disabled', lastResult: 70 };
  const scheduler = fakeScheduler(disabled);
  const deps = { scheduler, locked: (action: () => void) => action(), preflight: () => {},
    legacyDefault: () => true, migrate: () => assert.equal(scheduler.read()?.status, 'Disabled'),
    ready: async () => { assert.equal(scheduler.read()?.status, 'Running'); } };
  await installWindowsTask(expected, deps);
  assert.deepEqual(scheduler.ops, ['enable', 'start']);
  const drifted = fakeScheduler({ ...disabled, definition: { ...disabled.definition, level: 'Highest' } });
  await assert.rejects(installWindowsTask(expected, { ...deps, scheduler: drifted }), /定义.*不一致/);
  assert.deepEqual(drifted.ops, []);
});

test('Windows hc starts outside the task job with the explicit socket and reuses a listening endpoint', async t => {
  const runtime = home(t);
  let probes = 0, launches = 0;
  const pipe = '\\\\.\\pipe\\heya-explicit';
  const deps = {
    probe: async (address: string) => { assert.equal(address, pipe); return ++probes > 1; },
    run: <T>(script: string, input: object): T => {
      launches++;
      assert.match(script, /Invoke-CimMethod -ClassName Win32_Process -MethodName Create/);
      const data = input as { command: string; environment: string[] };
      assert.match(data.command, /"C:\\中文 #\\hc\.exe" .* server start --json$/);
      assert.ok(data.environment.includes('HC_SOCKET=' + pipe));
      assert.ok(data.environment.includes('HC_SESSION=heya'));
      assert.ok(data.environment.every(line => !line.startsWith('HEYA_AGENT_TOKEN=')));
      return { code: 0 } as T;
    },
    sleep: async () => {}, now: () => 0,
  };
  await ensureIndependentHc('C:\\中文 #\\hc.exe', pipe, 'heya', expected.cwd, runtime, deps);
  await ensureIndependentHc('C:\\中文 #\\hc.exe', pipe, 'heya', expected.cwd, runtime, deps);
  assert.equal(launches, 1);
});

test('Windows hc launch preserves JSON diagnostics and reports WMI and pipe timeout separately', async t => {
  const runtime = home(t);
  const detail = '{"error":{"kind":"unavailable","message":"core did not stop or start within 15 s","hint":""}}\n';
  let now = 0;
  const launch = (run: <T>(script: string, input: object) => T) =>
    ensureIndependentHc('C:\\hc.exe', 'test-pipe', 'heya-new', expected.cwd, runtime, {
      run, probe: async () => false, now: () => now, sleep: async ms => { now += ms; },
    });
  await assert.rejects(launch(<T>() => ({ code: 9 }) as T), /WMI.*返回码 9/);
  await assert.rejects(launch(<T>() => ({ code: 0 }) as T), /管道可连超时（30 秒）/);
  assert.equal(now, 30_000);
  await assert.rejects(launch(<T>(_script: string, input: object) => {
    const command = (input as { command: string }).command;
    const [, encoded, , file] = command.match(/toString\(\)\)" (\S+) "([^"]+)" "([^"]+)" server start --json$/)!;
    // Execute the exact launcher with a local fake child, including its real argv parsing and error capture.
    const fake = join(runtime, 'hc-fake.cjs');
    writeFileSync(fake, `process.stderr.write(${JSON.stringify(detail)}); process.exitCode = 1;`);
    const result = spawnSync(process.execPath, ['-e', "eval(Buffer.from(process.argv[1],'base64').toString())",
      encoded!, process.execPath, file!, fake], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    return { code: 0 } as T;
  }), error => {
    assert.equal((error as Error).message, 'herdr-core server start 失败：' + detail);
    return true;
  });
  assert.deepEqual(readdirSync(runtime), ['hc-fake.cjs', 'runtime']);
});

test('Windows install times each step and includes the last hc failure when readiness expires', async () => {
  const scheduler = fakeScheduler({ definition: expected, status: 'Running', lastResult: 70 });
  const lines: string[] = [];
  let legacy = true, now = 0;
  const message = '{"error":{"kind":"unavailable","message":"hc failed"}}';
  await assert.rejects(installWindowsTask(expected, {
    scheduler, locked: action => action(), preflight: () => {},
    out: line => lines.push(line), legacyDefault: () => legacy,
    migrate: () => { assert.equal(scheduler.read()?.status, 'Ready'); legacy = false; },
    ready: () => waitForWindowsServiceReady({
      supervisor: () => ({ ...snapshot(undefined, false), error: message }),
      probe: async () => assert.fail('daemon 未就绪时无需探测管道'),
      diagnostic: () => '任务上次返回码 70', now: () => now, sleep: async ms => { now += ms; },
    }),
  }), error => {
    assert.equal((error as Error).message, '等待 daemon 和 hc 就绪：超时（120 秒）；任务上次返回码 70；' + message);
    return true;
  });
  assert.deepEqual(scheduler.ops, ['stop', 'start']);
  for (const stage of ['回读计划任务', '校验启动条件', '停止使用旧会话的计划任务', '准备安装记录', '启动计划任务', '等待就绪'])
    assert.ok(lines.some(line => new RegExp(stage + '耗时 [0-9]+ ms').test(line)));
  assert.ok(lines.some(line => line.includes('上限 120 秒')));
});

function simulation(codes: number[]) {
  const sleeps: number[] = [], history: SupervisorSnapshot[] = [];
  let serial = 0, now = 0, hc = 0;
  const deps: SupervisorDeps = {
    supervisor: () => ({ pid: 100, created }),
    ensureHc: async () => { hc++; },
    daemon: async report => {
      report({ pid: 101 + serial, created }, false);
      report({ pid: 101 + serial, created }, true);
      return codes.shift()!;
    },
    publish: value => history.push(value),
    sleep: async ms => { now += ms; sleeps.push(ms); },
    now: () => now,
    generation: () => String(++serial),
  };
  return { deps, history, sleeps, hc: () => hc, advance: (ms: number) => { now += ms; } };
}

test('Windows supervisor immediately starts a new generation for exit 77 and stops on exit zero', async t => {
  const run = simulation([RESTART_DUE, 0]);
  assert.equal(await superviseWindows(home(t), run.deps), 0);
  assert.deepEqual(run.sleeps, []);
  assert.equal(run.hc(), 2);
  assert.deepEqual(run.history.filter(s => s.daemonReady).map(s => s.generation), ['1', '2']);
  assert.equal(run.history.at(-1)?.daemonReady, false);
  assert.ok(run.history.every(s => s.errorCode === null));
});

test('Windows supervisor returns control to the fixed Host after an idle restart with an update queued', async t => {
  const run = simulation([RESTART_DUE, 0]);
  run.deps.releaseForUpdate = () => true;
  assert.equal(await superviseWindows(home(t), run.deps), WINDOWS_UPDATE_DUE);
  assert.equal(run.hc(), 1);
  assert.equal(run.history.at(-1)?.daemonReady, false);
});

test('Windows supervisor hands an idle restart back to Host when active changes', async t => {
  const root = home(t), path = join(root, 'heya');
  const active = join(root, 'active.json');
  writeFileSync(active, JSON.stringify({ active: 'old', pending: null }));
  const run = simulation([RESTART_DUE, 0]);
  run.deps.releaseForUpdate = windowsActivationChecks(path, 'old').releaseForUpdate;
  const daemon = run.deps.daemon;
  run.deps.daemon = async report => {
    const code = await daemon(report);
    writeFileSync(active, JSON.stringify({ active: 'new', pending: null }));
    return code;
  };
  assert.equal(await superviseWindows(path, run.deps), WINDOWS_UPDATE_DUE);
  assert.equal(run.hc(), 1);
  assert.equal(lockHeld(supervisorLock(path)), false);
});

test('Windows supervisor restarts locally when active is unchanged', async t => {
  const root = home(t), path = join(root, 'heya');
  writeFileSync(join(root, 'active.json'), JSON.stringify({ active: 'OLD', pending: null }));
  const run = simulation([RESTART_DUE, 0]);
  run.deps.releaseForUpdate = windowsActivationChecks(path, 'old').releaseForUpdate;
  assert.equal(await superviseWindows(path, run.deps), 0);
  assert.deepEqual(run.history.filter(s => s.daemonReady).map(s => s.generation), ['1', '2']);
});

test('Windows active release self-check defers to idle and ignores a candidate under test', t => {
  const root = home(t), path = join(root, 'heya');
  mkdirSync(path);
  const active = join(root, 'active.json');
  const store = new Store(join(path, 'heya.db'));
  t.after(() => store.close());
  let restarts = 0, signingIn = true;
  const now = Date.now();
  const checks = windowsActivationChecks(path, 'candidate');
  const queue = new RestartQueue({ db: store.db, now: () => now, startedAt: now,
    activeChanged: checks.activeChanged, held: () => signingIn, log: () => {}, restart: () => { restarts++; } });
  writeFileSync(active, JSON.stringify({ active: 'stable', pending: 'candidate', testing: true }));
  assert.equal(queue.check(), false);
  assert.equal(checks.releaseForUpdate(), false);
  writeFileSync(active, JSON.stringify({ active: 'candidate', pending: null }));
  assert.equal(queue.check(), false);
  writeFileSync(active, '{');
  assert.equal(queue.check(), false);
  writeFileSync(active, JSON.stringify({ active: 'installed', pending: null }));
  assert.equal(queue.check(), false);
  assert.equal(restarts, 0);
  signingIn = false;
  assert.equal(queue.check(), true);
  assert.equal(restarts, 1);
});

test('Windows candidate exits after a startup crash without reporting trial health or retrying', async t => {
  const run = simulation([]);
  run.deps.trial = 'trial-token';
  run.deps.daemon = async report => {
    report({ pid: 101, created }, false);
    return 19;
  };
  assert.equal(await superviseWindows(home(t), run.deps), 19);
  assert.equal(run.hc(), 1);
  assert.deepEqual(run.sleeps, []);
  assert.ok(run.history.every(snapshot => !snapshot.trialReady));
});

test('Windows 监督器发布旧 Host 就绪组合，激活后普通重启', async t => {
  const run = simulation([]);
  run.deps.trial = 'trial-token';
  const identity = { pid: 101, created };
  let pending = true, starts = 0;
  run.deps.trialPending = () => pending;
  run.deps.daemon = async (report, trial) => {
    assert.equal(trial, starts === 0 ? 'trial-token' : undefined);
    report(identity, true);
    const ready = run.history.at(-1)!;
    assert.deepEqual([ready.daemonReady, ready.hcReady, ready.trialReady], [true, true, trial]);
    pending = false;
    return ++starts === 1 ? RESTART_DUE : 0;
  };
  assert.equal(await superviseWindows(home(t), run.deps), 0);
  assert.equal(starts, 2);
  assert.deepEqual(run.sleeps, []);
});

test('Windows supervisor retries preparation and recovers after switching to five-minute retries', async t => {
  const run = simulation([19, 0]);
  let attempts = 0;
  run.deps.prepare = () => { if (++attempts <= FAILURE_BUDGET) throw new Error('启动暂时不可用'); };
  assert.equal(await superviseWindows(home(t), run.deps), 0);
  assert.deepEqual(run.sleeps, [1000, 2000, 5000, 10_000, 30_000, 30_000, 30_000, 300_000, 300_000]);
  assert.ok(run.history.some(s => s.failures === FAILURE_BUDGET && s.errorCode === 73 && !s.hcReady));
  assert.equal(run.hc(), 2);
});

test('Windows supervisor restarts its budget after sustained readiness and does not spawn while hc is unavailable', async t => {
  const run = simulation([19, 19, 0]);
  const { daemon } = run.deps;
  let waitingForHc = true, count = 0;
  const detail = '{"error":{"message":"locked"}}';
  rememberSecret('private-config-example');
  const logged: string[] = [];
  run.deps.error = line => logged.push(line);
  run.deps.ensureHc = async () => { if (waitingForHc) { waitingForHc = false; throw new Error(detail + ' private-config-example'); } };
  run.deps.daemon = async report => {
    const code = await daemon(report);
    if (++count === 2) run.advance(60_000);
    return code;
  };
  assert.equal(await superviseWindows(home(t), run.deps), 0);
  assert.deepEqual(run.sleeps, [1000, 2000, 1000]);
  assert.equal(JSON.stringify(run.history).includes('private-config-example'), false);
  assert.ok(run.history.some(s => s.errorCode === 70 && !s.hcReady && s.error?.includes(detail)));
  assert.equal(logged[0], '准备 hc：' + detail + ' ***');
});

test('Windows supervisor lock excludes a second supervisor and a manual daemon prevents child startup', async t => {
  const path = home(t);
  const run = simulation([0]);
  let finish!: () => void;
  run.deps.ensureHc = () => new Promise(resolve => { finish = resolve; });
  const first = superviseWindows(path, run.deps);
  assert.equal(lockHeld(supervisorLock(path)), true);
  try { await assert.rejects(superviseWindows(path, simulation([0]).deps), /already running/); }
  finally { finish(); await first; }
  const release = acquireLock(join(path, 'daemon.lock'));
  try {
    assert.equal(await superviseWindows(path, run.deps), 72);
    assert.equal(run.history.at(-1)?.errorCode, 72);
  } finally { release(); }
});

test('Windows live status rejects stale and PID-reused snapshots', t => {
  const path = home(t);
  const data = snapshot();
  writeFileSync(join(path, 'runtime', 'windows-supervisor.json'), JSON.stringify({ ...data, secret: 'ignored' }));
  assert.deepEqual(readSupervisor(path), data);
  const inspector = (pid: number) => ({ pid, ppid: 0, command: null, created });
  assert.equal(liveSupervisor(path, inspector), null);
  const release = acquireLock(supervisorLock(path)), daemon = acquireLock(join(path, 'daemon.lock'));
  try {
    assert.equal(liveSupervisor(path, inspector)?.daemonReady, true);
    assert.equal(liveSupervisor(path, pid => ({ ...inspector(pid), created: pid === 101 ? 'new PID' : created }))?.daemonReady, false);
  } finally { daemon(); release(); }
});

for (const mode of ['--now', '--if-idle'] as const) test(`Windows restart ${mode} waits for a different ready generation after request settlement`, async t => {
  const path = mkdtempSync(join(tmpdir(), 'heya-service-restart-'));
  let store: Store | undefined, release: (() => void) | undefined;
  t.after(() => {
    try { try { store?.close(); } finally { release?.(); } }
    finally { rmSync(path, { recursive: true }); }
  });
  store = new Store(join(path, 'heya.db'));
  release = acquireLock(join(path, 'daemon.lock'));
  const at = Date.now(), messages: string[] = [];
  let now = at;
  store.metadata('pid', 101);
  store.metadata('startedAt', new Date(at - 5000).toISOString());
  let view = snapshot(), polls = 0;
  const set = fakeScheduler({ definition: expected, status: 'Running', lastResult: 0 });
  const deps = { scheduler: set, supervisor: () => { polls++; return view; },
    now: () => now, clock: () => '00:00', out: (line: string) => messages.push(line),
    err: (line: string) => messages.push(line), wait: true, waitMs: 2000, pollMs: 5 };
  await assert.rejects(restartInstalledWindowsTask(path, true, expected, { ...deps, scheduler: fakeScheduler() }), /service install/);
  assert.deepEqual(openRestartRequests(store.db), []);
  let requested = 0;
  const queue = new RestartQueue({ db: store.db, now: () => now, startedAt: at - 5000, immediate: true,
    log: () => {}, restart: () => { requested++; } });
  const immediate = mode === '--now';
  if (!immediate) {
    assert.equal(await restartInstalledWindowsTask(path, false, expected, { ...deps, wait: false }), 0);
    assert.equal(openRestartRequests(store.db).length, 1);
    assert.equal(polls, 1);
  }
  const result = restartInstalledWindowsTask(path, immediate, expected, deps);
  if (!immediate) {
    assert.equal(queue.check(), false);
    now += 15 * 60_000;
  }
  assert.equal(queue.check(), true);
  assert.equal(requested, 1);
  store.metadata('startedAt', new Date(now + 1000).toISOString());
  new RestartQueue({ db: store.db, now: () => now + 1000, startedAt: now + 1000, log: () => {}, restart: () => {} });
  const waitForPoll = async () => {
    const before = polls;
    for (let tick = 0; polls === before && tick < 100; tick++) await new Promise(resolve => setTimeout(resolve, 5));
    assert.ok(polls > before);
  };
  await waitForPoll();
  assert.equal(messages.some(line => line.includes('已重启')), false);
  view = snapshot('dddddddd-dddd-4ddd-addd-dddddddddddd', false);
  await waitForPoll();
  assert.equal(messages.some(line => line.includes('已重启')), false);
  view = { ...view, daemonReady: true };
  assert.equal(await result, 0);
  assert.match(messages.at(-1)!, /已重启/);
  assert.deepEqual(set.ops, []);
});

test('Windows diagnostics distinguish registered drift, independent hc and unreadable Tailscale preferences', async t => {
  const scheduler = fakeScheduler({ definition: { ...expected, sid: 'S-1-5-21-222', executable: 'C:\\previous-node\\node.exe' }, status: 'Ready', lastResult: 19 });
  const data = await windowsServiceStatus(home(t), { expectedTask: () => expected, scheduler,
    readSupervisor: () => snapshot(), liveSupervisor: () => null,
    endpoint: () => ({ session: 'heya-unique', address: 'explicit' }), probe: async pipe => pipe === 'explicit', tailscaleUnattended: () => null });
  assert.deepEqual(data.task, { registered: true, state: 'Ready', lastResult: 19, sidMatches: false, definitionMatches: false, error: '计划任务绑定的 Node 路径已变化，请运行 heya service install' });
  assert.equal(data.hcReady, true);
  assert.deepEqual(data.hc, { session: 'heya-unique', address: 'explicit' });
  assert.equal(data.daemonReady, false);
  assert.equal(data.supervisor?.daemonReady, true);
  assert.match(data.tailscale.hint!, /ForceDaemon/);
  const run = (stdout: string) => (() => ({ status: 0, stdout })) as unknown as typeof spawnSync;
  assert.equal(tailscaleUnattended(run('{"ForceDaemon":true}')), true);
  assert.equal(tailscaleUnattended(run('{"ForceDaemon":false}')), false);
  assert.equal(tailscaleUnattended(run('{}')), null);
});

test('a real offline daemon under supervision reports ready and uses the restart queue to exit 77', { timeout: process.platform === 'win32' ? 190_000 : 20_000 }, async t => {
  const { homeWithConfig, start, waitFor } = await import('./prelaunch-helpers.ts');
  const path = homeWithConfig();
  const windows = process.platform === 'win32';
  const readyTimeout = windows ? 60_000 : 15_000;
  const children: ReturnType<typeof start>[] = [];
  t.after(async () => {
    for (const { child, exited } of children) {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      await exited;
    }
    rmSync(path, { recursive: true });
  });
  const stop = join(path, 'stop'), ready = join(path, 'ready'), script = join(path, 'driver.ts');
  writeFileSync(script, `
import { existsSync, writeFileSync } from 'node:fs';
import { daemon } from ${JSON.stringify(new URL('../src/daemon/index.ts', import.meta.url).href)};
setInterval(() => {
  if (existsSync(${JSON.stringify(stop)})) process.emit('SIGTERM');
}, 25).unref();
await daemon(process.env.HEYA_HOME!, {
  restartCheckMs: 50,
  windowsService: ready => writeFileSync(${JSON.stringify(ready)}, String(ready)),
});
`);
  const { readFileSync } = await import('node:fs');
  const waitReady = async ({ child, stderr }: ReturnType<typeof start>) => {
    try {
      await waitFor(() => {
        assert.equal(child.exitCode ?? child.signalCode, null, 'daemon 提前退出');
        try { return readFileSync(ready, 'utf8') === 'true'; }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; return false; }
      }, readyTimeout);
    } catch (error) { throw new Error((error as Error).message + '\n' + stderr(), { cause: error }); }
  };
  const first = start(path, script);
  children.push(first);
  await waitReady(first);
  const actual = { ...snapshot(), daemon: { pid: first.child.pid!, created } };
  const second = 'dddddddd-dddd-4ddd-addd-dddddddddddd';
  let view = actual;
  const request = restartInstalledWindowsTask(path, true, expected, {
    scheduler: fakeScheduler({ definition: expected, status: 'Running', lastResult: 0 }),
    supervisor: () => view, now: Date.now, clock: () => '00:00', waitMs: windows ? 120_000 : 12_000, pollMs: 20,
    out: () => {}, err: line => assert.fail(line),
  });
  // The first process must no longer be running before a new one is spawned.
  assert.deepEqual(await first.exited, { code: RESTART_DUE, signal: null }, first.stderr());
  assert.equal(readFileSync(ready, 'utf8'), 'false');
  const next = start(path, script);
  children.push(next);
  await waitReady(next);
  view = { ...snapshot(second), daemon: { pid: next.child.pid!, created } };
  assert.equal(await request, 0);
  writeFileSync(stop, '');
  assert.equal((await next.exited).code, 0);
});

test('Windows uninstall refuses a matching task name with a different principal', () => {
  const scheduler = fakeScheduler({ definition: { ...expected, sid: 'S-1-5-21-222' }, status: 'Running', lastResult: 0 });
  assert.throws(() => uninstallWindowsTask(expected.name, scheduler, sid), /定义.*不一致/);
  assert.deepEqual(scheduler.ops, []);
});

test('Windows install re-registers a task whose only drift is the Node executable', async () => {
  const scheduler = fakeScheduler({ definition: { ...expected, executable: 'C:\\old\\node.exe' }, status: 'Running', lastResult: 0 });
  await installWindowsTask(expected, { scheduler, locked: action => action(), preflight: () => {}, ready: async () => {} });
  assert.deepEqual(scheduler.ops, ['stop', 'register', 'start']);
  assert.deepEqual(scheduler.read()?.definition, expected);
});

test('Windows scheduler errors include a redacted diagnostic and hexadecimal HRESULT', () => {
  rememberSecret('private-scheduler-value');
  const scheduler = windowsTaskScheduler(<T>() => ({ ok: false, message: 'policy denied private-scheduler-value', hresult: -2147024891 }) as T);
  assert.throws(() => scheduler.read(expected.name), /HRESULT 0x80070005 policy denied \*\*\*/);
});

test('Windows services keep three bounded log segments across process restarts', t => {
  const state = home(t), log = windowsServiceLogPath(state);
  openWindowsServiceLog(state, 4)('abcdefghijkl');
  openWindowsServiceLog(state, 4)('mn');
  assert.deepEqual([log, log + '.1', log + '.2'].map(path => readFileSync(path, 'utf8')), ['mn', 'ijkl', 'efgh']);
  assert.deepEqual(readdirSync(join(state, 'logs')).sort(), ['windows-service.log', 'windows-service.log.1', 'windows-service.log.2']);
});

test('Windows supervisor reports a fatal configuration failure without retrying', async t => {
  const run = simulation([0]);
  run.deps.prepare = () => { throw new FatalWindowsServiceConfiguration('Invalid config: agent'); };
  assert.equal(await superviseWindows(home(t), run.deps), 73);
  assert.match(run.history.at(-1)?.error ?? '', /Invalid config: agent/);
  assert.deepEqual(run.sleeps, []);
  assert.equal(run.hc(), 0);
});

test('Windows PowerShell allows 60 seconds for a cold start', () => {
  const run = ((_path: string, _args: string[], options: { timeout: number }) => {
    assert.equal(options.timeout, 60_000);
    return { error: Object.assign(new Error(), { code: 'ETIMEDOUT' }) };
  }) as unknown as typeof spawnSync;
  assert.throws(() => windowsPowerShell('test', {}, run, { SystemRoot: 'C:\\Windows' }), /超时（60 秒）/);
});

test('Windows doctor accepts an unregistered task and distinguishes a failed query', () => {
  const state = { task: { registered: false, definitionMatches: null }, hcReady: false, daemonReady: false };
  assert.equal(windowsServiceDoctorFailed(state), false);
  assert.equal(windowsServiceDoctorFailed({ ...state, task: { ...state.task, registered: true } }), true);
  assert.equal(windowsServiceDoctorFailed({ ...state, task: { ...state.task, registered: null } }), true);
});

test('Windows pending release only hands off after its retry time', t => {
  const root = home(t), path = join(root, 'heya');
  const active = join(root, 'active.json');
  const checks = windowsActivationChecks(path, 'stable');
  const state = { active: 'stable', pending: 'candidate' };
  const now = Math.floor(Date.now() / 1000);
  writeFileSync(active, JSON.stringify({ ...state, retryAfter: now + 60 }));
  assert.equal(checks.releaseForUpdate(), false);
  writeFileSync(active, JSON.stringify({ ...state, retryAfter: now - 60 }));
  assert.equal(checks.releaseForUpdate(), true);
});
