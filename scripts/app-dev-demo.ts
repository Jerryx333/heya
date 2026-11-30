// The development agent uses the same store and live channel paths as the daemon.
import { randomUUID, randomBytes } from 'node:crypto';
import { taskLogical, type Store } from '../src/store/index.ts';
import type { AppChannel } from '../src/channels/app/index.ts';
import type { ProgressState } from '../src/agent/progress.ts';
import type { AppChannelOptions } from '../src/channels/app/index.ts';
import { closeTurn, taskPrompt } from '../src/agent/tasks.ts';
import { setTimeout as delay } from 'node:timers/promises';

export const DEMO_COMMANDS = ['演示审批', '演示提问', '演示计划', '演示进度', '演示换会话', '演示任务'] as const;
export async function appDemo(text: string, deps: { store: Store; app: Pick<AppChannel, 'publishProgress' | 'publishSession'>;
  sessionRow: number; home: string; wait?: (ms: number) => Promise<unknown>; now?: () => number }): Promise<boolean> {
  const { store, app, sessionRow, home } = deps, now = deps.now ?? Date.now, wait = deps.wait ?? delay;
  const callId = `agent:${sessionRow}:demo:${randomUUID()}`;
  if (text === '演示审批') store.createApproval(callId, 'Bash', { command: 'echo 演示审批' }, 'app', 600_000, now(), () => '演示：允许执行这条命令吗？');
  else if (text === '演示提问' || text === '演示计划') store.createAgentQuestion({ callId, logical: 'main', destination: 'app',
    kind: text === '演示计划' ? 'plan' : 'ask', questions: text === '演示计划'
      ? [{ question: '先检查现状，再实现修改，最后运行测试。', options: [], multiSelect: false }]
      : [{ question: '先做哪一项？', options: [{ label: '登录' }, { label: '支付' }], multiSelect: false },
        { question: '需要检查哪些？', options: [{ label: '界面' }, { label: '接口' }, { label: '测试' }], multiSelect: true }] }, 600_000, now());
  else if (text === '演示进度') {
    const base: ProgressState = { batchId: callId, outlet: 'app', startedAt: now(), phase: 'working', relays: { first: [], total: 0 } };
    app.publishProgress({ ...base, step: { summary: '检查现状', at: now() } });
    await wait(3000);
    app.publishProgress({ ...base, phase: 'waiting', waiting: { summary: '等你确认演示' } });
    await wait(3000);
    app.publishProgress({ ...base, phase: 'done', endedAt: now() });
  } else if (text === '演示换会话') {
    app.publishSession({ state: 'rotating', reason: 'new' });
    await wait(3000);
    store.beginAppRotation(sessionRow, 'new');
    store.setAgentSessionStatus(sessionRow, 'ended', now());
    store.recordRotation(sessionRow, 'new', now());
    app.publishSession({ state: 'ready' });
    const session = store.createAgentSession({ logical: 'main', kind: 'claude', agentName: 'heya-app-dev', cwd: home, tokenHash: randomBytes(32).toString('hex') }, now());
    store.setAgentSessionStatus(session.id, 'active', now());
  } else if (text === '演示任务') {
    store.createAgentTask({ title: '演示任务', cwd: home, kind: 'claude', model: null, effort: null, outlet: 'app' },
      id => taskPrompt(id, '检查演示环境，完成后回报结果。'), now());
  } else return false;
  return true;
}

// Driven by the server loop rather than detached timers, so stop/close and
// shutdown cannot leave a delayed report behind.
export function taskDemo(store: Store, home: string, now = Date.now) {
  const taskProgress: NonNullable<AppChannelOptions['taskProgress']> = {
    taskStep: logical => {
      const task = store.agentTask(Number(logical.slice(5)));
      const request = store.inFlightAgentRequests(logical)[0] ?? store.queuedAgentRequests(logical)[0];
      return task?.status === 'running' && request
        ? { summary: request.origin === 'owner' ? '处理老板直接发来的话' : '检查演示环境', at: request.createdAt } : null;
    },
  };
  const taskAction: NonNullable<AppChannelOptions['taskAction']> = async (id, action) => {
    const task = store.agentTask(id);
    if (!task) return undefined;
    if ((action === 'stop' ? ['stopping', 'stopped'] : ['closing', 'closed']).includes(task.status)) return { status: task.status };
    if (!['running', 'idle'].includes(task.status)) return { status: task.status, error: 'task-state' };
    const logical = taskLogical(id), status = action === 'stop' ? 'stopped' : 'closed';
    store.transaction(() => {
      store.enqueueAgentRequest({ requestId: `task-${status}-by-owner:${id}`, logical: 'main', destination: task.outlet,
        replyTo: logical, content: `[heya 任务 #${id} 已被老板${action === 'stop' ? '停止' : '关闭'}] ${task.title}` }, now());
      store.voidAgentApprovals(logical); store.voidAgentQuestions(logical);
      store.abandonAgentRequests(logical, now());
      const session = store.currentAgentSession(logical);
      if (session) store.setAgentSessionStatus(session.id, 'ended', now());
      store.setAgentTaskStatus(id, status, now());
    });
    return { status };
  };
  let reads = 0;
  const terminal: NonNullable<AppChannelOptions['terminal']> = {
    resolve: async logical => {
      if (logical === 'main') return store.currentAgentSession('main')?.agentName;
      const task = store.agentTask(Number(logical.slice(5)));
      return task && ['running', 'idle'].includes(task.status) ? logical : undefined;
    },
    read: async agent => `[${new Date(now()).toISOString()}] ${agent} · 演示终端\n目录：${home}\n假密钥：sk-ant-api03-demo-only-not-a-real-key\n画面刷新 #${++reads}`,
  };
  const answerDue = () => {
    for (const task of store.openAgentTasks()) {
      if (task.status !== 'running') continue;
      const logical = taskLogical(task.id);
      let session = store.currentAgentSession(logical);
      if (!session) {
        session = store.createAgentSession({ logical, kind: 'claude', agentName: `heya-app-dev-task-${task.id}`, cwd: home,
          tokenHash: randomBytes(32).toString('hex') }, now());
        store.setAgentSessionStatus(session.id, 'active', now());
      }
      for (const request of store.queuedAgentRequests(logical)) {
        store.transitionAgentRequests([request.requestId], 'sending', { batchId: `dev-${request.requestId}`, sessionRow: session.id }, now());
        store.transitionAgentRequests([request.requestId], 'sent', undefined, now());
      }
      for (const request of store.inFlightAgentRequests(logical)) {
        if (now() - request.createdAt < (request.origin === 'owner' ? 3000 : 5000)) continue;
        closeTurn(store, home, [request], logical, `dev-task-reply:${request.requestId}`,
          request.origin === 'owner' ? '已处理老板直接发来的话，演示检查完成。' : '演示环境检查完成，等待 heya 补充说明。', 'answered', now());
      }
      if (store.inFlightAgentRequests(logical).length) store.setAgentTaskStatus(task.id, 'running', now());
    }
  };
  return { taskAction, taskProgress, terminal, answerDue };
}

export function seedDemoMemory(store: Store, now = Date.now()): void {
  if (store.cards(true).length) return;
  store.addCard('preference', '演示偏好', '演示老板喜欢简洁的进度回报。', now, '汇报工作进度时');
  store.addCard('fact', '演示环境', '这是独立的 App 联调环境，不连接真实模型。', now);
  const archived = store.addCard('event', '演示旧事项', '旧的演示事项已结束，可在归档区恢复。', now);
  store.archiveCard(archived, now);
}
