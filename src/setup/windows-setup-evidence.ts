import { existsSync } from 'node:fs';
import { connect, createServer } from 'node:net';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { devicePublic } from '../cloud/identity.ts';
import { isWindows } from '../platform/os.ts';
import { readInstalledDesktopCredentials } from './windows-desktop-credentials.ts';
import type { Config } from '../config/index.ts';
import { lockHeld } from '../daemon/lock.ts';
import { windowsHcIdentity } from '../platform/windows-hc-identity.ts';
import { windowsInstallEndpoint } from '../platform/windows-install.ts';
import type { WindowsSetupState } from '../platform/windows-tool-bindings.ts';

export type SetupEvidence = { tools: boolean; initialized: boolean; background: boolean; paired: boolean; account: boolean; round: boolean };
export function windowsSetupPhase(evidence: SetupEvidence) {
  if (!evidence.tools) return 'check';
  if (!evidence.initialized) return 'tools-ready';
  if (!evidence.background) return 'initialized';
  if (!evidence.paired) return 'background-ready';
  if (evidence.round) return 'first-round-complete';
  return evidence.account ? 'account-ready' : 'desktop-paired';
}

function bindWindowsSetupPort(port: number): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen({ host: '127.0.0.1', port, exclusive: true }, () => {
      const bound = (server.address() as import('node:net').AddressInfo).port;
      server.close(error => error ? reject(error) : resolve(bound));
    });
  });
}

export async function selectWindowsSetupPort(explicit?: number): Promise<number> {
  const port = explicit ?? 8790;
  try { return await bindWindowsSetupPort(port); }
  catch (error) {
    if (explicit === undefined && (error as NodeJS.ErrnoException).code === 'EADDRINUSE') {
      try { return await bindWindowsSetupPort(0); }
      catch (fallbackError) { throw new Error('无法分配 Windows 回环端口', { cause: fallbackError }); }
    }
    throw new Error(`Windows 回环端口 ${port} 不可用`, { cause: error });
  }
}

function loopbackReady(port: number): Promise<boolean> {
  return new Promise(resolve => {
    const socket = connect({ port, host: '127.0.0.1' });
    const finish = (ready: boolean) => { socket.destroy(); resolve(ready); };
    socket.once('error', () => finish(false));
    socket.once('connect', () => finish(true));
    socket.setTimeout(750, () => finish(false));
  });
}

export async function windowsSetupBackground(home: string, config: Config, state: WindowsSetupState): Promise<boolean> {
  const endpoint = windowsInstallEndpoint(home, () => state.sid);
  const hc = state.bindings.hc;
  if (!endpoint || !hc || !config.app || !lockHeld(join(home, 'daemon.lock'))) return false;
  const identity = windowsHcIdentity({ address: endpoint.address, sid: state.sid, executable: hc.path });
  return await identity.probe() && await loopbackReady(config.app.port);
}

export function windowsSetupConversation(home: string, marker: string, clientId?: string): {
  paired: boolean; round: boolean; failure?: 'rate-limit' | 'auth' | 'unsupported-model' | 'model';
} {
  const path = join(home, 'heya.db');
  if (!existsSync(path)) return { paired: false, round: false };
  const hasWal = existsSync(path + '-wal') && existsSync(path + '-shm');
  const db = new DatabaseSync(hasWal ? path : `${pathToFileURL(path).href}?immutable=1`, { readOnly: true });
  try {
    const paired = Boolean(db.prepare(`SELECT 1 FROM app_devices WHERE status='active' AND pairingId IS NOT NULL LIMIT 1`).get()) || (isWindows && rosterPaired(db, home));
    const round = paired && Boolean(db.prepare(`
      SELECT 1 FROM conversation_events i
      JOIN agent_requests r ON r.requestId=i.requestId
      JOIN outbox o ON o.replyTo=r.requestId
      JOIN conversation_events e ON e.key='out:' || o.sourceReplyId
      WHERE i.kind='in' AND i.outlet='app' AND r.logical='main' AND r.destination='app'
        AND r.status='answered' AND r.promptId IS NOT NULL
        AND o.toUser='app' AND o.status='sent' AND e.kind='out' AND e.id>i.id
        AND json_extract(e.data,'$.type')='reply' AND instr(i.text,?)>0 AND instr(e.text,?)>0 LIMIT 1
    `).get(marker, marker));
    if (round || !paired || !clientId) return { paired, round };
    const failed = db.prepare(`
      SELECT e.text FROM conversation_events i
      JOIN agent_requests r ON r.requestId=i.requestId
      JOIN conversation_events e ON e.key='out:' || r.uncertainSource
      WHERE i.requestId=? AND i.kind='in' AND i.outlet='app' AND r.logical='main' AND r.destination='app'
        AND r.status='uncertain' AND r.uncertainReason='execution' AND e.kind='out' AND e.outlet='app' AND e.id>i.id
        AND json_extract(e.data,'$.type')='notice' AND instr(i.text,?)>0 LIMIT 1
    `).get(`app:${clientId}`, marker);
    if (!failed) return { paired, round };
    // Only send a reason code to the guide, never the provider's response body.
    const text = String(failed.text);
    const failure = /\b429\b|rate.limit|限流|请求过多|过多请求/i.test(text) ? 'rate-limit'
      : /authentication_failed|登录或密钥失效|sign-in or key no longer valid|认证失败|身份验证|鉴权|未授权|API Error: 40[13]\b/i.test(text) ? 'auth'
        : /model_not_found|models? (?:are|is) not supported|supported .*models?|不支持.*模型|模型.*不支持/i.test(text) ? 'unsupported-model' : 'model';
    return { paired, round, failure };
  } finally { db.close(); }
}

function rosterPaired(db: DatabaseSync, home: string): boolean {
  const raw = readInstalledDesktopCredentials(home);
  if (!raw) return false;
  try {
    const creds = JSON.parse(raw.toString('utf8')) as { deviceId?: string; privateKey?: string };
    if (typeof creds.deviceId !== 'string' || typeof creds.privateKey !== 'string') return false;
    return Boolean(db.prepare("SELECT 1 FROM app_devices WHERE status='active' AND id=? AND publicKey=?")
      .get(creds.deviceId, devicePublic(creds.privateKey)));
  } catch { return false; }
}
