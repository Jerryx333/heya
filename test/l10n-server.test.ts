// the sentences #721 left in Chinese because a model reads them too, or because code matched their
// words. Each is now two things: what a model reads stays Chinese whatever Heya shows; what the owner reads
// follows Heya's language; and what matched the words reads a code or a mark, and still knows the Chinese
// lines kept from before.
import { localCliDetector } from '../src/setup/local-cli.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resetLangForTest, sayIn } from '../src/l10n/index.ts';
import { bashWords, describeTool, progressPayload, progressSummary, shownTool, toolSummary } from '../src/agent/progress.ts';
import { cardSummary, ruleEffect } from '../src/agent/hook-server.ts';
import { buildGuard, matchGuard, ruleWhy } from '../src/agent/guard.ts';
import { approvalCard } from '../src/agent/approval-card.ts';
import { AccountError, addAccount, removeAccount, renameAccount } from '../src/setup/account.ts';
import { AccountsApi } from '../src/channels/app/accounts.ts';
import type { AppRequest, AppResponse } from '../src/channels/app/http.ts';
import { pickTeam } from '../src/team/pick.ts';
import { defaultPolicy } from '../src/team/policy.ts';
import { admissionWords, admitAi } from '../src/team/admission.ts';
import { lockedStandIn, LOCKED_TITLE } from '../src/agent/task-lock.ts';
import { Store } from '../src/store/index.ts';
import { createAgentTask } from '../src/store/agent-tasks.ts';

const english = (text: string) => { assert.ok(text.trim()); assert.doesNotMatch(text, /\p{Script=Han}/u); };

test('tool lines: a model reads Chinese whatever Heya shows; the owner reads Heya\'s language', t => {
  t.after(() => resetLangForTest());
  const run = { description: 'run the tests', command: 'npm test' }, read = { file_path: '/srv/app/notes.txt' };
  for (const which of ['zh-Hans', 'en'] as const) {
    resetLangForTest(which);
    assert.equal(toolSummary('Bash', run), '执行：run the tests', which);
    assert.equal(describeTool('Read', read), '读取 notes.txt', which);
    assert.equal(toolSummary('TodoWrite', {}), '更新待办', which);
    // The card under its title: a command's own words, in either language, with no word of heya's to cut off.
    assert.equal(cardSummary('Bash', run), 'run the tests', which);
    assert.equal(bashWords({ command: 'git status --short' }), 'git status --short', which);
  }
  resetLangForTest('en');
  assert.equal(shownTool('Bash', run), 'Run: run the tests');
  assert.equal(cardSummary('Read', read), 'Read notes.txt');
  for (const [tool, input] of [['Edit', read], ['Grep', { pattern: 'x' }], ['WebSearch', { query: 'q' }], ['WebFetch', { url: 'https://example.com/a' }],
    ['Task', { description: 'look' }], ['TodoWrite', {}], ['mcp__files__list', {}], ['Skill', {}]] as const) english(shownTool(tool, input));
  resetLangForTest();
  assert.equal(shownTool('Bash', run), '执行：run the tests');
  assert.equal(cardSummary('Read', read), '读取 notes.txt');
});

