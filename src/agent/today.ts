// 今天总览的纯计算；区间左闭右开，时间和时长均为毫秒。
const DIAGNOSTIC_ISSUES = new Set(['unfinished-turn', 'transcript-missing']);
export type Interval = { start: number; end: number };
export type TodayWindow = { from: number; to: number; dayEnd: number };
export type TodaySession = { session: string; task: number | null; turns: Interval[] };
export type TodayRun = Interval & { session: string; runDir: string; key: string; name: string;
  declared?: string; kind: string; running?: boolean };
export type TodaySources = { machine: string; sessions: TodaySession[]; runs: TodayRun[];
  approvals: (Interval & { session: string })[]; issues: string[] };
export type TodayRing = { key: string; name: string; cells: number[]; wait?: number[]; tasks: number[][]; otherTasks?: number[] };
export type TodayAgent = { key: string; name: string; ms: number; runs: number; running: number };
export type TodayResults = { done: number; partial: number; notStarted: number; unknown: number; running: number;
  reasons: { quota: number; network: number; other: number } };
export type MachineDay = { schema: 1; machine: string; clockAt: number; from: number; to: number;
  complete: boolean; issues: string[]; rings: TodayRing[];
  heya: { workMs: number; waitAgentMs: number; waitApprovalMs: number; tasks: number[]; otherTasks: number; main: boolean };
  agents: TodayAgent[]; results: TodayResults;
  // 接过活的认得出家名的家数（按 key 去重、不含 other）；交给 mergeDays 取并集，并进「其他」前计数。
  agentCount: number; familyNames: string[] };
export type TodayView = Omit<MachineDay, 'schema' | 'machine' | 'clockAt'> & { updatedAt: number;
  levels: number[]; busiest: { cell: number; ms: number } | null;
  machines: { name: string; ok: boolean; asOf: number; why?: 'offline' | 'unsupported' | 'clock' | 'pending' }[] };

export function todayWindow(now: number): TodayWindow {
  const date = new Date(now); date.setHours(0, 0, 0, 0);
  const from = date.getTime(); date.setDate(date.getDate() + 1);
  return { from, to: now, dayEnd: date.getTime() };
}
const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);
const unique = (values: number[]) => [...new Set(values)].sort((a, b) => a - b);
const ring = (key: string, name: string): TodayRing => ({ key, name, cells: Array(96).fill(0), tasks: Array.from({ length: 96 }, () => []) });
const results = (): TodayResults => ({ done: 0, partial: 0, notStarted: 0, unknown: 0, running: 0, reasons: { quota: 0, network: 0, other: 0 } });

function union(spans: Interval[], w: TodayWindow): Interval[] {
  const sorted = spans.map(s => ({ start: Math.max(s.start, w.from), end: Math.min(s.end, w.to) }))
    .filter(s => Number.isFinite(s.start) && Number.isFinite(s.end) && s.end > s.start).sort((a, b) => a.start - b.start);
  const out: Interval[] = [];
  for (const s of sorted) {
    const last = out.at(-1);
    if (last && s.start <= last.end) last.end = Math.max(last.end, s.end);
    else out.push({ ...s });
  }
  return out;
}
function cut(a: Interval[], b: Interval[], intersection: boolean): Interval[] {
  const out: Interval[] = [];
  for (const s of a) {
    let at = s.start;
    for (const v of b) {
      if (v.end <= at) continue;
      if (v.start >= s.end) break;
      if (intersection) out.push({ start: Math.max(at, v.start), end: Math.min(s.end, v.end) });
      else if (v.start > at) out.push({ start: at, end: Math.min(s.end, v.start) });
      at = Math.max(at, v.end);
      if (at >= s.end) break;
    }
    if (!intersection && at < s.end) out.push({ start: at, end: s.end });
  }
  return out;
}
function put(into: TodayRing, spans: Interval[], task: number | null, w: TodayWindow, wait = false): void {
  const cells = wait ? into.wait! : into.cells, width = (w.dayEnd - w.from) / 96;
  for (const span of spans) {
    const start = Math.max(w.from, span.start), end = Math.min(w.to, span.end);
    for (let i = Math.max(0, Math.floor((start - w.from) / width)); i < 96 && w.from + i * width < end; i++) {
      const ms = Math.max(0, Math.min(end, w.from + (i + 1) * width) - Math.max(start, w.from + i * width));
      cells[i] += ms;
      if (ms && task !== null && !into.tasks[i].includes(task)) into.tasks[i].push(task);
    }
  }
}

