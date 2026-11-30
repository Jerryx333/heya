import { compatibility } from '../computers/compatibility.ts';
import type { Reading } from '../computers/types.ts';
import { attachmentsFitEnvelope } from '../computers/envelope.ts';
import { inCodeRepo, STALE_MS } from '../computers/placement.ts';
import { choiceKey, selectionKey } from './identity.ts';
import { EXACT_FEATURE, type Cell, type DraftFacts, type Offer, type Shelved, type Source, type TaskOptions, type Why } from './types.ts';
import { modelLabel } from './label.ts';

// `shelf`: this computer's models Settings lists but New task cannot run here; a peer's never travels.
export type OptionComputer = { id: string; name: string; reading?: Reading; offers: readonly Offer[]; shelf?: readonly Shelved[]; sources?: Readonly<Record<string, readonly Source[]>> };
export function taskOptions(self: OptionComputer, peers: readonly OptionComputer[], draft: DraftFacts, now: number): TaskOptions {
  const computers = [self, ...peers], models = new Map<string, TaskOptions['models'][number]>();
  // One row per model however each computer spells it (choiceKey); its name as Settings says it (modelLabel), so an
  // older computer's raw 「gpt-6-astra」 does not stand beside this one's 「GPT-6-Astra」.
  // A tool that only takes handed jobs adds no tier to a model some computer runs, so pi's copy of a DeepSeek Claude
  // Code already runs adds no greyed 「默认」 to that row. A paused tier does:
  // Settings lists it, so the menu says 「暂停了」 on it.
  const add = (selection: Offer['selection'], label: string, maker: string | null, local: string | null, handed = false, contextWindow: number | null = null) => {
    const choice = choiceKey(selection.model), known = models.get(choice);
    if (known) {
      if (!known.efforts.includes(selection.effort) && (!handed || !offered.has(choice))) known.efforts.push(selection.effort);
      known.contextWindow ??= contextWindow;
    } else models.set(choice, { choice, selection: selection.model, label: modelLabel({ id: selection.model.id, label }), maker, efforts: [selection.effort], local, contextWindow });
  };
  for (const computer of computers) for (const offer of computer.offers) add(offer.selection, offer.label, offer.maker, offer.local ? computer.name : null, false,
    Number.isSafeInteger(offer.contextWindow) && offer.contextWindow! > 0 ? offer.contextWindow! : null);
  const offered = new Set(models.keys());
  // A greyed one joins the row of the same model however it is reached: the same id under another namespace (pi's
  // 「sn-glm-5-3」 is the xhz pool's, which only the other computer has) or the same name (OpenCode's free
  // 「DeepSeek V4.1 Flash」), so no model shows twice. Its reason then reads on that row's cells here.
  const byId = new Map<string, string>(), byName = new Map<string, string>();
  const note = (choice: string) => { const m = models.get(choice)!; byId.set(m.selection.id.toLowerCase(), choice); byName.set(m.label.toLowerCase(), choice); };
  for (const choice of models.keys()) note(choice);
  const shelf = (self.shelf ?? []).map(row => {
    const target = models.get(choiceKey(row.selection.model)) ? undefined
      : byId.get(row.selection.model.id.toLowerCase()) ?? byName.get(modelLabel({ id: row.selection.model.id, label: row.label }).toLowerCase());
    const joined = target ? { ...row, selection: { ...row.selection, model: models.get(target)!.selection } } : row;
    add(joined.selection, joined.label, joined.maker, null, joined.why === 'cannot-lead');
    note(choiceKey(joined.selection.model));
    return joined;
  });
  const cells: Cell[] = [];
  for (const model of models.values()) for (const effort of model.efforts) for (const computer of computers) {
    const base = { choice: model.choice, effort, computer: computer.id }, home = computer === self;
    const reading = computer.reading, status = reading?.status;
    let why: Why | undefined;
    if (!home && (!reading || now - reading.receivedAt < 0 || now - reading.receivedAt > STALE_MS || status?.cpuIdle == null || status.memFreeMiB == null)) why = 'computer-offline';
    else if (!home && (compatibility(status) !== 'compatible' || !status?.features?.includes(EXACT_FEATURE))) why = 'computer-old';
    else if (status && status.running >= status.capacity) why = 'computer-full';
    else if (status?.memPressure != null && status.memPressure >= 4) why = 'computer-busy';
    else if (!computer.offers.length && status && status.agents.length > 0 && status.agents.every(a => a.ready !== true)) why = 'computer-agent';
    else if (draft.needs?.some(need => status && !status.owns.includes(need))) why = 'computer-key';
    else if (!home && draft.lockMakers?.length) why = 'computer-lock';
    // Only files too large for the first envelope stay here; unknown sizes may travel.
    else if (!home && draft.attachments && !attachmentsFitEnvelope(draft.attachments)) why = 'computer-files';
    else if (!home && draft.cwd && !inCodeRepo(draft.cwd)) why = 'computer-dir';
    else if (!home && draft.cwd && !status?.repos.some(r => draft.cwd!.endsWith(`/code/${r.name}`) || draft.cwd!.includes(`/code/${r.name}/`))) why = 'computer-repo';
    const candidates = computer.offers.filter(o => choiceKey(o.selection.model) === model.choice);
    let exact = candidates.filter(o => selectionKey(o.selection) === selectionKey({ model: model.selection, effort }));
    // Settings has it here but New task cannot run it here: its own reason, not the computer's nor 「没有这个模型」.
    const shelved = home && !exact.length ? shelf.find(r => choiceKey(r.selection.model) === model.choice && r.selection.effort === effort) : undefined;
    if (shelved) why = shelved.why;
    if (!why && !candidates.length) why = 'model-missing';
    if (!why && !exact.length) why = 'effort-unsupported';
    if (!why && !home && exact.length && exact.every(o => o.localOnly)) why = 'unsupported-kind';
    if (!home) exact = exact.filter(o => !o.localOnly);
    if (!why && draft.lockMakers?.length && !draft.lockMakers.includes(model.maker ?? '')) why = 'lock-maker';
    if (why) cells.push({ ...base, state: 'blocked', why, ...(why === 'cannot-lead' && shelved?.tool ? { tool: shelved.tool } : {}) });
    else {
      const billing = exact.find(o => o.billing === 'subscription' || o.billing === 'free')?.billing ?? exact.find(o => o.billing === 'credits')?.billing ?? 'metered';
      cells.push(billing === 'metered' ? { ...base, state: 'metered-consent' } : { ...base, state: 'ready', billing });
    }
  }
  for (const m of models.values()) if (self.sources?.[m.choice]) m.sources = [...self.sources[m.choice]!];
  return { models: [...models.values()], computers: computers.map(c => ({ id: c.id, name: c.name, self: c === self })), cells };
}
