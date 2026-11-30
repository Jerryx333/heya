import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { EARLY_INPUT, pairDevice, PAIRING_TTL_MS, PHONE_SIGNS_IN } from '../src/app/cli.ts';
import { resolveAppAccess } from '../src/config/key.ts';
import { redact, streamingRedactor } from '../src/security/redact.ts';
import { appCodeHash, Store } from '../src/store/index.ts';

const CLI = fileURLToPath(new URL('../src/cli.ts', import.meta.url));
const PUBLIC_KEY = 'BFAKE-app-cli-public-key-SECRET-6d1e', FINGERPRINT = '3F2A-9C10-77B4-0E21-A5D3';

// app: null leaves the app section out.
function home(t: TestContext, app: Record<string, unknown> | null = { port: 8790 }, extra: Record<string, unknown> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'heya-app-cli-'));
  writeFileSync(join(dir, 'config.json'), JSON.stringify({ model: { provider: 'faux', responses: ['ok'] }, agent: { kind: 'claude', runtime: 'hc' },
    discord: { transport: 'file', ownerUserId: '111', inbox: join(dir, 'in'), outbox: join(dir, 'out') }, ...(app ? { app } : {}), ...extra }));
  const store = new Store(join(dir, 'heya.db'));
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }); });
  return { dir, store };
}

async function until<T>(check: () => T | undefined, what: string, ms = 10_000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = check();
    if (value !== undefined) return value;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await delay(20);
  }
}

function run(t: TestContext, dir: string, ...args: string[]) {
  const child: ChildProcessWithoutNullStreams = spawn(process.execPath, [CLI, 'app', ...args], { env: { ...process.env, HEYA_HOME: dir } });
  // A stuck child must not outlive its test.
  t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); });
  const output = { stdout: '', stderr: '' };
  child.stdout.on('data', chunk => { output.stdout += chunk; });
  child.stderr.on('data', chunk => { output.stderr += chunk; });
  const exited = new Promise<number | null>(resolve => child.on('close', code => resolve(code)));
  const pairing = async () => {
    const match = await until(() => /heyaapp:1:([A-Za-z0-9_-]+)\n/.exec(output.stdout) ?? undefined, 'the pairing string');
    return JSON.parse(Buffer.from(match[1], 'base64url').toString('utf8')) as { url: string; code: string; exp: number; access?: { id: string; secret: string } };
  };
  const asked = () => until(() => /和手机上显示的一致吗？输入 y 确认：/.test(output.stdout) || undefined, 'the question');
  return { child, output, exited, pairing, asked };
}
const done = async (t: TestContext, dir: string, ...args: string[]) => {
  const cli = run(t, dir, ...args);
  cli.child.stdin.end();
  return { code: await cli.exited, ...cli.output };
};
const claim = (store: Store, code: string, id = 'dev-1', name = 'Alice 的 iPhone') =>
  store.claimAppPairing(appCodeHash(code), { id, name, publicKey: PUBLIC_KEY, fingerprint: FINGERPRINT });
const clean = (cli: { output: { stdout: string; stderr: string } }, code: string) => {
  assert.equal(cli.output.stderr, '');
  for (const text of [cli.output.stdout, cli.output.stderr]) {
    assert.ok(!text.includes(PUBLIC_KEY), 'the public key is never printed');
    assert.ok(!text.includes(code), 'the code appears only inside the pairing string');
  }
};

