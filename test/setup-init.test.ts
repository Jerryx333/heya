// `pal init` and what a Mac new to pal needs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readConfig } from '../src/config/index.ts';
import { doctor, EMPTY_MANIFEST, type Machine } from '../src/setup/index.ts';
import { init, starterConfig, starterPath } from '../src/setup/init.ts';
import { setupCli } from '../src/setup/cli.ts';
import { lang, setLang } from '../src/l10n/index.ts';

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'pal-init-'));
  const home = join(root, 'home'), palHome = join(home, '.pal');
  mkdirSync(home, { recursive: true });
  return { root, home, palHome };
}

test('init writes an app-only agent config that passes, private to the owner', () => {
  const f = fixture();
  const path = init(f.palHome, { agent: 'claude', home: f.home });
  assert.equal(path, join(f.palHome, 'config.json'));
  assert.equal(statSync(path).mode & 0o777, 0o600);
  assert.equal(statSync(f.palHome).mode & 0o777, 0o700);
  const config = readConfig(f.palHome);
  assert.equal(config.discord.transport, 'none');
  assert.equal(config.agent?.kind, 'claude');
  assert.equal(config.agent?.runtime, 'hc');
  assert.equal(config.agent?.hcBin, join(f.home, '.local', 'bin', 'herdr-core'));
  assert.equal(config.app?.port, 8790);
  assert.equal(config.launchd?.path, starterPath(f.home));
  assert.ok(config.launchd!.path!.startsWith(`${f.home}/.local/bin:`), 'the installers put claude, codex and herdr-core here');
  // No tools, no schedules, no secrets to find: nothing of anyone's own Mac.
  assert.deepEqual(Object.keys(config.tools ?? {}), []);
  assert.equal(config.model.provider, 'faux');
});

test('init takes codex and a port, and never replaces a config already there', () => {
  const f = fixture();
  init(f.palHome, { agent: 'codex', home: f.home, port: 18790 });
  const before = readFileSync(join(f.palHome, 'config.json'), 'utf8');
  assert.equal(readConfig(f.palHome).agent?.kind, 'codex');
  assert.equal(readConfig(f.palHome).app?.port, 18790);
  assert.throws(() => init(f.palHome, { agent: 'claude', home: f.home }), /已经有 pal 的配置/);
  assert.equal(readFileSync(join(f.palHome, 'config.json'), 'utf8'), before);
  assert.deepEqual(starterConfig({ agent: 'codex', home: f.home }).agent, { kind: 'codex', runtime: 'hc', hcBin: join(f.home, '.local', 'bin', 'herdr-core'), account: 'main' });
  // Its one account: the sign-in of the agent it set up, the Mac's own.
  assert.deepEqual(starterConfig({ agent: 'codex', home: f.home }).accounts, { main: { kind: 'chatgpt', label: 'ChatGPT 订阅' } });
  assert.deepEqual(starterConfig({ agent: 'claude', home: f.home }).accounts, { main: { kind: 'claude', label: 'Claude 订阅' } });
});

test('pal init checks its words and is the owner\'s alone', () => {
  const f = fixture(), out: string[] = [], err: string[] = [];
  const saved = process.env.PAL_AGENT_TOKEN;
  try {
    delete process.env.PAL_AGENT_TOKEN;
    for (const args of [['init'], ['init', '--agent', 'gpt'], ['init', '--agent', 'claude', '--port', '0'], ['init', '--agent', 'claude', 'x']]) {
      assert.equal(setupCli(f.palHome, args, line => out.push(line), line => err.push(line)), 1);
    }
    assert.equal(existsSync(join(f.palHome, 'config.json')), false);
    process.env.PAL_AGENT_TOKEN = 'agent-token';
    assert.equal(setupCli(f.palHome, ['init', '--agent', 'claude'], line => out.push(line), line => err.push(line)), 1);
    assert.match(err.at(-1)!, /只能由用户在终端里跑/);
    delete process.env.PAL_AGENT_TOKEN;
    assert.equal(setupCli(f.palHome, ['init', '--agent', 'claude', '--port', '18791'], line => out.push(line), line => err.push(line)), 0);
    assert.equal(out.at(-1), join(f.palHome, 'config.json'));
    assert.equal(setupCli(f.palHome, ['init', '--agent', 'claude'], line => out.push(line), line => err.push(line)), 1);
    assert.match(err.at(-1)!, /^init: 这台已经有 pal 的配置/);
  } finally {
    if (saved === undefined) delete process.env.PAL_AGENT_TOKEN; else process.env.PAL_AGENT_TOKEN = saved;
  }
});

