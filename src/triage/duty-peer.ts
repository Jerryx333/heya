import { PeerError } from '../computers/peer.ts';
import type { ComputerRow } from '../computers/directory.ts';
import type { PeerReply } from '../computers/routes.ts';
import type { Store } from '../store/index.ts';
import { dutySnapshot, importDutySnapshot, type DutySnapshot } from '../store/triage-duty.ts';
import { adoptDuty, dutyRole, savedDuty, validDuty, type Duty, type PollerRole } from './duty.ts';

export const MIRROR = '/api/computer/triage/mirror';
export const HANDOVER = '/api/computer/triage/handover';
const MINUTE = 60_000;
type Link = {
  self: string; name: string; aliases?: string[]; list(): ComputerRow[];
  post(id: string, path: string, body: object): Promise<PeerReply>;
};
const uint = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;

function validSnapshot(value: unknown): value is DutySnapshot {
  if (!value || typeof value !== 'object') return false;
  const { duty, seq, at, started, cursors, events } = value as DutySnapshot;
  return validDuty(duty) && uint(seq) && uint(at) && (started === undefined || uint(started)) &&
    !!cursors && typeof cursors === 'object' && !Array.isArray(cursors) &&
    Object.entries(cursors).every(([k, v]) => ['ci', 'search'].includes(k) && uint(v)) &&
    Array.isArray(events) && events.every(e => e && typeof e.key === 'string' && /^(?:issue|pr|ci):[\w.-]+\/[\w.-]+[#:][\w:-]+$/.test(e.key) &&
      ['claimed', 'done'].includes(e.state) && (e.taskId === undefined || uint(e.taskId)) && (e.proposalId === undefined || uint(e.proposalId)));
}
const ok = (body: unknown = {}): PeerReply => ({ status: 200, body });
const conflict = (): PeerReply => ({ status: 409, body: { error: 'duty-changed' } });

export class DutyPeer {
  private readonly store: Store;
  private readonly link: Link;
  private readonly defaultName: string;
  private readonly now: () => number;
  private readonly boot: number;
  private ready = false;
  private retryAt = 0;
  private changing = false;
  private syncing?: Promise<void>;

  constructor(store: Store, link: Link, defaultName: string, now: () => number) {
    this.store = store;
    this.link = link;
    this.defaultName = defaultName;
    this.now = now;
    this.boot = now();
  }

  get self() { return this.link.self; }
  peers() { return this.link.list().filter(row => row.mode === 'peer'); }
  // Mirrors go only to computers whose status says they keep a duty: one without
  // triage configured has no mirror route, and posting every 15 s filled its log with 404s.
  private mirrorPeers() { return this.peers().filter(row => row.reading?.status.triageDuty !== undefined); }
  resolve(name: string): string | undefined {
    if (name === this.self) return this.self;
    const ids = this.peers().filter(row => row.id === name || row.name === name || row.reading?.status.name === name).map(row => row.id);
    if (name === this.link.name || this.link.aliases?.includes(name)) ids.push(this.self);
    return ids.length === 1 ? ids[0] : undefined;
  }

  status(): Duty | undefined {
    const kept = savedDuty(this.store);
    if (kept) return kept;
    const computer = this.resolve(this.defaultName);
    return computer ? { computer, epoch: 0, at: 0 } : undefined;
  }

  learn(duty: unknown): void {
    if (validDuty(duty) && duty.epoch > 0) this.store.transaction(() => {
      const before = this.status();
      if (!adoptDuty(this.store, duty)) return;
      this.retryAt = 0;
      if (before) this.store.metadata('triage:previous', before);
      if (duty.computer !== this.self && (before?.computer === this.self || this.store.readMetadata('triage:recover')))
        this.store.metadata('triage:recover', duty.epoch);
    });
  }

  role: PollerRole = {
    describe: () => this.status()?.computer ?? this.defaultName,
    shouldPoll: now => {
      const duty = this.status();
      if (!duty || !dutyRole(this.store, this.self, duty.computer).shouldPoll(now)) return false;
      if (duty.epoch > 0 && this.store.readMetadata('triage:ready') !== duty.epoch) return false;
      this.ready ||= now - this.boot >= MINUTE ||
        (this.peers().length > 0 && this.peers().every(row => row.lastOk !== undefined && row.lastOk >= this.boot));
      return this.ready;
    },
  };

  lastSync(duty: Duty): number | undefined {
    const row = this.store.prepare('SELECT at FROM triage_mirror WHERE peer=? AND epoch=?').get(duty.computer, duty.epoch);
    return row && Number(row.at);
  }

  mirror(from: string, body: unknown): PeerReply {
    if (!body || typeof body !== 'object') return conflict();
    const { snapshot, recovery } = body as { snapshot?: unknown; recovery?: unknown };
    const current = this.status();
    if (!current || !validSnapshot(snapshot) || snapshot.duty.epoch !== current.epoch || snapshot.duty.computer !== current.computer) return conflict();
    if (recovery === true ? current.computer !== this.self || from === this.self : current.computer !== from || from === this.self) return conflict();
    const previous = this.store.readMetadata('triage:previous') as Duty | undefined;
    if (recovery === true && (previous?.computer !== from || previous.epoch >= current.epoch)) return conflict();
    this.store.transaction(() => {
      const old = this.store.prepare('SELECT seq FROM triage_mirror WHERE peer=? AND epoch=?').get(from, current.epoch);
      if (recovery === true || !old || snapshot.seq >= Number(old.seq))
        importDutySnapshot(this.store, from, snapshot, recovery === true ? 'recovery' : 'mirror', this.now());
    });
    return ok({ seq: snapshot.seq });
  }

  sync(): Promise<void> {
    this.syncing ??= this.sendMirrors().finally(() => { this.syncing = undefined; });
    return this.syncing;
  }

  private async sendMirrors(): Promise<void> {
    const duty = this.status();
    if (!duty) return;
    const store = this.store, now = this.now();
    if (duty.computer !== this.self) {
      if (now < this.retryAt) return;
      this.retryAt = now + MINUTE;
      const handover = store.readMetadata('triage:handover') as Duty | undefined;
      if (handover?.epoch === duty.epoch && handover.computer === duty.computer) {
        await this.transfer(duty).then(reply => {
          if (reply.status === 200) store.metadata('triage:handover', null);
        }, () => {});
      } else if (store.readMetadata('triage:recover') === duty.epoch) {
        const snapshot = dutySnapshot(store, duty, 0, now, true);
        try {
          const reply = await this.link.post(duty.computer, MIRROR, { snapshot, recovery: true });
          if (reply.status === 200 && store.readMetadata('triage:recover') === duty.epoch) store.metadata('triage:recover', null);
        } catch { /* Retry when the new duty computer can be reached. */ }
      }
      return;
    }
    if (!this.role.shouldPoll(now)) return;
    await Promise.all(this.mirrorPeers().map(async ({ id }) => {
      const row = store.prepare('SELECT seq FROM triage_mirror_sent WHERE peer=? AND epoch=?').get(id, duty.epoch);
      const snapshot = dutySnapshot(store, duty, Number(row?.seq ?? 0), now);
      try {
        const reply = await this.link.post(id, MIRROR, { snapshot });
        if (reply.status === 200) store.prepare(`INSERT INTO triage_mirror_sent VALUES (?,?,?)
          ON CONFLICT(peer,epoch) DO UPDATE SET seq=max(seq,excluded.seq)`).run(id, duty.epoch, snapshot.seq);
      } catch { /* The next snapshot includes every unacknowledged change. */ }
    }));
  }

  private transfer(duty: Duty): Promise<PeerReply> {
    return this.link.post(duty.computer, HANDOVER, { snapshot: dutySnapshot(this.store, duty, 0, this.now()), previous: duty.epoch - 1 });
  }

  async handover(from: string, body: unknown): Promise<PeerReply> {
    if (!body || typeof body !== 'object') return conflict();
    const { to, epoch, snapshot, previous, request } = body as Record<string, unknown>;
    const current = this.status();
    if (!current) return conflict();
    if (request === true) {
      if (!this.peers().some(row => row.id === from) || from === this.self || to !== this.self || epoch !== current.epoch) return conflict();
      const result = await this.change(this.self, current.epoch, false);
      return ok(result);
    }
    if (validSnapshot(snapshot)) {
      const next = snapshot.duty;
      // Status can arrive before the transfer. The sender must still be the previous duty computer.
      const old = this.store.readMetadata('triage:previous') as Duty | undefined;
      if (next.computer !== this.self || previous !== next.epoch - 1 ||
        ![current, old].some(d => d?.computer === from && d.epoch === previous) || current.epoch > next.epoch ||
        (current.epoch === next.epoch && current.computer !== this.self)) return conflict();
      this.store.transaction(() => {
        if (this.store.readMetadata('triage:ready') === next.epoch) return;
        this.store.metadata('triage:previous', current.epoch === previous ? current : old);
        importDutySnapshot(this.store, from, snapshot, 'handover', this.now());
        adoptDuty(this.store, next);
        this.store.metadata('triage:ready', next.epoch);
      });
      return ok();
    }
    if (typeof to !== 'string' || !uint(epoch) || !this.peers().some(row => row.id === to)) return conflict();
    if (current.computer === to && current.epoch === epoch + 1 &&
        (this.store.readMetadata('triage:handover') as Duty | undefined)?.epoch === current.epoch)
      return ok(dutySnapshot(this.store, current, 0, this.now()));
    if (current.computer !== this.self || current.epoch !== epoch || !this.role.shouldPoll(this.now())) return conflict();
    const next = { computer: to, epoch: epoch + 1, at: this.now() };
    return this.store.transaction(() => {
      adoptDuty(this.store, next);
      this.store.metadata('triage:handover', next);
      this.retryAt = 0;
      return ok(dutySnapshot(this.store, next, 0, this.now()));
    });
  }

  async change(to: string, epoch: number, allowOffline = true): Promise<{ ok: boolean; message: string }> {
    const current = this.status();
    if (!current || current.epoch !== epoch || this.changing) return { ok: false, message: '值班状态已变，请重新查看。' };
    if (current.computer === to) return { ok: true, message: '这台电脑已在值班。' };
    this.changing = true;
    try {
      if (to !== this.self) {
        if (current.computer === this.self) {
          const reply = await this.handover(this.self, { to, epoch });
          if (reply.status === 200 && validSnapshot(reply.body) && (await this.transfer(reply.body.duty)).status === 200) {
            this.store.metadata('triage:handover', null);
            return { ok: true, message: '已换班。' };
          }
          return { ok: false, message: '新值班电脑尚未确认交接。' };
        }
        const reply = await this.link.post(to, HANDOVER, { to, epoch, request: true });
        if (reply.status === 200) return reply.body as { ok: boolean; message: string };
        return { ok: false, message: '目标电脑未接受换班。' };
      }

      let reply: PeerReply | undefined;
      try { reply = await this.link.post(current.computer, HANDOVER, { to, epoch }); }
      catch (error) {
        if ((error instanceof PeerError && ['invalid', 'too-large', 'stopped', 'aborted'].includes(error.code)) || error instanceof SyntaxError)
          return { ok: false, message: '旧值班电脑没有返回有效交接记录。' };
      }
      if (reply?.status === 200 && validSnapshot(reply.body) && reply.body.duty.computer === to && reply.body.duty.epoch === epoch + 1) {
        if ((await this.handover(current.computer, { snapshot: reply.body, previous: epoch })).status === 200)
          return { ok: true, message: '已换班，已导入旧值班电脑的游标和事件名单。' };
      }
      const learned = this.status();
      if (learned?.computer === to && learned.epoch === epoch + 1)
        return { ok: false, message: '旧值班电脑已确认换班，正在等它补发交接记录。' };
      if (reply || !allowOffline || learned?.epoch !== epoch) return { ok: false, message: '换班未确认，请重新查看值班状态。' };
      const last = this.lastSync(current);
      this.store.transaction(() => {
        this.store.metadata('triage:previous', current);
        adoptDuty(this.store, { computer: to, epoch: epoch + 1, at: this.now() });
        this.store.metadata('triage:ready', epoch + 1);
      });
      return { ok: true, message: `已用本机镜像换班。旧值班机最后一次同步在 ${last === undefined ? '未知时间' : new Date(last).toISOString()}，之后它若还处理过事件，可能重复开单。` };
    } catch {
      return { ok: false, message: '交接连接中断，请重新查看值班状态。' };
    } finally { this.changing = false; }
  }
}
