import { accountIdentity, identityCosts } from '../agents/account-identity.ts';
import type { Catalog, Pick } from '../agents/types.ts';
import type { Config } from '../config/index.ts';
import { pickKey } from '../agents/catalog.ts';
import { choiceKey, modelIdentity, selectionKey } from './identity.ts';
import { modelLabel } from './label.ts';
import type { Binding, Offer, Resolved, Selection, Shelved, Source } from './types.ts';
import { agentLabel } from '../agents/accounts.ts';
import { accountNames, knownModelNames, sourceLabel } from '../agents/pick-label.ts';

export type BindingContext = {
  accounts?: Config['accounts'];
  // Admission is evaluated against this computer's live pauses and tool readiness.
  available: (pick: Pick) => boolean;
};
const rank = { subscription: 0, free: 0, credits: 1, metered: 2 };
export function localBindings(catalog: Catalog, ctx: BindingContext): Binding[] {
  const rows: Binding[] = [], costs = identityCosts(catalog, ctx.accounts);
  for (const [agent, def] of Object.entries(catalog)) for (const [account, a] of Object.entries(def.accounts)) {
    if (a.credential && ctx.accounts?.[a.credential]?.disabled) continue;
    // A model reached through a tunnel to another computer (endpoint.sshHost) is that computer's: it offers it
    // and runs it there. Listing it here too would let Auto send the task to a Mac that only borrows it.
    if (a.endpoint?.sshHost) continue;
    for (const model of a.models) {
      // @default is an alias; its concrete model already contributes the actual tiers and label.
      if (model.id === '@default') continue;
      const ref = modelIdentity(model, a, def, ctx.accounts);
      if (!ref) continue;
      const efforts = model.efforts?.length ? [...model.efforts, ...(model.allowDefaultEffort ? [null] : [])] : [null];
      for (const effort of efforts) {
        const pick = { agent, account, model: model.id, ...(effort ? { effort } : {}) } as Pick;
        if (ctx.available(pick)) rows.push({ selection: { model: ref, effort }, pick, billing: costs.get(accountIdentity(agent, account, def, a, ctx.accounts))! });
      }
    }
  }
  return rows.sort((a, b) => rank[a.billing] - rank[b.billing] || Number(catalog[a.pick.agent]!.runner === 'native-api') - Number(catalog[b.pick.agent]!.runner === 'native-api') || pickKey(a.pick).localeCompare(pickKey(b.pick)));
}
// What Settings lists here but New task cannot run here: every model of a tool that only takes handed jobs,
// and each paused tier of the others. A tool not signed in is left out, as before: its why is the computer's.
// `paused` is the same test localBindings' `available` makes; disabled credentials and borrowed tunnels stay out.
// `ready`: whether a tool that signs in (Claude Code, Codex) is signed in here; a handed-jobs tool has no such check and is listed.
export function localShelf(catalog: Catalog, bindings: readonly Binding[], ctx: { accounts?: Config['accounts']; paused: (pick: Pick) => boolean; ready?: (runner: string) => boolean }): Shelved[] {
  const rows: Shelved[] = [], seen = new Set(bindings.map(b => selectionKey(b.selection)));
  // A maker-less model joins the row of the same id (「sn-glm-5-3」 through pi is the xhz pool's), never a second row.
  const nsOf = new Map(bindings.map(b => [b.selection.model.id.toLowerCase(), b.selection.model.ns])), bare = new Map<string, string>();
  for (const [agent, def] of Object.entries(catalog)) for (const [account, a] of Object.entries(def.accounts)) {
    if (a.credential && ctx.accounts?.[a.credential]?.disabled || a.endpoint?.sshHost) continue;
    if (def.runner !== 'aiw' && ctx.ready && !ctx.ready(def.runner)) continue;
    for (const model of a.models) {
      const handed = def.runner === 'aiw';
      let ref = modelIdentity(model, a, def, ctx.accounts), label = modelLabel(model), maker = model.maker ?? (handed ? null : ref?.ns ?? null);
      if (handed && !ref) {
        // A handed-jobs tool often names no maker; it is still listed, under its own tool, as Settings lists it.
        // '@default' alone stands for whatever the tool picks: said with the tool's name, so it reads.
        const alone = model.id === '@default';
        if (alone && a.models.some(m => m.id !== '@default')) continue;
        ref = { ns: model.maker ?? agent.toLowerCase().replace(/[^a-z0-9-]/g, '-'), id: alone ? 'default' : model.id };
        if (alone) label = `${agentLabel(def)} · ${label}`;
      }
      if (!ref) continue;
      // A handed-jobs tool names the provider in front ('deepseek/deepseek-flash', 'example-provider/example-model'): the model is the last part.
      if (handed) {
        const id = ref.id.slice(ref.id.lastIndexOf('/') + 1);
        const joined = model.maker ? undefined : nsOf.get(id.toLowerCase());
        ref = { ns: model.maker ?? joined ?? bare.get(id.toLowerCase()) ?? ref.ns, id };
        maker ??= joined ?? null;
        // Only a maker's namespace names the maker; two tools' maker-less ids still share one row.
        if (maker) { if (!nsOf.has(id.toLowerCase())) nsOf.set(id.toLowerCase(), ref.ns); }
        else if (!bare.has(id.toLowerCase())) bare.set(id.toLowerCase(), ref.ns);
      }
      const efforts = model.efforts?.length ? [...model.efforts, ...(model.allowDefaultEffort ? [null] : [])] : [null];
      for (const effort of efforts) {
        const selection = { model: ref, effort }, key = selectionKey(selection);
        const pick = { agent, account, model: model.id, ...(effort ? { effort } : {}) } as Pick;
        const why = ctx.paused(pick) ? 'paused' as const : handed ? 'cannot-lead' as const : null;
        if (!why || seen.has(key)) continue;
        seen.add(key);
        rows.push({ selection, label, maker, why, ...(why === 'cannot-lead' ? { tool: agentLabel(def) } : {}) });
      }
    }
  }
  return rows;
}
export function resolveSelection(bindings: readonly Binding[], selection: Selection,
  options: { meteredOk?: boolean; lockMakers?: string[]; makerOf?: (binding: Binding) => string | null } = {}): Resolved {
  const model = bindings.filter(b => choiceKey(b.selection.model) === choiceKey(selection.model));
  if (!model.length) return { refuse: 'model-missing' };
  let exact = model.filter(b => selectionKey(b.selection) === selectionKey(selection));
  if (!exact.length) return { refuse: 'effort-unsupported' };
  if (options.lockMakers?.length) exact = exact.filter(b => options.lockMakers!.includes(options.makerOf?.(b) ?? selection.model.ns));
  if (!exact.length) return { refuse: 'lock-maker' };
  exact.sort((a, b) => rank[a.billing] - rank[b.billing]);
  const binding = exact[0]!;
  return binding.billing === 'metered' && options.meteredOk !== true ? { refuse: 'metered-consent' } : { binding };
}
export function bindingOffers(bindings: readonly Binding[], catalog: Catalog, contextOf: (binding: Binding) => number | null = () => null): Offer[] {
  const offers = new Map<string, Offer>();
  // The menu's name: from an account that names the model itself, not one that reached it through an alias ('opus').
  const named = new Map<string, string>();
  for (const b of bindings) {
    const m = catalog[b.pick.agent]!.accounts[b.pick.account]!.models.find(m => m.id === b.pick.model)!;
    if (m.id === b.selection.model.id && !named.has(choiceKey(b.selection.model))) named.set(choiceKey(b.selection.model), modelLabel(m));
  }
  for (const b of bindings) {
    const a = catalog[b.pick.agent]!.accounts[b.pick.account]!, m = a.models.find(m => m.id === b.pick.model)!;
    const runner = catalog[b.pick.agent]!.runner, key = `${selectionKey(b.selection)}:${runner === 'native-api'}`;
    const context = contextOf(b), had = offers.get(key);
    // Another account of the same model may know the size the first did not (DeepSeek 评审).
    if (had) { if (context && !had.contextWindow) had.contextWindow = context; continue; }
    offers.set(key, { selection: b.selection, label: named.get(choiceKey(b.selection.model)) ?? modelLabel(m), maker: m.maker ?? b.selection.model.ns,
      billing: b.billing, local: !!a.endpoint, ...(context ? { contextWindow: context } : {}), ...(runner === 'native-api' || runner === 'agy' ? { localOnly: true } : {}), ...(runner === 'claude' || runner === 'codex' || runner === 'agy' ? { kind: runner } : {}) });
  }
  return [...offers.values()];
}

// Each model's routes here (for  屏 10): one per Agent · 供应商, named as Settings names the account, in the
// order Auto tries them (resolveSelection takes the cheapest first, bindings come sorted that way). Paused and
// handed-jobs tools have no binding, so they are not here.
export function bindingSources(bindings: readonly Binding[], catalog: Catalog, accounts?: Config['accounts']): Record<string, Source[]> {
  const known = knownModelNames(catalog), sources: Record<string, Source[]> = {}, seen = new Set<string>();
  for (const b of [...bindings].sort((x, y) => rank[x.billing] - rank[y.billing])) {
    const choice = choiceKey(b.selection.model), at = `${choice}|${b.pick.agent}/${b.pick.account}`;
    if (seen.has(at)) continue;
    seen.add(at);
    const def = catalog[b.pick.agent]!, a = def.accounts[b.pick.account]!, agent = agentLabel(def);
    const label = a.credential && accounts?.[a.credential]?.label || a.label; // as agentsPage names it
    (sources[choice] ??= []).push({ label: sourceLabel(agent, accountNames(agent, label, a.models.map(m => m.label), known)), billing: b.billing });
  }
  return sources;
}
