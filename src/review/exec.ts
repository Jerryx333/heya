import { spawn } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import type { CollectDeps, ExecResult } from './collect.ts';
export const exec: CollectDeps['exec'] = async (file, args, options) => {
  return await new Promise<ExecResult>((resolve) => {
    const child = spawn(file, args, { stdio: ['ignore', 'pipe', 'pipe'], env: { PATH: process.env.PATH, HOME: process.env.HOME, LANG: process.env.LANG, HEYA_HOME: process.env.HEYA_HOME, SSH_AUTH_SOCK: process.env.SSH_AUTH_SOCK } });
    let stdout = '', stderr = '', failure: ExecResult['failure'], killTimer: ReturnType<typeof setTimeout> | undefined;
    const output = options.stdoutFile ? pipeline(child.stdout, createWriteStream(options.stdoutFile, { mode: 0o600 })).catch(() => { child.kill('SIGTERM'); return false; }) : undefined;
    if (!output) child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr = (stderr + chunk).slice(-65536); });
    const timer = setTimeout(() => { failure = 'timeout'; child.kill('SIGTERM'); killTimer = setTimeout(() => child.kill('SIGKILL'), 1000); }, options.timeoutMs);
    child.on('error', e => { failure = (e as NodeJS.ErrnoException).code === 'ENOENT' ? 'enoent' : undefined; });
    child.on('close', async (code, signal) => { clearTimeout(timer); clearTimeout(killTimer); const written = await output; resolve({ code: written === false ? 1 : code, signal, stdout, stderr, ...(failure ? { failure } : {}) }); });
  });
};
