import { heyaStateHome } from '../platform/index.ts';
import { ownRelease, stableRoot } from '../release.ts';
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { mirrorPath, pullFromRemote, pullInBackground, pullReportImages, sessionHost } from './remote-session.ts';

// bin/heya-remote <machine>: where a session on another Mac reaches heya (remote-session.ts).
// Its shim sends one JSON line first — {v, mode: hook|heya, token, argv} — so the
// token never shows in argv on either Mac, then the hook payload or the command's stdin.
// hook: the transcript Claude names is a path over there; it is mirrored under
// $HEYA_HOME/agent/remote/<machine>/ and the payload points at the copy, so the
// history, progress and turn checks read it like a local one.

const HEADER_LIMIT = 64 * 1024;
const PAYLOAD_LIMIT = 4 * 1024 * 1024;
const repo = stableRoot();

// All of stdin, then the header line split off: the shim sends stdin only for a
// hook's payload or a `-` argument, and closes it otherwise.
async function readRequest(): Promise<{ header: Record<string, unknown>; rest: Buffer }> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    size += (chunk as Buffer).length;
    if (size > HEADER_LIMIT + PAYLOAD_LIMIT) throw new Error('payload');
    chunks.push(chunk as Buffer);
  }
  const buffer = Buffer.concat(chunks), end = buffer.indexOf(10);
  if (end < 0 || end > HEADER_LIMIT) throw new Error('header');
  return { header: JSON.parse(buffer.subarray(0, end).toString('utf8')) as Record<string, unknown>, rest: buffer.subarray(end + 1) };
}

function run(argv: string[], env: Record<string, string>, input: Buffer): Promise<number> {
  return new Promise(resolve => {
    const child = spawn(argv[0], argv.slice(1), { env, cwd: homedir(), stdio: ['pipe', 'inherit', 'inherit'] });
    child.stdin.on('error', () => {});
    child.stdin.end(input);
    child.on('error', () => resolve(1));
    child.on('close', code => resolve(code ?? 1));
  });
}

async function main(): Promise<number> {
  const machine = process.argv[2] ?? '';
  const heyaHome = heyaStateHome();
  const host = sessionHost(heyaHome, machine);
  if (!host) { process.stderr.write('heya-remote: machine not set up for sessions\n'); return 2; }
  const { header, rest } = await readRequest();
  const { mode, token, argv } = header;
  if (header.v !== 1 || typeof token !== 'string' || !/^[\x21-\x7e]{1,512}$/.test(token)
    || !Array.isArray(argv) || !argv.every(arg => typeof arg === 'string' && !arg.includes('\0'))) {
    process.stderr.write('heya-remote: invalid request\n');
    return 2;
  }
  const node = process.env.HEYA_NODE ?? process.execPath;
  const env: Record<string, string> = { HEYA_HOME: heyaHome, HEYA_AGENT_TOKEN: token, HEYA_NODE: node, HEYA_MACHINE: machine };
  for (const key of ['HOME', 'PATH', 'LANG', 'USER', 'TMPDIR']) if (process.env[key] !== undefined) env[key] = process.env[key]!;
  if (mode === 'heya') return run([join(repo, 'bin', 'heya'), ...argv as string[]], env, rest);
  if (mode !== 'hook') { process.stderr.write('heya-remote: invalid request\n'); return 2; }
  let input = rest;
  try {
    const payload = JSON.parse(input.toString('utf8')) as Record<string, unknown>;
    const mirror = mirrorPath(heyaHome, host, payload.transcript_path);
    if (mirror) {
      mkdirSync(dirname(mirror), { recursive: true, mode: 0o700 });
      // A tool call only refreshes progress, so it does not wait; a turn's end is read right after.
      if (argv[0] === 'PreToolUse') pullInBackground(host, payload.transcript_path as string, mirror);
      else await pullFromRemote(host, payload.transcript_path as string, mirror);
      payload.transcript_path = mirror;
      input = Buffer.from(JSON.stringify(payload));
    }
    // The images the turn's report names are files over there too.
    if (argv[0] === 'Stop' && typeof payload.last_assistant_message === 'string') await pullReportImages(heyaHome, host, payload.last_assistant_message);
  } catch { /* heya-hook answers an unreadable payload itself. */ }
  // Same compile cache as bin/heya-hook (in Heya.app the user's, nothing is written in the
  // app); the preload drops it again for the hook's children.
  const dir = /\.app\/Contents\/Resources\/engine\/heya\/?$/.test(repo) ? join(homedir(), 'Library', 'Caches', 'Heya', 'node-compile-cache') : ownRelease() ? join(homedir(), 'Library', 'Caches', 'heya', 'node-compile-cache') : join(repo, '.node-compile-cache');
  const cache = { NODE_COMPILE_CACHE: dir, HEYA_OWN_COMPILE_CACHE: '1' };
  return run([node, '--import', join(repo, 'src', 'compile-cache.ts'), join(repo, 'src', 'agent', 'hook-cli.ts'), ...argv as string[]], { ...env, ...cache }, input);
}

process.stdout.on('error', () => {});
try { process.exitCode = await main(); }
catch { process.stderr.write('heya-remote: request could not be relayed\n'); process.exitCode = 2; }
