import { hostname } from 'node:os';
import type { DutyPeer } from './duty-peer.ts';
import { dutyMonitor } from './duty-watch.ts';
import { dutyRole, localNames } from './duty.ts';
import { execFile } from 'node:child_process';
import { appendFileSync, mkdirSync, readFileSync, unlinkSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { createReviewModel } from '../core/review.ts';
import type { Config } from '../config/index.ts';
import { prepareTaskStart, type TaskStartDeps } from '../agent/tasks.ts';
import type { AgentSession, Store } from '../store/index.ts';
import { triageTaskEvent, type NewProposal, type ProposalKind } from '../store/triage.ts';
import { redact, rememberSecret } from '../security/redact.ts';
import { eventNumber, GitHubSource, type GhRun } from './github.ts';
import { jevClassifier } from './jev.ts';
import { draftReply, proposalCardText, safeBody, type GhWrite } from './proposals.ts';
import { cwdFor } from './tasks.ts';
import { TriageWatcher } from './watch.ts';

const run = promisify(execFile);
function ghProcess(args: string[], signal?: AbortSignal, timeout = 15_000) {
  return run('gh', args, { signal, timeout, maxBuffer: 4 * 1024 * 1024,
    env: { ...process.env, GH_PROMPT_DISABLED: '1', GH_HOST: 'github.com', GH_PAGER: 'cat', NO_COLOR: '1' } });
}
function httpOutput(stdout: string) {
  const match = /^HTTP\/\S+ (\d+)[^\r\n]*\r?\n([\s\S]*?)\r?\n\r?\n/.exec(stdout);
  if (!match) return;
  const headers: Record<string, string> = {};
  for (const line of match[2].split(/\r?\n/)) {
    const at = line.indexOf(':');
    if (at > 0) headers[line.slice(0, at).toLowerCase()] = line.slice(at + 1).trim();
  }
  return { status: Number(match[1]), headers, stdout: stdout.slice(match[0].length) };
}
export function githubRead(signal?: AbortSignal): GhRun {
  return async (args, opts) => {
    const command = ['api', '--hostname', 'github.com', '--include', '--method', 'GET', args[1]];
    try {
      const { stdout } = await ghProcess(command, signal, opts?.timeoutMs);
      return httpOutput(stdout) ?? { status: 200, stdout, headers: {} };
    } catch (error) {
      const { stdout, stderr } = error as { stdout?: string; stderr?: string };
      const response = stdout && httpOutput(stdout);
      if (response && response.status >= 400)
        return { ...response, stdout: response.stdout || stderr || '' };
      throw new Error('GitHub read failed');
    }
  };
}
function githubWrite(signal: AbortSignal): GhWrite {
  return async args => {
    try { return { status: 0, stdout: (await ghProcess(args, signal)).stdout }; }
    catch (error) {
      const failure = error as { code?: number | string; signal?: string; stderr?: string; stdout?: string };
      if (typeof failure.code === 'number' && !failure.signal)
        return { status: failure.code, stdout: failure.stdout ?? '', stderr: failure.stderr };
      throw new Error('GitHub write outcome unknown');
    }
  };
}
function key(): string | undefined {
  return process.env.TYPESAFE_API_KEY?.trim() || (() => {
    try { return readFileSync(join(homedir(), '.config', 'typesafe', 'key'), 'utf8').trim(); } catch { return undefined; }
  })();
}
export function triageFiles(home: string) {
  return { dir: join(home, 'triage'), pause: join(home, 'triage', 'pause.json'), poll: join(home, 'triage', 'poll'),
    log: join(home, 'logs', 'triage.jsonl') };
}
export function triagePaused(home: string): boolean {
  try { return JSON.parse(readFileSync(triageFiles(home).pause, 'utf8')).paused === true; } catch { return false; }
}
export function registerTriageSecrets(): void {
  for (const name of ['GH_TOKEN', 'GITHUB_TOKEN', 'TYPESAFE_API_KEY']) if (process.env[name]) rememberSecret(process.env[name]!);
  const apiKey = key();
  if (apiKey) rememberSecret(apiKey);
}

export async function proposeForTask(store: Store, source: GitHubSource, session: Pick<AgentSession, 'logical'>,
  payload: Record<string, unknown>, ttlMs: number, now: () => number, outlet: string, signal?: AbortSignal) {
  const match = /^task:([1-9]\d*)$/.exec(session.logical), taskId = Number(match?.[1]);
  const e = match && triageTaskEvent(store, taskId);
  if (!e || e.outcome?.kind !== 'task' || e.outcome.taskId !== taskId || (payload.eventId !== undefined && payload.eventId !== e.id)) return { ok: false, error: 'triage-task-required' };
  const kind = payload.kind as ProposalKind;
  if (kind !== 'merge' && kind !== 'review' && kind !== 'reply') return { ok: false, error: 'invalid-proposal' };
  const body = payload.body;
  if (body !== undefined && (typeof body !== 'string' || body.length > 8000 || !body.trim() || !safeBody(body))) return { ok: false, error: 'invalid-body' };
  if (typeof body !== 'string') return { ok: false, error: 'body-required' };
  if (kind === 'reply' && e.kind !== 'issue') return { ok: false, error: 'issue-required' };
  const number = kind === 'reply' ? eventNumber(e) : Number(payload.pr);
  if (!Number.isSafeInteger(number) || number < 1 || (kind === 'review' && (e.kind !== 'pr' || number !== eventNumber(e))) ||
    (kind === 'merge' && e.outcome.role !== 'fix')) return { ok: false, error: 'invalid-target' };
  const p: NewProposal = { eventId: e.id, taskId, kind, trial: false, args: { repo: e.repo, number,
    ...(body === undefined ? {} : { body }), ...(kind === 'reply' && payload.close === true ? { close: true } : {}) } };
  if (kind !== 'reply') {
    try {
      const remote = await source.read(`repos/${e.repo}/pulls/${number}`);
      if (remote?.state !== 'open' || !/^[a-f0-9]{40}$/i.test(remote.head?.sha ?? '')) return { ok: false, error: 'invalid-target' };
      p.args.headSha = remote.head.sha;
    } catch { return { ok: false, error: 'github-unavailable' }; }
  }
  if (signal?.aborted) return { ok: false, error: 'stopped' };
  const proposal = store.proposalCreate(p, proposalCardText(p, e), ttlMs, now(), outlet);
  return { ok: true, id: proposal.id };
}

export function startTriage(config: Config, home: string, task: TaskStartDeps, outlet: string, stop?: AbortSignal, peer?: DutyPeer) {
  if (!config.triage || config.agent?.runtime !== 'hc') return;
  const settings = config.triage, files = triageFiles(home), { store, now } = task;
  const abort = new AbortController(), signal = abort.signal;
  mkdirSync(files.dir, { recursive: true, mode: 0o700 });
  mkdirSync(join(home, 'logs'), { recursive: true, mode: 0o700 });
  registerTriageSecrets();
  const source = new GitHubSource({ gh: githubRead(signal), owner: settings.policy.owner, ciActiveDays: settings.ciActiveDays, now });
  const review = config.agent.review, model = review && createReviewModel(review.model ?? config.model);
  const log = (line: string) => {
    try { appendFileSync(files.log, redact(JSON.stringify({ at: now(), ...JSON.parse(line) })) + '\n', { mode: 0o600 }); }
    catch { console.error('triage: log unavailable'); }
  };
  const ttl = settings.cardTtlHours * 3_600_000;
  const watcher = new TriageWatcher({ store, source,
    role: peer?.role ?? dutyRole(store, hostname().replace(/\.local$/, ''), localNames(home).includes(settings.duty.default) ? hostname().replace(/\.local$/, '') : settings.duty.default),
    sync: peer && (() => peer.sync()), monitor: peer && dutyMonitor(store, peer, source, settings.duty.staleMinutes, outlet, now), classify: jevClassifier({ fetch, key, now }), policy: settings.policy, cardTtlMs: ttl,
    startTask: payload => prepareTaskStart(payload, { ...task, defaultCwd: payload.cwd, via: 'app' }),
    sendToTask: (id, text) => { const sent = store.sendAgentTask(id, text, now()); if (sent) queueMicrotask(task.poke); return sent; },
    draft: e => draftReply(e, { model, timeoutMs: review?.timeoutMs ?? settings.timeoutMs, signal }),
    cwd: (repo, stop) => cwdFor(repo, settings.cwdRoot, home, stop),
    now, log, paused: () => triagePaused(home), gh: githubWrite(signal), timezone: config.timezone ?? 'UTC', outlet,
    timeoutMs: settings.timeoutMs, pollSeconds: settings.pollSeconds, ciPollSeconds: settings.ciPollSeconds,
    forcePoll: () => { try { unlinkSync(files.poll); return true; } catch { return false; } } });
  stop?.addEventListener('abort', () => { abort.abort(); void watcher.stop(); }, { once: true });
  if (!stop?.aborted) watcher.start();
  return { stop: () => { abort.abort(); return watcher.stop(); },
    propose: (session: Pick<AgentSession, 'logical'>, payload: Record<string, unknown>) => proposeForTask(store, source, session, payload, ttl, now, outlet, signal) };
}
export const triageKey = key;
