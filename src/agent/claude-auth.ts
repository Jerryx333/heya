import { windowsBoundTool } from '../platform/windows-tool-bindings.ts';
import { commands, isWindows, heyaStateHome } from '../platform/index.ts';
import { say } from '../l10n/index.ts';
// Claude out of order (decision「Claude 掉登录/订阅到期的防护」): a lost login
// or a used-up quota stops every Claude session at once. heya starts Claude with the
// owner's long-lived token (claude setup-token, kept in the login keychain), moves
// a turn that failed this way to the fallback seat, shows a red bar in Heya until
// Claude answers again, and reminds the owner before the token runs out.
import { execFile } from 'node:child_process';
import { mkdirSync, readFileSync, statSync } from 'node:fs';
import { atomicWritePrivate } from '../store/atomic.ts';
import { join } from 'node:path';
import { loginShell, shellQuote } from '../security/shell.ts';
import type { AgentAlert } from '../store/index.ts';

export type ClaudeFault = AgentAlert['kind'];
const AUTH = /not logged in|login expired|failed to authenticate|oauth (?:access )?token|invalid api key|authentication|\b401\b|please run \/login/i;
const QUOTA = /usage limit|limit reached|hit your limit|out of (?:extra )?usage|credit balance|subscription|billing|quota|resets? (?:at|in)|\b429\b/i;
// A StopFailure's error type and Claude's words for it: a login that failed or a
// quota used up; anything else (overload, a too long context) is not ours to fix.
export function claudeFault(kind: string, detail: string): ClaudeFault | undefined {
  if (kind === 'authentication_failed' || (kind !== 'rate_limit' && kind !== 'billing_error' && AUTH.test(detail))) return 'auth';
  if (kind === 'billing_error' || kind === 'rate_limit' || QUOTA.test(detail)) return 'quota';
  return undefined;
}

