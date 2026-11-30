import { configurePersonal } from '../src/agent/personal.ts';
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentConfig } from '../src/config/index.ts';
import { Store, taskLogical } from '../src/store/index.ts';
import { HerdrError, type CreateWorkspaceOptions, type HerdrAgent, type StartClaudeOptions } from '../src/agent/herdr.ts';
import { AgentSessionManager } from '../src/agent/session.ts';
import { startTask } from '../src/agent/tasks.ts';
import { mirrorPath, pullReportImages, remoteAttachments, remoteHc, remotePlugin, RoutedRuntime, type RemoteHost } from '../src/agent/remote-session.ts';
import { plistText, shimText } from '../src/agent/remote-setup.ts';
import { readRegistry, runComputer } from '../src/seats/remote.ts';
import { namedPeer } from '../src/computers/machine.ts';

const HOST: RemoteHost = { name: 'mac-b', host: 'mac-b', home: '/Users/bob', back: 'mac-a' };
const config: AgentConfig = { kind: 'claude', herdrSession: 'heya', runtime: 'hc', hcBin: '/fake/herdr-core', guard: { rules: [] },
  rotate: { contextRatio: 0.6, windowTokens: 200_000, idleHours: 6 }, transcripts: { keepDays: 365, maxMiB: 1024 } };

function home(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), 'heya-remote-task-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('the runtime sends an agent to the Mac its task names, and fails rather than run it here when that Mac is gone', async () => {
  const calls: string[] = [];
  const runtime = (label: string) => ({
    sessionRunning: async () => true,
    createWorkspace: async (options: CreateWorkspaceOptions) => { calls.push(`${label}:create:${options.label}`); return { paneId: options.label, workspaceId: options.label, terminalId: options.label }; },
    paneTerminal: async (id: string) => { calls.push(`${label}:pane:${id}`); return id; },
    closeWorkspace: async (id: string) => { calls.push(`${label}:close:${id}`); },
    startClaude: async (options: StartClaudeOptions) => { calls.push(`${label}:start:${options.name}`); return { status: 'ready' as const, agent: {} }; },
    startAgent: async () => ({ status: 'ready' as const, agent: {} }),
    startCodex: async () => ({ status: 'ready' as const, agent: {} }),
    getAgent: async (name: string) => { calls.push(`${label}:get:${name}`); return undefined; },
    readAgent: async () => '', prompt: async () => {}, sendKeys: async () => {},
  });
  const machines: Record<string, string> = { 'heya-task-2-remote': 'mac-b', 'heya-task-3-gone': 'old-mac' };
  const made: string[] = [];
  const routed = new RoutedRuntime(runtime('local'), name => machines[name], machine => machine === 'mac-b' ? HOST : undefined,
    host => { made.push(host.name); return runtime(host.name); });
  await routed.createWorkspace({ cwd: '/x', label: 'heya-main-1', env: {} });
  await routed.createWorkspace({ cwd: '/Users/bob/x', label: 'heya-task-2-remote', env: {} });
  await routed.getAgent('heya-task-2-remote');
  await routed.closeWorkspace('heya-task-2-remote');
  await assert.rejects(routed.getAgent('heya-task-3-gone'), (error: unknown) => error instanceof HerdrError && error.code === 'machine_unavailable');
  assert.deepEqual(calls, ['local:create:heya-main-1', 'mac-b:create:heya-task-2-remote', 'mac-b:get:heya-task-2-remote', 'mac-b:close:heya-task-2-remote']);
  assert.deepEqual(made, ['mac-b']);
});

test('a remote agent carries no pid (it is a process on the other Mac), and a lost connection is not the local runtime going down', async () => {
  const hc = remoteHc(HOST, async method => method === 'terminal.get'
    ? { jsonrpc: '2.0', id: 1, result: { state: 'live', pid: 4242, status: { state: 'idle' } } } : { jsonrpc: '2.0', id: 1, result: {} });
  const agent = await hc.getAgent('heya-task-2-x') as HerdrAgent;
  assert.equal(agent.agent_status, 'idle');
  assert.equal(agent.pid, undefined);
  const down = remoteHc(HOST, async method => { throw new HerdrError(method, 'machine_unavailable', 'connection closed'); });
  await assert.rejects(down.getAgent('heya-task-2-x'), (error: unknown) => error instanceof HerdrError && error.code === 'machine_unavailable');
});

