// 小浣熊官方目录：模型、倍率和限免状态均来自同一份上游数据。
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { FREE_SOURCES, readToken, type FreeSource } from './sources.ts';

export type SourceModel = { id: string; label: string };
const names = [
  ['sn-sensenova-6-8-flash', 'SenseNova-6.8-Flash'],
  ['sn-sensenova-6-8-flash-lite', 'SenseNova-6.8-Flash-Lite'],
  ['sn-deepseek-v4-1-flash-1017', 'DeepSeek-V4.1-Flash-1017'],
  ['sn-glm-5-3-flash', 'GLM-5-3-Flash'], ['sn-glm-5-3', 'GLM-5-3'], ['sn-kimi-k3', 'Kimi-K3'],
];
let models: SourceModel[] = names.map(([id, name]) => ({ id: id!, label: `${name} · 倍率待同步` }));
let tried: number | undefined;
let running: Promise<void> | undefined;
export const sourceModels = (): SourceModel[] => models.map(m => ({ ...m }));
const object = (v: unknown): Record<string, unknown> => v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {};

export function parseSourceModels(payload: unknown): SourceModel[] {
  const categories = object(object(payload).data).categories;
  if (!Array.isArray(categories)) return [];
  const result = new Map<string, SourceModel>();
  for (const raw of categories) {
    const category = object(raw);
    if (!Array.isArray(category.models)) continue;
    for (const rawModel of category.models) {
      const item = object(rawModel), id = item.model_name, name = item.description;
      // 小浣熊菜单同时显示默认推荐模型集；其余隐藏实验模型不列出。
      if (item.visible !== true && id !== category.default_model) continue;
      if (typeof id !== 'string' || !/^[\w.-]{1,100}$/.test(id) || typeof name !== 'string') continue;
      const multiplier = item.billing_effective_multiplier;
      const free = item.billing_status === 'limited_free' && multiplier === 0;
      const note = typeof item.billing_status_note === 'string' ? item.billing_status_note.slice(0, 80) : '';
      const billing = free ? `限免中${note ? `（${note}）` : ''}`
        : typeof multiplier === 'number' && Number.isFinite(multiplier) && multiplier >= 0 ? `${multiplier} 倍` : '倍率待同步';
      result.set(id, { id, label: `${name.slice(0, 80)} · ${billing}` });
    }
  }
  return [...result.values()];
}

// 页面打开和请求时触发，最多每五分钟一次；无后台轮询。
export function refreshSourceModels(options: { home?: string; source?: FreeSource; fetch?: typeof fetch; now?: number } = {}): Promise<void> {
  if (running) return running;
  const now = options.now ?? Date.now();
  if (tried !== undefined && now - tried < 300_000) return Promise.resolve();
  tried = now;
  const cache = join(options.home ?? homedir(), '.cache', 'heya', 'xhz-models.json');
  try {
    const saved = JSON.parse(readFileSync(cache, 'utf8'));
    if (Array.isArray(saved)) {
      const next = saved.filter((m: SourceModel) => typeof m?.id === 'string' && /^[\w.-]{1,100}$/.test(m.id) && typeof m.label === 'string');
      if (next.length) models = next.map((m: SourceModel) => ({ id: m.id, label: `${m.label.split(' · ')[0]} · 倍率待同步` }));
    }
  } catch { /* 首次运行没有目录缓存。 */ }
  const source = options.source ?? FREE_SOURCES.xhz;
  const token = readToken(source, options.home ?? homedir());
  if (!token.ok) {
    models = models.map(m => ({ id: m.id, label: `${m.label.split(' · ')[0]} · 倍率待同步` }));
    return Promise.resolve();
  }
  running = (async () => {
    const response = await (options.fetch ?? fetch)(`${source.upstream}/model_catalog`, {
      headers: { authorization: `Bearer ${token.token}` }, signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) throw new Error('模型目录暂时不可用');
    const next = parseSourceModels(await response.json());
    if (!next.length) throw new Error('模型目录为空');
    models = next;
    try {
      mkdirSync(join(cache, '..'), { recursive: true, mode: 0o700 });
      writeFileSync(cache, JSON.stringify(next), { mode: 0o600 });
    } catch { /* 缓存不可写不影响本次官方目录。 */ }
  })().catch(() => {
    // 不显示可能已经过期的倍率或限免；仍保留模型选择，调用由上游验收。
    models = models.map(m => ({ id: m.id, label: `${m.label.split(' · ')[0]} · 倍率待同步` }));
  }).finally(() => { running = undefined; });
  return running;
}
