import { ERRORS, MOVE_USAGE, MOVE_ERRORS } from '../agent/owner-labels.ts';

import { callName } from '../agent/personal.ts';
// `heya borrow <能力> -- <命令…>`: what the task's session types (computers/borrow.ts). The
// output is printed as the command's own, and its exit code is the command's.
import { askHookSocket } from '../agent/hook-socket.ts';
import { BORROW_TOOLS, WAIT_MS, type BorrowResult } from './borrow.ts';

const USAGE = `用法：heya borrow <能力> -- <命令…>。能力和可用的命令：${Object.entries(BORROW_TOOLS).map(([k, v]) => `${k}（${v.join('、')}）`).join('；')}。files 是 \`heya borrow files -- read <绝对路径>\`。`;

export async function borrowCommand(home: string, token: string | undefined, args: string[]): Promise<number> {
  const split = args.indexOf('--');
  if (!token || args.length < 3 || split !== 1) { console.error(USAGE); return 2; }
  const answer = await askHookSocket(home, { v: 1, op: 'borrow', token, payload: { capability: args[0], argv: args.slice(2) } }, WAIT_MS + 7 * 60_000);
  if (!answer) { console.error('heya 没有回应。'); return 1; }
  if (!answer.ok) { console.error(`${ERRORS[String(answer.error)] ?? `借用失败：${String(answer.error)}`}${answer.allowed ? `可用：${(answer.allowed as string[]).join('、')}` : ''}`); return 1; }
  const result = answer.result as BorrowResult;
  if (result.encoding === 'base64') process.stdout.write(Buffer.from(result.stdout, 'base64'));
  else process.stdout.write(result.stdout);
  if (result.stderr) process.stderr.write(result.stderr);
  if (result.truncated) console.error('（输出太长，只传回了前一部分）');
  return result.code;
}

// `heya task move`: the main session moving a task between computers (computers/move.ts).
export async function moveCommand(home: string, token: string | undefined, args: string[]): Promise<number> {
  const confirm = args.includes('--confirm'), rest = args.filter(arg => arg !== '--confirm');
  if (!token || rest.length !== 2 || !/^[1-9]\d{0,8}$/.test(rest[0]!)) { console.error(MOVE_USAGE); return 2; }
  const answer = await askHookSocket(home, { v: 1, op: 'move', token, payload: { id: Number(rest[0]), to: rest[1], confirm } }, 180_000);
  if (!answer) { console.error('heya 没有回应。'); return 1; }
  if (!answer.ok) { console.error(MOVE_ERRORS[String(answer.error)] ?? `换台失败：${String(answer.error)}`); return 1; }
  console.log(`任务 #${rest[0]} 换到 ${String(answer.to)} 接着做。`);
  return 0;
}
