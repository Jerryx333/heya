import { closeSync, constants, fstatSync, openSync, readSync, statSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { planExecCommand, planExecOutput } from './plan-exec.ts';
import { redact } from '../security/redact.ts';

export type PlanAcceptance = { kind: 'check'; command: string; output: string }
  | { kind: 'evidence'; path: string } | { kind: 'unverified'; reason: string };
export type PlanSession = { kind: string; transcriptPath: string | null };
type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => v !== null && typeof v === 'object' && !Array.isArray(v) ? v as Obj : {};
const text = (v: unknown): string => typeof v === 'string' ? v : Array.isArray(v)
  ? v.map(b => typeof obj(b).text === 'string' ? obj(b).text : '').join('\n') : '';
const refuse = (note: string) => ({ error: 'plan-acceptance', note });
export const ACCEPTANCE_USAGE = "每步完成须附一样验收：--check '<原样跑过且成功的命令>'、--evidence <非空文件绝对路径> 或 --unverified '<为什么验不了>'。";

// Mirror/read only known fields; old or malformed acceptance data remains displayable.
export function cleanAcceptance(value: unknown): PlanAcceptance | undefined {
  const a = obj(value);
  if (a.kind === 'check' && typeof a.command === 'string' && typeof a.output === 'string') {
    return { kind: 'check', command: redact(a.command).slice(0, 16000), output: redact(a.output).split('\n').slice(-8).join('\n').slice(-4000) };
  }
  if (a.kind === 'evidence' && typeof a.path === 'string') return { kind: 'evidence', path: redact(a.path).slice(0, 16000) };
  if (a.kind === 'unverified' && typeof a.reason === 'string') return { kind: 'unverified', reason: redact(a.reason).slice(0, 16000) };
  return undefined;
}

// Read only this session's transcript, never execute a command. Bounded, regular files only.
function transcript(path: string): string | undefined {
  let fd: number | undefined;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
    const stat = fstatSync(fd);
    if (!stat.isFile()) return;
    const size = Math.min(stat.size, 32 * 1024 * 1024), buffer = Buffer.alloc(size);
    readSync(fd, buffer, 0, size, stat.size - size);
    return buffer.toString('utf8');
  } catch { return; }
  finally { if (fd !== undefined) closeSync(fd); }
}

// Match call IDs as well as the exact command. Missing timestamps/results fail closed;
// a timestamp on the result cannot make a call before the plan count as a later call.
export function checkPlanTranscript(raw: string, kind: string, command: string, after: number): PlanAcceptance | { error: string; note: string } {
  const calls = new Set<string>();
  let seen = false, old = false, failed = false, background = false, output: string | undefined;
  const call = (id: unknown, cmd: unknown, at: number) => {
    if (cmd !== command || typeof id !== 'string') return;
    if (!Number.isFinite(at) || at <= after) { old = true; return; }
    seen = true; calls.add(id);
  };
  const result = (id: unknown, success: boolean, body: string) => {
    if (typeof id !== 'string' || !calls.delete(id)) return;
    if (success) output = body; else failed = true;
  };
  for (const line of raw.split('\n')) {
    let row: Obj;
    try { row = obj(JSON.parse(line)); } catch { continue; }
    if (row.isSidechain === true) continue;
    const at = typeof row.timestamp === 'string' ? Date.parse(row.timestamp) : NaN;
    if (kind === 'claude') {
      const content = obj(row.message).content;
      if (!Array.isArray(content)) continue;
      for (const value of content) {
        const b = obj(value);
        if (row.type === 'assistant' && b.type === 'tool_use' && b.name === 'Bash') {
          const input = obj(b.input);
          if (input.run_in_background === true) {
            if (input.command === command) background = true;
          } else call(b.id, input.command, at);
        }
        if (row.type === 'user' && b.type === 'tool_result') result(b.tool_use_id, b.is_error !== true, text(b.content));
      }
    } else if (kind === 'codex' && row.type === 'response_item') {
      const p = obj(row.payload);
      if (p.type === 'custom_tool_call' && p.name === 'exec') {
        call(p.call_id, planExecCommand(p.input), at);
      } else if (p.type === 'custom_tool_call_output') {
        const checked = planExecOutput(p.output);
        result(p.call_id, checked.success, checked.body);
      } else if (p.type === 'function_call' && ['exec_command', 'shell_command', 'shell'].includes(String(p.name))) {
        try { const args = obj(JSON.parse(String(p.arguments))); call(p.call_id, args.cmd ?? args.command, at); } catch { /* malformed */ }
      } else if (p.type === 'function_call_output') {
        let body = text(p.output);
        // The exit code must be the tool envelope, not a line printed by the command.
        let success = false;
        try {
          const envelope = obj(JSON.parse(body));
          success = envelope.exit_code === 0 || obj(envelope.metadata).exit_code === 0;
          if (typeof envelope.output === 'string') body = envelope.output;
        } catch {
          const header = body.split(/\n(?:Final output:|Output:)\n/)[0]!;
          success = /(?:^|\n)(?:Process exited with code 0|Exit code: 0)\r?(?:\n|$)/.test(header);
        }
        result(p.call_id, success, body);
      }
    }
  }
  if (output !== undefined) return { kind: 'check', command: redact(command), output: redact(output).split('\n').slice(-8).join('\n').slice(-4000) };
  return refuse(background ? '后台跑的命令核对不了，请在前台跑一次再 --check。' : failed ? '这条命令跑过但失败，验收未通过。' : seen ? '这条命令尚无成功的工具结果，验收未通过。'
    : old ? '这条命令在计划报出之前跑过（或记录缺少时间），请在报计划后重新验收。' : '本任务当前会话没有原样跑过这条命令，验收未通过。');
}

export function planAcceptance(payload: Obj, after: number | undefined, session?: PlanSession): PlanAcceptance | { error: string; note: string } {
  const keys = ['check', 'evidence', 'unverified'].filter(k => payload[k] !== undefined);
  if (keys.length !== 1) return refuse(ACCEPTANCE_USAGE);
  const key = keys[0]!, value = payload[key];
  if (typeof value !== 'string' || !value.trim() || value.includes('\0') || value.length > 16000) return refuse(ACCEPTANCE_USAGE);
  if (after === undefined) return { error: 'no-plan', note: '还没报过清单：先 heya task plan <步骤>…' };
  if (key === 'unverified') return { kind: 'unverified', reason: redact(value.trim()) };
  if (key === 'evidence') {
    if (!isAbsolute(value)) return refuse('证据须是文件绝对路径。');
    try { const stat = statSync(value); if (stat.isFile() && stat.size > 0) return { kind: 'evidence', path: redact(value) }; } catch { /* unavailable */ }
    return refuse('证据文件不存在、不是普通文件或为空，验收未通过。');
  }
  const raw = session?.transcriptPath ? transcript(session.transcriptPath) : undefined;
  if (raw === undefined) return refuse('本任务当前会话的记录不可读，不能核对验收命令。');
  return checkPlanTranscript(raw, session!.kind, value, after);
}
