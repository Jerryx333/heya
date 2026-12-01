import { stableRoot } from '../release.ts';
import { AGY_UUID } from './runners/types.ts';
import { translate, agySessionStartOutput, AGY_QUESTION_REASON, type AgyRaw } from './runners/agy-dialect.ts';
import { agyTurnState } from './runners/agy-state.ts';
import { isWindows, privateFiles, syncHookDirectory } from '../platform/index.ts';
import { recordRoundTool, readRoundTools, roundTracking } from './round-journal.ts';
import { latinHeavyReport } from './round-checks.ts';
import { refusalReason } from './dispatch-refusal.ts';
import { habitsCommand } from './habits-command.ts';
import { useLocalPersonal } from './personal.ts';
import { randomBytes } from 'node:crypto';
import { appendFileSync, closeSync, constants, existsSync, fstatSync, fsyncSync, mkdirSync, openSync, readFileSync, readSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { aiwCalls, APPROVAL_RESET, browserReview, DAEMON_UNREACHABLE, GUARD_UNAVAILABLE, HOOK_GRACE_MS, HOOK_TIMEOUT, matchGuard, unregisteredAgyTool, MODEL_REVIEWED, OWNER_SILENT, ownerApproved, OWNER_UNREACHABLE, readGuard } from './guard.ts';
import { offlineRecovery } from './offline-recovery.ts';
import { logGuardDenied } from './guard-denied.ts';
import { DAEMON_BAD_RESPONSE, UNJUDGED_DAEMON_UNREACHABLE } from './guard-messages.ts';
import { preToolUseOutput } from './hook-output.ts';
import { HOOK_FRAME_LIMIT, askHookSocket, askHookSocketResult, pokeHookSocket, type HookRequest, type HookSocketResult } from './hook-socket.ts';
import { deliverPending } from './hook-deliver.ts';
import { hashAgentToken } from './token.ts';
import { progressPayload } from './progress.ts';
import { lessonFor, lessonReason } from './lessons.ts';
import { claudeStopRefusal } from './transcript.ts';
import { asksPlanLeft, leftoverReason, planLeftReason } from './stop-leftover.ts';
import { recordPrivacy } from '../setup/privacy.ts';
import { shellQuote } from '../security/shell.ts';
import { handsoffOn, handsoffSessionOn, logHandsoff } from './handsoff-flag.ts';
import { mergeGuardMatch, shadowWire, type ShadowWire } from './shadow-act.ts';
import { inGitTree, shadowOn } from './shadow-flag.ts';
import { statusline } from './statusline.ts';
const PROGRESS_MS = 300;
const PRETOOL_RETRY_MS = 400;
const PRETOOL_RESTART_MS = 8000;
const OFFLINE_READ_TOOLS = new Set(['Read', 'Glob', 'Grep', 'LS']);
const events = new Set(['Stop', 'StopFailure', 'UserPromptSubmit', 'Notification', 'SessionStart', 'SessionEnd', 'SubagentStop']);
// How long a hook waits for the daemon's hand-over before the agent goes on without it.
const DELIVER_MS = 5000;
// A 收工 Stop asks the daemon for unticked plan steps; slower than this, it ends as before.
const PLAN_LEFT_MS = 1500;

const limit = 4 * 1024 * 1024;
const contextLimit = 64 * 1024;

function readContext(home: string, token: string): string | undefined {
  let fd: number | undefined;
  try {
    // Check the opened inode; O_NONBLOCK also prevents a FIFO from hanging the hook.
    fd = openSync(join(home, 'agent', 'context', `${hashAgentToken(token)}.md`),
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > contextLimit) return;
    const buffer = Buffer.alloc(contextLimit + 1);
    let length = 0;
    while (length < buffer.length) {
      const count = readSync(fd, buffer, length, buffer.length - length, null);
      if (count === 0) return buffer.subarray(0, length).toString('utf8');
      length += count;
    }
    // The file may have grown after fstat.
  } catch { /* Context is optional; never report its path or content. */ }
  finally { if (fd !== undefined) closeSync(fd); }
}

async function readInput(): Promise<{ payload?: unknown; invalid?: true; oversized?: true }> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    const buffer = Buffer.from(chunk);
    size += buffer.length;
    if (size > limit) {
      chunks.length = 0;
      process.stdin.destroy();
      return { oversized: true };
    }
    chunks.push(buffer);
  }
  try { return { payload: JSON.parse(Buffer.concat(chunks).toString('utf8')) }; }
  catch { return { invalid: true }; }
}

