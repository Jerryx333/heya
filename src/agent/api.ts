// agent.api (Heya for friends): a relay, or a model maker's own
// Anthropic-compatible API (Kimi, GLM, DeepSeek, Qwen, MiniMax), that the agent uses
// instead of its own sign-in. Only what heya starts gets it (sessions, probes): the
// agent's own settings (~/.claude, ~/.codex) are never written.
import type { AgentApi } from '../config/index.ts';

import { presetCodexModel } from '../providers/presets.ts';
import { win32 } from 'node:path';
import { isWindows } from '../platform/index.ts';
import { isWindowsKeyReader } from '../platform/windows.ts';
import { apiKeyHelperCommand, hostedWindowsCommand } from './entry-commands.ts';

// A TOML basic string, as codex's `-c` takes one: JSON's escapes are TOML's, and TOML
// wants DEL escaped too, which JSON leaves as it is (codex-sol).
export const tomlString = (value: string) => JSON.stringify(value).replaceAll('\u007f', '\\u007F');

// Claude Code, in the settings heya hands it (the session's file, a probe's --settings).
// apiKeyHelper reads the key, so it is never copied into a file, and Claude Code sends
// it both as Authorization: Bearer and as X-Api-Key (relays differ). A login shell may
// export another relay's ANTHROPIC_* (the usual way to set one up), which would win
// over the helper: they are blanked, which Claude Code takes as unset (2.1.318, checked
// on a Mac with no Claude sign-in). A model stands for every alias and the subagents
// too, which would otherwise ask the API for Claude's own names; with none (a relay
// of Claude's own models) they are blanked as well, as are another relay's headers:
// Claude Code then names its own (checked the same way; codex-sol).
export function claudeApiSettings(api: AgentApi, model: string | undefined, repoRoot?: string, windows = isWindows): { env: Record<string, string>; apiKeyHelper: string } {
  const main = model ?? '', small = api.smallModel ?? main;
  const env: Record<string, string> = { ANTHROPIC_BASE_URL: api.baseUrl, ANTHROPIC_API_KEY: '', ANTHROPIC_AUTH_TOKEN: '', ANTHROPIC_CUSTOM_HEADERS: '',
    CLAUDE_CODE_USE_BEDROCK: '', CLAUDE_CODE_USE_VERTEX: '', CLAUDE_CODE_USE_FOUNDRY: '',
    ANTHROPIC_MODEL: main, ANTHROPIC_DEFAULT_OPUS_MODEL: main, ANTHROPIC_DEFAULT_SONNET_MODEL: main, ANTHROPIC_DEFAULT_FABLE_MODEL: main,
    ANTHROPIC_DEFAULT_HAIKU_MODEL: small, ANTHROPIC_SMALL_FAST_MODEL: small, CLAUDE_CODE_SUBAGENT_MODEL: main,
    // Claude Code's own reports and update checks would go to Anthropic, past the relay.
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' };
  return { env, apiKeyHelper: apiKeyHelperCommand(windows ? hostedKeyReader(api.apiKeyCommand, repoRoot) : api.apiKeyCommand, windows) };
}

// codex: a provider of heya's own as `-c` overrides, on the Responses API (what relays
// for codex serve). codex runs the key command itself, as Claude Code its helper: the
// key is in no environment, which codex writes into its shell snapshots (readable by
// others, kept after the session: ~/.codex/shell_snapshots, 0.167) and hands to every
// command it runs. auth.command and auth.args were checked with 0.167 and a relay.
function hostedKeyReader(argv: readonly string[], repoRoot?: string): readonly string[] {
  const host = repoRoot ? hostedWindowsCommand(repoRoot, argv.slice(2)) : undefined;
  const reader = host && (isWindowsKeyReader(argv, 'read-key-file') || isWindowsKeyReader(argv, 'read-secret')) &&
    win32.resolve(argv[0]!).toLowerCase() === win32.resolve(win32.dirname(argv[1]!), '../../node.exe').toLowerCase() &&
    /^[a-z0-9][a-z0-9._-]*\\engine\\heya\\src\\cli[.]ts$/i.test(win32.relative(win32.join(win32.dirname(host[0]!), 'versions'), argv[1]!));
  return reader ? host : argv;
}

export function codexApiConfig(api: AgentApi, repoRoot?: string, explicitModel?: string): string[] {
  const [command, ...args] = hostedKeyReader(api.apiKeyCommand, repoRoot);
  const model = explicitModel === undefined ? presetCodexModel(api.baseUrl) : undefined;
  return [...(model ? [`model=${tomlString(model)}`] : []), 'model_provider="heya"', 'model_providers.heya.name="heya"', `model_providers.heya.base_url=${tomlString(api.baseUrl)}`,
    'model_providers.heya.wire_api="responses"', `model_providers.heya.auth.command=${tomlString(command!)}`,
    `model_providers.heya.auth.args=[${args.map(tomlString).join(',')}]`, ...(api.webSearch === false ? ['web_search="disabled"'] : [])];
}
