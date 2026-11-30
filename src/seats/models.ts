import { readAiwInput } from '../agents/aiw-input.ts';
import { sourceModels } from '../free/catalog.ts';
// Seat model choices: Codex catalog and Claude family aliases.
import { execFile, spawn } from 'node:child_process';
import { EFFORTS, type Effort, type SeatTable } from '../config/index.ts';
import type { Store } from '../store/index.ts';
import { toolEnvironment } from '../tools/index.ts';
import { AiwSeatsError, readAiwSeats, seatsLog, writeAiwSeatKeys } from './aiw.ts';

export type ModelOption = { id: string; label: string; efforts: Effort[]; defaultEffort: Effort | null };
export type ModelCatalogJson = { claude: ModelOption[]; codex: ModelOption[]; agy?: import('../agents/types.ts').ModelDef[]; seats?: Record<string, ModelOption[]> };

export function seatModelOptions(seat: SeatTable[string], catalog: ModelCatalogJson): ModelOption[] {
  if (seat.models) return seat.models.map(m => ({ id: m.id, label: m.label, efforts: m.efforts ?? [], defaultEffort: m.defaultEffort ?? null }));
  if (seat.endpoint || seat.adapter === 'aiw' || seat.adapter === 'native-api') return seat.model ? [{ id: seat.model, label: seat.model, efforts: [], defaultEffort: null }] : [];
  const options = seat.adapter === 'agy' ? (catalog.agy ?? []).map(m => ({ id: m.id, label: m.label, efforts: [], defaultEffort: null })) : catalog[seat.adapter];
  if (!seat.model || options.some(m => m.id === seat.model)) return options;
  return [{ id: seat.model, label: seat.model, efforts: seat.adapter === 'claude' ? CLAUDE_EFFORTS : [...EFFORTS], defaultEffort: null }, ...options];
}
export function withSeatModels(catalog: ModelCatalogJson, seats?: SeatTable): ModelCatalogJson {
  return { ...catalog, seats: Object.fromEntries(Object.entries(seats ?? {}).map(([name, seat]) => [name, seatModelOptions(seat, catalog)])) };
}

const CLAUDE_EFFORTS: Effort[] = ['low', 'medium', 'high', 'xhigh', 'max'];
const CLAUDE_FAMILIES = ['opus', 'sonnet', 'fable', 'haiku'] as const;
// claude-fable-5-2, claude-opus-5; not dated IDs (claude-opus-4-20250514) nor ones with a suffix.
const CLAUDE_ID = /^claude-(opus|sonnet|fable|haiku)-(\d{1,2})(?:-(\d{1,2}))?$/;
const claudeVersion = (id: string) => {
  const match = CLAUDE_ID.exec(id);
  return match ? { family: match[1]!, major: Number(match[2]), minor: Number(match[3] ?? 0) } : undefined;
};
const newer = (a: string, b: string) => {
  const x = claudeVersion(a)!, y = claudeVersion(b)!;
  return x.major !== y.major ? x.major > y.major : x.minor > y.minor;
};
// claude-fable-5-2 is Fable 5.2; undefined for an ID that is not one of the four families.
export function claudeModelOption(id: string): ModelOption | undefined {
  const version = claudeVersion(id);
  if (!version) return undefined;
  const name = version.family[0]!.toUpperCase() + version.family.slice(1);
  return { id, label: `${name} ${version.major}${/-\d+-\d+$/.test(id) ? `.${version.minor}` : ''}`, efforts: CLAUDE_EFFORTS, defaultEffort: null };
}
// What heya knows without asking Claude Code; Claude Code may know newer.
export const CLAUDE_MODELS: ModelOption[] = ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-fable-5-2', 'claude-haiku-5-5'].map(id => claudeModelOption(id)!);
// The newest of each family across the lists, in the families' order.
export function newestClaude(...lists: ModelOption[][]): ModelOption[] {
  const best = new Map<string, ModelOption>();
  for (const option of lists.flat()) {
    const family = claudeVersion(option.id)?.family;
    if (!family) continue;
    const had = best.get(family);
    if (!had || newer(option.id, had.id)) best.set(family, option);
  }
  return CLAUDE_FAMILIES.flatMap(family => best.get(family) ?? []);
}