function write(value: unknown): Promise<void> {
  return new Promise<void>((resolve, reject) => process.stdout.write(`${JSON.stringify(value)}\n`, error => error ? reject(error) : resolve()));
}

// The last argument of a codex start's PreToolUse hook selects its dialect.
const codex = process.argv[5] === 'codex';
const agy = process.argv[2] === 'agy';
const preToolUse = (decision: 'allow' | 'deny', reason?: string, context?: string) =>
  agy ? { decision, ...(decision === 'deny' ? { reason: reason ?? GUARD_UNAVAILABLE } : {}) } : preToolUseOutput(decision, codex, reason, context);
const hookFlags = (name: string) => process.argv.includes(name) || agy && (process.env.HEYA_HOOK_FLAGS ?? '').split(' ').includes(name);

// Known guard rules are judged locally; newer built-ins require the daemon.
const started = performance.now();
// This start's wait budget (approval TTL plus grace) comes from its own
// settings, so it always ends before Claude's hook timeout for that start.
// Settings without it (older starts) fall back to guard.json.
function budget(home: string | undefined): number {
  if (agy) {
    const ttl = process.env.HEYA_HOOK_TTL ?? '';
    return /^[1-9]\d{0,6}$/.test(ttl) ? Number(ttl) * 1000 + HOOK_GRACE_MS : HOOK_GRACE_MS;
  }
  const arg = process.argv[4] ?? '';
  if (/^[1-9]\d{0,9}$/.test(arg)) return Number(arg);
  return ((home ? readGuard(home, 'hook')?.ttlMs : undefined) ?? 3_600_000) + HOOK_GRACE_MS;
}
const remaining = (waitMs: number) => Math.max(0, started + waitMs - performance.now());

function daemonRestarting(result: HookSocketResult): boolean {
  return 'failure' in result && (result.failure === 'connect' || result.failure === 'closed');
}

async function askPretool(home: string, request: HookRequest, waitMs: number): Promise<{ result: HookSocketResult; retried: boolean; offline: boolean }> {
  const override = process.env.HEYA_TEST_PRETOOL_RESTART_MS ?? '';
  const window = /^\d{1,4}$/.test(override) ? Math.min(Number(override), PRETOOL_RESTART_MS) : PRETOOL_RESTART_MS;
  const deadline = performance.now() + window;
  let result = await askHookSocketResult(home, request, remaining(waitMs)), retried = false;
  let offline = 'failure' in result && result.failure === 'connect';
  while (daemonRestarting(result) && remaining(waitMs) > PRETOOL_RETRY_MS && performance.now() + PRETOOL_RETRY_MS <= deadline) {
    await delay(PRETOOL_RETRY_MS);
    if (!remaining(waitMs) || performance.now() > deadline) break;
    retried = true;
    result = await askHookSocketResult(home, request, remaining(waitMs));
    offline &&= 'failure' in result && result.failure === 'connect';
  }
  return { result, retried, offline };
}

// A known pitfall (lessons.ts) is denied with its fix and logged, so hits can be
// counted later. Lessons are advice: any failure in them lets the call through.
const LIVE_ROOT = stableRoot();
function lessonOf(home: string, call: Record<string, unknown>): string | undefined {
  try {
    const lesson = lessonFor(call.tool_name as string, call.tool_input, LIVE_ROOT, typeof call.cwd === 'string' ? call.cwd : undefined);
    if (!lesson) return;
    try { appendFileSync(join(home, 'agent', 'lessons.log'), `${new Date().toISOString()} ${lesson.id}\n`); } catch { /* Counting only. */ }
    if (lesson.advisory) { console.error(lesson.hint); return; }
    return lessonReason(lesson);
  } catch { return; }
}

