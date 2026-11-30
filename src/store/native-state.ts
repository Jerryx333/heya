import { createHash } from 'node:crypto';
import type { Store } from './index.ts';
import { redact } from '../security/redact.ts';

export type NativeRow = { session: number; seat: string; conversation: number | null; epoch: number; blocked: number };
export type NativeCall = { session: number; call: string; name: string; digest: string; epoch: number; status: string; summary: string };
export type NativeHistoryEntry = { seq: number; at: number; role: '消息' | '回复' | '命令'; text: string };
export class NativeState {
  readonly store: Store;
  constructor(store: Store) {
    this.store = store;
    store.db.exec(`CREATE TABLE IF NOT EXISTS native_sessions (
      session INTEGER PRIMARY KEY, seat TEXT NOT NULL, conversation INTEGER UNIQUE, epoch INTEGER NOT NULL DEFAULT 0,
      blocked INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS native_calls (session INTEGER NOT NULL, call TEXT NOT NULL, name TEXT NOT NULL,
      digest TEXT NOT NULL, epoch INTEGER NOT NULL, status TEXT NOT NULL, PRIMARY KEY(session,call));
      CREATE TABLE IF NOT EXISTS native_requests (session INTEGER NOT NULL, request TEXT NOT NULL, status TEXT NOT NULL,
      PRIMARY KEY(session,request));
      CREATE TABLE IF NOT EXISTS native_usage (session INTEGER PRIMARY KEY, data TEXT NOT NULL, unknown INTEGER NOT NULL DEFAULT 0);`);
    store.db.exec('CREATE TABLE IF NOT EXISTS native_batches (batch TEXT PRIMARY KEY, session INTEGER NOT NULL, prompt TEXT NOT NULL)');
    store.db.exec('CREATE TABLE IF NOT EXISTS native_entries (session INTEGER NOT NULL, entry INTEGER NOT NULL, at INTEGER NOT NULL, role TEXT NOT NULL, text TEXT NOT NULL, PRIMARY KEY(session,entry))');
    if (!store.db.prepare('PRAGMA table_info(native_calls)').all().some(row => row.name === 'summary')) store.db.exec("ALTER TABLE native_calls ADD COLUMN summary TEXT NOT NULL DEFAULT ''");
  }
  get(session: number): NativeRow | undefined { return this.store.prepare('SELECT * FROM native_sessions WHERE session=?').get(session) as NativeRow | undefined; }
  all(): NativeRow[] { return this.store.prepare('SELECT * FROM native_sessions').all() as NativeRow[]; }
  create(session: number, seat: string): void { this.store.prepare('INSERT OR IGNORE INTO native_sessions(session,seat) VALUES (?,?)').run(session, seat); }
  bind(session: number, conversation: number): void {
    const row = this.get(session);
    if (!row || row.conversation !== null && row.conversation !== conversation) throw new Error('原生会话映射不一致');
    this.store.prepare('UPDATE native_sessions SET conversation=? WHERE session=?').run(conversation, session);
  }
  byConversation(conversation: number): NativeRow | undefined { return this.store.prepare('SELECT * FROM native_sessions WHERE conversation=?').get(conversation) as NativeRow | undefined; }
  assert(session: number, epoch?: number): NativeRow {
    const row = this.get(session);
    if (!row || row.blocked || epoch !== undefined && row.epoch !== epoch) throw new Error('上一步结果未知或已停止，未自动重做');
    return row;
  }
  calls(session: number): NativeCall[] { return this.store.prepare('SELECT * FROM native_calls WHERE session=?').all(session) as NativeCall[]; }
  start(session: number, call: string, name: string, args: unknown, epoch: number): void {
    this.store.transaction(() => {
      this.assert(session, epoch);
      const digest = createHash('sha256').update(JSON.stringify(args)).digest('hex');
      if (this.calls(session).some(item => item.status === 'resolved' && item.name === name && item.digest === digest)) throw new Error('这一步已确认跳过，不能自动重做');
      this.store.prepare("INSERT INTO native_calls (session,call,name,digest,epoch,status,summary) VALUES (?,?,?,?,?,'started',?)")
        .run(session, call, name, digest, epoch, redact(`${name}: ${JSON.stringify(args)}`).slice(0, 2000));
    });
  }
  settle(session: number, call: string, status: 'done' | 'not_run' | 'unknown'): void {
    this.store.transaction(() => {
      this.store.prepare('UPDATE native_calls SET status=? WHERE session=? AND call=?').run(status, session, call);
      if (status === 'unknown') this.block(session);
    });
  }
  block(session: number): void { this.store.prepare('UPDATE native_sessions SET blocked=1 WHERE session=?').run(session); }
  stop(session: number): void { this.store.prepare('UPDATE native_sessions SET epoch=epoch+1 WHERE session=?').run(session); }
  batch(batch: string, session: number, prompt: string): void {
    this.store.prepare('INSERT INTO native_batches VALUES (?,?,?) ON CONFLICT(batch) DO NOTHING').run(batch, session, redact(prompt));
  }
  prompt(batch: string): string | undefined { return (this.store.prepare('SELECT prompt FROM native_batches WHERE batch=?').get(batch) as { prompt: string } | undefined)?.prompt; }
  record(session: number, entry: number, at: number, role: NativeHistoryEntry['role'], text: string): void {
    if (text.trim()) this.store.prepare('INSERT OR IGNORE INTO native_entries VALUES (?,?,?,?,?)').run(session, entry, at, role, redact(text).slice(0, 64000));
  }
  recoverArgs(session: number): Record<string, unknown> {
    return { session, epoch: this.get(session)?.epoch, action: 'skip-unknown-and-continue', calls: this.calls(session).filter(call => call.status === 'unknown').map(call => ({ call: call.call, name: call.name, digest: call.digest, summary: call.summary })) };
  }
  resolve(session: number): void {
    this.store.prepare("UPDATE native_calls SET status='resolved' WHERE session=? AND status='unknown'").run(session);
    this.store.prepare('UPDATE native_sessions SET blocked=0,epoch=epoch+1 WHERE session=?').run(session);
  }
  recover(): void {
    this.store.transaction(() => {
      this.store.db.exec("UPDATE native_sessions SET blocked=1 WHERE session IN (SELECT session FROM native_calls WHERE status='started'); UPDATE native_calls SET status='unknown' WHERE status='started'");
    });
  }
  request(session: number, request: string): void {
    let duplicate = false;
    this.store.transaction(() => {
      this.assert(session);
      if (this.store.prepare('SELECT 1 FROM native_requests WHERE session=? AND request=?').get(session, request)) {
        this.block(session); duplicate = true; return;
      }
      this.store.prepare("INSERT INTO native_requests VALUES (?,?,'started')").run(session, request);
    });
    if (duplicate) throw new Error('请求曾发出，结果未知，未自动重试');
  }
  response(session: number, request: string): void { this.store.prepare("UPDATE native_requests SET status='done' WHERE session=? AND request=?").run(session, request); }
  usage(session: number, data: unknown, unknown = false): void {
    this.store.prepare('INSERT INTO native_usage VALUES (?,?,?) ON CONFLICT(session) DO UPDATE SET data=excluded.data,unknown=MAX(native_usage.unknown,excluded.unknown)')
      .run(session, JSON.stringify(data), unknown ? 1 : 0);
  }
}
export function nativeHistory(store: Store, session: number): NativeHistoryEntry[] | undefined {
  if (!store.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='native_entries'").get()) return;
  return (store.prepare('SELECT at,role,text FROM native_entries WHERE session=? ORDER BY entry').all(session) as Omit<NativeHistoryEntry, 'seq'>[])
    .map((entry, i) => ({ ...entry, seq: i + 1 }));
}
// Moving only a resume prompt would lose the durable ledger, even after selecting a CLI.
export function nativeTaskPinned(store: Store, task: { id: number; kind: string }): boolean {
  return task.kind === 'native-api' || !!store.prepare("SELECT 1 FROM agent_sessions WHERE logical=? AND kind='native-api' LIMIT 1").get(`task:${task.id}`);
}