// The model ID one of Claude Code's names stands for now.
export type ClaudeAliasRun = (alias: string) => Promise<string>;
// The first line Claude Code prints in stream-json (system init) names the model; it is
// stopped right there. Its requests go to a closed port on this Mac, so it can never ask a
// model or spend anything even before it is stopped (codex-sol 评审). No settings
// files, so no hooks.
export const runClaudeAlias: ClaudeAliasRun = alias => new Promise((resolve, reject) => {
  const child = spawn('nice', ['-n', '10', 'claude', '-p', '--model', alias, '--output-format', 'stream-json', '--verbose',
    '--setting-sources', '', '--no-session-persistence', '--max-turns', '1', '.'], { cwd: '/', env: { ...toolEnvironment(), ANTHROPIC_BASE_URL: 'http://127.0.0.1:9' }, stdio: ['ignore', 'pipe', 'ignore'] });
  let buffer = '', done = false;
  const finish = (model?: string) => {
    if (done) return;
    done = true; clearTimeout(timer); child.kill('SIGKILL');
    if (model) resolve(model); else reject(new Error('claude-alias'));
  };
  const timer = setTimeout(() => finish(), 60_000);
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk: string) => {
    buffer += chunk;
    for (let end = buffer.indexOf('\n'); end >= 0 && !done; end = buffer.indexOf('\n')) {
      const line = buffer.slice(0, end); buffer = buffer.slice(end + 1);
      let message: Record<string, unknown> | undefined;
      try { message = object(JSON.parse(line)); } catch { continue; }
      if (message?.type === 'system' && message.subtype === 'init') finish(typeof message.model === 'string' ? message.model : undefined);
    }
    if (buffer.length > 1024 * 1024) finish();
  });
  child.on('error', () => finish());
  child.on('close', () => finish());
});
// Each family in turn (one Claude Code at a time：资源要省); a name it does not answer is left out.
export async function claudeAliasModels(run: ClaudeAliasRun): Promise<ModelOption[]> {
  const found: ModelOption[] = [];
  for (const family of CLAUDE_FAMILIES) {
    try {
      const option = claudeModelOption(await run(family));
      if (option && claudeVersion(option.id)!.family === family) found.push(option);
    } catch { /* Not this one this time. */ }
  }
  return found;
}
// The newest few Codex lists for people to pick (it hides the rest).
const CODEX_SHOWN = 4;
// Read again once a day; after a failure, not before ten minutes.
const MAX_AGE = 86_400_000;
const RETRY = 600_000;

const object = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
const effort = (value: unknown): Effort | undefined =>
  (EFFORTS as readonly unknown[]).includes(value) ? value as Effort : undefined;

// The models Codex lists, by its priority; nothing for output it does not understand.
export function codexModels(text: string): ModelOption[] {
  let models: unknown;
  try { models = object(JSON.parse(text))?.models; } catch { return []; }
  if (!Array.isArray(models)) return [];
  return models.map(object).filter(model => model && model.visibility === 'list' && typeof model.slug === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(model.slug))
    .sort((a, b) => (Number(a!.priority) || 0) - (Number(b!.priority) || 0)).slice(0, CODEX_SHOWN)
    .map(model => {
      const levels = Array.isArray(model!.supported_reasoning_levels) ? model!.supported_reasoning_levels : [];
      const efforts = levels.map(level => effort(object(level)?.effort)).filter(level => level !== undefined);
      const label = typeof model!.display_name === 'string' && model!.display_name.trim() ? model!.display_name.trim().slice(0, 40) : String(model!.slug);
      return { id: String(model!.slug), label, efforts, defaultEffort: effort(model!.default_reasoning_level) ?? null };
    });
}

export type CodexModelsRun = () => Promise<string>;
// Run at low priority (：资源要省); its output is only the catalog.
export const runCodexModels: CodexModelsRun = () => new Promise((resolve, reject) => {
  execFile('nice', ['-n', '10', 'codex', 'debug', 'models'], { cwd: '/', env: toolEnvironment(), timeout: 60_000, maxBuffer: 8 * 1024 * 1024 },
    (error, stdout) => error ? reject(error) : resolve(stdout));
});

// A list read again in the background once a day; after a failure, not before ten minutes.
class Refresh {
  private readAt?: number;
  private triedAt?: number;
  private running = false;
  // read resolves true when it got a list.
  maybe(now: number, read: () => Promise<boolean>): void {
    if (this.running || (this.readAt !== undefined && now - this.readAt < MAX_AGE) || (this.triedAt !== undefined && now - this.triedAt < RETRY)) return;
    this.running = true; this.triedAt = now;
    void read().then(ok => { if (ok) this.readAt = now; }, () => { /* The last list stays; tried again later. */ }).finally(() => { this.running = false; });
  }
}

