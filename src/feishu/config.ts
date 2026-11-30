import { isAbsolute } from 'node:path';

export type FeishuConfig = {
  projects: FeishuProject[];
  // The owner's open_id: what the owner says there ends heya's part in that topic.
  ownerOpenId: string;
  // The bot's own open_id: the owner's message that mentions it is work for heya, not the owner taking the topic.
  botOpenId?: string;
  // lark-cli, by absolute path: the LaunchAgent's PATH does not have it.
  lark: string;
  model: string;
  judgeTimeoutMs: number;
  // How long the group stays quiet before heya reads what came in (a colleague's
  // few messages in a row are one question).
  quietMs: number;
  // After the owner speaks outside a reply thread, how long the loose conversation is the owner's.
  holdMs: number;
  approvalTtlMs: number;
  waitMs: number;
  // Other groups: the owner's @ opens work there; matching replies can wake tasks.
  askChats: FeishuAskChat[];
};
export type FeishuAskChat = { chatId: string; name?: string; cwd: string; instructions?: string };

// `protoDir`: where prototype pictures posted in the group are kept by date.
export type FeishuProject = FeishuAskChat & { dirs: string[]; loop?: string; autoSend: boolean; protoDir?: string };

const path = (value: unknown) => typeof value === 'string' && isAbsolute(value) && value.length <= 1024 && !value.includes('\0');
const integer = (value: unknown, min: number, max: number) => typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;
function require(ok: boolean, field: string): asserts ok {
  if (!ok) throw new Error(`Invalid config: feishu.${field}`);
}

const chatKeys = ['chatId', 'name', 'cwd', 'instructions'];
const projectKeys = [...chatKeys, 'dirs', 'loop', 'autoSend', 'protoDir'];
const legacyKeys = projectKeys.filter(key => key !== 'name');
const brief = (value: unknown) => value === undefined ||
  (typeof value === 'string' && value.trim().length > 0 && value.length <= 8000 && !value.includes('\0'));

function validateChat(raw: unknown, field: string, keys: string[]): FeishuAskChat {
  require(raw !== null && typeof raw === 'object' && !Array.isArray(raw), `${field || 'project'} must be an object`);
  const v = raw as Record<string, unknown>;
  require(Object.keys(v).every(key => keys.includes(key)), `${field || 'project'} has unknown keys (allowed: ${keys.join(', ')})`);
  require(typeof v.chatId === 'string' && /^oc_[\w-]{1,100}$/.test(v.chatId), `${field}chatId must be a chat ID (oc_…)`);
  require(v.name === undefined || (typeof v.name === 'string' && v.name.trim().length > 0 && v.name.length <= 100 && !v.name.includes('\0')), `${field}name must be a short nonempty string`);
  require(path(v.cwd), `${field}cwd must be an absolute path`);
  require(brief(v.instructions), `${field}instructions must be a nonempty string of at most 8000 characters`);
  return { chatId: v.chatId, cwd: v.cwd as string, ...(v.name === undefined ? {} : { name: v.name as string }),
    ...(v.instructions === undefined ? {} : { instructions: v.instructions as string }) };
}

function validateProject(raw: unknown, field: string): FeishuProject {
  const chat = validateChat(raw, field, projectKeys);
  const v = raw as Record<string, unknown>, dirs = v.dirs ?? [];
  require(Array.isArray(dirs) && dirs.length <= 20 && dirs.every(path), `${field}dirs must be at most 20 absolute paths`);
  require(brief(v.loop), `${field}loop must be a nonempty string of at most 8000 characters`);
  require(v.autoSend === undefined || typeof v.autoSend === 'boolean', `${field}autoSend must be true or false`);
  require(v.protoDir === undefined || path(v.protoDir), `${field}protoDir must be an absolute path`);
  return { ...chat, dirs: dirs as string[], autoSend: v.autoSend === true, ...(v.loop === undefined ? {} : { loop: v.loop as string }),
    ...(v.protoDir === undefined ? {} : { protoDir: v.protoDir as string }) };
}

