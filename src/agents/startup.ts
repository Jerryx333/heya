import { findTool } from '../setup/tool-cli.ts';
import { appEngine, syncAppRegistry } from './app-registry.ts';
import { connectorAccounts, connectors } from './connectors.ts';
import { agentRuntimeWithTools } from './runtime.ts';
import { runtimeConsumer } from './capability.ts';
import { existsSync, readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { atomicWritePrivate } from '../store/atomic.ts';
import { activeAgentConfig } from './config.ts';
import { buildRuntimeTable, writeRuntimeTable } from './aiw-table.ts';
import { writePrivateTools, type ToolFile } from './private-tools.ts';
import { dispatchReady, dispatchPaths, writeAiwCommand } from '../seats/runtime.ts';
import { parseConfig, type Config } from '../config/index.ts';
// Called only after the daemon owns its lock; recover an already authorized cutover.
import { dirname, join } from 'node:path';
import { readJson, readAiwInput } from './aiw-input.ts';
import type { Store } from '../store/index.ts';
import { cutoverAgents } from './cutover.ts';
import type { LegacyConfig } from './migration-types.ts';

const CUTOVER = 'agent-catalog-cutover-v1';
const LAST_GOOD = 'backup/config.agents-last-good.json';
const catalogShaped = (raw: Record<string, unknown>) => raw.agentCatalogVersion === 1 && raw.seats === undefined && raw.seatRoles === undefined;

// A config from before the cutover beside a database already cut over: the records were
// rewritten in place (cutover-records.ts), so the old config cannot run them. For an installer
// to refuse the config before it replaces the live one; no database yet means nothing to clash with.
export function catalogConfigMismatch(databasePath: string, raw: Record<string, unknown>): boolean {
  if (catalogShaped(raw) || !existsSync(databasePath)) return false;
  const db = new DatabaseSync(databasePath, { readOnly: true });
  try {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='migration_state'").get()) return false;
    return db.prepare('SELECT value FROM migration_state WHERE key=?').get(CUTOVER)?.value === 'done';
  } finally { db.close(); }
}

// The config a start got all the way up with, kept for the day an older one lands on this database.
export function rememberCatalogConfig(home: string): void {
  try {
    const text = readFileSync(join(home, 'config.json'), 'utf8'), path = join(home, LAST_GOOD);
    if (!catalogShaped(JSON.parse(text)) || existsSync(path) && readFileSync(path, 'utf8') === text) return;
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    atomicWritePrivate(path, text);
  } catch { /* Then the next good start keeps it. */ }
}

// The daemon used to stop here and launchd started it over and over. Now the old config is
// set aside and the last one that ran with this database comes back; without one, the catalog the
// cutover prepared goes into the installed config, as when a cutover is resumed. Returns the copy's path.
function restoreCatalogConfig(store: Store, home: string, installed: Record<string, unknown>): string {
  const path = join(home, 'config.json'), candidates: Record<string, unknown>[] = [];
  try { candidates.push(readJson(join(home, LAST_GOOD))); } catch { /* None kept yet. */ }
  try {
    const saved = store.prepare('SELECT value FROM migration_state WHERE key=?').get(`${CUTOVER}:prepared`)?.value;
    const { seats: _seats, seatRoles: _roles, ...rest } = installed;
    if (saved) candidates.push({ ...rest, agents: JSON.parse(String(saved)).report.catalog, agentCatalogVersion: 1, aiwConfig: join(home, 'runtime/aiw-seats.json') });
  } catch { /* Unreadable: not a candidate. */ }
  for (const candidate of candidates) {
    try { if (!catalogShaped(candidate)) continue; parseConfig(activeAgentConfig(candidate, home)); } catch { continue; }
    const aside = `${path}.before-agents-restore-${Date.now()}`;
    writeFileSync(aside, readFileSync(path), { mode: 0o600, flag: 'wx' });
    atomicWritePrivate(path, `${JSON.stringify(candidate, null, 2)}\n`);
    return aside;
  }
  throw new Error('cutover-config-database-mismatch');
}

export function resumeAgentCutover(store: Store, home: string, restored?: (aside: string) => void): boolean {
  const state = store.prepare('SELECT value FROM migration_state WHERE key=?').get(CUTOVER)?.value;
  const configPath = join(home, 'config.json');
  if (state === 'done') {
    const raw = readJson(configPath);
    if (catalogShaped(raw)) return false;
    const aside = restoreCatalogConfig(store, home, raw);
    console.error(`config.json 是 Agent 名录切换前的旧格式，和已切换的数据库对不上：已放回能用的名录配置，装上的那份留在 ${aside}`);
    restored?.(aside);
    return true;
  }
  if (state !== 'db-done') return false;
  cutoverAgents(store, { configPath, config: readJson(configPath) as LegacyConfig, aiw: { seats: {} } },
    { version: 1, capabilities: ['tool-templates-v1'], tools: {} });
  return true;
}

// A fresh friend's catalog gains dispatch only after its bundled component is ready.
// Nothing here stops the daemon (as the crash loop of 11-13): a missing, old or broken
// aiw, or tool templates no table can be made of, leave dispatch waiting while the rest runs.
export async function prepareCatalogDispatch(store: Store, config: Config, home: string, repoRoot: string): Promise<void> {
  if (config.agentCatalogVersion !== 1 || !config.agents) return;
  const bundled = dispatchReady(home, repoRoot);
  if (!config.aiwConfig && !bundled) return;
  const path = join(home, 'agent-tools.json');
  let prior: ToolFile | undefined;
  try { prior = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : undefined; } catch { prior = undefined; }
  if (!prior || typeof prior !== 'object' || Array.isArray(prior) || !prior.tools || typeof prior.tools !== 'object') prior = undefined;
  const unavailable = (why: string) => {
    console.error(`派活组件不可用（${why}），派单暂停，其余照常运行`);
    // The table heya keeps for aiw comes back from the last verified templates when it went missing.
    if (config.aiwConfig && prior && !runtimeTableReadable(config.aiwConfig)) {
      try { writeRuntimeTable(config.aiwConfig, agentRuntimeWithTools(store, config, prior)); } catch { /* Stays waiting. */ }
    }
  };
  let tools: ToolFile;
  try {
    const bin = runtimeConsumer(repoRoot, bundled ? dispatchPaths(home).python : undefined);
    tools = JSON.parse(readFileSync(join(dirname(dirname(bin)), 'tools.json'), 'utf8'));
    // Valid JSON is not yet a template file (null, a list): checked before it is used.
    if (!tools || typeof tools !== 'object' || Array.isArray(tools) || !tools.tools || typeof tools.tools !== 'object') throw new Error('tools-json-invalid');
  } catch (error) { unavailable(error instanceof Error ? error.message : 'unknown'); return; }
  // A same-named template already shipped wins: the built-in is left out (and its exact read-only argv then
  // never matches, so it gets no read-only use) rather than stopping every dispatch (review of).
  const apps = bundled && appEngine(repoRoot);
  const builtins = Object.fromEntries(connectors.filter(c => (!c.app || apps) && !Object.hasOwn(tools.tools, c.template)).map(c => [c.template, c.recipe]));
  for (const c of connectors) {
    if (c.app || !Object.hasOwn(builtins, c.template) || !connectorAccounts(config.agents, c).length) continue;
    const bin = await findTool(c, home);
    if (bin) builtins[c.template] = { ...c.recipe, bin };
  }
  const candidate = { ...tools, tools: { ...tools.tools, ...builtins,
    ...Object.fromEntries(Object.entries(prior?.tools ?? {}).filter(([name]) => name.startsWith('private-'))) } };
  let selected = candidate, table;
  try { table = agentRuntimeWithTools(store, config, candidate); }
  catch (error) {
    if (!prior) { unavailable(error instanceof Error ? error.message : 'unknown'); return; }
    try { table = agentRuntimeWithTools(store, config, prior); }
    catch (again) { unavailable(again instanceof Error ? again.message : 'unknown'); return; }
    console.error('Agent 工具模板更新不兼容，保留上次已验证的模板');
    selected = prior;
  }
  if (apps) {
    // Only App jobs need the registry: a failed write leaves them failing, CLI dispatch goes on (review of).
    try { syncAppRegistry(home, repoRoot, config.agents); }
    catch { console.error('App 派活注册表写入失败，App 派单暂不可用，其余派单照常'); }
  }
  if (selected === candidate) writePrivateTools(path, candidate);
  if (config.aiwConfig) {
    // A table that cannot be written now waits for the next settings change; startup goes on.
    if (selected === candidate || !runtimeTableReadable(config.aiwConfig)) {
      try { writeRuntimeTable(config.aiwConfig, table); }
      catch (error) { console.error(`派活表写入失败，沿用旧表：${error instanceof Error ? error.message : String(error)}`); }
    }
    // Catalog dispatch also uses the owner's installed aiw; only an engine has its wrapper and public table.
    if (bundled) { config.plannedSeats = true; writeAiwCommand(home, repoRoot); }
    else delete config.plannedSeats;
    return;
  }
  const personal: ToolFile = JSON.parse(readFileSync(path, 'utf8'));
  const built = buildRuntimeTable(config.agents, [], personal, config.accounts);
  const paths = dispatchPaths(home); mkdirSync(paths.runtime, { recursive: true, mode: 0o700 });
  writeRuntimeTable(paths.aiwConfig, built);
  config.aiwConfig = paths.aiwConfig; config.plannedSeats = true;
  writeAiwCommand(home, repoRoot);
  store.metadata('agent-runtime-path', paths.aiwConfig);
}
function runtimeTableReadable(path: string): boolean {
  try { readAiwInput({ aiwConfig: path }); return true; } catch { return false; }
}
// Why the last activation stopped, for the daemon to put in the error the owner/App can read.
// Only our fixed error codes survive; anything else could carry a path or a secret.
let catalogFailure: string | undefined;
export function catalogFailureReason(): string | undefined { return catalogFailure; }
const failureDetail = (error: unknown): string => {
  const message = error instanceof Error ? error.message : String(error);
  return /^[a-z0-9][a-z0-9-]{0,79}$/.test(message) ? message : '未预期的错误，详见后台日志';
};

// Initial migration runs only under the daemon lock, after probing the installed consumer.
export function activateAgentCatalog(store: Store, config: Config, home: string, repoRoot: string): boolean {
  if (config.agentCatalogVersion === 1 || !config.agent) return false;
  catalogFailure = undefined;
  let bin: string;
  try { bin = runtimeConsumer(repoRoot, dispatchReady(home, repoRoot) ? dispatchPaths(home).python : undefined); }
  catch (error) {
    if (!['agent-runtime-consumer-missing', 'agent-runtime-consumer-upgrade-required'].includes((error as Error).message)) {
      // An unexpected probe failure (a broken install, a path that cannot be run) does not heal
      // on its own: launchd's KeepAlive would restart the same failing daemon every
      // ThrottleInterval ('s loop). Stop deliberately with the reason instead, as the daemon
      // does below for a cutover that did not finish.
      catalogFailure = `检查派活组件失败（${failureDetail(error)}）`;
      throw Object.assign(new Error(`Agent 名录切换没有完成：${catalogFailure}。后台停下，不带着半旧的设置运行；修好原因后运行 heya daemon restart --now`),
        { stopWithoutRestart: true });
    }
    catalogFailure = (error as Error).message === 'agent-runtime-consumer-missing'
      ? '找不到派活组件（aiw），请重新运行 heya setup 或重装 Heya'
      : '派活组件版本太旧，需要先升级 Heya / 重新安装';
    console.error(`Agent 名录尚未切换：${catalogFailure}；后台停下，不带着半旧的设置运行`);
    return false;
  }
  try {
    const tools: ToolFile = JSON.parse(readFileSync(join(dirname(dirname(bin)), 'tools.json'), 'utf8'));
    cutoverAgents(store, { config, configPath: join(home, 'config.json'), aiw: readAiwInput(config, { upgrade: true }) }, tools);
  } catch (error) {
    // Once database authority changed, continuing with the old config is unsafe. A retry cannot
    // repair a failed file write or a corrupt prepared checkpoint, and launchd would restart it
    // every ThrottleInterval ('s loop): stop deliberately and keep the reason for the owner.
    const state = store.prepare("SELECT value FROM migration_state WHERE key='agent-catalog-cutover-v1'").get()?.value;
    if (state === 'db-done' || state === 'done') {
      catalogFailure = `切换已写入数据库，后续步骤失败（${failureDetail(error)}）`;
      throw Object.assign(new Error(`Agent 名录切换没有完成：${catalogFailure}。后台停下，不带着半旧的设置运行；修好原因后运行 heya daemon restart --now`),
        { stopWithoutRestart: true });
    }
    catalogFailure = `兼容检查或备份失败（${failureDetail(error)}）`;
    console.error(`Agent 名录尚未切换：${catalogFailure}；后台停下，不带着半旧的设置运行`);
    return false;
  }
  return true;
}