export type ModelCatalogOptions = { codex?: CodexModelsRun; claude?: ClaudeAliasRun; onClaude?: (models: ModelOption[]) => void };
export class ModelCatalog {
  private codex: ModelOption[] = [];
  private claude: ModelOption[] = CLAUDE_MODELS;
  private readonly codexRefresh = new Refresh();
  private readonly claudeRefresh = new Refresh();
  private readonly options: ModelCatalogOptions;
  // Without runs (tests, no Codex) only the Claude models written here are offered.
  constructor(options: ModelCatalogOptions = {}) { this.options = options; }
  // What it has now; old or missing lists are read again in the background.
  list(now: number): ModelCatalogJson {
    const { codex, claude, onClaude } = this.options;
    if (codex) this.codexRefresh.maybe(now, async () => {
      const models = codexModels(await codex());
      if (models.length) this.codex = models;
      return models.length > 0;
    });
    if (claude) this.claudeRefresh.maybe(now, async () => {
      const found = await claudeAliasModels(claude);
      // What was found before stays when this time fails (codex-sol 评审).
      const models = newestClaude(CLAUDE_MODELS, this.claude, found);
      const changed = models.map(m => m.id).join() !== this.claude.map(m => m.id).join();
      this.claude = models;
      if (changed) onClaude?.(models);
      return found.length > 0;
    });
    return { claude: this.claude, codex: this.codex };
  }
}

// A seat whose model the owner can pick: Claude Code or Codex, not a local model.
const pickable = (seat: SeatTable[string] | undefined) => !!seat && (!!seat.models?.length || (!seat.endpoint && seat.adapter !== 'aiw'));

// At start, before the owner's picks: a seat on an API key whose model is not one of its
// tool's maker (DeepSeek's through Claude Code) offers that model only. The tool's own
// list is not on that key: picking Opus there left the seat asking DeepSeek for
// claude-opus-5-5, and the list had no way back. A key that
// serves the tool's own models (a relay) keeps the list.
const xhzSeats = new WeakSet<object>();
export function refreshFreeSeatModels(seats: SeatTable | undefined): void {
  for (const seat of Object.values(seats ?? {})) if (xhzSeats.has(seat)) {
    const next = sourceModels();
    if (seat.model && !next.some(m => m.id === seat.model)) next.push({ id: seat.model, label: `${seat.model} · 倍率待同步` });
    seat.models = next;
  }
}
export function hasFreeSeats(seats: SeatTable | undefined): boolean { return Object.values(seats ?? {}).some(s => xhzSeats.has(s)); }
export function pinKeyModels(seats: SeatTable | undefined, accounts: Record<string, { kind?: unknown; free?: unknown }> | undefined): void {
  for (const seat of Object.values(seats ?? {})) {
    if (seat.account && accounts?.[seat.account]?.free === 'xhz' || seat.adapter === 'aiw' && seat.short === '小浣熊') {
      xhzSeats.add(seat); seat.models = sourceModels();
      if (seat.model === 'sn-deepseek-v4-1-flash-1017') seat.model = 'sn-sensenova-6-8-flash';
      continue;
    }
    if (seat.models || seat.endpoint || seat.adapter === 'aiw' || !seat.model || !seat.account || accounts?.[seat.account]?.kind !== 'api') continue;
    const name = seat.model.toLowerCase().split('/').at(-1)!;
    if (seat.adapter === 'claude' ? name.startsWith('claude-') : /^(gpt-|o[134](?:-|$)|codex)/.test(name)) continue;
    seat.models = [{ id: seat.model, label: seat.model }];
  }
}

// The upgrade chain's pre-cutover picks, applied to the old seat table it is reading.
export type LegacySeatModelRow = { name: string; model: string; effort: string | null; label: string | null };
export function applySeatModelRows(seats: SeatTable | undefined, rows: readonly LegacySeatModelRow[]): void {
  if (!seats) return;
  for (const row of rows) {
    const seat = seats[row.name];
    if (!pickable(seat)) continue;
    const listed = seat!.models?.find(m => m.id === row.model);
    if (seat!.models && !listed) continue;
    seat!.model = row.model;
    // A tier the list no longer gives that model is dropped, not kept (codex-sol 评审).
    const tier = effort(row.effort);
    if (tier && (!listed?.efforts || listed.efforts.includes(tier))) seat!.effort = tier; else delete seat!.effort;
    if (row.label) followModel(seat!, row.label);
  }
}

// The seat's name follows its model:
// a label with a part after「 · 」keeps what comes before (「Codex 只读 · GPT-6-Astra」,
// its short name too); a plain one becomes the model's name, its short name the
// first word (「Sonnet 5.5」「Sonnet」).
export function followModel(seat: SeatTable[string], model: string): void {
  const cut = seat.label.lastIndexOf(' · ');
  if (cut >= 0) { seat.label = `${seat.label.slice(0, cut)} · ${model}`; return; }
  if (seat.adapter === 'aiw' || seat.endpoint) { seat.short ??= seat.label; seat.label = `${seat.label} · ${model}`; return; }
  seat.label = model;
  if (seat.short !== undefined) seat.short = model.split(' ')[0]!.slice(0, 12);
}

