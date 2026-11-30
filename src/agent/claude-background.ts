// Claude's transcript carries launch receipts even when Stop omits a background job.
import { BACKGROUND_MAX_AGE, stopBackground, type BackgroundItem } from './background.ts';

const object = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};

export function claudeStopBackground(tasks: unknown, lines: readonly string[] | undefined, previous: readonly BackgroundItem[],
  { sessionId, promptId, after, at }: { sessionId: string; promptId: string; after: number; at: number }): BackgroundItem[] | undefined {
  const listed = Array.isArray(tasks) ? stopBackground(tasks, previous, at) : undefined;
  const terminal = new Set(Array.isArray(tasks) ? tasks.map(object)
    .filter(task => typeof task.status === 'string' && /^(?:completed|failed|stopped|killed|cancelled)$/.test(task.status))
    .map(task => task.id) : []);
  const items = new Map((listed ?? previous).map(item => [item.id, item]));
  for (const item of previous) {
    if (item.fromTranscript && !items.has(item.id) && !terminal.has(item.id) && at - item.startedAt < BACKGROUND_MAX_AGE) items.set(item.id, item);
  }
  const tools = new Map<string, Record<string, unknown>>();
  let changed = false;
  for (const line of lines ?? []) {
    if (!line.includes('"tool_use"') && !line.includes('"toolUseResult"') && !line.includes('<task-notification>')) continue;
    let entry;
    try { entry = object(JSON.parse(line)); } catch { continue; }
    if (entry.sessionId !== sessionId || entry.isSidechain === true || typeof entry.timestamp !== 'string') continue;
    const when = Date.parse(entry.timestamp);
    if (!Number.isFinite(when) || when > at || at - when >= BACKGROUND_MAX_AGE) continue;
    const content = object(entry.message).content;
    if (entry.type === 'assistant' && Array.isArray(content)) {
      for (const raw of content) {
        const block = object(raw);
        if (block.type === 'tool_use' && typeof block.id === 'string') tools.set(block.id, block);
      }
    }
    if (entry.type !== 'user') continue;
    // Transcript prompt IDs stay accurate when several Stop hooks wait in the spool.
    if (promptId && typeof entry.promptId === 'string' ? entry.promptId !== promptId : when <= after) continue;
    const result = object(entry.toolUseResult);
    if (Array.isArray(content)) {
      for (const raw of content) {
        const block = object(raw);
        if (block.type !== 'tool_result' || block.is_error === true || typeof block.tool_use_id !== 'string') continue;
        const tool = tools.get(block.tool_use_id), input = object(tool?.input);
        const shell = tool?.name === 'Bash' && typeof result.backgroundTaskId === 'string';
        const agent = (tool?.name === 'Agent' || tool?.name === 'Task') && result.isAsync === true && result.status === 'async_launched';
        if (!shell && !agent) continue;
        const [item] = stopBackground([{ id: shell ? result.backgroundTaskId : result.agentId, type: shell ? 'shell' : 'subagent',
          status: 'running', description: input.description, command: input.command }], previous, when);
        if (item && !terminal.has(item.id)) {
          const current = items.get(item.id);
          if (!current) { items.set(item.id, { ...item, fromTranscript: true }); changed = true; }
          else if (!current.key && item.key) { items.set(item.id, { ...current, key: item.key, startedAt: item.startedAt }); changed = true; }
        }
      }
    }
    if (object(entry.origin).kind !== 'task-notification' && entry.turnOrigin !== 'task_notification') continue;
    const notices = typeof content === 'string' ? [content] : Array.isArray(content)
      ? content.map(block => object(block)).filter(block => block.type === 'text').map(block => block.text) : [];
    for (const notice of notices) {
      if (typeof notice !== 'string' || !notice.trimStart().startsWith('<task-notification>')) continue;
      const id = /<task-id>([\w-]{1,64})<\/task-id>/.exec(notice)?.[1];
      if (id && /<status>(?:completed|failed|stopped|killed|cancelled)<\/status>/.test(notice) && items.delete(id)) changed = true;
    }
  }
  return listed || changed ? [...items.values()].slice(0, 50) : undefined;
}
