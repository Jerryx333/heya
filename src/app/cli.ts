import { localSocketPath } from '../channels/app/origin.ts';
import { appStopSignals } from '../platform/index.ts';
// `heya app pair --local | devices | revoke`: pairing the Mac App on this machine and managing devices from the
// terminal (docs/design.md「自研 App 前端」, the App contract「配对」). Phones sign in to the Heya account:
// there is no code for them any more.
import { forgetSuspendedRosterDevice } from '../cloud/roster.ts';
import { cloudCommand } from '../cloud/cli.ts';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import type { Readable, Writable } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { readConfig, defaultTimezone } from '../config/index.ts';
import { localTime } from '../schedule/index.ts';
import { Store, type AppDevice } from '../store/index.ts';

import { createPairInvite, PAIRING_TTL_MS } from './pairing.ts';
import { ensureRelayIdentity, relayAccountEntry, relayClientInfo } from '../channels/app/relay.ts';
import { hostname } from 'node:os';
export { PAIRING_TTL_MS } from './pairing.ts';
const USAGE = 'app: 用法 heya app pair --local | heya app devices | heya app revoke <设备 ID 或名字>；pair --local 可加 --confirm-fingerprint <指纹> 自动确认（大写十六进制，每 4 位一组，共 5 组，用 - 连接）；heya app relay 生成中转身份并打印中转要登记的一项';
// `heya app pair` without --local was the phone's QR code ( took it out).
export const PHONE_SIGNS_IN = 'app: iPhone 现在用 Heya 账号登录（在 iPhone 的 Heya 里登录就能用），不再用配对码；要让新设备进账号，在已登录的 Mac 或 iPhone 的 Heya 账号里批准。Mac 上的 Heya 自己配对这台 Mac，不用跑这条。';
const STATUS: Record<AppDevice['status'], string> = { pending: '待确认', active: '可用', revoked: '已吊销' };
// Printed for each line typed before any device asked to pair; the line is dropped.
export const EARLY_INPUT = '还没有设备请求配对，刚才的输入不算。';

// A device name is the phone's own text: shown without control or bidi
// characters, so it cannot rewrite the terminal around the fingerprint.
const shown = (name: string): string => name.replace(/[\p{Cc}؜‎‏‪-‮⁦-⁩]/gu, '?');

export type PairOptions = {
  // The address the Mac App connects to (this machine), written into the pairing string.
  url: string; socket?: string; input: Readable; output: Writable;
  // The local App's own fingerprint; confirms without reading stdin.
  confirmFingerprint?: string;
  confirmAfterSave?: boolean;
  // Aborting cancels the pairing (Ctrl-C): an unused code stops working, a pending device is revoked.
  signal?: AbortSignal;
  pollMs?: number;
  // How long the owner has to confirm the fingerprint.
  confirmMs?: number;
};
type Reply = { kind: 'line'; text: string } | { kind: 'eof' } | { kind: 'timeout' } | { kind: 'abort' };

