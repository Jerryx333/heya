// How a pick is named, 「Agent · 供应商 · 模型」, from what the catalog says ( 名字整理). An account's
// label often repeats its Agent (「Qwen Code · Qwen4 Max 预览」) or names one of its models (「小浣熊 ·
// SenseNova-6.8-Flash」), and a model may be listed by its raw id (「gpt-6.1-sol」「qmodel_latest」): each part is said
// once; a raw id goes by the name the catalog gives that model elsewhere (「GPT-6.1-Sol」), and with none, the one model
// of an account by the name the account's label gives it.
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const head = (label: string) => label.split(' · ')[0]!.trim();
const bare = (id: string) => id.split('/').at(-1)!.toLowerCase();

// A raw model id rather than a name: lower case, no spaces, with an underscore, a slash, or a hyphen and a digit.
export const rawModelId = (label: string): boolean =>
  label === label.toLowerCase() && !/\s/.test(label) && (/[_/]/.test(label) || /-/.test(label) && /\d/.test(label));

// Model names by id (and by the id after its last 「/」), from catalog models named by a name rather than a raw id.
export type KnownNames = ReadonlyMap<string, string>;
export function knownModelNames(cat: Record<string, { accounts: Record<string, { models: readonly { id: string; label: string }[] }> }>): KnownNames {
  const known = new Map<string, string>();
  for (const def of Object.values(cat)) for (const a of Object.values(def.accounts)) for (const m of a.models) {
    const name = head(m.label);
    if (name && !rawModelId(name) && name !== m.id) for (const id of [m.id.toLowerCase(), bare(m.id)]) if (!known.has(id)) known.set(id, name);
  }
  return known;
}

export type AccountNames = { provider: string; model: (label: string) => string };
// The account's own name (the 供应商 part) and its models' names, given its Agent's name, its label and its models' labels.
export function accountNames(agent: string, account: string, models: readonly string[], known: KnownNames = new Map()): AccountNames {
  const named = (label: string) => {
    const name = head(label);
    return rawModelId(name) ? known.get(name) ?? known.get(bare(name)) ?? name : name;
  };
  const names = models.map(named);
  const given = account.split(' · ').map(part => part.trim()).filter(Boolean);
  const parts = given.filter(part => !same(part, agent) && !names.some(name => same(name, part)));
  // 「Qwen Code · Qwen4 Max 预览」 over its one model 「qmodel_latest」, named nowhere else: the label's last part names it.
  const stands = names.length === 1 && rawModelId(names[0]!) && given.length > 1 && parts.length > 0 ? parts.pop() : undefined;
  // Nothing left (「Codex」 for Codex, 「Codex · GPT-6-Sol」 for its one model): the Agent names it.
  const provider = parts.join(' · ') || agent;
  return { provider, model: label => stands && same(named(label), names[0]!) ? stands : rawModelId(head(label)) ? named(label) : label };
}

// The parts joined with no part said twice, inside one part too (a provider named as its Agent says it once).
const once = (...given: string[]) => given.flatMap(part => part.split(' · '))
  .reduce<string[]>((parts, part) => !part.trim() || parts.some(p => same(p, part)) ? parts : [...parts, part.trim()], []).join(' · ');
// 「Agent · 供应商 · 模型」.
export const pickLabel = (agent: string, names: AccountNames, model: string): string => once(agent, names.provider, names.model(model));
// 「Agent · 供应商」, an account as a whole.
export const sourceLabel = (agent: string, names: AccountNames): string => once(agent, names.provider);
