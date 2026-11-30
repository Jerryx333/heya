import { connectorAccounts, connectors, supportedConnector } from '../agents/connectors.ts';
import { modelMaker } from '../team/roster.ts';
import type { Catalog } from '../agents/types.ts';
import { ACCOUNT_NAME } from '../config/accounts.ts';
import { AccountError, checkLabel, readRaw, writeRaw } from './account.ts';
import { testAppConnection } from './app-connection.ts';
import { detectTool, discoverToolModels } from './tool-cli.ts';

export async function addToolAccount(home: string, tool: string, label?: string, name?: string, stopped = () => false, repoRoot?: string): Promise<string> {
  const c = connectors.find(connector => connector.id === tool);
  if (!c || name !== undefined && !ACCOUNT_NAME.test(name)) throw new AccountError('invalid', '外接工具或账号名无效');
  if (!supportedConnector(c)) throw new AccountError('unsupported-platform', `${c.label} 暂不支持这台电脑的系统`);
  const cli = await detectTool(c, home);
  if (stopped()) throw new AccountError('busy', '后台正在停止');
  if (!cli.installed) throw new AccountError(c.app ? 'not_installed' : 'cli-missing', c.installHint);
  if (cli.versionError) throw new AccountError(cli.versionError, `${c.label} 支持的版本为 ${c.dispatchRange}`);
  if (!c.app && cli.signedIn !== true) throw new AccountError('signed-out', c.loginHint);
  if (c.app) {
    // Cheap checks before the test task, which takes up to minutes and may register 豆包's relay (review of).
    if (readRaw(home).agentCatalogVersion !== 1) throw new AccountError('config', 'Agent 名录尚未准备好');
    if (connectorAccounts(readRaw(home).agents as Catalog, c).length) throw new AccountError('local-taken', `这台电脑已添加 ${c.label}`);
    await testAppConnection(c, home, repoRoot);
  }
  const models = c.app ? [{ id: c.app.model, label: c.app.model, maker: c.maker }] : c.discovery ? (await discoverToolModels(c, home)).map(id => {
    const maker = modelMaker(id);
    return { id, label: id, ...(maker ? { maker } : {}) };
  }) : [{ id: '@default', label: '工具默认', maker: c.maker }];
  if (stopped()) throw new AccountError('busy', '后台正在停止');
  if (!models.length) throw new AccountError('model-list-failed', `无法读取 ${c.label} 的免费模型`);
  const raw = readRaw(home);
  if (raw.agentCatalogVersion !== 1) throw new AccountError('config', 'Agent 名录尚未准备好');
  const catalog = raw.agents as Catalog;
  const def = catalog[c.id] ??= { label: c.label, runner: 'aiw', template: c.template, accounts: {} };
  if (connectorAccounts(catalog, c).length)
    throw new AccountError('local-taken', `这台电脑已添加 ${c.label}`);
  const taken = (id: string) => Object.hasOwn(def.accounts, id) || Object.hasOwn(raw.accounts ?? {}, id)
    || connectors.some(other => connectorAccounts(catalog, other).some(([name]) => name === id))
    || Object.values(def.accounts).some(a => a.aliases?.includes(id));
  if (name === undefined) {
    name = 'local';
    for (let n = 2; taken(name); n++) name = `local-${n}`;
  }
  if (taken(name)) throw new AccountError('exists', '账号名已使用');
  def.accounts[name] = { label: label?.trim() ? checkLabel(label) : c.label,
    cost: 'free', private: false, run: { template: c.template },
    models };
  writeRaw(home, raw);
  return name;
}

export async function toolAccountCli(home: string, args: string[]): Promise<number> {
  const [name, , ...flags] = args;
  const options = new Map<string, string>();
  for (let i = 0; i < flags.length; i += 2) {
    const flag = flags[i]!, value = flags[i + 1];
    if (!['--tool', '--label'].includes(flag) || value === undefined || options.has(flag)) break;
    options.set(flag, value);
  }
  try {
    if (!name || !options.has('--tool') || options.size * 2 !== flags.length)
      throw new AccountError('invalid', `用法 heya account add <名字> tool --tool ${connectors.map(c => c.id).join('|')} [--label <叫法>]`);
    await addToolAccount(home, options.get('--tool')!, options.get('--label'), name);
    console.log(`已添加 ${name}。heya 重启后生效：heya daemon restart --if-idle`);
    return 0;
  } catch (error) {
    if (!(error instanceof AccountError)) throw error;
    console.error(`account: ${error.code} ${error.message}`);
    return 1;
  }
}
