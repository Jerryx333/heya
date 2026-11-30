import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test, { type TestContext } from 'node:test';
import { AlreadyRunningError } from '../src/daemon/lock.ts';
import { hashWindowsTool } from '../src/platform/windows-tool-bindings.ts';
import { windowsSetupConversation, windowsSetupPhase, type SetupEvidence } from '../src/setup/windows-setup-evidence.ts';
import { applyWindowsSetupAccount, probeWindowsSetupAccount, windowsSetupAccountFingerprint } from '../src/setup/windows-setup-account.ts';
import { AgentSessionManager } from '../src/agent/session.ts';
import { alignWindowsMainSession, bindActiveConfig } from '../src/agents/compat.ts';
import { codexApiConfig } from '../src/agent/api.ts';
import { accountApi } from '../src/config/accounts.ts';
import { readTeam } from '../src/agents/team.ts';
import { initializeAgentChoices } from '../src/agents/initialize.ts';
import { validateProviders } from '../src/config/providers.ts';
import { mergeProviderBindings, updateProviderPicks } from '../src/providers/binding-migration.ts';
import { keyCommand } from '../src/providers/keychain.ts';
import { Store } from '../src/store/index.ts';
import { addAccount, type Raw } from '../src/setup/account.ts';
import { init } from '../src/setup/init.ts';
import { readConfig } from '../src/config/index.ts';
import { windowsPercentPathIssue } from '../src/platform/windows-setup-paths.ts';
import type { WindowsSetupState } from '../src/platform/windows-tool-bindings.ts';
import { prepareWindowsClaudeOnboarding, windowsClaudeConfigPublish } from '../src/setup/windows-claude-onboarding.ts';
import { windowsHcEnv } from '../src/platform/windows-hc.ts';
import { withWindowsSetupLock } from '../src/setup/windows-setup.ts';
import { validateWindowsReleases, windowsToolReleases } from '../src/setup/windows-tool-releases.ts';
import { extractCheckedWindowsTool, minimumWindowsTool, probeExecutable } from '../src/setup/windows-tool-setup.ts';

function temporary(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'heya-windows-first-run-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

test('Windows Claude 首次引导保留配置字段和文件权限', t => {
  const profile = temporary(t);
  const path = join(profile, '.claude.json');
  writeFileSync(path, '{"theme":"dark","projects":{"a":{"trusted":false}},"counter":9007199254740993,"hasCompletedOnboarding":false}');
  if (process.platform !== 'win32') chmodSync(path, 0o640);
  prepareWindowsClaudeOnboarding({ USERPROFILE: profile });
  const saved = readFileSync(path, 'utf8');
  const { counter, ...fields } = JSON.parse(saved);
  assert.deepEqual(fields, { theme: 'dark', projects: { a: { trusted: false } }, hasCompletedOnboarding: true });
  assert.match(saved, /9007199254740993/);
  if (process.platform !== 'win32') assert.equal(statSync(path).mode & 0o777, 0o640);
});

test('Windows 普通账号更新 Claude 配置只读取和写入 DACL', () => {
  assert.match(windowsClaudeConfigPublish, /AccessControlSections\]::Access/);
  assert.match(windowsClaudeConfigPublish, /GetAccessControl\(\$access\)/);
  assert.match(windowsClaudeConfigPublish, /SetSecurityDescriptorSddlForm\(\$dacl, \$access\)/);
  assert.match(windowsClaudeConfigPublish, /\$target\.SetAccessControl\(\$acl\)/);
  assert.doesNotMatch(windowsClaudeConfigPublish, /\b(?:Get-Acl|Set-Acl)\b|::(?:Audit|All|Owner|Group)\b/);
  assert.match(windowsClaudeConfigPublish, /GetBaseException\(\)/);
});

test('Windows Claude 首次引导已为 true 时保留文件原样', t => {
  const profile = temporary(t);
  const path = join(profile, '.claude.json');
  const original = '{"hasCompletedOnboarding":true}';
  writeFileSync(path, original);
  const before = statSync(path);
  prepareWindowsClaudeOnboarding({ USERPROFILE: profile });
  assert.equal(readFileSync(path, 'utf8'), original);
  assert.equal(statSync(path).mtimeMs, before.mtimeMs);
  assert.equal(statSync(path).ino, before.ino);
});

