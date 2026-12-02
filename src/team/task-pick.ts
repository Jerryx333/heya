import { noteReviewRejection } from '../store/autopilot-dispatch.ts';
import { autopilotOn } from '../store/autopilot.ts';
import { registerAutopilotReview, scanAutopilotReviews } from '../agent/autopilot-dispatch.ts';
import { aiwCalls } from '../agent/guard.ts';
import { clearPickIntents, recordPickIntent, dispatchNeedsReview } from '../store/task-pick-intents.ts';
import { isAbsolute } from 'node:path';
import { statSync } from 'node:fs';
import type { AgentSession, Store } from '../store/index.ts';
import type { SeatTable } from '../config/index.ts';
import { effectiveOrderRisk, taskOrders } from '../store/task-orders.ts';
import { executionHistory, recordOrderRun, recordOrderResult } from '../store/task-order-runs.ts';
import { taskLock } from '../store/task-locks.ts';
import { handsoffActive, unavailableTaskSeats } from '../agent/handsoff.ts';
import { readAiwTable } from '../agent/aiw-config.ts';
import type { HookResponse } from '../agent/hook-socket.ts';
import { dispatchRoster, aiwConfigPath, seatAdmission } from './context.ts';
import { policy } from './policy.ts';
import { readDispatch } from '../seats/dispatch.ts';
import { SELF_PICK, pickWork, workLane, validPickDir } from './pick-work.ts';
import { taskKind, taskLaneChoice } from './pick.ts';
import { workCapability } from './work-capabilities.ts';
import { seatHealth } from './seat-health.ts';
import { privacyEnabled } from '../security/outbound.ts';
import { localOnly } from '../security/task-privacy.ts';
import { privacyOptions } from './context.ts';
import { orderAttachment } from '../agent/order-attachment.ts';
import { storeHome, orderPreflightVersion } from '../agent/task-orders.ts';
import { environmentNeeds, deliveryTarget, unmetEnvironment, needsWorktree, gitPreflight } from './work-preflight.ts';
import { inHeyaHome } from './work-paths.ts';
import type { ModelSeat } from './types.ts';
import { dispatchDirectoryHolder } from '../agent/dispatch-directory.ts';
import { plainLine } from '../agent/progress.ts';

export type PickDeps = { store: Store; seats?: SeatTable; disabledSeats?(): ReadonlySet<string>; dispatchOff?(): boolean;
  aiwState?: string; aiwConfig?: string; aiwPublicConfig?: string; aiwBin?: string; tasks?: { defaultCwd: string }; now(): number };
