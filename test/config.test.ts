import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readConfig, heyaHome, validateSchedules } from '../src/config/index.ts';
import { lang, say, setLang } from '../src/l10n/index.ts';
import { starterConfig } from '../src/setup/init.ts';
import { initializeAgentChoices } from '../src/agents/initialize.ts';

const SECRET = 'fake-config-secret-89ac';
test('config: defaults, HEYA_HOME and sanitized validation errors', () => {
  const home = mkdtempSync(join(tmpdir(), 'heya-config-'));
  const previous = process.env.HEYA_HOME;
  const valid = () => ({ model: { provider: 'faux', responses: ['hello'] }, discord: { transport: 'file', ownerUserId: '111', inbox: join(home, 'in'), outbox: join(home, 'out') } });
  const write = (value: unknown) => writeFileSync(join(home, 'config.json'), JSON.stringify(value));
  try {
    process.env.HEYA_HOME = home;
    assert.equal(heyaHome(), home);
    write(valid());
    const config = readConfig(home);
    assert.equal(config.model.provider, 'faux');
    if (config.model.provider !== 'faux') throw new Error('Expected faux');
    assert.equal(config.model.tokensPerSecond, 0);
    assert.equal(config.discord.transport, 'file');
    if (config.discord.transport !== 'file') throw new Error('Expected file');
    assert.equal(config.discord.failSends, 0);
    assert.equal(config.outbox.retryBaseMs, 1000);
    // The owner's private repo: an absolute or ~/ path.
    write({ ...valid(), private: '~/code/own-private' });
    assert.equal(readConfig(home).private, '~/code/own-private');
    for (const own of ['relative/dir', 1, '']) {
      write({ ...valid(), private: own });
      assert.throws(() => readConfig(home), /private must be an absolute path/);
    }
    // No discord: the App is the only way in, and the owner's outlet is the App's.
    const { discord: _discord, ...appOnly } = valid();
    write({ ...appOnly, agent: { kind: 'claude', runtime: 'hc' }, app: { port: 8790 } });
    assert.deepEqual(readConfig(home).discord, { transport: 'none', ownerUserId: 'app' });
    for (const legacyLocalTcp of ['off', '2027-01-30', '2027-03-01', '2028-02-29']) {
      write({ ...appOnly, agent: { kind: 'claude', runtime: 'hc' }, app: { port: 8790, legacyLocalTcp } });
      assert.equal(readConfig(home).app?.legacyLocalTcp, legacyLocalTcp);
    }
    for (const legacyLocalTcp of ['2026-02-29', '2026-12-00', '2026-13-01', '2026-1-01', true, 'OFF']) {
      write({ ...appOnly, agent: { kind: 'claude', runtime: 'hc' }, app: { port: 8790, legacyLocalTcp } });
      assert.throws(() => readConfig(home), /app\.legacyLocalTcp/);
    }
    write(appOnly);
    assert.throws(() => readConfig(home), /discord or app must be configured/);
    write({ ...appOnly, app: { port: 8790 } });
    assert.throws(() => readConfig(home), /app requires agent mode/);
    write({ ...valid(), discord: { ...valid().discord, crashAfterSends: 2 } });
    const crashConfig = readConfig(home).discord;
    assert.equal(crashConfig.transport === 'file' && crashConfig.crashAfterSends, 2);
    const cases: [string, unknown, string][] = [
      ['model', { provider: SECRET }, 'model.provider'],
      ['model', { ...valid().model, responses: [SECRET, 1] }, 'model.responses'],
      ['model', { ...valid().model, tokensPerSecond: -1 }, 'model.tokensPerSecond'],
      ['discord', { ...valid().discord, transport: SECRET }, 'discord.transport'],
      ['discord', { ...valid().discord, ownerUserId: '' }, 'discord.ownerUserId'],
      // `app` is the App outlet; as the owner ID, owner DM replies would wait for the App channel.
      ['discord', { ...valid().discord, ownerUserId: 'app' }, 'discord.ownerUserId must not be app (reserved for the App outlet)'],
      ['discord', { transport: 'discord', tokenEnv: 'HEYA_TEST_TOKEN', ownerUserId: 'app' }, 'discord.ownerUserId must not be app (reserved for the App outlet)'],
      ['discord', { ...valid().discord, inbox: SECRET }, 'discord.inbox'],
      ['discord', { ...valid().discord, outbox: SECRET }, 'discord.outbox'],
      ['discord', { ...valid().discord, failSends: 0.5 }, 'discord.failSends'],
      ...[0, -1, 0.5, SECRET].map(value => ['discord', { ...valid().discord, crashAfterSends: value }, 'discord.crashAfterSends'] as [string, unknown, string]),
      ['outbox', { retryBaseMs: 0, secret: SECRET }, 'outbox.retryBaseMs'],
    ];
    for (const [section, value, field] of cases) {
      write({ ...valid(), [section]: value });
      assert.throws(() => readConfig(home), (error: Error) => {
        assert.ok(error.message.includes(field));
        assert.ok(!String(error).includes(SECRET));
        return true;
      });
    }
    for (const invalid of [SECRET, 'null', '[]']) {
      writeFileSync(join(home, 'config.json'), invalid);
      assert.throws(() => readConfig(home), (error: Error) => {
        assert.match(error.message, /^(Cannot read valid config.json|Invalid config:)/);
        assert.ok(!String(error).includes(SECRET));
        return true;
      });
    }
  } finally {
    if (previous === undefined) delete process.env.HEYA_HOME; else process.env.HEYA_HOME = previous;
    rmSync(home, { recursive: true, force: true });
  }
});

