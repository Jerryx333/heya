// What the relay service needs from config.json: the App's port and the v1 relay
// (docs/design/relay-service.md). Read here, not through config/index.ts: that one
// loads the whole config (seats, team, agent…), which changes often, and the relay
// service must not restart for it nor stop when another part of the file is wrong.
// The daemon still checks the whole file.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export type RelaySettings = { port: number; relay?: { url: string; name?: string } };

const object = (v: unknown): Record<string, unknown> | undefined => v !== null && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : undefined;

/** Undefined: no App configured. Throws when config.json cannot be read or app.port is not a port. */
export function readRelaySettings(home: string): RelaySettings | undefined {
  const config = object(JSON.parse(readFileSync(join(home, 'config.json'), 'utf8')));
  const app = object(config?.app);
  if (!app) return undefined;
  const port = app.port;
  if (typeof port !== 'number' || !Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('config.json: app.port');
  const relay = object(app.relay);
  if (!relay || typeof relay.url !== 'string' || !/^wss?:\/\//.test(relay.url)) return { port };
  return { port, relay: { url: relay.url, ...(typeof relay.name === 'string' ? { name: relay.name } : {}) } };
}
