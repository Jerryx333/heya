import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { init } from '../src/setup/init.ts';
import { installedLang } from '../src/setup/hc-lang.ts';
import { execFileSync } from 'node:child_process';
import { say } from '../src/l10n/index.ts';
import { cloneArgv, configRefs, doctor, launchAgents, EMPTY_MANIFEST, exportBundle, importBundle, privateHome, readManifest, run, setup, type Machine, type Manifest, type Run } from '../src/setup/index.ts';

const SECRET = 'sk-fakeSetupSecret123456';

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'heya-setup-'));
  const home = join(root, 'home'), heyaHome = join(home, '.heya');
  mkdirSync(heyaHome, { recursive: true });
  return { root, home, heyaHome };
}

const manifest = (home: string): Manifest => ({
  repos: [{ name: 'tool', url: 'git@github.com:me/tool.git', path: '~/code/tool', install: ['./install.sh'], provides: ['~/code/tool/.venv'] }],
  skillSources: ['~/skills-a', '~/skills-b'],
  tools: [{ path: '~/node_modules/x/x.js', install: ['npm', 'install', '--prefix', '~', 'x'] }, { path: '~/.local/bin/hc', hint: '照说明装 hc' }],
  services: [{ label: 'com.example.tunnel', hint: '重建隧道' }],
  keychain: [{ service: 'heya-discord', command: ['vault', 'get', '--field', 'token', 'heya discord bot'], hint: 'vault unlock' }],
  commands: ['sh'], manual: ['登录 gh'],
});

const config = (home: string, heyaHome: string) => ({
  model: { provider: 'openai-responses', modelId: 'm', apiKeyCommand: ['/usr/bin/security', 'find-generic-password', '-s', 'model-key', '-a', 'olduser', '-w'] },
  discord: { ownerUserId: '1', tokenCommand: ['/usr/bin/security', 'find-generic-password', '-s', 'heya-discord', '-w'] },
  launchd: { path: `${home}/.local/bin:/usr/bin:/bin` },
  tools: { t: { description: 'x', argv: [`${home}/code/tool/run.py`, `${heyaHome}/agent/home/seen.txt`, `${home}/.cache/x.json`, '{arg}'] },
    u: { description: 'y', argv: [`${home}/node_modules/x/x.js`, `${home}/.local/bin/hc`] } },
  instructions: `看 ${home}/code/<仓库名> 里的说明`,
  agent: { skills: ['github'] },
});

// Records every call; `answers` decides exit codes by the joined argv.
function fakeRun(answers: (argv: string[]) => { status: number; stdout?: string } = () => ({ status: 0 })) {
  const calls: { argv: string[]; cwd?: string; input?: string }[] = [];
  const fn: Run = (argv, options = {}) => {
    calls.push({ argv, ...options });
    const answer = answers(argv);
    return { status: answer.status, stdout: answer.stdout ?? '' };
  };
  return { fn, calls };
}

const machineFor = (f: ReturnType<typeof fixture>, r: Run, user = 'me'): Machine => ({
  home: f.home, heyaHome: f.heyaHome, manifest: manifest(f.home), run: r, uid: 501, user, launchAgents: join(f.home, 'LaunchAgents'), nodeVersion: '26.0.0',
});