// 影子判断（只记不拦）：开关开着时认出这次调用的动作类别，随进度或审批请求带给后台；
// 只带类别，不带命令和内容。关着或出任何错都不带，调用照旧。
function shadowOf(home: string, call: Record<string, unknown>): ShadowWire | undefined {
  try { return shadowWire(call, { inRepo: inGitTree, handsoffHome: home }); } catch { return; }
}
// 这次调用跑完报了失败：告诉后台这一条不算数。
async function shadowFailed(home: string, token: string, payload: unknown): Promise<void> {
  try {
    if (!shadowOn(home) || payload === null || typeof payload !== 'object' || Array.isArray(payload)) return;
    const call = payload as Record<string, unknown>;
    if (typeof call.tool_use_id === 'string' && call.tool_use_id) await askHookSocket(home, { v: 1, op: 'shadow', token, payload: { session_id: call.session_id, failed: call.tool_use_id } }, PROGRESS_MS);
  } catch { /* 只是记录。 */ }
}

function guardDeny(home: string | undefined, token: string | undefined, tool: unknown, code: string, reason: string) {
  logGuardDenied(home, code, tool, token);
  return preToolUse('deny', reason);
}

// The deadline can fire while guardTool is still waiting for the daemon.
let pretoolName: unknown;
async function guardTool(home: string | undefined, token: string | undefined, waitMs: number, input = readInput()): Promise<unknown> {
  // Drain stdin first so Claude never sees a broken pipe.
  const { payload } = await input;
  const call = payload !== null && typeof payload === 'object' && !Array.isArray(payload) ? payload as Record<string, unknown> : undefined;
  pretoolName = call?.tool_name;
  const deny = (code: string, reason: string) => guardDeny(home, token, call?.tool_name, code, reason);
  if (!home || !token) return deny('unavailable:no-token', GUARD_UNAVAILABLE);
  const diagnostic: { badFile?: true } = {};
  const guard = readGuard(home, 'hook', diagnostic);
  if (!guard) return deny(diagnostic.badFile ? 'unavailable:bad-file' : 'unavailable:no-file', GUARD_UNAVAILABLE);
  if (!call || typeof call.tool_name !== 'string') return deny('unavailable:bad-payload', GUARD_UNAVAILABLE);
  const localFallback = !agy && !hookFlags('--hosted');
  const recovery = localFallback && call.tool_name === 'Bash' && process.getuid !== undefined &&
    offlineRecovery((call.tool_input as Record<string, unknown>)?.command, process.env.HOME ?? '', resolve(LIVE_ROOT), call.cwd, process.getuid());
  const oversized = () => deny('unavailable:oversized-payload', '请求过大，超过后台守卫的 1 MiB 上限，操作没有执行。');
  const lesson = lessonOf(home, call);
  if (lesson) {
    if (recovery) {
      const probe: HookRequest = { v: 1, op: 'pretool', token, payload: call };
      if (Buffer.byteLength(JSON.stringify(probe)) >= HOOK_FRAME_LIMIT) return preToolUse('deny', lesson);
      const result = await askHookSocketResult(home, { ...probe, op: 'progress', payload: { session_id: call.session_id } },
        Math.min(PROGRESS_MS, remaining(waitMs)));
      if ('failure' in result && result.failure === 'connect') return;
    }
    return preToolUse('deny', lesson);
  }
  const rules = hookFlags('--triage') ? guard.rules : guard.rules.filter(rule => rule.builtin !== 'github-write');
  const match = unregisteredAgyTool(call.tool_name) ?? mergeGuardMatch(call.tool_name, call.tool_input) ?? matchGuard({ ...guard, rules }, call.tool_name, call.tool_input);
  const unjudged = !match && guard.unjudged === true;
  const review = !match && browserReview(guard, call.tool_name, call.tool_input, typeof call.cwd === 'string' ? call.cwd : process.cwd());
  // Locked and hosted tasks send every call to the daemon; hosted tasks have no offline fallback.
  const locked = hookFlags('--locked');
  const habit = call.tool_name === 'Bash' && habitsCommand((call.tool_input as Record<string, unknown>)?.command);
  const found = shadowOf(home, call);
  const shadow = found && (found.protected || shadowOn(home) || handsoffOn(home)) ? found : undefined;
  const artifactCheck = !locked && !found?.sub && found?.acts.some(act => act === 'merge' || act === 'push' || act === 'deploy');
  const handsOff = shadow?.protected || handsoffSessionOn(home, token) && (shadow?.unknown || shadow?.acts.includes('edit') && !shadow.exempt && !shadow.versionOnly);
  // Only send the presence of transport overrides, never their values.
  const gitSshOverride = Boolean(process.env.GIT_SSH || process.env.GIT_SSH_COMMAND);
  // Derive the guard metadata locally, even if the incoming payload already contains it.
  const request: HookRequest = { v: 1, op: 'pretool', token, payload: { ...call, unjudged: unjudged || undefined, gitSshOverride, shellPath: match?.id === 'merge-submit' ? process.env.PATH : undefined, ...(handsOff ? { handsoff: true } : {}), ...(review ? { review: true } : {}), ...(locked && !match && !review ? { locked: true } : {}), ...(shadow ? { shadow } : {}) } };
  // The frame limit includes the terminating newline.
  const requestTooLarge = () => Buffer.byteLength(JSON.stringify(request)) >= HOOK_FRAME_LIMIT;
  if (recovery && requestTooLarge()) return oversized();
  let progressOffline = true;
  if (!unjudged && !match && !review && !habit && !handsOff) {
    // Round readonly checks on direct edits need the path, not the file contents.
    const { tool_name, tool_input, cwd } = call;
    const directEdit = ['Write', 'Edit', 'MultiEdit', 'NotebookEdit'].includes(tool_name);
    const { file_path, notebook_path, workdir } = (tool_input ?? {}) as Record<string, unknown>;
    const roundCall = directEdit ? { tool_name, cwd, tool_input: { file_path, notebook_path, workdir } } : call;
    const progressResult = await askHookSocketResult(home, { v: 1, op: 'progress', token, payload: { session_id: call.session_id, round_call: roundCall, ...progressPayload(call.tool_name, call.tool_input), ...(shadow && !locked ? { shadow } : {}), ...(artifactCheck ? { artifactCheck } : {}) } },
      Math.min(artifactCheck ? 1800 : PROGRESS_MS, remaining(waitMs)));
    const progress = 'answer' in progressResult ? progressResult.answer : undefined;
    progressOffline = 'failure' in progressResult && progressResult.failure === 'connect';
    if (progress?.round_readonly === true && progress.decision === 'deny' && typeof progress.reason === 'string') return deny('round-readonly', progress.reason);
    if (!locked && progress?.autopilotAiwWrite !== true) return typeof progress?.artifactContext === 'string' ? preToolUseOutput(undefined, codex, undefined, progress.artifactContext) : undefined;
  }
  if (!recovery && requestTooLarge()) return oversized();
  const { result, retried, offline } = await askPretool(home, request, waitMs);
  const answer = 'answer' in result ? result.answer : undefined;
  const restarting = daemonRestarting(result);
  if (offline && progressOffline && recovery && !shadow?.protected) return;
  if (unjudged && restarting) {
    if (shadow?.protected) logHandsoff(home, 'protected');
    return deny('unjudged:daemon-unreachable', UNJUDGED_DAEMON_UNREACHABLE);
  }
  if (!answer && shadow?.protected) {
    logHandsoff(home, 'protected');
    if (restarting) return deny('daemon-unreachable', DAEMON_UNREACHABLE);
    return deny('protected', '任务不能删除或改写主导不动手的开关和会话标记。');
  }
  if (!unjudged && !answer && handsOff && !match && !review && !habit && !locked) {
    logHandsoff(home, 'error');
    return agy ? deny('daemon-unreachable', DAEMON_UNREACHABLE) : undefined;
  }
  if (localFallback && restarting && locked && !match && !review && !habit && !handsOff && !shadow?.protected
    && OFFLINE_READ_TOOLS.has(call.tool_name)) return;
  // Tell the agent that this call went through approval, so it does not
  // conclude the guard missed it.
  if (answer?.decision === 'allow') {
    const context = typeof answer.artifactContext === 'string' ? answer.artifactContext : undefined;
    if (unjudged && !answer.via && answer.reviewed !== true || answer.verifiedRepository === true || handsOff && !match && !review && !answer.via || habit && !answer.via || locked && !match && !review) {
      return context ? preToolUseOutput(undefined, codex, undefined, context) : undefined;
    }
    return preToolUse('allow', undefined, [answer.via === 'autopilot' ? '这条操作已由任务的自动驾驶放行，并登记在任务流水里。' : answer.reviewed === true ? MODEL_REVIEWED : ownerApproved(answer.via), context].filter(Boolean).join('\n\n') || undefined);
  }
  // The daemon restarted while this call's card was open: the retry reaches it as a replay of a voided approval.
  if (retried && answer?.decision === 'deny' && answer.result === 'replayed') return deny('approval-reset', APPROVAL_RESET);
  const timedOut = 'failure' in result && result.failure === 'timeout';
  const fallback = restarting ? DAEMON_UNREACHABLE : timedOut ? HOOK_TIMEOUT : DAEMON_BAD_RESPONSE;
  const code = typeof answer?.reason === 'string' && answer.reason ? 'daemon-denied'
    : restarting ? 'daemon-unreachable' : timedOut ? 'timeout' : 'bad-response';
  return deny(code, refusalReason(answer, fallback));
}

