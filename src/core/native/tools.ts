import { Type } from '@earendil-works/pi-ai';
import { defineTool } from '@earendil-works/pi-durable';
import { createHash, randomBytes } from 'node:crypto';
import { closeSync, fsyncSync, linkSync, lstatSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { command, COMMAND_MAX_MS } from './command.ts';
import { redact, redactValue } from '../../security/redact.ts';
import { fsyncDirectory } from '../../store/atomic.ts';
import type { NativeState } from '../../store/native-state.ts';
import type { AgentSession } from '../../store/index.ts';

export type NativeToolDeps = {
  state: NativeState; session(id: number): AgentSession;
  authorize(session: number, call: string, name: string, args: Record<string, unknown>, signal: AbortSignal): Promise<{ decision?: unknown; reason?: unknown; artifactContext?: unknown }>;
  environment(session: number): Record<string, string>;
};
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const text = (value: string, isError = false, outcome = 'done') => ({ content: [{ type: 'text' as const, text: redact(value).slice(0, 64_000) }], isError, details: { outcome } });
const string = (description: string) => Type.String({ description });
export function nativeTools(deps: NativeToolDeps) {
  const definitions: { name: string; description: string; parameters: Type.TSchema }[] = [
    { name: 'Read', description: '读取 UTF-8 文件及 SHA-256，或查看 PNG、JPEG、GIF、WebP 图片。', parameters: Type.Object({ file_path: string('文件路径') }, { additionalProperties: false }) },
    { name: 'Write', description: '按已读取的摘要写入文件；新文件的摘要填 missing。', parameters: Type.Object({ file_path: string('文件路径'), content: string('完整新内容'), expected_sha256: string('旧文件摘要或 missing') }, { additionalProperties: false }) },
    { name: 'Edit', description: '按已读取的摘要替换唯一匹配文本。', parameters: Type.Object({ file_path: string('文件路径'), old_string: string('唯一旧文本'), new_string: string('替换文本'), expected_sha256: string('旧文件摘要') }, { additionalProperties: false }) },
    { name: 'Bash', description: '在会话工作目录执行命令。不要后台运行；限时执行，输出会截断。', parameters: Type.Object({ command: string('命令'), description: Type.Optional(string('中文用途')), timeout: Type.Optional(Type.Integer({ minimum: 1, maximum: COMMAND_MAX_MS, description: '毫秒，默认 120000，最长 600000' })) }, { additionalProperties: false }) },
  ];
  return definitions.map(definition => defineTool({ ...definition, replay: definition.name === 'Read' ? 'safe' : 'unsafe', executionMode: 'sequential',
    execute: async (args, api, context) => {
      const mapping = deps.state.byConversation(api.conversationId);
      if (!mapping) throw new Error('原生会话不存在');
      const session = deps.session(mapping.session), input = args as Record<string, unknown>;
      const signal = context.abortSignal ?? new AbortController().signal;
      const epoch = deps.state.assert(session.id).epoch;
      const approved = await deps.authorize(session.id, api.callId, definition.name, input, signal);
      if (approved.decision !== 'allow') return text(String(approved.reason ?? '操作被拒绝'), true, 'not_run');
      signal.throwIfAborted(); deps.state.assert(session.id, epoch);
      try {
        if (definition.name === 'Read') {
          const path = resolve(session.cwd, String(input.file_path));
          if (!lstatSync(path).isFile() || lstatSync(path).size > 5 * 1024 * 1024) return text('只读取五兆以内的普通文件', true, 'not_run');
          const bytes = readFileSync(path), magic = bytes.subarray(0, 12).toString('hex');
          const mimeType = magic.startsWith('89504e470d0a1a0a') ? 'image/png' : magic.startsWith('ffd8ff') ? 'image/jpeg'
            : magic.startsWith('47494638') ? 'image/gif' : magic.startsWith('52494646') && magic.endsWith('57454250') ? 'image/webp' : undefined;
          if (mimeType) return { content: [{ type: 'image' as const, data: bytes.toString('base64'), mimeType }], details: { outcome: 'done' } };
          if (bytes.length > 1024 * 1024 || bytes.includes(0)) return text('文本限一兆；该文件不是受支持的文本或图片', true, 'not_run');
          const body = bytes.toString('utf8');
          return text(`SHA-256: ${hash(body)}\n${body}`);
        }
        // Durable intent precedes any side effect. Only committed durable results settle this ledger.
        deps.state.start(session.id, api.callId, definition.name, input, epoch);
        await api.details({ outcome: 'started' }, context);
        signal.throwIfAborted(); deps.state.assert(session.id, epoch);
        if (definition.name === 'Bash') {
          const result = await command(String(input.command), session.cwd, deps.environment(session.id), signal, Number(input.timeout ?? 120000));
          if (result.unknown) deps.state.block(session.id);
          const context = typeof approved.artifactContext === 'string' ? approved.artifactContext + '\n\n' : '';
          return text(context + result.output, result.code !== 0, result.unknown ? 'unknown' : 'done');
        }
        const path = resolve(session.cwd, String(input.file_path));
        let before: string | undefined;
        try {
          const stat = lstatSync(path);
          if (!stat.isFile() || stat.size > 1024 * 1024) return text('只修改一兆以内的普通文件', true, 'not_run');
          before = readFileSync(path, 'utf8');
        } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
        if ((before === undefined ? 'missing' : hash(before)) !== input.expected_sha256) return text('文件已变化，请重新读取后修改', true, 'not_run');
        let body = String(input.content ?? '');
        if (definition.name === 'Edit') {
          const old = String(input.old_string);
          if (!old || before === undefined || before.split(old).length !== 2) return text('旧文本必须唯一匹配', true, 'not_run');
          body = before.replace(old, String(input.new_string));
        }
        if (Buffer.byteLength(body) > 1024 * 1024) return text('新内容超过一兆', true, 'not_run');
        const temp = `${path}.heya-${randomBytes(8).toString('hex')}`;
        try {
          const fd = openSync(temp, 'wx', before === undefined ? 0o600 : lstatSync(path).mode & 0o777);
          try { writeFileSync(fd, body); fsyncSync(fd); } finally { closeSync(fd); }
          signal.throwIfAborted(); deps.state.assert(session.id, epoch);
          // Check again after preparing the replacement; concurrent changes are never intentionally overwritten.
          let current: string | undefined;
          try { current = readFileSync(path, 'utf8'); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
          if (current !== before) return text('文件已变化，请重新读取后修改', true, 'not_run');
          if (before === undefined) linkSync(temp, path); else renameSync(temp, path);
          fsyncDirectory(dirname(path));
          return text(`已写入。SHA-256: ${hash(body)}`);
        } finally { try { unlinkSync(temp); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; } }
      } catch (error) {
        // A caught error after intent may follow a committed external side effect.
        if (definition.name !== 'Read' && deps.state.calls(session.id).some(call => call.call === api.callId)) {
          deps.state.block(session.id); return text('操作结果未知，已暂停，未自动重做', true, 'unknown');
        }
        return text(redactValue(error instanceof Error ? error.message : '工具失败'), true, 'not_run');
      }
    },
  }));
}