test('heya app pair: the owner confirms with y; input typed before the question is ignored', { timeout: 60_000 }, async t => {
  const { dir, store } = home(t);
  const before = Date.now();
  const cli = run(t, dir, 'pair', '--local');
  const payload = await cli.pairing();
  assert.ok(!("access" in payload));
  const { url, code, exp } = payload;
  assert.equal(url, 'http://127.0.0.1:8790');
  assert.match(code, /^[A-Za-z0-9_-]{32}$/, '24 random bytes, base64url');
  assert.ok(exp >= before + PAIRING_TTL_MS && exp <= Date.now() + PAIRING_TTL_MS);
  await until(() => /把这串粘贴到 Mac App，5 分钟内有效/.test(cli.output.stdout) || undefined, 'the hint');
  // Only the hash is stored.
  assert.equal(store.db.prepare('SELECT codeHash FROM app_pairings').get()!.codeHash, appCodeHash(code));
  assert.ok(!JSON.stringify(store.db.prepare('SELECT * FROM app_pairings').all()).includes(code));
  cli.child.stdin.write('y\n');
  // The heya app pair process read the early y and dropped it.
  await until(() => cli.output.stdout.includes(`${EARLY_INPUT}\n`) || undefined, 'the early-input notice');
  assert.ok(claim(store, code));
  await cli.asked();
  assert.match(cli.output.stdout, new RegExp(`设备「Alice 的 iPhone」请求配对，指纹 ${FINGERPRINT}`));
  assert.equal(store.appDevice('dev-1')!.status, 'pending', 'the early y did not confirm');
  cli.child.stdin.write('y\n');
  assert.equal(await cli.exited, 0);
  assert.equal(store.appDevice('dev-1')!.status, 'active');
  assert.match(cli.output.stdout, /已配对/);
  // Only the early line got the notice.
  assert.equal(cli.output.stdout.split(EARLY_INPUT).length, 2);
  clean(cli, code);
});

test('heya app pair: any other answer revokes the device', { timeout: 60_000 }, async t => {
  const { dir, store } = home(t);
  const cli = run(t, dir, 'pair', '--local');
  const { code } = await cli.pairing();
  claim(store, code);
  await cli.asked();
  cli.child.stdin.write('yes\n');
  assert.equal(await cli.exited, 1);
  assert.equal(store.appDevice('dev-1')!.status, 'revoked');
  assert.match(cli.output.stdout, /没有确认，设备「Alice 的 iPhone」不能用/);
  clean(cli, code);
});

test('heya app pair: a code nobody claimed in time expires', { timeout: 60_000 }, async t => {
  const { dir, store } = home(t);
  const cli = run(t, dir, 'pair', '--local');
  const { code } = await cli.pairing();
  // Five minutes pass: the pairing row says so.
  store.db.prepare('UPDATE app_pairings SET expiresAt=?').run(Date.now() - 1);
  assert.equal(await cli.exited, 1);
  assert.match(cli.output.stdout, /配对码已过期/);
  assert.equal(claim(store, code), undefined);
  assert.deepEqual(store.appDevices(), []);
  clean(cli, code);
});

test('heya app pair: Ctrl-C revokes a device waiting for confirmation, or ends an unused code', { timeout: 60_000 }, async t => {
  const { dir, store } = home(t);
  const asking = run(t, dir, 'pair', '--local');
  const first = await asking.pairing();
  claim(store, first.code);
  await asking.asked();
  asking.child.kill('SIGINT');
  assert.equal(await asking.exited, 130);
  assert.equal(store.appDevice('dev-1')!.status, 'revoked');
  assert.match(asking.output.stdout, /已取消配对/);
  clean(asking, first.code);
  const waiting = run(t, dir, 'pair', '--local');
  const second = await waiting.pairing();
  waiting.child.kill('SIGINT');
  assert.equal(await waiting.exited, 130);
  assert.equal(claim(store, second.code, 'dev-2'), undefined, 'the code stopped working');
  clean(waiting, second.code);
});

test('heya app pair without --local: iPhone signs in to the Heya account, no code is made', { timeout: 60_000 }, async t => {
  const { dir, store } = home(t);
  const result = await done(t, dir, 'pair');
  assert.equal(result.code, 1);
  assert.equal(result.stderr, `${PHONE_SIGNS_IN}\n`);
  assert.equal(result.stdout, '');
  assert.equal(store.db.prepare('SELECT count(*) AS n FROM app_pairings').get()!.n, 0);
});

