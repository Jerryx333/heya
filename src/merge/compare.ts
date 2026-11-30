import type { DatabaseSync } from 'node:sqlite';
import { productionNode, runGates } from '../deploy/check.ts';
import type { GateFailure } from '../deploy/gate-failures.ts';
import { redact } from '../security/redact.ts';
import { ensureTestResults, saveTestResult, testResult } from '../store/test-results.ts';
import { MergeRefused } from './errors.ts';

type Results = Awaited<ReturnType<typeof runGates>>;
type Check = (revision: string, gates: string[][], phase: 'baseline' | 'candidate') => Promise<Results>;

function failures(results: Results) {
  return results.map(({ gate, code, failures }) => {
    if (code && !failures.length) throw new MergeRefused(`门槛 ${gate.join(' ')} 退出 ${code}，没有可比对的失败记录`);
    return failures.map(failure => ({ ...failure, name: redact(failure.name) }));
  });
}

function subtract(list: GateFailure[], known: GateFailure[]) {
  const counts = new Map<string, number>();
  const key = (failure: GateFailure) => JSON.stringify([failure.unit, failure.whole, failure.name]);
  for (const failure of known) {
    const id = key(failure);
    counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  return list.filter(failure => {
    const id = key(failure);
    const count = counts.get(id) ?? 0;
    if (count) counts.set(id, count - 1);
    return count === 0;
  });
}

function additions(list: GateFailure[], known: GateFailure[], gate: string[]) {
  const whole = new Set(known.filter(failure => failure.whole).map(failure => failure.unit));
  const blocked = list.find(failure => failure.whole && whole.has(failure.unit));
  if (blocked) throw new MergeRefused(`门槛 ${gate.join(' ')} 无法比对：${blocked.unit ?? '门槛'}在主线与候选均整体失败，需人工检查（${blocked.name}）`);
  return subtract(list, known);
}

function masks(whole: GateFailure, failure: GateFailure) {
  return whole.whole && (whole.unit === undefined || whole.unit === (failure.testFile ?? failure.unit));
}

function retryGate(gate: string[], list: GateFailure[]) {
  const files = [...new Set(list.flatMap(failure => failure.testFile ?? []))];
  return gate[0] === productionNode && gate[1] === 'scripts/test.mjs' && files.length
    ? [...gate.slice(0, 4), ...files] : gate;
}

export async function measureBaseline(db: DatabaseSync, base: string, check: Check,
  options: { baselineGates: string[][]; versions: Record<string, string>; fresh?: boolean },
) {
  ensureTestResults(db);
  const key = JSON.stringify({ ...options.versions, format: 3, gates: options.baselineGates });
  let baseline = options.fresh ? undefined : testResult(db, base, key);
  if (!baseline) {
    const first = failures(await check(base, options.baselineGates, 'baseline'));
    const pending = options.baselineGates.flatMap((gate, i) => first[i].length ? [{ gate: retryGate(gate, first[i]), i }] : []);
    const retry = pending.length ? failures(await check(base, pending.map(({ gate }) => gate), 'baseline')) : [];
    baseline = first.map(() => []);
    for (const [index, { i }] of pending.entries()) {
      // Keep only the occurrences observed in both runs.
      baseline[i] = subtract(first[i], subtract(first[i], retry[index]));
    }
    saveTestResult(db, base, key, baseline);
  }

  return baseline;
}

export async function compareGates(db: DatabaseSync, base: string, candidate: string, gates: string[][], check: Check,
  options: { baselineGates: string[][]; versions: Record<string, string> },
) {
  const baseline = await measureBaseline(db, base, check, options);
  const knownByGate = new Map(options.baselineGates.map((gate, i) => [JSON.stringify(gate), baseline[i]]));
  const initial = failures(await check(candidate, gates, 'candidate'));
  const pending = gates.flatMap((gate, i) => {
    const known = knownByGate.get(JSON.stringify(gate)) ?? [];
    const added = additions(initial[i], known, gate);
    return added.length ? [{ added, known, gate: retryGate(gate, added) }] : [];
  });
  const retry = pending.length ? failures(await check(candidate, pending.map(({ gate }) => gate), 'candidate')) : [];
  const remaining: string[] = [], flaky: string[] = [];
  for (const [i, { added, known, gate }] of pending.entries()) {
    const repeated = additions(retry[i], known, gate);
    const disappeared = subtract(added, repeated);
    remaining.push(...subtract(added, disappeared).map(failure => failure.name));
    for (const failure of subtract(repeated, added)) {
      if (added.some(first => masks(first, failure) || masks(failure, first))) remaining.push(failure.name);
    }
    for (const failure of disappeared) {
      if (!retry[i].some(item => masks(item, failure) || masks(failure, item))) flaky.push(failure.name);
    }
  }
  return { known: baseline.flat().length, failures: remaining.sort(), flaky: flaky.sort() };
}
