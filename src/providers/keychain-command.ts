import { isWindows, macProgram } from '../platform/index.ts';
import { fileURLToPath } from 'node:url';
import { windowsNodeArgv } from '../platform/windows.ts';
import { PROVIDER_ID } from './file-keys.ts';

// 钥匙串命令纯函数；配置与旧 key 入口不加载 setup 或数据库。
export const serviceName = () => process.env.HEYA_KEYCHAIN_SERVICE || 'Heya API key';
export function validate(value: string): void {
  if (!value || /["\\\r\n\0]/.test(value)) throw new Error('钥匙串参数不合法');
}
export function keyCommand(id: string, service = serviceName()): string[] {
  if (!isWindows) return securityKeyCommand(id, service);
  if (!PROVIDER_ID.test(id)) throw new Error('供应商 ID 不合法');
  return windowsNodeArgv(fileURLToPath(new URL('../cli.ts', import.meta.url)), ['read-secret', id]);
}

export function securityKeyCommand(id: string, service = serviceName()): string[] {
  validate(id); validate(service);
  return [macProgram('/usr/bin/security'), 'find-generic-password', '-s', service, '-a', id, '-w'];
}

export function keychainLine(service: string, account: string, secret: string): string | undefined {
  if (/["\\\n\r]/.test(secret) || /["\\\n\r]/.test(service + account)) return undefined;
  return `add-generic-password -U -a "${account}" -s "${service}" -T /usr/bin/security -w "${secret}"\n`;
}
