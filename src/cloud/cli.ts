// heya app cloud … (heya-relay docs/design/cloud-account.md §1.1, §1.5):
//   join <code> --trust <key> [--api <url>]…  Heya Mac brings this heya into its account (prints JSON);
//                                            several --api give the nodes in order, the first takes the claim
//                                            (its enrolment code lives on that node alone)
//   login [--api <url>]                      sign this heya in from the terminal: a code to type in Heya
//   status [--json] | allow <device> | remove <device> | leave   (allow/remove: a device that joined)
// The daemon picks cloud.json up by itself (no restart).
import { existsSync, readSync, unlinkSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { randomBytes, createHash } from 'node:crypto';
import { acquireLock } from '../daemon/lock.ts';
import { isWindows } from '../platform/os.ts';
import { Store } from '../store/index.ts';
import { devicePublic, hostPublic, newKeys, readCloudIdentity, signWith, writeCloudIdentity, type CloudIdentity, type CloudNode } from './identity.ts';
import { joinedCloudDevices, markCloudDeviceNoticed, switchRosterAuthorization } from './roster.ts';

// Built-in nodes (design §5). heya dials all of them; the CLI asks the first
// that answers, so either node being down leaves the other.
function configuredNodes(): CloudNode[] {
  return (process.env.HEYA_CLOUD_NODES ?? '').split(',').filter(Boolean).map(entry => {
    const match = /^([a-z]+)=(.+)$/.exec(entry.trim());
    if (!match) throw new Error('HEYA_CLOUD_NODES expects node=https://host entries');
    return { ...nodeFor(match[2]!), id: match[1]! };
  });
}

export const CLOUD_USAGE = `heya app cloud join <入网码> --trust <Heya Mac 公钥> [--api <节点地址>]…
heya app cloud login [--api <节点地址>]…
heya app cloud status [--json] | allow <设备> | remove <设备> | leave
heya app cloud invite [--days <天数>] [备注…] | invites | disable <账号> | enable <账号>（管理员）`;

type Fetch = typeof fetch;

const hostMessage = (purpose: string, code: string, key: string, hostKey: string) =>
  Buffer.from(`heya-cloud-v1 ${purpose}\n${code}\n${key}\n${hostKey}`, 'utf8');

async function post(fetcher: Fetch, url: string, body: unknown): Promise<{ status: number; json: Record<string, unknown> }> {
  const res = await fetcher(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  let json: Record<string, unknown> = {};
  try { json = await res.json() as Record<string, unknown>; } catch {}
  return { status: res.status, json };
}

// A device-signed cloud API request (cloud/auth.go SignedString).
export async function signedFetch(fetcher: Fetch, identity: CloudIdentity, node: CloudNode, method: string, path: string, body?: unknown): Promise<Response> {
  const raw = body === undefined ? Buffer.alloc(0) : Buffer.from(JSON.stringify(body));
  const ts = String(Date.now()), nonce = randomBytes(18).toString('base64url');
  const text = `heya-cloud-v1\n${node.id}\n${method}\n${path}\n${ts}\n${nonce}\n${createHash('sha256').update(raw).digest('hex')}`;
  const sig = signWith(identity.deviceKey)(Buffer.from(text, 'utf8')).toString('base64');
  return fetcher(node.api + path, { method, body: raw.length ? raw : undefined,
    headers: { 'Content-Type': 'application/json', 'X-Heya-Device': identity.device, 'X-Heya-Timestamp': ts, 'X-Heya-Nonce': nonce, 'X-Heya-Signature': sig } });
}

// Try the nodes in order: on to the next when one cannot be reached or is
// down (5xx), or when it does not know the code (410: codes live on the node
// that made them). Returns the node that answered.
async function postFirst(fetcher: Fetch, nodes: CloudNode[], path: string, body: unknown): Promise<{ node: CloudNode; status: number; json: Record<string, unknown> }> {
  let last: { node: CloudNode; status: number; json: Record<string, unknown> } | undefined;
  for (const node of nodes) {
    try {
      const res = await post(fetcher, node.api + path, body);
      last = { node, ...res };
      if (res.status < 500 && res.status !== 410) return last;
    } catch { last = { node, status: 0, json: { error: 'unreachable' } }; }
  }
  return last!;
}

function flag(rest: string[], name: string): string | undefined {
  const i = rest.indexOf(name);
  return i >= 0 ? rest[i + 1] : undefined;
}

function flags(rest: string[], name: string): string[] {
  return rest.flatMap((arg, i) => arg === name && rest[i + 1] !== undefined ? [rest[i + 1]!] : []);
}

function nodeFor(api: string): CloudNode {
  const url = new URL(api);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(url.hostname))) throw new Error('--api must be https');
  return { id: url.searchParams.get('node') ?? 'cn', api: url.origin, ws: url.origin.replace(/^http/, 'ws') };
}