test('progress line: the hook process sends Chinese and what it is made of; the daemon says it in Heya\'s language', t => {
  t.after(() => resetLangForTest());
  const sent = progressPayload('Read', { file_path: '/srv/app/notes.txt' });
  assert.deepEqual(sent, { summary: '读取 notes.txt', kind: 'read', words: 'notes.txt' });
  assert.equal(progressSummary(sent), '读取 notes.txt', 'Chinese: the hook\'s own line, as before');
  resetLangForTest('en');
  assert.equal(progressSummary(sent), 'Read notes.txt');
  assert.equal(progressSummary(progressPayload('Bash', { description: '跑测试' })), 'Run: 跑测试');
  // Markup is taken out before the cut: a long run of it in front does not leave the English line empty.
  const marked = progressPayload('Bash', { description: '<'.repeat(120) + 'critical operation' });
  assert.equal(progressSummary(marked), 'Run: critical operation');
  // Escaped once, as the Chinese line is.
  const starred = progressPayload('Bash', { description: 'run a*b' });
  assert.deepEqual([starred.summary, progressSummary(starred)], ['执行：run a\\*b', 'Run: run a\\*b']);
  // What is redacted in the Chinese line is redacted in the words sent beside it.
  const secret = progressPayload('Bash', { description: 'curl -H "Authorization: Bearer sk-ant-api03-' + 'a'.repeat(40) + '" https://example.com' });
  assert.doesNotMatch(secret.words + progressSummary(secret), /sk-ant-api03-a{20}/);
  // A hook from before (a line only), or a kind the daemon does not know: the line as it came.
  assert.equal(progressSummary({ summary: '执行：跑测试' }), '执行：跑测试');
  assert.equal(progressSummary({ summary: '执行：跑测试', kind: 'nope', words: 'x' }), '执行：跑测试');
  assert.equal(progressSummary({}), '');
});

test('guard: built-in rule names follow the language; the App\'s sentence is not cut off the Discord line', t => {
  t.after(() => resetLangForTest());
  const guard = buildGuard({}, [], 60_000), remote = guard.rules.find(rule => rule.id === 'remote-sudo')!;
  const custom = { id: 'config:0', label: '发邮件', tool: '^Bash$', command: '^mail-use\\b', why: '会发出一封邮件' };
  assert.equal(remote.label, '远程 sudo');
  assert.deepEqual(matchGuard(guard, 'Bash', { command: 'echo $(( 1 + ' }), { id: 'unparseable', label: '命令无法解析' });
  assert.equal(ruleWhy(custom), '命中「发邮件」，会发出一封邮件');
  assert.equal(ruleEffect(custom), '会发出一封邮件');
  // A rule whose own name begins like its why loses nothing: nothing is matched against the name any more.
  const echo = { ...custom, label: '会发', why: '命中「会发」，照样整句' };
  assert.equal(ruleEffect(echo), '命中「会发」，照样整句');
  resetLangForTest('en');
  assert.equal(remote.label, 'Remote sudo');
  assert.deepEqual(matchGuard(guard, 'Bash', { command: 'echo $(( 1 + ' }), { id: 'unparseable', label: 'Unreadable command' });
  assert.equal(matchGuard(guard, 'Bash', { command: 'ssh host.example.com sudo ls' })?.id, 'remote-sudo', 'what a rule catches does not depend on the language');
  assert.equal(ruleEffect(custom), '会发出一封邮件', 'an owner\'s own why is the owner\'s words');
  english(ruleEffect({ id: 'config:1', label: 'x', tool: '^Bash$', command: 'x' } as never));
});

test('approval card: a scratch or temporary folder is named in Heya\'s language, and still counts as temporary', t => {
  t.after(() => resetLangForTest());
  const command = 'rm -rf /private/tmp/claude-501/project/session/scratchpad/out.txt';
  const zh = approvalCard('Bash', { command });
  assert.equal(zh.deletes, '要删除：临时文件（草稿目录/out.txt）');
  resetLangForTest('en');
  const en = approvalCard('Bash', { command });
  assert.equal(en.deletes, 'Delete temporary files (Scratch folder/out.txt)');
  assert.equal(en.temporary, zh.temporary); assert.equal(en.temporary, true);
  const made = approvalCard('Bash', { command: 'T=$(mktemp -d); rm -rf $T' });
  assert.equal(made.deletes, 'Delete temporary files (New temporary folder)');
});

const config = () => ({ model: { provider: 'faux', responses: ['x'] }, app: { port: 18790 },
  seats: { cc: { adapter: 'claude', label: 'claude', private: true, cost: 'paid' } },
  seatRoles: { write: [], review: [], draft: [] }, agent: { seat: 'cc', runtime: 'hc', hcBin: '/fake/herdr-core' } });