export function validateFeishu(value: unknown): FeishuConfig | undefined {
  if (value === undefined) return undefined;
  require(value !== null && typeof value === 'object' && !Array.isArray(value), 'must be an object');
  const v = value as Record<string, unknown>;
  const keys = [...legacyKeys, 'projects', 'ownerOpenId', 'botOpenId', 'lark', 'model', 'judgeTimeoutMs', 'quietMs', 'holdMs', 'approvalTtlMs', 'askChats', 'waitMs'];
  require(Object.keys(v).every(key => keys.includes(key)), `has unknown keys (allowed: ${keys.join(', ')})`);
  const legacy = Object.entries(v).filter(([key]) => legacyKeys.includes(key));
  const hasProjects = Object.hasOwn(v, 'projects');
  require(!hasProjects || !legacy.length, 'projects cannot be combined with top-level chatId, cwd, dirs, instructions, loop or autoSend');
  require(!hasProjects || (Array.isArray(v.projects) && v.projects.length >= 1 && v.projects.length <= 10), 'projects must list 1 to 10 groups');
  const projects = hasProjects ? (v.projects as unknown[]).map((raw, i) => validateProject(raw, `projects[${i}].`))
    : [validateProject(Object.fromEntries(legacy), '')];
  const projectIds = new Set<string>();
  for (const [i, project] of projects.entries()) {
    require(!projectIds.has(project.chatId), `projects[${i}].chatId must not list a project group twice`);
    projectIds.add(project.chatId);
  }
  require(typeof v.ownerOpenId === 'string' && /^ou_[\w-]{1,100}$/.test(v.ownerOpenId), 'ownerOpenId must be an open_id (ou_…)');
  require(v.botOpenId === undefined || (typeof v.botOpenId === 'string' && /^ou_[\w-]{1,100}$/.test(v.botOpenId) && v.botOpenId !== v.ownerOpenId), 'botOpenId must be the bot\'s open_id (ou_…)');
  require(path(v.lark), 'lark must be an absolute path');
  const asks = v.askChats ?? [];
  require(Array.isArray(asks) && asks.length <= 20, 'askChats must be at most 20 groups');
  const askChats = (asks as unknown[]).map((raw, i) => {
    const chat = validateChat(raw, `askChats[${i}].`, chatKeys);
    require(!projectIds.has(chat.chatId), `askChats[${i}].chatId must be other than chatId of a project group`);
    return chat;
  });
  require(new Set(askChats.map(a => a.chatId)).size === askChats.length, 'askChats must not list a group twice');
  require(!askChats.length || v.botOpenId !== undefined, 'askChats needs botOpenId');
  require(v.model === undefined || (typeof v.model === 'string' && /^[\w.:[\]-]{1,100}$/.test(v.model)), 'model must be a model name');
  for (const [key, min, max] of [['judgeTimeoutMs', 30_000, 1_800_000], ['quietMs', 0, 600_000], ['holdMs', 0, 86_400_000], ['approvalTtlMs', 60_000, 7 * 86_400_000], ['waitMs', 600_000, 7 * 86_400_000]] as const)
    require(v[key] === undefined || integer(v[key], min, max), `${key} must be an integer from ${min} to ${max}`);
  return {
    projects, ownerOpenId: v.ownerOpenId, ...(v.botOpenId === undefined ? {} : { botOpenId: v.botOpenId as string }), lark: v.lark as string,
    model: (v.model as string | undefined) ?? 'sonnet',
    judgeTimeoutMs: (v.judgeTimeoutMs as number | undefined) ?? 600_000, quietMs: (v.quietMs as number | undefined) ?? 60_000,
    holdMs: (v.holdMs as number | undefined) ?? 30 * 60_000, approvalTtlMs: (v.approvalTtlMs as number | undefined) ?? 6 * 3_600_000, askChats, waitMs: (v.waitMs as number | undefined) ?? 86_400_000,
  };
}
