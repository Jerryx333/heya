import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { isDeepStrictEqual } from 'node:util';
import { claudeApiSettings, codexApiConfig } from '../agent/api.ts';
import { probeOutcome } from '../agent/claude-auth.ts';
import { rejectsCodexWebSearch } from '../agent/codex-web-search.ts';
import { resolveAccountPick } from '../agents/account-identity.ts';
import { writeActiveTeam } from '../agents/active-page.ts';
import { loadCatalog, parsePickKey, pickKey, validPick } from '../agents/catalog.ts';
import { alignWindowsMainSession } from '../agents/compat.ts';
import { readTeam } from '../agents/team.ts';
import { accountApi, accountEnv, type Account } from '../config/accounts.ts';
import { readConfig, type Config, type Effort } from '../config/index.ts';
import { windowsHcEnv } from '../platform/windows-hc.ts';
import { hashWindowsTool, verifyWindowsBinding, windowsBoundAgentEnv, type WindowsSetupState } from '../platform/windows-tool-bindings.ts';
import { Store } from '../store/index.ts';
import { bumpSettings } from '../store/settings-rev.ts';
import { changeConfig } from './account.ts';
import { prepareWindowsClaudeOnboarding } from './windows-claude-onboarding.ts';

type Candidate = { kind: 'claude' | 'codex'; credential?: string; account?: Account; model?: string; effort?: Effort };
type ProbeResult = 'ok' | 'failed' | 'web-search-rejected';

export function windowsSetupSelection(home: string, config: Config, key: string) {
  const cat = loadCatalog(config), supplied = parsePickKey(key);
  if (!cat || !supplied || validPick(cat, supplied, 'main')) throw new Error('Windows 引导候选账号或模型不可用');
  const pick = resolveAccountPick(cat, supplied), def = cat[pick.agent]!, row = def.accounts[pick.account]!;
  if ((def.runner !== 'claude' && def.runner !== 'codex') || row.endpoint) throw new Error('Windows 引导只验证 Claude Code 和 Codex 的订阅或 API 账号');
  const db = new DatabaseSync(join(home, 'heya.db'), { readOnly: true, timeout: 5000 });
  try {
    if ([`agent:${pick.agent}`, `account:${pick.agent}/${pick.account}`, `model:${pickKey(pick)}`, `model:${pickKey({ ...pick, effort: undefined })}`]
      .some(target => db.prepare('SELECT 1 FROM pauses WHERE target=?').get(target))) throw new Error('Windows 引导候选账号或模型已暂停');
  } finally { db.close(); }
  const candidate: Candidate = { kind: def.runner, credential: row.credential, account: row.credential ? config.accounts?.[row.credential] : undefined,
    model: pick.model === '@default' ? undefined : pick.model, effort: pick.effort };
  return { pick, candidate };
}

export function windowsSetupActiveAccount(config: Config): Candidate | undefined {
  const agent = config.agent;
  if (agent?.kind !== 'codex' && agent?.kind !== 'claude') return undefined;
  const credential = agent.seat ? config.seats?.[agent.seat]?.account : agent.account;
  return { kind: agent.kind, credential, model: agent.model, effort: agent.effort };
}

export function windowsSetupAccountFingerprint(home: string, candidate: Candidate | undefined, state: WindowsSetupState,
  configHash = hashWindowsTool(join(home, 'config.json'))): string | undefined {
  const binding = candidate && state.bindings[candidate.kind];
  if (!binding || !candidate) return undefined;
  return createHash('sha256').update(JSON.stringify([configHash, candidate.kind, candidate.credential,
    candidate.model, candidate.effort, binding.sha256, state.bindings.git?.sha256, state.bindings.git?.bash.sha256])).digest('hex');
}