const ORDER_FAILURE_LIMIT = 6;
const quote = (s: string) => "'" + s.replaceAll("'", "'\\''") + "'";
export function taskPickCommand(deps: PickDeps, session: AgentSession, payload: Record<string, unknown>): HookResponse {
  const { store } = deps, match = /^task:([1-9]\d*)$/.exec(session.logical);
  if (!match) return { ok: false, error: 'not-task' };
  const taskId = Number(match[1]), task = store.agentTask(taskId);
  if (!task) return { ok: false, error: 'no-task' };
  const id = payload.action === 'pick' ? payload.order : payload.id;
  if (id !== undefined && (!Number.isSafeInteger(id) || Number(id) < 1)) return { ok: false, error: 'order-invalid' };
  let order = id === undefined ? undefined : taskOrders(store.db, taskId).find(o => o.id === id);
  if (id !== undefined && !order) return { ok: false, error: 'order-not-found' };
  if (order && payload.registerRun === true && payload.review === true && autopilotOn(store.db, taskId)) {
    try {
      if (typeof payload.seat !== 'string' || typeof payload.run !== 'string' || !isAbsolute(payload.run)
        || payload.run.length > 2000 || /[\p{Cc}]/u.test(payload.run)) throw new Error('review-unverified');
      // A background seat may finish just before registration, between scheduled scans.
      try { scanAutopilotReviews(deps, { order, path: payload.run }); } catch { /* A scan failure must not hide an existing snapshot. */ }
      registerAutopilotReview(store, order, payload.seat, payload.run, deps.now());
      return { ok: true, id: order.id };
    } catch {
      noteReviewRejection(store.db, order.id, deps.now());
      return { ok: false, error: 'review-unverified' };
    }
  }
  let table: ReturnType<typeof readAiwTable> | undefined;
  try {
    const path = deps.aiwConfig ?? aiwConfigPath(store);
    if (!path) throw new Error('missing');
    table = readAiwTable(path, deps.aiwPublicConfig, deps.aiwBin);
  } catch {
    if (payload.registerRun === true) return { ok: false, error: 'run-table-unverified' };
  }
  if (payload.registerRun === true || payload.result !== undefined) {
    if (!order) return { ok: false, error: 'order-not-found' };
    try {
      if (payload.registerRun === true) {
        if (!table) return { ok: false, error: 'run-table-unverified' };
        const roster = dispatchRoster(store, deps.seats, deps.disabledSeats?.() ?? new Set(), table.seats);
        const seat = roster.models.find(s => s.seat === payload.seat || Object.values(s.dispatchNames ?? {}).includes(String(payload.seat)));
        if (!seat || typeof payload.run !== 'string' || !isAbsolute(payload.run) || payload.run.length > 2000 || /[\p{Cc}]/u.test(payload.run)
          || payload.dir !== undefined && (typeof payload.dir !== 'string' || !isAbsolute(payload.dir) || payload.dir.length > 2000 || /[\p{Cc}]/u.test(payload.dir))
          || payload.review !== undefined && typeof payload.review !== 'boolean') return { ok: false, error: 'run-invalid' };
        recordOrderRun(store.db, order, { seat: String(payload.seat), maker: seat.maker,
          run: payload.run, review: payload.review === true, cwd: payload.dir as string | undefined ?? task.cwd }, deps.now());
      } else {
        if (!['pass', 'fail'].includes(String(payload.result)) || typeof payload.criterion !== 'string' || payload.criterion.length > 2000
          || payload.result === 'fail' && !payload.criterion.trim()
          || payload.review !== undefined && typeof payload.review !== 'boolean') return { ok: false, error: 'result-invalid' };
        recordOrderResult(store.db, order, payload.result as 'pass' | 'fail', payload.criterion, payload.review === true);
      }
      return { ok: true, id: order.id };
    } catch (error) { return { ok: false, error: error instanceof Error ? error.message : 'order-write' }; }
  }
  if (!handsoffActive(store, taskId)) return { ok: false, error: 'pick-inactive' };
  const dir = payload.dir === undefined ? task.cwd : payload.dir;
  try { if (!validPickDir(dir) || !statSync(dir).isDirectory()) throw new Error('invalid'); }
  catch { return { ok: false, error: 'pick-dir-invalid', message: '--dir 须是已存在的派单工作目录绝对路径。' }; }
  const heyaHome = storeHome(store);
  if (payload.dir !== undefined && inHeyaHome(dir, heyaHome)) return { ok: false, error: 'pick-dir-private', message: '--dir 不能是 HEYA_HOME 或其子目录，请使用项目目录或独立工作树。' };
  if (payload.review !== undefined && typeof payload.review !== 'boolean' || payload.noNet !== undefined && typeof payload.noNet !== 'boolean'
    || payload.need !== undefined && (!Array.isArray(payload.need) || !payload.need.length || payload.need.some(n => typeof n !== 'string' || !/^[a-z]+$/.test(n)))) return { ok: false, error: 'pick-invalid' };
  const review = dispatchNeedsReview(payload.review === true), need = payload.need as string[] | undefined ?? (review ? [] : ['write']);
  if (review && need.includes('write')) return { ok: false, error: 'pick-invalid' };
  if (order && review) {
    try { clearPickIntents(store.db, order, dir); }
    catch { return { ok: false, error: 'pick-intent-write', message: '无法保存派单意图，这条没有生成派单命令。' }; }
  }
  const lane = workLane(need, review);
  const history = order ? executionHistory(store.db, order) : undefined;
  if (order && !review && history && history.failedRuns.length >= ORDER_FAILURE_LIMIT) {
    try { clearPickIntents(store.db, order, dir); }
    catch { return { ok: false, error: 'pick-intent-write', message: '无法撤销旧派单推荐，这条没有生成派单命令。' }; }
    const details = history.failedRuns.map((run, i) =>
      `${i + 1}. ${run.seat}：${run.criterion?.replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, ' ') || '未登记具体条目'}`);
    const message = [
      `工作单 #${order.id} 累计 ${history.failedRuns.length} 次执行验收失败，已达到 ${ORDER_FAILURE_LIMIT} 次上限，停止推荐执行座位。`,
      ...details,
      `请主导报 ask，进入「需要你」：heya task end ask --item "决定工作单 #${order.id} 的后续处理"`,
    ].join('\n');
    return { ok: true, candidates: [], excluded: [], commands: [], preflight: [], message,
      order: { id: order.id, version: order.version, path: order.path } };
  }
  if (!table) return { ok: true, candidates: [], excluded: [], preflight: [], message: `${SELF_PICK}（派单表未核实）` };
  const teamPolicy = policy(store), crossVendor = review && teamPolicy.guards['cross-vendor-review'];
  if (deps.dispatchOff?.() || readDispatch(deps.aiwState, deps.now()).off) return { ok: true, candidates: [], excluded: [], preflight: [], message: `${SELF_PICK}（派单已关闭）` };
  if (crossVendor && (!history?.last || !history.last.maker)) return { ok: true, candidates: [], excluded: [], preflight: [], message: order
    ? `缺执行记录或执行方厂商未核实，用 --order ${order.id} --review`
    : '缺执行记录，用 --order <执行单号> --review' };
  const disabled = deps.disabledSeats?.() ?? new Set<string>(), lock = taskLock(store.db, taskId);
  const roster = dispatchRoster(store, deps.seats, disabled, table.seats);
  // aiw's provider for a seat: only the table row's explicit `provider`. A tool
  // source's vendor is not enough — one CLI can front different model backends,
  // and skipping all of them together would take working seats down with it.
  const providerOf = (name: string): string | undefined => {
    const row = table.seats[name];
    return row && typeof row.provider === 'string' && row.provider ? row.provider : undefined;
  };
  const health = seatHealth(deps.aiwState, deps.now(), { providerOf, aiwBin: deps.aiwBin,
    aiwConfig: deps.aiwConfig ?? aiwConfigPath(store) }), healthSkips = new Map(health.seats);
  for (const model of roster.models) {
    const names = [model.seat, ...Object.values(model.dispatchNames ?? {})];
    const provider = names.map(providerOf).find(name => !!name);
    const reason = provider ? health.providers.get(provider) : undefined;
    if (reason) for (const name of names) healthSkips.set(name, reason);
  }
  const choice = taskLaneChoice({ allow: task.allow, lane, kind: taskKind(task.pick), policy: teamPolicy });
  const readonly = review || !need.includes('write');
  const requirements = order && !readonly ? environmentNeeds(order) : [];
  const git = gitPreflight(requirements, dir, readonly);
  const deliver = deliveryTarget(requirements, dir, undefined, heyaHome);
  const unmet = (seat: ModelSeat) => unmetEnvironment(requirements, seat, table.seats[seat.dispatchNames?.[lane] ?? seat.seat],
    { cwd: dir, readonly, noNet: payload.noNet === true, deliver, heyaHome, git });
  const result = pickWork({ roster, lane, order: choice.seats, need, review, crossVendor, by: choice.by === 'off' ? undefined : choice.by,
        // The execution's history tells a review which vendor wrote; it does not order the reviewers.
    writerMaker: history?.last?.maker, previous: !review && history?.last ? { seat: history.last.seat, failures: history.failures } : undefined,
    failed: unavailableTaskSeats(store, taskId, deps.aiwState, deps.now()), health: healthSkips,
    blocked: seat => {
      const name = seat.dispatchNames?.[lane] ?? seat.seat, row = table.seats[name];
      if (!row || row.disabled || row.disabled_by_user) return '未登记或停用';
      if (privacyEnabled(store) && [task.cwd, dir].some(path => localOnly(path, privacyOptions(store).localOnly)) && !seat.local) return '这个项目不许外发，请用本地模型';
      const result = seatAdmission(store, deps.seats, disabled, name, lock, true, table.seats);
      return result.ok ? undefined : result.reason;
    },
    capable: (seat, ability) => workCapability(seat, table.seats[seat.dispatchNames?.[lane] ?? seat.seat], ability, readonly),
    ...(requirements.length ? { environmentUnmet: (seat: ModelSeat) => unmet(seat).map(need => need.label) } : {}) });
  const highRisk = order && effectiveOrderRisk(order) === 'high';
  result.message += health.source.stateDir ? `；健康数据来源：${health.source.stateDir}（${health.source.kind === 'configured' ? '已配置' : health.source.kind === 'AIW_STATE' ? 'aiwState 未配置，AIW_STATE 环境变量' : 'aiwState 未配置，自动定位'}）`
    : '；健康数据来源未核实：aiwState 未配置且未找到 aiw 状态目录';
  const preflight = requirements.length ? result.candidates.map(candidate => {
    const missing = unmet(roster.models.find(seat => (seat.dispatchNames?.[lane] ?? seat.seat) === candidate.seat && !seat.compatibilityOnly)
      ?? roster.models.find(seat => (seat.dispatchNames?.[lane] ?? seat.seat) === candidate.seat)!);
    const messages = [git?.reason,
      git && table.seats[candidate.seat]?.kind === 'agent_use' ? 'agent_use 座位不支持 --worktree，保留当前目录' : '',
      highRisk && missing.length ? `高风险工作单保留原版本；以下验收项执行方做不到，由主导补做：${missing.map(need => need.label).join('；')}。` : ''].filter(Boolean);
    return { seat: candidate.seat, unmet: missing, ...(messages.length ? { message: messages.join('；') } : {}) };
  }) : [];
  if (order && !readonly && result.candidates.length) {
    const missing = new Set(preflight.flatMap(item => item.unmet.map(need => need.label)));
    const labels = preflight.length && preflight.every(item => item.unmet.length)
      ? [...new Set(requirements.filter(need => missing.has(need.label)).map(need => need.label))] : [];
    try { order = orderPreflightVersion(store, order, labels, deps.now()); }
    catch { return { ok: false, error: 'order-preflight-write', preflight, message: '无法保存预检工作单新版本，这条没有生成派单命令。' }; }
  }
  const holder = need.includes('write') ? dispatchDirectoryHolder(store, [dir], taskId, deps.tasks?.defaultCwd) : undefined;
  if (holder) result.message += `；目录被任务 #${holder.id}（${plainLine(holder.title)}）占着，写单会被拒绝；请用独立工作树并重新 pick --dir，或只读派单加 --ro。`;
  let attachment: string | undefined, attachmentError: string | undefined, note: string | undefined;
  if (result.candidates.length && order && history?.last) {
    try { attachment = orderAttachment(store, taskId, dir, order.id, history.last); }
    catch (error) {
      attachmentError = 'order-attachment-write';
      const code = (error as NodeJS.ErrnoException).code ?? (error instanceof Error ? error.message : '');
      const reason = ({ ENOENT: '上次输出或目标目录不存在', EACCES: '文件或目录没有读写权限', EPERM: '文件或目录没有读写权限',
        'order-attachment-large': '输出超过 200,000 字节', 'order-attachment-binary': '输出含 NUL，不能作为文本附件',
        'order-attachment-encoding': '输出不是有效 UTF-8 文本', 'order-attachment-invalid': '输出不是普通文件',
        'order-attachment-changed': '已导出附件的内容发生变化', 'order-attachment-exclude': '无法登记 Git 附件忽略规则',
        'order-attachment-write': '同名目标冲突、是符号链接或无法写入' } as Record<string, string>)[code] ?? '输出无法安全读取或导出';
      note = `附件未带上：${reason}。仍可用以下命令派单；需要附件时请先把所需片段整理到工作目录。`;
    }
  }
  const worktree = (seat: string) => needsWorktree(requirements, readonly, table.seats[seat], git);
  const commands = result.candidates.map(c => `aiw ${quote(c.seat)} ${quote(dir)} 1200 ${order ? quote(order.path) : '<工作单文件>'}${review ? ' --ro' : need.includes('write') ? '' : need.includes('shell') ? ' --ro' : ' --text'}${worktree(c.seat) ? ' --worktree' : ''} --no-fallback${lock ? ' --no-findings' : ''}${payload.noNet === true ? ' --no-net' : ''}${deliver ? ' --deliver ' + quote(deliver) : ''}${attachment ? ' --attach ' + quote(attachment) : ''}`);
  if (order) {
    try {
      clearPickIntents(store.db, order, dir);
      store.transaction(() => {
        for (const [i, command] of commands.entries()) {
          const argv = aiwCalls(command)?.calls[0]?.argv;
          if (!argv) throw new Error('pick-command-invalid');
          recordPickIntent(store.db, order!, dir, result.candidates[i]!.seat, table.digest, argv, review);
        }
      });
    } catch { return { ok: false, error: 'pick-intent-write', message: '无法保存派单意图，这条没有生成派单命令。' }; }
  }
  return { ok: true, ...result, commands, preflight, healthSource: health.source, ...(order ? { order: { id: order.id, version: order.version, path: order.path } } : {}), ...(attachmentError ? { attachmentError, note } : {}), ...(attachment ? { attachment,
    note: '上次运行输出已导出到工作目录，命令可直接带 --attach 派出；沿用隐私扫描与附件限制。目前 aiw 未提供同一运行会话续接。' } : {}) };
}
