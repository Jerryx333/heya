import { appEngine } from '../../agents/app-registry.ts';
import { appConnectors, connectorAccounts, connectors } from '../../agents/connectors.ts';
import { addToolAccount } from '../../setup/tool-account.ts';
import { commands, isWindows } from '../../platform/index.ts';
import { say } from '../../l10n/index.ts';
// Heya's AI 账号 page: the accounts of this Mac; mobile operations are explicitly allowlisted.
//   GET    /api/accounts                    the accounts, the sign-in going on, whether heya waits to restart
//   POST   /api/accounts                    {kind, label?, agent?, baseUrl?, smallModel?, key?}: a Claude or a relay
//                                           account at once; a ChatGPT one once codex signed in (202, then GET)
//   POST   /api/accounts/<name>/login       a ChatGPT account signs in again (202)
//   POST   /api/accounts/<name>/(disable|enable)
//   POST   /api/accounts/<name>/rename  {label}: what it is called
//   DELETE /api/accounts/<name>
//   POST   /api/dispatch/install            downloads what dispatch needs (src/seats/runtime.ts; 202, then GET)
// A ChatGPT sign-in is `codex login` with the account's own CODEX_HOME: codex opens the
// browser and waits; one that does not finish leaves no account behind. Every change goes
// through src/setup/account.ts (the whole config checked first) and then `changed()`: heya
// restarts once nothing would be cut off. A relay's key is never logged or sent back.
import { jsonObject } from './input.ts';
import { detectLocalClis } from '../../setup/local-cli.ts';
import { login } from '../../agent/cli-watch.ts';
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { codexHome } from '../../config/accounts.ts';
import { readConfig, type Config } from '../../config/index.ts';
import { AccountError, accountsView, addAccount, checkLabel, discardCodexHome, freeName, prepareCodexHome, renameAccount, removeAccount, setAccountDisabled } from '../../setup/account.ts';
import { planSeats } from '../../seats/plan.ts';
import { dispatchReady, DispatchInstallError, installDispatch } from '../../seats/runtime.ts';
import type { AppRequest, AppResponse } from './http.ts';

export const ACCOUNT_ACTIONS = ['login', 'disable', 'enable', 'rename'] as const;
const ITEM = new RegExp(`^/api/accounts/([a-z0-9][a-z0-9-]{0,31})(?:/(${ACCOUNT_ACTIONS.join('|')}))?$`);
export const ACCOUNTS_REMOTE = {
  routes: ['GET /api/accounts', 'DELETE /api/accounts/:name', 'POST /api/accounts/:name/rename'],
  localKinds: ['claude', 'chatgpt'],
  localKeys: ['kind', 'local', 'label'],
  apiKeys: ['kind', 'agent', 'baseUrl', 'smallModel', 'webSearch', 'key', 'label'],
};
const INSTALL = '/api/dispatch/install';
// How long adding this Mac's CLI waits for it to answer: within the 30 seconds Heya gives a request.
const DETECT_BUDGET_MS = 20_000;
export const accountsRoute = (method: string, pathname: string): boolean => pathname === '/api/accounts' ? method === 'GET' || method === 'POST'
  : pathname === INSTALL ? method === 'POST' : ITEM.test(pathname) && (ITEM.exec(pathname)![2] ? method === 'POST' : method === 'DELETE');
// Deny by default, including unimplemented login/logout/callback paths.  permits
// API-key addition for signed active phones, using the same storage path as local Heya.
export function accountsLocalOnly(request: Pick<AppRequest, 'method' | 'pathname' | 'body'>): boolean {
  const { method, pathname } = request;
  if (pathname === INSTALL) return true;
  if (pathname !== '/api/accounts' && !pathname.startsWith('/api/accounts/')) return false;
  if (pathname === '/api/accounts') {
    if (ACCOUNTS_REMOTE.routes.includes(`${method} ${pathname}`)) return false;
    const body = jsonObject(request.body);
    const local = body?.local === true && ACCOUNTS_REMOTE.localKinds.includes(String(body.kind))
      && Object.keys(body).every(key => ACCOUNTS_REMOTE.localKeys.includes(key));
    const api = body?.kind === 'api'
      && Object.keys(body).every(key => ACCOUNTS_REMOTE.apiKeys.includes(key));
    return !(method === 'POST' && (local || api));
  }
  const item = ITEM.exec(pathname);
  return !item || !ACCOUNTS_REMOTE.routes.includes(`${method} /api/accounts/:name${item[2] ? '/' + item[2] : ''}`);
}
const LOGIN_MS = 10 * 60_000;
const STATUS: Record<string, number> = { 'not-found': 404, 'in-use': 409, 'claude-taken': 409, exists: 409, 'local-taken': 409, busy: 409 };