// The key files in a pal home.
const keyFiles = (palHome: string) => readdirSync(palHome).filter(name => name.startsWith('agent-api-key')).sort();

test('init with a relay : the key in a file of its own, the config naming the command that reads it', () => {
  const f = fixture();
  // What an earlier config (the guide gone through again) or an init cut short left.
  mkdirSync(f.palHome, { recursive: true });
  for (const name of ['agent-api-key', 'agent-api-key-0123456789ab']) writeFileSync(join(f.palHome, name), 'sk-old\n', { mode: 0o600 });
  writeFileSync(join(f.palHome, 'agent-api-key-notes.txt'), 'not a key file\n');
  init(f.palHome, { agent: 'claude', home: f.home, api: { baseUrl: 'https://relay.example.com/api/', key: ' sk-test-key\n', model: 'kimi-k3[1m]', smallModel: 'kimi-k2.7-code' } });
  const [, keyFile] = readConfig(f.palHome).agent?.api?.apiKeyCommand ?? [];
  assert.match(keyFile!, /\/agent-api-key-[0-9a-f]{12}$/);
  assert.deepEqual(keyFiles(f.palHome), [keyFile!.slice(f.palHome.length + 1), 'agent-api-key-notes.txt'].sort());
  assert.equal(readFileSync(keyFile!, 'utf8'), 'sk-test-key\n');
  assert.equal(statSync(keyFile!).mode & 0o777, 0o600);
  const config = readConfig(f.palHome);
  assert.deepEqual(config.agent?.api, { baseUrl: 'https://relay.example.com/api', apiKeyCommand: ['/bin/cat', keyFile], smallModel: 'kimi-k2.7-code' });
  assert.equal(config.agent?.model, 'kimi-k3[1m]');
  assert.doesNotMatch(readFileSync(join(f.palHome, 'config.json'), 'utf8'), /sk-test-key/);
  // A key that is not one, or an address the config would not take: nothing is left behind.
  for (const api of [{ baseUrl: 'https://relay.example.com', key: 'sk-a b' }, { baseUrl: 'https://relay.example.com', key: '  ' }, { baseUrl: 'relay.example.com', key: 'sk-x' }]) {
    const g = fixture();
    assert.throws(() => init(g.palHome, { agent: 'codex', home: g.home, api }), /^Error: init: /);
    assert.equal(existsSync(join(g.palHome, 'config.json')), false);
    assert.deepEqual(existsSync(g.palHome) ? keyFiles(g.palHome) : [], []);
  }
  // Nor when a config is there: its key stays as it is.
  assert.throws(() => init(f.palHome, { agent: 'claude', home: f.home, api: { baseUrl: 'https://relay.example.com', key: 'sk-other' } }), /已经有 pal 的配置/);
  assert.equal(readFileSync(keyFile!, 'utf8'), 'sk-test-key\n');
  assert.equal(keyFiles(f.palHome).length, 2);
});

test('pal init takes the relay\'s key on standard input only, and its words together', () => {
  const f = fixture(), out: string[] = [], err: string[] = [];
  const saved = process.env.PAL_AGENT_TOKEN;
  const run = (args: string[]) => setupCli(f.palHome, args, line => out.push(line), line => err.push(line), () => 'sk-test-key\n');
  try {
    delete process.env.PAL_AGENT_TOKEN;
    for (const args of [['init', '--agent', 'codex', '--api-base', 'https://relay.example.com'], ['init', '--agent', 'codex', '--api-key-stdin'],
      ['init', '--agent', 'codex', '--model', 'gpt-x'], ['init', '--agent', 'codex', '--api-base', 'https://a.example.com', '--api-base', 'https://b.example.com', '--api-key-stdin'],
      ['init', '--agent', 'codex', '--api-base', 'https://a.example.com', '--api-key-stdin', '--api-key-stdin'], ['init', '--agent', 'codex', '--api-base']]) {
      assert.equal(run(args), 1, args.join(' '));
    }
    assert.equal(existsSync(join(f.palHome, 'config.json')), false);
    assert.equal(run(['init', '--api-base', 'https://relay.example.com/v1', '--model', 'gpt-x', '--api-key-stdin', '--agent', 'codex', '--port', '18792']), 0);
    const config = readConfig(f.palHome);
    assert.equal(config.agent?.kind, 'codex');
    assert.equal(config.agent?.model, 'gpt-x');
    assert.equal(config.agent?.api?.baseUrl, 'https://relay.example.com/v1');
    assert.equal(config.app?.port, 18792);
    assert.equal(readFileSync(config.agent!.api!.apiKeyCommand[1]!, 'utf8'), 'sk-test-key\n');
  } finally {
    if (saved === undefined) delete process.env.PAL_AGENT_TOKEN; else process.env.PAL_AGENT_TOKEN = saved;
  }
});

