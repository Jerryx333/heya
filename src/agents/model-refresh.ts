import { resolveAccountPick } from './account-identity.ts';
import { refreshAgentRuntime } from './runtime.ts';
import { refreshActiveCatalog } from '../team/context.ts';
// Preserve source-specific live model lists without making legacy seats authoritative.
import type { Catalog, ModelDef } from './types.ts';
import type { ModelCatalogJson } from '../seats/models.ts';
import type { SourceModel } from '../free/catalog.ts';
import { modelMaker } from '../team/roster.ts';
import { isWorkBuddyProvider, workBuddyCatalog, type WorkBuddyCatalog, type WorkBuddyProvider } from '../free/workbuddy.ts';
import { POOL_MAKER, POOL_SMALL_MODEL, isPoolAccount, poolServes } from '../setup/xhz-pool.ts';

export function refreshCatalogModels(cat: Catalog, live: ModelCatalogJson, free: SourceModel[],
  workbuddy: (p: WorkBuddyProvider) => WorkBuddyCatalog | undefined = workBuddyCatalog): Catalog {
  const next = structuredClone(cat);
  for (const def of Object.values(next)) for (const a of Object.values(def.accounts)) {
    // 小浣熊账号池是自己的厂商，倍率留在名字里；免费来源的桥名录存稳定名称、倍率只叠加显示。
    const pool = isPoolAccount(a);
    // 确定 DeepSeek 只走 pi：池子的旧卡片里存着的 DeepSeek 也删掉，目录再刷不会回来。
    if (pool) a.models = a.models.filter(poolServes);
    // WorkBuddy：按执行连接的 provider 认，模型清单取它应用缓存里的下拉；名录只存名称，倍率显示时叠加。
    const wb = isWorkBuddyProvider(a.run?.provider) ? workbuddy(a.run.provider) : undefined;
    const models = wb ? wb.models.map(m => ({ id: m.id, label: m.name }))
      : a.modelSource === 'xhz' ? (pool ? free.filter(poolServes) : free) : a.modelSource ? live[a.modelSource] ?? [] : [];
    for (const m of models) {
      const option: ModelDef = { ...m, ...(a.modelSource === 'xhz' && !pool ? { label: m.label.split(' · ')[0] } : {}), ...('defaultEffort' in m && !m.defaultEffort ? { defaultEffort: undefined } : {}),
        ...(pool ? { maker: POOL_MAKER } : modelMaker(m.id) ? { maker: modelMaker(m.id)! } : {}) };
      const previous = a.models.findIndex(old => old.id === m.id);
      if (previous < 0) a.models.push(option);
      else a.models[previous] = { ...a.models[previous], ...option,
        // Historic effort selections remain valid even when upstream changes defaults.
        ...(option.efforts ? { efforts: [...new Set([...a.models[previous].efforts ?? [], ...option.efforts])] } : {}) };
    }
    // WorkBuddy 按它下拉的顺序排，下拉里已没有的留在最后（照旧可选）。
    if (wb) {
      const rank = (id: string) => { const i = wb.models.findIndex(m => m.id === id); return i < 0 ? wb.models.length : i; };
      a.models = a.models.map((m, i) => ({ m, i })).sort((x, y) => rank(x.m.id) - rank(y.m.id) || x.i - y.i).map(x => x.m);
    }
  }
  return JSON.parse(JSON.stringify(next)) as Catalog;
}

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type { Config } from '../config/index.ts';
import type { Store } from '../store/index.ts';
import { atomicWritePrivate } from '../store/atomic.ts';
import { bumpSettings } from '../store/settings-rev.ts';

