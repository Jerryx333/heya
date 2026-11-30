import { realpathSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import type { Store } from '../store/index.ts';
import type { HookResponse } from './hook-socket.ts';
import { aiwCalls } from './guard.ts';
import { classifyAiw } from './aiw-command.ts';
import { copyOrderAttachment } from './order-attachment.ts';
import { localWrittenAsIs } from './dispatch-scan.ts';

const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";
// The hook cannot replace shell argv. Prepare verified copies and tell the caller
// exactly which attachment arguments to replace; the next call runs every gate.
export function repairOrderAttachments(store: Store, taskId: number, command: string, cwd: string): HookResponse | undefined {
  const calls = aiwCalls(command)?.calls;
  if (calls?.length !== 1 || calls[0]!.top !== 0 || !localWrittenAsIs(command, calls[0]!.argv)) return;
  const parsed = classifyAiw(calls[0]!.argv);
  if (parsed?.kind !== 'dispatch' || !parsed.positional[1]) return;
  const attachments = parsed.attach.filter(file => /^\.heya-order-\d+-run-\d+\.md$/.test(basename(file))
    && !/[$`*?[\]{}~<>|\p{Cc}]/u.test(file));
  if (!attachments.length) return;
  const directory = parsed.positional[1];
  if (/[$`*?[\]{}~<>|\p{Cc}]/u.test(directory)) return;
  const root = resolve(cwd, directory), copies: { from: string; to: string }[] = [];
  try {
    const realRoot = realpathSync(root);
    for (const file of attachments) {
      const candidate = resolve(root, file), path = realpathSync(candidate);
      if (path === realRoot || path.startsWith(`${realRoot}/`)) continue;
      const to = copyOrderAttachment(store, taskId, candidate, root);
      if (to) copies.push({ from: file, to });
    }
  } catch {
    return { decision: 'deny', result: 'dispatch-unreadable', reason: '上次输出附件无法安全复制；请检查文件是否被改写、同名目标是否冲突或目录是否可写，再运行 heya task pick --order <单号> --dir <派单工作目录>。' };
  }
  if (!copies.length) return;
  return { decision: 'deny', result: 'dispatch-shape', attachments: copies,
    repair: { scope: 'exported-attachment-path-only', maxRetries: 1 },
    reason: `已把本任务导出且内容未改的附件复制进派单目录，这条命令尚未执行。只替换以下 --attach 路径后再派，座位、目录、说明、其他附件与选项保持原样：${copies.map(c => `${quote(c.from)} → ${quote(c.to)}`).join('；')}。以后派到别的工作区先用 heya task pick --order <单号> --dir ${quote(root)}。` };
}
