import { say } from '../l10n/index.ts';
// `heya claude-token set | status`: the long-lived token from `claude setup-token`
// goes into the login keychain (through `security -i`, never in any process's
// arguments), its expiry date into $HEYA_HOME/claude-token.json; the daemon gives the
// token to every Claude session it starts and reminds the owner before it runs out.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readTokenRecord, tokenDaysLeft, writeTokenRecord, yearFrom } from '../agent/claude-auth.ts';
import { keychainLine, machine, type Machine } from './index.ts';

const USAGE = () => say().setupTokenUsage;
const TOKEN = /^sk-ant-oat01-[A-Za-z0-9_-]{20,}$/;

// The keychain item agent.claudeTokenCommand reads.
export function tokenItem(heyaHome: string, user: string): { service: string; account: string } | undefined {
  let argv: unknown;
  try { argv = (JSON.parse(readFileSync(join(heyaHome, 'config.json'), 'utf8')) as { agent?: { claudeTokenCommand?: unknown } }).agent?.claudeTokenCommand; }
  catch { return undefined; }
  if (!Array.isArray(argv) || !argv.includes('find-generic-password')) return undefined;
  const s = argv.indexOf('-s'), a = argv.indexOf('-a');
  const service = s >= 0 ? argv[s + 1] : undefined, account = a >= 0 ? argv[a + 1] : user;
  return typeof service === 'string' && typeof account === 'string' ? { service, account } : undefined;
}

export type TokenIo = { read(): Promise<string>; out(line: string): void; err(line: string): void; now(): number };

export async function claudeTokenCli(heyaHome: string, args: string[], io: TokenIo, m: Pick<Machine, 'run' | 'user'> = machine(heyaHome)): Promise<number> {
  if (process.env.HEYA_AGENT_TOKEN) { io.err(say().setupTokenOwnerOnly); return 1; }
  const item = tokenItem(heyaHome, m.user);
  if (args[0] === 'status' && args.length === 1) {
    const record = readTokenRecord(heyaHome);
    const stored = item !== undefined && m.run(['security', 'find-generic-password', '-s', item.service, '-a', item.account]).status === 0;
    io.out(!item ? say().setupTokenNotConfigured
      : say().setupTokenStatus(item.service, stored, record?.expires, record ? tokenDaysLeft(record, io.now()) : undefined));
    return stored && record ? 0 : 1;
  }
  if (args[0] !== 'set' || !(args.length === 1 || (args.length === 3 && args[1] === '--expires' && /^\d{4}-\d{2}-\d{2}$/.test(args[2]!)))) { io.err(`claude-token: ${USAGE()}`); return 1; }
  if (!item) { io.err(say().setupTokenConfigure); return 1; }
  // claude setup-token prints the token over two lines in a narrow terminal: the paste carries the break.
  const token = (await io.read()).replace(/\s+/g, '');
  // Never echo what was read: it may be a token with a typo.
  if (!TOKEN.test(token)) { io.err(say().setupTokenInvalid); return 1; }
  const line = keychainLine(item.service, item.account, token);
  if (!line || m.run(['security', '-i'], { input: line }).status !== 0) { io.err(say().setupTokenWriteFailed(item.service)); return 1; }
  const expires = args[2] ?? yearFrom(io.now());
  writeTokenRecord(heyaHome, { expires, setAt: io.now() });
  io.out(say().setupTokenSaved(item.service, expires));
  return 0;
}

// The token, typed without echo on a terminal, or piped in.
export function readSecret(prompt: string): Promise<string> {
  const stdin = process.stdin;
  if (!stdin.isTTY) return new Promise((resolve, reject) => {
    let text = '';
    stdin.setEncoding('utf8');
    stdin.on('data', chunk => { text += chunk; }).on('end', () => resolve(text)).on('error', reject);
  });
  process.stderr.write(prompt);
  return new Promise(resolve => {
    let text = '', timer: NodeJS.Timeout | undefined;
    stdin.setRawMode(true);
    stdin.setEncoding('utf8');
    const done = () => { clearTimeout(timer); stdin.setRawMode(false); stdin.pause(); stdin.off('data', onData); process.stderr.write('\n'); resolve(text); };
    // A line break inside a paste is part of it (the token wraps): Enter counts only
    // once nothing more comes for a moment. Bracketed-paste markers are dropped.
    const onData = (chunk: string) => {
      clearTimeout(timer);
      for (const char of chunk.replace(/\u001b\[20[01]~/g, '')) {
        if (char === '\u0004') { done(); return; }
        if (char === '\u0003') { text = ''; done(); return; }
        if (char === '\r' || char === '\n') { timer = setTimeout(done, 300); continue; }
        if (char === '\u007f') text = text.slice(0, -1); else text += char;
      }
    };
    stdin.on('data', onData).resume();
  });
}
