import { spawn } from 'node:child_process';
import { isAbsolute } from 'node:path';
import { connect } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';

const inherited = /^(?:PATH|SYSTEMROOT|COMSPEC|PATHEXT|USERPROFILE|HOMEDRIVE|HOMEPATH|APPDATA|LOCALAPPDATA|TEMP|TMP|USERNAME|USERDOMAIN|COMPUTERNAME|PROGRAMDATA|PROGRAMFILES(?:\(X86\)|W6432)?|COMMONPROGRAMFILES(?:\(X86\)|W6432)?|WINDIR|SYSTEMDRIVE|PROCESSOR_ARCHITECTURE|NUMBER_OF_PROCESSORS|OS|PSMODULEPATH|PUBLIC|ALLUSERSPROFILE|HTTP_PROXY|HTTPS_PROXY|NO_PROXY|NODE_EXTRA_CA_CERTS|SSL_CERT_FILE|CODEX_HOME|CLAUDE_CONFIG_DIR|LANG|LANGUAGE|LC_[A-Z_]+)$/i;

export function windowsChildEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(env).filter(([key]) =>
    !/^(?:HC_.*|HEYA_AGENT_TOKEN|OPENAI_API_KEY|ANTHROPIC_API_KEY|ANTHROPIC_AUTH_TOKEN|ANTHROPIC_CUSTOM_HEADERS|DISCORD_BOT_TOKEN|GH_TOKEN|GITHUB_TOKEN|TYPESAFE_API_KEY)$/i.test(key)));
}

export function windowsDaemonEnv(env: NodeJS.ProcessEnv, home: string): NodeJS.ProcessEnv {
  return { ...Object.fromEntries(Object.entries(windowsChildEnv(env)).filter(([key]) => key.toUpperCase() !== 'HEYA_HOME')), HEYA_HOME: home };
}

export function windowsHcEnv(env: NodeJS.ProcessEnv, explicit: Record<string, string>): Record<string, string> {
  const result: Record<string, string> = Object.fromEntries(Object.entries(env)
    .filter(([key, value]) => inherited.test(key) && value !== undefined)
    .map(([key, value]) => [key.toUpperCase(), value!]));
  for (const [key, value] of Object.entries(explicit)) result[key.toUpperCase()] = value;
  return result;
}

export function canConnectWindowsHc(address: string, reportErrors = false): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const socket = connect(address);
    const finish = (ready: boolean) => { socket.destroy(); resolve(ready); };
    const fail = (error: Error) => {
      if (reportErrors) { socket.destroy(); reject(error); }
      else finish(false);
    };
    socket.setTimeout(500, () => finish(false));
    socket.once('error', fail);
    socket.once('connect', () => finish(true));
  });
}

export function windowsHcStart(executable: string, address: string, session: string, env = process.env) {
  return { executable, args: ['server', 'start', '--json'], env: windowsHcEnv(env, { HC_SOCKET: address, HC_SESSION: session }) };
}

export async function ensureWindowsHc(executable: string, address: string, session: string, probe = canConnectWindowsHc): Promise<void> {
  if (await probe(address)) return;
  if (!isAbsolute(executable)) throw new Error('Windows hc 需要绝对路径');
  const launch = windowsHcStart(executable, address, session);
  const child = spawn(launch.executable, launch.args, { env: launch.env, detached: true, windowsHide: true, stdio: 'ignore' });
  let failed = false;
  child.once('error', () => { failed = true; });
  child.once('exit', code => { failed = code !== 0; });
  child.unref();
  const deadline = performance.now() + 30_000;
  while (performance.now() < deadline) {
    if (await probe(address)) return;
    if (failed) break;
    await delay(100);
  }
  throw new Error('Windows hc 未能启动并监听管道');
}