export class SeatModelError extends Error {
  readonly code: 'seat' | 'seat-model' | 'model' | 'effort' | 'aiw-config' | 'model-sync' | 'seat-busy';
  constructor(code: SeatModelError['code']) { super(code); this.code = code; }
}
export type SeatModelDeps = {
  seats: SeatTable; store: Pick<Store, 'setSeatModel'>; catalog: ModelCatalogJson; now: number; by: 'app';
  aiwConfig?: string;
  // Where logs/seats.log goes.
  logHome?: string;
  sync?: typeof syncSeatModel;
};
export const syncSeatModel = (argv: string[], selection: { name: string; model: string; allowed: string[] }): Promise<void> => new Promise((resolve, reject) => {
  const child = execFile(argv[0]!, argv.slice(1), { env: toolEnvironment(), timeout: 25_000, maxBuffer: 64 * 1024 },
    error => error ? reject(new SeatModelError('model-sync')) : resolve());
  child.stdin?.on('error', () => {});
  child.stdin?.end(JSON.stringify(selection));
});
const updating = new Set<string>();
// Picks update heya.db and aiw for future sessions/tasks; running sessions keep their model.
export async function setSeatModel(name: string, model: string, tier: string, deps: SeatModelDeps): Promise<{ model: string; effort: string; aiw: boolean }> {
  if (updating.has(name)) throw new SeatModelError('seat-busy');
  updating.add(name);
  try { return await saveSeatModel(name, model, tier, deps); }
  finally { updating.delete(name); }
}
async function saveSeatModel(name: string, model: string, tier: string, deps: SeatModelDeps): Promise<{ model: string; effort: string; aiw: boolean }> {
  const { seat, chosen, commit } = prepareSeatModel(name, model, tier, deps);
  let capabilities: unknown;
  try { capabilities = deps.aiwConfig ? readAiwInput({ aiwConfig: deps.aiwConfig }).capabilities : undefined; }
  catch { throw new SeatModelError('aiw-config'); }
  if (Array.isArray(capabilities) && capabilities.includes('agent-runtime-v1')) {
    deps.store.setSeatModel(name, model, chosen || null, null, deps.now);
    return { model, effort: chosen, aiw: true };
  }
  let aiw = false;
  if (seat.modelSyncCommand) {
    try { await (deps.sync ?? syncSeatModel)(seat.modelSyncCommand, { name, model, allowed: seat.models!.map(m => m.id) }); }
    catch { throw new SeatModelError('model-sync'); }
    aiw = true;
  } else if (deps.aiwConfig) {
    try {
      if (readAiwSeats(deps.aiwConfig).listed.has(name)) { writeAiwSeatKeys(deps.aiwConfig, name, { model, effort: chosen || undefined }); aiw = true; }
    } catch (error) {
      // Nothing changes when aiw's file cannot take it: heya and aiw stay the same.
      if (error instanceof AiwSeatsError) throw new SeatModelError('aiw-config');
      throw error;
    }
  }
  if (seat.adapter === 'aiw' && !aiw) throw new SeatModelError('aiw-config');
  commit();
  if (deps.logHome) seatsLog(deps.logHome, { at: new Date(deps.now).toISOString(), seat: name, model, effort: chosen, aiw, by: deps.by });
  return { model, effort: chosen, aiw };
}

// Validate first; a batch can commit these database choices in its own transaction.
export function prepareSeatModel(name: string, model: string, tier: string, deps: SeatModelDeps) {
  const seat = Object.hasOwn(deps.seats, name) ? deps.seats[name] : undefined;
  if (!seat) throw new SeatModelError('seat');
  if (!pickable(seat)) throw new SeatModelError('seat-model');
  const option = seatModelOptions(seat, deps.catalog).find(item => item.id === model);
  // The configured model stays pickable when the list no longer has it.
  const efforts = option ? option.efforts : !seat.models && model === seat.model ? (seat.adapter === 'claude' ? CLAUDE_EFFORTS : [...EFFORTS]) : undefined;
  if (!efforts) throw new SeatModelError('model');
  const chosen = efforts.length ? effort(tier) : tier === '' ? '' : undefined;
  if (chosen === undefined || (chosen !== '' && !efforts.includes(chosen))) throw new SeatModelError('effort');
  return { seat, option, chosen, commit() {
    // A model the list no longer has keeps the name it has now.
    const label = option?.label ?? null;
    deps.store.setSeatModel(name, model, chosen || null, label, deps.now);
    seat.model = model;
    if (chosen) seat.effort = chosen; else delete seat.effort;
    if (label) followModel(seat, label);
  } };
}

export function agyModels(text: string): import('../agents/types.ts').ModelDef[] {
  return text.split(/\r?\n/).flatMap(line => {
    const [id, label] = line.split('\t');
    return id && /^[a-z\d][a-z\d.-]*$/i.test(id) && label?.trim() ? [{ id, label: label.trim() }] : [];
  });
}