test('heya app pair: needs the app section, and the app section needs agent mode', { timeout: 60_000 }, async t => {
  const without = home(t, null);
  const result = await done(t, without.dir, 'pair', '--local');
  assert.equal(result.code, 1);
  assert.match(result.stderr, /先在配置里加 app 段/);
  assert.equal(without.store.db.prepare('SELECT count(*) AS n FROM app_pairings').get()!.n, 0);
  const lightweight = home(t, { port: 8790 }, { agent: undefined });
  const refused = await done(t, lightweight.dir, 'pair', '--local');
  assert.equal(refused.code, 1);
  assert.match(refused.stderr, /Invalid config: app requires agent mode/);
});

test('heya app devices lists every device; revoke finds one by ID or by a unique live name', { timeout: 60_000 }, async t => {
  const { dir, store } = home(t, { port: 8790 }, { timezone: 'Asia/Tokyo' });
  assert.deepEqual(await done(t, dir, 'devices'), { code: 0, stdout: '还没有配对过设备。\n', stderr: '' });
  const at = Date.UTC(2026, 9, 23, 0, 30);
  const add = (id: string, name: string, offset: number) => {
    store.createAppPairing(appCodeHash(`code-${id}`), at + 600_000, at);
    store.claimAppPairing(appCodeHash(`code-${id}`), { id, name, publicKey: `${PUBLIC_KEY}-${id}`, fingerprint: `FP-${id}` }, at + offset);
  };
  add('dev-a', 'Alice 的 iPhone', 0); add('dev-b', 'iPad', 60_000); add('dev-c', 'iPad', 120_000); add('dev-d', 'Old', 180_000);
  store.setAppDeviceStatus('dev-a', 'active');
  store.setAppDeviceStatus('dev-c', 'active');
  store.setAppDeviceStatus('dev-d', 'revoked');
  store.touchAppDevice('dev-a', Date.UTC(2026, 9, 24, 13, 5));
  const listed = await done(t, dir, 'devices');
  assert.equal(listed.code, 0);
  assert.deepEqual(listed.stdout.trimEnd().split('\n'), [
    'dev-a  「Alice 的 iPhone」  指纹 FP-dev-a  可用  配对于 2026-10-23 09:30  最近使用 2026-10-24 22:05',
    'dev-b  「iPad」  指纹 FP-dev-b  待确认  配对于 2026-10-23 09:31  最近使用 —',
    'dev-c  「iPad」  指纹 FP-dev-c  可用  配对于 2026-10-23 09:32  最近使用 —',
    'dev-d  「Old」  指纹 FP-dev-d  已吊销  配对于 2026-10-23 09:33  最近使用 —',
  ]);
  const twins = await done(t, dir, 'revoke', 'iPad');
  assert.equal(twins.code, 1);
  assert.match(twins.stderr, /有 2 台设备都叫「iPad」，请用 ID 指定：dev-b、dev-c/);
  assert.deepEqual(store.appDevices().map(item => item.status), ['active', 'pending', 'active', 'revoked']);
  const byId = await done(t, dir, 'revoke', 'dev-c');
  assert.equal(byId.code, 0);
  assert.match(byId.stdout, /已吊销设备「iPad」（dev-c）/);
  // The only live iPad left.
  assert.equal((await done(t, dir, 'revoke', 'iPad')).code, 0);
  assert.equal(store.appDevice('dev-b')!.status, 'revoked');
  assert.ok(store.appDevice('dev-b')!.revokedAt! > 0);
  const gone = await done(t, dir, 'revoke', 'Old');
  assert.equal(gone.code, 1);
  assert.match(gone.stderr, /没有这台设备/);
  const again = await done(t, dir, 'revoke', 'dev-d');
  assert.equal(again.code, 0);
  assert.match(again.stdout, /已经吊销过了/);
  assert.equal(store.appDevice('dev-a')!.status, 'active');
  for (const args of [['revoke'], ['pair', 'now'], ['pair', '--local', 'now'], ['pair', '--local', '--local'], ['pair', '--text', '--text'], ['devices', 'all'], ['list']]) {
    const usage = await done(t, dir, ...args);
    assert.equal(usage.code, 1);
    assert.match(usage.stderr, /app: 用法 heya app pair --local \| heya app devices \| heya app revoke <设备 ID 或名字>；/);
  }
  const outputs = [listed, twins, byId, gone, again].map(result => result.stdout + result.stderr).join('');
  assert.ok(!outputs.includes(PUBLIC_KEY));
});

