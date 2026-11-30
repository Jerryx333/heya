// The settings that follow the owner to each of the account's computers, each read and written the
// way this computer keeps it; computers/settings-sync.ts watches and sends them. What is not here stays on each
// computer: keys and sign-ins, system permissions, devices and connections, which tools are installed, paths and
// ports, window sizes and drafts, the privacy mask and hands-off (said 「这台电脑」, and need the guard), and the
// temporary dispatch, triage and Feishu pauses (docs/design/computers.md 设置跨电脑同步).
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Config } from '../config/index.ts';
import type { Store } from '../store/index.ts';
import type { Catalog, Pick, Use } from '../agents/types.ts';
import { efforts, loadCatalog, parsePickKey, pickKey, validPick } from '../agents/catalog.ts';
import { lanes, readTeam } from '../agents/team.ts';
import { writeActiveTeam } from '../agents/active-page.ts';
import { transportName } from '../agents/aiw-table.ts';
import { modeOf } from '../agents/mode.ts';
import { accountNames, type AccountRefs } from '../computers/account-refs.ts';
import { bindCatalog, type SyncItem, type SyncItems, type SyncWrite } from '../computers/settings-sync.ts';
import { changePolicy } from '../team/change.ts';
import { policy, validateRule } from '../team/policy.ts';
import { markTableStale } from '../computers/pause-sync.ts';
import { LANES, type Lane } from '../team/types.ts';
import { changeHabits, readHabitsState, validateHabits } from '../agent/habits.ts';
import { setEnabled, skillsDir } from '../skills/home.ts';
import { switchedOff } from '../agent/skills.ts';
import { setSmallModel } from './small-model.ts';
import { ProviderSync } from '../providers/sync.ts';
import { bumpSettings } from '../store/settings-rev.ts';
import { macDir, writeMacFile, THEMES, validAssistantName } from './mac-local.ts';

export type SyncEnv = { store: Store; home: string; config: () => Config };

// A pick as this computer knows it, or what it does not have (「codex/chatgpt」).
type Mapped = { pick: Pick } | { missing: string };
// `usable`: the check the team write makes of a pick for its use here (validPick): a model this computer's catalog
// does not list (gpt-6.2-sol on one, not the other) is one it does not have, not a reason to refuse the whole item.
function mapPick(as: SyncWrite, value: unknown, usable?: (p: Pick) => string | null): Mapped {
  const p = typeof value === 'string' ? parsePickKey(value) : value && typeof value === 'object' && !Array.isArray(value) ? parsePickKey(pickKey(value as Pick)) : null;
  if (!p) return { missing: '看不懂的人选' };
  const account = as.account(p.agent, p.account);
  if (account === undefined) return { missing: `${p.agent}/${p.account}` };
  const pick = { ...p, account } as Pick;
  return usable?.(pick) ? { missing: `${p.agent}/${account} 的 ${p.model}` } : { pick };
}
function picksRefs(cat: Catalog | undefined, picks: unknown[]): AccountRefs {
  const refs: AccountRefs = {};
  for (const value of picks) {
    const p = typeof value === 'string' ? parsePickKey(value) : value && typeof value === 'object' ? value as Pick : null;
    if (!p || typeof p.agent !== 'string' || typeof p.account !== 'string') continue;
    const names = accountNames(cat, p.agent, p.account);
    if (names.length > 1) refs[`${p.agent}/${p.account}`] = names.slice(1);
  }
  return refs;
}
function pickAccountLabels(cat: Catalog | undefined, values: unknown[]): Record<string, string> {
  const labels: Record<string, string> = {};
  for (const value of values) {
    const pick = typeof value === 'string' ? parsePickKey(value) : value as Pick | undefined;
    if (!pick || typeof pick.agent !== 'string' || typeof pick.account !== 'string') continue;
    const agent = cat?.[pick.agent], account = agent?.accounts[pick.account];
    if (agent && account) labels[`${pick.agent}/${pick.account}`] = `${agent.label} · ${account.label}`;
  }
  return labels;
}
const picksOf = (plan: unknown): unknown[] => {
  const p = plan as { primary?: { kind?: string; pick?: unknown }; backups?: unknown[]; main?: unknown };
  return [...(p?.main !== undefined ? [p.main] : []), ...(p?.primary?.kind === 'pick' ? [p.primary.pick] : []), ...(Array.isArray(p?.backups) ? p.backups : [])];
};
// Backups this computer does not have are left out; the rest keep their order.
function mapBackups(as: SyncWrite, values: unknown, left: string[], usable?: (p: Pick) => string | null): Pick[] {
  const out: Pick[] = [];
  for (const value of Array.isArray(values) ? values.slice(0, 50) : []) {
    const mapped = mapPick(as, value, usable);
    if ('pick' in mapped) out.push(mapped.pick); else left.push(mapped.missing);
  }
  return out;
}