export function saveCatalogModels(store: Store, config: Config, home: string, live: ModelCatalogJson, free: SourceModel[]): boolean {
  if (config.agentCatalogVersion !== 1 || !config.agents) return false;
  const path = join(home, 'config.json'), raw = JSON.parse(readFileSync(path, 'utf8'));
  if (!isDeepStrictEqual(raw.agents, config.agents)) throw new Error('agent-model-config-conflict');
  const next = refreshCatalogModels(config.agents, live, free);
  const changed = store.transaction(() => {
    const beforeMain = store.prepare("SELECT value FROM agent_choice WHERE key='main'").get()?.value;
    const fallback = !!store.agentFallback('main') || store.currentAgentSession('main')?.pendingAction === 'fallback';
    const moved = followClaudeChoices(store, next, live);
    const retired = followPoolChoices(store, next);
    if (!moved && !retired && isDeepStrictEqual(next, config.agents)) return false;
    if (config.aiwConfig) refreshAgentRuntime(store, { ...config, agents: next });
    atomicWritePrivate(path, `${JSON.stringify({ ...raw, agents: next }, null, 2)}\n`);
    // A new main session adopts changed choices after the running turn finishes; a fallback keeps the session it has.
    bumpSettings(store.db, Date.now(), { restart: !fallback && beforeMain !== store.prepare("SELECT value FROM agent_choice WHERE key='main'").get()?.value });
    return true;
  });
  if (changed) { config.agents = next; refreshActiveCatalog(store, next); }
  return changed;
}

import { parsePickKey, pickKey } from './catalog.ts';
import type { Pick } from './types.ts';
import { newestClaude } from '../seats/models.ts';

function followClaudeChoices(store: Store, cat: Catalog, live: ModelCatalogJson): boolean {
  const newer = (p: Pick): Pick => {
    p = resolveAccountPick(cat, p);
    const a = cat[p.agent]?.accounts[p.account];
    if (a?.modelSource !== 'claude') return p;
    const family = /^claude-(opus|sonnet|fable|haiku)-/.exec(p.model)?.[1];
    const current = a.models.find(m => m.id === p.model);
    if (!family || !current) return p;
    const best = newestClaude([{ id: p.model, label: current.label, efforts: current.efforts ?? [], defaultEffort: current.defaultEffort ?? null }], live.claude)
      .find(m => m.id.startsWith(`claude-${family}-`));
    if (!best || best.id === p.model) return p;
    const model = a.models.find(m => m.id === best.id);
    if (!model) return p;
    if (p.effort) model.efforts = [...new Set([...model.efforts ?? [], p.effort])];
    else model.allowDefaultEffort = true;
    const next = { ...p, model: best.id };
    // A paused family stays paused when its current choice follows upstream.
    for (const [oldKey, nextKey] of [[pickKey(p), pickKey(next)], [pickKey({ ...p, effort: undefined }), pickKey({ ...next, effort: undefined })]]) {
      const paused = store.prepare('SELECT since FROM pauses WHERE target=?').get(`model:${oldKey}`);
      if (paused) store.prepare('INSERT OR IGNORE INTO pauses VALUES(?,?)').run(`model:${nextKey}`, paused.since);
    }
    return next;
  };
  return commitChoices(store, choiceUpdates(store, newer));
}

// 确定 DeepSeek 只走 pi：小浣熊账号池（Claude Code）不再提供 DeepSeek，存下来的选择
// （主聊天、默认模型、分工、任务的座位与模型、会话的座位）回到池子的默认模型。只认 isPoolAccount 的卡片，
// pi 的小浣熊座位和 aiw 的 DeepSeek 座位照旧。
function followPoolChoices(store: Store, cat: Catalog): boolean {
  const retired = (p: Pick): Pick | undefined => {
    const pick = resolveAccountPick(cat, p), a = cat[pick.agent]?.accounts[pick.account];
    if (!a || !isPoolAccount(a) || !/deepseek/i.test(pick.model) || !a.models.some(m => m.id === POOL_SMALL_MODEL)) return undefined;
    return { agent: pick.agent, account: pick.account, model: POOL_SMALL_MODEL };
  };
  let moved = commitChoices(store, choiceUpdates(store, p => retired(p) ?? p, false));
  const key = (value: unknown): string | undefined => {
    const p = typeof value === 'string' ? parsePickKey(value) : null, next = p && retired(p);
    return next ? pickKey(next) : undefined;
  };
  // 任务和会话的座位是 pickKey：座位连同模型一起换，强度回到模型自己的（新卡片里的 Flash 不带旧档位）。
  for (const row of store.prepare("SELECT id,seat,lead,selection FROM agent_tasks WHERE seat LIKE '%deepseek%' OR lead LIKE '%deepseek%'").all()) {
    const seat = key(row.seat), lead = key(row.lead);
    if (!seat && !lead) continue;
    // 只是主导座位换了时，任务自己的模型、强度和选择不动。
    if (!seat) {
      store.prepare('UPDATE agent_tasks SET lead=? WHERE id=?').run(lead!, row.id);
      moved = true;
      continue;
    }
    let selection = row.selection;
    if (typeof selection === 'string') {
      try {
        const parsed = JSON.parse(selection) as { model?: { id?: unknown } };
        if (typeof parsed.model?.id === 'string' && /deepseek/i.test(parsed.model.id))
          selection = JSON.stringify({ ...parsed, model: { ns: POOL_MAKER, id: POOL_SMALL_MODEL }, effort: null });
      } catch { /* An unreadable selection stays as it is. */ }
    }
    store.prepare('UPDATE agent_tasks SET seat=?,lead=?,model=?,effort=?,selection=? WHERE id=?')
      .run(seat, lead ?? row.lead, POOL_SMALL_MODEL, null, selection, row.id);
    moved = true;
  }
  for (const row of store.prepare("SELECT id,seat,pendingSeat FROM agent_sessions WHERE seat LIKE '%deepseek%' OR pendingSeat LIKE '%deepseek%'").all()) {
    const seat = key(row.seat), pending = key(row.pendingSeat);
    if (!seat && !pending) continue;
    // 只有待换的座位命中时，当前座位的模型和强度照旧。
    if (seat) store.prepare('UPDATE agent_sessions SET seat=?,pendingSeat=?,model=NULL,effort=NULL WHERE id=?').run(seat, pending ?? row.pendingSeat, row.id);
    else store.prepare('UPDATE agent_sessions SET pendingSeat=? WHERE id=?').run(pending!, row.id);
    moved = true;
  }
  return moved;
}