test('Windows Claude 首次引导拒绝无法解析或非对象的配置', t => {
  const profile = temporary(t);
  const path = join(profile, '.claude.json');
  for (const original of ['{broken', 'null', '[]', 'true']) {
    writeFileSync(path, original);
    assert.throws(() => prepareWindowsClaudeOnboarding({ USERPROFILE: profile }), /配置无法读取/);
    assert.equal(readFileSync(path, 'utf8'), original);
  }
});

test('Windows Claude 首次引导为全新用户创建私有配置文件', t => {
  const profile = temporary(t);
  const path = join(profile, '.claude.json');
  prepareWindowsClaudeOnboarding({ USERPROFILE: profile });
  assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), { hasCompletedOnboarding: true });
  if (process.platform !== 'win32') assert.equal(statSync(path).mode & 0o777, 0o600);
});

test('Windows Claude 首次引导与 hc 使用同一个配置目录覆盖值', t => {
  const profile = temporary(t);
  const override = join(profile, '自定义 配置');
  const env = windowsHcEnv({ USERPROFILE: profile, claude_config_dir: override }, {});
  assert.equal(env.CLAUDE_CONFIG_DIR, override);
  prepareWindowsClaudeOnboarding(env);
  assert.deepEqual(JSON.parse(readFileSync(join(override, '.claude.json'), 'utf8')), { hasCompletedOnboarding: true });
  assert.equal(existsSync(join(profile, '.claude.json')), false);
});

test('Windows 普通账号在进程重启及活跃版本切换后仍能读取云会话', {
  skip: process.platform !== 'win32',
}, t => {
  const local = temporary(t);
  const root = join(local, 'Heya');
  mkdirSync(root);
  const active = join(root, 'active.json');
  const cli = new URL('../src/setup/windows-desktop-credentials.ts', import.meta.url).href;
  const command = (verb: string, input?: string) => spawnSync(process.execPath, [
    '--input-type=module', '-e',
    'const { windowsDesktopCredentials } = await import(process.argv[1]); ' +
      'process.exitCode = windowsDesktopCredentials(process.argv[2], "cloud.json");',
    cli, verb,
  ], {
    env: { ...process.env, LOCALAPPDATA: local, HEYA_AGENT_TOKEN: '' }, input,
    encoding: 'utf8', timeout: 120_000, windowsHide: true,
  });
  writeFileSync(active, '{"active":"version-1"}');
  assert.equal(command('read').status, 3);
  const session = '{"account":"test-account","device":"test-device"}';
  assert.equal(command('write', session).status, 0);
  writeFileSync(active, '{"active":"version-2"}');
  const restored = command('read');
  assert.equal(restored.status, 0);
  assert.equal(restored.stdout, session);
  assert.equal(command('delete').status, 0);
  assert.equal(command('read').status, 3);
});

test('Windows 引导以当次探测逐级判定，前置丢失时回到对应阶段', () => {
  const evidence: SetupEvidence = { tools: false, initialized: false, background: false, paired: false, account: false, round: false };
  const phases = ['check', 'tools-ready', 'initialized', 'background-ready', 'desktop-paired', 'account-ready', 'first-round-complete'];
  for (const [index, key] of (Object.keys(evidence) as (keyof SetupEvidence)[]).entries()) {
    assert.equal(windowsSetupPhase(evidence), phases[index]);
    evidence[key] = true;
  }
  assert.equal(windowsSetupPhase(evidence), 'first-round-complete');
  assert.equal(windowsSetupPhase({ ...evidence, background: false }), 'initialized');
  assert.equal(windowsSetupPhase({ ...evidence, account: false, round: false }), 'desktop-paired');
});

