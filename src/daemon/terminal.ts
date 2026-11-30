import type { Herdr } from '../agent/herdr.ts';
import type { TerminalProvider } from '../channels/app/terminal.ts';
import type { Store } from '../store/index.ts';

export function terminalResolver(store: Pick<Store, 'currentAgentSession' | 'agentTask'>,
  herdr: Pick<Herdr, 'getAgent'>): TerminalProvider['resolve'] {
  return async (logical, signal) => {
    const session = store.currentAgentSession(logical);
    const taskOpen = () => logical === 'main'
      || ['running', 'idle'].includes(store.agentTask(Number(logical.slice(5)))?.status ?? '');
    if (!session?.agentName || session.kind === 'native-api' || !taskOpen()) return undefined;
    const agent = await herdr.getAgent(session.agentName, signal);
    const current = store.currentAgentSession(logical);
    // herdr's done means this turn finished; the agent still has a terminal.
    return agent && current?.id === session.id && current.agentName === session.agentName && taskOpen()
      ? session.agentName : undefined;
  };
}

// Which terminal a session's window attaches to: this Mac's, or the one on the computer its task runs on.
export function terminalPlace(agent: { herdrSession: string; hcBin: string }, machineOfTask: (logical: string) => string | null,
  hostOf: (machine: string) => { home: string; host: string } | undefined, remoteSession: string): TerminalProvider['place'] {
  return session => {
    const machine = machineOfTask(session);
    if (!machine) return { hcSession: agent.herdrSession, bin: agent.hcBin, machine: null, ssh: null };
    // Where `heya computer sessions` expects herdr-core on that Mac.
    const host = hostOf(machine);
    return { hcSession: remoteSession, bin: host ? `${host.home}/.local/bin/herdr-core` : null, machine, ssh: host?.host ?? null };
  };
}
