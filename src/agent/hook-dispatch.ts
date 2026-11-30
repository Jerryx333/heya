import { resolveAccountPick } from '../agents/account-identity.ts';
import { connectorForTemplate, connectors } from '../agents/connectors.ts';
import { dispatchNeedsReview, pickIntent } from '../store/task-pick-intents.ts';
import { aliasModeRefusal } from '../agents/alias-mode.ts';
import { handsoffActive } from './handsoff.ts';
import { lockedSeats, type TaskLock } from './task-lock.ts';
import { resolve } from 'node:path';
import { taskOrders } from '../store/task-orders.ts';
import { executionHistory } from '../store/task-order-runs.ts';
import { resolveName } from '../agents/aliases.ts';
import { loadCatalog, parsePickKey, pickKey, readOnlyConnectorRow, validPick } from '../agents/catalog.ts';
import { transportName } from '../agents/aiw-table.ts';
import { policy } from '../team/policy.ts';
import { seatMaker } from '../agents/maker.ts';
import type { AgentHookServerDeps } from './hook-server.ts';
import type { AgentSession, AgentTask } from '../store/index.ts';
import { taskOwnerDispatch } from '../store/task-owner-dispatch.ts';
import { activeCatalogConfig, aiwConfigPath, defaultLead, seatAdmission } from '../team/context.ts';
import { allowSeats, isTaskLogical } from './tasks.ts';
import { AIW_ROLES, aiwCalls } from './guard.ts';
import { classifyAiw } from './aiw-command.ts';
import { readAiwTable, type AiwTable } from './aiw-config.ts';
import { scanDispatch, dispatchPrivacyPaths, type DispatchScan, type FlowRead, type DispatchPrivacy } from './dispatch-scan.ts';
import type { SeatTable } from '../config/index.ts';
import { redact } from '../security/redact.ts';
import { callName } from './personal.ts';
import { aiwSourceRefusal } from './aiw-source.ts';
import { privacyEnabled } from '../security/outbound.ts';
import { localOnly } from '../security/task-privacy.ts';
import { currentRoster, privacyOptions } from '../team/context.ts';
import { freeSourceConsent } from '../security/privacy-state.ts';

