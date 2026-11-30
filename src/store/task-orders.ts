import type { DatabaseSync } from 'node:sqlite';
import { redact } from '../security/redact.ts';
import { orderRunArgs } from './task-order-runs.ts';

export type TaskOrder = { id: number; taskId: number; version: number; doing: string; notDoing: string; context: string; acceptance: string;
  risk: 'low' | 'medium' | 'high'; riskFloor?: 'low' | 'medium' | 'high'; body: string; path: string; updatedAt: number };
const levels = { low: 0, medium: 1, high: 2 };
export const effectiveRisk = (risk: TaskOrder['risk'], riskFloor: TaskOrder['riskFloor']): TaskOrder['risk'] =>
  riskFloor && levels[riskFloor] > levels[risk] ? riskFloor : risk;
export const effectiveOrderRisk = (order: TaskOrder): TaskOrder['risk'] => effectiveRisk(order.risk, order.riskFloor);
export type OrderInput = Pick<TaskOrder, 'doing' | 'notDoing' | 'context' | 'acceptance' | 'risk'>;
const exists = (db: DatabaseSync) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='task_orders'").get();
export function taskOrders(db: DatabaseSync, taskId: number): TaskOrder[] {
  return exists(db) ? db.prepare('SELECT * FROM task_orders WHERE taskId=? ORDER BY id').all(taskId) as TaskOrder[] : [];
}
export function orderInput(value: Record<string, unknown>): OrderInput | undefined {
  if (!['low', 'medium', 'high'].includes(String(value.risk))) return;
  const fields = ['doing', 'notDoing', 'context', 'acceptance'] as const;
  if (fields.some(key => typeof value[key] !== 'string' || !(value[key] as string).trim() || (value[key] as string).length > 12000 || (value[key] as string).includes('\0'))) return;
  return { ...Object.fromEntries(fields.map(key => [key, redact((value[key] as string).trim())])), risk: value.risk } as OrderInput;
}
// Called inside the caller's transaction; export must succeed before commit.
export function saveOrder(db: DatabaseSync, taskId: number, input: OrderInput, id: number | undefined, now: number,
  exportFile: (id: number, version: number) => { path: string; body: string }): TaskOrder {
  db.exec(`CREATE TABLE IF NOT EXISTS task_orders (id INTEGER PRIMARY KEY, taskId INTEGER NOT NULL, version INTEGER NOT NULL,
    doing TEXT NOT NULL, notDoing TEXT NOT NULL, context TEXT NOT NULL, acceptance TEXT NOT NULL, risk TEXT NOT NULL,
    body TEXT NOT NULL, path TEXT NOT NULL, updatedAt INTEGER NOT NULL)`);
  if (!db.prepare('PRAGMA table_info(task_orders)').all().some(column => column.name === 'riskFloor'))
    db.exec('ALTER TABLE task_orders ADD COLUMN riskFloor TEXT');
  const before = id === undefined ? undefined : taskOrders(db, taskId).find(order => order.id === id);
  if (id !== undefined && !before) throw new Error('order-not-found');
  if (id === undefined) id = Number(db.prepare(`INSERT INTO task_orders(taskId,version,doing,notDoing,context,acceptance,risk,body,path,updatedAt)
    VALUES (?,1,?,?,?,?,?,'','',?)`).run(taskId, input.doing, input.notDoing, input.context, input.acceptance, input.risk, now).lastInsertRowid);
  const version = (before?.version ?? 0) + 1, file = exportFile(id, version);
  const priorRisk = before ? effectiveOrderRisk(before) : input.risk;
  const floor = levels[priorRisk] > levels[input.risk] ? priorRisk : input.risk;
  db.prepare(`UPDATE task_orders SET version=?,doing=?,notDoing=?,context=?,acceptance=?,risk=?,riskFloor=?,body=?,path=?,updatedAt=? WHERE id=? AND taskId=?`)
    .run(version, input.doing, input.notDoing, input.context, input.acceptance, input.risk, floor, file.body, file.path, now, id, taskId);
  return taskOrders(db, taskId).find(order => order.id === id)!;
}
export function orderArgs(args: readonly string[]): Record<string, unknown> | undefined {
  if (!args.length) return { action: 'order', list: true };
  if (args[0] === '--result' || args[0] === '--run') return orderRunArgs(args);
  const names: Record<string, string> = { '--do': 'doing', '--not': 'notDoing', '--where': 'context', '--accept': 'acceptance', '--risk': 'risk', '--id': 'id' };
  const value: Record<string, unknown> = { action: 'order' };
  for (let i = 0; i < args.length; i += 2) {
    const key = names[args[i]!], text = args[i + 1];
    if (!key || text === undefined || Object.hasOwn(value, key)) return;
    if (key === 'id' && !/^[1-9]\d*$/.test(text)) return;
    value[key] = key === 'id' ? Number(text) : text;
  }
  return orderInput(value) ? value : undefined;
}