function probeOnce(home: string, candidate: Candidate, state: WindowsSetupState): ProbeResult {
  const { kind, account } = candidate, binding = state.bindings[kind], api = accountApi(account);
  if (!binding) return 'failed';
  const marker = 'HEYAREADY' + randomBytes(16).toString('hex');
  const prompt = `Reply with exactly ${marker}. Do not use any tools.`;
  const boundEnv = windowsBoundAgentEnv(state.bindings, kind);
  const claudeApi = api && kind === 'claude' ? claudeApiSettings(api, candidate.model) : undefined;
  const args = kind === 'claude'
    ? ['-p', prompt, '--output-format', 'json', '--setting-sources', '', '--no-session-persistence', '--strict-mcp-config',
      '--tools', '', '--settings', JSON.stringify({
        ...claudeApi,
        env: { ...claudeApi?.env, CLAUDE_CODE_GIT_BASH_PATH: boundEnv.CLAUDE_CODE_GIT_BASH_PATH },
      }), ...(candidate.model ? ['--model', candidate.model] : []), ...(candidate.effort ? ['--effort', candidate.effort === 'ultra' ? 'max' : candidate.effort] : [])]
    : ['exec', '--skip-git-repo-check', '--ephemeral', '-s', 'read-only', '--color', 'never',
      ...(api ? codexApiConfig(api, undefined, candidate.model).flatMap(entry => ['-c', entry]) : []),
      ...(candidate.model ? ['--model', candidate.model] : []),
      ...(candidate.effort ? ['-c', 'model_reasoning_effort=' + JSON.stringify(candidate.effort)] : []), prompt];
  const result = spawnSync(verifyWindowsBinding(binding), args, {
    cwd: home, input: '', encoding: 'utf8', timeout: 60_000, maxBuffer: 1024 * 1024, windowsHide: true,
    env: windowsHcEnv(process.env, { ...accountEnv(account), ...boundEnv, HEYA_HOME: home, DISABLE_AUTO_UPDATE: 'true' }),
  });
  if (result.status !== 0) return kind === 'codex' && rejectsCodexWebSearch([result.stderr, result.stdout].join('\n')) ? 'web-search-rejected' : 'failed';
  if (kind === 'codex') return result.stdout.trim() === marker ? 'ok' : 'failed';
  if (probeOutcome(result.stdout) !== 'ok') return 'failed';
  try { return (JSON.parse(result.stdout) as { result?: string }).result?.trim() === marker ? 'ok' : 'failed'; }
  catch { return 'failed'; }
}

export function probeWindowsSetupCandidate(candidate: Candidate, run: (candidate: Candidate) => ProbeResult) {
  let result = run(candidate);
  let webSearchRetried = false;
  const account = candidate.account;
  if (result === 'web-search-rejected' && candidate.kind === 'codex' && account?.kind === 'api' && account.webSearch !== false) {
    webSearchRetried = true;
    result = run({ ...candidate, account: { ...account, webSearch: false } });
  }
  return { ok: result === 'ok', webSearchRetried };
}

export function probeWindowsSetupAccount(home: string, key: string, state: WindowsSetupState, checkWrite: () => void, run = probeOnce) {
  const configHash = () => hashWindowsTool(join(home, 'config.json'));
  const before = configHash();
  const { pick, candidate } = windowsSetupSelection(home, readConfig(home), key);
  const result = probeWindowsSetupCandidate(candidate, current => run(home, current, state));
  checkWrite();
  if (before !== configHash()) throw new Error('Windows 配置在验证期间已变化，请重新探测');
  if (!result.ok) throw new Error(result.webSearchRetried
    ? '候选账号拒绝联网搜索参数，关闭联网搜索重试后仍失败，未修改账号设置' : 'Windows 候选账号的验证请求失败');
  windowsSetupSelection(home, readConfig(home), key);
  let verifiedConfigHash = before;
  if (result.webSearchRetried) {
    const name = candidate.credential!;
    changeConfig(home, raw => {
      if (before !== configHash() || raw.accounts?.[name]?.kind !== 'api' || raw.accounts[name]?.agent !== 'codex')
        throw new Error('Windows 候选账号在验证期间已变化');
      return { ...raw, accounts: { ...raw.accounts, [name]: { ...raw.accounts[name], webSearch: false } } };
    });
    verifiedConfigHash = configHash();
    const saved = windowsSetupSelection(home, readConfig(home), key).candidate;
    if (!isDeepStrictEqual(saved, { ...candidate, account: { ...candidate.account, webSearch: false } }))
      throw new Error('Windows 候选账号在保存期间已变化，请重新探测');
  }
  if (verifiedConfigHash !== configHash()) throw new Error('Windows 配置在验证期间已变化，请重新探测');
  state.accountProof = windowsSetupAccountFingerprint(home, candidate, state, verifiedConfigHash);
  state.pendingAccount = pickKey(pick);
  state.marker = `[heya-setup:${randomBytes(16).toString('hex')}]`;
  return { candidate: pickKey(pick), webSearchDisabled: result.webSearchRetried };
}

export function applyWindowsSetupAccount(home: string, key: string, state: WindowsSetupState, checkWrite: () => void) {
  const config = readConfig(home), { pick, candidate } = windowsSetupSelection(home, config, key);
  const validateProof = () => {
    if (state.pendingAccount !== pickKey(pick) || !state.accountProof || state.accountProof !== windowsSetupAccountFingerprint(home, candidate, state))
      throw new Error('Windows 引导须先成功验证这一候选账号和模型');
    checkWrite();
  };
  validateProof();
  const store = new Store(join(home, 'heya.db'));
  try {
    store.transaction(() => {
      validateProof();
      if (candidate.kind === 'claude') prepareWindowsClaudeOnboarding();
      const rev = readTeam(store, loadCatalog(config)!).rev;
      const updated = writeActiveTeam(store, config, { rev: String(rev), main: pick });
      alignWindowsMainSession(store, pickKey(pick), candidate.kind, updated.team.rev);
      // Re-read config after the successful probe's account edit, even if main already used this pick.
      bumpSettings(store.db, Date.now(), { restart: true });
    });
  } finally { store.close(); }
  delete state.pendingAccount;
}
