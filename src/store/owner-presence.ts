import { callName } from '../agent/personal.ts';
// Which Heya device the owner's latest words came from, and where the phone said it was
//: not written into any prompt; a session asks with
// `heya where` when it needs to know (before touching the screen, installing to the phone).
// Like OpenClaw's presence tool: a hint of where the owner is, kept apart from the messages.
import type { Store } from './index.ts';
export type OwnerPresence = { deviceId: string; name: string; place: string | null; at: number };

export function ensureOwnerPresence(store: Store): void {
  store.db.exec('CREATE TABLE IF NOT EXISTS owner_presence (id INTEGER PRIMARY KEY CHECK(id=1), deviceId TEXT NOT NULL, name TEXT NOT NULL, place TEXT, at INTEGER NOT NULL)');
  store.db.exec('CREATE TABLE IF NOT EXISTS phone_fences (deviceId TEXT NOT NULL, kind TEXT NOT NULL, event TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY(deviceId, kind))');
}

// The phone's geofences: iOS wakes the App when it crosses the circle the owner set at home or
// at the office, and the App says so with `POST /api/presence` {kind, event, at} — never coordinates. The latest
// crossing of each circle is kept, so `heya where` can say where the phone is while the App sleeps.
export type FenceKind = 'home' | 'office';
export type PhoneFence = { kind: FenceKind; event: 'enter' | 'exit'; at: number };
export const FENCE_NAME: Record<FenceKind, string> = { home: '家', office: '公司' };
// A crossing up to a day old (iOS may deliver it late, or the App may send it on its next start) and not from
// the future beyond a minute of clock skew; false for anything else. The phone's own time is kept as sent, so
// crossings keep their order even when its clock runs a little ahead.
export function noteFence(store: Store, deviceId: string, body: Record<string, unknown> | undefined, now: number): boolean {
  if (!body || !Object.keys(body).every(key => ['kind', 'event', 'at'].includes(key))) return false;
  const { kind, event, at } = body;
  if ((kind !== 'home' && kind !== 'office') || (event !== 'enter' && event !== 'exit') || typeof at !== 'number' || !Number.isSafeInteger(at)
    || at > now + 60_000 || at < now - 86_400_000) return false;
  store.prepare('INSERT INTO phone_fences(deviceId,kind,event,at) VALUES (?,?,?,?) ON CONFLICT(deviceId,kind) DO UPDATE SET event=excluded.event,at=excluded.at WHERE excluded.at>=phone_fences.at')
    .run(deviceId, kind, event, at);
  return true;
}
export function phoneFences(store: Store): (PhoneFence & { name: string })[] {
  return (store.prepare('SELECT f.kind,f.event,f.at,d.name FROM phone_fences f JOIN app_devices d ON d.id=f.deviceId WHERE d.status=\'active\' ORDER BY f.at DESC').all() as (PhoneFence & { name: string })[])
    .map(row => ({ ...row }));
}
export function noteOwnerDevice(store: Store, deviceId: string, name: string, place: string | undefined, now: number): void {
  store.prepare('INSERT INTO owner_presence(id,deviceId,name,place,at) VALUES (1,?,?,?,?) ON CONFLICT(id) DO UPDATE SET deviceId=excluded.deviceId,name=excluded.name,place=excluded.place,at=excluded.at WHERE excluded.at>=owner_presence.at')
    .run(deviceId, name, place ?? null, now);
}
export function ownerPresence(store: Store): OwnerPresence | undefined {
  const row = store.prepare('SELECT deviceId,name,place,at FROM owner_presence WHERE id=1').get() as OwnerPresence | undefined;
  return row && { ...row };
}

const ago = (ms: number) => ms < 60_000 ? '刚刚' : ms < 3_600_000 ? `${Math.floor(ms / 60_000)} 分钟前` : ms < 86_400_000 ? `${Math.floor(ms / 3_600_000)} 小时前` : `${Math.floor(ms / 86_400_000)} 天前`;
// The name is the device's own: on one line, without control or direction characters (no terminal escapes).
const oneLine = (text: string) => Array.from(text.replace(/\s+/g, ' ').replace(/[\p{Cc}\p{Cf}]/gu, '').trim()).slice(0, 80).join('');
// What `heya where` prints. `idle`: seconds since this computer's last keyboard or mouse input, if known.
export function presenceText(row: OwnerPresence | undefined, host: string, idle: number | undefined, now: number, fences: (PhoneFence & { name: string })[] = []): string {
  const lines = [row
    ? `${callName()}最近一条消息：${ago(Math.max(0, now - row.at))}从「${oneLine(row.name)}」发的${row.place ? `（${row.place}）` : ''}`
    : `${callName()}最近一条消息：没记录（还没从 Heya 发过话）`];
  // Inside a circle is the latest word that counts; a crossing out of one says only where the phone is not.
  for (const fence of fences)
    lines.push(`「${oneLine(fence.name)}」的定位：${ago(Math.max(0, now - fence.at))}${fence.event === 'enter' ? '进了' : '离开了'}${FENCE_NAME[fence.kind]}附近（约一百米的圈）`);
  lines.push(idle === undefined ? `这台电脑（${host}）：查不到键盘鼠标空闲时间`
    : `这台电脑（${host}）：键盘鼠标 ${idle < 60 ? `${idle} 秒` : `${Math.floor(idle / 60)} 分钟`}没人动${idle < 120 ? `，${callName()}可能正在用它` : ''}`);
  return lines.join('\n');
}