async function reviewPosttool(home: string, token: string, payload: unknown): Promise<void> {
  if (!existsSync(join(home, 'agent', 'autopilot-review', hashAgentToken(token))) || !payload || typeof payload !== 'object') return;
  const call = payload as Record<string, unknown>, input = call.tool_input as Record<string, unknown> | undefined;
  if (call.tool_name !== 'Bash' || call.agent_id !== undefined || call.is_interrupt === true
    || typeof call.session_id !== 'string' || typeof call.tool_use_id !== 'string'
    || typeof input?.command !== 'string' || input.command.length > 32_768 || !aiwCalls(input.command)?.calls.length) return;
  const response = call.tool_response;
  const fields = typeof response === 'object' && response !== null ? response as Record<string, unknown> : undefined;
  const streams = [response, fields?.stdout, fields?.stderr];
  const background = (typeof fields?.backgroundTaskId === 'string' && fields.backgroundTaskId.length > 0)
    || [...streams, fields?.message].some(stream => typeof stream === 'string' && /^\s*(?:Command )?running in background\b/im.test(stream));
  // Send only candidate diagnostics. The daemon resolves paths and reads the evidence.
  const output = streams.flatMap(stream => typeof stream === 'string' ? [
    stream.split(/\r?\n/).filter(line => /^(?:\[ai-worker\] (?:实际执行方|全文)|全文)[：:]/.test(line)).join('\n'),
  ] : []);
  await askHookSocket(home, { v: 1, op: 'posttool', token, payload: {
    session_id: call.session_id, tool_use_id: call.tool_use_id, tool_name: call.tool_name,
    command: input.command, ...(background ? { background } : {}), output: output.some(stream => stream.length > 32_768) ? [] : output,
  } }, DELIVER_MS);
}

