import { insertApproval } from '../store/approvals.ts';
import type { Store } from '../store/index.ts';
import { triageCursor } from '../store/triage.ts';
import type { DutyPeer } from './duty-peer.ts';
import type { GitHubSource } from './github.ts';

const MINUTE = 60_000;
const COMMAND = 'watch:triage-duty-command:';
const STALE = 'watch:triage-duty-stale:';
export function requestDutyChange(store: Store, name: string, outlet: string, now: number): string {
  return store.transaction(() => {
    const approval = insertApproval(store, COMMAND + crypto.randomUUID(), 'triage-duty', { name }, outlet, 10 * MINUTE, now,
    () => `将 GitHub 事件值班电脑换成 ${name}？若旧电脑失联，本机接班时会使用最后一次同步的记录。`,
    { summary: `将 GitHub 事件值班电脑换成 ${name}` });
    store.metadata(`triage:duty-request:${approval.id}`, name);
    return approval.id;
  });
}

export function dutyMonitor(store: Store, peer: DutyPeer, source: GitHubSource, staleMinutes: number, outlet: string, now: () => number) {
  const boot = now();
  let checkAt = 0;
  let contactEpoch: number | undefined, contact = 0;
  const currentContact = () => {
    const duty = peer.status();
    const row = peer.peers().find(row => row.id === duty?.computer);
    if (duty?.epoch !== contactEpoch) { contactEpoch = duty?.epoch; contact = 0; }
    if (duty && duty.computer !== peer.self) {
      const key = `triage:seen:${duty.computer}`;
      const saved = Number(store.readMetadata(key) ?? 0);
      contact = Math.max(contact, saved, row?.lastHeard ?? 0, row?.lastOk ?? 0, duty.at, peer.lastSync(duty) ?? 0);
      if (contact > saved) store.metadata(key, contact);
    }
    return { duty, name: row?.name ?? duty?.computer, seen: contact };
  };
  return async () => {
    const at = now();
    for (const row of store.prepare("SELECT id,callId FROM approvals WHERE status='approved' AND callId LIKE ?").all(COMMAND + '%')) {
      const id = String(row.id);
      const name = store.readMetadata(`triage:duty-request:${id}`);
      const approval = store.approval(id);
      if (!approval || approval.expiresAt <= at || typeof name !== 'string') continue;
      const target = peer.resolve(name), duty = peer.status();
      store.metadata(`triage:duty-request:${id}`, null);
      const result = target && duty ? await peer.change(target, duty.epoch) : { ok: false, message: '找不到指定电脑或当前值班电脑。' };
      store.metadata(`triage:duty-result:${id}`, result);
    }
    const existing = store.readMetadata('triage:stale-card') as { id: string; epoch: number; seen: number } | undefined;
    const { duty, name, seen } = currentContact();
    if (existing && (!duty || duty.computer === peer.self || duty.epoch !== existing.epoch || seen > existing.seen)) {
      store.voidAgentQuestion(existing.id, at);
      store.metadata('triage:stale-card', null);
      checkAt = 0;
    } else if (existing && duty) {
      const answer = store.agentQuestion(existing.id)?.answers[0];
      if (answer?.done && answer.selected[0] === 0 && !store.readMetadata(`triage:stale-used:${existing.id}`)) {
        store.metadata(`triage:stale-used:${existing.id}`, true);
        const result = await peer.change(peer.self, existing.epoch);
        store.writeOutbox(`triage:duty:${existing.id}`, { to: outlet, content: result.message, replyTo: `question:${existing.id}:0`, chunk: 0, chunks: 1 }, now(), 'notice');
      }
      return;
    }
    if (at < checkAt) return;
    checkAt = at + 10 * MINUTE;
    if (!duty || duty.computer === peer.self || at - (seen || boot) <= staleMinutes * MINUTE) return;
    const cursor = triageCursor(store, 'search', seen || boot);
    let count: number | undefined;
    try { count = await source.backlog(cursor.since); } catch { /* Show the stale alert even if GitHub is unavailable. */ }
    const fresh = currentContact();
    if (fresh.duty?.epoch !== duty.epoch || fresh.duty.computer !== duty.computer || fresh.seen !== seen) return;
    const epoch = duty.epoch, hours = Math.floor((at - (seen || boot)) / (60 * MINUTE));
    store.transaction(() => {
      const card = store.createAgentQuestion({ callId: STALE + epoch + ':' + at, logical: 'triage:duty', destination: outlet, kind: 'ask',
        questions: [{ question: `${name} 掉线 ${hours} 小时，GitHub 事件${count === undefined ? '积压数量未核实' : `积了 ${count} 件`}，要不要换本机值班？`,
          options: [{ label: '换本机值班' }, { label: '先不换' }], multiSelect: false }] }, 168 * 60 * MINUTE, at);
      store.metadata('triage:stale-card', { id: card.id, epoch, seen });
    });
  };
}
