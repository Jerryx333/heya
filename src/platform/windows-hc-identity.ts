import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { realpathSync } from 'node:fs';
import type { Socket } from 'node:net';
import { createInterface } from 'node:readline';
import { windowsSystem32 } from './processes.ts';
import { windowsHcEnv } from './windows-hc.ts';
import { hcIdentityScript } from './windows-hc-identity-script.ts';

export class WindowsHcIdentityError extends Error {
  constructor() { super('Windows hc 管道身份冲突或无法核验'); }
}

type Target = { address: string; sid: string; executable: string };
type Check = Target & { image: string; reset: boolean };
type Result = 'verified' | 'conflict' | 'missing';
type Pending = { finish: (result: Result) => void };

export function createWindowsHcIdentityCheck() {
  let child: ChildProcessWithoutNullStreams | undefined;
  let pending: Pending[] = [];
  function start() {
    const helper = spawn(windowsSystem32('WindowsPowerShell\\v1.0\\powershell.exe', process.env),
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(hcIdentityScript, 'utf16le').toString('base64')],
      { windowsHide: true, env: windowsHcEnv(process.env, {}) });
    const streams = [helper.stdin, helper.stdout, helper.stderr] as Socket[];
    const ref = (active: boolean) => {
      helper[active ? 'ref' : 'unref']();
      for (const stream of streams) stream[active ? 'ref' : 'unref']();
    };
    const stop = () => {
      if (child !== helper) return;
      child = undefined;
      const abandoned = pending;
      pending = [];
      for (const request of abandoned) request.finish('conflict');
      helper.kill();
      ref(false);
    };
    helper.once('error', stop);
    helper.once('exit', stop);
    helper.stdin.on('error', stop);
    helper.stderr.resume();
    const lines = createInterface({ input: helper.stdout, crlfDelay: Infinity });
    lines.once('close', stop);
    lines.on('line', line => {
      if (child !== helper) return;
      if (line !== '0' && line !== '1' && line !== '2') { stop(); return; }
      pending.shift()?.finish(line === '1' ? 'verified' : line === '2' ? 'missing' : 'conflict');
      if (!pending.length) ref(false);
    });
    child = helper;
    return { ref, stop };
  }

  let controls: ReturnType<typeof start>;
  return (request: Check) => new Promise<Result>(resolve => {
    if (!child) controls = start();
    controls.ref(true);
    const timer = setTimeout(controls.stop, 60_000);
    pending.push({ finish(ok) { clearTimeout(timer); resolve(ok); } });
    child!.stdin.write(JSON.stringify(request) + '\n');
  });
}

const check = createWindowsHcIdentityCheck();

export function windowsHcIdentity(target: Target, verify = check, canonical: (path: string) => string = realpathSync.native) {
  let reset = false;
  let image: string | undefined;
  async function probe() {
    try {
      image ??= canonical(target.executable);
      const invalidate = reset;
      reset = false;
      const result = await verify({ ...target, image, reset: invalidate });
      if (result === 'verified') return true;
      if (result === 'missing') { reset = true; return false; }
    } catch { /* Report a fixed error without exposing helper output. */ }
    reset = true;
    throw new WindowsHcIdentityError();
  }
  return {
    probe,
    async verify() { if (!await probe()) throw new WindowsHcIdentityError(); },
    invalidate() { reset = true; },
  };
}
