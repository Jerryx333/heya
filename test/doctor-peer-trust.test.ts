// the checkups knew only the main Mac's LaunchAgents, and started the real Agent off a Task's path
// (no settings, no popup answers). A peer's own jobs pass; a peer with them missing, and a start whose popup
// is not answered, are still reported.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkAgentStart, launchAgentState, type DoctorDeps } from '../src/setup/heya-doctor.ts';
import { Hc, claudeStartSettings } from '../src/agent/hc.ts';
import { prepareDoctorStart, sweepRuns } from '../src/setup/doctor-start.ts';
import { launchMode } from '../src/setup/launch-mode.ts';
import { doctor, EMPTY_MANIFEST, type Machine } from '../src/setup/index.ts';

function temp(t: { after(fn: () => void): void }): string {
  const root = mkdtempSync(join(tmpdir(), 'heya-1367-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}
const plist = (heyaHome: string) => `<?xml version="1.0"?>\n<plist version="1.0"><dict>\n  <key>Label</key><string>x</string>\n` +
  `  <key>EnvironmentVariables</key><dict><key>HEYA_HOME</key><string>${heyaHome}</string><key>PATH</key><string>/usr/bin</string></dict>\n</dict></plist>\n`;

test('launch mode: a peer or standby plist naming this HEYA_HOME picks its jobs; another HEYA_HOME or none is the main Mac', t => {
  const root = temp(t), agents = join(root, 'LaunchAgents'), peerHome = join(root, '.heya-peer');
  mkdirSync(agents); mkdirSync(peerHome);
  assert.deepEqual(launchMode(peerHome, agents, root), { mode: 'main', daemon: 'ai.heya.daemon', hc: 'ai.heya.hc', dir: agents });
  writeFileSync(join(agents, 'ai.heya.peer-daemon.plist'), plist(peerHome));
  assert.deepEqual(launchMode(peerHome, agents, root), { mode: 'peer', daemon: 'ai.heya.peer-daemon', hc: 'ai.heya.peer-hc', dir: agents });
  assert.equal(launchMode(join(root, '.heya'), agents, root).mode, 'main');
  // standby.sh keeps its plists in ~/.heya-standby/launchd and bootstraps them from there (DeepSeek review).
  const standby = join(root, '.heya-standby', 'launchd');
  mkdirSync(standby, { recursive: true });
  writeFileSync(join(standby, 'ai.heya.standby-daemon.plist'), plist(join(root, '.heya')));
  assert.deepEqual(launchMode(join(root, '.heya'), agents, root), { mode: 'standby', daemon: 'ai.heya.standby-daemon', hc: 'ai.heya.standby-hc', dir: standby });
  // An empty HEYA_HOME is a broken plist, not this HEYA_HOME.
  writeFileSync(join(agents, 'ai.heya.peer-daemon.plist'), plist(''));
  assert.equal(launchMode(process.cwd(), agents, root).mode, 'main');
});

test('Heya checkup startup item: a peer runs as ai.heya.peer-daemon; without that plist it is still missing', t => {
  const root = temp(t), home = join(root, 'home'), heyaHome = join(home, '.heya-peer'), agents = join(home, 'Library', 'LaunchAgents');
  mkdirSync(agents, { recursive: true }); mkdirSync(heyaHome);
  const asked: string[] = [];
  const machine: Machine = { home, heyaHome, manifest: EMPTY_MANIFEST, uid: 501, user: 'me', run: argv => { asked.push(argv.join(' ')); return { status: 0, stdout: '' }; } };
  // A peer whose job was never installed: nothing here is the peer's, and it says missing.
  assert.equal(launchAgentState(heyaHome, machine), 'missing');
  writeFileSync(join(agents, 'ai.heya.peer-daemon.plist'), plist(heyaHome));
  assert.equal(launchAgentState(heyaHome, machine), 'loaded');
  assert.deepEqual(asked, ['launchctl print gui/501/ai.heya.peer-daemon']);
  assert.equal(launchAgentState(heyaHome, { ...machine, run: () => ({ status: 113, stdout: '' }) }), 'installed');
});

test('system checkup: a peer passes with its own daemon and hc, no relay asked; one missing or not loaded is reported', t => {
  const root = temp(t), home = join(root, 'home'), heyaHome = join(home, '.heya-peer'), agents = join(home, 'LaunchAgents');
  mkdirSync(agents, { recursive: true }); mkdirSync(heyaHome);
  writeFileSync(join(heyaHome, 'config.json'), JSON.stringify({ model: { provider: 'openai-responses', modelId: 'm', apiKeyCommand: ['/bin/echo', 'k'] },
    agent: { kind: 'claude', runtime: 'hc', hcBin: '/bin/ls' },
    app: { relay: { url: 'wss://relay.example.com' } } }));
  writeFileSync(join(heyaHome, 'heya.db'), '');
  let loaded = new Set(['ai.heya.peer-daemon', 'ai.heya.peer-hc']);
  const machine: Machine = { home, heyaHome, manifest: EMPTY_MANIFEST, uid: 501, user: 'me', launchAgents: agents, nodeVersion: '24.0.0',
    run: argv => ({ status: argv[0] === 'launchctl' && loaded.has(argv[2]!.split('/').pop()!) ? 0 : 1, stdout: '' }) };
  const launch = () => doctor(machine).filter(check => check.name.startsWith('LaunchAgent '));
  writeFileSync(join(agents, 'ai.heya.peer-daemon.plist'), plist(heyaHome));
  // The hc job's plist is not there yet: reported, by the peer's name.
  assert.deepEqual(launch().map(c => [c.name, c.ok]), [['LaunchAgent ai.heya.peer-daemon', true], ['LaunchAgent ai.heya.peer-hc', false]]);
  assert.match(launch()[1]!.fix ?? '', /peer-heya\.sh/);
  writeFileSync(join(agents, 'ai.heya.peer-hc.plist'), plist(heyaHome));
  assert.deepEqual(launch().map(c => [c.name, c.ok]), [['LaunchAgent ai.heya.peer-daemon', true], ['LaunchAgent ai.heya.peer-hc', true]]);
  loaded = new Set(['ai.heya.peer-hc']);
  assert.deepEqual(launch().map(c => [c.name, c.ok]), [['LaunchAgent ai.heya.peer-daemon', false], ['LaunchAgent ai.heya.peer-hc', true]]);
});

const TRUST = ['Quick safety check: Is this a project you created or one you trust?', '', '❯ 1. Yes, I trust this folder', '  2. No, exit', '', 'Enter to confirm · Esc to cancel'].join('\n');
const IMPORTS = ['Allow external CLAUDE.md file imports?', '❯ 1. Yes, allow external imports', '  2. No, disable external imports'].join('\n');
const DANGER = ['In Bypass Permissions mode, Claude Code will not ask for your approval', '❯ 1. No, exit', '  2. Yes, I accept'].join('\n');

// A fake hc: `screens` is what each read shows, and a key press moves to the next screen when `keysWork`,
// after `lag` more status reads still show the old one (Claude redrawing late, as seen on example-mac-b).
function fakeHc(screens: string[], keysWork: boolean, lag = 0) {
  const keys: string[][] = [];
  let at = 0, alive = false, pending = 0;
  const reply = (result: unknown) => ({ jsonrpc: '2.0', id: 1, result });
  const hc = new Hc({ socketPath: '/unused', shell: '/bin/zsh', pollMs: 1 }, async (method, params) => {
    if (method === 'terminal.run') { alive = true; return reply({}); }
    if (method === 'terminal.rm') { alive = false; return reply({}); }
    if (method === 'terminal.keys') { keys.push(params.keys as string[]); if (keysWork) { if (lag) pending = lag; else at++; } return reply({}); }
    if (method === 'terminal.get' && pending > 0 && --pending === 0) at++;
    if (method === 'terminal.get') return alive
      ? reply({ name: 'heya-doctor-abcd1234', state: 'live', status: { state: at < screens.length ? 'blocked' : 'idle' } })
      : { jsonrpc: '2.0', id: 1, error: { code: -32000, data: { kind: 'not_found' } } };
    if (method === 'terminal.read') return reply({ text: screens[at] ?? '' });
    return reply({});
  });
  return { hc, keys };
}

test('real start answers the trust and imports popups as a Task does, each once; then it is up', async () => {
  const { hc, keys } = fakeHc([TRUST, IMPORTS], true);
  const result = await hc.startDoctor('claude', { name: 'heya-doctor-abcd1234', cwd: '/tmp', timeoutMs: 6000 });
  assert.equal(result.status, 'ready');
  assert.deepEqual(result.answered, ['trust', 'external-imports']);
  assert.deepEqual(keys, [['enter'], ['down', 'enter']]);
});

test('real start: an answered popup still on screen for a moment is waited out, not taken as unanswered', async () => {
  const { hc, keys } = fakeHc([TRUST, IMPORTS], true, 4);
  const result = await hc.startDoctor('claude', { name: 'heya-doctor-abcd1234', cwd: '/tmp', timeoutMs: 6000 });
  assert.equal(result.status, 'ready');
  assert.deepEqual(result.answered, ['trust', 'external-imports']);
  assert.deepEqual(keys, [['enter'], ['down', 'enter']]);
});

test('real start: keys that do nothing, or a popup no Task answers, stay blocked and are reported', async () => {
  const stuck = fakeHc([TRUST], false);
  const result = await stuck.hc.startDoctor('claude', { name: 'heya-doctor-abcd1234', cwd: '/tmp', timeoutMs: 2000 });
  assert.equal(result.status, 'blocked');
  assert.deepEqual(stuck.keys, [['enter']]);
  assert.match(result.screen, /trust this folder/);
  const unknown = fakeHc([DANGER], true);
  assert.equal((await unknown.hc.startDoctor('claude', { name: 'heya-doctor-abcd1234', cwd: '/tmp', timeoutMs: 2000 })).status, 'blocked');
  assert.deepEqual(unknown.keys, []);
  // codex answers only its own trust screen; Claude's is not one.
  const codex = fakeHc([TRUST], true);
  assert.equal((await codex.hc.startDoctor('codex', { name: 'heya-doctor-abcd1234', cwd: '/tmp', timeoutMs: 2000 })).status, 'blocked');
  assert.deepEqual(codex.keys, []);
});

test('real start folder: a new one each run under agent/doctor-start, removed after; settings carry only the start keys; ~/.claude.json untouched', t => {
  const root = temp(t), heyaHome = join(root, 'heya'), claudeJson = join(root, '.claude.json');
  writeFileSync(claudeJson, '{"projects":{}}');
  const a = prepareDoctorStart('claude', heyaHome, join(root, '.claude')), b = prepareDoctorStart('claude', heyaHome, join(root, '.claude'));
  assert.notEqual(a.cwd, b.cwd);
  assert.equal(a.cwd.startsWith(join(heyaHome, 'agent', 'doctor-start', 'run-')), true);
  assert.deepEqual(JSON.parse(readFileSync(a.settings!, 'utf8')), claudeStartSettings(join(root, '.claude')));
  assert.deepEqual(claudeStartSettings('/u/.claude'), { skipDangerousModePermissionPrompt: true, claudeMdExcludes: ['/u/.claude/CLAUDE.md', '/u/.claude/rules/**'] });
  a.cleanup(); b.cleanup();
  assert.equal(existsSync(a.cwd) || existsSync(b.cwd), false);
  assert.equal(existsSync(a.settings!), true);
  assert.equal(prepareDoctorStart('codex', heyaHome, join(root, '.claude')).settings, undefined);
  assert.equal(readFileSync(claudeJson, 'utf8'), '{"projects":{}}');
});

test('real start check: starts in the prepared folder with its settings, cleans it up, reports answered popups and a blocked start', async () => {
  const started: string[] = [], cleaned: string[] = [];
  const base = {
    home: '/Users/me', heyaHome: '/tmp/heya-doctor', uid: 501, user: 'me', execPath: '/usr/local/bin/node', now: () => 0, version: '0',
    config: () => undefined, agentKind: () => 'claude', engine: false,
  } as unknown as DoctorDeps;
  const run = (status: 'ready' | 'blocked') => checkAgentStart({ ...base,
    prepareStart: () => ({ cwd: '/tmp/heya-doctor/agent/doctor-start/run-x', settings: '/tmp/heya-doctor/agent/doctor-start/settings.json', cleanup: () => { cleaned.push(status); } }),
    hc: { sessionRunning: async () => true, startDoctor: async (_kind, options) => { started.push(`${options.cwd} ${options.settings}`);
      return status === 'ready' ? { status, screen: '', answered: ['trust'] } : { status, screen: 'Do you trust this folder?' }; } } });
  const ok = await run('ready');
  assert.equal(ok.status, 'ok');
  assert.deepEqual(ok.data?.answered, ['trust']);
  assert.equal(ok.data?.launchCwd, '/tmp/heya-doctor/agent/doctor-start');
  assert.match(String(ok.data?.launch), /'--settings' '\/tmp\/heya-doctor\/agent\/doctor-start\/settings\.json'/);
  const blocked = await run('blocked');
  assert.equal(blocked.status, 'fail');
  assert.match(blocked.detail, /确认框/);
  assert.deepEqual(started, Array(2).fill('/tmp/heya-doctor/agent/doctor-start/run-x /tmp/heya-doctor/agent/doctor-start/settings.json'));
  assert.deepEqual(cleaned, ['ready', 'blocked']);
  const failed = await checkAgentStart({ ...base, prepareStart: () => { throw new Error('EACCES'); },
    hc: { sessionRunning: async () => true, startDoctor: async (_kind, options) => { started.push(options.cwd); return { status: 'blocked', screen: '' }; } } });
  assert.equal(failed.data?.prepare, 'failed');
  assert.equal(started.at(-1), '/tmp/heya-doctor/agent/doctor-start');
});

test('real start: a blocked screen with no popup it knows is waited on, then stays blocked with no keys', async () => {
  const blank = fakeHc([''], true);
  const result = await blank.hc.startDoctor('claude', { name: 'heya-doctor-abcd1234', cwd: '/tmp', timeoutMs: 3000 });
  assert.equal(result.status, 'blocked');
  assert.deepEqual(blank.keys, []);
});

test('real start: a start that never reports a status is a timeout, not a dialog', async () => {
  let alive = false;
  const reply = (result: unknown) => ({ jsonrpc: '2.0', id: 1, result });
  const hc = new Hc({ socketPath: '/unused', shell: '/bin/zsh', pollMs: 1 }, async method => {
    if (method === 'terminal.run') { alive = true; return reply({}); }
    if (method === 'terminal.rm') { alive = false; return reply({}); }
    if (method === 'terminal.get') return alive ? reply({ name: 'heya-doctor-abcd1234', state: 'live', status: null })
      : { jsonrpc: '2.0', id: 1, error: { code: -32000, data: { kind: 'not_found' } } };
    if (method === 'terminal.read') return reply({ text: 'loading your shell…' });
    return reply({});
  });
  assert.equal((await hc.startDoctor('claude', { name: 'heya-doctor-abcd1234', cwd: '/tmp', timeoutMs: 300 })).status, 'timeout');
});

test('real start folder: a run folder left over an hour by a killed run is swept; a fresh one and other files stay', t => {
  const root = temp(t), now = Date.now();
  for (const name of ['run-AAAAAA', 'run-BBBBBB', 'settings.json', 'keep-me']) (name.startsWith('run-') ? mkdirSync : (p: string) => writeFileSync(p, ''))(join(root, name));
  const old = new Date(now - 2 * 3_600_000);
  utimesSync(join(root, 'run-AAAAAA'), old, old); utimesSync(join(root, 'keep-me'), old, old);
  sweepRuns(root, now);
  assert.deepEqual(['run-AAAAAA', 'run-BBBBBB', 'settings.json', 'keep-me'].map(n => existsSync(join(root, n))), [false, true, true, true]);
});