test('Windows 固定发行清单拒绝缺失摘要、非 HTTPS 和越界解包入口', () => {
  validateWindowsReleases();
  for (const override of [{ sha256: '' }, { url: 'http://registry.npmjs.org/codex.tgz' }, { executable: '../codex.exe' }]) {
    assert.throws(() => validateWindowsReleases({ ...windowsToolReleases, codex: { ...windowsToolReleases.codex, ...override } }), /清单无效/);
  }
});

test('Windows 下载散列不符时不解包，匹配时才调用解包器', async t => {
  const directory = temporary(t);
  const archive = join(directory, 'archive');
  writeFileSync(archive, 'download bytes');
  const signal = new AbortController().signal;
  let extractions = 0;
  const extract = () => { extractions++; };
  await assert.rejects(extractCheckedWindowsTool(archive, directory, windowsToolReleases.hc, signal, extract), /SHA-256 不匹配/);
  assert.equal(extractions, 0);
  await extractCheckedWindowsTool(archive, directory, { ...windowsToolReleases.hc, sha256: hashWindowsTool(archive) }, signal, extract);
  assert.equal(extractions, 1);
});

test('Windows 工具探测绑定现有原生程序，拒绝旧 Codex、预发行版本和 npm shim', () => {
  const path = String.raw`C:\Users\有 空格#()\codex.exe`;
  const canonical = String.raw`C:\Users\有 空格#()\工具\codex.exe`;
  const hash = 'a'.repeat(64);
  const deps = { realpath: () => canonical, native: () => true, version: () => '0.165.0', hash: () => hash };
  assert.deepEqual(probeExecutable(path, minimumWindowsTool.codex, deps).binding, { path: canonical, version: '0.165.0', sha256: hash });
  for (const version of ['0.164.9', '0.165.0-beta.1']) {
    assert.equal(probeExecutable(path, minimumWindowsTool.codex, { ...deps, version: () => version }).reason, 'too-old');
  }
  assert.equal(probeExecutable(path.replace('.exe', '.cmd'), minimumWindowsTool.codex, {
    ...deps, version: () => assert.fail('不能执行 npm shim'),
  }).reason, 'non-native');
});

test('Windows 引导同 SID 跨 HEYA_HOME 共用写锁，失败后可重入', async t => {
  const root = temporary(t), sid = 'S-1-5-21-1';
  await assert.rejects(withWindowsSetupLock(root, sid, async check => {
    check();
    await assert.rejects(withWindowsSetupLock(root, sid, async () => assert.fail('第二个写入者')), AlreadyRunningError);
    throw new Error('中途退出');
  }), /中途退出/);
  assert.equal(await withWindowsSetupLock(root, sid, async check => { check(); return 1; }), 1);
});

test('Windows 首轮需要已配对设备、已确认的请求及同一请求真实送出的标记回复', t => {
  const root = temporary(t);
  const db = new DatabaseSync(join(root, 'heya.db'));
  t.after(() => db.close());
  db.exec(`CREATE TABLE app_devices(status, pairingId);
    CREATE TABLE conversation_events(id, key, kind, outlet, requestId, text, data);
    CREATE TABLE agent_requests(requestId, logical, destination, status, promptId);
    CREATE TABLE outbox(replyTo, toUser, status, sourceReplyId);
    INSERT INTO app_devices VALUES ('active', 1);
    INSERT INTO conversation_events VALUES (1,'in:app:test','in','app','app:test','请回复 [marker]',NULL);
    INSERT INTO agent_requests VALUES ('app:test','main','app','answered','prompt-test');
    INSERT INTO outbox VALUES ('app:other','app','sent','agent:reply');
    INSERT INTO conversation_events VALUES (2,'out:agent:reply','out','app',NULL,'[marker]','{"type":"reply"}');`);
  assert.deepEqual(windowsSetupConversation(root, '[marker]'), { paired: true, round: false });
  db.exec("UPDATE outbox SET replyTo='app:test',status='pending'");
  assert.deepEqual(windowsSetupConversation(root, '[marker]'), { paired: true, round: false });
  db.exec("UPDATE outbox SET status='sent'");
  assert.deepEqual(windowsSetupConversation(root, '[marker]'), { paired: true, round: true });
  db.exec("UPDATE app_devices SET status='revoked'");
  assert.deepEqual(windowsSetupConversation(root, '[marker]'), { paired: false, round: false });
});

