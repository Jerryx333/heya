// 小浣熊账号池：确定小浣熊要能当任务主导。本机小浣熊账号池的闸门
// （CPA，http://127.0.0.1:8329）自己就说 Anthropic Messages，带 tools 的请求能回 tool_use，
// 所以 Claude Code 把它当中转站直接接，不用 src/free 的桥；桥那一套（向导、免费模型白名单）
// 一点不动。规则（地址只认本机、钥匙只认账号池那个文件）在 src/config/accounts.ts，写账号和
// 名录卡片在 setup/account.ts；这里给的是写法和模型目录。
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { sourceModels, type SourceModel } from '../free/catalog.ts';
import { POOL_MAKER } from '../config/accounts.ts';
import type { ModelDef } from '../agents/types.ts';

export { POOL_BASE, POOL_MAKER, POOL_SMALL_MODEL, poolBaseOk, poolCommandOk, isPoolAccount } from '../config/accounts.ts';

// 这种账号在 Heya 上的叫法。
export const POOL_LABEL = '小浣熊账号池';

// 账号池的钥匙：它自己写在 0600 文件里，heya 只记「用 /bin/cat 读这个文件」这条命令。
export function poolKeyPath(dshHome = process.env.HEYA_DSH_HOME?.trim() || join(homedir(), '.config/heya/xhz-pool')): string {
  return join(resolve(dshHome), 'cpa', 'client-key');
}

// 确定 DeepSeek 只走 pi：Claude Code 接的账号池不再提供 DeepSeek，
// 官方目录和 pi 的小浣熊座位照旧有（这里只筛池子的卡片）。
export const poolServes = (model: { id: string }): boolean => !/deepseek/i.test(model.id);

// 官方目录（src/free/catalog.ts，含倍率标注）里的模型，厂商都写「xhz」；DeepSeek 只走 pi。
export function poolModels(models: readonly SourceModel[] = sourceModels()): ModelDef[] {
  return models.filter(poolServes).map(model => ({ id: model.id, label: model.label, maker: POOL_MAKER }));
}
