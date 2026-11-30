import { legacyCredentialFingerprint } from '../platform/legacy-brand.ts';
import { createHash, randomBytes, scrypt, scryptSync } from 'node:crypto';
import type { ProviderConfig } from '../config/providers.ts';
import { readPresets } from './presets.ts';

type Definition = Pick<ProviderConfig, 'preset' | 'endpoints'>;
const official = new Map<string, Set<string>>();
for (const preset of readPresets()) {
  if (preset.group !== 'vendors') continue;
  for (const endpoint of [preset.chat, preset.responses, preset.anthropic]) {
    if (!endpoint) continue;
    const host = new URL(endpoint).host;
    const families = official.get(host) ?? new Set<string>();
    families.add(preset.id);
    official.set(host, families);
  }
}

export function providerFamily(row: Definition): string | undefined {
  if (row.preset) return `preset:${row.preset}`;
  const urls = Object.values(row.endpoints).map(value => new URL(value));
  const families = new Set(urls.map(url => {
    const candidates = official.get(url.host);
    if (url.protocol === 'https:' && candidates?.size === 1) return `preset:${[...candidates][0]}`;
    return `address:${url.toString().replace(/\/+$/, '')}`;
  }));
  if (families.size === 1) return [...families][0];
  if ([...families].every(value => value.startsWith('address:')) && new Set(urls.map(url => url.origin)).size === 1)
    return `addresses:${JSON.stringify([...families].sort())}`;
  return undefined;
}

export const validFingerprint = (value: string): boolean => /^(?:[a-f0-9]{48}|s1\.[a-f0-9]{32}\.[a-f0-9]{48})$/.test(value);

export function credentialFingerprint(key: string, reference?: string): string {
  if (reference?.startsWith('s1.') || reference === undefined) {
    const salt = reference?.split('.')[1] ?? randomBytes(16).toString('hex');
    return `s1.${salt}.${scryptSync(key, Buffer.from(salt, 'hex'), 24).toString('hex')}`;
  }
  if (legacyCredentialFingerprint(key) === reference) return reference;
  return createHash('sha256').update('heya-provider-credential-v1\0').update(key).digest('hex').slice(0, 48);
}

export function createCredentialFingerprint(key: string, reference?: string): Promise<string> {
  const salt = reference ? Buffer.from(reference.split('.')[1]!, 'hex') : randomBytes(16);
  return new Promise((resolve, reject) => {
    scrypt(key, salt, 24, (error, result) => {
      if (error) reject(error);
      else resolve(`s1.${salt.toString('hex')}.${result.toString('hex')}`);
    });
  });
}
