import { statSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { taskEventsUsage } from '../cli-text.ts';
import { lockHeld } from '../daemon/lock.ts';
import { redact, redactValue, rememberSecret } from '../security/redact.ts';
import { currentDestination, type TaskDestinationRow } from '../store/task-destinations.ts';
import { taskAncestor } from './task-ancestor.ts';
import { hashAgentToken } from './token.ts';

const pollMs = 250;
const batchSize = 256;
const taskNumber = /^[1-9]\d*$/;
const agentToken = /^[a-f0-9]{64}$/;
type Options = { task?: number; until?: 'done' | 'closed'; timeout?: number; json: boolean };
type Caller = { logical: string } | undefined;
type Change = { id: number; taskId: number; kind: 'status' | 'destination' | 'report'; value: string; prev: string | null; at: number };
const reasons = {
  0: ['reached', '已达成'], 1: ['error', '命令启动失败'], 2: ['timeout', '等待超时'],
  3: ['not-found', '找不到任务'], 4: ['closed-without-done', '任务关闭时还没有上报完成'],
  5: ['lost', '事件数据源已失效'],
} as const;
type Code = keyof typeof reasons;
type Frame =
  | { type: 'hello'; at: number; cursor: number; pollMs: number }
  | { type: 'task'; basis: 'log'; id: number; at: number; task: number; field: 'status' | 'destination'; value: string; prev: string | null }
  | { type: 'report'; basis: 'log'; id: number; at: number; task: number; requestId: string }
  | { type: 'daemon'; basis: 'snapshot'; at: number; running: boolean }
  | { type: 'reset'; at: number }
  | { type: 'end'; at: number; reason: typeof reasons[Code][0] | 'interrupted'; code: Code };

class EventFailure extends Error {
  readonly code: Code;
  constructor(code: Code, message: string) {
    super(message);
    this.code = code;
  }
}

function parse(args: string[]): Options {
  const wait = args[0] === 'task';
  const options: Options = { json: false };
  const usage = () => new EventFailure(1, taskEventsUsage);
  const readTask = (raw = '') => {
    const task = Number(raw);
    if (!taskNumber.test(raw) || !Number.isSafeInteger(task)) throw usage();
    return task;
  };
  if (wait) options.task = readTask(args[2]);
  for (let i = wait ? 3 : 1; i < args.length; i++) {
    const flag = args[i];
    if (flag === '--json' && !options.json) options.json = true;
    else if (!wait && flag === '--task' && options.task === undefined) options.task = readTask(args[++i]);
    else if (wait && flag === '--until' && options.until === undefined) {
      const until = args[++i];
      if (until !== 'done' && until !== 'closed') throw usage();
      options.until = until;
    } else if (wait && flag === '--timeout' && options.timeout === undefined) {
      const raw = args[++i] ?? '';
      const ms = Number(raw) * 1000;
      if (!/^\d+(?:\.\d+)?$/.test(raw) || !Number.isFinite(ms) || ms <= 0) throw usage();
      options.timeout = ms;
    } else throw usage();
  }
  if (wait && !options.until) throw usage();
  return options;
}

const hasTable = (db: DatabaseSync, name: string) =>
  db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(name) !== undefined;

function callerFor(db: DatabaseSync, home: string, token: string | undefined, started: boolean): Caller {
  if (token === undefined && (started || !taskAncestor(home))) return undefined;
  const caller = token && agentToken.test(token)
    ? db.prepare("SELECT logical FROM agent_sessions WHERE tokenHash=? AND status!='ended'").get(hashAgentToken(token)) as Caller
    : undefined;
  if (!caller) throw new EventFailure(started ? 5 : 1, '代理会话凭据无效或会话已经结束');
  return caller;
}

function access(db: DatabaseSync, caller: Caller) {
  const task = db.prepare('SELECT status FROM agent_tasks WHERE id=?');
  const lock = caller && hasTable(db, 'task_locks') ? db.prepare('SELECT 1 FROM task_locks WHERE taskId=?') : undefined;
  const ancestor = db.prepare(`WITH RECURSIVE lineage(id) AS (
    VALUES (?) UNION SELECT t.parent FROM agent_tasks t JOIN lineage ON t.id=lineage.id WHERE t.parent IS NOT NULL
  ) SELECT 1 FROM lineage WHERE id=?`);
  return {
    within: (id: number, root: number | undefined) => root === undefined || ancestor.get(id, root) !== undefined,
    status(id: number): string | undefined {
      if (lock?.get(id)) return undefined;
      return (task.get(id) as { status: string } | undefined)?.status;
    },
  };
}

const closed = (value: string) => value === 'closed' || value === 'stopped';

function initialResult(db: DatabaseSync, options: Options, status: string | undefined, now: number): Code | undefined {
  if (!options.until || status === undefined) return undefined;
  if (options.until === 'done' && hasTable(db, 'agent_task_destinations')) {
    const row = db.prepare('SELECT taskId,destination,round FROM agent_task_destinations WHERE taskId=?').get(options.task!) as Pick<TaskDestinationRow, 'taskId' | 'destination' | 'round'> | undefined;
    if (row?.destination === 'done' && currentDestination(db, row, false, false, now)) return 0;
  }
  if (closed(status)) return options.until === 'closed' ? 0 : 4;
}

function changedResult(row: Change, until: Options['until']): Code | undefined {
  if (!until) return undefined;
  if (row.kind === 'status' && closed(row.value)) return until === 'closed' ? 0 : 4;
  if (until === 'done' && row.kind === 'destination' && row.value === 'done') return 0;
}

function changeFrame({ id, at, taskId: task, kind, value, prev }: Change): Frame {
  const basis = 'log';
  return kind === 'report'
    ? { type: 'report', basis, id, at, task, requestId: value }
    : { type: 'task', basis, id, at, task, field: kind, value, prev };
}

function human(frame: Frame): string {
  switch (frame.type) {
    case 'hello': return '开始监听任务变化';
    case 'task': return `任务 #${frame.task} ${frame.field === 'status' ? '状态' : '去向'}变为 ${frame.value}`;
    case 'report': return `任务 #${frame.task} 提交了回报 ${frame.requestId}`;
    case 'daemon': return frame.running ? '后台已启动' : '后台已停止';
    case 'reset': return '部分事件已清理，从现有游标继续监听';
    case 'end': return frame.reason === 'interrupted' ? '已停止监听' : reasons[frame.code][1];
  }
}

function sameFile(path: string, identity: { dev: bigint; ino: bigint }): void {
  const stat = statSync(path, { bigint: true });
  if (stat.dev !== identity.dev || stat.ino !== identity.ino) throw new EventFailure(5, 'heya.db 已被替换');
}

function snapshot(db: DatabaseSync, read: () => { cursor: number; frames: Frame[]; code?: Code; more?: boolean }) {
  db.exec('BEGIN');
  try {
    const result = read();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    // A failed ROLLBACK (no transaction left, I/O) must not hide the error that caused it.
    try { db.exec('ROLLBACK'); } catch { /* the original error is what counts */ }
    throw error;
  }
}

export async function taskEventsCli(home: string, args: string[]): Promise<Code> {
  const stop = new AbortController();
  const interrupt = () => stop.abort();
  const pipeError = (error: NodeJS.ErrnoException) => {
    if (error.code === 'EPIPE') process.exit(0);
  };
  const token = process.env.HEYA_AGENT_TOKEN;
  if (token && agentToken.test(token)) rememberSecret(token);
  const path = join(home, 'heya.db');
  let db: DatabaseSync | undefined, started = false, cursor = 0, running: boolean | undefined;
  let json = args.includes('--json');
  const emit = (frame: Frame) => new Promise<void>((resolve, reject) => {
    const line = json ? JSON.stringify(redactValue({ v: 1, ...frame })) : redact(human(frame)).replace(/[\r\n]+/g, ' ');
    process.stdout.write(line + '\n', error => error ? reject(error) : resolve());
  });
  const finish = async (code: Code, interrupted = false) => {
    if (process.stdout.writable) await emit({ type: 'end', at: Date.now(), reason: interrupted ? 'interrupted' : reasons[code][0], code });
    return code;
  };
  process.stdout.on('error', pipeError);
  process.on('SIGINT', interrupt);
  process.on('SIGTERM', interrupt);
  try {
    const options = parse(args);
    json = options.json;
    const deadline = performance.now() + (options.timeout ?? Infinity);
    const identity = statSync(path, { bigint: true });
    const reader = db = new DatabaseSync(path, { readOnly: true });
    sameFile(path, identity);
    while (!stop.signal.aborted) {
      if (performance.now() >= deadline) return await finish(2);
      try {
        sameFile(path, identity);
        reader.exec(`PRAGMA busy_timeout=${Math.max(0, Math.min(1000, Math.floor(deadline - performance.now())))}`);
        const next = snapshot(reader, () => {
          const at = Date.now();
          if (!started && !hasTable(reader, 'agent_task_changes'))
            throw new EventFailure(1, '事件日志尚未建立，请升级并重启 daemon');
          const caller = callerFor(reader, home, token, started);
          const ownTask = /^task:([1-9]\d*)$/.exec(caller?.logical ?? '')?.[1];
          if (caller && caller.logical !== 'main' && (!ownTask || options.task === undefined))
            throw new EventFailure(started ? 5 : 1, '当前代理会话无权使用此命令');
          const visible = access(reader, caller);
          const status = options.task !== undefined && visible.within(options.task, ownTask === undefined ? undefined : Number(ownTask))
            ? visible.status(options.task) : undefined;
          if (options.task !== undefined && status === undefined) throw new EventFailure(3, reasons[3][1]);
          // AUTOINCREMENT high water equals MAX(id) until pruning, and survives an empty log.
          const high = () => Number(reader.prepare("SELECT seq FROM sqlite_sequence WHERE name='agent_task_changes'").get()?.seq ?? 0);
          if (!started) {
            const initialCursor = high();
            return { cursor: initialCursor, frames: [{ type: 'hello', at, cursor: initialCursor, pollMs }],
              code: initialResult(reader, options, status, at) };
          }
          const pruned = Number(reader.prepare("SELECT value FROM metadata WHERE key='taskChangesPrunedThrough'").get()?.value ?? 0);
          if (cursor < pruned) {
            if (options.until) throw new EventFailure(5, '等待期间的事件已被清理');
            return { cursor: pruned, frames: [{ type: 'reset', at }], more: true };
          }
          const frames: Frame[] = [];
          const rows = (options.until
            ? reader.prepare('SELECT * FROM agent_task_changes WHERE taskId=? AND id>? ORDER BY id LIMIT ?').all(options.task!, cursor, batchSize)
            : reader.prepare('SELECT * FROM agent_task_changes WHERE id>? ORDER BY id LIMIT ?').all(cursor, batchSize)) as Change[];
          for (const row of rows) {
            if (!visible.within(row.taskId, options.task) || visible.status(row.taskId) === undefined) continue;
            frames.push(changeFrame(row));
            const code = changedResult(row, options.until);
            if (code !== undefined) return { cursor: row.id, frames, code };
          }
          return { cursor: rows.length === batchSize ? rows[rows.length - 1]!.id : high(), frames, more: rows.length === batchSize };
        });
        sameFile(path, identity);
        if (performance.now() >= deadline) return await finish(2);
        const current = options.until ? undefined : lockHeld(join(home, 'daemon.lock'));
        started = true;
        cursor = next.cursor;
        for (const frame of next.frames) await emit(frame);
        if (next.code !== undefined) return await finish(next.code);
        if (running !== undefined && current !== undefined && current !== running)
          await emit({ type: 'daemon', basis: 'snapshot', at: Date.now(), running: current });
        running = current;
        if (next.more) continue;
      } catch (error) {
        const sqlite = (error as { errcode?: number }).errcode;
        if (sqlite === undefined || (sqlite & 255) !== 5) throw error;
      }
      await delay(Math.max(0, Math.min(pollMs, deadline - performance.now())), undefined, { signal: stop.signal })
        .catch(error => { if (!stop.signal.aborted) throw error; });
    }
    return await finish(0, true);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EPIPE') return 0;
    const code = error instanceof EventFailure ? error.code : started ? 5 : 1;
    const message = error instanceof EventFailure ? error.message : started ? '读取事件数据源失败' : '无法打开或读取 heya.db';
    console.error(redact(message));
    return await finish(code);
  } finally {
    db?.close();
    process.off('SIGINT', interrupt);
    process.off('SIGTERM', interrupt);
    // Keep the stdout error handler through process exit so a late EPIPE after
    // the final write callback still ends cleanly.
  }
}