// When the token from `heya claude-token set` runs out: no secret, only the date.
export type TokenRecord = { expires: string; setAt: number };
export const TOKEN_FILE = 'claude-token.json';
export const TOKEN_WARN_DAYS = 14;
const DAY = 86_400_000;
export function readTokenRecord(home: string): TokenRecord | undefined {
  try {
    const value = JSON.parse(readFileSync(join(home, TOKEN_FILE), 'utf8')) as Partial<TokenRecord>;
    return typeof value.expires === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value.expires) && typeof value.setAt === 'number'
      ? { expires: value.expires, setAt: value.setAt } : undefined;
  } catch { return undefined; }
}
export function writeTokenRecord(home: string, record: TokenRecord): void {
  mkdirSync(home, { recursive: true, mode: 0o700 });
  atomicWritePrivate(join(home, TOKEN_FILE), `${JSON.stringify(record)}\n`);
}
// Changes when the owner stores a new token: a probe goes at once.
export function tokenStamp(home: string): number | undefined {
  try { return statSync(join(home, TOKEN_FILE)).mtimeMs; } catch { return undefined; }
}
// Whole days left until the token's expiry date (local midnight), negative once past.
export function tokenDaysLeft(record: TokenRecord, now: number): number {
  const [year, month, day] = record.expires.split('-').map(Number) as [number, number, number];
  const end = new Date(year, month - 1, day).getTime();
  const today = new Date(now); today.setHours(0, 0, 0, 0);
  return Math.round((end - today.getTime()) / DAY);
}
// A token from claude setup-token is good for a year.
export function yearFrom(now: number): string {
  const date = new Date(now);
  date.setFullYear(date.getFullYear() + 1);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

const RENEW = () => say().noticeRenewToken;
// What Heya's red bar says: the reason, then what fixes it.
export type AlertView = { key: string; level: 'error' | 'warn'; title: string; fix: string; since: number; actions?: string[] };
export function alertViews(alert: AgentAlert | undefined, token: TokenRecord | undefined, now: number, fallback?: string): AlertView[] {
  const views: AlertView[] = [];
  const then = fallback ? say().noticeFallbackReply(fallback) : say().noticeClaudeUnavailable;
  if (alert?.kind === 'auth') views.push({ key: 'claude-auth', level: 'error', since: alert.since, actions: ['copy-login', 'recheck-claude'],
    title: say().noticeClaudeAuthTitle(alert.detail ? alert.detail.split('\n')[0]!.slice(0, 120) : null),
    fix: say().noticeClaudeAuthFix(!!token, RENEW(), then) });
  else if (alert?.kind === 'quota') views.push({ key: 'claude-quota', level: 'error', since: alert.since,
    title: say().noticeClaudeQuotaTitle(alert.detail ? alert.detail.split('\n')[0]!.slice(0, 120) : null),
    fix: say().noticeClaudeQuotaFix(then) });
  if (token) {
    const left = tokenDaysLeft(token, now);
    if (left <= TOKEN_WARN_DAYS) views.push({ key: 'claude-token', level: left <= 0 ? 'error' : 'warn', since: token.setAt,
      title: left <= 0 ? say().noticeTokenExpired(token.expires) : say().noticeTokenExpiring(left, token.expires), fix: `${RENEW()}。` });
  }
  return views;
}
// The one message the owner gets when Claude stops (the bar stays until it is back).
export function alertNotice(kind: ClaudeFault, fallback?: string): string {
  const what = kind === 'auth' ? say().noticeClaudeSignedOut : say().noticeClaudeQuotaUsed;
  const fix = kind === 'auth' ? say().noticeClaudeAuthRetry(RENEW()) : say().noticeClaudeQuotaRetry;
  return say().noticeClaudeFailure(what, fallback, fix);
}
export const tokenNotice = (token: TokenRecord, left: number): string =>
  say().noticeTokenRenewal(left, token.expires, RENEW());
// /new or /seat while the main session is on its way to the fallback seat.
export const FALLBACK_BUSY = () => say().noticeFallbackBusy;

// One short Claude call with the token, to see whether Claude answers again.
// It runs in a login shell, as the sessions do, for the owner's PATH; with agent.api
//  its settings (agent/api.ts claudeApiSettings, as JSON) send it there.
export type ProbeResult = 'ok' | ClaudeFault | 'unknown';
export type Probe = (token: string | undefined) => Promise<ProbeResult>;
export function claudeProbe(cwd: string, env: NodeJS.ProcessEnv = process.env, settings?: string): Probe {
  return token => new Promise(resolve => {
    try { mkdirSync(cwd, { recursive: true, mode: 0o700 }); } catch { resolve('unknown'); return; }
    const shell = isWindows ? windowsBoundTool(heyaStateHome(), 'claude') ?? commands.findExecutable('claude') : loginShell(env);
    if (!shell) { resolve('unknown'); return; }
    const tokenEnv = token ? { CLAUDE_CODE_OAUTH_TOKEN: token } : {};
    const childEnv: NodeJS.ProcessEnv = isWindows ? { ...env, DISABLE_AUTO_UPDATE: 'true', ...tokenEnv } : { HOME: env.HOME, USER: env.USER, LANG: env.LANG ?? 'en_US.UTF-8', PATH: env.PATH, SHELL: shell, DISABLE_AUTO_UPDATE: 'true',
      ...tokenEnv };
    // The program and its arguments are quoted into the -c line: a startup file that
    // clears the positional parameters (`set --`) must not leave exec with nothing.
    const probeArgs = ['claude', '-p', 'Reply with the single word OK.', '--model', 'haiku',
      '--output-format', 'json', '--setting-sources', '', ...settings ? ['--settings', settings] : [], '--no-session-persistence', '--strict-mcp-config'];
    execFile(shell, isWindows ? probeArgs.slice(1) : ['-l', '-c', `exec ${probeArgs.map(shellQuote).join(' ')}`, 'heya-probe'],
    { cwd, env: childEnv, encoding: 'utf8', timeout: 120_000, killSignal: 'SIGKILL', maxBuffer: 1024 * 1024 }, (_error, stdout) => resolve(probeOutcome(stdout)));
  });
}
export function probeOutcome(stdout: string): ProbeResult {
  const line = stdout.trim().split('\n').reverse().find(text => text.startsWith('{'));
  let result: { is_error?: unknown; result?: unknown; api_error_status?: unknown } | undefined;
  try { result = line ? JSON.parse(line) as typeof result : undefined; } catch { result = undefined; }
  if (!result) return 'unknown';
  if (result.is_error === false) return 'ok';
  const text = typeof result.result === 'string' ? result.result : '';
  const status = result.api_error_status;
  return claudeFault(status === 401 || status === 403 ? 'authentication_failed' : status === 429 ? 'rate_limit' : 'unknown', text) ?? 'unknown';
}
