// Borrowing what only the computer a task came from has (docs/design/computers.md「借用本机独有的东西」):
// its phone, browser sign-ins, texts, password vault, clipboard, a file of it. The task, running
// here for that computer, runs `heya borrow <能力> -- <命令…>`; the command runs there, judged by
// that computer's own guard (a card in the owner's Heya when it asks), and only its output comes
// back. Secrets always asks; files also asks for sensitive requested/real paths or a matching/missing guard,
// within readable()'s path and size limits. A fixed list: each capability is a few named tools, never a shell.
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { isAbsolute, join, resolve, sep } from 'node:path';
import type { Store } from '../store/index.ts';
import { matchGuard, type GuardFile } from '../agent/guard.ts';
import { APP_OUTLET } from '../channels/outlet.ts';
import { peerMachine, PEER } from './machine.ts';
import type { PeerReply } from './routes.ts';

export const BORROW_TOOLS: Record<string, readonly string[]> = {
  chrome: ['chrome-use'], iphone: ['iphone-use'], sms: ['message-use'], secrets: ['1pass-use'], clipboard: ['cliplog', 'pbpaste'], files: ['read'],
};
const LABEL: Record<string, string> = { chrome: '浏览器', iphone: '手机', sms: '短信', secrets: '密码库', clipboard: '剪贴板', files: '文件' };
// Vault access always needs the owner's approval; files also checks sensitive paths below.
const ALWAYS_ASK = new Set(['secrets']);
// The hook socket carries a megabyte each way.
export const OUTPUT_MAX = 512 * 1024;
const RUN_MS = 5 * 60_000;
export const WAIT_MS = 10 * 60_000;
// Places never read for another computer, whatever the owner allows.
export const PRIVATE = ['.ssh', '.heya', '.gnupg', 'Library/Keychains', '.config/op', 'Library/Application Support/1Password'];
// Readable only with the owner's approval, matched against requested and real paths relative to home.
export const SENSITIVE = ['.aws', '.azure', '.config/gcloud', '.config/gh', '.docker/config.json', '.kube',
  '.netrc', '.npmrc', '.pypirc', '.git-credentials', '.zsh_history', '.bash_history', '.claude', '.codex', '.config/claude',
  'Library/Cookies', 'Library/Safari', 'Library/Messages', 'Library/Mail', 'Library/Application Support/Google/Chrome',
  'Library/Application Support/Firefox', 'Library/Application Support/Microsoft Edge', 'Library/Application Support/BraveSoftware'];

export type BorrowResult = { code: number; stdout: string; stderr: string; encoding?: 'base64'; truncated?: boolean };
export type Run = (file: string, args: string[], timeoutMs: number, cwd: string) => Promise<BorrowResult>;

// The other computer names no file of this one except through `files` (codex-sol: `chrome-use upload
// <selector> ~/.ssh/id` sent a private key out): no argument that is, or sets an option to, a local path.
export const localPath = (arg: string) => /^(?:\/|~|file:|\.{1,2}(?:\/|$))/i.test(arg) || /=(?:\/|~|file:|\.{1,2}\/)/i.test(arg) || arg.includes('/../');
// Subcommands that move files between this computer and a page, or reach its browser profile.
const CHROME_REFUSED = new Set(['upload', 'download', 'downloads', 'install', 'profile', 'cookies', 'storage', 'state', 'pdf', 'har', 'trace', 'record']);