export function machineDay(sources: TodaySources, w: TodayWindow): MachineDay {
  if (!(w.dayEnd > w.from && w.to >= w.from && w.to <= w.dayEnd)) throw new Error('invalid today window');
  const h = ring('heya', 'Heya'); h.wait = Array(96).fill(0);
  const rings = new Map<string, TodayRing>([['heya', h]]), agents = new Map<string, TodayAgent>();
  const result = results(), tasks: number[] = [];
  let workMs = 0, waitAgentMs = 0, waitApprovalMs = 0, main = false;
  const runs = new Map<string, TodayRun>();
  for (const run of sources.runs) {
    if (['locked', 'skipped_breaker'].includes(run.kind)) continue;
    if (run.running && runs.has(run.runDir) && !runs.get(run.runDir)!.running) continue;
    runs.set(run.runDir, run);
  }
  const attempts = [...runs.values()];
  for (const session of sources.sessions) {
    const t = union(session.turns, w);
    const a = union(sources.approvals.filter(a => a.session === session.session), w);
    const d = union(attempts.filter(d => d.session === session.session), w);
    const p = cut(t, a, true), wait = cut(cut(t, d, true), p, false), own = cut(cut(t, p, false), wait, false);
    const duration = (spans: Interval[]) => sum(spans.map(s => s.end - s.start));
    workMs += duration(own); waitAgentMs += duration(wait); waitApprovalMs += duration(p);
    if (t.length) { if (session.task === null) main = true; else tasks.push(session.task); }
    put(h, own, session.task, w); put(h, p, session.task, w, true);
  }
  const owners = new Map(sources.sessions.map(s => [s.session, s.task]));
  for (const run of attempts) {
    // 跨午夜的尝试带入用时，次数归开工日；零秒失败仍算一次。
    const counted = run.start >= w.from && run.start < w.to;
    if (!counted && !(run.end > w.from && run.start < w.to)) continue;
    const key = run.key === 'heya' ? 'other' : run.key, name = key === 'other' ? '其他' : run.name;
    let r = rings.get(key); if (!r) rings.set(key, r = ring(key, name));
    let agent = agents.get(key); if (!agent) agents.set(key, agent = { key, name, ms: 0, runs: 0, running: 0 });
    const ms = Math.max(0, Math.min(run.end, w.to) - Math.max(run.start, w.from));
    agent.ms += ms; if (run.running) agent.running++;
    put(r, [run], owners.get(run.session) ?? null, w);
    if (!counted) continue;
    agent.runs++;
    if (run.running) result.running++;
    else if (run.declared === 'success') result.done++;
    else if (run.declared === 'failure') result.partial++;
    else if (run.kind !== 'ok') {
      result.notStarted++;
      result.reasons[['quota', 'ratelimit'].includes(run.kind) ? 'quota' : run.kind === 'transient' ? 'network' : 'other']++;
    } else result.unknown++;
  }
  const familyNames = [...agents.keys()].filter(key => key !== 'other').sort((a, b) => a.localeCompare(b));
  // 失活轮截断与本机缺少对话文件只保留诊断，其他读源问题仍报不完整。
  return { schema: 1, machine: sources.machine, clockAt: w.to, from: w.from, to: w.to, complete: sources.issues.every(issue => DIAGNOSTIC_ISSUES.has(issue)),
    issues: [...new Set(sources.issues)], rings: [...rings.values()], heya: { workMs, waitAgentMs, waitApprovalMs, tasks: unique(tasks), otherTasks: 0, main },
    agents: [...agents.values()], results: result, agentCount: familyNames.length, familyNames };
}