function teamItems(env: SyncEnv, cat: () => Catalog | undefined): SyncItem[] {
  const choice = (key: string) => env.store.prepare('SELECT value FROM agent_choice WHERE key=?').get(key)?.value as string | undefined;
  const team = () => { const c = cat(); return c && choice('main') ? readTeam(env.store, c) : undefined; };
  const write = (body: Record<string, unknown>) => {
    const c = cat(); if (!c) throw new Error('没有名录');
    writeActiveTeam(env.store, env.config(), { rev: String(readTeam(env.store, c).rev), ...body });
    markTableStale(env.store.db);
  };
  const usable = (use: Use) => (p: Pick): string | null => { const c = cat(); return c ? validPick(c, p, use) : 'no-catalog'; };
  const main: SyncItem = {
    key: 'team:main',
    read: () => { const t = team(); return t && { main: pickKey(t.main), backups: t.mainBackups }; },
    refs: value => picksRefs(cat(), picksOf(value)),
    labels: value => pickAccountLabels(cat(), picksOf(value)),
    write: (value, as) => {
      const v = value as { main?: unknown; backups?: unknown }, mapped = mapPick(as, v?.main, usable('main'));
      if (!('pick' in mapped)) return [mapped.missing];
      const left: string[] = [];
      write({ main: mapped.pick, mainBackups: mapBackups(as, v.backups, left, usable('main')) });
      return left;
    },
  };
  const lane = (name: typeof lanes[number]): SyncItem => ({
    key: `team:lane:${name}`,
    read: () => team()?.hand[name],
    refs: value => picksRefs(cat(), picksOf(value)),
    labels: value => pickAccountLabels(cat(), picksOf(value)),
    write: (value, as) => {
      const v = value as { primary?: { kind?: unknown; pick?: unknown }; backups?: unknown };
      let primary: { kind: 'self' } | { kind: 'pick'; pick: Pick };
      if (v?.primary?.kind === 'self') primary = { kind: 'self' };
      else { const mapped = mapPick(as, v?.primary?.pick, usable(name)); if (!('pick' in mapped)) return [mapped.missing]; primary = { kind: 'pick', pick: mapped.pick }; }
      const left: string[] = [];
      write({ lanes: { [name]: { primary, backups: mapBackups(as, v.backups, left, usable(name)) } } });
      return left;
    },
  });
  const defaults: SyncItem = {
    key: 'team:defaults',
    read: () => {
      if (!cat()) return undefined;
      const rows = env.store.prepare("SELECT key, value FROM agent_choice WHERE key LIKE 'default:%' ORDER BY key").all() as { key: string; value: string }[];
      return Object.fromEntries(rows.map(row => [row.key.slice('default:'.length), row.value]));
    },
    refs: value => picksRefs(cat(), Object.keys(value as object).map(source => { const [agent, account] = source.split('/'); return { agent, account }; })),
    write: (value, as) => {
      if (!value || typeof value !== 'object' || Array.isArray(value)) return ['看不懂的默认模型'];
      const left: string[] = [], picks: Pick[] = [];
      for (const [source, chosen] of Object.entries(value as Record<string, unknown>).slice(0, 200)) {
        const slash = source.indexOf('/'), at = typeof chosen === 'string' ? chosen.lastIndexOf('@') : -1;
        if (slash <= 0 || typeof chosen !== 'string') continue;
        const effort = at > 0 && (efforts as readonly string[]).includes(chosen.slice(at + 1)) ? chosen.slice(at + 1) : undefined;
        let model: string; try { model = decodeURIComponent(effort ? chosen.slice(0, at) : chosen); } catch { continue; }
        const mapped = mapPick(as, { agent: source.slice(0, slash), account: source.slice(slash + 1), model, ...(effort ? { effort } : {}) });
        if (!('pick' in mapped)) { left.push(mapped.missing); continue; }
        const c = cat(); if (!c?.[mapped.pick.agent]?.accounts[mapped.pick.account]?.models.some(m => m.id === mapped.pick.model)) { left.push(`${source} 的 ${model}`); continue; }
        picks.push(mapped.pick);
      }
      // The dispatch table is rewritten on the daemon's timer (refreshTable), retried there if it fails: a failure
      // there is not taken for the setting not written. One at a time: one this computer refuses (validPick) does not hold back the others.
      for (const p of picks) { try { write({ defaults: [p] }); } catch (error) { left.push(`${p.agent}/${p.account}（${(error as Error).message.slice(0, 60)}）`); } }
      return left;
    },
  };
  const guards: SyncItem = {
    key: 'team:guards',
    read: () => ({ 'cross-vendor-review': policy(env.store).guards['cross-vendor-review'] === true }),
    write: value => {
      const enabled = (value as Record<string, unknown>)?.['cross-vendor-review'];
      if (typeof enabled !== 'boolean') return ['看不懂的守卫'];
      if (policy(env.store).guards['cross-vendor-review'] !== enabled) changePolicy(env.store, { guard: 'cross-vendor-review', enabled }, 'latest', Date.now());
    },
  };
  return [main, ...lanes.map(lane), defaults, guards];
}