// One --api: that node first, then the built-in ones. Several (Heya Mac
// passes the nodes it knows, in its order): exactly those, one per node ID.
function nodesFor(apis: string[]): CloudNode[] {
  const defaults = apis.length < 2 ? configuredNodes() : [];
  if (!apis.length) return defaults;
  const given = apis.map(api => defaults.find(node => node.api === api.replace(/\/$/, '')) ?? nodeFor(api));
  const list = apis.length === 1 ? [given[0]!, ...defaults] : given;
  return list.filter((n, i) => list.findIndex(m => m.id === n.id) === i);
}

function existing(path: string): CloudIdentity | undefined {
  try { return readCloudIdentity(path); } catch { return undefined; }
}

function desktopJoinCode(): string {
  const buffer = Buffer.alloc(4097);
  let size = 0;
  while (size < buffer.length) {
    const n = readSync(0, buffer, size, buffer.length - size, null);
    if (!n) return buffer.toString('utf8', 0, size);
    size += n;
  }
  throw new Error('Heya join code is too long');
}

export async function cloudCommand(home: string, rest: string[], fetcher: Fetch = fetch, windows = isWindows): Promise<number> {
  const unlock = windows && rest[0] === 'join' ? acquireLock(join(home, 'cloud-join.lock')) : undefined;
  try { return await runCloudCommand(home, rest, fetcher, windows); }
  finally { unlock?.(); }
}

