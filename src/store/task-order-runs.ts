import type { DatabaseSync } from 'node:sqlite';
import { redact } from '../security/redact.ts';
import type { TaskOrder } from './task-orders.ts';
import { isAbsolute } from 'node:path';
import { captureArtifactVersion } from '../team/artifact-version.ts';

export type OrderRun = { id: number; orderId: number; version: number; acceptance: string; seat: string; maker: string | null;
  run: string; review: number; at: number; result: 'pass' | 'fail' | null; criterion: string | null;
  artifactVersion?: string | null; artifactReason?: string | null; workdir?: string | null };
const exists = (db: DatabaseSync) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE name='task_order_runs' AND type='table'").get();
export function orderRuns(db: DatabaseSync, orderId: number): OrderRun[] {
  return exists(db) ? db.prepare('SELECT * FROM task_order_runs WHERE orderId=? ORDER BY id').all(orderId) as OrderRun[] : [];
}
export function recordOrderRun(db: DatabaseSync, order: TaskOrder, input: { seat: string; maker: string | null; run: string; review: boolean; cwd?: string; verifiedArtifact?: string | null }, at: number): void {
  db.exec(`CREATE TABLE IF NOT EXISTS task_order_runs (id INTEGER PRIMARY KEY, orderId INTEGER NOT NULL, version INTEGER NOT NULL,
    acceptance TEXT NOT NULL, seat TEXT NOT NULL, maker TEXT, run TEXT NOT NULL, review INTEGER NOT NULL,
    at INTEGER NOT NULL, result TEXT, criterion TEXT, artifactVersion TEXT, artifactReason TEXT, UNIQUE(orderId,run))`);
  const run = redact(input.run), before = orderRuns(db, order.id).find(r => r.run === run);
  if (before) {
    if (before.seat !== input.seat || before.review !== Number(input.review) || before.version !== order.version) throw new Error('run-conflict');
    return;
  }
  // Old daemons still need this NOT NULL column, which had no default. Zero is
  // an unrated compatibility value; current dispatch no longer ranks by strength.
  const columns = new Set(db.prepare('PRAGMA table_info(task_order_runs)').all().map(row => row.name));
  for (const column of ['artifactVersion', 'artifactReason', 'workdir']) if (!columns.has(column)) db.exec(`ALTER TABLE task_order_runs ADD COLUMN ${column} TEXT`);
  const legacy = columns.has('strength');
  const { artifactVersion, artifactReason } = input.verifiedArtifact === undefined ? captureArtifactVersion(input.cwd ?? '')
    : { artifactVersion: input.verifiedArtifact, artifactReason: input.verifiedArtifact ? undefined : '派单时的工作目录无法绑定' };
  db.prepare(`INSERT INTO task_order_runs(orderId,version,acceptance,seat,maker,run,review,at,artifactVersion,artifactReason,workdir${legacy ? ',strength' : ''}) VALUES(?,?,?,?,?,?,?,?,?,?,?${legacy ? ',0' : ''})`)
    .run(order.id, order.version, order.acceptance, input.seat, input.maker, run, Number(input.review), at, artifactVersion, artifactReason ?? null, input.cwd ? redact(input.cwd) : null);
}

export function passingArtifactRun(db: DatabaseSync, taskId: number): OrderRun | undefined {
  if (!exists(db) || !db.prepare("SELECT 1 FROM sqlite_master WHERE name='task_orders' AND type='table'").get()) return;
  return db.prepare(`SELECT runs.* FROM task_order_runs runs JOIN task_orders orders ON orders.id=runs.orderId
    WHERE orders.taskId=? AND runs.result='pass' ORDER BY runs.review DESC,runs.id DESC LIMIT 1`).get(taskId) as OrderRun | undefined;
}
export function recordOrderResult(db: DatabaseSync, order: TaskOrder, result: 'pass' | 'fail', criterion: string, review = false): void {
  const run = orderRuns(db, order.id).filter(row => !!row.review === review).at(-1);
  if (!run || run.version !== order.version) throw new Error('run-required');
  const detail = result === 'pass' ? '' : redact(criterion.trim());
  if (run.result) {
    if (run.result !== result || run.criterion !== detail) throw new Error('result-conflict');
    return;
  }
  db.prepare('UPDATE task_order_runs SET result=?,criterion=? WHERE id=?').run(result, detail, run.id);
}
// Separate review results; changing the acceptance contract starts a new sequence.
export function executionHistory(db: DatabaseSync, order: TaskOrder): { last?: OrderRun; failures: number; failedRuns: OrderRun[] } {
  const runs = orderRuns(db, order.id).filter(r => !r.review), last = runs.at(-1), failures = new Map<string, number>();
  const failedRuns: OrderRun[] = [];
  let sameExecution = true;
  for (const run of runs.reverse()) {
    if (run.acceptance !== order.acceptance || run.result === 'pass') break;
    sameExecution &&= run.seat === last?.seat;
    if (run.result !== 'fail') continue;
    failedRuns.push(run);
    if (sameExecution && run.criterion) failures.set(run.criterion, (failures.get(run.criterion) ?? 0) + 1);
  }
  return { ...(last ? { last } : {}), failures: Math.max(0, ...failures.values()), failedRuns: failedRuns.reverse() };
}

export function orderRunArgs(args: readonly string[]): Record<string, unknown> | undefined {
  const [action, value, result, ...detail] = args;
  if (!value || !/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(Number(value))) return;
  if (action === '--result') {
    const review = detail.includes('--review'), words = detail.filter(word => word !== '--review');
    if (detail.filter(word => word === '--review').length > 1 || words.some(word => word.startsWith('--'))) return;
    if (!['pass', 'fail'].includes(result ?? '') || result === 'fail' && !words.join(' ').trim()) return;
    return { action: 'order', id: Number(value), result, criterion: words.join(' '), ...(review ? { review: true } : {}) };
  }
  if (action !== '--run') return;
  const payload: Record<string, unknown> = { action: 'order', id: Number(value), registerRun: true };
  for (let i = 2; i < args.length; i++) {
    const key = ({ '--seat': 'seat', '--run-id': 'run', '--review': 'review', '--dir': 'dir' } as Record<string, string>)[args[i]!];
    if (!key || Object.hasOwn(payload, key)) return;
    if (key === 'review') payload.review = true;
    else { const text = args[++i]; if (!text || key === 'dir' && !isAbsolute(text)) return; payload[key] = text; }
  }
  return payload.seat && payload.run ? payload : undefined;
}