// In-process pairing; the signal ends a pairing a failed test left waiting.
function streams(t: TestContext) {
  const input = new PassThrough(), output = new PassThrough(), controller = new AbortController();
  t.after(() => controller.abort());
  let text = '';
  output.on('data', chunk => { text += chunk; });
  return { input, output, signal: controller.signal, text: () => text };
}
async function claimed(store: Store, io: ReturnType<typeof streams>) {
  const match = await until(() => /heyaapp:1:([A-Za-z0-9_-]+)\n/.exec(io.text()) ?? undefined, 'the pairing string');
  const { code } = JSON.parse(Buffer.from(match[1], 'base64url').toString('utf8')) as { code: string };
  return claim(store, code)!;
}

test('pairDevice: no answer within the time limit revokes the device', { timeout: 60_000 }, async t => {
  const { store } = home(t);
  const io = streams(t);
  const result = pairDevice(store, { url: 'http://127.0.0.1:8790', input: io.input, output: io.output, signal: io.signal, pollMs: 10, confirmMs: 200 });
  await claimed(store, io);
  assert.equal(await result, 1);
  assert.equal(store.appDevice('dev-1')!.status, 'revoked');
  assert.match(io.text(), /确认超时，设备「Alice 的 iPhone」不能用/);
});

test('pairDevice: input that ends before the question does not confirm', { timeout: 60_000 }, async t => {
  const { store } = home(t);
  const io = streams(t);
  const result = pairDevice(store, { url: 'http://127.0.0.1:8790', input: io.input, output: io.output, signal: io.signal, pollMs: 10 });
  io.input.end('y\nyes\n');
  await until(() => io.text().split(`${EARLY_INPUT}\n`).length === 3 || undefined, 'a notice for each early line');
  await claimed(store, io);
  assert.equal(await result, 1);
  assert.equal(store.appDevice('dev-1')!.status, 'revoked');
});

