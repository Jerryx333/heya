import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { CreateWorkspaceOptions, HerdrAgent, StartClaudeOptions } from '../src/agent/herdr.ts';

// An agent that answers each prompt as daemon-channels.test.ts's does: heya's own
// hook commands record the turn, so the reply takes the normal path to the outbox.
export function replyingHerdr(failures: unknown[]) {
  let env: Record<string, string> = {}, settingsPath: string | undefined;
  const agent: HerdrAgent = { pane_id: 'pane-1', agent_status: 'idle' };
  const hook = (event: string, payload: Record<string, unknown>) => new Promise<void>((resolve, reject) => {
    const command = JSON.parse(readFileSync(settingsPath!, 'utf8')).hooks[event].at(-1).hooks[0].command as string;
    const child = spawn('/bin/sh', ['-c', command], { env: { ...process.env, ...env }, stdio: ['pipe', 'ignore', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.on('error', reject);
    child.on('close', code => { if (code === 0 && !stderr) resolve(); else reject(new Error(`Fake ${event} hook failed`)); });
    child.stdin.end(JSON.stringify(payload));
  });
  // A prompt the agent takes, typed or given at its start: the hooks Claude would fire.
  const submit = (text: string) => {
    const prompt_id = randomUUID();
    void hook('UserPromptSubmit', { session_id: 's1', prompt_id, prompt: text })
      .then(() => hook('Stop', { session_id: 's1', prompt_id, last_assistant_message: 'agent reply' }))
      .catch((error: unknown) => { failures.push(error); });
  };
  return () => ({
    async createWorkspace(options: CreateWorkspaceOptions) {
      env = options.env;
      return { paneId: 'pane-1', workspaceId: 'workspace-1', terminalId: 'terminal-1' };
    },
    paneTerminal: async () => 'terminal-1',
    closeWorkspace: async () => {},
    async startClaude(options: StartClaudeOptions) {
      settingsPath = options.settingsPath;
      await hook('SessionStart', { session_id: 's1', source: 'startup' });
      if (options.prompt !== undefined) submit(options.prompt);
      return { status: 'ready' as const, agent };
    },
    getAgent: async () => settingsPath === undefined ? undefined : agent,
    readAgent: async () => '',
    async prompt(_name: string, text: string) { submit(text); },
  });
}
