import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Refused } from './target.ts';
import type { Host } from './hosts.ts';

const hostname = /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/;
export function readDeployConfig(home: string): { host: string; peer?: string; name?: string } {
  let raw: { deploy?: { host?: unknown; peer?: unknown; name?: unknown } };
  try { raw = JSON.parse(readFileSync(join(home, 'config.json'), 'utf8')); }
  catch { throw new Refused('无法读取 deploy 配置'); }
  const { host, peer, name } = raw?.deploy ?? {};
  if (typeof host !== 'string' || !hostname.test(host) ||
      (peer !== undefined && (typeof peer !== 'string' || !hostname.test(peer) || peer === host)) ||
      (name !== undefined && (typeof name !== 'string' || !hostname.test(name)))) {
    throw new Refused('deploy 配置需要合法的 host，可选 peer 和 name');
  }
  return { host, ...(typeof peer === 'string' ? { peer } : {}), ...(typeof name === 'string' ? { name } : {}) };
}

export function deployHosts(host: string, peer: string): [Host, Host] {
  return [{ name: host, home: '.heya', label: 'ai.heya.daemon' },
    { name: peer, ssh: peer, home: '.heya-peer', label: 'ai.heya.peer-daemon' }];
}
