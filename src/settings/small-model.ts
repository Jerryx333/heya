// `heya ai small-model auto|off|<账号>`: app.suggest in config.json. A model written
// out by hand (app.suggest.model) is the owner's: the command says so and leaves it.
import type { Config } from '../config/index.ts';
import { smallModelAccount } from '../config/small-model.ts';
import { AccountError, changeConfig } from '../setup/account.ts';

export function smallModelText(config: Pick<Config, 'app' | 'accounts' | 'agent'>): string {
  const app = config.app;
  if (!app) return '没有 Heya';
  if (app.smallModel && 'off' in app.smallModel) return '关着（heya ai small-model auto 打开）';
  const name = smallModelAccount({ ...app, suggest: undefined }, config.accounts, config.agent?.account);
  if (name !== undefined && app.suggest?.model && 'modelId' in app.suggest.model) {
    const account = config.accounts![name]!;
    if (account.kind === 'api' && account.smallModel === app.suggest.model.modelId) return `${app.smallModel ? '' : '自动，'}用「${account.label}」的 ${account.smallModel}`;
  }
  if (app.suggest) return '配置里写好的模型';
  return app.smallModel ? `指定的账号 ${'account' in app.smallModel ? app.smallModel.account : ''} 没有可选小模型，现在没有` : '没有（加中转站时填「可选小模型」就会自动用上）';
}

export function setSmallModel(home: string, word: string): string {
  let text = '';
  changeConfig(home, raw => {
    const app = (raw.app ?? {}) as Record<string, unknown>, suggest = app.suggest as Record<string, unknown> | undefined;
    if (suggest?.model !== undefined) throw new AccountError('config', '配置里写好了小模型（app.suggest.model），这条命令不改它');
    const accounts = (raw.accounts ?? {}) as Record<string, Record<string, unknown>>;
    if (word !== 'auto' && word !== 'off' && !(accounts[word]?.kind === 'api' && typeof accounts[word]?.smallModel === 'string'))
      throw new AccountError('not-found', `${word} 不是填了可选小模型的中转站账号（heya account list 看）`);
    const next = { ...app };
    if (word === 'auto') delete next.suggest; else next.suggest = word === 'off' ? { off: true } : { account: word };
    text = word === 'auto' ? '小模型改成自动' : word === 'off' ? '小模型关了：不再自动起标题、判活类' : `小模型用 ${word} 的 ${accounts[word]!.smallModel}`;
    return { ...raw, app: next };
  });
  return `${text}（Heya 空闲时自动重启后生效）`;
}