test('Windows 相关路径含百分号有明确原因，工具在执行和散列前拒绝', () => {
  const path = String.raw`C:\Users\%USERNAME%\codex.exe`;
  const safe = String.raw`C:\Users\有 空格#()\codex.exe`;
  assert.match(windowsPercentPathIssue(safe, [path]) ?? '', /路径含 % 暂不支持.*展开百分号变量/);
  const deps = {
    realpath: () => path, native: () => assert.fail('不检查或执行被拒绝的程序'),
    version: () => assert.fail(), hash: () => assert.fail(),
  };
  assert.equal(probeExecutable(path, minimumWindowsTool.codex, deps).reason, 'path-percent');
  assert.equal(probeExecutable(safe, minimumWindowsTool.codex, deps).reason, 'path-percent');
});

test('Windows 受管 Git 使用带 bin/bash.exe 的 PortableGit 制品', () => {
  const release = windowsToolReleases.git;
  assert.match(release.url, /PortableGit-2\.56\.1-64-bit\.7z\.exe$/);
  assert.equal(release.bash, 'bin/bash.exe');
  assert.equal(release.executable, 'cmd/git.exe');
});

test('Windows 候选账号探测先隔离验证，自动关闭联网搜索仅重试一次，显式应用才切主导', t => {
  const home = temporary(t);
  init(home, { agent: 'codex', home });
  const key = 'fake-windows-probe-token';
  addAccount(home, { name: 'candidate', kind: 'api', agent: 'codex', baseUrl: 'https://relay.example.test', smallModel: 'relay-test', key });
  addAccount(home, { name: 'other', kind: 'api', agent: 'codex', baseUrl: 'https://other.example.test', smallModel: 'relay-test', key });
  const configPath = join(home, 'config.json'), original = readFileSync(configPath, 'utf8');
  const expectedMain = readConfig(home).agent;
  const state: WindowsSetupState = { schema: 1, sid: 'S-1-5-21-1', marker: '[old]',
    bindings: { codex: { path: 'codex.exe', version: '0.165.0', sha256: 'a'.repeat(64) } } };
  const catalog = readConfig(home).agents!;
  const [agent, def] = Object.entries(catalog).find(([, value]) => Object.values(value.accounts).some(row => row.credential === 'candidate'))!;
  const [id, row] = Object.entries(def.accounts).find(([, item]) => item.credential === 'candidate')!;
  const choice = `${agent}/${id}:${encodeURIComponent(row.models[0]!.id)}`;
  const check = () => {};
  assert.throws(() => applyWindowsSetupAccount(home, choice, state, check), /先成功验证/);
  const retrySettings: (boolean | undefined)[] = [];
  const probe = (_home: string, candidate: Parameters<NonNullable<Parameters<typeof probeWindowsSetupAccount>[4]>>[1]) => {
    assert.equal(candidate.credential, 'candidate');
    assert.deepEqual(readConfig(home).agent, expectedMain);
    assert.equal(readFileSync(configPath, 'utf8'), original);
    assert.ok(candidate.account?.kind === 'api');
    retrySettings.push(candidate.account.webSearch);
  };
  assert.throws(() => probeWindowsSetupAccount(home, choice, state, check, (...args) => {
    probe(args[0], args[1]); return 'web-search-rejected';
  }), /重试后仍失败/);
  assert.deepEqual(retrySettings.splice(0), [undefined, false]);
  assert.equal(readFileSync(configPath, 'utf8'), original);
  assert.equal(state.accountProof, undefined);
  const result = probeWindowsSetupAccount(home, choice, state, check, (...args) => {
    probe(args[0], args[1]); return retrySettings.length === 1 ? 'web-search-rejected' : 'ok';
  });
  assert.deepEqual(retrySettings, [undefined, false]);
  assert.deepEqual(result, { candidate: choice, webSearchDisabled: true });
  assert.equal(readConfig(home).agent?.account, expectedMain?.account);
  const accounts = readConfig(home).accounts!;
  assert.equal(accounts.candidate?.kind === 'api' && accounts.candidate.webSearch, false);
  assert.equal(accounts.other?.kind === 'api' && accounts.other.webSearch, undefined);
  assert.doesNotMatch(readFileSync(configPath, 'utf8') + JSON.stringify(result), new RegExp(key));
  const testedConfig = readFileSync(configPath, 'utf8');
  writeFileSync(configPath, testedConfig + '\n');
  assert.throws(() => applyWindowsSetupAccount(home, choice, state, check), /先成功验证/);
  assert.equal(readConfig(home).agent?.account, expectedMain?.account);
  writeFileSync(configPath, testedConfig);
  applyWindowsSetupAccount(home, choice, state, check);
  assert.equal(readConfig(home).agent?.account, 'candidate');
  assert.equal(state.pendingAccount, undefined);
});