test('only transcripts under the remote Claude or codex directory are mirrored, into heya home', () => {
  assert.equal(mirrorPath('/p', HOST, '/Users/bob/.claude/projects/-Users-bob-code-x/abc.jsonl'), '/p/agent/remote/mac-b/.claude/projects/-Users-bob-code-x/abc.jsonl');
  assert.equal(mirrorPath('/p', HOST, '/Users/bob/.codex/sessions/2026/11/02/r.jsonl'), '/p/agent/remote/mac-b/.codex/sessions/2026/11/02/r.jsonl');
  for (const path of ['/Users/bob/.claude/projects/../../.ssh/id.jsonl', '/Users/bob/notes.jsonl', '/Users/bob/.claude/projects/x/a.json', 42, '/Users/bobx/.claude/projects/a.jsonl'])
    assert.equal(mirrorPath('/p', HOST, path), undefined, String(path));
});

// A task already running on mac-b over SSH, started before #164 (new ones no longer go that way): its first words as
// they were queued then.
function oldRemoteTask(store: Store, cwd = '/Users/bob/.heya-remote/tasks') {
  return store.createAgentTask({ title: 'T', cwd, kind: 'claude', model: null, effort: null, outlet: 'owner', machine: 'mac-b' }, () => 'P', 1000);
}

function taskFixture(t: TestContext) {
  const dir = home(t);
  const store = new Store(join(dir, 'heya.db'));
  t.after(() => store.close());
  const deps = { store, defaultCwd: dir, kinds: ['claude', 'codex'], heyaHome: dir, destination: () => 'owner', now: () => 1000, poke() {},
    machine: (name: string) => name === 'mac-b' ? { home: '/Users/bob' } : undefined };
  return { dir, store, deps };
}

