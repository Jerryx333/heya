import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdirSync, readFileSync, unlinkSync } from 'node:fs';
import { connect } from 'node:net';
import { dirname, join } from 'node:path';
import type { HookIpc, PrivateFiles } from './types.ts';
import { windowsPrivateFiles } from './windows-private.ts';

export const WINDOWS_HOOK_LIMITS = { pending: 32, total: 128, nonceMs: 1000, handshakeMs: 5000 } as const;

const loopback = '127.0.0.1';
const endpointPath = (home: string) => join(home, 'agent', 'hook-endpoint.json');

export const hookNonce = () => randomBytes(32).toString('hex');
export const isHookNonce = (value: string) => /^[a-f0-9]{64}$/.test(value);

// Direction labels keep a proof for one part of the exchange from authenticating another.
export function hookProof(token: string, client: string, server: string, kind: 'server' | 'request' | 'response', line = ''): string {
  return createHmac('sha256', Buffer.from(token, 'hex'))
    .update(`heya-hook-v2 ${client} ${server} ${kind} ${line}`).digest('hex');
}

export function validHookProof(received: string, expected: string): boolean {
  return isHookNonce(received) && timingSafeEqual(Buffer.from(received, 'hex'), Buffer.from(expected, 'hex'));
}

function readEndpoint(path: string): { port: number; token: string } {
  const { port, token } = JSON.parse(readFileSync(path, 'utf8')) ?? {};
  if (!Number.isInteger(port) || port < 1 || port > 65535 || typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token))
    throw new Error('Windows hook 端点文件无效');
  return { port, token };
}

export function createWindowsHookIpc(files: PrivateFiles): HookIpc {
  return {
    listener(home) {
      const path = endpointPath(home);
      const token = randomBytes(32).toString('hex');
      mkdirSync(dirname(path), { recursive: true });
      files.protect(dirname(path), 0o700);
      return {
        token,
        async listen(server) {
          await new Promise<void>((resolve, reject) => {
            server.once('error', reject);
            server.listen({ host: loopback, port: 0 }, () => { server.off('error', reject); resolve(); });
          });
          const address = server.address();
          if (!address || typeof address === 'string') throw new Error('Windows hook 未获取回环端口');
          files.write(path, JSON.stringify({ port: address.port, token }));
        },
        cleanup() {
          try {
            if (readEndpoint(path).token === token) unlinkSync(path);
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
          }
        },
      };
    },
    connect(home) {
      const { port, token } = readEndpoint(endpointPath(home));
      return { socket: connect({ host: loopback, port }), token };
    },
  };
}

export const windowsHookIpc = createWindowsHookIpc(windowsPrivateFiles);