function home(t: { after(fn: () => void): void }): string {
  const dir = mkdtempSync(join(tmpdir(), 'heya-l10n-accounts-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'config.json'), JSON.stringify(config()));
  return dir;
}
const label = (dir: string, name: string) => JSON.parse(readFileSync(join(dir, 'config.json'), 'utf8')).accounts[name].label;

test('accounts: `heya account` (an AI reads it) stays Chinese in any language; Heya\'s page gets its own', async t => {
  t.after(() => resetLangForTest());
  resetLangForTest('en');
  // The command's side: no words given, Chinese, though Heya shows English.
  const cli = home(t);
  assert.equal(addAccount(cli, { name: 'claude', kind: 'claude' }), '加好了 Claude 账号 claude（用这台 Claude Code 的登录）');
  assert.equal(label(cli, 'claude'), 'Claude 订阅');
  assert.equal(renameAccount(cli, 'claude', '工作'), 'claude 改叫 工作');
  assert.throws(() => removeAccount(cli, 'nobody'), (error: unknown) => error instanceof AccountError && error.code === 'not-found' && error.message === '没有叫 nobody 的账号');
  assert.throws(() => addAccount(cli, { name: 'claude', kind: 'claude' }), /已经有叫 claude 的账号/);
  assert.equal(removeAccount(cli, 'claude'), '删掉了 claude');
  // Heya's side: the same functions with Heya's words, and the same codes.
  const app = home(t), en = sayIn('en');
  assert.equal(addAccount(app, { name: 'claude', kind: 'claude' }, en), 'Added Claude account claude (using Claude Code’s sign-in on this Mac)');
  assert.equal(label(app, 'claude'), 'Claude Subscription');
  assert.throws(() => addAccount(app, { name: 'claude', kind: 'claude' }, en), (error: unknown) => error instanceof AccountError && error.code === 'exists' && !/\p{Script=Han}/u.test(error.message));
  assert.throws(() => addAccount(app, { name: 'Bad Name', kind: 'claude' }, en), (error: unknown) => error instanceof AccountError && error.code === 'invalid' && !/\p{Script=Han}/u.test(error.message));
  english(renameAccount(app, 'claude', 'Work', en)); english(removeAccount(app, 'claude', en));
  // One Claude a Mac, in Heya's words (the route takes Claude only as this Mac's sign-in, #1270).
  addAccount(app, { name: 'claude', kind: 'claude' }, en);
  assert.throws(() => addAccount(app, { name: 'claude-2', kind: 'claude' }, en), (error: unknown) => error instanceof AccountError && error.code === 'claude-taken' && !/\p{Script=Han}/u.test(error.message));
  assert.throws(() => addAccount(app, { name: 'claude-2', kind: 'claude' }), /一台 Mac 只能接一个 Claude 账号，暂不支持多个/);
  removeAccount(app, 'claude', en);
  // Through the route Heya calls.
  // No real CLI is asked (a Claude without local checks this Mac's sign-in): Claude Code not found.
  const api = new AccountsApi({ heyaHome: app, repoRoot: '/unused', changed() {}, restarting: () => false, log() {}, now: () => 1,
    detect: localCliDetector(async () => ({ code: 127, stdout: '' })) });
  t.after(() => api.stop());
  const call = async (request: Partial<AppRequest>, body: Record<string, unknown> | undefined) => {
    let got: { status: number; data: { error?: string; message?: string; name?: string } } | undefined;
    await api.handle(request as AppRequest, body, { json(status: number, data: never) { got = { status, data }; }, error(status: number, error: string) { got = { status, data: { error } }; } } as unknown as AppResponse);
    return got!;
  };
  // A bare Claude config is refused; its words follow the language.
  const bare = await call({ method: 'POST', pathname: '/api/accounts' }, { kind: 'claude' });
  assert.deepEqual([bare.status, bare.data.error], [400, 'claude-local-only']); english(bare.data.message!);
  resetLangForTest();
  const zh = await call({ method: 'POST', pathname: '/api/accounts' }, { kind: 'claude' });
  assert.equal(zh.data.message, '先在终端登录 Claude Code，再到设置里加入');
});

test('team pick: a default lane is marked, so Heya need not read the reason; its words follow the language', t => {
  t.after(() => resetLangForTest());
  const input = { kind: null, policy: defaultPolicy(), roster: { sources: [], models: [] }, dispatchOff: false };
  const rule = { id: 1, revision: 1, kind: '写代码', lane: 'review' as const, seats: ['qoder'], origin: 'typed' as const, uses: 0, lastUsedAt: null, updatedAt: 1 };
  const ruled = { ...input, kind: '写代码', policy: { ...defaultPolicy(), rules: [rule] } };
  assert.deepEqual(pickTeam(input).why.lanes.write, { seat: null, reason: '没判出是什么活，用默认分工', byDefault: true });
  assert.deepEqual(pickTeam(ruled).why.lanes.review, { seat: null, reason: '按你的「写代码」规则', byRule: true });
  resetLangForTest('en');
  const lane = pickTeam(input).why.lanes.write;
  assert.equal(lane.byDefault, true); assert.equal(lane.reason, 'Could not tell what kind of work this is. Using Default roles');
  const review = pickTeam(ruled).why.lanes.review;
  assert.equal(review.byRule, true); assert.equal(review.byDefault, undefined); english(review.reason.replace('写代码', ''));
  // Not a default lane: named by the owner, or handing work over is off.
  assert.equal(pickTeam({ ...input, named: { write: 'codex' } }).why.lanes.write.byDefault, undefined);
  assert.equal(pickTeam({ ...input, dispatchOff: true }).why.lanes.write.byDefault, undefined);
});

test('rule uses: counted from the lane\'s mark in any language, and from the Chinese reason of a pick made before', t => {
  const dir = mkdtempSync(join(tmpdir(), 'heya-l10n-rules-')), store = new Store(join(dir, 'heya.db'));
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }); resetLangForTest(); });
  store.db.prepare("INSERT INTO team_rules(kind,lane,seats,origin,uses,updatedAt) VALUES ('写代码','review','[\"qoder\"]','typed',0,1)").run();
  const uses = () => Number(store.db.prepare('SELECT uses FROM team_rules').get()!.uses);
  const start = (lane: Record<string, unknown>) => createAgentTask(store, { title: 'T', cwd: '/tmp', kind: 'claude', model: null, effort: null, outlet: 'app',
    pick: JSON.stringify({ kind: '写代码', by: 'rule', lanes: { review: { seat: 'qoder', ...lane } } }) } as never, () => 'P', 1000);
  resetLangForTest('en');
  start({ reason: 'Following your “写代码” rule', byRule: true }); assert.equal(uses(), 1, 'an English pick counts by its mark');
  start({ reason: '按你的「写代码」规则' }); assert.equal(uses(), 2, 'a pick from before the mark counts by its Chinese reason');
  start({ reason: 'Using the AI you chose' }); assert.equal(uses(), 2, 'a lane that did not follow the rule does not count');
});

test('admission: code tells the refusals apart; a model reads Chinese, Heya its own language', t => {
  t.after(() => resetLangForTest());
  resetLangForTest('en');
  const refused = admitAi('ghost', { store: undefined as never, roster: { sources: [], models: [] } });
  assert.deepEqual(refused, { ok: false, code: 'missing', reason: '没有这个 AI' });
  for (const code of ['missing', 'paused', 'locked'] as const) english(admissionWords(code));
  resetLangForTest();
  assert.equal(admissionWords('paused'), '已暂停'); assert.equal(admissionWords('missing'), '没有这个 AI');
});

test('locked task: the title Heya shows follows the language; the one the main session reads does not', t => {
  t.after(() => resetLangForTest());
  assert.equal(lockedStandIn(), '锁定任务');
  resetLangForTest('en');
  assert.equal(lockedStandIn(), 'Locked Task'); assert.equal(LOCKED_TITLE, '（锁定任务）');
  assert.equal(sayIn('en').taskLockedNumbered(7), 'Locked Task #7'); assert.equal(sayIn('zh-Hans').taskLockedNumbered(7), '锁定任务 #7');
});
