import { homedir } from 'node:os';
import { hcSocketPath } from '../platform/index.ts';
import type { HcCall } from '../agent/hc.ts';
import { socketCall } from '../agent/hc.ts';
import { HcAttach, localStream, sshStream, type StreamOpener } from '../agent/hc-attach.ts';
import { remoteHcSocket, sessionHost, sshCall } from '../agent/remote-session.ts';
import type { LiveProvider } from '../channels/app/live-terminal.ts';
import type { TerminalProvider } from '../channels/app/terminal.ts';
import type { Store } from '../store/index.ts';
import { endTakeover, startTakeover } from '../store/task-takeovers.ts';

// Where a task's hc terminal lives and how to reach it live: this Mac's
// core over its socket, another Mac's over SSH as every other call to it goes.
// Only for the hc runtime: herdr has no framed attach heya speaks.
export type LiveDeps = {
  home: string; hcSession: string; store: Store;
  resolve: TerminalProvider['resolve'];
  machineOfAgent: (agent: string) => string | null;
};

export function liveProvider(deps: LiveDeps): LiveProvider {
  const route = (agent: string): { call: HcCall; opener: StreamOpener } => {
    const machine = deps.machineOfAgent(agent);
    if (!machine) {
      const socket = hcSocketPath(deps.hcSession, homedir(), deps.home);
      return { call: socketCall(socket), opener: localStream(socket) };
    }
    const host = sessionHost(deps.home, machine);
    if (!host) throw new Error('machine not set up for sessions');
    return { call: sshCall(host.host, remoteHcSocket(host)), opener: sshStream(host.host, remoteHcSocket(host)) };
  };
  return {
    resolve: (task, signal) => deps.resolve(`task:${task}`, signal),
    async info(agent, signal) {
      const message = await route(agent).call('terminal.get', { terminal: agent }, 5000, signal) as { result?: Record<string, unknown> };
      const record = message?.result;
      if (!record || record.state !== 'live') return undefined;
      const cols = typeof record.cols === 'number' ? record.cols : 120, rows = typeof record.rows === 'number' ? record.rows : 40;
      const state = record.status && typeof record.status === 'object' ? (record.status as { state?: unknown }).state : undefined;
      return { cols, rows, status: typeof state === 'string' && /^[a-z_]{1,20}$/.test(state) ? state : 'unknown' };
    },
    opener: agent => route(agent).opener,
    attach: (opener, options, events, signal) => HcAttach.open(opener, options, events, signal),
    async keys(agent, keys) {
      const message = await route(agent).call('terminal.keys', { terminal: agent, keys }, 10_000) as { error?: unknown };
      if (!message || message.error) throw new Error('core refused the keys');
    },
    bound(task, agent) {
      const session = deps.store.currentAgentSession(`task:${task}`);
      return session?.agentName === agent && ['running', 'idle'].includes(deps.store.agentTask(task)?.status ?? '');
    },
    takeover: { start: (task, deviceId) => startTakeover(deps.store.db, task, deviceId), end: id => endTakeover(deps.store.db, id) },
  };
}