export type DispatchAdmission = { chains: Map<string, string[]>; readonlySeats: Set<string>; reviewCalls: Set<string>; models: Map<string, string[]>; digest: string };
const shown = (name: string) => redact(name).replace(/[\p{Cc}]/gu, '').slice(0, 100);
export function dispatchLockSeats(deps: AgentHookServerDeps, taskId: number, lock: TaskLock): string[] {
  const disabled = deps.disabledSeats?.() ?? new Set<string>();
  if (!handsoffActive(deps.store, taskId)) return lockedSeats(deps.store, taskId, lock, deps.seats, disabled);
  try {
    const path = deps.aiwConfig ?? aiwConfigPath(deps.store);
    if (!path) return [];
    const table = readAiwTable(path, deps.aiwPublicConfig, deps.aiwBin);
    return Object.keys(table.seats).filter(name => !table.seats[name]!.disabled && !table.seats[name]!.disabled_by_user
      && seatAdmission(deps.store, deps.seats, disabled, name, lock, true, table.seats).ok);
  } catch { return []; }
}
export function admitDispatch(deps: AgentHookServerDeps, session: AgentSession, command: string, named: string[],
  flow: FlowRead | undefined, task: AgentTask | undefined, lock: unknown, locked?: string[], cwd = session.cwd): DispatchAdmission | { reason: string; result?: string; repair?: { scope: string; maxRetries: number } } {
  const { store } = deps, disabled = deps.disabledSeats?.() ?? new Set<string>();
  const owner = !lock && task !== undefined && taskOwnerDispatch(store, task.id);
  const perWork = task !== undefined && handsoffActive(store, task.id);
  const allowed = locked ?? (!isTaskLogical(session.logical) || task?.allow === null || owner
    ? Object.values(store.seatRoles(deps.seatRoles)).flat()
    : Object.values(task?.allow ? JSON.parse(task.allow) as Record<string, string | null> : {}).flatMap(allowSeats));
  const names = allowed.filter((name): name is string => typeof name === 'string' && !disabled.has(name));
  const chains = new Map<string, string[]>(), reviewCalls = new Set<string>();
  let table: AiwTable | undefined;
  const config = () => {
    if (deps.remoteSession?.(session.logical)) throw new Error('不能确认另一台电脑的默认备用，请带 --no-fallback 或完整显式链');
    const path = deps.aiwConfig ?? aiwConfigPath(store);
    if (!path) throw new Error('没有配置有效派单表，无法检查备用；请带 --no-fallback');
    return table ??= readAiwTable(path, deps.aiwPublicConfig, deps.aiwBin);
  };
  const roles = store.seatRoles(deps.seatRoles);
  const identity = (name: string): string => {
    const row = table?.seats[name];
    if (typeof row?.agent_pick === 'string') return row.agent_pick;
    const resolved = resolveName(store, name, 'change');
    return resolved ? pickKey(resolved.pick) : name;
  };
  const includes = (list: string[], name: string) => list.some(item => identity(item) === identity(name));
  const sourceGrants = locked ? { write: locked } : !isTaskLogical(session.logical) || task?.allow === null || owner
    ? roles : task?.allow ? JSON.parse(task.allow) as Record<string, string | null> : {};
  const grants = Object.entries(sourceGrants).flatMap(([role, value]) => (Array.isArray(value) ? value : allowSeats(value))
    .map(name => ({ name, mode: role === 'write' ? 0 : role === 'review' ? 1 : 2 })));
  const rowMode = (name: string) => table?.seats[name]?.force_mode === 'text' || table?.seats[name]?.require_no_tools === true ? 2
    : table?.seats[name]?.ro_only === true || table?.seats[name]?.force_mode === 'ro' ? 1 : 0;
  const crossVendor = policy(store).guards['cross-vendor-review'];
  const lead = task?.seat ?? session.seat ?? defaultLead(store);
  const catalogConfig = activeCatalogConfig(store);
  const cat = catalogConfig?.agents ?? {};
  let capabilities: ReturnType<typeof loadCatalog>;
  const hasConnector = Object.values(cat).some(def => Object.values(def.accounts ?? {}).some(a =>
    connectors.some(c => (a.run?.template ?? def.template) === c.template)));
  const checkMode = (primary: string, chain: string[], flags: Set<string>, orderPath?: string, dir?: string, argv?: readonly string[]): string | undefined => {
    const requested = flags.has('--text') ? 'text' : flags.has('--ro') ? 'ro' : 'rw';
    const alias = chain.find(name => aliasModeRefusal(store, name, requested));
    if (alias) return `${shown(alias)} 是只读旧名，这条没有执行；请加 --ro 或 --text。若该旧名仅允许纯文字，请用 --text。`;
    const inherited = Math.max(flags.has('--text') ? 2 : flags.has('--ro') ? 1 : 0, rowMode(primary));
    const order = perWork && task && orderPath ? taskOrders(store.db, task.id).find(o => o.path === resolve(session.cwd, orderPath)) : undefined;
    const intent = order && dir && argv && table ? pickIntent(store.db, order, resolve(cwd, dir), primary, table.digest, argv) : undefined;
    const writer = order ? executionHistory(store.db, order).last : undefined;
    for (const name of chain) {
      // A role name or an unreadable target is no seat: the clearer refusal below names what to write instead.
      if (name === '?' || AIW_ROLES.has(name)) continue;
      if (!owner && !perWork && !grants.some(grant => identity(grant.name) === identity(name)
        && Math.max(inherited, rowMode(name)) >= Math.max(grant.mode, rowMode(grant.name)))) {
        const context = name !== primary ? `（${shown(primary)} 的备用；仅用点名座位应在派单前明确 --no-fallback，本次拒绝不授权改参数重试）` : '';
        return `这条命令的权限超过这项分工允许的范围，这一单没有派出：${shown(name)}${context} 不在允许的范围（能用的是：${names.join('、') || '无'}）`;
      }
      const parsed = parsePickKey(identity(name));
      const pick = parsed && resolveAccountPick(cat, parsed);
      const def = pick && cat[pick.agent];
      const connector = pick && def && connectorForTemplate(def.accounts[pick.account]?.run?.template ?? def.template, pick.agent);
      const reviewing = includes(roles.review, primary) || includes(roles.review, name);
      const textApp = connector?.app?.workspace === false;
      if (pick && connector && (Math.max(inherited, rowMode(name)) >= 1 || textApp && reviewing)) {
        try { capabilities ??= loadCatalog(catalogConfig!); } catch { /* Cannot establish read-only capability. */ }
        if (!capabilities || (textApp && !reviewing ? requested === 'ro' || validPick(capabilities, pick, 'research') : validPick(capabilities, pick, 'check'))
          || connector.modelInArgv && !readOnlyConnectorRow(connector, table?.seats[name], pick.model)) return connector.readOnlyNote;
      }
      // Read-only by flag (--ro, or --text which implies it) or by the seat's own row.
      const readOnly = Math.max(inherited, rowMode(name)) >= 1;
      const roleReview = includes(roles.review, primary) || includes(roles.review, name);
      const review = dispatchNeedsReview(intent, readOnly && roleReview);
      const assignedReview = grants.some(grant => grant.mode === 1 && identity(grant.name) === identity(name));
      if (argv && dispatchNeedsReview(intent, readOnly && (roleReview || assignedReview))) reviewCalls.add(JSON.stringify(argv));
      if (crossVendor && review) {
        const model = table?.seats[name]?.model ?? deps.seats?.[name]?.model;
        const maker = seatMaker(cat, store, name, typeof model === 'string' ? model : undefined, 'check', table?.seats[name]?.agent_pick);
        const expected = perWork && order ? writer?.maker : seatMaker(cat, store, lead,
          task?.model ?? session.model ?? (lead ? deps.seats?.[lead]?.model : undefined), 'main', lead ? table?.seats[lead]?.agent_pick : undefined);
        if (!maker || !expected || maker === expected) return `把关要换一家，${shown(name)} 和${perWork && order ? '工作单执行' : '主导'}同一家或厂商不明；这条没有执行`;
      }
    }
  };
  const add = (primary: string, chain: string[]) => chains.set(primary, [...new Set([...(chains.get(primary) ?? []), ...chain])]);
  try {
    // A hand-off task must name a row of the effective table. Everything else reads it only
    // when it can: aliases and row modes use it, a fallback chain needs it, while
    // `--no-fallback` keeps its old check and does not fail on a broken fallback configuration.
    if (perWork) {
      const path = deps.aiwConfig ?? aiwConfigPath(store);
      if (!path) return { reason: 'Agent 运行配置缺失，这一单没有派出' };
      table = readAiwTable(path, deps.aiwPublicConfig, deps.aiwBin);
    } else {
      const path = deps.aiwConfig ?? aiwConfigPath(store);
      if (path) { try { table = readAiwTable(path, deps.aiwPublicConfig, deps.aiwBin); } catch { table = undefined; } }
    }
    // A private primary does not exempt changes to the dispatch configuration source.
    const source = aiwSourceRefusal(command, deps.aiwBin);
    if (source) return { reason: source };
    for (const { argv } of aiwCalls(command)?.calls ?? []) {
      const parsed = classifyAiw(argv);
      if (parsed?.kind === 'invalid') return { reason: parsed.reason };
      if (parsed?.kind !== 'dispatch') return { reason: '不能确认派单接收者；这条没有执行' };
      const { seat, flags, chain: explicit } = parsed;
      if (explicit && explicit[0] !== seat) return { reason: '显式备用链首项必须与点名座位一致；这条没有执行' };
      const fallback = !flags.has('--no-fallback');
      const backups = fallback ? explicit?.slice(1) ?? config().fallback[seat] ?? [] : [];
      // Forwarding preserves this chain; the receiving machine may have different capabilities.
      if ((crossVendor || hasConnector) && !table) config();
      const chain = [seat, ...backups];
      const transport = transportRepair(store, table, chain, flags);
      if (transport) return transport;
      const reason = checkMode(seat, chain, flags, parsed.positional[3], parsed.positional[1], argv);
      if (reason) return reason.includes('是只读旧名')
        ? { reason, result: 'dispatch-shape', repair: { scope: 'readonly-mode-flag-only', maxRetries: 1 } } : { reason };
      add(seat, chain);
    }
    if (flow && 'seats' in flow) for (const invocation of flow.invocations ?? flow.seats.map(seat => ({ seat, text: false, fallback: flow.fallbackSeats?.includes(seat) ?? false }))) {
      const { seat: name, text, fallback } = invocation;
      if ((crossVendor || hasConnector) && !table) config();
      const chain = [name, ...fallback ? config().fallback[name] ?? [] : []], flags = new Set(text ? ['--ro', '--text'] : ['--ro']);
      const transport = transportRepair(store, table, chain, flags, true);
      if (transport) return transport;
      const reason = checkMode(name, chain, flags);
      if (reason) return reason.includes('是只读旧名')
        ? { reason, result: 'dispatch-shape', repair: { scope: 'readonly-mode-flag-only', maxRetries: 1 } } : { reason };
      add(name, chain);
    }
    for (const name of named) if (!chains.has(name)) add(name, [name]);
    // Masking and secret refusal belong to the later scan (hook-server.ts scanAdmittedDispatch); admission
    // reads the switch only for localOnly and the free-source consent below.
    const mask = privacyEnabled(store);
    const local = mask && dispatchPrivacyPaths(command, cwd, flow).some(path => localOnly(path, privacyOptions(store).localOnly));
    for (const name of new Set([...chains.values()].flat())) {
      const source = [...chains].find(([primary, chain]) => primary !== name && chain.includes(name));
      const context = source ? `（${shown(source[0])} 的备用；仅用点名座位应在派单前明确 --no-fallback，本次拒绝不授权改参数重试）` : '';
      if (name === '?') return { reason: '派单要直接写出座位名，heya 判断不了这条命令派给谁' };
      if (AIW_ROLES.has(name)) return { reason: flow ? `流程文件里要点名座位，不写 ${name} 这类角色。能用的：${names.join('、') || '无'}` : `heya 里派单要点名座位，用 \`aiw <座位> …\`。能用的：${names.join('、') || '无'}` };
      if (table?.seats[name]?.disabled || table?.seats[name]?.disabled_by_user) return { reason: `${shown(name)}${context} 已被停用；这条没有执行` };
      if (perWork && !table?.seats[name]) return { reason: `${shown(name)} 未登记在有效派单表；这条没有执行` };
      const result = seatAdmission(store, deps.seats, disabled, name, lock, true, table?.seats);
      if (!result.ok) return { reason: `${shown(name)}${context}${result.code === 'paused' ? ` 已被${callName()}停用` : `：${result.reason}`}；这条没有执行` };
      if (mask) {
        const roster = currentRoster(store, deps.seats), model = roster.models.find(m => m.seat === name), source = roster.sources.find(s => s.id === model?.source);
        if (local && !model?.local) return { reason: '这个项目或附件不许外发，请改用本地模型' };
        if (source?.hostedFree && !freeSourceConsent(store, source.id, deps.destination(session.logical), deps.now())) return { reason: '请先在 Heya 的免费来源说明卡上同意内容经过第三方，这条尚未执行' };
      }
      if (!owner && !perWork && !includes(names, name)) return { reason: `这一单不能派给 ${shown(name)}${context}，能用的是：${names.join('、') || '无'}` };
    }
    const seats = [...new Set([...chains.values()].flat())];
    const readonlySeats = new Set(seats.filter(name => rowMode(name) >= 1));
    const models = new Map(seats.map(name => {
      const row = table?.seats[name];
      return [name, [row?.model ?? deps.seats?.[name]?.model, ...(Array.isArray(row?.models) ? row.models : [])]
        .filter((model): model is string => typeof model === 'string' && model.length > 0)];
    }));
    return { chains, readonlySeats, reviewCalls, models, digest: JSON.stringify({ chains: [...chains], config: table?.digest, disabled: [...disabled].sort() }) };
  } catch (error) { return { reason: `${error instanceof Error ? error.message : '无法检查派单配置'}；这条没有执行` }; }
}