// 「这类活交给谁」, one item a rule (by its lane and kind): one computer's rules never remove another's that it
// could not take. A rule names AIs by pick, or by the transport name of a pick (agent-<hash>, which differs where
// the account id does): sent as picks, written as this computer's. null: the rule was deleted.
type RuleValue = { kind: string; lane: Lane; origin: string; seats: string[]; position: number };
const ruleKey = (lane: string, kind: string) => `team:rule:${createHash('sha256').update(`${lane}\u0000${kind}`).digest('hex').slice(0, 16)}`;
function ruleItems(env: SyncEnv, cat: () => Catalog | undefined): { list: () => SyncItem[]; get: (key: string) => SyncItem | undefined } {
  const rules = () => policy(env.store).rules;
  const asPicks = (seats: string[]): string[] => {
    const c = cat();
    if (!c || seats.every(seat => parsePickKey(seat))) return seats;
    const names = new Map<string, string>();
    for (const [agent, def] of Object.entries(c)) for (const [account, entry] of Object.entries(def.accounts)) for (const m of entry.models)
      for (const effort of [undefined, ...efforts]) {
        const p = { agent, account, model: m.id, ...(effort ? { effort } : {}) } as Pick;
        for (const use of ['change', 'check', 'research'] as Use[]) names.set(transportName(p, modeOf(use)), pickKey(p));
      }
    return seats.map(seat => names.get(seat) ?? seat);
  };
  const item = (key: string): SyncItem => ({
    key,
    read: () => {
      if (!cat()) return undefined;
      const list = rules(), index = list.findIndex(rule => ruleKey(rule.lane, rule.kind) === key), rule = list[index];
      return rule ? { kind: rule.kind, lane: rule.lane, origin: rule.origin, seats: asPicks(rule.seats), position: index } satisfies RuleValue : null;
    },
    refs: value => picksRefs(cat(), Array.isArray((value as RuleValue | null)?.seats) ? (value as RuleValue).seats : []),
    write: (value, as) => {
      const mine = rules().find(rule => ruleKey(rule.lane, rule.kind) === key);
      if (value === null) {
        if (mine) { env.store.prepare('DELETE FROM team_rules WHERE id=?').run(mine.id); env.store.markSeatSwitched(Date.now()); markTableStale(env.store.db); }
        return;
      }
      const rule = value as Partial<RuleValue>;
      if (!rule || typeof rule.kind !== 'string' || !LANES.includes(rule.lane as Lane) || !Array.isArray(rule.seats) || ruleKey(rule.lane!, rule.kind) !== key) return ['看不懂的规则'];
      const left: string[] = [], seats: string[] = [];
      for (const seat of rule.seats.slice(0, 50)) {
        if (typeof seat !== 'string') continue;
        if (!parsePickKey(seat)) { seats.push(seat); continue; } // an old seat name, as it is
        const mapped = mapPick(as, seat);
        if ('pick' in mapped) seats.push(pickKey(mapped.pick)); else left.push(mapped.missing);
      }
      const next = { kind: rule.kind, lane: rule.lane as Lane, origin: ['migrated', 'task', 'typed', 'recommended'].includes(String(rule.origin)) ? rule.origin! : 'typed', seats: [...new Set(seats)] };
      // Naming only what this computer does not have: the rule is left as it is here (none, or this computer's own).
      if (!next.seats.length) return [`规则「${next.kind}」`, ...left];
      try { validateRule(next as Parameters<typeof validateRule>[0]); } catch { return [`规则「${next.kind}」`]; }
      const position = Number.isSafeInteger(rule.position) ? rule.position! : 0, now = Date.now();
      env.store.prepare(`INSERT INTO team_rules(kind,lane,seats,origin,updatedAt,position) VALUES(?,?,?,?,?,?)
        ON CONFLICT(kind,lane) DO UPDATE SET seats=excluded.seats, position=excluded.position, revision=revision+1, updatedAt=excluded.updatedAt
        WHERE team_rules.seats<>excluded.seats OR team_rules.position<>excluded.position`).run(next.kind, next.lane, JSON.stringify(next.seats), next.origin, now, position);
      env.store.markSeatSwitched(now);
      markTableStale(env.store.db);
      return left;
    },
  });
  // The rules here, and those this computer has had a version of (one deleted here reads null, and is sent so).
  const known = (): string[] => { try { return (env.store.db.prepare("SELECT key FROM setting_clock WHERE key LIKE 'team:rule:%'").all() as { key: string }[]).map(row => row.key); } catch { return []; } };
  return {
    list: () => [...new Set([...rules().map(rule => ruleKey(rule.lane, rule.kind)), ...known()])].map(item),
    get: key => /^team:rule:[0-9a-f]{16}$/.test(key) ? item(key) : undefined,
  };
}

