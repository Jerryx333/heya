// Heya's settings for a task's AI: every
// setting has a command, the skill's table is the list's, the risky ones ask the owner,
// a key never comes through the AI, and a new setting without a command fails the check.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildGuard, matchGuard } from '../src/agent/guard.ts';
import { readConfig } from '../src/config/index.ts';
import { Store } from '../src/store/index.ts';
import { settingsRev } from '../src/store/settings-rev.ts';
import { policy } from '../src/team/policy.ts';
import { accountCli, KEY_NOT_THROUGH_AI } from '../src/setup/account.ts';
import { askSecretOnScreen } from '../src/setup/secret-dialog.ts';
import { SETTINGS } from '../src/settings/items.ts';
import { settingsProblems } from '../scripts/settings-check.ts';
import { prepareCatalog } from './catalog-fixture.ts';
import type { Catalog, Pick } from '../src/agents/types.ts';
import { transportName } from '../src/agents/aiw-table.ts';

const settingsPick = (agent: string, account: string, model: string): Pick => ({ agent, account, model } as unknown as Pick);
const sCc = settingsPick('claude-code', 'cc', 'claude-opus-5-5');
const sCx = settingsPick('codex', 'cx', 'gpt-6.1-sol');
const sCy = settingsPick('codex', 'cy', 'gpt-6.1-sol');
const settingsCatalog: Catalog = {
  'claude-code': { label: 'Claude Code', runner: 'claude', accounts: { cc: { label: 'CC', cost: 'subscription', private: true,
    models: [{ id: 'claude-opus-5-5', label: 'Opus' }] } } },
  codex: { label: 'Codex', runner: 'codex', accounts: {
    cx: { label: 'CX', cost: 'subscription', private: true, models: [{ id: 'gpt-6.1-sol', label: 'Sol' }] },
    cy: { label: 'CY', cost: 'subscription', private: true, models: [{ id: 'gpt-6.1-sol', label: 'Sol' }] },
  } },
};
const settingsRoles = { write: ['cx'], review: ['cx'], draft: ['cy'] };
function catalogHome(t: TestContext): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'heya-settings-catalog-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { store } = prepareCatalog(dir, { catalog: settingsCatalog, main: sCc,
    aliases: { cc: sCc, cx: sCx, cy: sCy },
    lanes: { change: { primary: { kind: 'pick', pick: sCx }, backups: [] },
      check: { primary: { kind: 'pick', pick: sCx }, backups: [] },
      research: { primary: { kind: 'pick', pick: sCy }, backups: [] } } });
  store.close();
  return dir;
}

const KEY = 'sk-settings-test-key-0123456789';
function home(t: TestContext, extra: Record<string, unknown> = {}): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'heya-settings-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'key'), `${KEY}\n`, { mode: 0o600 });
  writeFileSync(join(dir, 'config.json'), JSON.stringify({ model: { provider: 'faux', responses: ['x'] },
    accounts: { main: { kind: 'api', label: '我的中转', agent: 'claude', baseUrl: 'https://relay.example.com', apiKeyCommand: ['/bin/cat', join(dir, 'key')], smallModel: 'small-1' } },
    agent: { kind: 'claude', runtime: 'hc', hcBin: '/fake/herdr-core', account: 'main' }, app: { port: 18999 }, ...extra }));
  return dir;
}
function heya(dir: string, args: string[], env: Record<string, string> = {}) {
  const base: NodeJS.ProcessEnv = { ...process.env, HEYA_HOME: dir, HEYA_CONFIG_DIR: join(dir, 'heya') };
  delete base.HEYA_AGENT_TOKEN;
  return spawnSync(process.execPath, ['src/cli.ts', ...args], { env: { ...base, ...env }, encoding: 'utf8' });
}
const rev = (dir: string) => { const store = new Store(join(dir, 'heya.db')); try { return settingsRev(store.db); } finally { store.close(); } };

test('the check passes on the tree, and the skill table is the list made into markdown', () => {
  assert.deepEqual(settingsProblems(), []);
  const table = readFileSync('skills/heya-use/settings.md', 'utf8');
  for (const item of SETTINGS.filter(item => !item.ownerOnly)) assert.ok(table.includes(item.label), item.id);
  assert.ok(!table.includes('小浣熊'), 'the owner-only rows stay out of the friends\' table');
});