// aiw knows only its table rows (`agent-<hash>`), not heya's pick keys. A pick key
// named in a dispatch is refused with the row for this call's mode; the rewritten call goes
// through the full admission again, where grants already compare by pick identity.
function transportRepair(store: AgentHookServerDeps['store'], table: AiwTable | undefined, chain: string[], flags: Set<string>, inFlow = false) {
  const mode = flags.has('--text') ? 'text' : flags.has('--ro') ? 'ro' : 'rw';
  for (const name of chain) {
    if (table?.seats[name] || !parsePickKey(name)) continue;
    const pick = resolveName(store, name, 'change')?.pick;
    const row = pick && transportName(pick, mode);
    if (!table) return { reason: `aiw 不认 ${shown(name)} 这种写法，又读不到派单表，没法换算成 aiw 座位名；这条没有执行` };
    if (!row || !table.seats[row]) return { reason: `aiw 不认 ${shown(name)} 这种写法，派单表里也没有它${mode === 'rw' ? '能改文件' : mode === 'ro' ? '只读' : '纯文字'}的座位；这条没有执行` };
    const where = inFlow ? '，请在流程文件里改' : '，--chain 里的同名项也一起换';
    return { reason: `aiw 不认 ${shown(name)} 这种写法，这条没有执行；同一个座位在 aiw 里叫 ${row}（${mode}）${where}`,
      result: 'dispatch-shape', repair: { scope: 'seat-transport-name-only', maxRetries: 1 } };
  }
}

export function scanAdmittedDispatch(command: string, cwd: unknown, seats: SeatTable, options: DispatchPrivacy, flow?: FlowRead, admitted?: DispatchAdmission): DispatchScan {
  const open = (name: string) => (admitted?.chains.get(name) ?? [name]).filter(candidate => seats[candidate]?.private !== true);
  const result = scanDispatch(command, cwd, name => open(name).length === 0, options, flow);
  return result.action === 'none' ? result : { ...result, seats: [...new Set(result.seats.flatMap(name => options.maskSecrets || options.orderBound ? admitted?.chains.get(name) ?? [name] : open(name)))] };
}

export const dispatchAdmission = admitDispatch;