// A new Mac's launchd PATH, without the directories this machine installs into (/opt/homebrew/bin, /usr/local/bin):
// a Mac running the tests may well have claude and codex there (待办 #6, #1270).
function newMacPath(f: ReturnType<typeof fixture>): void {
  const file = join(f.palHome, 'config.json'), raw = JSON.parse(readFileSync(file, 'utf8'));
  writeFileSync(file, JSON.stringify({ ...raw, launchd: { ...raw.launchd, path: [join(f.home, '.local', 'bin'), '/usr/bin', '/bin'].join(':') } }));
}

function machineFor(f: ReturnType<typeof fixture>): Machine {
  return { home: f.home, palHome: f.palHome, manifest: EMPTY_MANIFEST, uid: 501, user: 'alice', launchAgents: join(f.root, 'LaunchAgents'),
    run: () => ({ status: 1, stdout: '' }), nodeVersion: '26.0.0' };
}

test('doctor tells a new Mac to install the agent and herdr-core, and stops once they are there', () => {
  const f = fixture();
  init(f.palHome, { agent: 'claude', home: f.home });
  newMacPath(f);
  let checks = doctor(machineFor(f));
  const claude = checks.find(check => check.name === 'Claude Code（claude）');
  assert.equal(claude?.ok, false);
  assert.match(claude!.fix!, /https:\/\/claude\.ai\/install\.sh/);
  const herdr = checks.find(check => check.name === '配置用到 ~/.local/bin/herdr-core');
  assert.equal(herdr?.ok, false);
  assert.match(herdr!.fix!, /releases\.herdr\.dev\/core\/install\.sh/);
  const bin = join(f.home, '.local', 'bin');
  mkdirSync(bin, { recursive: true });
  for (const name of ['claude', 'herdr-core']) { writeFileSync(join(bin, name), '#!/bin/sh\n'); chmodSync(join(bin, name), 0o755); }
  checks = doctor(machineFor(f));
  assert.equal(checks.find(check => check.name === 'Claude Code（claude）')?.ok, true);
  assert.equal(checks.find(check => check.name === '配置用到 ~/.local/bin/herdr-core')?.ok, true);
});

test('doctor names codex for a codex config', () => {
  const f = fixture();
  init(f.palHome, { agent: 'codex', home: f.home });
  newMacPath(f);
  const codex = doctor(machineFor(f)).find(check => check.name === 'Codex（codex）');
  assert.equal(codex?.ok, false);
  assert.match(codex!.fix!, /chatgpt\.com\/codex\/install\.sh/);
});

// bin/pal inside Heya.app: the node beside pal, and the compile cache outside the app.
test('bin/pal in Heya.app runs the engine\'s node and writes nothing inside the app', () => {
  const f = fixture();
  const engine = join(f.root, 'Heya.app', 'Contents', 'Resources', 'engine'), pal = join(engine, 'pal');
  mkdirSync(join(pal, 'bin'), { recursive: true });
  copyFileSync(join(import.meta.dirname, '..', 'bin', 'pal'), join(pal, 'bin', 'pal'));
  chmodSync(join(pal, 'bin', 'pal'), 0o755);
  // A stand-in node: says which node ran and with what cache.
  writeFileSync(join(engine, 'node'), '#!/bin/sh\necho "engine-node cache=$NODE_COMPILE_CACHE own=$PAL_OWN_COMPILE_CACHE"\n');
  chmodSync(join(engine, 'node'), 0o755);
  const env = { HOME: f.home, PATH: '/usr/bin:/bin' };
  const result = spawnSync(join(pal, 'bin', 'pal'), ['--version'], { env, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), `engine-node cache=${f.home}/Library/Caches/Heya/node-compile-cache own=1`);
  // PAL_NODE (what agent sessions get) still wins.
  writeFileSync(join(f.root, 'other-node'), '#!/bin/sh\necho other-node\n');
  chmodSync(join(f.root, 'other-node'), 0o755);
  const other = spawnSync(join(pal, 'bin', 'pal'), ['--version'], { env: { ...env, PAL_NODE: join(f.root, 'other-node') }, encoding: 'utf8' });
  assert.equal(other.stdout.trim(), 'other-node');
});