// Runs `codex login` with this environment; resolves to its exit code (killed at the deadline
// or when the signal aborts: the daemon stopping).
export type LoginRun = (env: Record<string, string>, timeoutMs: number, signal: AbortSignal) => Promise<number>;
export const codexLogin: LoginRun = (env, timeoutMs, signal) => new Promise(resolve => {
  const child = spawn('codex', ['login'], { env: { ...process.env, ...env }, stdio: 'ignore' });
  const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
  signal.addEventListener('abort', () => child.kill('SIGKILL'), { once: true });
  child.on('error', () => { clearTimeout(timer); resolve(127); });
  child.on('exit', code => { clearTimeout(timer); resolve(code ?? 1); });
});

export type AccountsDeps = { heyaHome: string; changed(): void; restarting(): boolean; log(line: string): void; now(): number; login?: LoginRun;
  // Where Heya's engine is (the aiw it carries); install: the download (tests: a fake one).
  repoRoot: string; detect?: typeof detectLocalClis; detectBudgetMs?: number; install?: typeof installDispatch;
  // Whether pi is on this Mac, asked as a login shell would find it; tests answer it themselves.
  findPi?: (heyaHome: string) => Promise<boolean>;
  // Installed: the open main session starts again on its next message, with dispatch (codex-sol).
  installed?(): void };
// What dispatch needs here: needed once the accounts make two seats, until it is installed.
type Dispatch = { needed: boolean; ready: boolean; state: 'idle' | 'running' | 'failed'; done: number; total: number; error?: string };
type Login = { name: string; again: boolean; state: 'running' | 'failed' | 'done'; at: number };

export class AccountsApi {
  private signIn: Login | undefined;
  private abort: AbortController | undefined;
  private installAbort: AbortController | undefined;
  private stopped = false;
  private installing: Omit<Dispatch, 'needed' | 'ready'> = { state: 'idle', done: 0, total: 0 };
  private readonly deps: AccountsDeps;
  constructor(deps: AccountsDeps) { this.deps = deps; }

  // Settles once a sign-in is over (tests wait on it).
  pending: Promise<void> = Promise.resolve();
  // A sign-in going on: the daemon waits for it before restarting (codex-sol).
  private toolTests = 0;
  signingIn(): boolean { return this.toolTests > 0 || this.signIn?.state === 'running' || this.installing.state === 'running'; }
  private dispatch(): Dispatch {
    const { heyaHome, repoRoot } = this.deps, ready = dispatchReady(heyaHome, repoRoot);
    let raw: Record<string, unknown> = {};
    try { raw = JSON.parse(readFileSync(join(heyaHome, 'config.json'), 'utf8')) as Record<string, unknown>; } catch { /* no config: nothing to plan */ }
    const hasTool = connectors.some(c => connectorAccounts(raw.agents as Config['agents'], c).length > 0);
    const hasApp = !ready && appEngine(repoRoot) && appConnectors.some(c => existsSync(c.app!.bundle));
    return { needed: !ready && (planSeats(raw) !== undefined || hasTool || !!hasApp), ready, ...this.installing };
  }
  // The daemon stopping: the sign-in ends now, and one that would have added an account leaves nothing.
  // After it nothing changes: the daemon is on its way out (codex-sol).
  stop(): void {
    this.stopped = true;
    // A download cut short leaves nothing (installDispatch); the next start can try again.
    this.installAbort?.abort();
    const signIn = this.signIn;
    if (signIn?.state !== 'running') return;
    signIn.state = 'failed';
    this.abort?.abort();
    if (!signIn.again) { try { discardCodexHome(this.deps.heyaHome, signIn.name, say()); } catch { /* the config could not be read */ } }
  }

  async handle(request: AppRequest, body: Record<string, unknown> | undefined, response: AppResponse): Promise<void> {
    const { heyaHome } = this.deps;
    try {
      if (request.pathname === '/api/accounts' && request.method === 'GET') {
        const local = await (this.deps.detect ?? detectLocalClis)(heyaHome);
        response.json(200, { ...accountsView(heyaHome, say()), local, login: this.signIn ?? null, restarting: this.deps.restarting(), dispatch: this.dispatch() }); return;
      }
      if (this.stopped) throw new AccountError('busy', say().accountStopping);
      if (request.pathname === INSTALL) { this.install(body, response); return; }
      if (request.pathname === '/api/accounts') { await this.add(body, response); return; }
      const [, name, action] = ITEM.exec(request.pathname)!;
      if (action === 'rename') {
        if (!body || Object.keys(body).join() !== 'label' || typeof body.label !== 'string') { response.error(400, 'invalid'); return; }
        const message = renameAccount(heyaHome, name!, body.label, say());
        // Only Heya and `heya account list` show it: nothing to restart for.
        this.deps.log(`app accounts rename name=${name}`);
        response.json(200, { name, message }); return;
      }
      if (body && Object.keys(body).length) { response.error(400, 'invalid'); return; }
      if (action === 'login') { this.login(name!, true, response); return; }
      if (this.signIn?.state === 'running' && this.signIn.name === name) throw new AccountError('busy', say().accountSigningIn(name));
      const message = action ? setAccountDisabled(heyaHome, name!, action === 'disable', say()) : removeAccount(heyaHome, name!, say());
      this.deps.log(`app accounts ${action ?? 'remove'} name=${name}`);
      if (!action) this.deps.changed();
      response.json(200, { name, message });
    } catch (error) {
      if (!(error instanceof AccountError)) throw error;
      response.json(STATUS[error.code] ?? 400, { error: error.code, message: error.message });
    }
  }