test('a setting added without a command or a line fails the check', () => {
  const routes = ['POST /app/team/budget'];
  assert.match(settingsProblems({ routes, items: SETTINGS }).join('\n'), /POST \/app\/team\/budget 没登记/);
  const bare = [...SETTINGS, { id: 'new', page: 'AI' as const, label: '新设置', where: '设置 → AI', says: [] }];
  assert.match(settingsProblems({ items: bare }).join('\n'), /new「新设置」没有命令/);
  const wrong = [...SETTINGS, { id: 'odd', page: 'AI' as const, label: '怪命令', where: '设置', says: [], command: 'heya nosuch thing' }];
  assert.match(settingsProblems({ items: wrong }).join('\n'), /heya nosuch 不存在/);
  const sub = [...SETTINGS, { id: 'odd', page: 'AI' as const, label: '怪子命令', where: '设置', says: [], command: 'heya app nosuchthing on' }];
  assert.match(settingsProblems({ items: sub }).join('\n'), /heya app nosuchthing 不存在/);
  // iPhone's theme key is a constant (HeyaTheme.storageKey): the check still reads it.
  const unregistered = SETTINGS.map(item => item.id === 'iphone.local' ? { ...item, local: [] } : item);
  assert.match(settingsProblems({ items: unregistered }).join('\n'), /"heya\.theme"/);
});

test('the risky changes ask the owner; turning a guard on, pausing, a theme do not', () => {
  const guard = buildGuard({}, [], 60_000);
  const asks = (command: string) => matchGuard(guard, 'Bash', { command })?.id;
  for (const command of ['/Users/x/heya/bin/heya team guard cross-vendor-review off',
    'heya account remove main', 'heya account logout chatgpt', 'heya app revoke phone', 'heya app cloud remove abc', 'heya app cloud allow abc', 'heya app cloud leave',
    'heya app crash-reports on', 'echo hi && heya team guard cross-vendor-review off',
    // A quoted name with a space is one argument (codex-sol review): it still asks.
    'heya team guard "cross-vendor-review" off'])
    assert.match(asks(command) ?? '', /^setting:/, command);
  for (const command of ['heya team guard cross-vendor-review on', 'heya team guard private-to-trusted on', 'heya team guard private-to-trusted off',
    'heya ai trust main off', 'heya ai trust main on', 'heya ai private-on account:main', 'heya ai pause main', 'heya app theme indigo',
    'heya account add x api --agent claude --base-url https://a.example --key-dialog', 'heya settings --json', 'heya app crash-reports off'])
    assert.equal(asks(command), undefined, command);
});

test('heya team and heya ai change what Heya shows, bump the settings count, and need no daemon', t => {
  const dir = home(t);
  const before = (heya(dir, ['settings']), rev(dir).rev);
  for (const [args, out] of [[['team', 'guard', 'cross-vendor-review', 'on'], /打开了/],
    [['ai', 'pause', 'main'], /暂停了/], [['ai', 'resume', 'main'], /恢复了/],
    [['ai', 'small-model', 'off'], /小模型关了/], [['ai', 'small-model', 'auto'], /小模型改成自动/],
  ] as const) {
    const result = heya(dir, [...args]);
    assert.equal(result.status, 0, `${args.join(' ')}: ${result.stderr}`); assert.match(result.stdout, out);
  }
  assert.match(heya(dir, ['ai', 'trust', 'main', 'on']).stdout, /账号隐私已取消/);
  assert.match(heya(dir, ['team', 'prefer', 'quality']).stderr, /用法 heya team/);
  assert.match(heya(dir, ['team', 'auto']).stderr, /用法 heya team/);
  assert.ok(rev(dir).rev > before + 4, 'each change moved the count the App watches');
  const store = new Store(join(dir, 'heya.db'));
  try {
    const now = policy(store);
    assert.equal(now.guards['cross-vendor-review'], true);
    assert.equal('preference' in now, false);
    // `ai trust` only says the account's privacy is off now: it writes no trust.
    assert.equal(store.db.prepare('SELECT trusted FROM source_prefs WHERE source=?').get('account:main')?.trusted ?? 0, 0);
  } finally { store.close(); }
  // The friend's one source is the chat and takes no handed-over work: no rule may name it.
  assert.match(heya(dir, ['team', 'rule', 'add', '前端', 'write', 'main']).stderr, /接不了这类活/);
  const bad = heya(dir, ['team', 'first', 'review', 'nobody']);
  assert.equal(bad.status, 1); assert.match(bad.stderr, /接不了/);
  assert.match(heya(dir, ['team', 'nonsense']).stderr, /用法 heya team/);
  assert.match(heya(dir, ['dispatch', 'off']).stderr, /没有转活开关/);
  const json = JSON.parse(heya(dir, ['settings', '--json']).stdout);
  assert.equal(json.sources[0].id, 'account:main'); assert.equal(json.smallModel, '自动，用「我的中转」的 small-1');
});