async function runCloudCommand(home: string, rest: string[], fetcher: Fetch, windows: boolean): Promise<number> {
  const path = join(home, 'cloud.json');
  const [sub, ...args] = rest;
  const name = hostname().replace(/\.local$/, '').slice(0, 40) || (isWindows ? 'Windows' : 'Mac');
  if (sub === 'join' || sub === 'login') {
    const current = existing(path);
    const replacement = windows && sub === 'join' ? flag(args, '--replace-device') : undefined;
    const account = replacement ? flag(args, '--expect-account') : undefined;
    if (replacement && (current?.device !== replacement || !account || !/^u_[A-Za-z0-9_-]{22}$/.test(account))) {
      console.error('这台电脑的账号状态已变化，请重试'); return 1;
    }
    if (current && !current.revoked && !replacement) { console.error(`这台 heya 已经在云账号 ${current.account} 里；要换账号先 heya app cloud leave`); return 1; }
    let nodes: CloudNode[];
    try { nodes = nodesFor(flags(args, '--api')); } catch (error) { console.error(String((error as Error).message)); return 1; }
    if (nodes.length === 0) { console.error('云连接未配置，请设置 HEYA_CLOUD_NODES 或传入 --api'); return 1; }
    // The relay derives the device ID from account and public key. Persist the
    // keys before sending anything so even a lost claim response is retryable.
    const pendingPath = account ? join(home, `cloud-join-${account}.json`) : undefined;
    const pending = pendingPath ? readCloudIdentity(pendingPath) : undefined;
    const keys = pending ? { deviceKey: pending.deviceKey, hostKey: pending.hostKey } : newKeys();
    if (pendingPath && !pending) writeCloudIdentity(pendingPath, { account: account!, device: replacement!, nodes, ...keys });
    const key = devicePublic(keys.deviceKey), hostKey = hostPublic(keys.hostKey).toString('base64');
    const device = { kind: 'host', name, key, hostKey };
    let login: Record<string, unknown>;
    let trusted: string | undefined;
    if (sub === 'join') {
      const code = isWindows && args[0] === '--code-stdin' ? desktopJoinCode() : args[0];
      trusted = flag(args, '--trust');
      if (!code || code.startsWith('--') || !trusted) { console.error(isWindows ? CLOUD_USAGE.replace("Heya Mac", "Heya") : CLOUD_USAGE); return 1; }
      if (pending && pending.device !== replacement) login = pending;
      else {
        const sig = signWith(keys.deviceKey)(hostMessage('claim', code, key, hostKey)).toString('base64');
        const res = await postFirst(fetcher, nodes, '/v1/hosts/claim', { code, device, sig });
        if (res.status !== 200) { console.error(`入网失败：${String(res.json.error ?? res.status)}`); return 1; }
        login = res.json;
      }
    } else {
      const sig = signWith(keys.deviceKey)(hostMessage('devicecode', '', key, hostKey)).toString('base64');
      const start = await postFirst(fetcher, nodes, '/v1/auth/device/start', { device, sig });
      if (start.status !== 200) { console.error(`登录失败：${String(start.json.error ?? start.status)}`); return 1; }
      console.log(`在已登录的 Heya 账号页点「添加这台 Mac」，输入：${String(start.json.userCode)}（10 分钟内）`);
      const every = Number(start.json.interval ?? 3) * 1000;
      for (;;) {
        await new Promise(resolve => setTimeout(resolve, every));
        const poll = await post(fetcher, `${start.node.api}/v1/auth/device/poll`, { deviceCode: start.json.deviceCode });
        if (poll.status === 200) { login = poll.json; break; }
        if (poll.status !== 428) { console.error(`登录失败：${String(poll.json.error ?? poll.status)}`); return 1; }
      }
    }
    const identity: CloudIdentity = { account: String(login.account), device: String(login.device), ...keys, nodes, ...(trusted ? { trusted } : {}) };
    if (replacement && (identity.account !== account || !/^d_[A-Za-z0-9_-]{22}$/.test(identity.device) || identity.device === replacement || existing(path)?.device !== replacement)) {
      if (/^d_[A-Za-z0-9_-]{22}$/.test(identity.device) && identity.device !== replacement && existing(path)?.device !== identity.device) {
        await revokeHost(fetcher, identity, AbortSignal.timeout(5000));
      }
      console.error('这台电脑的账号状态已变化，请重试'); return 1;
    }
    if (windows && sub === 'join') identity.quietFirstRoster = true;
    const switching = replacement !== undefined && current !== undefined && current.account !== identity.account;
    if (switching) identity.replaceRosterAccess = true;
    if (pendingPath && (!pending || pending.device === replacement)) writeCloudIdentity(pendingPath, identity);
    if (switching) {
      const store = new Store(join(home, 'heya.db'));
      try { switchRosterAuthorization(store, identity.device, () => existing(path)?.device === replacement, () => writeCloudIdentity(path, identity)); }
      finally { store.close(); }
    } else writeCloudIdentity(path, identity);
    if (pendingPath) unlinkSync(pendingPath);
    if (replacement && current && !current.revoked) {
      // The new identity is already durable; a down node must not undo it.
      await revokeHost(fetcher, current, AbortSignal.timeout(5000));
    }
    console.log(JSON.stringify({ account: identity.account, device: identity.device, hostKey }));
    return 0;
  }
  const identity = existing(path);
  if (!identity && sub === 'status' && args.length === 1 && args[0] === '--json') { console.log(JSON.stringify({ joined: false })); return 0; }
  if (!identity) { console.error('这台 heya 没加入云账号'); return 1; }
  if (sub === 'status' && args.length === 1 && args[0] === '--json') {
    console.log(JSON.stringify({ joined: true, account: identity.account, device: identity.device, revoked: identity.revoked === true, nodes: identity.nodes.map(n => n.id) }));
    return 0;
  }
  if (sub === 'status' && !args.length) {
    console.log(`云账号 ${identity.account}，这台 ${identity.device}${identity.revoked ? '（已被移出账号）' : ''}`);
    console.log(`节点：${identity.nodes.map(n => `${n.id} ${n.api}`).join('，')}`);
    const store = new Store(join(home, 'heya.db'));
    try {
      for (const d of joinedCloudDevices(store)) console.log(`新加入账号：${d.id}「${d.name}」（不是你的就 heya app cloud remove ${d.id}）`);
    } finally { store.close(); }
    return 0;
  }
  // A device that joined the account: keep it (just told), or remove it from this Mac.
  if ((sub === 'allow' || sub === 'remove') && args.length === 1) {
    const store = new Store(join(home, 'heya.db'));
    try {
      const joined = joinedCloudDevices(store).filter(d => d.id === args[0] || d.name === args[0]);
      if (joined.length !== 1) { console.error(joined.length ? '有重名，用设备 ID' : '没有这台新加入的设备'); return 1; }
      const device = joined[0]!;
      store.setAppDeviceStatus(device.id, sub === 'allow' ? 'active' : 'revoked');
      markCloudDeviceNoticed(store, device.id, Date.now());
      console.log(sub === 'allow' ? `留下「${device.name}」` : `「${device.name}」不能再用这台 Mac 了；要把它移出账号，在 Heya 的账号页移除`);
      return 0;
    } finally { store.close(); }
  }
  if (['invite', 'invites', 'disable', 'enable'].includes(sub ?? '')) return (await import('./admin-cli.ts')).adminCommand(identity, sub!, args, fetcher);
  if (sub === 'leave' && !args.length) {
    if (!identity.revoked) {
      await revokeHost(fetcher, identity);
    }
    if (existsSync(path)) unlinkSync(path);
    console.log('已退出云账号；手机经云账号连这台的路断了，原来配对的设备不受影响。');
    return 0;
  }
  console.error(CLOUD_USAGE);
  return 1;
}

async function revokeHost(fetcher: Fetch, identity: CloudIdentity, signal?: AbortSignal): Promise<void> {
  for (const node of identity.nodes) {
    try {
      const res = await signedFetch((url, init) => fetcher(url, { ...init, signal }), identity, node, 'DELETE', `/v1/devices/${identity.device}`);
      if (res.status === 204) return;
    } catch {}
  }
}