// Prints the pairing string, waits for the Mac App to claim it, then asks the owner
// to compare fingerprints. Returns the exit code: 0 paired, 130 cancelled, 1 otherwise.
export async function pairDevice(store: Store, options: PairOptions): Promise<number> {
  const pollMs = options.pollMs ?? 500, confirmMs = options.confirmMs ?? PAIRING_TTL_MS;
  const write = (line: string) => { options.output.write(`${line}\n`); };
  const stop = new AbortController();
  const abort = () => stop.abort();
  if (options.signal?.aborted) stop.abort();
  else options.signal?.addEventListener('abort', abort, { once: true });
  // Input is read from the start and dropped until the question: a 「y」 typed
  // early must not confirm a device whose fingerprint the owner has not seen.
  // A line typed before any device asked says so.
  const rl = (options.confirmFingerprint === undefined || options.confirmAfterSave) ? createInterface({ input: options.input, output: options.output }) : undefined;
  let answer: ((reply: Reply) => void) | undefined, closed = false, early = true;
  let saved: string | undefined;
  rl?.on('line', text => {
    const take = answer;
    answer = undefined;
    if (take) take({ kind: 'line', text });
    else if (early) {
      if (options.confirmAfterSave) saved ??= text;
      else write(EARLY_INPUT);
    }
  });
  rl?.on('close', () => {
    closed = true;
    const take = answer;
    answer = undefined;
    if (take) take({ kind: 'eof' });
    else if (early && options.confirmAfterSave && saved === undefined) abort();
  });
  // In a terminal readline takes Ctrl-C itself instead of the process.
  rl?.on('SIGINT', abort);
  try {
    const { id: pairingId, pairing } = createPairInvite(store, { url: options.url, socket: options.socket });
    write(pairing);
    write('把这串粘贴到 Mac App，5 分钟内有效，只能用一次，不要发给别人。');
    const cancel = (): number => {
      // No claim succeeds after this; one that came before is revoked.
      store.endAppPairing(pairingId);
      const pending = store.appPairingDevice(pairingId);
      if (options.confirmAfterSave) {
        dropPending(store, pairingId);
        return 130;
      }
      write(pending?.status === 'pending' && store.setAppDeviceStatus(pending.id, 'revoked')
        ? `已取消配对，设备「${shown(pending.name)}」不能用。` : '已取消配对。');
      return 130;
    };
    let device: AppDevice | undefined;
    for (;;) {
      // The deadline is read first: a claim cannot land after a deadline seen passed.
      const left = (store.appPairing(pairingId)?.expiresAt ?? 0) - Date.now();
      device = store.appPairingDevice(pairingId);
      if (device || stop.signal.aborted || left <= 0) break;
      await delay(Math.min(pollMs, left), undefined, { signal: stop.signal }).catch(() => {});
    }
    early = false;
    if (stop.signal.aborted) return cancel();
    if (!device) { write('配对码已过期'); return 1; }
    write(`设备「${shown(device.name)}」请求配对，指纹 ${device.fingerprint}`);
    if (options.confirmFingerprint !== undefined && device.fingerprint !== options.confirmFingerprint) {
      store.setAppDeviceStatus(device.id, 'revoked');
      write(`指纹不一致，设备「${shown(device.name)}」不能用。`);
      return 1;
    }
    const reply = await new Promise<Reply>(resolve => {
      if (stop.signal.aborted) { resolve({ kind: 'abort' }); return; }
      if (options.confirmFingerprint !== undefined && !options.confirmAfterSave) { resolve({ kind: 'line', text: 'y' }); return; }
      if (saved !== undefined) { resolve({ kind: 'line', text: saved }); return; }
      if (closed) { resolve({ kind: 'eof' }); return; }
      const done = (value: Reply) => {
        clearTimeout(timer);
        stop.signal.removeEventListener('abort', aborted);
        answer = undefined;
        resolve(value);
      };
      const aborted = () => done({ kind: 'abort' });
      const timer = setTimeout(() => done({ kind: 'timeout' }), confirmMs);
      stop.signal.addEventListener('abort', aborted, { once: true });
      answer = done;
      if (!options.confirmAfterSave) {
        rl?.setPrompt('和手机上显示的一致吗？输入 y 确认：');
        rl?.prompt();
      }
    });
    // End the prompt's line unless a terminal echoed the owner's Enter.
    if (rl && (!rl.terminal || reply.kind !== 'line')) options.output.write('\n');
    if (reply.kind === 'abort') return cancel();
    if (reply.kind === 'line' && reply.text.trim().toLowerCase() === 'y') {
      if (store.setAppDeviceStatus(device.id, 'active')) { write(`已配对：设备「${shown(device.name)}」可以用了。`); return 0; }
      write('这台设备已经不在待确认状态，没有配对。');
      return 1;
    }
    if (options.confirmAfterSave) dropPending(store, pairingId);
    else store.setAppDeviceStatus(device.id, 'revoked');
    write(`${reply.kind === 'timeout' ? '确认超时' : '没有确认'}，设备「${shown(device.name)}」不能用。`);
    return 1;
  } finally {
    options.signal?.removeEventListener('abort', abort);
    rl?.close();
  }
}

function dropPending(store: Store, pairingId: number): void {
  store.prepare("DELETE FROM app_devices WHERE id=(SELECT deviceId FROM app_pairings WHERE id=?) AND pairingId=? AND status='pending'")
    .run(pairingId, pairingId);
}

