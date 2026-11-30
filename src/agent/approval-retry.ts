import { argsDigest } from '../store/approval.ts';
import { redactValue } from '../security/redact.ts';

export function bashRetryArgs(input: Record<string, unknown>): Record<string, unknown> {
  return { command: input.command ?? null, ...(input.cwd === undefined ? {} : { cwd: input.cwd }) };
}

export function retryPrompt(tool: string, input: Record<string, unknown>, cwd?: string, complete = false): string {
  const safe = redactValue(input), json = JSON.stringify(safe);
  if (tool === 'Bash' && typeof input.command === 'string')
    return `${String(safe.command)}\n工作目录：${cwd}`;
  if (complete || json.length <= 2000) return `${tool} ${json}`;
  const paths = Object.fromEntries(Object.entries(safe).filter(([key, value]) => /^(file_path|path|notebook_path|cwd|workdir)$/.test(key) && typeof value === 'string'));
  return `${tool} ${JSON.stringify(paths)}（参数摘要 SHA-256 ${argsDigest(input)}。请从原调用恢复完整参数。）`;
}