test('bin/pal in a checkout keeps node from PATH and the repo\'s cache', () => {
  const f = fixture();
  const repo = join(f.root, 'code', 'pal');
  mkdirSync(join(repo, 'bin'), { recursive: true });
  copyFileSync(join(import.meta.dirname, '..', 'bin', 'pal'), join(repo, 'bin', 'pal'));
  chmodSync(join(repo, 'bin', 'pal'), 0o755);
  const fakeBin = join(f.root, 'path-bin');
  mkdirSync(fakeBin);
  writeFileSync(join(fakeBin, 'node'), '#!/bin/sh\necho "path-node cache=$NODE_COMPILE_CACHE"\n');
  chmodSync(join(fakeBin, 'node'), 0o755);
  const result = spawnSync(join(repo, 'bin', 'pal'), ['--version'], { env: { HOME: f.home, PATH: `${fakeBin}:/usr/bin:/bin` }, encoding: 'utf8' });
  assert.equal(result.stdout.trim(), `path-node cache=${repo}/.node-compile-cache`);
});

// `pal init --agent claude` writes the Claude subscription config as before (the guide signs in first, nothing
// stopped), then asks Claude Code once whether it is signed in; signed out, one line says to sign in. Only a Claude
// subscription asks (not Codex, a relay key or a free source); not saying is not signed out.
test('pal init --agent claude says to sign in when Claude Code is not', () => {
  const saved = process.env.PAL_AGENT_TOKEN;
  delete process.env.PAL_AGENT_TOKEN;
  try {
    const hint = '还没登录 Claude Code：先跑 claude auth login';
    const run = (args: string[], signedIn: boolean | null) => {
      const f = fixture(), out: string[] = [], err: string[] = [];
      let asked = 0;
      const code = setupCli(f.palHome, args, line => out.push(line), line => err.push(line), () => 'sk-test-key\n', () => { asked++; return signedIn; });
      return { code, err, asked, config: existsSync(join(f.palHome, 'config.json')) };
    };
    const out = run(['init', '--agent', 'claude'], false);
    assert.deepEqual([out.code, out.config, out.asked, out.err], [0, true, 1, [hint]]);
    for (const signedIn of [true, null]) assert.deepEqual(run(['init', '--agent', 'claude'], signedIn).err, []);
    for (const args of [['init', '--agent', 'codex'], ['init', '--agent', 'claude', '--api-base', 'https://relay.example.com', '--api-key-stdin'], ['init', '--agent', 'claude', '--free', 'xhz']]) {
      const other = run(args, false);
      assert.deepEqual([other.code, other.asked, other.err], [0, 0, []], args.join(' '));
    }
  } finally {
    if (saved === undefined) delete process.env.PAL_AGENT_TOKEN; else process.env.PAL_AGENT_TOKEN = saved;
  }
});

test('Mac starterConfig matches the pre-Windows bytes for Claude, Codex, API and free bridge', t => {
  const beforeLang = lang();
  t.after(() => setLang(beforeLang));
  setLang('zh-Hans');
  const home = '/Users/测试 User', palHome = join(home, '.pal');
  const keyFile = join(palHome, 'agent-api-key-0123456789ab');
  const cases: [Parameters<typeof starterConfig>[0], string][] = [
    [{ agent: 'claude', home }, '7bcb4d30ef0eda05377920d595d6ce4f22b392f58dc3c9b84370142840ffb7f2'],
    [{ agent: 'codex', home }, '73ece5aaee3a66526f43f6a98eac623f5a88c9a42ca1e7d755166f74f6613648'],
    [{ agent: 'codex', home, api: { baseUrl: 'https://relay.example.com/v1/', key: 'fixture', model: 'gpt-x', smallModel: 'gpt-mini' } },
      '8a7c4c01e1db44556afa36cd0f614f9aae309137d06313a1921629e997977a32'],
    [{ agent: 'claude', home, free: 'xhz' }, '31d3b9fbf278f0798b1594e5bb10c57d5b1e54408188e4bf7823c195fc1ce672'],
  ];
  for (const [options, before] of cases) {
    const json = `${JSON.stringify(starterConfig(options, keyFile, palHome), null, 2)}\n`;
    assert.equal(createHash('sha256').update(json).digest('hex'), before);
  }
});