export async function appCli(home: string, args: string[]): Promise<number> {
  const [command, ...rest] = args;
  if (command === 'pair') {
    const flags = new Set<string>();
    let confirmFingerprint: string | undefined, valid = true;
    for (let i = 0; i < rest.length; i++) {
      const flag = rest[i];
      if (flags.has(flag) || !['--local', '--confirm-fingerprint', '--confirm-after-save'].includes(flag)) { valid = false; break; }
      flags.add(flag);
      if (flag === '--confirm-fingerprint') {
        confirmFingerprint = rest[++i];
        if (confirmFingerprint?.length !== 24 || !/^[0-9A-F]{4}(-[0-9A-F]{4}){4}$/.test(confirmFingerprint)) { valid = false; break; }
      }
    }
    const confirmAfterSave = flags.has('--confirm-after-save');
    if (valid && flags.has('--local') && (!confirmAfterSave || confirmFingerprint !== undefined)) {
      return pair(home, confirmFingerprint, confirmAfterSave);
    }
    if (valid && !flags.size) { console.error(PHONE_SIGNS_IN); return 1; }
  }
  if (command === 'devices' && !rest.length) return devices(home);
  if (command === 'relay' && !rest.length) return relay(home);
  if (command === 'cloud') return cloudCommand(home, rest);
  if (command === 'revoke' && rest.length === 1) return revoke(home, rest[0]);
  console.error(USAGE);
  return 1;
}

async function pair(home: string, confirmFingerprint?: string, confirmAfterSave = false): Promise<number> {
  const config = readConfig(home);
  if (!config.app) { console.error('app: 先在配置里加 app 段'); return 1; }
  const url = `http://127.0.0.1:${config.app.port}`;
  const store = new Store(join(home, 'heya.db'));
  const controller = new AbortController();
  const signals = appStopSignals;
  const cancel = () => controller.abort();
  for (const signal of signals) process.on(signal, cancel);
  try { return await pairDevice(store, { url, socket: localSocketPath(home), confirmFingerprint, confirmAfterSave, input: process.stdin, output: process.stdout, signal: controller.signal }); }
  finally {
    for (const signal of signals) process.off(signal, cancel);
    store.close();
  }
}

// Creates $HEYA_HOME/relay.json once and prints what the relay's account file
// needs (hashes only) and this heya's host ID; the tokens and key stay here.
function relay(home: string): number {
  const path = join(home, 'relay.json');
  const { identity, created } = ensureRelayIdentity(path);
  const info = relayClientInfo(identity, 'wss://relay.example');
  console.log(created ? `已生成中转身份 ${path}（0600，备用机同步会带走）。` : `中转身份已存在：${path}`);
  console.log(`账号 ${identity.account}，主机 ID ${info.host}`);
  console.log('加进中转账号文件 accounts 里的一项（只有哈希）：');
  console.log(JSON.stringify(relayAccountEntry(identity, hostname().replace(/\.local$/, ''))));
  if (!existsSync(join(home, 'config.json')) || !readConfig(home).app?.relay) console.log('再在配置的 app 段加 "relay": {"url": "wss://<中转>"}，重启 daemon。');
  return 0;
}

function devices(home: string): number {
  const timezone = existsSync(join(home, 'config.json')) ? readConfig(home).timezone ?? defaultTimezone() : defaultTimezone();
  const time = (ms: number) => { const local = localTime(new Date(ms), timezone); return `${local.date} ${local.time.slice(0, 5)}`; };
  const store = new Store(join(home, 'heya.db'));
  try {
    const list = store.appDevices();
    if (!list.length) console.log('还没有配对过设备。');
    for (const device of list) console.log([device.id, `「${shown(device.name)}」`, `指纹 ${device.fingerprint}`, STATUS[device.status],
      `配对于 ${time(device.createdAt)}`, `最近使用 ${device.lastUsedAt === null ? '—' : time(device.lastUsedAt)}`].join('  '));
    return 0;
  } finally { store.close(); }
}

// By device ID, or by a name unique among the devices not revoked.
function revoke(home: string, target: string): number {
  const store = new Store(join(home, 'heya.db'));
  try {
    const list = store.appDevices();
    let device = list.find(item => item.id === target);
    if (!device) {
      const named = list.filter(item => item.status !== 'revoked' && item.name === target);
      if (named.length > 1) {
        console.error(`app: 有 ${named.length} 台设备都叫「${shown(target)}」，请用 ID 指定：${named.map(item => item.id).join('、')}`);
        return 1;
      }
      device = named[0];
    }
    if (!device) { console.error('app: 没有这台设备（按设备 ID 或没吊销的设备名找）；heya app devices 列出全部设备'); return 1; }
    if (device.status === 'revoked') {
      forgetSuspendedRosterDevice(store, device.id);
      console.log(`设备「${shown(device.name)}」（${device.id}）已经吊销过了。`);
      return 0;
    }
    if (!store.setAppDeviceStatus(device.id, 'revoked')) { console.error('app: 设备状态刚刚变了，请再试一次'); return 1; }
    console.log(`已吊销设备「${shown(device.name)}」（${device.id}），它之后的请求都会被拒绝。`);
    return 0;
  } finally { store.close(); }
}
