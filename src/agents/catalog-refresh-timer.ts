// 新装的模型定时并进 Agent 目录。原来只在打开 AI 设置页时并入：家里那台帮人接活的
// Heya 没人去开那一页，目录一直停在旧的，派过去的单因为「那台没有这个座位」只能留在本机。
// 定时做的和开页时完全一样（同一个 saveCatalogModels）：退役模型连同选择一起迁移，Claude 新版
// 照每日自动跟随的既定做法跟上；不另起一套只补模型的写法，免得删了模型却没迁移选择。
// 各工具清单本身缓存 24 小时，6 小时并一次足够；读不到或写不了只记一行日志，下一轮再试。
import { readConfig } from '../config/index.ts';
import { sourceModels } from '../free/catalog.ts';
import type { ModelCatalog } from '../seats/models.ts';
import type { Store } from '../store/index.ts';
import { saveCatalogModels } from './model-refresh.ts';

export const CATALOG_REFRESH_MS = 6 * 3600_000;
// 第一次 list() 只是让清单在后台去读（Claude 四个简称串行，各限 60 秒），过一会儿再并入。
export const CATALOG_FIRST_MS = 5 * 60_000;

export type CatalogRefreshDeps = { store: Store; home: string; models: Pick<ModelCatalog, 'list'>; now: () => number; log: (line: string) => void };

export function refreshCatalogOnce(deps: CatalogRefreshDeps): boolean {
  const { store, home, models, now, log } = deps;
  try {
    const config = readConfig(home);
    if (config.agentCatalogVersion !== 1) return false;
    const changed = saveCatalogModels(store, config, home, models.list(now()), sourceModels());
    if (changed) log('agents: catalog picked up new models');
    return changed;
  } catch (error) {
    log(`agents: catalog refresh failed cause=${error instanceof Error ? error.name : 'Error'}`);
    return false;
  }
}

export function startCatalogRefresh(deps: CatalogRefreshDeps): () => void {
  deps.models.list(deps.now());
  const first = setTimeout(() => refreshCatalogOnce(deps), CATALOG_FIRST_MS);
  const timer = setInterval(() => refreshCatalogOnce(deps), CATALOG_REFRESH_MS);
  first.unref(); timer.unref();
  return () => { clearTimeout(first); clearInterval(timer); };
}
