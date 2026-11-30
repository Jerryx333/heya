// Where the owner's phone is, by the network it is on: the App sends
// `X-Heya-Network` with each request — `cellular`, `wifi <IPv4>/<prefix>` or
// `other` — and app.places names the owner's Wi-Fi networks by their subnets
// ({name: "家", cidr: "192.168.1.0/24"}). A free Apple team cannot read the
// Wi-Fi's name (no Access WiFi Information), so the subnet stands in for it.
// A place may name a probe, `host:port` of a computer that is always there (家里那台 Mac 的
// `<名字>.local:22`): heya hands the probes to the App (GET /api/me), the App tries them on the
// Wi-Fi and adds `near <probe>` for the one it reached, the check corporate VPNs call trusted
// network detection. A reached probe names its place whatever the subnet; a subnet whose probe
// was not reached is only「可能在」.
// The header is not signed: it is the device's own word on where it is, a hint for
// the sessions, never a reason to allow anything.
// The place is recorded with the owner's latest device for `heya where` (store/owner-presence.ts);
// a device that sends no header (the Macs) gets none.
import type { Store } from './index.ts';

export type PlaceConfig = { name: string; cidr: string; probe?: string };
const PROBE = /^[A-Za-z0-9][A-Za-z0-9.-]{0,62}:\d{1,5}$/;
export const placeProbes = (places: PlaceConfig[] = []): string[] => places.flatMap(item => item.probe ? [item.probe] : []);
const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
function ipv4(text: string): number | undefined {
  const match = IPV4.exec(text);
  if (!match) return undefined;
  const parts = match.slice(1).map(Number);
  return parts.every(part => part <= 255) ? parts.reduce((sum, part) => sum * 256 + part, 0) : undefined;
}
function cidr(text: string): { base: number; bits: number } | undefined {
  const [address = '', size, ...rest] = text.split('/');
  const base = ipv4(address), bits = Number(size);
  return base === undefined || rest.length || !/^\d{1,2}$/.test(size ?? '') || bits < 8 || bits > 32 ? undefined : { base, bits };
}
const within = (address: number, net: { base: number; bits: number }) => {
  const block = 2 ** (32 - net.bits);
  return Math.floor(address / block) === Math.floor(net.base / block);
};

// app.places: at most 16 {name, cidr, probe?}, names of 1–12 characters, distinct probes. Values never appear in errors.
export function validPlaces(value: unknown): value is PlaceConfig[] {
  return Array.isArray(value) && value.length <= 16 && value.every(item => typeof item === 'object' && item !== null && !Array.isArray(item)
    && Object.keys(item).every(key => key === 'name' || key === 'cidr' || key === 'probe')
    && (item.probe === undefined || (typeof item.probe === 'string' && PROBE.test(item.probe) && Number(item.probe.split(':')[1]) <= 65535))
    && typeof item.name === 'string' && item.name.trim().length > 0 && [...item.name].length <= 12 && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}[\]]/u.test(item.name)
    && typeof item.cidr === 'string' && cidr(item.cidr) !== undefined)
    && new Set(placeProbes(value as PlaceConfig[])).size === placeProbes(value as PlaceConfig[]).length;
}

// The words after the device's name, from the header's value; undefined for a missing or malformed one.
export function placeLabel(header: string | string[] | undefined, places: PlaceConfig[] = []): string | undefined {
  if (typeof header !== 'string') return undefined;
  // Not seen at a known place is not proof of being out (Wi-Fi off at home, a sleeping Mac): said as「多半」.
  if (header === 'cellular') return '用流量，多半在外面';
  // A Wi-Fi that gave the phone no IPv4 address (IPv6-only): which one cannot be told.
  if (header === 'wifi') return '连着 Wi-Fi，认不出是哪';
  if (header === 'other') return '连着有线或别的网络';
  const match = /^wifi (\d{1,3}(?:\.\d{1,3}){3})\/(\d{1,2})(?: near (\S+))?$/.exec(header);
  const address = match ? ipv4(match[1]!) : undefined;
  if (address === undefined || Number(match![2]) > 32) return undefined;
  const reached = match![3] === undefined ? undefined : places.find(item => item.probe === match![3]);
  if (match![3] !== undefined && !reached) return undefined;
  if (reached) return `在${reached.name}`;
  // The longest prefix wins, so a narrower subnet inside a wider one can name its own place.
  const place = places.map(item => ({ name: item.name, probe: item.probe, net: cidr(item.cidr)! }))
    .filter(item => within(address, item.net)).sort((a, b) => b.net.bits - a.net.bits)[0];
  if (place) return place.probe ? `可能在${place.name}，网段对得上但没连到那里的电脑` : `在${place.name}`;
  return places.length ? '连着别的 Wi-Fi，多半在外面' : '连着 Wi-Fi';
}

// Called for every signed request: a request that says where the device is updates its place; one that
// says nothing (an old App, a Mac) leaves it, and Store.devicePlace lets it go stale.
export function notePlace(store: Store, deviceId: string, header: string | string[] | undefined, places: PlaceConfig[] | undefined, now: number): void {
  const label = placeLabel(header, places);
  if (label !== undefined) store.devicePlaces.set(deviceId, { label, at: now });
}