// Messages waiting for this busy task session (hook-deliver.ts): asked for only
// while its flag file is there, and never for a subagent's tool call or one the owner
// interrupted, whose context would be lost. Undefined when nothing is handed over.
async function handOver(home: string, token: string, event: string, payload: unknown): Promise<unknown> {
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload) || !deliverPending(home, token)) return;
  const call = payload as Record<string, unknown>;
  if (call.agent_id !== undefined || call.is_interrupt === true) return;
  const answer = await askHookSocket(home, { v: 1, op: 'deliver', token, payload: { event, session_id: call.session_id, prompt_id: call.prompt_id, transcript_path: call.transcript_path,
    ...(event === 'Stop' ? { apiRefusalCategory: call.apiRefusalCategory } : {}) } }, DELIVER_MS);
  if (typeof answer?.context === 'string' && answer.context) return { hookSpecificOutput: { hookEventName: event, additionalContext: answer.context } };
}

// A 收工 Stop whose plan has steps not ticked goes back once too; no daemon or no answer, no reason.
async function planLeftOf(home: string, token: string, payload: unknown): Promise<string | undefined> {
  if (!payload || typeof payload !== 'object') return;
  const call = payload as Record<string, unknown>;
  if (call.agent_id !== undefined || call.stop_hook_active === true) return;
  const plan = asksPlanLeft(payload);
  const text = call.last_assistant_message;
  if (!plan && !roundTracking(home, token) && !(typeof text === 'string' && (text.includes('已上线') || latinHeavyReport(text)))) return;
  const answer = await askHookSocket(home, { v: 1, op: 'planleft', token,
    payload: { ...call, round_tools: readRoundTools(home, token), check_plan: plan } }, PLAN_LEFT_MS);
  return [plan ? planLeftReason(answer?.left) : undefined, typeof answer?.reason === 'string' ? answer.reason : undefined].filter(Boolean).join('\n') || undefined;
}

