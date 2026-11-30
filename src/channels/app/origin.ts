import { isWindows } from '../../platform/os.ts';
import { resolve } from 'node:path';

export type Via = 'local' | 'relay' | 'proxy';

const PROXY_HEADERS = new Set(['x-forwarded-for', 'forwarded', 'x-real-ip', 'cf-connecting-ip', 'cf-ray']);

export function hasProxyHeaders(headers: object): boolean {
  return Object.keys(headers).some(name => PROXY_HEADERS.has(name.toLowerCase()));
}

export const PLUGIN_LOCAL_ROUTES = { aiOnce: 'POST /internal/ai/once', courses: 'GET /internal/courses/*' } as const;

// Plugin routes (确定 A): the per-launch token is the plugin's local credential; besides it the
// request must come over the local socket, or over the main port from 127.0.0.1 without proxy headers; never the relay.
export function pluginOrigin(request: { via: Via; localSocket?: boolean; remoteAddress?: string; headers: object }): boolean {
  if (request.via === 'relay' || hasProxyHeaders(request.headers)) return false;
  return request.localSocket === true || request.remoteAddress === '127.0.0.1';
}

export function mainOrigin(remoteAddress: string | undefined, headers: object, legacy = true): Via {
  return legacy && (remoteAddress === '127.0.0.1' || remoteAddress === '::1')
    && !hasProxyHeaders(headers) ? 'local' : 'proxy';
}

export function relaySocketPath(heyaHome: string): string | undefined {
  return isWindows ? undefined : resolve(heyaHome, 'run', 'app-relay.sock');
}

export function localSocketPath(heyaHome: string): string | undefined {
  return isWindows ? undefined : resolve(heyaHome, 'run', 'app-local.sock');
}
