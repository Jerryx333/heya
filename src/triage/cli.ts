import { jevRetryAt } from './jev.ts';
import { defaultOutlet } from '../channels/outlet.ts';
import { setTimeout as delay } from 'node:timers/promises';
import { requestDutyChange } from './duty-watch.ts';
import { dutyRole, savedDuty } from './duty.ts';
import { hostname } from 'node:os';
import { readActiveCloudIdentity } from '../cloud/identity.ts';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { askHookSocket } from '../agent/hook-socket.ts';
import { readConfig } from '../config/index.ts';
import { localDate } from '../review/parse.ts';
import { redact } from '../security/redact.ts';
import { Store } from '../store/index.ts';
import { GitHubSource } from './github.ts';
import { jevClassifier } from './jev.ts';
import { githubRead, registerTriageSecrets, triageFiles, triageKey, triagePaused } from './start.ts';
import { TriageWatcher } from './watch.ts';

export async function triageCli(home: string, args: string[]): Promise<number> {
  const [op, ...rest] = args;
  const print = (value: unknown) => console.log(redact(JSON.stringify(value)));
  if (op === 'propose') {
    const token = process.env.HEYA_AGENT_TOKEN, [kind, ...flags] = rest;
    const payload: Record<string, unknown> = { kind };
    if (!token || !['merge', 'review', 'reply'].includes(kind)) throw new Error('需要来源任务会话和有效提议类型');
    for (let i = 0; i < flags.length; i++) {
      const flag = flags[i];
      if (flag === '--close' && kind === 'reply') { payload.close = true; continue; }
      const value = flags[++i];
      if (!value || value.startsWith('--')) throw new Error('提议参数缺值');
      if (flag === '--pr' && kind !== 'reply' && /^[1-9]\d*$/.test(value)) payload.pr = Number(value);
      else if (flag === '--why' && kind === 'merge') payload.body = value;
      else if (flag === '--body-file' && kind !== 'merge') {
        try { payload.body = readFileSync(value, 'utf8'); } catch { throw new Error('无法读取提议正文'); }
      } else throw new Error('提议参数无效');
    }
    const result = await askHookSocket(home, { v: 1, op: 'triage.propose', token, payload }, 20_000);
    print(result ?? { error: '后台不可达' });
    return result?.ok === true ? 0 : 1;
  }
  const files = triageFiles(home);
  if (op === 'pause' || op === 'resume' || op === 'poll') {
    mkdirSync(files.dir, { recursive: true, mode: 0o700 });
    writeFileSync(op === 'poll' ? files.poll : files.pause, JSON.stringify({ paused: op === 'pause', at: Date.now() }), { mode: 0o600 });
    return 0;
  }
  if (!['status', 'log', 'try', 'duty'].includes(op)) throw new Error('Usage: heya triage status|log|pause|resume|try|poll|propose|duty');
  const config = readConfig(home), settings = config.triage;
  if (!settings) { print({ enabled: false }); return op === 'try' || op === 'duty' ? 1 : 0; }
  const store = new Store(join(home, 'heya.db'));
  const now = Date.now, timezone = config.timezone ?? 'UTC';
  const outlet = config.app ? 'app' : defaultOutlet(config.discord);
  store.setEventOutlets(config.discord);
  try {
    if (op === 'duty') {
      const [name] = rest;
      if (rest.length !== 1 || !name.trim() || name.length > 256) throw new Error('Usage: heya triage duty <电脑名>');
      if (config.agent?.runtime !== 'hc' || !readActiveCloudIdentity(join(home, 'cloud.json'))) throw new Error('换班需要已连接账号的 hc 后台');
      const id = requestDutyChange(store, name, outlet, now());
      console.log('换班请求已发给老板审批。');
      const approval = store.approval(id)!;
      while (now() < approval.expiresAt + 30_000) {
        const result = store.readMetadata(`triage:duty-result:${id}`) as { ok: boolean; message: string } | undefined;
        if (result) { print(result); return result.ok ? 0 : 1; }
        if (['rejected', 'expired'].includes(store.approval(id)?.status ?? '')) break;
        await delay(500);
      }
      print({ error: '换班审批未完成，请查看当前值班状态' });
      return 1;
    }
    if (op === 'status') {
      const today = localDate(now(), timezone);
      const taskCount = store.prepare("SELECT updatedAt FROM triage_events WHERE updatedAt>? AND json_extract(outcome,'$.kind')='task'").all(now() - 26 * 3_600_000)
        .filter(row => localDate(Number(row.updatedAt), timezone) === today).length;
      const samples = store.prepare('SELECT at,ms FROM triage_jev_calls WHERE at>? ORDER BY ms').all(now() - 26 * 3_600_000)
        .filter(row => localDate(Number(row.at), timezone) === today);
      const middle = Math.floor(samples.length / 2);
      const pollStatus = (stream: 'search' | 'ci') => {
        const saved = store.readMetadata(`triage:${stream}`);
        return typeof saved === 'string' ? JSON.parse(saved) : saved;
      };
      print({ duty: savedDuty(store) ?? { name: settings.duty.default, epoch: 0 }, enabled: config.agent?.runtime === 'hc', paused: triagePaused(home), search: pollStatus('search'), ci: pollStatus('ci'),
        states: store.prepare('SELECT state,count(*) AS count FROM triage_events GROUP BY state').all(),
        tasksToday: taskCount, tasksPerDay: settings.policy.limits.tasksPerDay, jevCallsToday: samples.length,
        jevMedianMs: samples.length ? (Number(samples[middle].ms) + Number(samples[Math.floor((samples.length - 1) / 2)].ms)) / 2 : null,
        jevCircuitOpen: store.readMetadata('triage:jev-auth') === true || jevRetryAt(store) > 0,
        jevRetryAt: jevRetryAt(store) || null });
    } else if (op === 'log') {
      const n = rest[0] === undefined ? 20 : Number(rest[0]);
      if (!Number.isSafeInteger(n) || n < 1 || n > 1000) throw new Error('无效条数（1–1000）');
      for (const { url, category, confidence, jevMs, outcome, state } of store.triageRecent(n))
        print({ url, category, confidence, jevMs, outcome, state });
    } else {
      if (!rest[0] || rest.length !== 1) throw new Error('Usage: heya triage try <GitHub 链接>');
      const name = hostname().replace(/\.local$/, '');
      const identity = readActiveCloudIdentity(join(home, 'cloud.json'));
      const self = identity?.device ?? name;
      if (!dutyRole(store, self, name === settings.duty.default ? self : settings.duty.default).shouldPoll(now()))
        throw new Error('请在值班电脑上试跑');
      registerTriageSecrets();
      const source = new GitHubSource({ gh: githubRead(), owner: settings.policy.owner, ciActiveDays: settings.ciActiveDays, now });
      const event = await source.fetchOne(rest[0]);
      if (event.repoOwner.toLowerCase() !== settings.policy.owner.toLowerCase() || event.repoFork) throw new Error('试跑只接受自有非 fork 仓库');
      const watcher = new TriageWatcher({ store, source, classify: jevClassifier({ fetch, key: triageKey, now }), policy: settings.policy,
        now, log: () => {}, paused: () => false, timezone, outlet, timeoutMs: settings.timeoutMs,
        cardTtlMs: settings.cardTtlHours * 3_600_000, pollSeconds: settings.pollSeconds, ciPollSeconds: settings.ciPollSeconds,
        cwd: async () => { throw new Error('Trial cannot open tasks'); }, startTask: () => ({ error: 'trial' }), sendToTask: () => false,
        draft: async () => undefined, gh: async () => { throw new Error('Trial cannot publish'); } });
      const proposal = await watcher.trial(event);
      print(proposal ? { id: proposal.id, trial: true } : { error: '试跑暂不可用' });
      if (!proposal) return 1;
    }
    return 0;
  } finally { store.close(); }
}