const permission = (decision: Record<string, unknown>) => ({ hookSpecificOutput: { hookEventName: 'PermissionRequest', decision } });

// AskUserQuestion and ExitPlanMode reach the owner as buttons; every failure
// denies so that Claude falls back to asking in text. Other tools are left
// to Claude's own permission mode.
async function askOwner(home: string | undefined, token: string | undefined, waitMs: number): Promise<unknown> {
  const input = await readInput();
  const payload = input.payload;
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) return;
  const call = payload as Record<string, unknown>;
  if (call.tool_name !== 'AskUserQuestion' && call.tool_name !== 'ExitPlanMode') return;
  const unreachable = permission({ behavior: 'deny', message: OWNER_UNREACHABLE });
  if (!home || !token) return unreachable;
  const answer = await askHookSocket(home, { v: 1, op: 'permission', token, payload: call }, remaining(waitMs));
  if (answer?.behavior === 'allow' && answer.updatedInput !== null && typeof answer.updatedInput === 'object' && !Array.isArray(answer.updatedInput))
    return permission({ behavior: 'allow', updatedInput: answer.updatedInput });
  if (answer?.behavior === 'deny' && typeof answer.message === 'string' && answer.message) return permission({ behavior: 'deny', message: answer.message });
  return unreachable;
}

// A synchronous hook answers within its budget, counted from process start
// and covering stdin too; when time runs out it answers `fallback`.
async function answerSync(work: (waitMs: number) => Promise<unknown>, fallback: unknown, failure: string, timeoutOrError?: (code: string) => void): Promise<void> {
  const waitMs = budget(process.env.HEYA_HOME);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<unknown>(resolve => { timer = setTimeout(() => { timeoutOrError?.('timeout'); resolve(fallback); }, remaining(waitMs)); });
  try {
    const output = await Promise.race([work(waitMs), timeout]);
    if (output !== undefined) await write(output);
  } catch {
    timeoutOrError?.(agy ? 'timeout' : 'hook-error');
    if (agy) { await write(fallback); process.exit(0); }
    // Exit code 2 blocks the call even if the JSON answer was lost.
    process.stderr.write(`heya-hook: ${failure}\n`);
    process.exitCode = 2;
  } finally { clearTimeout(timer); }
  // Unfinished stdin or socket work must not keep the hook alive past its answer.
  process.exit(process.exitCode ?? 0);
}