// The saved picks, rewritten by one rule; `main` stays while a fallback runs unless asked otherwise.
function choiceUpdates(store: Store, rewrite: (p: Pick) => Pick, holdMain = true): [string, string][] {
  const updates: [string, string][] = [];
  for (const row of store.prepare('SELECT key,value FROM agent_choice').all()) {
    const key = String(row.key), before = String(row.value);
    let after = before;
    if (key === 'main') {
      if (holdMain && (store.agentFallback('main') || store.currentAgentSession('main')?.pendingAction === 'fallback')) continue;
      const p = parsePickKey(before); if (p) after = pickKey(rewrite(p));
    } else if (key.startsWith('default:')) {
      const p = parsePickKey(`${key.slice(8)}:${before}`); if (p) after = pickKey(rewrite(p)).split(':').slice(1).join(':');
    } else if (key.startsWith('lane:')) {
      const plan = JSON.parse(before);
      if (plan.primary.kind === 'pick') plan.primary.pick = rewrite(plan.primary.pick);
      // 换完可能和主选或彼此重复（两个池子 DeepSeek 都回到 Flash），只留第一个。
      const seen = new Set(plan.primary.kind === 'pick' ? [pickKey(plan.primary.pick)] : []);
      plan.backups = plan.backups.map(rewrite).filter((b: Pick) => !seen.has(pickKey(b)) && !!seen.add(pickKey(b))); after = JSON.stringify(plan);
    } else if (key === 'main:backups') {
      // Main itself is compared as stored: a backup rewritten onto it (or onto another) is dropped.
      const main = store.prepare("SELECT value FROM agent_choice WHERE key='main'").get()?.value, parsed = main ? parsePickKey(String(main)) : null;
      const seen = new Set(parsed ? [pickKey(parsed), pickKey(rewrite(parsed))] : []);
      after = JSON.stringify((JSON.parse(before) as Pick[]).map(rewrite).filter(b => !seen.has(pickKey(b)) && !!seen.add(pickKey(b))));
    }
    if (after !== before) updates.push([key, after]);
  }
  return updates;
}
function commitChoices(store: Store, updates: [string, string][]): boolean {
  if (!updates.length) return false;
  const rev = Number(store.prepare("SELECT value FROM agent_choice WHERE key='rev'").get()?.value ?? 0) + 1;
  for (const [key, value] of [...updates, ['rev', String(rev)]]) store.prepare('UPDATE agent_choice SET value=?,rev=? WHERE key=?').run(value, rev, key);
  const main = updates.find(([key]) => key === 'main'), session = store.currentAgentSession('main');
  if (main && session && !store.agentFallback('main') && session.pendingAction !== 'fallback') store.setAgentSessionOptions(session.id, { pendingSeat: main[1], pendingAction: 'new' });
  return true;
}
