import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, existsSync, mkdirSync, writeFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { configuredAiwSeats, runComputer, readRegistry, type RemoteExec } from '../src/seats/remote.ts';

// As the owner's config sets it for heya-aiw (bin/heya-aiw).
const SEATS = 'codex:1200:rw,codex-sol:900,workbuddy:600';

function sandbox(): string { return mkdtempSync(join(tmpdir(), 'heya-remote-')); }

// Records every ssh invocation and returns a scripted result.
function fakeExec(result: { code?: number; stdout?: string; stderr?: string } = {}): { exec: RemoteExec; calls: string[][] } {
  const calls: string[][] = [];
  const exec: RemoteExec = async (file, args) => { calls.push([file, ...args]); return { code: result.code ?? 0, stdout: result.stdout ?? '', stderr: result.stderr ?? '' }; };
  return { exec, calls };
}

test('add writes a 0600 registry and list reads it back', async () => {
  const home = sandbox();
  try {
    await runComputer(['computer', 'add', 'mac-b', 'mac-b'], { home });
    assert.deepEqual(readRegistry(home).computers, [{ name: 'mac-b', host: 'mac-b', root: '~/code' }]);
    assert.equal(statSync(join(home, 'computers.json')).mode & 0o777, 0o600);
    await runComputer(['computer', 'add', 'box', 'box.ts.net', '--root', '~/work'], { home });
    assert.deepEqual(readRegistry(home).computers.map(c => c.name), ['box', 'mac-b']);
    assert.equal(readRegistry(home).computers[0].root, '~/work');
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('rm removes and errors on an unknown name', async () => {
  const home = sandbox();
  try {
    await runComputer(['computer', 'add', 'mac-b', 'mac-b'], { home });
    assert.match(await runComputer(['computer', 'rm', 'mac-b'], { home }), /已移除/);
    assert.equal(readRegistry(home).computers.length, 0);
    await assert.rejects(runComputer(['computer', 'rm', 'ghost'], { home }), /没有这台机器/);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('list reports reachability from the ssh exit code', async () => {
  const home = sandbox();
  try {
    await runComputer(['computer', 'add', 'mac-b', 'mac-b'], { home });
    assert.match(await runComputer(['computer', 'list'], { home, exec: fakeExec({ stdout: 'ok\n' }).exec }), /可达/);
    assert.match(await runComputer(['computer', 'list'], { home, exec: fakeExec({ code: 255, stderr: 'timeout' }).exec }), /不可达/);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('projects trims trailing slashes and drops blanks', async () => {
  const home = sandbox();
  try {
    await runComputer(['computer', 'add', 'mac-b', 'mac-b'], { home });
    const out = await runComputer(['computer', 'projects', 'mac-b'], { home, exec: fakeExec({ stdout: 'ai/heya/\nsean529-skills/\n\n' }).exec });
    assert.equal(out, '- ai/heya\n- sean529-skills');
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('dispatch dry-run builds a prompt-injection-proof remote command', async () => {
  const home = sandbox();
  try {
    await runComputer(['computer', 'add', 'jm', 'jm'], { home });
    const { exec, calls } = fakeExec();
    // The prompt is read from a file (what heya's dispatch scan reads too), not inline.
    const injection = join(home, 'injection.txt');
    writeFileSync(injection, "x'; $(touch /tmp/pwn)");
    const hi = join(home, 'hi.txt');
    writeFileSync(hi, 'hi');
    // The real-run path must send exactly one ssh call; dry-run must send none.
    const dry = await runComputer(['computer', 'dispatch', 'jm', 'workbuddy', 'ai/heya', injection, '--dry-run'], { home, exec, aiwSeats: SEATS });
    assert.equal(calls.length, 0, 'dry-run must not run ssh');
    assert.match(dry, /将在 jm/);
    // The whole remote command is a single-quoted argument after the host; the inner
    // prompt stays data, never its own shell words.
    assert.match(dry, /jm 'zsh -lc /);
    assert.doesNotMatch(dry, /jm zsh -lc exec/);

    await runComputer(['computer', 'dispatch', 'jm', 'workbuddy', 'ai/heya', hi], { home, exec, aiwSeats: SEATS });
    assert.equal(calls.length, 1);
    const [file, ...rest] = calls[0];
    assert.equal(file, '/usr/bin/ssh');
    assert.equal(rest.at(-2), 'jm');
    // The remote command passes ~/code so the remote shell expands its own home, and
    // reaches heya-aiw, not a raw aiw call.
    assert.match(rest.at(-1)!, /heya-aiw/);
    assert.match(rest.at(-1)!, /\$HOME\/code\/ai\/heya/);
    // The agent must run on the target Mac, not be forwarded elsewhere.
    assert.match(rest.at(-1)!, /AIW_NO_FORWARD=1/);
    assert.match(rest.at(-1)!, /--capabilities.*named-receiver-v1.*exit 64/);
    // The remote heya-aiw gets the same seat list as this Mac's config.
    assert.ok(rest.at(-1)!.includes(`HEYA_AIW_SEATS=${SEATS} `));
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('dispatch finds heya-aiw beside the installed daemon CLI or on the login PATH', { skip: process.platform !== 'darwin' }, async () => {
  const home = sandbox();
  try {
    await runComputer(['computer', 'add', 'mac-b', 'mac-b'], { home });
    const prompt = join(home, 'prompt.txt');
    writeFileSync(prompt, "literal '$(false)'");
    const { exec, calls } = fakeExec();
    await runComputer(['computer', 'dispatch', 'mac-b', 'workbuddy', 'demo', prompt], { home, exec, aiwSeats: SEATS });
    const launchAgents = join(home, 'Library', 'LaunchAgents');
    mkdirSync(launchAgents, { recursive: true });
    const checkout = join(home, 'installed engine');
    const script = `#!/bin/sh
if [ "$1" = --capabilities ]; then
  echo named-receiver-v1
  exit 0
else
  printf '%s\\n' "$AIW_NO_FORWARD" "$HEYA_AIW_SEATS" "$@"
fi
`;
    const pathBin = join(home, 'bin');
    mkdirSync(pathBin);
    writeFileSync(join(pathBin, 'heya-aiw'), script + 'echo path\n', { mode: 0o700 });
    // Execute the generated SSH payload with an isolated home, without loading user startup files.
    const run = () => execFileSync('/bin/zsh', ['-f', '-c', `zsh() { /bin/zsh -f -c "$2"; }; ${calls[0]!.at(-1)}`],
      { env: { HOME: home, PATH: `${pathBin}:/usr/bin:/bin` }, encoding: 'utf8' }).trimEnd().split('\n');
    const expected = ['1', SEATS, 'workbuddy', join(home, 'code', 'demo'), "literal '$(false)'"];
    assert.deepEqual(run(), [...expected, 'path']);
    mkdirSync(join(checkout, 'bin'), { recursive: true });
    writeFileSync(join(checkout, 'bin', 'heya-aiw'), script, { mode: 0o700 });
    writeFileSync(join(launchAgents, 'ai.heya.peer-daemon.plist'),
      `<?xml version="1.0"?><plist version="1.0"><dict><key>ProgramArguments</key><array>
      <string>/bin/zsh</string><string>-c</string><string>exec "$@"</string><string>heya</string>
      <string>/usr/bin/node</string><string>${checkout}/src/cli.ts</string></array></dict></plist>`);
    assert.deepEqual(run(), expected);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('dispatch rejects unknown seats and path traversal before any ssh', async () => {
  const home = sandbox();
  try {
    await runComputer(['computer', 'add', 'jm', 'jm'], { home });
    const { exec, calls } = fakeExec();
    const p = join(home, 'p.txt');
    writeFileSync(p, 'hi');
    // Seat and project are validated before the prompt file is even read.
    await assert.rejects(runComputer(['computer', 'dispatch', 'jm', 'badseat', 'ai/heya', p, '--dry-run'], { home, exec, aiwSeats: SEATS }), /未知座位/);
    await assert.rejects(runComputer(['computer', 'dispatch', 'jm', 'workbuddy', '../etc', p, '--dry-run'], { home, exec, aiwSeats: SEATS }), /项目名不合法/);
    await assert.rejects(runComputer(['computer', 'dispatch', 'jm', 'workbuddy', 'a/../b', p, '--dry-run'], { home, exec, aiwSeats: SEATS }), /项目名不合法/);
    await assert.rejects(runComputer(['computer', 'dispatch', 'ghost', 'workbuddy', 'ai/heya', p, '--dry-run'], { home, exec, aiwSeats: SEATS }), /没有这台机器/);
    // An unreadable prompt file is refused, not sent.
    await assert.rejects(runComputer(['computer', 'dispatch', 'jm', 'workbuddy', 'ai/heya', join(home, 'none.txt'), '--dry-run'], { home, exec, aiwSeats: SEATS }), /读不了说明文件/);
    // No list in the config (or a malformed one): nothing is dispatched.
    for (const aiwSeats of [undefined, '', 'workbuddy', 'workbuddy:600;x'])
      await assert.rejects(runComputer(['computer', 'dispatch', 'jm', 'workbuddy', 'ai/heya', p, '--dry-run'], { home, exec, ...(aiwSeats === undefined ? {} : { aiwSeats }) }), /座位名单/);
    assert.equal(calls.length, 0);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('the owner dispatch switch (aiw off) stops a cross-machine dispatch, even --dry-run', async () => {
  const home = sandbox();
  try {
    await runComputer(['computer', 'add', 'jm', 'jm'], { home });
    const p = join(home, 'p.txt');
    writeFileSync(p, 'hi');
    const { exec, calls } = fakeExec();
    // Off: refused before any ssh, before even a dry-run preview.
    await assert.rejects(runComputer(['computer', 'dispatch', 'jm', 'workbuddy', 'ai/heya', p, '--dry-run'], { home, exec, aiwSeats: SEATS, dispatchOff: () => true }), /关着派单/);
    await assert.rejects(runComputer(['computer', 'dispatch', 'jm', 'workbuddy', 'ai/heya', p], { home, exec, aiwSeats: SEATS, dispatchOff: () => true }), /关着派单/);
    assert.equal(calls.length, 0);
    // On: a dry-run goes through again.
    const dry = await runComputer(['computer', 'dispatch', 'jm', 'workbuddy', 'ai/heya', p, '--dry-run'], { home, exec, aiwSeats: SEATS, dispatchOff: () => false });
    assert.match(dry, /将在 jm/);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('configuredAiwSeats reads the HEYA_AIW_SEATS of a heya-aiw tool in the config', () => {
  const tool = (argv: string[]) => ({ argv });
  assert.equal(configuredAiwSeats({ clock: tool(['/bin/date']), aiw: tool(['/usr/bin/env', `HEYA_AIW_SEATS=${SEATS}`, '/x/bin/heya-aiw', '{seat}']) }), SEATS);
  assert.equal(configuredAiwSeats({ aiw: tool(['/x/bin/heya-aiw', '{seat}']) }), undefined);
  assert.equal(configuredAiwSeats({ other: tool(['/usr/bin/env', `HEYA_AIW_SEATS=${SEATS}`, '/x/other']) }), undefined);
  assert.equal(configuredAiwSeats({ aiw: tool(['/usr/bin/env', 'HEYA_AIW_SEATS=bad seat', '/x/bin/heya-aiw']) }), undefined);
  assert.equal(configuredAiwSeats(undefined), undefined);
});

test('a corrupt registry file reads as empty, not a crash', () => {
  const home = sandbox();
  try {
    const path = join(home, 'computers.json');
    writeFileSync(path, '{ not json');
    assert.deepEqual(readRegistry(home).computers, []);
    assert.ok(existsSync(path));
  } finally { rmSync(home, { recursive: true, force: true }); }
});