// Agent sessions run bin/agent/rm ahead of /bin/rm: a recursive delete
// goes to the Trash. Claude Code reads this file before every Bash command, after the
// shell profile has built PATH, so the directory stays first.
const AGENT_BIN = join(stableRoot(), 'bin', 'agent');
function agentPath(envFile: string | undefined): void {
  if (!envFile) return;
  const line = `export PATH=${shellQuote(AGENT_BIN)}:"$PATH"\n`;
  let current = '';
  try { current = readFileSync(envFile, 'utf8'); } catch { /* Not written yet. */ }
  if (!current.includes(line)) appendFileSync(envFile, line);
}

async function spoolEvent(home: string, token: string, event: string, input: Awaited<ReturnType<typeof readInput>>, generation?: string): Promise<void> {
  const agent = join(home, 'agent'), spool = join(agent, 'spool');
  for (const directory of [agent, spool]) {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    privateFiles.protect(directory, 0o700);
  }
  const name = `${Date.now()}-${process.pid}-${randomBytes(12).toString('hex')}`;
  const temporary = join(spool, `.tmp-${name}`);
  try {
    const fd = openSync(temporary, 'wx', 0o600);
    try {
      // The start generation comes from this start's settings (hook argument).
      const gen = /^[1-9]\d{0,8}$/.test(generation ?? '') ? { gen: Number(generation) } : {};
      writeFileSync(fd, JSON.stringify({ v: 1, event, token, receivedAt: Date.now(), ...gen, ...input }));
      fsyncSync(fd);
    } finally { closeSync(fd); }
    renameSync(temporary, join(spool, `${name}.json`));
    syncHookDirectory(spool);
  } finally {
    try { unlinkSync(temporary); } catch { /* Already renamed, or never created. */ }
  }
  await pokeHookSocket(home);
}

async function agyHook(home: string | undefined, token: string | undefined): Promise<void> {
  if (!home || !token || !process.env.HEYA_HOOK_BIN) return write({});
  const event = process.argv[3];
  const handle = async (waitMs: number) => {
    const { payload } = await readInput();
    const raw = payload as AgyRaw | undefined;
    if (!raw || raw.hookEventName !== event || typeof raw.conversationId !== 'string' || !AGY_UUID.test(raw.conversationId))
      return event === 'PreToolUse' ? guardDeny(home, token, raw?.toolCall?.name, 'unavailable:bad-payload', GUARD_UNAVAILABLE) : {};
    const state = agyTurnState(home, raw.conversationId), before = state.read(), now = Date.now();
    const { events: translated, nextState } = translate(raw, before, now);
    if (event === 'PreToolUse') {
      if (raw.toolCall?.name === 'ask_question' || raw.toolCall?.name === 'ask_permission') return guardDeny(home, token, raw.toolCall.name, 'agy-question', AGY_QUESTION_REASON);
      if (!translated.length) return guardDeny(home, token, raw.toolCall?.name, 'unavailable:bad-payload', GUARD_UNAVAILABLE);
      const result = await guardTool(home, token, waitMs, Promise.resolve({ payload: translated[0].payload }));
      return result && (result as { decision?: unknown }).decision === 'deny' ? result : preToolUse('allow');
    }
    if (nextState && nextState !== before) state.write(nextState, now);
    for (const item of translated) await spoolEvent(home, token, item.event, { payload: item.payload }, process.env.HEYA_HOOK_GEN);
    if (!nextState && before) state.write(null, now);
    const row = process.env.HEYA_SESSION_ROW ?? '';
    if (event === 'SessionStart' && /^[1-9]\d*$/.test(row)) {
      try {
        const persona = readFileSync(join(home, 'agent', `persona-${row}.md`), 'utf8');
        return JSON.parse(agySessionStartOutput([persona, readContext(home, token)].filter(Boolean).join('\n\n')));
      } catch { /* A session may have been closed already. */ }
    }
    return {};
  };
  if (event === 'PreToolUse') return answerSync(handle, preToolUse('deny', HOOK_TIMEOUT), '守卫失败，操作已拒绝', code => logGuardDenied(home, code, pretoolName, token));
  await write(await handle(0));
}