test('setup: the manifest comes from the owner\'s private repo; without one the list is empty', () => {
  const f = fixture();
  try {
    assert.equal(privateHome(f.heyaHome, {}, f.home), undefined);
    assert.deepEqual(readManifest(undefined), EMPTY_MANIFEST);
    writeFileSync(join(f.heyaHome, 'config.json'), JSON.stringify({ private: '~/own' }));
    assert.equal(privateHome(f.heyaHome, {}, f.home), join(f.home, 'own'));
    assert.equal(privateHome(f.heyaHome, { HEYA_PRIVATE: '/elsewhere' }, f.home), '/elsewhere');
    assert.deepEqual(readManifest(join(f.home, 'own', 'machine.json')), EMPTY_MANIFEST);
    mkdirSync(join(f.home, 'own'));
    writeFileSync(join(f.home, 'own', 'machine.json'), JSON.stringify({ commands: ['sh'] }));
    assert.deepEqual(readManifest(join(f.home, 'own', 'machine.json')), { ...EMPTY_MANIFEST, commands: ['sh'] });
    // doctor names the private repo when config.json points at one that is not there.
    const checks = doctor({ ...machineFor(f, fakeRun().fn), env: {} });
    assert.match(checks.find(c => c.name === '私有配置 ~/own')?.fix ?? 'present', /present/);
    rmSync(join(f.home, 'own'), { recursive: true });
    assert.match(doctor({ ...machineFor(f, fakeRun().fn), env: {} }).find(c => c.name === '私有配置 ~/own')!.fix!, /克隆/);
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test('setup: configRefs finds files, keychain entries and skills, not state or placeholders', () => {
  const f = fixture();
  try {
    const refs = configRefs(config(f.home, f.heyaHome), f);
    assert.deepEqual(refs.paths, [`${f.home}/.local/bin/hc`, `${f.home}/code/tool/run.py`, `${f.home}/node_modules/x/x.js`]);
    assert.deepEqual(refs.keychain, [{ service: 'model-key', account: 'olduser' }, { service: 'heya-discord' }]);
    assert.deepEqual(refs.skills, ['github']);
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test('setup: doctor reports what is missing with a fix, and never reads a secret', () => {
  const f = fixture();
  try {
    writeFileSync(join(f.heyaHome, 'config.json'), JSON.stringify(config(f.home, f.heyaHome)));
    const { fn, calls } = fakeRun(argv => ({ status: argv.includes('model-key') ? 0 : 44 }));
    const checks = doctor(machineFor(f, fn));
    const bad = Object.fromEntries(checks.filter(c => !c.ok).map(c => [c.name, c.fix]));
    assert.match(bad['仓库 tool']!, /heya setup 会克隆/);
    assert.ok(!(`配置用到 ~/code/tool/run.py` in bad), 'a missing repo is reported once');
    mkdirSync(join(f.home, 'code', 'tool'), { recursive: true });
    const cloned = Object.fromEntries(doctor(machineFor(f, fn)).filter(c => !c.ok).map(c => [c.name, c.fix]));
    assert.match(cloned[`配置用到 ~/code/tool/run.py`]!, /来自仓库 tool/);
    assert.match(cloned['仓库 tool']!, /install\.sh/);
    assert.match(bad['钥匙串 heya-discord']!, /先vault unlock/);
    assert.ok(checks.some(c => c.ok && c.name === '技能 github (可选，已跳过)'));
    assert.equal(bad['配置用到 ~/.local/bin/hc'], '照说明装 hc');
    assert.match(bad['配置用到 ~/node_modules/x/x.js']!, /npm install/);
    assert.equal(bad['常驻服务 com.example.tunnel'], '重建隧道');
    mkdirSync(join(f.home, 'skills-b', 'github'), { recursive: true });
    writeFileSync(join(f.home, 'skills-b', 'github', 'SKILL.md'), '---');
    assert.match(Object.fromEntries(doctor(machineFor(f, fn)).map(c => [c.name, c.fix]))['技能 github']!, /~\/skills-b\/github/);
    assert.ok(checks.find(c => c.name === '钥匙串 model-key')!.ok);
    // config.json fails validation here (minimal fixture), so no LaunchAgent is rendered.
    assert.ok(calls.every(call => !call.argv.includes('-w')));
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test('setup: GitHub repos clone through gh, others through git', () => {
  assert.deepEqual(cloneArgv('git@github.com:someone/sample-social.git', '/d'), ['gh', 'repo', 'clone', 'someone/sample-social', '/d']);
  assert.deepEqual(cloneArgv('https://github.com/someone/heya.git', '/d'), ['gh', 'repo', 'clone', 'someone/heya', '/d']);
  assert.deepEqual(cloneArgv('https://github.com/tw93/Mole', '/d'), ['gh', 'repo', 'clone', 'tw93/Mole', '/d']);
  assert.deepEqual(cloneArgv('https://example.invalid/a.git', '/d'), ['git', 'clone', 'https://example.invalid/a.git', '/d']);
});

test('setup: clones, installs, fills the keychain through stdin, and dry-run does nothing', () => {
  const f = fixture();
  try {
    writeFileSync(join(f.heyaHome, 'config.json'), JSON.stringify(config(f.home, f.heyaHome)));
    const dry = fakeRun(argv => ({ status: argv[0] === 'security' ? 44 : 0 }));
    const lines: string[] = [];
    setup(machineFor(f, dry.fn), { dryRun: true }, line => lines.push(line));
    assert.ok(dry.calls.every(call => call.argv[0] === 'security' && call.argv[1] === 'find-generic-password'));
    assert.ok(lines.some(line => line.startsWith('将要 克隆 tool')));
    assert.ok(lines.some(line => line.includes('跳过钥匙串 model-key')));

    for (const dir of ['skills-a', 'skills-b']) { mkdirSync(join(f.home, dir, 'github'), { recursive: true }); writeFileSync(join(f.home, dir, 'github', 'SKILL.md'), '---'); }
    const real = fakeRun(argv => {
      if (argv[0] === 'gh') { mkdirSync(argv.at(-1)!, { recursive: true }); return { status: 0 }; }
      if (argv[0] === 'vault') return { status: 0, stdout: SECRET + '\n' };
      if (argv[0] === 'security' && argv[1] === 'find-generic-password') return { status: 44 };
      return { status: 0 };
    });
    const output: string[] = [];
    const code = setup(machineFor(f, real.fn), {}, line => output.push(line));
    assert.equal(code, 1, 'doctor still has open items');
    assert.deepEqual(real.calls.find(c => c.argv[0] === 'gh')!.argv, ['gh', 'repo', 'clone', 'me/tool', join(f.home, 'code', 'tool')]);
    assert.deepEqual(real.calls.find(c => c.argv[0] === 'npm')!, { argv: ['npm', 'install', '--prefix', f.home, 'x'], cwd: f.home });
    assert.equal(realpathSync(join(f.home, '.claude', 'skills', 'github')), realpathSync(join(f.home, 'skills-a', 'github')));
    assert.equal(real.calls.find(c => c.argv[0] === './install.sh')!.cwd, join(f.home, 'code', 'tool'));
    assert.deepEqual(real.calls.find(c => c.argv[0] === 'vault')!.argv, ['vault', 'get', '--field', 'token', 'heya discord bot']);
    const add = real.calls.find(c => c.argv[0] === 'security' && c.argv[1] === '-i')!;
    assert.equal(add.input, `add-generic-password -U -a "me" -s "heya-discord" -T /usr/bin/security -w "${SECRET}"\n`);
    assert.ok(real.calls.every(c => !c.argv.join(' ').includes(SECRET)));
    assert.ok(!output.join('\n').includes(SECRET));
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test('setup: a changed plist of a loaded job is reloaded, never left booted out without --start', () => {
  const f = fixture();
  try {
    init(f.heyaHome, { agent: 'claude', home: f.home });
    mkdirSync(join(f.home, 'LaunchAgents'), { recursive: true });
    const file = join(f.home, 'LaunchAgents', 'ai.heya.daemon.plist');
    writeFileSync(file, '<plist>old checkout</plist>');
    const { fn, calls } = fakeRun(argv => ({ status: argv[0] === 'security' ? 44 : 0 }));
    setup(machineFor(f, fn), {}, () => {});
    assert.ok(!calls.some(c => c.argv[0] === 'launchctl' && /^boot/.test(c.argv[1] ?? '')), 'no bare bootout or bootstrap');
    const reload = calls.find(c => c.argv[2] === 'reload' && c.argv[3] === 'ai.heya.daemon')!;
    assert.equal(reload.argv[0], '/bin/sh');
    assert.match(reload.argv[1]!, /bin\/launchd-safe$/);
    assert.deepEqual(reload.argv.slice(4), [file, join(f.home, 'LaunchAgents', `.ai.heya.daemon.plist.new.${process.pid}`), '--if-loaded']);
    // Not loaded: the new plist simply takes the old one's place; --start would ensure it.
    const off = fakeRun(argv => ({
      status: argv[0] === 'security' ? 44 : argv[0] === 'launchctl' && argv[1] === 'print' ? 113 : 0,
      stdout: argv[2] === 'ensure' ? 'skipped:watchdog-pause\n' : '',
    }));
    writeFileSync(file, '<plist>old checkout</plist>');
    const output: string[] = [];
    assert.equal(setup(machineFor(f, off.fn), { start: true }, line => output.push(line)), 1);
    assert.match(output.join('\n'), /skipped:watchdog-pause/);
    assert.ok(off.calls.some(c => c.argv[2] === 'reload' && c.argv[6] === '--if-loaded'));
    assert.ok(off.calls.some(c => c.argv[2] === 'ensure' && c.argv[3] === 'ai.heya.daemon' && c.argv[4] === file));
    assert.deepEqual(readdirSync(join(f.home, 'LaunchAgents')).filter(name => name.startsWith('.')), []);
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test('setup: a secret with quotes is refused rather than mangled', () => {
  const f = fixture();
  try {
    writeFileSync(join(f.heyaHome, 'config.json'), JSON.stringify(config(f.home, f.heyaHome)));
    mkdirSync(join(f.home, 'code', 'tool', '.venv'), { recursive: true });
    const { fn, calls } = fakeRun(argv => argv[0] === 'vault' ? { status: 0, stdout: 'a"b' } : { status: argv[0] === 'security' ? 44 : 0 });
    setup(machineFor(f, fn), {}, () => {});
    assert.ok(!calls.some(c => c.argv[1] === '-i'));
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test('migrate: native execution history refuses an incomplete live export', () => {
  const f = fixture(), bundle = join(f.root, 'heya.tgz');
  try {
    writeFileSync(join(f.heyaHome, 'agent-api.db'), 'live database');
    const { fn, calls } = fakeRun();
    assert.throws(() => exportBundle(machineFor(f, fn), bundle), /迁移暂不支持/);
    assert.equal(calls.length, 0); assert.equal(existsSync(bundle), false);
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test('migrate: export leaves copies and caches behind, import points paths at the new Mac', () => {
  const old = fixture(), fresh = fixture();
  try {
    const db = new DatabaseSync(join(old.heyaHome, 'heya.db'));
    db.exec("PRAGMA journal_mode = WAL; CREATE TABLE decisions (text TEXT); INSERT INTO decisions VALUES ('带旧状态')");
    const state = new DatabaseSync(join(old.heyaHome, 'state.db'));
    state.exec('CREATE TABLE t (x); INSERT INTO t VALUES (1)'); state.close();
    writeFileSync(join(old.heyaHome, 'config.json'), JSON.stringify(config(old.home, old.heyaHome), null, 2));
    for (const dir of ['backups', 'trash', 'logs', 'agent-chrome/profile/Default', 'agent-chrome/profile.old', 'attachments', 'agent/tasks']) mkdirSync(join(old.heyaHome, dir), { recursive: true });
    writeFileSync(join(old.heyaHome, 'agent-chrome', 'agent-chrome'), '#!/bin/sh');
    writeFileSync(join(old.heyaHome, 'agent-chrome', 'watchdog.log'), 'log');
    writeFileSync(join(old.heyaHome, 'agent-chrome', 'profile', 'Default', 'Cookies'), 'c');
    writeFileSync(join(old.heyaHome, 'attachments', 'a.png'), 'png');
    writeFileSync(join(old.heyaHome, 'agent', 'tasks', '1.md'), 'task');
    writeFileSync(join(old.heyaHome, 'trash', 'big'), 'x');
    writeFileSync(join(old.heyaHome, 'config.json.bak-20261001-x'), '{}');
    const bundle = join(old.root, 'heya.tgz');
    // The daemon keeps its connection open while exporting.
    const { items } = exportBundle(machineFor(old, run, 'olduser'), bundle);
    db.close();
    assert.deepEqual(items.sort(), ['agent', 'agent-chrome', 'attachments', 'config.json', 'heya.db', 'state.db']);
    assert.equal(statSync(bundle).mode & 0o777, 0o600);
    assert.throws(() => exportBundle(machineFor(old, run, 'olduser'), bundle), /已存在/);

    const target = machineFor(fresh, run, 'newuser');
    rmSync(fresh.heyaHome, { recursive: true });
    assert.deepEqual(importBundle(target, bundle), { rewrote: true });
    assert.equal(statSync(fresh.heyaHome).mode & 0o777, 0o700);
    assert.ok(!existsSync(join(fresh.heyaHome, 'trash')) && !existsSync(join(fresh.heyaHome, 'config.json.bak-20261001-x')));
    assert.equal(readFileSync(join(fresh.heyaHome, 'agent', 'tasks', '1.md'), 'utf8'), 'task');
    assert.deepEqual(readdirSync(join(fresh.heyaHome, 'agent-chrome')), ['agent-chrome']);
    const copy = new DatabaseSync(join(fresh.heyaHome, 'heya.db'));
    assert.deepEqual(copy.prepare('SELECT text FROM decisions').all().map(row => row.text), ['带旧状态']);
    copy.close();
    const moved = readFileSync(join(fresh.heyaHome, 'config.json'), 'utf8');
    assert.ok(!moved.includes(old.home), 'no old path left');
    const parsed = JSON.parse(moved);
    assert.deepEqual(parsed.tools.t.argv.slice(0, 2), [`${fresh.home}/code/tool/run.py`, `${fresh.heyaHome}/agent/home/seen.txt`]);
    assert.equal(parsed.launchd.path, `${fresh.home}/.local/bin:/usr/bin:/bin`);
    assert.equal(parsed.instructions, `看 ${fresh.home}/code/<仓库名> 里的说明`);
    assert.deepEqual(parsed.model.apiKeyCommand.slice(4, 6), ['-a', 'newuser']);
    assert.ok(existsSync(join(fresh.heyaHome, 'migrated-from.json')));
    assert.throws(() => importBundle(target, bundle), /不覆盖/);
  } finally {
    rmSync(old.root, { recursive: true, force: true });
    rmSync(fresh.root, { recursive: true, force: true });
  }
});

test('编排机 setup 同时生成部署和合入模板，普通发起机不生成', () => {
  const f = fixture();
  try {
    const m = machineFor(f, fakeRun().fn);
    const cfg = { model: { provider: 'faux', responses: ['ok'] },
      discord: { transport: 'discord', ownerUserId: '111', tokenEnv: 'HEYA_TEST_TOKEN' } };
    const write = (deploy: { host: string; peer?: string }) =>
      writeFileSync(join(f.heyaHome, 'config.json'), JSON.stringify({ ...cfg, deploy }));
    write({ host: 'main', peer: 'peer' });
    for (const label of ['ai.heya.deploy', 'ai.heya.merge']) {
      const agent = launchAgents(m).find(item => item.label === label);
      assert.ok(agent, label);
      assert.ok(agent.plist.includes(join(f.home, 'code/ai/heya-live/src/cli.ts')));
    }
    write({ host: 'main' });
    assert.ok(launchAgents(m).every(agent => !['ai.heya.deploy', 'ai.heya.merge'].includes(agent.label)));
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test('setup leaves loaded deploy and merge plists alone while their workers have PIDs', t => {
  const f = fixture();
  t.after(() => rmSync(f.root, { recursive: true, force: true }));
  init(f.heyaHome, { agent: 'claude', home: f.home });
  const configPath = join(f.heyaHome, 'config.json');
  const raw = JSON.parse(readFileSync(configPath, 'utf8'));
  writeFileSync(configPath, JSON.stringify({ ...raw, deploy: { host: 'main-mac', peer: 'peer-mac' } }));
  const labels = ['ai.heya.deploy', 'ai.heya.merge'];
  const { fn, calls } = fakeRun(argv => ({
    status: 0,
    stdout: argv[0] === 'launchctl' && labels.some(label => argv[2]?.endsWith('/' + label)) ? 'pid = 123\n' : '',
  }));
  const m = { ...machineFor(f, fn), manifest: EMPTY_MANIFEST };
  mkdirSync(m.launchAgents!);
  for (const label of labels) writeFileSync(join(m.launchAgents!, label + '.plist'), '<plist>old</plist>');
  const output: string[] = [];
  assert.equal(setup(m, { start: true }, line => output.push(line)), 1);
  for (const label of labels) {
    assert.ok(output.some(line => line.includes(label + ' 正忙，稍后重试')));
    assert.ok(!calls.some(({ argv }) => argv[0] === '/bin/sh' && argv[3] === label));
    assert.equal(readFileSync(join(m.launchAgents!, label + '.plist'), 'utf8'), '<plist>old</plist>');
  }
});

test('setup 重写已装的 herdr 配置时沿用其中的 LANG，不随终端改；新装取终端的 UTF-8 locale（#1429）', () => {
  const f = fixture();
  const lang = process.env.LANG;
  try {
    writeFileSync(join(f.heyaHome, 'config.json'), JSON.stringify({ model: { provider: 'faux', responses: ['ok'] },
      discord: { transport: 'discord', ownerUserId: '111', tokenEnv: 'HEYA_TEST_TOKEN' },
      agent: { kind: 'claude', runtime: 'hc', hcBin: '/x/bin/herdr-core' } }));
    const m = machineFor(f, fakeRun().fn);
    const plist = join(m.launchAgents!, 'ai.heya.hc.plist');
    const hc = () => launchAgents(m).find(agent => agent.label === 'ai.heya.hc')!.plist;
    process.env.LANG = 'zh_CN.UTF-8';
    assert.match(hc(), /LANG=zh_CN\.UTF-8/, '新装取终端的 UTF-8 locale');
    mkdirSync(m.launchAgents!, { recursive: true });
    writeFileSync(plist, hc().replace('LANG=zh_CN.UTF-8', 'LANG=en_US.UTF-8'));
    assert.match(hc(), /LANG=en_US\.UTF-8/);
    assert.doesNotMatch(hc(), /zh_CN/);
    // doctor from the same zh_CN terminal accepts the installed job instead of asking to rewrite it.
    assert.ok(!doctor(m).some(check => check.name === 'LaunchAgent ai.heya.hc' && check.fix === say().setupLaunchWrite));
    // A hand-set non-UTF-8 value is kept too.
    writeFileSync(plist, hc().replace('LANG=en_US.UTF-8', 'LANG=C'));
    assert.match(hc(), /<string>LANG=C<\/string>/);
    writeFileSync(plist, hc().replace('LANG=C', 'LANG=en_US.UTF-8'));
    execFileSync('/usr/bin/plutil', ['-convert', 'binary1', plist]);
    assert.equal(installedLang(plist), 'en_US.UTF-8', '二进制 plist 也读得出');
    writeFileSync(plist, '<!-- <string>LANG=fr_FR.UTF-8</string> --> broken');
    assert.equal(installedLang(plist), undefined, '损坏的文件不从残片里取值');
    assert.match(hc(), /LANG=zh_CN\.UTF-8/, '读不出就按新装算');
    assert.equal(installedLang(join(f.home, 'nope.plist')), undefined);
  } finally {
    if (lang === undefined) delete process.env.LANG; else process.env.LANG = lang;
    rmSync(f.root, { recursive: true, force: true });
  }
});
