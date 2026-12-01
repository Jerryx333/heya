import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { DEFAULT_RULES, validGuardPattern } from '../agent/guard.ts';
import { isGuardPackId } from '../agent/guard-pack.ts';
import type { AgentConfig } from './index.ts';
import { say } from '../l10n/index.ts';
import { PrivateFilePermissionsError, readPrivateFile } from '../platform/private-read.ts';

export function guardRuleInputs(guard: { rules?: unknown; rulesFile?: unknown }): unknown {
  const local = guard.rules === undefined ? [] : guard.rules;
  const file = guard.rulesFile;
  if (file === undefined) return local;
  if (typeof file !== 'string' || file.length > 1024 || /[\0\r\n]/.test(file) || !(isAbsolute(file) || file.startsWith('~/')))
    throw new Error('Invalid config: agent.guard.rulesFile must be an absolute path or start with ~/');
  let text: string;
  try { text = readPrivateFile(file.startsWith('~/') ? join(homedir(), file.slice(2)) : file, 1024 * 1024, false, undefined, true); }
  catch (error) {
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    const reason = error instanceof PrivateFilePermissionsError ? say().privateFileUnsafePermissions : code;
    throw new Error(reason ? `${say().guardRulesFileReadFailed} (${reason})` : say().guardRulesFileReadFailed);
  }
  let shared: unknown;
  try { shared = JSON.parse(text); }
  catch { throw new Error(say().guardRulesFileInvalidJson); }
  if (!Array.isArray(shared) || !Array.isArray(local))
    throw new Error('Invalid config: agent.guard rules and rulesFile must contain arrays');
  return [...shared, ...local];
}

function requireValue(ok: boolean, field: string): asserts ok {
  if (!ok) throw new Error(`Invalid config: ${field}`);
}
const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

export function validateAgentGuard(value: unknown): AgentConfig['guard'] {
  const guard = value === undefined ? {} : value;
  requireValue(isObject(guard) && Object.keys(guard).every(key => ['rules', 'rulesFile', 'githubLogin', 'pack', 'disabled'].includes(key)),
    'agent.guard must be an object with rules, rulesFile, githubLogin, pack or disabled');
  const { pack, disabled, githubLogin } = guard;
  requireValue(pack === undefined || typeof pack === 'boolean', 'agent.guard.pack must be a boolean');
  requireValue(disabled === undefined || Array.isArray(disabled) && disabled.every(isGuardPackId),
    'agent.guard.disabled must be an array of default guard pack IDs');
  const disabledIds = disabled as string[] | undefined;
  requireValue(githubLogin === undefined || typeof githubLogin === 'string' && /^[a-z\d](?:[a-z\d-]{0,37}[a-z\d])?$/i.test(githubLogin), 'agent.guard.githubLogin must be a GitHub login');
  const rules = guardRuleInputs(guard);
  requireValue(Array.isArray(rules) && rules.length <= 200, 'agent.guard.rules must be an array of at most 200 rules');
  const ruleIds = new Set<string>([...DEFAULT_RULES.map(rule => rule.id), 'aiw-seat', 'unparseable']);
  const guardRules = rules.map(rule => {
    // Do not echo untrusted patterns in startup errors.
    requireValue(isObject(rule) && Object.keys(rule).every(key => ['id', 'label', 'tool', 'command', 'input', 'why'].includes(key)),
      'agent.guard.rules entry must have only id, label, tool, command, input and why');
    requireValue(rule.id === undefined || (typeof rule.id === 'string' && /^[a-z][a-z0-9-]{0,39}$/.test(rule.id) && !ruleIds.has(rule.id)),
      'agent.guard.rules.id must be a unique lowercase name of at most 40 characters, not one of heya\'s own');
    if (typeof rule.id === 'string') ruleIds.add(rule.id);
    requireValue(typeof rule.label === 'string' && rule.label.trim().length > 0 && rule.label.length <= 100,
      'agent.guard.rules.label must be a nonempty string of at most 100 characters');
    requireValue(validGuardPattern(rule.tool), 'agent.guard.rules.tool must be a valid regular expression');
    requireValue((rule.command === undefined) !== (rule.input === undefined), 'agent.guard.rules entry requires exactly one of command and input');
    requireValue(rule.command === undefined || validGuardPattern(rule.command), 'agent.guard.rules.command must be a valid regular expression');
    requireValue(rule.input === undefined || validGuardPattern(rule.input), 'agent.guard.rules.input must be a valid regular expression');
    // What the step would do, in plain words, for the approval card.
    requireValue(rule.why === undefined || (typeof rule.why === 'string' && rule.why.trim().length > 0 && Array.from(rule.why).length <= 200 && !/[\r\n\0]/.test(rule.why)),
      'agent.guard.rules.why must be a nonempty single line of at most 200 characters');
    return { ...(rule.id === undefined ? {} : { id: rule.id as string }), label: rule.label, tool: rule.tool as string, ...(rule.command === undefined ? {} : { command: rule.command as string }),
      ...(rule.input === undefined ? {} : { input: rule.input as string }), ...(rule.why === undefined ? {} : { why: (rule.why as string).trim() }) };
  });
  return { rules: guardRules, ...(githubLogin === undefined ? {} : { githubLogin }),
    ...(pack === undefined ? {} : { pack }), ...(disabledIds === undefined ? {} : { disabled: disabledIds }) };
}