test('config: the optional app section is checked without echoing values', () => {
  const home = mkdtempSync(join(tmpdir(), 'heya-config-app-'));
  const host = 'https://fake-private-host-SECRET.example';
  const base = (): Record<string, unknown> => ({ model: { provider: 'faux', responses: ['hello'] }, agent: { kind: 'claude', runtime: 'hc' },
    discord: { transport: 'file', ownerUserId: '111', inbox: join(home, 'in'), outbox: join(home, 'out') } });
  const write = (value: unknown) => writeFileSync(join(home, 'config.json'), JSON.stringify(value));
  try {
    write(base());
    assert.equal(readConfig(home).app, undefined);
    for (const app of [{ port: 1024 }, { port: 65535 }, { port: 8790, publicUrl: host }, { port: 8790, publicUrl: 'http://127.0.0.1:8790' },
      { port: 8790, publicUrl: `${host}/heya` }]) {
      write({ ...base(), app });
      assert.deepEqual(readConfig(home).app, app);
    }
    write({ ...base(), discord: { transport: 'discord', ownerUserId: '111', tokenEnv: 'HEYA_DISCORD_TOKEN' }, app: { port: 8790 } });
    assert.deepEqual(readConfig(home).app, { port: 8790 });
    const cases: [unknown, string][] = [
      [host, 'app must be an object'], [[8790], 'app must be an object'], [null, 'app must be an object'],
      ...[undefined, 1023, 65536, 99999, 8790.5, '8790', host].map(port => [{ port }, 'app.port'] as [unknown, string]),
      ...[`${host}/`, `${host}/heya/`, `${host}?SECRET=1`, `${host}/?x`, `${host}#SECRET`, `${host} `, ` ${host}`, `${host}\n`,
        'ftp://fake-private-host-SECRET.example', 'HTTPS://fake-private-host-SECRET.example', 'https:/fake-private-host-SECRET.example',
        'https://', 'https://user:SECRET@fake-private-host.example', 'fake-private-host-SECRET.example', 8790, '']
        .map(publicUrl => [{ port: 8790, publicUrl }, 'app.publicUrl'] as [unknown, string]),
    ];
    for (const [app, field] of cases) {
      write({ ...base(), app });
      assert.throws(() => readConfig(home), (error: Error) => {
        assert.ok(error.message.startsWith(`Invalid config: ${field}`), error.message);
        for (const value of ['SECRET', '99999', '8790.5', '65536', '1023']) assert.ok(!error.message.includes(value));
        return true;
      });
    }
    // The lightweight core cannot take the App's messages.
    const { agent: _agent, ...lightweight } = base();
    write({ ...lightweight, app: { port: 8790 } });
    assert.throws(() => readConfig(home), /^Error: Invalid config: app requires agent mode$/);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('config: review validates sources, paths and limits with sanitized errors and defaults', () => {
  const home = mkdtempSync(join(tmpdir(), 'heya-config-review-')), previous = process.env.HEYA_HOME;
  process.env.HEYA_HOME = home;
  const base = { model: { provider: 'faux', responses: [] }, discord: { transport: 'file', ownerUserId: '111', inbox: join(home, 'in'), outbox: join(home, 'out') } };
  const local = { name: 'mac-a', kind: 'local' }, ssh = { name: 'remote', kind: 'ssh', host: 'remote-host' };
  const chat = { name: 'chat', kind: 'chatgpt' };
  const read = (review?: unknown) => {
    writeFileSync(join(home, 'config.json'), JSON.stringify({ ...base, ...(review === undefined ? {} : { review }) }));
    return readConfig(home).review;
  };
  try {
    assert.equal(read(), undefined);
    assert.deepEqual(read({ sources: [local, ssh, chat], mirror: { host: 'mirror-host', path: '.heya-review-mirror' }, unknown: 'ignored' }),
      { at: '04:30', sources: [local, ssh, { ...chat, chromeUseBin: '/usr/local/bin/chrome-use' }],
        mirror: { host: 'mirror-host', path: '.heya-review-mirror' }, staleDays: 7, backfillDays: 30 });
    for (const transport of ['file', 'discord']) {
      writeFileSync(join(home, 'config.json'), JSON.stringify({ ...base,
        ...(transport === 'discord' ? { discord: { transport, ownerUserId: '111', tokenEnv: 'TEST_TOKEN' } } : {}),
        review: { at: '05:01:02', sources: [{ ...chat, chromeUseBin: '/opt/bin/chrome-use' }, { ...ssh, ignored: 'ignored' }],
          mirror: { host: 'mirror.example', path: 'dir/sub-dir_1.0' }, staleDays: 1, backfillDays: 30 } }));
      assert.deepEqual(readConfig(home).review, { at: '05:01:02', sources: [{ ...chat, chromeUseBin: '/opt/bin/chrome-use' }, ssh],
        mirror: { host: 'mirror.example', path: 'dir/sub-dir_1.0' }, staleDays: 1, backfillDays: 30 });
    }
    assert.equal(read({ sources: [{ ...local, ignored: 'ignored' }], staleDays: 30, backfillDays: 1 })!.staleDays, 30);
    assert.ok(read({ sources: [{ ...ssh, name: 'a'.repeat(32), host: 'h'.repeat(253) }] }));
    const cases: unknown[] = [null, [], 'private-review-value', {}, { sources: [] }, { sources: 'private-sources-value' },
      { sources: [null] }, { sources: [local, local] }, { sources: [local, { ...local, name: 'other' }] },
      { sources: [chat, { ...chat, name: 'other' }] }, { sources: [{ ...local, host: 'private-host-value' }] },
      { sources: [{ ...chat, host: 'private-host-value' }] },
      ...['-private-host', 'private host', 'private/host', '', 'h'.repeat(254)].flatMap(host =>
        [{ sources: [{ ...ssh, host }] }, { sources: [local], mirror: { host, path: 'valid-path' } }]),
      ...['../private-path', 'dir/../private-path', '/private-path', '-private-path', 'foo..bar', 'dir name', 'dir;cmd', ''].map(path =>
        ({ sources: [local], mirror: { host: 'mirror-host', path } })),
      ...['relative-private-bin', '/private-bin\0suffix', '/private-bin\nnext', '/private-bin\rnext', 123, null].map(chromeUseBin =>
        ({ sources: [{ ...chat, chromeUseBin }] })),
      ...['-private-name', 'UPPER', 'a'.repeat(33), '', 'a_b'].map(name => ({ sources: [{ ...local, name }] })),
      { sources: [{ ...local, kind: 'private-kind' }] },
      ...['25:00', 'private-at', null].map(at => ({ sources: [local], at })),
      ...[0, 31, 1.5, 'private-days', null].flatMap(days =>
        [{ sources: [local], staleDays: days }, { sources: [local], backfillDays: days }]),
      { sources: [local], mirror: null }, { sources: [local], mirror: [] },
    ];
    for (const value of cases) assert.throws(() => read(value), (error: Error) => {
      assert.match(error.message, /^Invalid config: review/);
      for (const marker of ['private-', 'remote-host', 'mirror-host', 'mac-a', 'foo..bar', 'UPPER', 'a_b', 'hhhh'])
        assert.ok(!error.message.includes(marker));
      return true;
    });
  } finally {
    if (previous === undefined) delete process.env.HEYA_HOME; else process.env.HEYA_HOME = previous;
    rmSync(home, { recursive: true, force: true });
  }
});

test('config: app.access requires two absolute command arrays without echoing values', () => {
  const home = mkdtempSync(join(tmpdir(), 'heya-access-config-'));
  const good = ['/usr/bin/security', 'find-generic-password', '-w', '-s', SECRET];
  const write = (access: unknown) => writeFileSync(join(home, 'config.json'), JSON.stringify({
    model: { provider: 'faux', responses: ['ok'] }, agent: { kind: 'claude', runtime: 'hc' },
    discord: { transport: 'file', ownerUserId: '111', inbox: join(home, 'in'), outbox: join(home, 'out') }, app: { port: 8790, access } }));
  try {
    const access = { clientIdCommand: good, clientSecretCommand: good };
    write(access);
    assert.deepEqual(readConfig(home).app!.access, access);
    for (const field of ['clientIdCommand', 'clientSecretCommand']) {
      for (const bad of [undefined, SECRET, [], [SECRET], ['/bin/echo', 1], ['/bin/echo', ''], ['/bin/echo', '\0' + SECRET]]) {
        write({ ...access, [field]: bad });
        assert.throws(() => readConfig(home), (error: Error) => {
          assert.ok(error.message.startsWith(`Invalid config: app.access.${field}`));
          assert.ok(!error.message.includes(SECRET));
          return true;
        });
      }
    }
    for (const bad of [null, [], SECRET]) {
      write(bad);
      assert.throws(() => readConfig(home), /^Error: Invalid config: app.access must be an object$/);
    }
  } finally { rmSync(home, { recursive: true, force: true }); }
});


test('schedule quiet is optional and strictly boolean', () => {
  const job = { id: 'review', at: '05:00', prompt: 'review' };
  for (const quiet of [true, false]) assert.equal(validateSchedules([{ ...job, quiet }])[0].quiet, quiet);
  assert.equal(validateSchedules([job])[0].quiet, undefined);
  for (const quiet of [null, 1, 'true', {}]) assert.throws(() => validateSchedules([{ ...job, quiet }]),
    { message: 'Invalid config: schedules.quiet must be a boolean' });
});

// example-mac-b's own heya beside its cold standby keeps a herdr-core session of its own.
test('a starter config may name its own herdr-core session', () => {
  const dir = mkdtempSync(join(tmpdir(), 'heya-config-hc-'));
  try {
    const config = starterConfig({ agent: 'claude', home: dir, port: 8794 }) as { agent: Record<string, unknown> };
    // As heya init does: a starter config names catalog choices kept in heya.db.
    initializeAgentChoices(dir, config);
    for (const [session, ok] of [['heyap', true], ['heya', true], ['Bad', false]] as const) {
      writeFileSync(join(dir, 'config.json'), JSON.stringify({ ...config, agent: { ...config.agent, herdrSession: session } }));
      if (ok) assert.equal(readConfig(dir).agent?.herdrSession, session);
      else assert.throws(() => readConfig(dir), /herdrSession/);
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('共享守卫文件合并后生成 guard.json，并统一校验重复规则和错误', async t => {
  const home = mkdtempSync(join(tmpdir(), 'heya-shared-rules-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const rulesFile = join(home, 'shared.json');
  const shared = { id: 'shared-send', label: '发送', tool: '^Bash$', command: '^example-send ' };
  const local = { ...shared, id: 'locally-guarded' };
  const { buildGuard, writeGuard, readGuard } = await import('../src/agent/guard.ts');
  writeFileSync(rulesFile, JSON.stringify([shared]));
  const install = (rules: unknown[], githubLogin?: string) => {
    const config = { model: { provider: 'faux', responses: ['ok'] }, discord: { transport: 'file', ownerUserId: 'owner', inbox: join(home, 'in'), outbox: join(home, 'out') },
      agent: { kind: 'codex', runtime: 'hc', guard: { rulesFile, rules, githubLogin } } };
    writeFileSync(join(home, 'config.json'), JSON.stringify(config));
    const result = readConfig(home).agent!.guard;
    assert.equal(result.githubLogin, githubLogin);
    writeGuard(home, buildGuard({}, result.rules, 1000));
    return readGuard(home)?.rules.map(rule => rule.id);
  };
  assert.ok(install([local], 'owner-123')?.includes(local.id));
  assert.throws(() => install([], 'owner/name'), /githubLogin must be a GitHub login/);
  if (process.platform !== 'win32') {
    const previousLang = lang();
    try {
      for (const locale of ['zh-Hans', 'en'] as const) {
        setLang(locale);
        for (const mode of [0o664, 0o646]) {
          chmodSync(rulesFile, mode);
          assert.throws(() => install([]), { message: `${say().guardRulesFileReadFailed} (${say().privateFileUnsafePermissions})` });
        }
      }
    } finally {
      setLang(previousLang);
      chmodSync(rulesFile, 0o644);
    }
  }
  assert.ok(install([])?.includes(shared.id));
  assert.throws(() => install([shared]), /rules.id must be a unique/);
  writeFileSync(rulesFile, '{"private marker": true}');
  assert.throws(() => install([]), /^Error: Invalid config: agent.guard rules and rulesFile must contain arrays$/);
  writeFileSync(rulesFile, '{"private marker": invalid}');
  assert.throws(() => install([]), { message: say().guardRulesFileInvalidJson });
  rmSync(rulesFile);
  assert.throws(() => install([]), { message: `${say().guardRulesFileReadFailed} (ENOENT)` });
});
