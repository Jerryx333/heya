import type { AgentRequest, AgentSession, AgentTask, Store } from './index.ts';

// The daemon asks the same few things of every task each second (router dispatch, popup, hook hand-over, settled
// and sleep checks) and of every listed task each push (Heya's task frame):  measured over 6000 reads a minute of
// each with nothing changed. These are what the store alone answers, with no clock and nothing in memory, so a read is
// kept while the store says nothing changed since: changeToken() moves with any write on this connection
// (total_changes) and any commit by another one, another process's included (data_version). Inside a transaction
// nothing is kept or used: a rollback undoes rows without moving the token back. Each caller gets its own copy, as
// from the store. What depends on the time (approvals and questions that expire, reviews, schedules) is not here.
const kept = new WeakMap<Store, { token: string; values: Map<string, unknown> }>();
const scopes = new WeakMap<Store, string>();

// A synchronous run of reads that writes nothing they depend on (Heya's task frame: a few reads for each of some
// hundred tasks) asks for the token once, not once a read: what it reads is kept under the token it started on, and
// the next read outside sees the token moved and drops it. Another process's commit while the frame is made may be missed by a read the scope
// had kept (codex-sol 评审): the frame was never one snapshot, and the next push, its key the token, makes it again.
export function memoScope<T>(store: Store, run: () => T): T {
  if (store.db.isTransaction) return run();
  const outer = scopes.get(store);
  scopes.set(store, store.changeToken());
  if (outer === undefined) scoped.set(store, new Map());
  try { return run(); } finally { if (outer === undefined) { scopes.delete(store); scoped.delete(store); } else scopes.set(store, outer); }
}

// What is not the store's alone (the roster reads aiw's run files and the clock) is kept only for the one scope, never
// across it:  measured the roster at 2.5–4.5 ms, asked once per listed task, so each Heya task frame (some 80 tasks,
// every 2 s or every push the store moved) held the daemon's loop for 200+ ms and every request through the relay
// waited behind it. Outside a scope it is read each time. The value is shared within the scope: callers only read it.
const scoped = new WeakMap<Store, Map<string, unknown>>();
export function memoInScope<T>(store: Store, key: string, read: () => T): T {
  const values = scoped.get(store);
  if (!values || store.db.isTransaction) return read();
  if (values.has(key)) return values.get(key) as T;
  const value = read();
  values.set(key, value);
  return value;
}

function memo<T>(store: Store, key: string, read: () => T): T {
  if (store.db.isTransaction) return read();
  const token = scopes.get(store) ?? store.changeToken();
  let memo = kept.get(store);
  if (memo?.token !== token) kept.set(store, memo = { token, values: new Map() });
  if (memo.values.has(key)) return memo.values.get(key) as T;
  const value = read();
  memo.values.set(key, value);
  return value;
}

const copy = <T extends object>(row: T | undefined): T | undefined => row && { ...row };

export const memoTask = (store: Store, id: number): AgentTask | undefined => copy(memo(store, `task ${id}`, () => store.agentTask(id)));
export const memoOpenTasks = (store: Store): AgentTask[] => memo(store, 'open', () => store.openAgentTasks()).map(task => ({ ...task }));
export const memoSession = (store: Store, logical: string): AgentSession | undefined =>
  copy(memo(store, `session ${logical}`, () => store.currentAgentSession(logical)));
export const memoReport = (store: Store, taskId: number): string | null => memo(store, `report ${taskId}`, () => store.latestAppTaskReport(taskId));
export const memoRequest = (store: Store, requestId: string): AgentRequest | undefined => copy(memo(store, `request ${requestId}`, () => store.agentRequest(requestId)));
export const memoHeld = (store: Store, logical: string): boolean => memo(store, `held ${logical}`, () => store.agentQueueHeld(logical));
export const memoSeen = (store: Store, taskId: number): string | undefined => memo(store, `seen ${taskId}`, () => store.appTaskSeen(taskId));
export const memoInFlight = (store: Store, logical: string): AgentRequest[] =>
  memo(store, `in-flight ${logical}`, () => store.newestInFlightAgentRequests(logical)).map(request => ({ ...request }));
export const memoDispatchable = (store: Store, logical: string): AgentRequest[] =>
  memo(store, `dispatchable ${logical}`, () => store.dispatchableAgentRequests(logical)).map(request => ({ ...request }));
export const memoHookPending = (store: Store, session: Pick<AgentSession, 'id' | 'logical'>, maxChars: number): boolean =>
  memo(store, `hook ${session.logical} ${maxChars}`, () => store.agentHookPending(session, maxChars));