test('heya team rule and first: the same checks as the page in Heya, on an active catalog', t => {
  const dir = catalogHome(t);
  assert.match(heya(dir, ['team', 'rule', 'add', '前端', 'write', 'cx', 'cy']).stdout, /记下了/);
  assert.match(heya(dir, ['team', 'rules']).stdout, /「前端」的写代码动手：cx → cy/);
  assert.equal(heya(dir, ['team', 'rule', 'add', '前端', 'write', 'cy']).status, 0, 'the same kind again changes it');
  const rules = JSON.parse(heya(dir, ['team', 'rules', '--json']).stdout).rules;
  assert.equal(rules.length, 1); assert.deepEqual(rules[0].seats, ['cy']);
  assert.match(heya(dir, ['team', 'rule', 'set', String(rules[0].id), 'cx']).stdout, /改成 cx/);
  assert.match(heya(dir, ['team', 'rule', 'rm', String(rules[0].id)]).stdout, /删掉了/);
  assert.match(heya(dir, ['team', 'rule', 'rm', '999']).stderr, /没有这一项/);
  assert.match(heya(dir, ['team', 'first', 'review', 'cy']).stdout, /先交给/);
  const store = new Store(join(dir, 'heya.db'));
  try { assert.deepEqual(policy(store).fallback.review, [transportName(sCy, 'ro'), transportName(sCx, 'ro')]); } finally { store.close(); }
  assert.match(heya(dir, ['team', 'auto']).stderr, /用法 heya team/);
  // With `heya team auto` gone the three kinds stay set, so one more change of one kind is written.
  assert.match(heya(dir, ['team', 'first', 'review', 'cx']).stdout, /先交给/);
});

test('the theme and crash reports are this Mac\'s files, written the way Heya writes them', t => {
  const dir = home(t);
  assert.match(heya(dir, ['app', 'theme', 'slate', '--mode', 'dark']).stdout, /岩灰，暗色/);
  assert.equal(readFileSync(join(dir, 'heya', 'theme'), 'utf8'), 'slate\n');
  assert.equal(readFileSync(join(dir, 'heya', 'appearance'), 'utf8'), 'dark\n');
  assert.equal(heya(dir, ['app', 'theme', '--mode', 'system']).status, 0);
  assert.equal(existsSync(join(dir, 'heya', 'appearance')), false, 'following the system is no file, as Heya does it');
  assert.equal(heya(dir, ['app', 'crash-reports', 'off']).status, 0);
  assert.equal(readFileSync(join(dir, 'heya', 'crash-reports'), 'utf8'), 'off\n');
  assert.equal(heya(dir, ['app', 'theme', 'purple']).status, 1);
  // A dark-only theme  says so instead of the mode it leaves alone.
  assert.match(heya(dir, ['app', 'theme', 'pumpkin']).stdout, /南瓜灯，始终深色/);
  assert.equal(readFileSync(join(dir, 'heya', 'theme'), 'utf8'), 'pumpkin\n');
  // The language: a tag in ~/.config/heya/language, no file to follow macOS.
  assert.match(heya(dir, ['app', 'language']).stdout, /跟随 macOS/);
  assert.match(heya(dir, ['app', 'language', 'en']).stdout, /English/);
  assert.equal(readFileSync(join(dir, 'heya', 'language'), 'utf8'), 'en\n');
  assert.match(heya(dir, ['app', 'language']).stdout, /^English\n$/);
  assert.match(heya(dir, ['app', 'language', 'system']).stdout, /跟随 macOS/);
  assert.equal(existsSync(join(dir, 'heya', 'language')), false);
  assert.equal(heya(dir, ['app', 'language', 'fr']).status, 1);
  writeFileSync(join(dir, 'heya', 'task-page.json'), '{"headerFolded":true}\n');
  assert.match(heya(dir, ['app', 'task-page', 'open-in-terminal', 'show']).stdout, /显示 Open in Terminal/);
  assert.deepEqual(JSON.parse(readFileSync(join(dir, 'heya', 'task-page.json'), 'utf8')), { headerFolded: true, showTerminal: true }, 'the folded header stays');
  assert.equal(heya(dir, ['app', 'task-page', 'open-in-terminal', 'hide']).status, 0);
  assert.deepEqual(JSON.parse(readFileSync(join(dir, 'heya', 'task-page.json'), 'utf8')), { headerFolded: true });
  // 进入任务就念 is gone.
  assert.equal(heya(dir, ['app', 'task-page', 'auto-speak', 'on']).status, 1);
});

