// The small model that names untitled tasks, tells what kind of work a task is and drafts a
// rule from a sentence (app.suggest). Heya for friends never wrote one, so none of the
// three worked there; since  an API account's「可选小模型」is used when there is
// none: app.suggest { model } as written first, { off: true } none, { account } that
// account's, nothing written the main chat's API account's, then the first by name that
// has one. Its protocol follows the tool the account is for (Claude Code: Anthropic's,
// Codex: OpenAI's chat completions) — an assumption about relays, not read from them.
import type { Account } from './accounts.ts';
import type { AppConfig, ModelConfig } from './index.ts';

type ApiAccount = Extract<Account, { kind: 'api' }>;
export function smallModelAccount(app: Pick<AppConfig, 'suggest' | 'smallModel'>, accounts: Record<string, Account> | undefined, main: string | undefined): string | undefined {
  if (app.suggest || app.smallModel && 'off' in app.smallModel) return undefined;
  const usable = (name: string | undefined) => {
    const account = name === undefined ? undefined : accounts?.[name];
    return account?.kind === 'api' && !account.disabled && account.smallModel ? name : undefined;
  };
  if (app.smallModel && 'account' in app.smallModel) return usable(app.smallModel.account);
  return usable(main) ?? Object.keys(accounts ?? {}).sort().find(name => usable(name));
}
export function accountSmallModel(account: ApiAccount): ModelConfig {
  return { provider: account.agent === 'claude' ? 'anthropic' : 'openai-completions', modelId: account.smallModel!, baseUrl: account.baseUrl,
    apiKeyCommand: account.apiKeyCommand, contextWindow: 128000, maxTokens: 4096, reasoning: false };
}
export function withSmallModel<T extends AppConfig | undefined>(app: T, accounts: Record<string, Account> | undefined, agent: { account?: string } | undefined): T {
  if (!app) return app;
  const name = smallModelAccount(app, accounts, agent?.account);
  return name === undefined ? app : { ...app, suggest: { model: accountSmallModel(accounts![name] as ApiAccount) } };
}
