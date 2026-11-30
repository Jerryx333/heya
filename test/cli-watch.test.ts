import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { readConfig } from '../src/config/index.ts';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkCliVersions, CLI_CHECK_MS, cliAlertMessage, cliWatcher, login, parseVersion, sendCliAlert, readCliVersions, type CliKind, type CliProbe, type CliWatchDeps } from '../src/agent/cli-watch.ts';
import { notifyCliProbe } from '../src/channels/app/notify.ts';
import { doctor, EMPTY_MANIFEST } from '../src/setup/index.ts';
import { waitFor } from './prelaunch-helpers.ts';

function fixture(t: { after(fn: () => void): void }) {
  const home = mkdtempSync(join(tmpdir(), 'heya-cli-watch-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const versions: Partial<Record<CliKind, string>> = { claude: '2.1.308', codex: '0.166.0' };
  const results: Partial<Record<CliKind, CliProbe>> = {};
  const probes: CliKind[] = [], alerts: [CliKind, string, string][] = [];
  const deps: CliWatchDeps = {
    home, now: () => 1_000, log: () => {},
    version: async kind => versions[kind],
    probe: async kind => { probes.push(kind); return results[kind] ?? 'ok'; },
    alert: (kind, from, to) => alerts.push([kind, from, to]),
  };
  return { home, versions, results, probes, alerts, deps };
}

test('cli watch: the first sighting and an unchanged version probe nothing; a new version probes once', async t => {
  const f = fixture(t);
  await checkCliVersions(f.deps);
  assert.deepEqual(f.probes, []);
  assert.deepEqual(readCliVersions(f.home), { claude: { version: '2.1.308', seenAt: 1_000 }, codex: { version: '0.166.0', seenAt: 1_000 } });
  await checkCliVersions(f.deps);
  assert.deepEqual(f.probes, []);
  f.versions.claude = '2.1.309';
  await checkCliVersions(f.deps);
  assert.deepEqual(f.probes, ['claude']);
  assert.deepEqual(f.alerts, []);
  assert.deepEqual(readCliVersions(f.home).claude, { version: '2.1.309', seenAt: 1_000, probe: 'ok', probedAt: 1_000, from: '2.1.308' });
  // Probed once per version, not on every check.
  await checkCliVersions(f.deps);
  assert.deepEqual(f.probes, ['claude']);
  // A CLI that is gone keeps its record.
  delete f.versions.codex;
  await checkCliVersions(f.deps);
  assert.equal(readCliVersions(f.home).codex?.version, '0.166.0');
});

test('cli watch: a failed probe alerts, and the alert is a Bark through NotifyHub', async t => {
  const f = fixture(t);
  await checkCliVersions(f.deps);
  f.versions.codex = '0.167.0';
  f.results.codex = 'failed';
  await checkCliVersions(f.deps);
  assert.deepEqual(f.alerts, [['codex', '0.166.0', '0.167.0']]);
  assert.equal(readCliVersions(f.home).codex?.probe, 'failed');

  const posts: Record<string, unknown>[] = [];
  const server = createServer((request, response) => {
    let body = '';
    request.on('data', chunk => { body += chunk; });
    request.on('end', () => { posts.push(JSON.parse(body)); response.writeHead(202).end(); });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const port = (server.address() as { port: number }).port;
  const lines: string[] = [];
  notifyCliProbe({ url: `http://127.0.0.1:${port}/v1/events`, recipients: ['owner'], source: 'heya' }, { kind: 'codex', from: '0.166.0', to: '0.167.0', now: 0 }, line => lines.push(line));
  await waitFor(() => posts.length === 1, 5000);
  const post = posts[0] as { channels: string[]; event_key: string; message: { headline: string; summary: string } };
  assert.deepEqual(post.channels, ['bark']);
  assert.equal(post.event_key, 'heya:cli-probe:codex:0.167.0');
  assert.equal(post.message.headline, 'Codex 升级后试跑没通过');
  assert.match(post.message.summary, /从 0\.166\.0 升到 0\.167\.0/);
  assert.deepEqual(lines, []);
});

test('cli watch: the daemon checks a minute after start, then every six hours, never two at once', async t => {
  const f = fixture(t);
  let checks = 0, release: () => void = () => {};
  const watcher = cliWatcher({ ...f.deps, version: async () => { checks++; await new Promise<void>(resolve => { release = resolve; }); return undefined; } }, 0);
  watcher.tick(59_000);
  assert.equal(checks, 0);
  watcher.tick(60_000);
  await waitFor(() => checks === 1);
  // Due again, but the first check has not finished: skipped.
  watcher.tick(60_000 + CLI_CHECK_MS);
  assert.equal(checks, 1);
  release();
  await new Promise(resolve => setTimeout(resolve, 20));
  watcher.tick(60_000 + CLI_CHECK_MS);
  await waitFor(() => checks === 2);
  release();
});

test('cli watch: versions as the CLIs print them', () => {
  assert.equal(parseVersion('2.1.308 (Claude Code)\n'), '2.1.308');
  assert.equal(parseVersion('codex-cli 0.166.0\n'), '0.166.0');
  assert.equal(parseVersion('command not found'), undefined);
});

test('cli watch: parses bundled Node, Codex and Claude version output', () => {
  assert.equal(parseVersion('v26.12.1'), '26.12.1');
  assert.equal(parseVersion('codex-cli 0.172.0'), '0.172.0');
  assert.equal(parseVersion('2.1.331 (Claude Code)'), '2.1.331');
});

test('cli watch: heya doctor shows the versions and a failed probe', t => {
  const f = fixture(t);
  const heyaHome = join(f.home, '.heya');
  mkdirSync(heyaHome);
  writeFileSync(join(heyaHome, 'cli-versions.json'), JSON.stringify({ claude: { version: '2.1.309', seenAt: 1, probe: 'failed', probedAt: 1, from: '2.1.308' },
    codex: { version: '0.166.0', seenAt: 1 } }));
  const checks = doctor({ home: f.home, heyaHome, manifest: EMPTY_MANIFEST, run: () => ({ status: 1, stdout: '' }), uid: 501, user: 'me', nodeVersion: '26.0.0', env: {} });
  const claude = checks.find(check => check.name.startsWith('Claude Code'))!;
  assert.equal(claude.name, 'Claude Code 2.1.309（从 2.1.308 升级后试跑没通过）');
  assert.equal(claude.ok, false);
  assert.match(claude.fix!, /replay\.test\.ts/);
  assert.deepEqual(checks.find(check => check.name.startsWith('Codex')), { name: 'Codex 0.166.0', ok: true });
});

test('cli watch: with agent.cliAlert the Bark is one manual NotifyHub message to the configured recipients', async t => {
  const f = fixture(t);
  // A stand-in for notify-admin message-send: writes down the argument it got.
  const script = join(f.home, 'send');
  writeFileSync(script, `#!/bin/sh\nprintf '%s' "$3" > "${join(f.home, 'sent.json')}"\n`);
  chmodSync(script, 0o755);
  const lines: string[] = [];
  sendCliAlert([script, '--actor', 'message-send'], cliAlertMessage('claude', '2.1.308', '2.1.309', ['person:owner']), line => lines.push(line));
  await waitFor(() => lines.length === 1, 5000);
  assert.deepEqual(lines, ['cli watch: alert sent']);
  const sent = JSON.parse(readFileSync(join(f.home, 'sent.json'), 'utf8'));
  assert.deepEqual(sent, { title: 'Claude Code 升级后试跑没通过', body: sent.body, target_type: 'recipients', recipient_keys: ['person:owner'], channels: ['bark'] });
  assert.match(sent.body, /从 2\.1\.308 升到 2\.1\.309/);
  // A failing command is logged, nothing more.
  sendCliAlert([join(f.home, 'missing')], '{}', line => lines.push(line));
  await waitFor(() => lines.length === 2, 5000);
  assert.equal(lines[1], 'cli watch: alert not sent (or its result is unknown)');
});

test('cli watch: agent.cliAlert needs an absolute command and recipient keys', t => {
  const home = mkdtempSync(join(tmpdir(), 'heya-cli-alert-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const write = (cliAlert: unknown) => writeFileSync(join(home, 'config.json'), JSON.stringify({
    discord: { transport: 'file', ownerUserId: '1', inbox: join(home, 'in'), outbox: join(home, 'out') },
    model: { provider: 'faux', responses: ['x'] }, agent: { kind: 'claude', runtime: 'hc', cliAlert } }));
  write({ command: ['/usr/local/bin/notify-admin', '--actor', 'heya', 'message-send'], recipients: ['person:owner'] });
  assert.deepEqual(readConfig(home).agent?.cliAlert, { command: ['/usr/local/bin/notify-admin', '--actor', 'heya', 'message-send'], recipients: ['person:owner'] });
  for (const bad of [{ command: ['notify-admin'], recipients: ['person:owner'] }, { command: ['/bin/x'], recipients: [] }, { command: ['/bin/x'], recipients: ['a b'] }, { command: ['/bin/x'], recipients: ['a'], extra: 1 }]) {
    write(bad);
    assert.throws(() => readConfig(home), /agent\.cliAlert/);
  }
  assert.ok(!existsSync(join(home, 'sent.json')));
});

// the program is quoted into the -c line, so a startup file that clears the
// positional parameters (`set --`) leaves it running instead of exec'ing nothing.
test('cli watch: login runs the CLI when a zsh startup file clears the positional parameters', async t => {
  const home = mkdtempSync(join(tmpdir(), 'heya-cli-watch-zdot-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  writeFileSync(join(home, '.zshrc'), 'set --\n');
  const previous = process.env.SHELL;
  process.env.SHELL = '/bin/zsh';
  t.after(() => { if (previous === undefined) delete process.env.SHELL; else process.env.SHELL = previous; });
  const result = await login('/bin/echo', ['HELLO'], home, 10_000, { ZDOTDIR: home, TERM: 'dumb' });
  assert.equal(result.code, 0);
  assert.equal(result.stdout.trim(), 'HELLO');
});
