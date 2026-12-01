import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { ENGINE_FILE } from '../daemon/engine.ts';
import type { CloudNode } from './identity.ts';

const defaultCloudNodes = 'cn=https://heya.hiyinni.cn,intl=https://relay.hiyinni.com';

const packagedNodes = (() => {
  try { return readFileSync(join(dirname(ENGINE_FILE), 'cloud-nodes.txt'), 'utf8').trim(); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return '';
  }
})();

function cloudNodeSetting(): string {
  return process.env.HEYA_CLOUD_NODES?.trim() || packagedNodes || defaultCloudNodes;
}

export function cloudDisabled(): boolean {
  return cloudNodeSetting() === 'off';
}

export function nodeFor(api: string): CloudNode {
  const url = new URL(api);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(url.hostname))) throw new Error('--api must be https');
  return { id: url.searchParams.get('node') ?? 'cn', api: url.origin, ws: url.origin.replace(/^http/, 'ws') };
}

export function configuredNodes(): CloudNode[] {
  if (cloudDisabled()) return [];
  return cloudNodeSetting().split(',').filter(Boolean).map(entry => {
    const match = /^([a-z]+)=(.+)$/.exec(entry.trim());
    if (!match) throw new Error('HEYA_CLOUD_NODES expects node=https://host entries');
    return { ...nodeFor(match[2]!), id: match[1]! };
  });
}