test('Windows 应用 Claude 主导先准备首次配置，损坏时不切换账号', t => {
  const home = temporary(t);
  const profile = temporary(t);
  const path = join(profile, '.claude.json');
  const previous = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = profile;
  t.after(() => {
    if (previous === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = previous;
  });
  init(home, { agent: 'codex', home });
  addAccount(home, { name: 'candidate', kind: 'api', agent: 'claude', baseUrl: 'https://relay.example.test', smallModel: 'relay-test', key: 'fake-claude-key' });
  const state: WindowsSetupState = { schema: 1, sid: 'S-1-5-21-1', marker: '[old]',
    bindings: { claude: { path: 'claude.exe', version: '2.1.295', sha256: 'a'.repeat(64) } } };
  const catalog = readConfig(home).agents!;
  const [agent, def] = Object.entries(catalog).find(([, value]) => Object.values(value.accounts).some(row => row.credential === 'candidate'))!;
  const [id, row] = Object.entries(def.accounts).find(([, item]) => item.credential === 'candidate')!;
  const choice = `${agent}/${id}:${encodeURIComponent(row.models[0]!.id)}`;
  const check = () => {};
  probeWindowsSetupAccount(home, choice, state, check, () => 'ok');
  assert.equal(existsSync(path), false);
  writeFileSync(path, 'null');
  assert.throws(() => applyWindowsSetupAccount(home, choice, state, check), /配置无法读取/);
  assert.equal(readConfig(home).agent?.kind, 'codex');
  assert.equal(readFileSync(path, 'utf8'), 'null');
  rmSync(path);
  applyWindowsSetupAccount(home, choice, state, check);
  assert.equal(readConfig(home).agent?.kind, 'claude');
  assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), { hasCompletedOnboarding: true });
});

test('Windows 引导验证并应用 Codex DeepSeek 的明确模型', t => {
  const home = temporary(t);
  init(home, { agent: 'codex', home });
  addAccount(home, { name: 'deepseek', kind: 'api', agent: 'codex', baseUrl: 'https://api.deepseek.com/v1',
    smallModel: 'deepseek-flash', key: 'fake-deepseek-probe-token' });
  const config = readConfig(home);
  const [agent, def] = Object.entries(config.agents!).find(([, value]) => Object.values(value.accounts).some(row => row.credential === 'deepseek'))!;
  const [id, row] = Object.entries(def.accounts).find(([, item]) => item.credential === 'deepseek')!;
  assert.deepEqual(row.models.map(model => model.id), ['deepseek-flash']);
  const choice = `${agent}/${id}:deepseek-flash`;
  const state: WindowsSetupState = { schema: 1, sid: 'S-1-5-21-1', marker: '[old]',
    bindings: { codex: { path: 'codex.exe', version: '0.165.0', sha256: 'a'.repeat(64) } } };
  const check = () => {};
  const proof = probeWindowsSetupAccount(home, choice, state, check, (_home, candidate) => {
    assert.equal(candidate.model, 'deepseek-flash');
    assert.ok(!codexApiConfig(accountApi(candidate.account)!, undefined, candidate.model).some(arg => arg.startsWith('model=')));
    return 'ok';
  });
  assert.equal(proof.candidate, choice);
  applyWindowsSetupAccount(home, choice, state, check);
  const active = readConfig(home);
  assert.equal(active.agent?.account, 'deepseek');
  assert.equal(active.agent?.model, 'deepseek-flash');
});

