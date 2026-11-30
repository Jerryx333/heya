import { resolveAccountPick } from './account-identity.ts';
import { sourceModels } from '../free/catalog.ts';
import { bumpSettings } from '../store/settings-rev.ts';
import { settingSkips } from '../computers/settings-sync.ts';
import { isDeepStrictEqual } from 'node:util';
import type { Config } from '../config/index.ts';
import type { Store } from '../store/index.ts';
import { efforts, loadCatalog, object, parsePickKey, pickKey, validPick } from './catalog.ts';
import { agentsPage, displayCatalog, modelPickLabel } from './page.ts';
import { isWorkBuddyProvider } from '../free/workbuddy.ts';
import { knownModelNames } from './pick-label.ts';
import { lanes, mainChosen, markMainChosen, readTeam } from './team.ts';
import { policy, setPause } from '../team/policy.ts';
import { say } from '../l10n/index.ts';
import { currentCheckSuggestion } from './check-suggestion.ts';
import { pickMaker } from './maker.ts';
import type { Catalog, Pick } from './types.ts';

export class TeamWriteError extends Error {
  readonly status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

export function activePage(store: Store, config: Config) {
  const cat = loadCatalog(config); if (!cat) throw new Error('Agent catalog missing');
  const display = displayCatalog(cat), source = sourceModels();
  const page = agentsPage(store, display, [], undefined, config.accounts);
  for (const row of page.agents) for (const account of row.accounts) {
    if (account.toolKind === 'app' && row.id === 'doubao') account.textResearch = account.models.some(m =>
      validPick(cat, { agent: row.id, account: account.id, model: m.id, effort: m.defaultEffort } as Pick, 'research') === null);
    if (account.toolAccount) account.readOnlyOk = account.models.some(m =>
      validPick(cat, { agent: row.id, account: account.id, model: m.id, effort: m.defaultEffort } as Pick, 'check') === null);
  }
  // The menus keep the source's note (「· 倍率待同步」, 「· 1 倍」); a chosen pick reads 「Agent · 供应商 · 模型」, and a model
  // listed by its raw id (「xhz/sn-sensenova-6-8-flash」) by the name of the model it stands for.
  const name = (label: string) => label.split(' · ')[0]!, known = knownModelNames(cat);
  for (const row of page.agents) for (const account of row.accounts) {
    const def = cat[row.id]?.accounts[account.id]; if (def?.modelSource !== 'xhz' && !isWorkBuddyProvider(def?.run?.provider)) continue;
    for (const m of def.models) {
      const bare = m.id.split('/').at(-1)!, same = name(m.label) === m.id && (def.models.find(o => o.id === bare) ?? source.find(o => o.id === bare));
      page.labels[pickKey({ agent: row.id, account: account.id, model: m.id } as Pick)] = modelPickLabel(row.label, account.label, name(same ? same.label : m.label), def.models.map(o => name(o.label)), known);
    }
  }
  // 做完把关 entries of the same maker as who does 改东西 (: the dispatch compares a reviewer with the maker
  // that wrote, so the page compares with 改东西's first choice, main when main does it itself): kept, and with
  // 「换一家公司检查」 on they are skipped when their turn comes; the App says so on their rows while the switch is on.
  // Unknown makers are not listed.
  const change = page.team.hand.change, writer = change.primary.kind === 'pick' ? change.primary.pick : page.team.main;
  const writerMaker = pickMaker(cat, writer), check = page.team.hand.check;
  const checkSameMaker = writerMaker ? [...(check.primary.kind === 'pick' ? [check.primary.pick] : []), ...check.backups]
    .filter(p => pickMaker(cat, p) === writerMaker).map(p => pickKey(p)) : [];
  // 需求屏 8: nobody chose main and the default (subscriptions, then local, then metered) landed on an account
  // billed by use; the App says so, 「主 Agent 会用按量付费」.
  const mainAutoMetered = !mainChosen(store) && cat[page.team.main.agent]?.accounts[page.team.main.account]?.cost === 'metered';
  // What another computer's division named and this one does not have: left as it was here.
  const syncSkipped = [...new Set(settingSkips(store.db).filter(row => row.key.startsWith('team:') || row.key === 'small-model').flatMap(row => row.what.split('、')))];
  const suggestion = currentCheckSuggestion(store, config, cat, page.team);
  const checkSuggestion = suggestion
    ? { pick: suggestion.pick, label: page.labels[pickKey({ ...suggestion.pick, effort: undefined })] ?? suggestion.pick.model, reason: say().teamCheckSuggestionReason }
    : undefined;
  return { ...page, ...(checkSuggestion ? { checkSuggestion } : {}), checkSameMaker, mainAutoMetered, syncSkipped, rev: String(page.rev), team: { ...page.team, rev: String(page.team.rev) } };
}
export function writeActiveTeam(store: Store, config: Config, body: Record<string, unknown>) {
  const fail = (message: string, status = 422): never => { throw new TeamWriteError(status, message); };
  if (typeof body.rev !== 'string' || !/^\d+$/.test(body.rev) || Object.keys(body).some(k => !['rev', 'main', 'mainBackups', 'lanes', 'defaults', 'pauses'].includes(k))) fail('invalid', 400);
  const cat = loadCatalog(config); if (!cat) return fail('catalog-missing');
  const parse = (value: unknown): Pick => {
    if (!object(value) || typeof value.agent !== 'string' || typeof value.account !== 'string' || typeof value.model !== 'string'
      || value.effort !== undefined && typeof value.effort !== 'string' || Object.keys(value).some(k => !['agent', 'account', 'model', 'effort'].includes(k))) return fail('invalid', 400);
    const p = parsePickKey(pickKey(value as Pick)); if (!p) return fail('invalid', 400); return resolveAccountPick(cat, p);
  };
  const accountOf = (agent: string, account: string) => (Object.hasOwn(cat, agent) ? cat[agent] : undefined)?.accounts[account];
  // A pause target names something the catalog still has: the tool, one of its accounts, or a model pick
  // (with or without its tier). The same keys the page reads back from the pauses table.
  const pauseTarget = (value: unknown): string => {
    if (typeof value !== 'string') return fail('invalid', 400);
    if (value.startsWith('agent:')) {
      if (!Object.hasOwn(cat, value.slice(6))) fail('invalid', 400);
      return value;
    }
    if (value.startsWith('account:')) {
      const source = value.slice(8), slash = source.indexOf('/');
      if (slash <= 0) return fail('invalid', 400);
      const p = resolveAccountPick(cat, { agent: source.slice(0, slash), account: source.slice(slash + 1), model: '@default' } as Pick);
      if (!accountOf(p.agent, p.account)) fail('invalid', 400);
      return `account:${p.agent}/${p.account}`;
    }
    if (value.startsWith('model:')) {
      const parsed = parsePickKey(value.slice(6)); if (!parsed) return fail('invalid', 400);
      const p = resolveAccountPick(cat, parsed);
      const model = accountOf(p.agent, p.account)?.models.find(m => m.id === p.model);
      if (!model || p.effort !== undefined && (!efforts.includes(p.effort) || model.efforts && !model.efforts.includes(p.effort))) fail('invalid', 400);
      return `model:${pickKey(p)}`;
    }
    return fail('invalid', 400);
  };
  const parsePauses = (value: unknown): { target: string; paused: boolean }[] => {
    if (value === undefined) return [];
    if (!Array.isArray(value) || value.length > 500) return fail('invalid', 400);
    return value.map(item => {
      if (!object(item) || Object.keys(item).some(k => !['target', 'paused'].includes(k)) || typeof item.paused !== 'boolean') fail('invalid', 400);
      return { target: pauseTarget(item.target), paused: item.paused };
    });
  };
  return store.transaction(() => {
    const team = readTeam(store, cat), oldMain = pickKey(team.main); if (String(team.rev) !== body.rev) fail('Conflict', 409);
    const pauseWrites = parsePauses(body.pauses), now = Date.now();
    const applyWrites = () => {
      for (const item of pauseWrites) setPause(store, item.target, item.paused, now);
    };
    const before = structuredClone(team);
    if (body.main !== undefined) team.main = parse(body.main);
    // Main's backups ( ④c1): picks only, in order; who leads is not a choice here.
    if (body.mainBackups !== undefined) {
      if (!Array.isArray(body.mainBackups) || body.mainBackups.length > 50) fail('invalid', 400);
      team.mainBackups = (body.mainBackups as unknown[]).map(parse);
    }
    if (body.lanes !== undefined) {
      if (!object(body.lanes) || Object.keys(body.lanes).some(k => !lanes.includes(k as typeof lanes[number]))) fail('invalid', 400);
      for (const lane of lanes) {
        const value = (body.lanes as Record<string, unknown>)[lane]; if (value === undefined) continue;
        if (!object(value) || Object.keys(value).some(k => !['primary', 'backups'].includes(k))) fail('invalid', 400);
        const patch = value as Record<string, unknown>;
        if (patch.primary !== undefined) {
          const primary = patch.primary;
          if (!object(primary) || !['self', 'pick'].includes(String(primary.kind))
            || Object.keys(primary).some(k => !(primary.kind === 'self' ? ['kind'] : ['kind', 'pick']).includes(k))) fail('invalid', 400);
          const assignment = primary as Record<string, unknown>;
          team.hand[lane].primary = assignment.kind === 'self' ? { kind: 'self' } : { kind: 'pick', pick: parse(assignment.pick) };
        }
        if (patch.backups !== undefined) {
          if (!Array.isArray(patch.backups) || patch.backups.length > 50) fail('invalid', 400);
          team.hand[lane].backups = (patch.backups as unknown[]).map(parse);
        }
      }
    }
    const sameDefaults = body.defaults === undefined || Array.isArray(body.defaults) && body.defaults.every(value => {
      const p = parse(value), wanted = `${encodeURIComponent(p.model)}${p.effort ? `@${p.effort}` : ''}`;
      return store.prepare('SELECT value FROM agent_choice WHERE key=?').get(`default:${p.agent}/${p.account}`)?.value === wanted;
    });
    // A write naming main is the owner choosing it, even the one it already was (需求屏 8): no longer said 按量.
    if (body.main !== undefined) markMainChosen(store);
    if (isDeepStrictEqual(before, team) && sameDefaults) {
      applyWrites();
      return activePage(store, config);
    }
    const mainChanged = pickKey(team.main) !== oldMain;
    const maker = (p: Pick) => pickMaker(cat, p);
    const modelLabel = (p: Pick) => cat[p.agent]?.accounts[p.account]?.models.find(m => m.id === p.model)?.label ?? p.model;
    const refused = (lane: 'main' | typeof lanes[number], p: Pick, reason: string, backup = false) => say().teamPickRefused(lane, modelLabel(p), reason, backup);
    const validate = (p: Pick, use: 'main' | typeof lanes[number], backup = false) => { const reason = validPick(cat, p, use); if (reason) fail(refused(use, p, reason, backup)); };
    // With main unchanged, Main and every entry already in a lane (its primary and backups before this write) are
    // old: moving, reordering, keeping or dropping them is not a new choice, so it saves even when the catalog no
    // longer accepts them (their resume-time check is in mode.ts). New entries are fully checked. A new main does not
    // re-check the old entries either: only the pick the owner just chose can refuse a save. A paused or retired entry is skipped
    // when its turn comes, and a reviewer of the writer's maker is skipped per task (task-pick.ts).
    if (mainChanged) validate(team.main, 'main');
    const guards = policy(store).guards;
    const paused = new Set(store.prepare('SELECT target FROM pauses').all().map(row => String(row.target)));
    const admitted = (p: Pick, lane: 'main' | typeof lanes[number], backup = false) => {
      if ([`agent:${p.agent}`, `account:${p.agent}/${p.account}`, `model:${pickKey(p)}`, `model:${pickKey({ ...p, effort: undefined })}`].some(k => paused.has(k))) fail(refused(lane, p, 'paused', backup));
      // Privacy is enforced for the actual task at admission; a general fallback can serve public work.
    };
    if (mainChanged) admitted(team.main, 'main');
    // Main's backups: never main itself nor twice. An entry already there is kept as it is (as in a lane); new ones
    // are fully checked.
    if (mainChanged || !isDeepStrictEqual(team.mainBackups, before.mainBackups)) {
      const seen = new Set([pickKey(team.main)]), kept = new Set(before.mainBackups.map(p => pickKey(p)));
      for (const p of team.mainBackups) {
        if (seen.has(pickKey(p))) fail(refused('main', p, pickKey(p) === pickKey(team.main) ? 'same-as-main' : 'duplicate'));
        seen.add(pickKey(p));
        if (kept.has(pickKey(p))) continue;
        validate(p, 'main', true);
        admitted(p, 'main', true);
      }
    }
    for (const lane of lanes) {
      const plan = team.hand[lane];
      if (!plan.primary || !['self', 'pick'].includes(plan.primary.kind) || !Array.isArray(plan.backups)) fail('invalid', 400);
      const old = before.hand[lane];
      const kept = new Set([...(old.primary.kind === 'pick' ? [pickKey(old.primary.pick)] : []), ...old.backups.map(p => pickKey(p))]);
      const picks = [plan.primary.kind === 'self' ? team.main : parse(plan.primary.pick), ...plan.backups.map(parse)];
      for (const [index, p] of picks.entries()) {
        if (plan.primary.kind === 'self' && index === 0) continue;
        if (kept.has(pickKey(p))) continue;
        validate(p, lane, index > 0);
        admitted(p, lane, index > 0);
        if (lane === 'check' && guards['cross-vendor-review']) {
          const m = maker(p), mainMaker = maker(team.main);
          if (!m || !mainMaker) fail(say().teamUnknownMaker(modelLabel(p)));
          if (m && m === mainMaker) fail(say().teamSameMaker(modelLabel(p), m));
        }
      }
    }
    team.rev++;
    const put = store.prepare('INSERT INTO agent_choice(key,value,rev) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,rev=excluded.rev');
    put.run('main', pickKey(team.main), team.rev); put.run('rev', String(team.rev), team.rev);
    put.run('main:backups', JSON.stringify(team.mainBackups), team.rev);
    for (const lane of lanes) put.run(`lane:${lane}`, JSON.stringify(team.hand[lane]), team.rev);
    if (body.defaults !== undefined) {
      if (!Array.isArray(body.defaults)) fail('invalid', 400);
      for (const value of body.defaults as unknown[]) {
        const p = parse(value); validate(p, cat[p.agent]?.runner === 'native-api' ? 'main' : 'change');
        put.run(`default:${p.agent}/${p.account}`, `${encodeURIComponent(p.model)}${p.effort ? `@${p.effort}` : ''}`, team.rev);
      }
    }
    applyWrites();
    store.markSeatSwitched();
    if (body.main !== undefined && pickKey(team.main) !== oldMain) {
      const session = store.currentAgentSession('main');
      if (session?.pendingAction === 'fallback') fail('main-fallback-busy');
      if (session) store.setAgentSessionOptions(session.id, { pendingSeat: pickKey(team.main), pendingAction: 'new' });
      bumpSettings(store.db, Date.now(), { restart: true });
    }
    return activePage(store, config);
  });
}
