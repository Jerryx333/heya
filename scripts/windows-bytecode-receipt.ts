// Windows 字节码构建回执及离线校验。
import { createHash } from 'node:crypto';
import { createReadStream, lstatSync, readFileSync, readdirSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

export const smokeChecks = [
  'heya --version', 'bootstrap', 'read-key-file', 'agent-hook', 'relay', 'daemon status', 'daemon exit',
] as const;

export async function fileHash(path: string): Promise<string> {
  const digest = createHash('sha256');
  for await (const chunk of createReadStream(path)) digest.update(chunk);
  return digest.digest('hex');
}

export async function fileHashes(root: string, skipRelease = false): Promise<[string, string][]> {
  const files: [string, string][] = [];
  async function walk(directory: string): Promise<void> {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      const name = relative(root, path).split(sep).join('/');
      if (entry.isDirectory()) await walk(path);
      else if (entry.isFile() && lstatSync(path).nlink === 1) {
        if (!skipRelease || name !== 'release.json') files.push([name, await fileHash(path)]);
      } else throw new Error(`版本目录含重定向或非普通文件 ${name}`);
    }
  }
  if (!lstatSync(root).isDirectory()) throw new Error('引擎目录类型错误');
  await walk(root);
  return files.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
}

export async function engineHash(root: string): Promise<string> {
  return createHash('sha256').update(JSON.stringify(await fileHashes(root))).digest('hex');
}

if (import.meta.main) {
  const [mode, manifest, path, expectedInput] = process.argv.slice(2);
  const receipt = JSON.parse(readFileSync(manifest, 'utf8'));
  if (mode === '--archive') {
    if (receipt.inputSha256 !== expectedInput) throw new Error('Windows 回执输入归档 SHA-256 不匹配');
    if (JSON.stringify(receipt.smoke) !== JSON.stringify(smokeChecks)) throw new Error('Windows 回执冒烟未全部通过');
    if (receipt.archiveSha256 !== await fileHash(path)) throw new Error('Windows 字节码归档 SHA-256 不匹配');
  } else if (mode === '--engine') {
    if (receipt.engineSha256 !== await engineHash(path)) throw new Error('Windows 字节码目录 SHA-256 不匹配');
  } else throw new Error('需要指定 Windows 回执校验阶段');
}
