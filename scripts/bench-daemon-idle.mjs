// Offline, no listeners/processes/models. Run with the deployment Node.
// 60 real seconds: router poke/drain + review + schedules + outbox every 1s;
// actual App push every 500ms, checkDevices every 1s with one fake SSE device.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { Store } from '../src/store/index.ts';
import { AgentRouter } from '../src/agent/router.ts';
import { AppChannel } from '../src/channels/app/index.ts';
import { taskData } from '../src/agent/tasks.ts';
import { ReviewRunner } from '../src/review/runner.ts';
import { deliverAgentSchedules } from '../src/agent/schedules.ts';
const home = mkdtempSync(join(tmpdir(), 'heya-idle-bench-'));
const previous = process.env.HEYA_HOME;
process.env.HEYA_HOME = home;
const store = new Store(join(home, 'heya.db'));
let clock = Date.parse('2026-10-30T05:00:00Z');
const fail = () => { throw new Error('unexpected external work'); };
try {
  // Deterministic fixtures; seed directly to keep setup outside measured work.
  store.db.exec('BEGIN');
  for (let i = 0; i < 300; i++) {
    const s = store.createAgentSession({ logical: i === 299 ? 'main' : `old-${i}`, kind: 'claude', agentName: `bench-${i}`, cwd: home, tokenHash: i.toString(16).padStart(64, '0') }, clock - 60000);
    store.setAgentSessionStatus(s.id, i === 299 ? 'active' : 'ended', clock - 30000);
  }
  const task = store.db.prepare("INSERT INTO agent_tasks(title,cwd,kind,model,effort,outlet,status,turns,createdAt,updatedAt,closedAt) VALUES (?,?,'claude',NULL,NULL,'app',?,1,?,?,?)");
  for (let i = 0; i < 200; i++) task.run(`Task ${i}`, home, i < 12 ? 'idle' : 'closed', clock - 3600000, clock - 10000, i < 12 ? null : clock - 10000);
  for (let i = 0; i < 1200; i++) store.enqueueAgentRequest({ requestId: `bench:${i}`, logical: i % 4 ? `task:${i % 200 + 1}` : 'main', destination: 'app', replyTo: 'bench', content: `Message ${i}` }, clock - 60000);
  store.db.exec("UPDATE agent_requests SET status='answered'");
  const event = store.db.prepare("INSERT INTO conversation_events(key,kind,outlet,text,createdAt) VALUES (?,'in','app',?,?)");
  for (let i = 0; i < 600; i++) event.run(`bench:${i}`, `Message ${i}`, clock - 60000);
  for (let i = 0; i < 300; i++) store.claimSchedule('digest', `2025-${String(Math.floor(i / 28) + 1).padStart(2, '0')}-${String(i % 28 + 1).padStart(2, '0')}`);
  store.db.prepare("INSERT INTO app_devices(id,name,publicKey,fingerprint,status,createdAt) VALUES ('bench','Bench','fake-public','fake-fingerprint','active',?)").run(clock);
  store.recordReviewDays([{ source: 'bench', date: '2026-10-29', sessions: 10, turns: 100, digestBytes: 1000, archiveBytes: 2000 }], clock);
  store.db.exec('COMMIT');
  const router = new AgentRouter({ home, store, now: () => clock, ownerUserId: 'owner', log: fail, herdr: { prompt: fail, getAgent: fail }, sessions: { ensure: fail } });
  const app = new AppChannel({ store, config: { port: 0 }, now: () => clock, taskData: () => taskData(store.agentTasksSince(clock - 86400000)), log: fail });
  // Test doubles replace transport only; real snapshot, presentation, cursor and auth lookup paths.
  app.streams.add({ connection: { deviceId: 'bench', closed: false, writable: true, send: () => true }, cursor: 600, live: new Map(), reset: false, refresh: false });
  app.hub = { devices: () => ['bench'], closeDevice: fail };
  const review = new ReviewRunner({ store, review: { at: '00:00', sources: [{ name: 'bench', kind: 'claude', host: 'unused', path: home }], staleDays: 7, backfillDays: 7 }, timezone: 'Asia/Jakarta', now: () => clock, log: fail, outlet: 'app', spawn: fail });
  const methods = new Map(), sqls = new Map();
  let compiles = 0, prepareMs = 0;
  const rawPrepare = store.db.prepare.bind(store.db);
  store.db.prepare = sql => {
    const start = performance.now();
    const stmt = rawPrepare(sql);
    prepareMs += performance.now() - start; compiles++;
    return new Proxy(stmt, { get(target, key) {
      if (!['get', 'all', 'run', 'iterate'].includes(key)) return Reflect.get(target, key, target);
      return (...args) => {
        const start = performance.now();
        try { return target[key](...args); }
        finally { const v = sqls.get(sql) ?? { calls: 0, ms: 0 }; v.calls++; v.ms += performance.now() - start; sqls.set(sql, v); }
      };
    } });
  };
  for (const key of Object.getOwnPropertyNames(Store.prototype)) {
    if (key === 'constructor' || key === 'prepare' || key === 'close' || typeof store[key] !== 'function') continue;
    const original = store[key].bind(store);
    store[key] = (...args) => { const start = performance.now(); try { return original(...args); } finally { const v = methods.get(key) ?? { calls: 0, ms: 0 }; v.calls++; v.ms += performance.now() - start; methods.set(key, v); } };
  }
  const cpu = process.cpuUsage(), start = performance.now();
  for (let step = 0; step < 120; step++) {
    clock = Date.parse('2026-10-30T05:00:00Z') + step * 500;
    if (step % 2 === 0) { router.poke(); await router.drain(); review.tick(); store.scheduleRuns(); deliverAgentSchedules(store, 'Asia/Jakarta', new Date(clock)); store.due(clock); store.dueEdits(clock); app.checkDevices(); }
    app.push();
    await new Promise(resolve => setTimeout(resolve, Math.max(0, start + (step + 1) * 500 - performance.now())));
  }
  const used = process.cpuUsage(cpu);
  const top = (map, by) => [...map].map(([name, v]) => ({ name: name.replace(/\s+/g, ' '), calls: v.calls, ms: +v.ms.toFixed(3) })).sort((a,b) => b[by] - a[by]).slice(0, 10);
  console.log(JSON.stringify({ node: process.version, elapsedMs: performance.now() - start, cpuMs: { user: used.user / 1000, system: used.system / 1000, total: (used.user + used.system) / 1000 }, compiles, prepareMs, methodsByTime: top(methods, 'ms'), methodsByCalls: top(methods, 'calls'), sqlByTime: top(sqls, 'ms'), sqlByCalls: top(sqls, 'calls') }, null, 2));
} finally {
  store.close(); rmSync(home, { recursive: true, force: true });
  if (previous === undefined) delete process.env.HEYA_HOME; else process.env.HEYA_HOME = previous;
}
