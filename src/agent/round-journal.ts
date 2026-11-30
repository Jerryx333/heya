import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { hashAgentToken } from './token.ts';
import { highRiskTaskPath, ROUND_PATH_COUNT, validRoundPath } from './task-risk-paths.ts';
import { toolFacts } from './round-checks.ts';

export const roundMarker = (home: string, hash: string) => join(home, 'agent', 'round-checks', hash);
export function roundTracking(home: string, token: string): boolean {
  try { return existsSync(roundMarker(home, hashAgentToken(token))); } catch { return false; }
}
export function readRoundTools(home: string, token: string): unknown[] {
  return readRoundToolsByHash(home, hashAgentToken(token));
}
export function readRoundToolsByHash(home: string, hash: string): unknown[] {
  try {
    const data = JSON.parse(readFileSync(roundMarker(home, hash) + '.json', 'utf8'));
    return Array.isArray(data) ? data : [];
  } catch { return []; }
}
// Main-thread successful calls only. Store timestamps, flags and bounded paths, never commands or tool content.
// No socket call: Stop carries these facts in its existing planleft request.
export function recordRoundTool(home: string, token: string, payload: unknown): void {
  try {
    if (!roundTracking(home, token) || !payload || typeof payload !== 'object') return;
    const call = payload as Record<string, unknown>;
    if (call.agent_id !== undefined || call.is_interrupt === true || typeof call.session_id !== 'string') return;
    const facts = toolFacts(call, typeof call.cwd === 'string' ? call.cwd : process.cwd());
    if (!facts.changed && !facts.deployed && !facts.paths.length) return;
    const old = readRoundTools(home, token), at = Date.now();
    const entries = (['changed', 'deployed'] as const).flatMap(kind => {
      const previous = old.find(e => e && typeof e === 'object' && (e as Record<string, unknown>)[kind] === true && (e as Record<string, unknown>).session === call.session_id);
      return facts[kind] ? [{ session: call.session_id, at, [kind]: true }] : previous ? [previous] : [];
    });
    const previous = old.flatMap(entry => {
      const value = entry as { session?: unknown; at?: unknown; risky?: unknown; paths?: unknown };
      return value?.session === call.session_id && typeof value.at === 'number' && Array.isArray(value.paths)
        ? value.paths.filter(validRoundPath).map(path => ({ path, at: value.at as number, risky: value.risky === true || value.risky === undefined && highRiskTaskPath(path) })) : [];
    });
    const paths = new Map(previous.map(entry => [entry.path, entry]));
    for (const path of facts.paths) paths.set(path, { path, at, risky: path === facts.riskyPath || paths.get(path)?.risky === true });
    // A newer ordinary edit must not evict the last high-risk edit in this round.
    const newest = [...paths.values()].sort((a, b) => b.at - a.at);
    const risk = newest.find(entry => entry.risky);
    const kept = risk ? [risk, ...newest.filter(entry => entry !== risk)] : newest;
    const pathEntries = kept.slice(0, ROUND_PATH_COUNT)
      .map(entry => ({ session: call.session_id, at: entry.at, paths: [entry.path], risky: entry.risky }));
    const path = roundMarker(home, hashAgentToken(token)) + '.json', temporary = `${path}.${process.pid}`;
    mkdirSync(join(home, 'agent', 'round-checks'), { recursive: true, mode: 0o700 });
    writeFileSync(temporary, JSON.stringify([...entries, ...pathEntries]), { mode: 0o600 });
    renameSync(temporary, path);
  } catch { /* Tool completion must never fail because of a check. */ }
}
