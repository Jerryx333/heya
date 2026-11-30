import { chmodSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { Expect } from './cassette.ts';

// What recording and replay share: the config a flow runs under and the state it ends in.
export const OWNER = '111';
// An approval that runs nothing harmful: the guarded flow asks for this command.
export const PROBE_RULE = { id: 'replay-probe', label: '回放探针', tool: '^Bash$', command: '^echo heya-replay-guarded\\b', why: '录制回放用的审批，只回显一行字' };

export function replayConfig(home: string, agent: Record<string, unknown>): Record<string, unknown> {
  return {
    discord: { transport: 'file', ownerUserId: OWNER, inbox: join(home, 'inbox'), outbox: join(home, 'outbox') },
    model: { provider: 'faux', responses: ['done'], tokensPerSecond: 0 },
    // The cassettes were recorded on the owner's heya, which calls them 老板.
    agent: { ...agent, callName: '老板', guard: { rules: [PROBE_RULE] } },
  };
}

// The real daemon stops unless the Agent 名录 has switched, which needs the dispatch
// consumer (aiw) it probes. Recording and replay both run with an empty HOME, so
// both get this stand-in: it answers `capabilities` and can run no dispatch — these flows
// only use the replay probe rule. Returns the path for HEYA_AIW_BIN.
export function offlineDispatch(home: string): string {
  const aiw = join(home, 'dispatch', 'bin', 'aiw');
  mkdirSync(dirname(aiw), { recursive: true });
  writeFileSync(aiw, '#!/bin/sh\nif [ "$1" = capabilities ]; then\n  echo \'{"capabilities":["tool-templates-v1","agent-runtime-v1"]}\'\nelse\n  exit 1\nfi\n');
  chmodSync(aiw, 0o700);
  writeFileSync(join(home, 'dispatch', 'tools.json'), JSON.stringify({ version: 1, capabilities: ['tool-templates-v1'], tools: {
    'claude-code': { kind: 'cli', adapter: 'claude', bin: 'claude', argv_rw: [], argv_ro: [] },
    codex: { kind: 'cli', adapter: 'codex', bin: 'codex', argv_rw: [], argv_ro: [] },
  } }));
  return aiw;
}

// The words of a `-c` line hc builds: each one shellQuote'd, so single-quoted
// with `'\''` for a quote inside. Anything else is not a line hc built.
const commandWords = (line: string): string[] => {
  const words: string[] = [];
  let i = 0;
  while (i < line.length) {
    if (line[i] === ' ') { i++; continue; }
    if (line[i] !== "'") return [];
    i++;
    let word = '';
    for (;;) {
      if (i >= line.length) return [];
      if (line.slice(i, i + 4) === "'\\''") { word += "'"; i += 4; continue; }
      if (line[i] === "'") { i++; break; }
      word += line[i++];
    }
    words.push(word);
  }
  return words;
};

// The Claude settings file heya starts the agent with, from the argv hc runs.
// Since #1002 the program and its arguments are one shell-quoted `-c` line;
// older argv lists them as separate words.
export function settingsOf(argv: readonly string[]): string | undefined {
  const at = argv.indexOf('--settings');
  if (at >= 0) return argv[at + 1];
  for (const arg of argv) {
    if (!arg.startsWith('exec ')) continue;
    const words = commandWords(arg.slice('exec '.length)), found = words.indexOf('--settings');
    if (found >= 0) return words[found + 1];
  }
  return undefined;
}

// The rows a flow is judged by: what was asked, what went out, the session's
// and approvals' end states. Times and random IDs are left out, and so is the
// context size read from the transcript: whether Claude has written its last
// line by the time heya reads it at Stop is a race, live as on replay.
const QUERIES: Record<string, string> = {
  agent_requests: 'SELECT requestId, logical, destination, replyTo, status, origin FROM agent_requests ORDER BY createdAt, requestId',
  outbox: 'SELECT toUser, replyTo, content, chunk, chunks, status, approvalId IS NOT NULL AS approval FROM outbox ORDER BY id',
  agent_sessions: 'SELECT logical, kind, status, sessionId, startGen, transcriptPath, seat, pendingAction FROM agent_sessions ORDER BY id',
  approvals: 'SELECT tool, preview, status, decidedBy FROM approvals ORDER BY createdAt',
  agent_interrupts: 'SELECT logical, requestId, keys FROM agent_interrupts ORDER BY createdAt',
  agent_tasks: 'SELECT id, title, kind, status, turns FROM agent_tasks ORDER BY id',
  conversation_events: 'SELECT kind, outlet, requestId, text FROM conversation_events ORDER BY id',
};
export function expectedState(home: string): Expect {
  if (!existsSync(join(home, 'heya.db'))) return {};
  const db = new DatabaseSync(join(home, 'heya.db'), { readOnly: true });
  try {
    return Object.fromEntries(Object.entries(QUERIES).map(([table, sql]) =>
      [table, (db.prepare(sql).all() as Record<string, unknown>[]).map(row => ({ ...row }))]));
  } finally { db.close(); }
}