test('Windows 首轮只显示同一试发消息的模型服务失败', t => {
  const root = temporary(t);
  const db = new DatabaseSync(join(root, 'heya.db'));
  t.after(() => db.close());
  db.exec(`CREATE TABLE app_devices(status, pairingId);
    CREATE TABLE conversation_events(id, key, kind, outlet, requestId, text, data);
    CREATE TABLE agent_requests(requestId, logical, destination, status, promptId, uncertainReason, uncertainSource);
    CREATE TABLE outbox(replyTo, toUser, status, sourceReplyId);
    INSERT INTO app_devices VALUES ('active', 1);
    INSERT INTO conversation_events VALUES (1,'in:app:first','in','app','app:first','请回复 [marker]',NULL);
    INSERT INTO conversation_events VALUES (2,'out:agent:failed','out','app',NULL,'模型服务拒绝了过多请求（429）','{"type":"notice"}');
    INSERT INTO conversation_events VALUES (3,'in:app:retry','in','app','app:retry','请回复 [marker]',NULL);
    INSERT INTO agent_requests VALUES ('app:first','main','app','uncertain','one','execution','agent:failed');
    INSERT INTO agent_requests VALUES ('app:retry','main','app','sent','two',NULL,NULL);`);
  assert.deepEqual(windowsSetupConversation(root, '[marker]', 'first'), { paired: true, round: false, failure: 'rate-limit' });
  assert.deepEqual(windowsSetupConversation(root, '[marker]', 'retry'), { paired: true, round: false });
  assert.deepEqual(windowsSetupConversation(root, '[other]', 'first'), { paired: true, round: false });
});

test('覆盖安装保留已完成的 Windows 首次引导', t => {
  const home = temporary(t);
  const diagnosis = process.env.HEYA_TEST_614_DIAGNOSIS;
  const path = join(home, 'config.json');
  const before = diagnosis ? readFileSync(join(diagnosis, 'config-迁移前.json')) : '{"providers":{"old":{},"deepseek":{}}}';
  const after = diagnosis ? readFileSync(join(diagnosis, 'config-迁移后.json')) : '{"providers":{"deepseek":{}}}';
  const candidate = { kind: 'codex' as const, credential: 'api-2' };
  const state: WindowsSetupState = { schema: 1, sid: 'test', marker: '[heya-setup:' + 'a'.repeat(32) + ']',
    bindings: { codex: { path: 'C:\\codex.exe', version: '1', sha256: 'a'.repeat(64) } } };
  writeFileSync(path, before);
  state.accountProof = windowsSetupAccountFingerprint(home, candidate, state);
  writeFileSync(path, after);
  const account = state.accountProof === windowsSetupAccountFingerprint(home, candidate, state);
  assert.equal(account, false);
  const evidence = { tools: true, initialized: true, background: true, paired: true, account };
  assert.equal(windowsSetupPhase({ ...evidence, round: false }), 'desktop-paired');
  assert.equal(windowsSetupPhase({ ...evidence, round: true }), 'first-round-complete');
});

function reportedMainChoices(home: string) {
  // Three diagnostic snapshots, with machine paths, key commands and the duplicate UID removed.
  const snapshots = JSON.parse(readFileSync(new URL('./fixtures/windows-main-choice-619.json', import.meta.url), 'utf8')) as
    Record<'before' | 'after' | 'onboarded', Raw>;
  return (stage: keyof typeof snapshots) => {
    const raw = structuredClone(snapshots[stage]);
    for (const account of Object.values(raw.accounts!)) if (typeof account.provider === 'string') account.apiKeyCommand = keyCommand(account.provider);
    writeFileSync(join(home, 'config.json'), JSON.stringify(raw));
    return raw;
  };
}

const codexDeepSeek = 'codex/api-2:%40default';
const oldClaudeDeepSeek = 'claude-code/api-3:deepseek-flash';
const claudeDeepSeek = 'claude-code/api:deepseek-flash';