  private async add(body: Record<string, unknown> | undefined, response: AppResponse): Promise<void> {
    if (body?.kind === 'tool') {
      if (typeof body.tool !== 'string' || body.label !== undefined && typeof body.label !== 'string'
        || Object.keys(body).some(key => !['kind', 'tool', 'label'].includes(key))) { response.error(400, 'invalid'); return; }
      this.toolTests++;
      let name: string;
      try { name = await addToolAccount(this.deps.heyaHome, body.tool, body.label, undefined, () => this.stopped, this.deps.repoRoot); }
      finally { this.toolTests--; }
      this.deps.changed();
      response.json(200, { name });
      return;
    }
    const fields = ['kind', 'label', 'agent', 'baseUrl', 'smallModel', 'webSearch', 'key', 'local'];
    if (!body || Object.keys(body).some(key => !fields.includes(key)) || Object.entries(body).some(([key, value]) => typeof value !== ((key === 'local' || key === 'webSearch') ? 'boolean' : 'string'))) { response.error(400, 'invalid'); return; }
    const { local, webSearch, ...strings } = body;
    const input: { key?: string; agent?: string; baseUrl?: string; label?: string; smallModel?: string; webSearch?: boolean } = { ...strings as Record<string, string>, ...(webSearch === undefined ? {} : { webSearch: webSearch as boolean }) }, kind = strings.kind as string;
    if (webSearch !== undefined && kind !== 'api') { response.error(400, 'invalid'); return; }
    // An older Heya's Claude button sends no `local` ( re-review): taken the same way, this Mac's sign-in checked;
    // only what fails says claude-local-only.
    const bare = kind === 'claude' && local === undefined;
    if (local === true || bare) {
      if ((kind !== 'chatgpt' && kind !== 'claude') || Object.keys(body).some(key => !['kind', 'label', 'local'].includes(key))) { response.error(400, 'invalid'); return; }
      // Only this CLI, within 20 seconds (Heya gives a request 30): past that it is not known, refused as
      // signed out below; the probe goes on and its answer is cached for the next try.
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<undefined>(resolve => { timer = setTimeout(resolve, this.deps.detectBudgetMs ?? DETECT_BUDGET_MS, undefined); });
      const rows = await Promise.race([(this.deps.detect ?? detectLocalClis)(this.deps.heyaHome, kind), late]).finally(() => clearTimeout(timer));
      const found = rows?.find(row => row.kind === kind);
      const refusal = rows === undefined ? ['signed-out', say().accountCliSignedOut] // not known in time
        : !found?.found ? ['cli-missing', say().accountCliMissing]
        : !found.version ? ['version-unknown', say().accountCliVersionUnknown]
        : found.tooOld ? ['too-old', say().accountCliTooOld(found.minVersion)]
        : found.signedIn !== true ? ['signed-out', say().accountCliSignedOut] : undefined;
      if (refusal) { response.json(400, bare ? { error: 'claude-local-only', message: say().accountClaudeLocalOnly } : { error: refusal[0], message: refusal[1] }); return; }
      if (this.stopped) throw new AccountError('busy', say().accountStopping);
      const name = freeName(this.deps.heyaHome, kind, say());
      const message = addAccount(this.deps.heyaHome, { ...input, name, kind, local: true }, say());
      this.deps.changed();
      response.json(200, { name, message }); return;
    }
    if (kind === 'chatgpt') {
      if (input.key !== undefined || input.agent !== undefined || input.baseUrl !== undefined) { response.error(400, 'invalid'); return; }
      // A name it cannot take is refused before the sign-in, not after it (codex-sol).
      const label = input.label === undefined || !input.label.trim() ? undefined : checkLabel(input.label, say());
      this.login(freeName(this.deps.heyaHome, 'chatgpt', say()), false, response, label); return;
    }
    // Claude only as this Mac's own Claude Code sign-in, checked above (local: true, or no `local` from an older Heya);
    // local: false is refused, nothing written.
    if (kind === 'claude') { response.json(400, { error: 'claude-local-only', message: say().accountClaudeLocalOnly }); return; }
    if (kind !== 'api') { response.error(400, 'invalid'); return; }
    if (input.agent === 'pi' && !input.smallModel?.trim()) throw new AccountError('invalid', say().accountPiModel);
    if (input.agent === 'pi' && !await (this.deps.findPi ?? findPi)(this.deps.heyaHome)) {
      response.json(400, { error: 'cli-missing', message: say().accountPiMissing }); return;
    }
    const name = freeName(this.deps.heyaHome, kind, say());
    const message = addAccount(this.deps.heyaHome, { ...input, name, kind }, say());
    this.deps.log(`app accounts add kind=${kind} name=${name}`);
    this.deps.changed();
    response.json(200, { name, message });
  }

