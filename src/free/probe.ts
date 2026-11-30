import { localProcesses } from '../platform/index.ts';
// `heya free probe`: the first-run guide's「试一下」for a free source. Not one
// question: Claude Code, with the session's own settings (through the bridge, on the free
// model), does a real file task in a practice folder, and the files are checked after,
// not its word. Only Read, Edit and Write, inside that folder; no hooks, no MCP, nothing
// kept. Prints one line of JSON: {"ok":true,"dir":…} or {"ok":false,"why":…}.
import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readConfig } from '../config/index.ts';
import { claudeApiSettings } from '../agent/api.ts';
import { killGroup } from '../plugins/process.ts';
import { loginShell, shellQuote } from '../security/shell.ts';
import { say } from '../l10n/index.ts';

export const PROBE_LINE = 'Heya 已接通';
export const probedPath = (heyaHome: string) => join(heyaHome, 'free', 'probe-ok');
export type ProbeResult = { ok: true; dir: string } | { ok: false; why: string };
export type ProbeRun = (args: string[], cwd: string, prompt: string, timeoutMs: number) => Promise<{ code: number | null; out: string }>;

export function probeArgs(settings: Record<string, unknown>, model: string): string[] {
  return ['-p', '--tools', 'Read,Edit,Write', '--allowedTools', 'Read,Edit,Write', '--permission-mode', 'acceptEdits', '--no-session-persistence',
    '--output-format', 'text', '--setting-sources', '', '--strict-mcp-config', '--settings', JSON.stringify({ disableAllHooks: true, ...settings }), '--model', model];
}

// Through a login shell, as the sessions find claude (~/.local/bin for friends). The
// program is quoted into the -c line, as in hc/once: `set --` in a startup file must not
// leave exec with nothing.
const runClaude: ProbeRun = (args, cwd, prompt, timeoutMs) => new Promise(resolve => {
  const shell = loginShell();
  const script = `exec ${['claude', ...args].map(shellQuote).join(' ')} >&3 3>&-`;
  const child = localProcesses.spawnDetached(shell, ['-l', '-c', script, 'heya-free-probe'], {
    cwd, stdio: ['pipe', 'ignore', 'ignore', 'pipe'],
    env: { HOME: process.env.HOME, USER: process.env.USER, LANG: process.env.LANG ?? 'en_US.UTF-8', PATH: process.env.PATH, SHELL: shell, DISABLE_AUTO_UPDATE: 'true' },
  });
  let out = '';
  const timer = setTimeout(() => killGroup(child, 'SIGKILL'), timeoutMs);
  const answer = child.stdio[3] as import('node:stream').Readable;
  answer.setEncoding('utf8');
  answer.on('data', (chunk: string) => { if (out.length < 1_000_000) out += chunk; });
  child.stdin!.on('error', () => {});
  child.stdin!.end(prompt);
  child.on('error', () => {});
  child.once('close', code => { clearTimeout(timer); killGroup(child, 'SIGKILL'); resolve({ code, out }); });
});

export async function probeFree(heyaHome: string, run: ProbeRun = runClaude, timeoutMs = 240_000): Promise<ProbeResult> {
  let config: ReturnType<typeof readConfig>;
  try { config = readConfig(heyaHome); } catch { return { ok: false, why: say().freeProbeNoConfig }; }
  const name = config.agent?.account, account = name ? config.accounts?.[name] : undefined;
  if (account?.kind !== 'api' || !account.free || !config.agent?.api) return { ok: false, why: say().freeProbeNotFree };
  const model = config.agent.model ?? account.smallModel;
  if (!model) return { ok: false, why: say().freeProbeNoModel };
  const dir = join(heyaHome, 'free', `probe-${Date.now()}`);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  // Words it cannot guess: the check reads what it really wrote.
  const lines = [0, 1, 2].map(() => `练习-${randomBytes(4).toString('hex')}`);
  writeFileSync(join(dir, 'input.txt'), `${lines.join('\n')}\n`);
  const prompt = `在当前目录里做这件事：读 input.txt，在它末尾加一行「${PROBE_LINE}」，然后新建 result.txt，里面只写 input.txt 现在的行数（一个数字）。只改这两个文件，做完回复 done。`;
  const { env, apiKeyHelper } = claudeApiSettings(config.agent.api, model);
  const { code, out } = await run(probeArgs({ env, apiKeyHelper }, model), dir, prompt, timeoutMs);
  // Claude Code's「API Error: <status> <message>」carries the bridge's own words (bridge.ts).
  const apiError = /API Error:\s*\d*\s*(.+)/.exec(out)?.[1]?.trim();
  if (apiError) return { ok: false, why: apiError.slice(0, 300) };
  if (code === null) return { ok: false, why: say().freeProbeTimeout };
  let input = '', result = '';
  try { input = readFileSync(join(dir, 'input.txt'), 'utf8'); result = readFileSync(join(dir, 'result.txt'), 'utf8'); } catch { /* Checked below. */ }
  const now = input.split('\n').map(line => line.trim()).filter(Boolean);
  if (now.length !== 4 || lines.some((line, i) => now[i] !== line) || now[3] !== PROBE_LINE)
    return { ok: false, why: say().freeProbeWrongFiles(code !== 0) };
  if (result.trim() !== '4') return { ok: false, why: say().freeProbeWrongCount };
  // The guide is done only with this (Needed in Heya reads it): a try that failed, or
  // Heya quit meanwhile, has the guide back on its next start (codex-sol).
  writeFileSync(probedPath(heyaHome), `${new Date().toISOString()}\n`, { mode: 0o600 });
  return { ok: true, dir };
}

export async function freeCli(heyaHome: string, args: string[], out = console.log): Promise<number> {
  if (args[0] !== 'probe' || args.length !== 1) { out(JSON.stringify({ ok: false, why: '用法 heya free probe' })); return 1; }
  const result = await probeFree(heyaHome);
  out(JSON.stringify(result));
  return result.ok ? 0 : 1;
}