async function main(): Promise<void> {
  const event = process.argv[2];
  const { HEYA_HOME: home, HEYA_AGENT_TOKEN: token } = process.env;
  if (agy && (!home || !token || !process.env.HEYA_HOOK_BIN)) return write({});
  if (home) useLocalPersonal(home);
  if (agy) return agyHook(home, token);
  if (event === 'PermissionRequest') return answerSync(waitMs => askOwner(home, token, waitMs),
    permission({ behavior: 'deny', message: OWNER_SILENT }), '提问转发失败');
  if (event === 'PreToolUse') return answerSync(waitMs => guardTool(home, token, waitMs),
    preToolUse('deny', HOOK_TIMEOUT), '守卫失败，操作已拒绝', code => logGuardDenied(home, code, pretoolName, token));
  if (event === 'PostToolUse' || event === 'PostToolUseFailure') {
    const input = await readInput();
    if (!home || !token) return;
    if (event === 'PostToolUse') {
      await reviewPosttool(home, token, input.payload);
      recordRoundTool(home, token, input.payload);
    }
    if (event === 'PostToolUseFailure') await shadowFailed(home, token, input.payload);
    const output = await handOver(home, token, event, input.payload);
    if (output !== undefined) await write(output);
    return;
  }
  if (!events.has(event)) return;
  if (!home || !token) { process.stderr.write('heya-hook: HEYA_HOME and HEYA_AGENT_TOKEN are required\n'); return; }
  if (event === 'SessionStart') {
    try { agentPath(process.env.CLAUDE_ENV_FILE); }
    catch { process.stderr.write('heya-hook: agent PATH could not be set\n'); }
  }
  const input = await readInput();
  // A 收工 report over a command still running goes back once, before anything is recorded: the turn goes on.
  // Only Claude Code's Stop lists background_tasks, so a Codex Stop is never sent back. If the answer cannot be
  // written, the Stop is recorded as before, so the task never waits on a turn that ended (codex-sol 评审).
  const stop = event === 'Stop' && input.payload && typeof input.payload === 'object' ? input.payload as Record<string, unknown> : undefined;
  const safeguard = stop && claudeStopRefusal(stop);
  const leftover = stop && !safeguard ? leftoverReason(stop) ?? await planLeftOf(home, token, stop) : undefined;
  if (leftover) {
    try { await write({ decision: 'block', reason: leftover }); return; }
    catch { /* Recorded below. */ }
  }
  await spoolEvent(home, token, event, input, process.argv[3]);
  // The Stop is spooled first: the daemon ends its turn before handing the next messages over.
  if (event === 'Stop') {
    const output = await handOver(home, token, event, input.payload);
    if (output !== undefined) await write(output);
  }
  if (event === 'SessionStart' && input.payload !== null && typeof input.payload === 'object'
    && 'source' in input.payload && (input.payload.source === 'startup' || input.payload.source === 'clear')) {
    // Sessions run under herdr: record what macOS grants it, in the background.
    if (input.payload.source === 'startup') recordPrivacy(home);
    const context = readContext(home, token);
    if (context !== undefined) {
      await write({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: context } });
    }
  }
}

// Broken output pipes must not produce an uncaught error containing runtime details.
process.stdout.on('error', () => {});
process.stderr.on('error', () => {});
try {
  if (isWindows && process.argv[2] === 'statusline') await statusline();
  else await main();
}
catch { if (agy) await write(process.argv[3] === 'PreToolUse' ? guardDeny(process.env.HEYA_HOME, process.env.HEYA_AGENT_TOKEN, pretoolName, 'hook-error', GUARD_UNAVAILABLE) : {}); else process.stderr.write('heya-hook: event could not be recorded\n'); }
process.exitCode ??= 0;
