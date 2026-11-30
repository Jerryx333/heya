import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pickOf, prepareCatalog } from './catalog-fixture.ts';
import type { DiscordClient, DiscordEvents, ApprovalButtons, DiscordFile, DiscordInteraction } from '../src/channels/discord/index.ts';
export class FakeDiscord implements DiscordClient {
  userId = 'bot';
  sends: string[] = [];
  reactions: { channelId: string; messageId: string; emoji: string }[] = [];
  reactionError: unknown;
  listeners = new Map<string, (...args: never[]) => void>();
  on<K extends keyof DiscordEvents>(event: K, listener: (...args: DiscordEvents[K]) => void) { this.listeners.set(event, listener as (...args: never[]) => void); }
  emit<K extends keyof DiscordEvents>(event: K, ...args: DiscordEvents[K]) { this.listeners.get(event)?.(...args as never[]); }
  async login() {}
  async sendDM(_owner: string, content: string, _buttons?: ApprovalButtons, _files?: DiscordFile[]): Promise<unknown> { this.sends.push(content); return undefined; }
  async sendChannel(_channel: string, content: string, _buttons?: ApprovalButtons, _files?: DiscordFile[]): Promise<unknown> { this.sends.push(content); return undefined; }
  async react(channelId: string, messageId: string, emoji: string) {
    this.reactions.push({ channelId, messageId, emoji });
    if (this.reactionError !== undefined) throw this.reactionError;
  }
  interaction(customId: string, now: () => number = Date.now) {
    const started = now(); let acknowledged = false; const edits: unknown[] = [];
    const acknowledge = async () => { if (now() - started >= 3000) throw new Error('Interaction response deadline exceeded'); acknowledged = true; };
    const value: DiscordInteraction = {
      customId, user: { id: '111' }, isButton: () => true,
      reply: acknowledge, deferUpdate: acknowledge,
      editReply: async payload => { if (!acknowledged) throw new Error('Interaction not acknowledged'); edits.push(payload); },
    };
    return { value, edits, acknowledged: () => acknowledged };
  }
  destroy() {}
}
export async function waitFor(check: () => unknown, timeout = 15_000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) { if (check()) return; await new Promise(resolve => setTimeout(resolve, 25)); }
  throw new Error('Timed out waiting for test condition');
}
export function homeWithConfig(extra: Record<string, unknown> = {}) {
  const home = mkdtempSync(join(tmpdir(), 'heya-prelaunch-'));
  writeFileSync(join(home, 'inbox'), '');
  writeFileSync(join(home, 'config.json'), JSON.stringify({
    discord: { transport: 'file', ownerUserId: '111', inbox: join(home, 'inbox'), outbox: join(home, 'outbox') },
    model: { provider: 'faux', responses: ['done'], tokensPerSecond: 0 }, ...extra,
  }));
  return home;
}
// A home whose Agent catalog is already switched: the daemon no longer runs a config that still
// needs the cutover, and the cutover itself would look for the aiw installed on this Mac. The main
// Agent is Claude Code on its one account; `extra.agent` adds to the agent settings as before.
export function homeWithCatalog(extra: Record<string, unknown> = {}) {
  const home = homeWithConfig();
  const base = JSON.parse(readFileSync(join(home, 'config.json'), 'utf8')) as Record<string, unknown>;
  const agent = { kind: 'claude', runtime: 'hc', ...(extra.agent as Record<string, unknown> | undefined) };
  prepareCatalog(home, { main: pickOf('claude-code', 'main', '@default'),
    catalog: { 'claude-code': { label: 'Claude Code', runner: 'claude', accounts: { main: { label: 'Claude', cost: 'subscription', private: true,
      models: [{ id: '@default', label: '工具默认' }] } } } },
    configExtra: { ...base, ...extra, agent } }).store.close();
  return home;
}
export function start(home: string, driver?: string) {
  let stderr = '';
  const child = spawn(process.execPath, [driver ?? join(process.cwd(), 'src/cli.ts'), ...(driver ? [] : ['daemon'])], {
    env: { ...process.env, HEYA_HOME: home }, stdio: ['ignore', 'ignore', 'pipe'],
  });
  child.stderr!.on('data', data => { stderr += data; });
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(resolve => child.on('exit', (code, signal) => resolve({ code, signal })));
  return { child, exited, stderr: () => stderr };
}
export function lines(path: string): Record<string, unknown>[] {
  return existsSync(path) ? readFileSync(path, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line)) : [];
}