  // Once, on the friend's word; it goes on after the response (202). Installed, heya restarts
  // when idle: its seats are then made from the accounts.
  private install(body: Record<string, unknown> | undefined, response: AppResponse): void {
    if (body && Object.keys(body).length) { response.error(400, 'invalid'); return; }
    const { heyaHome, repoRoot } = this.deps;
    if (this.installing.state === 'running') throw new AccountError('busy', say().accountDispatchInstalling);
    if (dispatchReady(heyaHome, repoRoot)) throw new AccountError('exists', say().accountDispatchInstalled);
    const installing: AccountsApi['installing'] = { state: 'running', done: 0, total: 0 };
    this.installing = installing;
    this.deps.log('app dispatch install');
    const abort = new AbortController();
    this.installAbort = abort;
    this.pending = (this.deps.install ?? installDispatch)({ heyaHome, repoRoot, signal: abort.signal, progress: (done, total) => { installing.done = done; installing.total = total; } }).then(() => {
      installing.state = 'idle';
      this.deps.log('app dispatch install done');
      this.deps.installed?.();
      this.deps.changed();
    }, (error: unknown) => {
      installing.state = 'failed';
      installing.error = error instanceof DispatchInstallError ? error.message : say().accountDispatchFailed;
      this.deps.log(`app dispatch install failed code=${error instanceof DispatchInstallError ? error.code : 'error'}`);
    });
    response.json(202, {});
  }

  // One sign-in at a time; it goes on after the response (202), the page reads how it went.
  private login(name: string, again: boolean, response: AppResponse, label?: string): void {
    const { heyaHome } = this.deps;
    if (this.signIn?.state === 'running') throw new AccountError('busy', say().accountLoginBusy);
    let home: string;
    if (again) {
      const found = accountsView(heyaHome).accounts.find(item => item.name === name);
      if (!found) throw new AccountError('not-found', say().accountMissing(name));
      if (found.kind !== 'chatgpt') throw new AccountError('kind', say().accountNoLogin(name));
      if (found.local) throw new AccountError('local-login', say().accountLocalLogin);
      // Where its sessions run: its own home, or this Mac's ~/.codex when it has none.
      const account = readConfig(heyaHome).accounts?.[name];
      home = codexHome(account?.kind === 'chatgpt' ? account.home : undefined);
    } else home = prepareCodexHome(heyaHome, name);
    const signIn: Login = { name, again, state: 'running', at: this.deps.now() };
    this.signIn = signIn;
    this.deps.log(`app accounts login name=${name} again=${again}`);
    const abort = new AbortController();
    this.abort = abort;
    this.pending = (this.deps.login ?? codexLogin)({ CODEX_HOME: home }, LOGIN_MS, abort.signal).then(code => {
      if (abort.signal.aborted) return;
      const ok = code === 0 && existsSync(join(home, 'auth.json'));
      if (ok && !again) { addAccount(heyaHome, { name, kind: 'chatgpt', ...(label ? { label } : {}) }, say()); this.deps.changed(); }
      if (!ok && !again) discardCodexHome(heyaHome, name);
      signIn.state = ok ? 'done' : 'failed';
      this.deps.log(`app accounts login name=${name} ${signIn.state}`);
    }).catch(() => {
      if (abort.signal.aborted) return;
      if (!again) { try { discardCodexHome(heyaHome, name); } catch { /* the config could not be read: the page says it failed */ } }
      signIn.state = 'failed';
    });
    response.json(202, { name });
  }
}

// pi is found as aiw will start it: from a login shell's PATH.
async function findPi(heyaHome: string): Promise<boolean> {
  try {
    if (isWindows) return commands.findExecutable('pi') !== undefined;
    const where = await login('/usr/bin/which', ['pi'], heyaHome, 10_000);
    return where.code === 0 && where.stdout.trim() !== '';
  } catch { return false; }
}