// 小模型: auto, off, or a relay account by name (one written out by hand, app.suggest.model, stays here).
function smallModelItem(env: SyncEnv): SyncItem {
  const config = (): Record<string, any> | undefined => { try { return JSON.parse(readFileSync(join(env.home, 'config.json'), 'utf8')); } catch { return undefined; } };
  // A relay account's name is this computer's own (api, api-2… in the order added): it travels with the
  // provider's uid, the id provider sync keeps across computers (provider-sync.json), and its agent.
  const ledger = () => { try { return existsSync(join(env.home, 'provider-sync.json')) ? new ProviderSync(env.home) : undefined; } catch { return undefined; } };
  return {
    key: 'small-model',
    read: () => {
      const suggest = config()?.app?.suggest;
      if (suggest?.model !== undefined) return undefined;
      if (suggest?.off === true) return 'off';
      if (typeof suggest?.account !== 'string') return 'auto';
      const account = config()?.accounts?.[suggest.account], uid = typeof account?.provider === 'string' ? ledger()?.uid(account.provider) : undefined;
      return { account: suggest.account, ...(uid ? { uid, agent: account.agent } : {}) };
    },
    write: value => {
      const here = config();
      if (here?.app?.suggest?.model !== undefined) return ['这台的小模型是配置里写好的'];
      const v = value as { account?: unknown; uid?: unknown; agent?: unknown } | null;
      let word = value === 'auto' || value === 'off' ? value : typeof v?.account === 'string' && v.account.trim() ? v.account.trim() : undefined;
      if (word === undefined) return ['看不懂的小模型'];
      if (typeof v?.uid === 'string') {
        // The same provider here, by its uid: the account of that provider for the same agent, whatever it is named.
        const id = ledger()?.id(v.uid);
        const found = id === undefined ? [] : Object.entries(here?.accounts ?? {}).filter(([, a]: [string, any]) => a?.kind === 'api' && a.provider === id && a.agent === v.agent);
        if (found.length === 1) word = found[0]![0];
      }
      try { setSmallModel(env.home, word); } catch { return [`小模型账号 ${word}`]; }
      bumpSettings(env.store.db, Date.now(), { restart: true }); // this connection: the inbox's transaction is open on it
    },
  };
}

function habitsItem(env: SyncEnv): SyncItem {
  return {
    key: 'habits',
    read: () => { const state = readHabitsState(env.home); return state.invalid ? undefined : state.text; },
    write: value => {
      if (typeof value !== 'string') return ['看不懂的习惯'];
      validateHabits(value);
      changeHabits(env.home, () => value);
    },
  };
}