test('pairDevice: names cannot rewrite the terminal around the fingerprint', { timeout: 60_000 }, async t => {
  const { store } = home(t);
  const io = streams(t);
  const result = pairDevice(store, { url: 'http://127.0.0.1:8790', input: io.input, output: io.output, signal: io.signal, pollMs: 10 });
  const match = await until(() => /heyaapp:1:([A-Za-z0-9_-]+)\n/.exec(io.text()) ?? undefined, 'the pairing string');
  const { code } = JSON.parse(Buffer.from(match[1], 'base64url').toString('utf8')) as { code: string };
  claim(store, code, 'dev-x', 'Evil\r\x1b[2K‮指纹 0000\n');
  await until(() => /输入 y 确认：/.test(io.text()) || undefined, 'the question');
  io.input.write('y\n');
  assert.equal(await result, 0);
  assert.match(io.text(), /设备「Evil\?\?\[2K\?指纹 0000\?」请求配对，指纹 3F2A-9C10-77B4-0E21-A5D3\n/);
  assert.ok(!/[\x00-\x08\x0b-\x1f‮]/.test(io.text()));
});

function accessCommands(dir: string) {
  const id = 'fake-access-id-4f91', secret = 'fake-access-secret-9ba2';
  const script = join(dir, 'token.cjs');
  writeFileSync(script, 'process.stdout.write(process.argv[2] + "\\n");');
  return { id, secret, config: { clientIdCommand: [process.execPath, script, id], clientSecretCommand: [process.execPath, script, secret] } };
}

function homeConfig(dir: string, access: Record<string, unknown>, publicUrl?: string) {
  writeFileSync(join(dir, 'config.json'), JSON.stringify({ model: { provider: 'faux', responses: ['ok'] }, agent: { kind: 'claude', runtime: 'hc' },
    discord: { transport: 'file', ownerUserId: '111', inbox: join(dir, 'in'), outbox: join(dir, 'out') }, app: { port: 8790, access, publicUrl } }));
}

for (const flags of [['--local']]) {
  test(`heya app pair ${flags.join(' ')}: pairs locally without resolving Access or displaying a QR code`, { timeout: 60_000 }, async t => {
    const { dir, store } = home(t);
    const access = accessCommands(dir);
    const marker = join(dir, 'access-command-ran');
    writeFileSync(join(dir, 'token.cjs'), `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'ran'); process.stdout.write(process.argv[2] + "\\n");`);
    homeConfig(dir, access.config, 'https://heya.example.test/base');
    const before = Date.now();
    const cli = run(t, dir, 'pair', ...flags);
    const payload = await cli.pairing();
    assert.equal(payload.url, 'http://127.0.0.1:8790');
    assert.ok(!('access' in payload));
    assert.match(payload.code, /^[A-Za-z0-9_-]{32}$/);
    assert.ok(payload.exp >= before + PAIRING_TTL_MS && payload.exp <= Date.now() + PAIRING_TTL_MS);
    assert.equal(store.db.prepare('SELECT codeHash FROM app_pairings').get()!.codeHash, appCodeHash(payload.code));
    assert.ok(!JSON.stringify(store.db.prepare('SELECT * FROM app_pairings').all()).includes(payload.code));
    assert.ok(claim(store, payload.code));
    await cli.asked();
    assert.match(cli.output.stdout, new RegExp(`设备「Alice 的 iPhone」请求配对，指纹 ${FINGERPRINT}`));
    assert.equal(store.appDevice('dev-1')!.status, 'pending');
    cli.child.stdin.write('y\n');
    assert.equal(await cli.exited, 0);
    assert.equal(store.appDevice('dev-1')!.status, 'active');
    assert.match(cli.output.stdout, /已配对/);
    assert.match(cli.output.stdout, /把这串粘贴到 Mac App，5 分钟内有效，只能用一次，不要发给别人。/);
    assert.doesNotMatch(cli.output.stdout, /入口令牌|[▀▄█]/u);
    assert.equal(cli.output.stdout.match(/heyaapp:1:/g)?.length, 1);
    assert.equal(existsSync(marker), false, 'neither Access command ran');
    for (const value of [access.id, access.secret]) assert.ok(!(cli.output.stdout + cli.output.stderr).includes(value));
    clean(cli, payload.code);
  });
}

for (const scenario of [
  { flags: ['--local', '--confirm-fingerprint', FINGERPRINT], closeInput: false, matches: true },
  { flags: ['--confirm-fingerprint', FINGERPRINT, '--local'], closeInput: true, matches: true },
  { flags: ['--local', '--confirm-fingerprint', '0000-0000-0000-0000-0000'], closeInput: false, matches: false },
]) {
  test(`heya app pair ${scenario.flags.join(' ')}: automatic confirmation with stdin ${scenario.closeInput ? 'closed' : 'open'}`, { timeout: 60_000 }, async t => {
    const { dir, store } = home(t);
    const cli = run(t, dir, 'pair', ...scenario.flags);
    if (scenario.closeInput) cli.child.stdin.end();
    const payload = await cli.pairing();
    assert.equal(payload.url, 'http://127.0.0.1:8790');
    assert.ok(!('access' in payload));
    assert.ok(claim(store, payload.code));
    assert.equal(await cli.exited, scenario.matches ? 0 : 1);
    assert.equal(store.appDevice('dev-1')!.status, scenario.matches ? 'active' : 'revoked');
    assert.ok(cli.output.stdout.includes(`设备「Alice 的 iPhone」请求配对，指纹 ${FINGERPRINT}\n`));
    assert.ok(cli.output.stdout.includes(scenario.matches ? '已配对：设备「Alice 的 iPhone」可以用了。\n' : '指纹不一致，设备「Alice 的 iPhone」不能用。\n'));
    assert.doesNotMatch(cli.output.stdout, /输入 y|[▀▄█]/u);
    assert.equal(cli.output.stdout.match(/heyaapp:1:/g)?.length, 1);
    clean(cli, payload.code);
  });
}

test('heya app pair: invalid fingerprint options fail before creating a pairing', { timeout: 60_000 }, async t => {
  const { dir, store } = home(t);
  for (const flags of [
    ['--local', '--confirm-fingerprint'],
    ['--confirm-fingerprint', '--local'],
    ['--local', '--confirm-fingerprint', ''],
    ['--local', '--confirm-fingerprint', FINGERPRINT.toLowerCase()],
    ['--local', '--confirm-fingerprint', '3F2A-9C10-77B4-0E21'],
    ['--local', '--confirm-fingerprint', '3F2A-9C10-77B4-0E21-A5DG'],
    ['--local', '--confirm-fingerprint', `${FINGERPRINT}\n`],
    ['--confirm-fingerprint', FINGERPRINT],
    ['--text', '--confirm-fingerprint', FINGERPRINT],
    ['--text'],
    ['--local', '--text'],
    ['--local', '--confirm-fingerprint', FINGERPRINT, '--confirm-fingerprint', FINGERPRINT],
    ['--local', '--confirm-fingerprint', FINGERPRINT, '--local'],
    ['--local', '--confirm-fingerprint', FINGERPRINT, '--text', '--text'],
    ['--local', '--confirm-fingerprint', FINGERPRINT, 'now'],
  ]) {
    const result = await done(t, dir, 'pair', ...flags);
    assert.equal(result.code, 1);
    assert.match(result.stderr, /app: 用法/);
    assert.equal(result.stdout, '');
    assert.equal(store.db.prepare('SELECT count(*) AS n FROM app_pairings').get()!.n, 0);
    assert.deepEqual(store.appDevices(), []);
  }
});

test('App Access command results are remembered for log redaction, including streamed chunks', async t => {
  const { dir } = home(t);
  const access = accessCommands(dir);
  const resolved = await resolveAppAccess(access.config);
  assert.deepEqual(resolved, { id: access.id, secret: access.secret });
  const logs: string[] = [];
  logs.push(redact(`request ${resolved.id} ${resolved.secret}`));
  const stream = streamingRedactor(chunk => logs.push(chunk));
  const line = `error ${resolved.id} ${resolved.secret}`;
  for (const char of line) stream.write(char);
  stream.end();
  assert.ok(logs.join('').includes('***'));
  for (const value of [access.id, access.secret]) assert.ok(!logs.join('').includes(value));
});


test('Windows local pairing drops each failed save and confirms only after the desktop saves', { timeout: 60_000 }, async t => {
  const { dir, store } = home(t);
  const start = () => run(t, dir, 'pair', '--local', '--confirm-fingerprint', FINGERPRINT, '--confirm-after-save');
  for (let i = 0; i < 2; i++) {
    const cli = start();
    const { code } = await cli.pairing();
    assert.equal(claim(store, code)?.status, 'pending');
    cli.child.stdin.end();
    assert.ok(await cli.exited);
    assert.deepEqual(store.appDevices(), []);
    clean(cli, code);
  }
  const cli = start();
  const { code } = await cli.pairing();
  assert.equal(claim(store, code)?.status, 'pending');
  cli.child.stdin.end('y\n');
  assert.equal(await cli.exited, 0);
  assert.equal(store.appDevice('dev-1')?.status, 'active');
  clean(cli, code);
});