test('merging a provider re-points the main choice and both session seats', t => {
  const home = temporary(t);
  const write = reportedMainChoices(home);
  initializeAgentChoices(home, write('before'));
  const store = new Store(join(home, 'heya.db'));
  t.after(() => store.close());
  store.prepare("UPDATE agent_choice SET value=? WHERE key='main'").run(oldClaudeDeepSeek);
  const session = store.createAgentSession({ logical: 'main', kind: 'claude', seat: oldClaudeDeepSeek,
    agentName: 'old-claude', cwd: home, tokenHash: 'a'.repeat(64) }, 1);
  store.setAgentSessionOptions(session.id, { pendingSeat: 'claude-code/api-3:deepseek-v4-pro', pendingAction: 'new' });

  const raw = write('after');
  assert.equal(mergeProviderBindings(raw, validateProviders(raw.providers)!), true);
  assert.deepEqual(raw.agents, write('onboarded').agents);
  updateProviderPicks(store, readConfig(home).agents!);
  assert.equal(store.prepare("SELECT value FROM agent_choice WHERE key='main'").get()?.value, claudeDeepSeek);
  const migrated = store.latestAgentSession('main');
  assert.deepEqual([migrated?.kind, migrated?.seat, migrated?.pendingSeat, migrated?.pendingAction],
    ['claude', claudeDeepSeek, 'claude-code/api:deepseek-v4-pro', 'new']);
  assert.equal(readConfig(home).agent?.account, 'api');
  updateProviderPicks(store, readConfig(home).agents!);
  assert.deepEqual(store.latestAgentSession('main'), migrated);
});

for (const ended of [false, true]) test(`reselecting Codex DeepSeek replaces the stale Claude seat (ended=${ended})`, t => {
  const home = temporary(t);
  const write = reportedMainChoices(home);
  initializeAgentChoices(home, write('onboarded'));
  const store = new Store(join(home, 'heya.db'));
  t.after(() => store.close());
  store.prepare("UPDATE agent_choice SET value=? WHERE key='main'").run(codexDeepSeek);
  const session = store.createAgentSession({ logical: 'main', kind: 'claude', seat: claudeDeepSeek,
    agentName: 'old-claude', cwd: home, tokenHash: 'a'.repeat(64) }, 1);
  if (ended) store.setAgentSessionStatus(session.id, 'ended', 2);
  const state: WindowsSetupState = { schema: 1, sid: 'S-1-5-21-1', marker: '[old]',
    bindings: { codex: { path: 'codex.exe', version: '0.165.0', sha256: 'a'.repeat(64) } } };
  probeWindowsSetupAccount(home, codexDeepSeek, state, () => {}, (_home, candidate) => {
    assert.deepEqual([candidate.kind, candidate.credential], ['codex', 'api-2']);
    return 'ok';
  });
  applyWindowsSetupAccount(home, codexDeepSeek, state, () => {});
  const config = readConfig(home);
  assert.deepEqual([config.agent?.kind, config.agent?.account], ['codex', 'api-2']);
  assert.equal(readTeam(store, config.agents!).main.account, 'api-2');
  if (!ended) assert.equal(store.currentAgentSession('main')?.pendingAction, 'new');
  assert.equal(store.previousAgentOptions('main')?.seat, codexDeepSeek);
});

