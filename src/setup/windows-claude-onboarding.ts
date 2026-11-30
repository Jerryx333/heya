import { randomBytes } from 'node:crypto';
import { chmodSync, linkSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { isWindows } from '../platform/os.ts';
import { windowsPowerShell } from '../platform/windows-powershell.ts';
import { windowsHcEnv } from '../platform/windows-hc.ts';
import { replaceWindowsFile } from '../platform/windows-rename.ts';
import { createWindowsPrivateFiles } from '../platform/windows-private.ts';

// PowerShell 5.1's Set-Acl provider can request SACL access. Pass a
// descriptor with only the DACL marked modified directly to FileInfo.
export const windowsClaudeConfigPublish = String.raw`
try {
  if ($p.exists) {
    $access = [Security.AccessControl.AccessControlSections]::Access
    $source = [IO.FileInfo]::new($p.destination)
    $target = [IO.FileInfo]::new($p.temp)
    $dacl = $source.GetAccessControl($access).GetSecurityDescriptorSddlForm($access)
    $acl = [Security.AccessControl.FileSecurity]::new()
    $acl.SetSecurityDescriptorSddlForm($dacl, $access)
    $target.SetAccessControl($acl)
  } else {
    [IO.File]::Move($p.temp, $p.destination)
  }
  [Console]::WriteLine('null')
} catch {
  $cause = $_.Exception.GetBaseException()
  $detail = @{type = $cause.GetType().Name; message = $cause.Message}
  [Console]::WriteLine((ConvertTo-Json -Compress -InputObject $detail))
}
`;

function writeWindowsConfig(path: string, data: string, exists: boolean): void {
  const files = createWindowsPrivateFiles(undefined, (temp, destination) => {
    const failure = windowsPowerShell<{ type: string; message: string } | null>(
      windowsClaudeConfigPublish, { temp, destination, exists });
    if (failure) {
      // Only filesystem/ACL operations execute in this script. Do not log
      // the PowerShell invocation, environment, or contents of either file.
      throw new ClaudeConfigPublishError(failure.type + ': ' + failure.message.replace(/[\r\n\t]/g, ' ').slice(0, 240));
    }
    if (exists) replaceWindowsFile(temp, destination);
  });
  files.write(path, data);
}

class ClaudeConfigPublishError extends Error {}

function writeFailureDetail(error: unknown): string {
  if (error instanceof ClaudeConfigPublishError) return error.message;
  const codes: string[] = [];
  for (let cause = error; cause instanceof Error; cause = cause.cause) {
    const code = (cause as NodeJS.ErrnoException).code;
    codes.push(cause.name + (code ? ' ' + code : ''));
  }
  return codes.join(' / ');
}

function existingConfig(path: string) {
  try { lstatSync(path); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
  const target = realpathSync(path);
  const stat = statSync(target);
  if (!stat.isFile()) throw new Error('Claude Code 配置须为普通文件');
  // Preserve number literals that JavaScript cannot round-trip through a double.
  const rawJSON = (JSON as typeof JSON & { rawJSON(source: string): object }).rawJSON;
  const fields: unknown = JSON.parse(readFileSync(target, 'utf8'), (_key, value, context?: { source?: string }) =>
    typeof value === 'number' && context?.source !== undefined ? rawJSON(context.source) : value);
  if (fields === null || typeof fields !== 'object' || Array.isArray(fields)) throw new Error('Claude Code 配置须为 JSON 对象');
  return { target, mode: stat.mode & 0o777, fields: fields as Record<string, unknown> };
}

export function prepareWindowsClaudeOnboarding(env = process.env): void {
  const { CLAUDE_CONFIG_DIR, USERPROFILE } = windowsHcEnv(env, {});
  if (CLAUDE_CONFIG_DIR && !isAbsolute(CLAUDE_CONFIG_DIR))
    throw new Error('Windows Claude Code 的 CLAUDE_CONFIG_DIR 须使用绝对路径');
  const path = join(CLAUDE_CONFIG_DIR || USERPROFILE || homedir(), '.claude.json');
  let current: ReturnType<typeof existingConfig>;
  try { current = existingConfig(path); }
  catch { throw new Error('Windows Claude Code 的 .claude.json 配置无法读取或解析'); }
  if (current?.fields.hasCompletedOnboarding === true) return;

  const target = current?.target ?? path;
  const data = JSON.stringify({ ...current?.fields, hasCompletedOnboarding: true }, null, 2) + '\n';
  try {
    if (!current) mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
    if (isWindows) {
      writeWindowsConfig(target, data, current !== undefined);
    } else {
      const temp = join(dirname(target), `.claude.json.heya-${randomBytes(12).toString('hex')}`);
      writeFileSync(temp, data, { flag: 'wx', mode: 0o600 });
      try {
        if (current) {
          chmodSync(temp, current.mode);
          renameSync(temp, target);
        } else {
          linkSync(temp, target);
        }
      } finally { rmSync(temp, { force: true }); }
    }
  } catch (error) {
    throw new Error('Windows Claude Code 的 .claude.json 配置无法原子写入（' + writeFailureDetail(error) + '）');
  }
}