// each task checks its repository against the remote and the other Macs' copies, with the repo-sync of where it runs.
test('the sync line names repo-sync where the task runs and the other Macs as ssh reaches them from there', async t => {
  const { dir, store, deps } = taskFixture(t);
  const personal = join(dir, 'persona'); mkdirSync(personal);
  writeFileSync(join(personal, 'task.md'), '## repo-sync\n动手前跑 `{{repoSyncBin}} check <仓库目录>{{peers}}`；私有仓库提交完直接推送。\n');
  configurePersonal({ callName: '老板', personal }, dir);
  t.after(() => configurePersonal());
  writeFileSync(join(dir, 'computers.json'), JSON.stringify({ computers: [{ name: 'mac-b', host: 'mac-b.ts', sessions: { home: '/Users/bob', back: 'mac-a' } }] }));
  // A task no longer starts over SSH; here, it names the other Macs as ssh reaches them.
  assert.deepEqual(await startTask({ title: 'T', prompt: 'P', machine: 'mac-b', cwd: '/Users/bob/code/x' }, deps), { error: 'machine-ssh' });
  await startTask({ title: 'T', prompt: 'P' }, deps);
  const here = store.queuedAgentRequests(taskLogical(1))[0]!.content;
  assert.match(here, /\/bin\/repo-sync check <仓库目录> --peer mac-b\.ts`/);
  assert.doesNotMatch(here, /heya-remote/);
  assert.match(here, /私有仓库.*直接推送/);
});

// a new task no longer starts over SSH, named or not, with or without a directory; it says
// why (machine-ssh) and nothing is made. One already running there carries on (the session tests below).
test('a new task named to a computer reached only over SSH is refused, and nothing is made', async t => {
  const { store, deps } = taskFixture(t);
  for (const input of [{ machine: 'mac-b' }, { machine: 'mac-b', cwd: '/Users/bob/code/ai/x' }, { machine: 'old-mac' }, { machine: 'mac-b', cwd: 'code/x' }])
    assert.deepEqual(await startTask({ title: 'T', prompt: 'P', ...input }, { ...deps, untitled: true, byOwner: true }), { error: 'machine-ssh' });
  assert.deepEqual(await startTask({ title: 'T', prompt: 'P', machine: 'mac-b' }, { ...deps, machine: undefined }), { error: 'machine-ssh' });
  assert.equal(store.agentTask(1), undefined);
  // A task here stays as it was.
  assert.deepEqual(await startTask({ title: 'T', prompt: 'P' }, deps), { id: 1 });
  assert.equal(store.agentTask(1)!.machine, null);
});

// the Main chat's `--machine example-mac-b` named, by its SSH name, the Mac that takes tasks whole; it went over SSH
// and never started. Named so, it now goes whole (peer:), as New task's 电脑 does; a name it does not know is refused.
test('--machine naming a computer that takes tasks whole goes there as peer:, an unknown one is refused', async t => {
  const { store, deps } = taskFixture(t);
  const asked: string[] = [];
  const peer = { ...deps, peerNamed: (name: string) => ['mac-b', 'example-userMac'].includes(name) ? 'd_b' : undefined,
    pin: (_input: unknown, device: string) => { asked.push(device); return device === 'd_b' ? { name: 'example-userMac' } : { error: 'computer-full' }; } };
  assert.deepEqual(await startTask({ title: 'T', prompt: 'P', machine: 'mac-b' }, peer), { id: 1 });
  assert.equal(store.agentTask(1)!.machine, 'peer:d_b');
  assert.doesNotMatch(store.queuedAgentRequests(taskLogical(1))[0]!.content, /heya-remote/);
  assert.deepEqual(await startTask({ title: 'T', prompt: 'P', machine: 'example-userMac' }, peer), { id: 2 });
  assert.equal(store.agentTask(2)!.machine, 'peer:d_b');
  // That computer refuses: the refusal, not SSH instead.
  assert.deepEqual(await startTask({ title: 'T', prompt: 'P', machine: 'mac-b' }, { ...peer, peerNamed: () => 'd_c' }), { error: 'computer-full' });
  // Unknown to it: the SSH computer as before; local stays here; a peer: name is not looked up again.
  assert.deepEqual(await startTask({ title: 'T', prompt: 'P', machine: 'mac-b' }, { ...peer, peerNamed: () => undefined }), { error: 'machine-ssh' });
  assert.deepEqual(await startTask({ title: 'T', prompt: 'P', machine: 'local' }, peer), { id: 3 });
  assert.equal(store.agentTask(3)!.machine, null);
  assert.deepEqual(await startTask({ title: 'T', prompt: 'P', machine: 'peer:d_b' }, { ...peer, peerNamed: () => { throw new Error('looked up'); } }), { id: 4 });
  assert.deepEqual(asked, ['d_b', 'd_b', 'd_c', 'd_b']);
});

test('namedPeer: by id or name in any case, or through the SSH computer\'s peer link; only one computer taking tasks whole', t => {
  const rows = [{ id: 'd_b', name: 'example-userdeMacBook-Pro', mode: 'peer' }, { id: 'd_c', name: 'old-mac', mode: 'ssh' }, { id: 'd_d', name: 'twin', mode: 'peer' }, { id: 'd_e', name: 'Twin', mode: 'peer' }];
  const ssh = [{ name: 'example-mac-b', peer: 'example-userdeMacBook-Pro' }, { name: 'mac-x' }, { name: 'old', peer: 'old-mac' }];
  assert.equal(namedPeer(rows, ssh, 'example-mac-b'), 'd_b');
  assert.equal(namedPeer(rows, ssh, 'example-userdemacbook-pro'), 'd_b');
  assert.equal(namedPeer(rows, ssh, 'd_b'), 'd_b');
  assert.equal(namedPeer(rows, ssh, 'mac-x'), undefined, 'no link: SSH');
  assert.equal(namedPeer(rows, ssh, 'old'), undefined, 'linked to one set to ssh');
  assert.equal(namedPeer(rows, ssh, 'twin'), undefined, 'two match: not guessed');
  assert.equal(namedPeer([], ssh, 'example-mac-b'), undefined);
  // The link is kept through the registry's read (its write by heya computer add: the test below).
  const dir = home(t);
  writeFileSync(join(dir, 'computers.json'), JSON.stringify({ computers: [{ name: 'example-mac-b', host: 'example-mac-b', peer: ' example-userdeMacBook-Pro ' }, { name: 'b', host: 'b', peer: 7 }] }));
  assert.deepEqual(readRegistry(dir).computers.map(c => c.peer), ['example-userdeMacBook-Pro', undefined]);
});

test('heya computer add again for the same host keeps the peer link; another host drops it', async t => {
  const dir = home(t);
  writeFileSync(join(dir, 'computers.json'), JSON.stringify({ computers: [{ name: 'example-mac-b', host: 'example-mac-b', sessions: { home: '/Users/example', back: 'example-mac-a' }, peer: 'example-userdeMacBook-Pro' }] }));
  await runComputer(['computer', 'add', 'example-mac-b', 'example-mac-b', '--root', '~/src'], { home: dir });
  assert.deepEqual(readRegistry(dir).computers[0], { name: 'example-mac-b', host: 'example-mac-b', root: '~/src', sessions: { home: '/Users/example', back: 'example-mac-a' }, peer: 'example-userdeMacBook-Pro' });
  await runComputer(['computer', 'add', 'example-mac-b', 'other-host'], { home: dir });
  assert.equal(readRegistry(dir).computers[0]!.peer, undefined);
});

// 's images to a task started over SSH: no such start any more; the router still copies an old task's
// later images over (remoteAttachments).
test('a task with the owner\'s images is not started over SSH either', async t => {
  const { store, deps } = taskFixture(t);
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(24)]);
  const image = store.uploadAppAttachment('device', png, 'image/png');
  assert.deepEqual(await startTask({ title: 'T', prompt: '看看这个报错', machine: 'mac-b' }, deps, { attachments: [image.id], deviceId: 'device' }), { error: 'machine-ssh' });
  assert.equal(store.agentTask(1), undefined);
});

test('a session on another Mac starts there with its own settings, plugin and shims, and the token as its only heya variable', async t => {
  const { dir, store, deps: taskDeps } = taskFixture(t);
  writeFileSync(join(dir, 'user-settings.json'), '{}');
  oldRemoteTask(store, '/Users/bob/code/x');
  const workspaces: CreateWorkspaceOptions[] = [], starts: StartClaudeOptions[] = [], pushes: [string, string][] = [], plugins: string[][] = [];
  let agent: HerdrAgent | undefined;
  const sessions = new AgentSessionManager({
    home: dir, store, config: { ...config, skills: ['github', 'sample-profile'] }, repoRoot: join(dir, 'repo'), approvalTtlMs: 3_600_000, context: () => ({}), userSettingsPath: join(dir, 'user-settings.json'),
    now: () => 2000, log() {}, ingest() {}, notice() {},
    task: logical => { const task = store.agentTask(Number(logical.slice(5)))!; return { seat: task.seat, cwd: task.cwd, kind: task.kind, model: task.model, effort: task.effort }; },
    remote: logical => store.agentTask(Number(logical.slice(5)))?.machine ? HOST : undefined,
    push: async (_host, source, target) => {
      pushes.push([source, target]);
      if (target.endsWith('.json')) {
        const settings = JSON.parse(readFileSync(source, 'utf8'));
        assert.equal(settings.hooks.PreToolUse.at(-1).hooks[0].command.split(' ')[0], "'/Users/bob/.heya-remote/bin/heya-hook'");
        assert.equal(settings.hooks.Stop[0].hooks[0].command.split(' ')[0], "'/Users/bob/.heya-remote/bin/heya-hook'");
        assert.deepEqual(settings.claudeMdExcludes, ['/Users/bob/.claude/CLAUDE.md', '/Users/bob/.claude/rules/**']);
        assert.deepEqual(settings.permissions, { deny: ['Workflow', 'AskUserQuestion', 'ReportFindings', 'SendFeedback', 'Artifact'] });
      }
    },
    remotePlugin: async (_host, skills) => { plugins.push([...skills]); return '/Users/bob/.heya-remote/agent/plugin'; },
    herdr: {
      async createWorkspace(options) { workspaces.push(options); return { paneId: options.label, workspaceId: options.label, terminalId: options.label }; },
      async paneTerminal(id) { return id; }, async closeWorkspace() {},
      async startClaude(options) { starts.push(options); agent = { pane_id: options.paneId, agent_status: 'idle' }; return { status: 'ready', agent }; },
      async getAgent() { return agent; }, async readAgent() { return ''; },
    },
  });
  // The skills page here: sample-profile handed over and then removed there, page-off switched
  // off, page-on added: that Mac gets the names a session here gets.
  for (const name of ['page-on', 'page-off']) { execFileSync('mkdir', ['-p', join(dir, 'skills', name)]); writeFileSync(join(dir, 'skills', name, 'SKILL.md'), name); }
  writeFileSync(join(dir, 'skills', '.adopted'), JSON.stringify(['sample-profile']));
  writeFileSync(join(dir, 'skills', '.off'), JSON.stringify(['page-off']));
  assert.equal((await sessions.ensure(taskLogical(1))).state, 'starting');
  const session = store.currentAgentSession(taskLogical(1))!;
  // Only the settings go over; the skills are that Mac's own.
  assert.deepEqual(pushes.map(([, target]) => target), [`/Users/bob/.heya-remote/agent/claude-settings-${session.id}.json`]);
  assert.deepEqual(plugins, [['github', 'page-on']]);
  assert.equal(workspaces[0]!.cwd, '/Users/bob/code/x');
  assert.deepEqual(Object.keys(workspaces[0]!.env).sort(), ['DISABLE_AUTO_UPDATE', 'HEYA_AGENT_TOKEN']);
  assert.equal(starts[0]!.settingsPath, `/Users/bob/.heya-remote/agent/claude-settings-${session.id}.json`);
  assert.equal(starts[0]!.pluginDir, '/Users/bob/.heya-remote/agent/plugin');
});

test('a copy that fails leaves the session starting, to be tried again, and does not take the runtime for down', async t => {
  const { dir, store, deps: taskDeps } = taskFixture(t);
  writeFileSync(join(dir, 'user-settings.json'), '{}');
  oldRemoteTask(store);
  const logs: string[] = [], notices: string[] = [];
  let workspaces = 0;
  const sessions = new AgentSessionManager({
    home: dir, store, config, repoRoot: join(dir, 'repo'), approvalTtlMs: 3_600_000, context: () => ({}), userSettingsPath: join(dir, 'user-settings.json'),
    now: () => 2000, log: line => { logs.push(line); }, ingest() {}, notice: kind => { notices.push(kind); },
    task: logical => { const task = store.agentTask(Number(logical.slice(5)))!; return { seat: task.seat, cwd: task.cwd, kind: task.kind, model: task.model, effort: task.effort }; },
    remote: () => HOST,
    push: async () => { throw new HerdrError('agent start', 'machine_unavailable', 'copy to machine failed'); },
    herdr: {
      async createWorkspace(options) { workspaces++; return { paneId: options.label, workspaceId: options.label, terminalId: options.label }; },
      async paneTerminal(id) { return id; }, async closeWorkspace() {},
      async startClaude() { throw new Error('not reached'); }, async getAgent() { return undefined; }, async readAgent() { return ''; },
    },
  });
  assert.equal((await sessions.ensure(taskLogical(1))).state, 'starting');
  assert.equal(workspaces, 0);
  assert.deepEqual(notices, []);
  assert.deepEqual(logs, ['herdr machine copy: machine_unavailable']);
});

test('the shim is valid Python that keeps the token out of argv, and the core runs in the GUI session as that Mac\'s user', t => {
  const dir = home(t);
  const shim = shimText('mac-b', 'mac-a', '/Users/alice/code/ai/heya/bin/heya-remote');
  writeFileSync(join(dir, 'shim.py'), shim);
  execFileSync('python3', ['-m', 'py_compile', join(dir, 'shim.py')]);
  assert.match(shim, /'token': os\.environ\.get\('HEYA_AGENT_TOKEN'/);
  assert.match(shim, /shlex\.join\(\[RELAY, MACHINE\]\)/);
  const plist = plistText('/Users/bob');
  writeFileSync(join(dir, 'hc.plist'), plist);
  execFileSync('plutil', ['-lint', join(dir, 'hc.plist')]);
  assert.match(plist, /<string>HC_SESSION=heyar<\/string>/);
  assert.match(plist, /<string>USER=bob<\/string>/);
});

test('`heya computer sessions` records the remote home and way back, and re-adding the same host keeps them', async t => {
  const dir = home(t);
  await runComputer(['computer', 'add', 'mac-b', 'mac-b'], { home: dir });
  await assert.rejects(runComputer(['computer', 'sessions', 'mac-b', '--back', '-oProxyCommand=x'], { home: dir, setupSessions: async () => ({ home: '/x', log: [] }) }));
  const text = await runComputer(['computer', 'sessions', 'mac-b', '--back', 'mac-a'],
    { home: dir, setupSessions: async (computer, back) => ({ home: '/Users/bob', log: [`装好 ${computer.host} ${back}`] }) });
  assert.match(text, /装好 mac-b mac-a/);
  assert.deepEqual(readRegistry(dir).computers[0]!.sessions, { home: '/Users/bob', back: 'mac-a' });
  await runComputer(['computer', 'add', 'mac-b', 'mac-b'], { home: dir });
  assert.deepEqual(readRegistry(dir).computers[0]!.sessions, { home: '/Users/bob', back: 'mac-a' });
  await runComputer(['computer', 'add', 'mac-b', 'other-host'], { home: dir });
  assert.equal(readRegistry(dir).computers[0]!.sessions, undefined);
});

test('a directory on another Mac is not offered for tasks here', async t => {
  const { store, deps } = taskFixture(t);
  await startTask({ title: 'T', prompt: 'P', machine: 'mac-b', cwd: '/Users/bob/code/x' }, deps);
  await startTask({ title: 'T', prompt: 'P' }, deps);
  assert.deepEqual(store.agentTaskDirs(), [deps.defaultCwd]);
});

test('the plugin there links only the whitelisted skills that Mac has installed, and drops old links', async t => {
  const dir = home(t);
  for (const [root, name] of [['.claude/skills', 'github'], ['.agents/skills', 'chrome-use'], ['.claude/skills', 'not-listed'], ['.heya/skills', 'chrome-use']]) {
    execFileSync('mkdir', ['-p', join(dir, root, name)]);
    writeFileSync(join(dir, root, name, 'SKILL.md'), name);
  }
  const host = { ...HOST, home: dir };
  const run = (command: string) => { execFileSync('/bin/sh', ['-c', command], { env: { HOME: dir, PATH: '/usr/bin:/bin' } }); return Promise.resolve(0); };
  execFileSync('mkdir', ['-p', join(dir, '.heya-remote/agent/plugin/skills')]);
  execFileSync('ln', ['-s', '/nowhere', join(dir, '.heya-remote/agent/plugin/skills/old')]);
  execFileSync('mkdir', ['-p', join(dir, '.heya-remote/agent/plugin/skills/github/copied')]);
  const plugin = await remotePlugin(host, ['github', 'chrome-use', 'sample-profile', "x'; touch pwned; '"], run);
  assert.equal(plugin, `${dir}/.heya-remote/agent/plugin`);
  assert.deepEqual(execFileSync('ls', [join(plugin, 'skills')], { encoding: 'utf8' }).trim().split('\n').sort(), ['chrome-use', 'github']);
  assert.equal(JSON.parse(readFileSync(join(plugin, '.claude-plugin/plugin.json'), 'utf8')).name, 'heya');
  assert.equal(readFileSync(join(plugin, 'skills/github/SKILL.md'), 'utf8'), 'github');
  // That Mac's skills page first.
  assert.equal(readFileSync(join(plugin, 'skills/chrome-use/SKILL.md'), 'utf8'), 'chrome-use');
  assert.equal(execFileSync('readlink', [join(plugin, 'skills/chrome-use')], { encoding: 'utf8' }).trim(), execFileSync('/bin/sh', ['-c', `cd ${join(dir, '.heya/skills/chrome-use')} && pwd -P`], { encoding: 'utf8' }).trim());
  assert.ok(!execFileSync('ls', [dir], { encoding: 'utf8' }).includes('pwned'));
});

test('the relay runs the local hook with the token from the header line, for a registered Mac only', t => {
  const dir = home(t);
  writeFileSync(join(dir, 'computers.json'), JSON.stringify({ computers: [{ name: 'mac-b', host: 'mac-b', root: '~/code', sessions: { home: '/Users/bob', back: 'mac-a' } }] }));
  const relay = new URL('../bin/heya-remote', import.meta.url).pathname;
  const env = { HOME: dir, PATH: process.env.PATH!, HEYA_HOME: dir, HEYA_NODE: process.execPath };
  const request = JSON.stringify({ v: 1, mode: 'hook', token: 'tok-123', argv: ['Notification', '3'] }) + '\n' + JSON.stringify({ hook_event_name: 'Notification', message: 'hi' });
  execFileSync(relay, ['mac-b'], { env, input: request });
  const spool = join(dir, 'agent', 'spool');
  const [name] = execFileSync('ls', [spool], { encoding: 'utf8' }).trim().split('\n');
  const event = JSON.parse(readFileSync(join(spool, name!), 'utf8'));
  assert.equal(event.token, 'tok-123');
  assert.equal(event.event, 'Notification');
  assert.equal(event.gen, 3);
  assert.equal(event.payload.message, 'hi');
  assert.throws(() => execFileSync(relay, ['old-mac'], { env, input: request, stdio: 'pipe' }));
  assert.throws(() => execFileSync(relay, ['mac-b'], { env, input: '{"v":1,"mode":"hook","token":"","argv":[]}\n{}', stdio: 'pipe' }));
});

test('the owner\'s attachments in words to a task on another Mac go to its inbox, and the words name them there', async t => {
  const dir = home(t), store = new Store(join(dir, 'heya.db'));
  t.after(() => store.close());
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(24)]);
  const image = store.uploadAppAttachment('device', png, 'image/png');
  const gone = 'f'.repeat(32), other = `${dir}/notes.txt`;
  const text = `看图\n\n[老板发来的图片] ${image.path}\n[老板发来的图片] ${store.inboxDir}/${gone}\n${other}\n又提到 ${image.path}`;
  const local = (id: string) => store.appAttachment(id)?.path;
  const copies: string[][] = [];
  const out = await remoteAttachments(HOST, store.inboxDir, text, local, async args => { copies.push(args); return 0; });
  assert.equal(out, `看图\n\n[老板发来的图片] /Users/bob/.heya-remote/inbox/${image.id}\n[老板发来的图片] ${store.inboxDir}/${gone}\n${other}\n又提到 /Users/bob/.heya-remote/inbox/${image.id}`);
  // One copy, of that file only, into an inbox that Mac makes first.
  assert.equal(copies.length, 1);
  assert.deepEqual(copies[0]!.slice(0, 3), ['-rlp', '--rsync-path', "mkdir -p -m 700 '/Users/bob/.heya-remote/inbox' && { find '/Users/bob/.heya-remote/inbox' -type f -mtime +30 -delete; true; } && rsync"]);
  assert.deepEqual(copies[0]!.slice(-2), [image.path, 'mac-b:/Users/bob/.heya-remote/inbox/']);
  // Words without attachments copy nothing; a failed copy fails the prompt rather than send a path that is not there.
  assert.equal(await remoteAttachments(HOST, store.inboxDir, `只有字 ${other}`, local, async () => { throw new Error('no copy'); }), `只有字 ${other}`);
  await assert.rejects(remoteAttachments(HOST, store.inboxDir, text, local, async () => 1), (error: unknown) => error instanceof HerdrError && error.code === 'machine_unavailable');
});

test('a file the owner sent goes over the same way as an image, with its extension', async t => {
  const dir = home(t), store = new Store(join(dir, 'heya.db'));
  t.after(() => store.close());
  mkdirSync(store.inboxDir, { recursive: true });
  const upload = join(store.inboxDir, 'upload.tmp'), body = Buffer.from('报价内容');
  writeFileSync(upload, body, { mode: 0o600 });
  const file = store.saveAppUpload('device', { path: upload, head: body, size: body.length, sha256: createHash('sha256').update(body).digest('hex') }, '报价.pdf');
  assert.match(file.path, /[0-9a-f]{32}\.pdf$/);
  const image = store.uploadAppAttachment('device', Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(24)]), 'image/png');
  const copies: string[][] = [];
  const out = await remoteAttachments(HOST, store.inboxDir, `[老板发来的文件] 报价.pdf ${file.path}\n看 ${image.path}。`, id => store.appAttachment(id)?.path,
    async args => { copies.push(args); return 0; });
  assert.equal(out, `[老板发来的文件] 报价.pdf /Users/bob/.heya-remote/inbox/${file.id}.pdf\n看 /Users/bob/.heya-remote/inbox/${image.id}。`);
  assert.deepEqual(copies[0]!.slice(-3), [file.path, image.path, 'mac-b:/Users/bob/.heya-remote/inbox/']);
});

test('a report from a task on another Mac shows the images it names there', async t => {
  const dir = home(t), store = new Store(join(dir, 'heya.db'));
  t.after(() => store.close());
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(8)]);
  const images = join(dir, 'agent', 'remote', 'mac-b', 'images');
  // A file of the same path on this Mac is another file: it is never shown for that Mac's.
  const here = join(dir, 'here.png');
  writeFileSync(here, png);
  const text = `做好了。\n\n/Users/bob/.heya-remote/inbox/devices-690b.png\n- 另一张 ~/shots/b.png\n- 没有的 /Users/bob/gone.png\n- 带引号的 \`/Users/bob/a'; rm -rf x.png\`\n- 往外走的 /Users/bob/../../etc/x.png\n- 这台的 ${here}`;
  // Before the fetch nothing is shown, and nothing of this Mac's is read.
  store.attachReportImages('task-report:before', text, 1, 'mac-b');
  assert.equal(store.reportImages('task-report:before').length, 0);
  mkdirSync(join(images, 'old'), { recursive: true });
  writeFileSync(join(images, 'old', 'stale.png'), png);
  utimesSync(join(images, 'old', 'stale.png'), 0, 0);
  const copies: string[][] = [];
  await pullReportImages(dir, HOST, text, async args => {
    copies.push(args);
    for (const path of ['/Users/bob/.heya-remote/inbox/devices-690b.png', '/Users/bob/shots/b.png']) {
      mkdirSync(join(images, path, '..'), { recursive: true });
      writeFileSync(join(images, path), png);
    }
    return 23;
  }, Date.now());
  // One connection; the path with shell characters and the one leaving the directory are not asked for.
  assert.equal(copies.length, 1);
  assert.deepEqual(copies[0]!.slice(0, 3), ['-R', '--max-size=8388608', '-e']);
  assert.deepEqual(copies[0]!.slice(4), ['mac-b:/Users/bob/.heya-remote/inbox/devices-690b.png', ':/Users/bob/shots/b.png', ':/Users/bob/gone.png', `:${here}`, `${images}/`]);
  assert.equal(existsSync(join(images, 'old', 'stale.png')), false);
  store.attachReportImages('task-report:after', text, 2, 'mac-b');
  assert.deepEqual(store.reportImages('task-report:after').map(a => [a.name, a.mime, a.size]), [['devices-690b.png', 'image/png', 16], ['b.png', 'image/png', 16]]);
  // The same path named again and the fetch fails: the earlier copy is not shown for this turn.
  let waited = 0;
  await pullReportImages(dir, HOST, '重做了 /Users/bob/.heya-remote/inbox/devices-690b.png 和 ~/shots/b.png', async (_, ms) => { waited = ms; return null; });
  assert.ok(waited <= 10_000);
  store.attachReportImages('task-report:failed', text, 3, 'mac-b');
  assert.equal(store.reportImages('task-report:failed').length, 0);
  // Words without an image path open no connection.
  await pullReportImages(dir, HOST, '只有字', async () => { throw new Error('no copy'); });
});

test('C: session guard never starts the configured main seat for an unbound selection', async t => {
  const { dir, store } = taskFixture(t);
  const task = store.createAgentTask({ title: '严格模型', cwd: dir, kind: 'claude', model: null, effort: null, outlet: 'app',
    selection: JSON.stringify({ model: { ns: 'anthropic', id: 'missing-model' }, effort: null }) }, () => '开始', 1000);
  let starts = 0;
  const sessions = new AgentSessionManager({ home: dir, store, config: { ...config, seat: 'main-other-model' }, repoRoot: dir,
    approvalTtlMs: 1000, context: () => ({}), now: () => 2000, log() {}, ingest() {}, notice() {},
    task: logical => store.agentTask(Number(logical.slice(5))),
    herdr: { async createWorkspace() { starts++; throw new Error('must not start'); }, async paneTerminal() { return ''; },
      async closeWorkspace() {}, async startClaude() { starts++; return { status: 'ready', agent: {} }; }, async getAgent() { return undefined; }, async readAgent() { return ''; } } });
  assert.deepEqual(await sessions.ensure(`task:${task.id}`), { state: 'failed' });
  assert.equal(starts, 0); assert.equal(store.agentTask(task.id)!.status, 'stopped');
  assert.equal(store.currentAgentSession(`task:${task.id}`), undefined);
  assert.match(String(store.prepare("SELECT content FROM agent_requests WHERE requestId LIKE 'task-report:%'").get()?.content), /这单在这台接不着做.*没有这个模型/);
});