export function mergeDays(days: MachineDay[]): TodayView {
  if (!days.length) throw new Error('today needs a machine');
  const first = days[0], rings = new Map<string, TodayRing>(), agents = new Map<string, TodayAgent>(), result = results();
  const heya: MachineDay['heya'] = { workMs: 0, waitAgentMs: 0, waitApprovalMs: 0, tasks: [], otherTasks: 0, main: false };
  for (const day of days) {
    if (day.from !== first.from || day.to !== first.to) throw new Error('today windows differ');
    for (const source of day.rings) {
      let target = rings.get(source.key); if (!target) rings.set(source.key, target = ring(source.key, source.name));
      if (source.wait && !target.wait) target.wait = Array(96).fill(0);
      if (source.otherTasks && !target.otherTasks) target.otherTasks = Array(96).fill(0);
      for (let i = 0; i < 96; i++) {
        target.cells[i] += source.cells[i]; target.tasks[i] = unique([...target.tasks[i], ...source.tasks[i]]);
        if (source.wait) target.wait![i] += source.wait[i];
        if (source.otherTasks) target.otherTasks![i] += source.otherTasks[i];
      }
    }
    for (const a of day.agents) {
      const target = agents.get(a.key) ?? { ...a, ms: 0, runs: 0, running: 0 };
      target.ms += a.ms; target.runs += a.runs; target.running += a.running; agents.set(a.key, target);
    }
    for (const key of ['workMs', 'waitAgentMs', 'waitApprovalMs'] as const) heya[key] += day.heya[key];
    heya.tasks.push(...day.heya.tasks); heya.main ||= day.heya.main;
    heya.otherTasks += day.heya.otherTasks;
    for (const key of ['done', 'partial', 'notStarted', 'unknown', 'running'] as const) result[key] += day.results[key];
    for (const key of ['quota', 'network', 'other'] as const) result.reasons[key] += day.results.reasons[key];
  }
  const sort = (a: TodayAgent, b: TodayAgent) => b.ms - a.ms || a.name.localeCompare(b.name);
  const keep = new Set([...agents.values()].filter(a => a.key !== 'other' && (a.ms >= 60_000 || a.running > 0)).sort(sort).slice(0, 6).map(a => a.key));
  for (const [key, a] of agents) {
    if (key === 'other' || keep.has(key)) continue;
    const other = agents.get('other') ?? { key: 'other', name: '其他', ms: 0, runs: 0, running: 0 };
    other.ms += a.ms; other.runs += a.runs; other.running += a.running; agents.set('other', other); agents.delete(key);
    const target = rings.get('other') ?? ring('other', '其他'), source = rings.get(key)!;
    if (source.otherTasks && !target.otherTasks) target.otherTasks = Array(96).fill(0);
    for (let i = 0; i < 96; i++) {
      target.cells[i] += source.cells[i]; target.tasks[i] = unique([...target.tasks[i], ...source.tasks[i]]);
      if (source.otherTasks) target.otherTasks![i] += source.otherTasks[i];
    }
    rings.set('other', target); rings.delete(key);
  }
  const ranked = [...agents.values()].sort(sort), ordered = [rings.get('heya')!, ...ranked.map(a => rings.get(a.key)!)];
  const nonzero = ordered.flatMap(r => r.cells).filter(n => n > 0).sort((a, b) => a - b);
  const levels = nonzero.length ? [0.25, 0.5, 0.75].map(p => {
    const i = (nonzero.length - 1) * p, lo = Math.floor(i); return nonzero[lo] + (nonzero[Math.ceil(i)] - nonzero[lo]) * (i - lo);
  }) : [];
  let busiest: TodayView['busiest'] = null;
  for (let cell = 0; cell < 96; cell++) {
    const ms = sum(ordered.map(r => r.cells[cell])); if (ms > (busiest?.ms ?? 0)) busiest = { cell, ms };
  }
  heya.tasks = unique(heya.tasks);
  const familyNames = [...new Set(days.flatMap(d => d.familyNames))].sort((a, b) => a.localeCompare(b));
  // 兼容对端仅因诊断记成不完整；无诊断的 false 或真实错误仍保留。
  const complete = (d: MachineDay) => d.complete || d.issues.length > 0 && d.issues.every(issue => DIAGNOSTIC_ISSUES.has(issue));
  return { updatedAt: Math.max(...days.map(d => d.clockAt)), from: first.from, to: first.to, rings: ordered, levels, busiest, heya,
    agents: ranked, results: result, complete: days.every(complete), issues: [...new Set(days.flatMap(d => d.issues))],
    machines: days.map(d => ({ name: d.machine, ok: complete(d), asOf: d.clockAt })),
    agentCount: familyNames.length, familyNames };
}
