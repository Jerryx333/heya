import presets from './presets.json' with { type: 'json' };

export type Agent = 'claude' | 'codex';
export type Endpoints = { chat?: string; responses?: string; anthropic?: string };
export type Preset = Endpoints & {
  id: string; name: string; group: 'vendors' | 'relays'; keysUrl?: string; model?: string | Partial<Record<Agent, string>>; source: string; checked: string;
};
export type PresetItem = { id: string; name: string };
export type PresetGroup = { id: string; label: string; items: PresetItem[] };
export type PresetCard = { id: string; label: string; items: Array<PresetItem & { agents: Agent[] }> };
export type PresetApis = { chat: 0 | 1; responses: 0 | 1; anthropic: 0 | 1 };
const table = presets as Preset[];
// The provider catalog is generated from Magpie, which does not supply CLI defaults.
const codexDefaults: Partial<Record<string, string>> = { deepseek: 'deepseek-flash' };

export function readPresets(): Preset[] { return table.map(row => ({ ...row })); }
export function getPreset(id: string): Preset | undefined {
  const row = table.find(row => row.id === id);
  if (!row) return undefined;
  const codex = codexDefaults[id];
  return { ...row, ...(row.model === undefined && codex ? { model: { codex } } : {}) };
}
export function presetCodexModel(baseUrl: string): string | undefined {
  const endpoint = baseUrl.replace(/\/+$/, '');
  const preset = table.find(row => row.responses?.replace(/\/+$/, '') === endpoint);
  return preset && codexDefaults[preset.id];
}

export function presetApis(id: string): PresetApis | undefined {
  const row = getPreset(id);
  return row ? { chat: row.chat ? 1 : 0, responses: row.responses ? 1 : 0, anthropic: row.anthropic ? 1 : 0 } : undefined;
}
export function readPresetTable(): Record<string, PresetApis> {
  return Object.fromEntries(table.map(row => [row.id, presetApis(row.id)!]));
}
/** 与 MagpieAccounts.presets 的卡片合同相同；不依赖 magpie 命令行。 */
export async function fetchPresets(): Promise<PresetCard[]> {
  return ['vendors', 'relays'].map(id => ({ id, label: id, items: table.filter(row => row.group === id).map(row => ({
    id: row.id, name: row.name,
    agents: (['claude', 'codex'] as const).filter(agent => agent === 'claude' ? Boolean(row.anthropic) : Boolean(row.responses)),
  })) })).filter(group => group.items.length > 0);
}