test('a key never comes through the AI: --key-stdin is refused in a task, --key-dialog takes it from the screen', t => {
  const dir = home(t), lines: string[] = [];
  const io = (agent: boolean, askKey?: (prompt: string) => string | undefined) => ({ out: (line: string) => lines.push(line), err: (line: string) => lines.push(line),
    stdin: () => KEY, run: () => 1, agent, ...(askKey ? { askKey } : {}) });
  const add = ['add', 'relay', 'api', '--agent', 'codex', '--base-url', 'https://relay2.example.com/v1', '--small-model', 'gpt-test'];
  assert.equal(accountCli(dir, [...add, '--key-stdin'], io(true)), 1);
  assert.ok(lines.at(-1)!.includes(KEY_NOT_THROUGH_AI));
  let asked = '';
  assert.equal(accountCli(dir, [...add, '--key-dialog'], io(true, () => undefined)), 1, 'cancelled: nothing added');
  assert.equal(readConfig(dir).accounts!.relay, undefined);
  assert.equal(accountCli(dir, [...add, '--key-dialog'], io(true, prompt => { asked = prompt; return KEY; })), 0);
  assert.match(asked, /relay2\.example\.com/);
  const relay = readConfig(dir).accounts!.relay!;
  assert.equal(relay.kind === 'api' && readFileSync(relay.apiKeyCommand[1]!, 'utf8'), `${KEY}\n`);
  assert.ok(!lines.join('\n').includes(KEY), 'the key is never printed');
  assert.equal(accountCli(dir, ['add', 'bad', 'api', '--agent', 'codex', '--base-url', 'https://u:p@x.example', '--key-dialog'], io(true, () => { throw new Error('not asked'); })), 1,
    'a wrong address is refused before anyone is asked for a key');
  // The dialog: the prompt is an argument, the answer its stdout; a cancel is undefined.
  const seen: string[][] = [];
  assert.equal(askSecretOnScreen('给 x 填', argv => { seen.push(argv); return { status: 0, stdout: `${KEY}\n` }; }), KEY);
  assert.equal(seen[0]![0], '/usr/bin/osascript'); assert.equal(seen[0]!.at(-1), '给 x 填');
  assert.equal(askSecretOnScreen('x', () => ({ status: 1, stdout: '' })), undefined);
  // From the CLI, a changed account asks the daemon for its next start.
  const changed = heya(dir, ['account', 'rename', 'relay', '新中转']);
  assert.equal(changed.status, 0); assert.equal(rev(dir).restartAt, null, 'a new label needs no restart');
  assert.equal(heya(dir, ['account', 'remove', 'relay']).status, 0);
  assert.ok(rev(dir).restartAt! > 0);
});

test('the small model: an API account\'s「可选小模型」when none is written; off and a named account', t => {
  const auto = readConfig(home(t)).app!;
  assert.deepEqual(auto.suggest?.model && 'modelId' in auto.suggest.model && [auto.suggest.model.provider, auto.suggest.model.modelId, auto.suggest.model.baseUrl],
    ['anthropic', 'small-1', 'https://relay.example.com']);
  assert.equal(readConfig(home(t, { app: { port: 18999, suggest: { off: true } } })).app!.suggest, undefined);
  const dir = home(t);
  assert.match(heya(dir, ['ai', 'small-model', 'off']).stdout, /关了/);
  assert.deepEqual(JSON.parse(readFileSync(join(dir, 'config.json'), 'utf8')).app.suggest, { off: true });
  assert.ok(rev(dir).restartAt! > 0, 'the daemon takes it at its next start');
  assert.match(heya(dir, ['ai', 'small-model', 'nobody']).stderr, /不是填了可选小模型的中转站账号/);
  assert.equal(heya(dir, ['ai', 'small-model', 'main']).status, 0);
  assert.deepEqual(JSON.parse(readFileSync(join(dir, 'config.json'), 'utf8')).app.suggest, { account: 'main' });
  const model = { provider: 'openai-completions', modelId: 'own', baseUrl: 'https://own.example', apiKeyEnv: 'OWN_KEY' };
  const owned = home(t, { app: { port: 18999, suggest: { model } } });
  assert.match(heya(owned, ['ai', 'small-model', 'off']).stderr, /写好了小模型/, 'a model written out by hand stays');
});

test('private-on/off 与 trust 已取消：只提示，不再写库', t => {
  const dir = home(t);
  assert.equal(heya(dir, ['privacy-mask', 'on']).status, 0);
  const listed = () => JSON.parse(heya(dir, ['ai', 'list', '--json']).stdout).sources as { id: string; trusted: boolean; noPrivate: boolean }[];
  const id = listed()[0]!.id, before = listed()[0]!;
  for (const args of [['ai', 'trust', id, 'on'], ['ai', 'trust', id, 'off'], ['ai', 'private-on', id], ['ai', 'private-off', id]]) {
    const result = heya(dir, args);
    assert.equal(result.status, 0, `${args.join(' ')}: ${result.stderr}`);
    assert.match(result.stdout, /账号隐私已取消，密钥仍会遮罩/);
  }
  assert.deepEqual(listed()[0], before, 'the retired commands leave source_prefs and privacy_sources alone');
});
