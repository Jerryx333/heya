import { macProgram } from '../platform/index.ts';
import { spawn } from 'node:child_process';
import { keychainLine, securityKeyCommand, serviceName, validate } from './keychain-command.ts';
export { keyCommand } from './keychain-command.ts';

export interface Keychain {
  read(id: string): Promise<string | undefined>;
  write(id: string, key: string): Promise<void>;
  delete(id: string): Promise<void>;
}
export type SecurityRunner = (argv: string[], input?: string, signal?: AbortSignal) => Promise<{ status: number | null; stdout: string }>;
// 不经 shell；不保留 stderr，避免 security 的诊断回显 stdin 的内容。
export const runSecurity: SecurityRunner = (argv, input, signal) => new Promise((resolve, reject) => {
  if (signal?.aborted) { reject(new Error('钥匙串命令执行失败')); return; }
  const child = spawn(argv[0], argv.slice(1), { shell: false, stdio: ['pipe', 'pipe', 'ignore'] });
  let stdout = '', stopped = false;
  const fail = () => {
    if (stopped) return;
    stopped = true;
    clearTimeout(timer);
    signal?.removeEventListener('abort', fail);
    child.kill('SIGKILL');
    reject(new Error('钥匙串命令执行失败'));
  };
  const timer = setTimeout(fail, 15_000);
  signal?.addEventListener('abort', fail, { once: true });
  child.on('error', fail);
  child.stdin.on('error', fail);
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (data: string) => {
    stdout += data;
    if (stdout.length > 64 * 1024) fail();
  });
  child.on('close', status => {
    signal?.removeEventListener('abort', fail);
    clearTimeout(timer);
    if (!stopped) { stopped = true; resolve({ status, stdout }); }
  });
  child.stdin.end(input);
});

export class SecurityKeychain implements Keychain {
  readonly #run: SecurityRunner;
  readonly #service: string;
  readonly #signal?: AbortSignal;
  constructor(options: { run?: SecurityRunner; service?: string; signal?: AbortSignal } = {}) {
    this.#signal = options.signal;
    this.#run = options.run ?? runSecurity;
    this.#service = options.service ?? serviceName();
    validate(this.#service);
  }
  async #call(argv: string[], input?: string) {
    try { return await this.#run(argv, input, this.#signal); }
    catch { throw new Error('钥匙串命令执行失败'); }
  }
  async read(id: string): Promise<string | undefined> {
    const result = await this.#call(securityKeyCommand(id, this.#service));
    if (result.status === 44) return undefined; // errSecItemNotFound (-25300) 的进程退出码。
    if (result.status !== 0) throw new Error('钥匙串里取不到 API 密钥');
    return result.stdout.replace(/\n$/, '');
  }
  async write(id: string, key: string): Promise<void> {
    validate(id); validate(key);
    const line = keychainLine(this.#service, id, key);
    if (!line) throw new Error('钥匙串参数不合法');
    const result = await this.#call([macProgram('/usr/bin/security'), '-i'], line);
    if (result.status !== 0) throw new Error('钥匙串写入失败');
    if (await this.read(id) !== key) throw new Error('钥匙串写入后读回不一致');
  }
  async delete(id: string): Promise<void> {
    validate(id);
    const result = await this.#call([macProgram('/usr/bin/security'), 'delete-generic-password', '-s', this.#service, '-a', id]);
    if (result.status !== 0 && result.status !== 44) throw new Error('钥匙串删除失败');
  }
}

/** 每个实例独立；不接触 HOME、钥匙串、文件或子进程。 */
export class MemoryKeychain implements Keychain {
  readonly #keys = new Map<string, string>();
  async read(id: string): Promise<string | undefined> { validate(id); return this.#keys.get(id); }
  async write(id: string, key: string): Promise<void> { validate(id); validate(key); this.#keys.set(id, key); }
  async delete(id: string): Promise<void> { validate(id); this.#keys.delete(id); }
}
