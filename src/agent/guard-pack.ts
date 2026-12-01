import { say } from '../l10n/index.ts';
import type { GuardRule } from './guard-file.ts';

export type GuardPackOptions = { pack?: boolean; disabled?: readonly string[] };

const rules = [
  { id: 'mail-send', command: String.raw`^mail-use(?:-bw)?\b.*\bemail\s+(?:send|reply|forward|delete|move)\b` },
  { id: 'message-send', command: String.raw`^message-use\b.*\bsend\b.*(?:^|\s)--yes\b` },
  { id: 'discord-send', command: String.raw`^discord-use\b.*\b(?:send|webhook-send|forum-post)\b` },
  { id: 'wechat-send', command: String.raw`^wechat-use\b.*\bsend\b` },
  { id: 'feishu-send', command: String.raw`^lark-cli\b.*(?:\bim\s+(?:\+messages-(?:send|reply)|messages\s+(?:forward|merge_forward|urgent_\w+)|threads\s+forward)\b|\bapi\s+(?:POST|PUT|PATCH|DELETE)\s+\S*/im/)` },
  { id: 'feishu-chat-admin', command: String.raw`^lark-cli\b.*\bim\s+(?:\+chat-(?:create|update)|chat\.(?:members\s+(?:create|delete)|managers\s+\w+|moderation\s+update|nickname\s+(?:update|delete))|chats\s+(?:create|update|link)|messages\s+delete)\b` },
  { id: 'bitwarden-read', command: String.raw`^(?:bitwarden-use\s+(?:get|code|totp|run)\b|bw\s+get\b|memory-use\b.*\bsecret\s+get\b)` },
  { id: 'onepassword-read', command: String.raw`^(?:(?:1pass-use|opu)\b.*\s(?:get|totp|read|run)\b|op\s+(?:read|run|inject|item\s+get)\b)` },
  { id: 'profile-reveal', input: String.raw`(?=[\s\S]*\bprofile[-_]use\b)(?=[\s\S]*(?:\bvalues\b|--reveal\b))` },
] as const;

export function isGuardPackId(id: unknown): id is string {
  return rules.some(rule => rule.id === id);
}

export function guardPackRules(options: GuardPackOptions, custom: readonly GuardRule[]): GuardRule[] {
  if (options.pack === false) return [];
  const omitted = new Set([...(options.disabled ?? []), ...custom.map(rule => rule.id)]);
  const copy = say().guardPack;
  return rules.filter(rule => !omitted.has(rule.id))
    .map(rule => ({ ...rule, tool: '^Bash$', ...copy[rule.id] }));
}
