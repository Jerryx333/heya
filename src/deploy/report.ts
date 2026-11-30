import { checked } from './command.ts';
import type { deploy } from '../store/deploys.ts';

type Record = NonNullable<ReturnType<typeof deploy>> & { releases?: Array<{
  host: string; head: string | null; legacy: boolean; intact: boolean; problems: string[];
}> };
const status = { queued: '排队', checking: '检查中', running: '执行中', done: '完成', partial: '部分完成',
  failed: '失败', rolledback: '失败，已回滚', refused: '拒绝' };
export function formatReport(d: Record) {
  const summary = JSON.parse(d.summary ?? '{}') as { skippedApps?: string; iosTrigger?: { [host: string]: string }; testGate?: string; dataGate?: string; relay?: { [host: string]: string }; rollback?: string; heyaBefore?: { [host: string]: string }; warnings?: string[] };
  const lines = [`部署 #${d.id} ${status[d.status]}：${d.target?.slice(0, 8) ?? d.ref} ${d.subject ?? ''}`.trimEnd()];
  if (d.error) lines.push(d.error);
  if (summary.testGate) lines.push(`  门槛 ${summary.testGate}`);
  if (summary.dataGate) lines.push(`  数据 ${summary.dataGate}`);
  if (summary.rollback) lines.push(`  ${summary.rollback}`);
  for (const warning of summary.warnings ?? []) lines.push(`  ${warning}`);
  if (d.finishedAt) for (const step of d.steps) {
    if (step.step === '回滚' && step.ok === 1 && step.detail) lines.push(`  ${step.host} ${step.detail}`);
  }
  for (const host of d.releases ?? []) {
    lines.push(`  ${host.host} 当前版本 ${host.head?.slice(0, 7) ?? '未知'}，${host.legacy ? '旧工作树' :
      host.intact ? '清单完好' : `清单不符：${host.problems.join('、') || '未核实'}`}`);
  }
  for (const host of d.hosts) {
    if (host.healed) lines.push(`  ${host.healed}`);
    const state = host.status === 'pending' ? (d.status === 'rolledback' ? '已恢复原检出，仍待统一重启' : '已合入，下次统一重启时生效') : d.steps.some(step =>
      step.host === host.host && step.ok === 1 && (step.step === '核实回滚' || (step.step === '核实后台' && host.status === 'done'))) ? '稳定 90 秒' : host.status === 'done' ? '已经在目标提交' : host.status === 'rolledback' ? '已恢复原提交' : '待核实';
    lines.push(`  ${host.host} ${host.prevCommit.slice(0, 8)} → ${host.daemonCommit ?? '未知'}，启动于 ${host.daemonStartedAt ?? '未知'}，${state}，npm ci ${host.npmCi ? '已跑' : '未记录'}`);
  }
  for (const [host, value] of Object.entries(summary.relay ?? {})) lines.push(`  relay ${host} ${value}`);
  for (const [host, detail] of Object.entries(summary.iosTrigger ?? {})) lines.push(`  手机 ${host} ${detail}`);
  if (summary.skippedApps) lines.push(`  ${summary.skippedApps}`);
  for (const app of d.apps) {
    const version = app.commit?.slice(0, 7) ?? '版本未核实';
    const before = summary.heyaBefore?.[app.host]?.slice(0, 7) ?? '未核实';
    const transition = app.kind === 'heya' && app.status !== 'unchanged' && summary.heyaBefore ? `${before} → ${app.commit?.slice(0, 7) ?? '未核实'}，` : '';
    const state = app.status === 'done' ? (transition ? '已换版' : `已装 ${version}`) : app.status === 'unchanged' ? `未变，仍是 ${version}` :
      `${app.status === 'pending' ? '待补装' : '失败'}${app.detail ? `（${app.detail}）` : ''}`;
    lines.push(`  ${app.kind === 'heya' ? 'Heya' : '手机'} ${app.host}${app.device ? `/${app.device}` : ''} ${transition}${state}`);
  }
  if (!d.finishedAt) for (const step of d.steps) lines.push(`  ${step.host || ''} ${step.step} ${step.detail ?? '进行中'}`.trimEnd());
  return lines.join('\n');
}

export async function alertRollback(heya: string, home: string, text: string, env = process.env) {
  try {
    await checked(heya, ['alert', 'deploy.rollback-failed', '部署回滚失败', text], { env: { ...env, HEYA_HOME: home } });
  } catch {
    await checked('osascript', ['-e', 'on run argv', '-e',
      'display notification (item 1 of argv) with title "部署回滚失败"', '-e', 'end run', text], { env });
  }
}