for (const busy of ['restart', 'queued-switch', 'fallback', 'fallback-action', 'in-flight'] as const) {
  test(`Windows startup preserves main session work: ${busy}`, t => {
    const home = temporary(t);
    const store = new Store(join(home, 'heya.db'));
    t.after(() => store.close());
    const session = store.createAgentSession({ logical: 'main', kind: 'claude', seat: claudeDeepSeek,
      agentName: 'old-claude', cwd: home, tokenHash: 'a'.repeat(64) });
    if (busy === 'restart') store.setAgentSessionOptions(session.id, { pendingAction: 'restart' });
    if (busy === 'queued-switch') store.setAgentSessionOptions(session.id, { pendingSeat: claudeDeepSeek });
    if (busy === 'fallback') store.setAgentFallback('main', { seat: codexDeepSeek });
    if (busy === 'fallback-action') store.setAgentSessionOptions(session.id, { pendingAction: 'fallback' });
    if (busy === 'in-flight') {
      store.enqueueAgentRequest({ requestId: 'test-turn', logical: 'main', destination: 'owner', replyTo: 'test-turn', content: 'test' });
      store.transitionAgentRequests(['test-turn'], 'sending', { batchId: 'test-batch', sessionRow: session.id });
    }
    const before = store.latestAgentSession('main');
    alignWindowsMainSession(store, codexDeepSeek, 'codex');
    assert.deepEqual(store.latestAgentSession('main'), before);
  });
}

test('Windows setup ignores stale main-choice revisions', t => {
  const home = temporary(t);
  const store = new Store(join(home, 'heya.db'));
  t.after(() => store.close());
  store.prepare("INSERT INTO agent_choice(key,value,rev) VALUES('main',?,2)").run(codexDeepSeek);
  const session = store.createAgentSession({ logical: 'main', kind: 'claude', seat: claudeDeepSeek,
    agentName: 'old-claude', cwd: home, tokenHash: 'a'.repeat(64) });
  alignWindowsMainSession(store, codexDeepSeek, 'codex', '1');
  assert.equal(store.latestAgentSession('main')?.pendingSeat, null);
  alignWindowsMainSession(store, codexDeepSeek, 'codex', '2');
  assert.equal(store.latestAgentSession('main')?.pendingSeat, codexDeepSeek);
  assert.equal(store.latestAgentSession('main')?.id, session.id);
});

test('Windows restart without reopening setup launches Codex on the saved DeepSeek seat', async t => {
  const home = temporary(t);
  const write = reportedMainChoices(home);
  initializeAgentChoices(home, write('onboarded'));
  const store = new Store(join(home, 'heya.db'));
  t.after(() => store.close());
  store.prepare("UPDATE agent_choice SET value=? WHERE key='main'").run(codexDeepSeek);
  const old = store.createAgentSession({ logical: 'main', kind: 'claude', seat: 'claude-code/api:%40default',
    agentName: 'old-claude', cwd: home, tokenHash: 'a'.repeat(64) }, 1);
  const config = readConfig(home);
  bindActiveConfig(store, config, true);
  const rotating = store.currentAgentSession('main')!;
  assert.deepEqual([rotating.id, rotating.kind, rotating.pendingAction, rotating.pendingSeat], [old.id, 'claude', 'new', codexDeepSeek]);

  const starts: string[] = [];
  const sessions = new AgentSessionManager({
    home, store, windows: true, config: config.agent!, accounts: config.accounts, seats: config.seats,
    repoRoot: home, userSkillsDir: home, userSettingsPath: join(home, 'user-settings.json'),
    approvalTtlMs: 5000, now: () => 2, log: () => {}, context: () => ({}), ingest: () => {}, notice: () => {},
    herdr: {
      createWorkspace: async () => ({ workspaceId: 'workspace', paneId: 'pane', terminalId: 'terminal' }),
      paneTerminal: async () => undefined,
      closeWorkspace: async () => {},
      getAgent: async () => ({ agent_status: 'idle', pane_id: 'pane' }),
      readAgent: async () => '',
      startClaude: async () => assert.fail('the selected Codex seat must never start Claude Code'),
      startCodex: async options => {
        starts.push(options.name);
        assert.ok(options.config.some(arg => arg.includes('https://api.deepseek.com/v1')));
        assert.equal(options.resumeSessionId, undefined);
        return { status: 'ready', agent: { agent_status: 'idle', pane_id: options.paneId } };
      },
    },
  });
  await sessions.end(rotating);
  await sessions.ensure('main');
  const ready = await sessions.ensure('main');
  assert.equal(ready.state, 'ready');
  if (ready.state !== 'ready') assert.fail('Codex did not become ready');
  assert.deepEqual([ready.session.kind, ready.session.seat, starts.length], ['codex', codexDeepSeek, 1]);
});