export const shown = (argv: readonly string[]) => argv.map(a => /^[\w@%+=:,./-]+$/.test(a) ? a : `'${a.replace(/'/g, `'\\''`)}'`).join(' ');
const clip = (text: string) => text.length > OUTPUT_MAX ? { text: text.slice(0, OUTPUT_MAX), cut: true } : { text, cut: false };

const run: Run = (file, args, timeoutMs, cwd) => new Promise(resolve => {
  execFile(file, args, { cwd, timeout: timeoutMs, maxBuffer: 4 * OUTPUT_MAX, encoding: 'utf8' }, (error, stdout, stderr) => {
    const out = clip(String(stdout ?? '')), err = clip(String(stderr ?? ''));
    const code = error ? (typeof (error as { code?: unknown }).code === 'number' ? (error as { code: number }).code : 127) : 0;
    resolve({ code, stdout: out.text, stderr: err.text || (error && !stderr ? error.message : ''), ...(out.cut ? { truncated: true } : {}) });
  });
});

// Check both names, case-insensitively: a listed request may link to an ordinary target, or the reverse.
function listed(path: string, real: string, home: string, entries: readonly string[]): boolean {
  const root = realpathSync.native(home), requested = resolve(path);
  const candidates = [[real, root], [requested, resolve(home)], [requested, root]] as const;
  return candidates.some(([file, base]) => {
    if (!file.toLowerCase().startsWith(base.toLowerCase() + sep)) return false;
    const rel = file.slice(base.length + 1).toLowerCase();
    return entries.some(p => rel === p.toLowerCase() || rel.startsWith(p.toLowerCase() + '/'));
  });
}

// A file of this computer's, for `files`: under the owner's home, not a private place, small.
export function readable(path: string, home = homedir()): string | undefined {
  if (!isAbsolute(path) || path.includes('\0')) return;
  let real: string;
  try { real = realpathSync.native(path); } catch { return; }
  const root = realpathSync.native(home);
  if (!real.toLowerCase().startsWith(root.toLowerCase() + sep)) return;
  if (listed(path, real, home, PRIVATE)) return;
  try { const stat = statSync(real); if (!stat.isFile() || stat.size > OUTPUT_MAX * 0.7) return; } catch { return; }
  return real;
}

export type DeskDeps = {
  store: Store; now: () => number;
  guard: () => GuardFile | undefined;
  run?: Run; home?: string; pollMs?: number; waitMs?: number; log?: (line: string) => void;
};

// Where the task came from: POST /api/computer/borrow.
export class BorrowDesk {
  private readonly deps: DeskDeps;
  constructor(deps: DeskDeps) { this.deps = deps; }

  async handle(from: string, body: unknown, signal?: AbortSignal): Promise<PeerReply> {
    const { store, now } = this.deps;
    const b = body as { task?: unknown; capability?: unknown; argv?: unknown };
    const capability = typeof b?.capability === 'string' ? b.capability : '';
    const argv = Array.isArray(b?.argv) && b.argv.length >= 1 && b.argv.length <= 64
      && b.argv.every(a => typeof a === 'string' && a.length <= 4096 && !a.includes('\0')) ? b.argv as string[] : undefined;
    if (!Number.isSafeInteger(b?.task) || !BORROW_TOOLS[capability] || !argv) return { status: 400, body: { error: 'invalid' } };
    if (!BORROW_TOOLS[capability]!.includes(argv[0]!)) return { status: 403, body: { error: 'tool', allowed: BORROW_TOOLS[capability] } };
    if (capability !== 'files' && argv.slice(1).some(localPath)) return { status: 403, body: { error: 'path' } };
    if (capability === 'chrome' && argv.slice(1).some(arg => CHROME_REFUSED.has(arg))) return { status: 403, body: { error: 'subcommand' } };
    const task = store.agentTask(b.task as number);
    // Only the computer the task went to borrows for it, while it is open.
    if (!task || task.machine !== peerMachine(from) || (task.status !== 'running' && task.status !== 'idle')) return { status: 403, body: { error: 'task' } };
    const home = this.deps.home ?? homedir();
    const file = capability === 'files' && argv.length === 2 ? readable(argv[1]!, home) : undefined;
    // A file it could never read is refused before any card: approving would not change the answer.
    if (capability === 'files' && !file) return { status: 200, body: { error: 'file' } };
    const sensitive = file !== undefined && listed(argv[1]!, file, home, SENSITIVE);
    const command = shown(argv);
    const guard = this.deps.guard();
    const match: { id: string; label?: string } | undefined = guard ? matchGuard(guard, 'Bash', { command }) : { id: 'no-guard' };
    if (match || ALWAYS_ASK.has(capability) || sensitive) {
      const answer = await this.ask(from, task.id, capability, command, match?.label, signal);
      if (answer !== 'approved') return { status: 200, body: { error: answer } };
    }
    this.deps.log?.(JSON.stringify({ event: 'computer-borrow', from: from.slice(0, 8), task: task.id, capability, tool: argv[0] }));
    if (capability === 'files') {
      // Keep the approved real target; recheck limits after waiting and reject a replaced symlink.
      if (!file || readable(file, home) !== file) return { status: 200, body: { error: 'file' } };
      return { status: 200, body: { code: 0, stdout: readFileSync(file).toString('base64'), stderr: '', encoding: 'base64' } satisfies BorrowResult };
    }
    // In an empty directory of its own: a relative path it writes lands there and goes with it.
    const cwd = mkdtempSync(join(tmpdir(), 'heya-borrow-'));
    try { return { status: 200, body: await (this.deps.run ?? run)(argv[0]!, argv.slice(1), RUN_MS, cwd) }; }
    finally { rmSync(cwd, { recursive: true, force: true }); }
  }

  // A card on the task in Heya; waits for the owner's answer, a while at most.
  private async ask(from: string, task: number, capability: string, command: string, rule: string | undefined, signal?: AbortSignal): Promise<string> {
    const { store, now } = this.deps;
    const wait = this.deps.waitMs ?? WAIT_MS;
    const callId = `${PEER}${from}:${task}:borrow-${randomBytes(8).toString('hex')}`;
    const card = store.createApproval(callId, 'Bash', { command }, APP_OUTLET, wait, now(), undefined,
      { summary: `任务要借用这台的${LABEL[capability]}`, why: `任务在另一台电脑上跑，这一步要在这台执行${rule ? `（${rule}）` : ''}，结果会传给那台。`, command });
    const until = now() + wait;
    while (!signal?.aborted && now() < until) {
      const status = store.approval(card.id)?.status;
      if (status === 'approved') { store.prepare("UPDATE approvals SET status='used' WHERE id=? AND status='approved'").run(card.id); return 'approved'; }
      if (status && status !== 'pending') return 'rejected';
      await new Promise(resolve => setTimeout(resolve, this.deps.pollMs ?? 1_000));
    }
    const rows = store.prepare("SELECT id, status FROM approvals WHERE id=? AND status='pending'").all(card.id) as { id: string; status: string }[];
    if (rows.length) { store.prepare("UPDATE approvals SET status='expired' WHERE id=?").run(card.id); store.endApprovals(rows, 'expired', 'system', now()); }
    return 'timeout';
  }
}

// Where the task runs: the hook server's `borrow`, for a session of a hosted task.
export async function borrowForTask(store: Store, taskId: number, payload: Record<string, unknown>,
  call: (origin: string, body: object, timeoutMs: number) => Promise<{ status: number; body: unknown }>): Promise<{ ok: true; result: BorrowResult } | { ok: false; error: string; allowed?: readonly string[] }> {
  let row: { origin: string; originTask: number } | undefined;
  try { row = store.prepare('SELECT origin, originTask FROM computer_hosted WHERE task=?').get(taskId) as typeof row; } catch { row = undefined; }
  if (!row) return { ok: false, error: 'not-moved' };
  const capability = String(payload.capability ?? ''), argv = payload.argv;
  if (!BORROW_TOOLS[capability]) return { ok: false, error: 'capability', allowed: Object.keys(BORROW_TOOLS) };
  let reply;
  try { reply = await call(row.origin, { task: row.originTask, capability, argv }, WAIT_MS + RUN_MS + 60_000); }
  catch { return { ok: false, error: 'unreachable' }; }
  const body = reply.body as Partial<BorrowResult> & { error?: string; allowed?: string[] };
  if (reply.status !== 200 || body?.error) return { ok: false, error: body?.error ?? `http-${reply.status}`, ...(body?.allowed ? { allowed: body.allowed } : {}) };
  return { ok: true, result: { code: Number(body.code ?? 1), stdout: String(body.stdout ?? ''), stderr: String(body.stderr ?? ''),
    ...(body.encoding === 'base64' ? { encoding: 'base64' as const } : {}), ...(body.truncated ? { truncated: true } : {}) } };
}