// 技能开关, one item a skill: by name, as the skills list keeps them; one not installed here is left.
function skillItem(env: SyncEnv, name: string): SyncItem {
  const skills = skillsDir(env.home);
  return {
    key: `skill:${name}`,
    read: () => switchedOff(skills).has(name),
    write: value => {
      if (typeof value !== 'boolean') return ['看不懂的技能开关'];
      if (switchedOff(skills).has(name) === value) return;
      try {
        setEnabled({ home: env.home, managed: true, now: Date.now, fetch: () => Promise.reject(new Error('offline')) }, name, !value);
      } catch { return [`技能 ${name}`]; }
      bumpSettings(env.store.db, Date.now());
    },
  };
}
const SKILL = /^[a-z0-9][a-z0-9._-]{0,63}$/;
function skillNames(env: SyncEnv): string[] {
  const skills = skillsDir(env.home);
  let names: string[] = [];
  try { names = readdirSync(skills).map(name => name.toLowerCase()).filter(name => SKILL.test(name)); } catch { /* none yet */ }
  return [...new Set([...names, ...switchedOff(skills)])].filter(name => SKILL.test(name)).sort();
}

// The Mac's own preferences (~/.config/heya, written by Heya itself or `heya app`): a file's text, or null for none.
function macItems(): SyncItem[] {
  const text = (name: string): string | null => { try { return readFileSync(join(macDir(), name), 'utf8').trim(); } catch { return null; } };
  const file = (key: string, name: string, valid: (value: string) => boolean): SyncItem => ({
    key: `mac:${key}`,
    read: () => text(name),
    write: value => {
      if (value !== null && (typeof value !== 'string' || !valid(value))) return [`看不懂的${key}`];
      if (text(name) !== value) writeMacFile(name, value as string | null);
    },
  });
  const shortcuts = (value: string) => {
    if (value.length > 16_384) return false;
    try { const parsed = JSON.parse(value); return !!parsed && typeof parsed === 'object' && !Array.isArray(parsed); } catch { return false; }
  };
  const terminal: SyncItem = {
    key: 'mac:task-terminal',
    read: () => { try { return JSON.parse(text('task-page.json') || '{}')?.showTerminal === true; } catch { return false; } },
    write: value => {
      if (typeof value !== 'boolean') return ['看不懂的任务页设置'];
      // The file keeps the task page's other choices too: those stay this Mac's.
      let prefs: Record<string, unknown> = {};
      try { const parsed = JSON.parse(text('task-page.json') || '{}'); if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) prefs = parsed; } catch { /* as Heya reads it */ }
      if ((prefs.showTerminal === true) === value) return;
      if (value) prefs.showTerminal = true; else delete prefs.showTerminal;
      writeMacFile('task-page.json', Object.keys(prefs).length ? JSON.stringify(prefs) : null);
    },
  };
  return [
    file('theme', 'theme', value => Object.hasOwn(THEMES, value)),
    file('appearance', 'appearance', value => value === 'light' || value === 'dark'),
    file('language', 'language', value => value === 'zh-Hans' || value === 'en'),
    file('assistant-name', 'assistant-name', value => !!value.trim() && validAssistantName(value)),
    file('crash-reports', 'crash-reports', value => value === 'on' || value === 'off'),
    file('shortcuts', 'shortcuts.json', shortcuts),
    terminal,
  ];
}

export function syncItems(env: SyncEnv): SyncItems {
  const cat = (): Catalog | undefined => { try { return loadCatalog(env.config()) ?? undefined; } catch { return undefined; } };
  const fixed = () => [...teamItems(env, cat), smallModelItem(env), habitsItem(env), ...macItems()];
  const rules = ruleItems(env, cat);
  const items: SyncItems = {
    list: () => [...fixed(), ...rules.list(), ...skillNames(env).map(name => skillItem(env, name))],
    get: key => key.startsWith('skill:') ? (SKILL.test(key.slice(6)) ? skillItem(env, key.slice(6)) : undefined)
      : key.startsWith('team:rule:') ? rules.get(key) : fixed().find(item => item.key === key),
  };
  return bindCatalog(items, cat);
}
