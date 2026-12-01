import { canSend, compatibility, type Compatibility } from './compatibility.ts';
// The owner's other computers as this heya knows them (docs/design/computers.md「模块」):
// every host device of the cloud account but this one, from the roster the relay
// service writes (cloud-roster.json). Each is polled for its status every 15 s over
// /v3/peer; readings live in memory only. The X25519 key the relay lists for a
// computer the first time is pinned (computers/known.json): a later different key
// stops talking to it until the owner removes the pin.
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { atomicWritePrivate } from '../store/atomic.ts';
import { readRosterFile } from '../relay/roster-file.ts';
import { readActiveCloudIdentity, signWith, type CloudIdentity } from '../cloud/identity.ts';
import { PeerError, PeerSession, type PeerKey, type Signer, type Socket } from './peer.ts';
import type { Offer } from '../models/types.ts';
import type { ComputerId, ComputerStatus, Reading } from './types.ts';
import { isQuiet } from './where.ts';

export type Mode = 'peer' | 'ssh' | 'off';
// $HEYA_HOME/computers/settings.json; every field optional.
export type ComputerSettings = { enabled?: boolean; capacity?: number; mode?: Record<string, Mode> };
// A reading kept through failed pulls this long (as placement's STALE_MS): older says nothing of now.
const READING_KEEP_MS = 45_000;
// Relay node choice: each node timed with one status pull this long at most, timed again this often.
const PROBE_MS = 8_000;
// A node that opened (its handshake is through) but whose status pull has not answered within this
// is used anyway: a hanging node elsewhere must not hold the working one.
const PROBE_GRACE_MS = 250;
const RECHECK_MS = 10 * 60_000;
const OLD_SESSION_GRACE_MS = 120_000;
// After a failed pull, try again this soon rather than at the next 15 s tick. A few times
// only: a computer that is off, or an old heya, must not be asked twice a second all day. Counted
// per computer: one that was off for days must not use up the retries of one that is just slow.
const RETRY_MS = 2_000;
const MAX_RETRIES = 3;
export const settingsDir = (home: string) => join(home, 'computers');

export function readSettings(home: string): ComputerSettings {
  try {
    const v = JSON.parse(readFileSync(join(settingsDir(home), 'settings.json'), 'utf8')) as ComputerSettings;
    const out: ComputerSettings = {};
    if (typeof v.enabled === 'boolean') out.enabled = v.enabled;
    if (Number.isInteger(v.capacity) && v.capacity! >= 0 && v.capacity! <= 16) out.capacity = v.capacity;
    if (v.mode && typeof v.mode === 'object') out.mode = Object.fromEntries(Object.entries(v.mode).filter(([, m]) => m === 'peer' || m === 'ssh' || m === 'off'));
    return out;
  } catch { return {}; }
}

export type KnownComputer = { id: ComputerId; name: string; key: string };
// Host devices of the account but this one, not revoked; the latest roster of any node wins per device.
export function rosterComputers(home: string, self: string): KnownComputer[] {
  const file = readRosterFile(home);
  if (!file || file.device !== self) return [];
  const seen = new Map<string, { name: string; key: string; revoked: boolean; at: number }>();
  for (const node of Object.values(file.nodes)) {
    for (const d of node.devices) {
      if (d.kind !== 'host' || d.id === self) continue;
      const before = seen.get(d.id);
      // Revoked on any node is revoked (connector.ts: any node saying so is enough).
      if (!before || node.at > before.at) seen.set(d.id, { name: d.name, key: d.key, revoked: d.revoked || !!before?.revoked, at: node.at });
      else if (d.revoked) before.revoked = true;
    }
  }
  return [...seen].filter(([, v]) => !v.revoked).map(([id, v]) => ({ id, name: v.name, key: v.key }));
}

// The repos under ~/code (one or two levels) and the commit each is on, read from.git
// without a subprocess. For placement: a code task goes where its repo is.
export function codeRepos(root: string): { name: string; head: string }[] {
  const out: { name: string; head: string }[] = [];
  const head = (dir: string): string | undefined => {
    try {
      const text = readFileSync(join(dir, '.git', 'HEAD'), 'utf8').trim();
      const ref = /^ref: (refs\/[\w./-]+)$/.exec(text)?.[1];
      if (!ref) return /^[0-9a-f]{40}$/.test(text) ? text : undefined;
      try { return readFileSync(join(dir, '.git', ref), 'utf8').trim(); } catch { /* packed */ }
      const packed = readFileSync(join(dir, '.git', 'packed-refs'), 'utf8');
      return new RegExp(`^([0-9a-f]{40}) ${ref.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'm').exec(packed)?.[1];
    } catch { return undefined; }
  };
  const isDir = (p: string) => { try { return statSync(p).isDirectory(); } catch { return false; } };
  let top: string[] = [];
  try { top = readdirSync(root); } catch { return out; }
  for (const a of top) {
    if (a.startsWith('.')) continue;
    const dir = join(root, a);
    if (!isDir(dir)) continue;
    const h = existsSync(join(dir, '.git')) ? head(dir) : undefined;
    if (h) { out.push({ name: a, head: h }); continue; }
    let inner: string[] = [];
    try { inner = readdirSync(dir); } catch { continue; }
    for (const b of inner) {
      if (b.startsWith('.') || !isDir(join(dir, b)) || !existsSync(join(dir, b, '.git'))) continue;
      const h2 = head(join(dir, b));
      if (h2) out.push({ name: `${a}/${b}`, head: h2 });
    }
  }
  return out;
}

// `lastOk`: when a status pull last succeeded; `lastHeard`: when this computer last signed a request
// to us. Either says it is alive; only the pull says the readings are fresh.
export type ComputerRow = { id: ComputerId; name: string; mode: Mode; compatibility?: Compatibility; reading?: Reading; error?: string; lastOk?: number; lastHeard?: number; offers?: Offer[]; offerRev?: string;
  providersRev?: string; providerSyncError?: string };

export class ComputerProtocolError extends PeerError {
  readonly result: Exclude<Compatibility, 'compatible'>;
  constructor(result: Exclude<Compatibility, 'compatible'>) { super('computer-protocol'); this.result = result; }
}

export type DirectoryDeps = {
  protocolRange?: { protocol: number; minProtocol: number };
  onQuiet?: (peer: string) => void;
  onRecovered?: (peer: string) => void;
  onStatus?(status: ComputerStatus, peer: string): void;
  home: string; now: () => number;
  dial?: (url: string) => Socket;
  identity?: () => CloudIdentity | undefined;
  log?: (line: string) => void;
  // Early retry after a failed pull (RETRY_MS by default); tests scale it.
  retryMs?: number;
  // How long one relay node's status probe may take (PROBE_MS by default); tests scale it.
  probeMs?: number;
  providers?: (peer: string, status: ComputerStatus, session: PeerSession, lastRev?: string) => Promise<string | undefined>;
};

export class Directory {
  private readonly rows = new Map<ComputerId, ComputerRow>();
  private readonly sessions = new Map<ComputerId, PeerSession>();
  // Handshaken connections whose status probe is still out: they are not this computer's session yet,
  // so stop must close them from here, at once.
  private readonly probing = new Set<PeerSession>();
  // Opens in flight, one per computer: callers at once share it, so no socket goes untracked.
  private readonly opening = new Map<ComputerId, Promise<PeerSession>>();
  // Which relay node each computer's session went through, and when that was last timed.
  private readonly chosen = new Map<ComputerId, { node: string; at: number }>();
  // Sessions a recheck replaced, closing after a grace: stop closes them too (codex-sol review).
  private readonly retiring = new Map<PeerSession, NodeJS.Timeout>();
  // After stop nothing opens; a socket left open kept the stopped daemon from exiting.
  private stopped = false;
  private timer?: NodeJS.Timeout;
  private retry?: NodeJS.Timeout;
  // Early retries left per computer, filled on a failed pull and cleared by that computer's next
  // good pull; 0 means used up until it answers again.
  private readonly retries = new Map<ComputerId, number>();
  private busy = false;
  // What was last logged as quiet, so entering and leaving it is said once.
  private readonly quiet = new Map<ComputerId, boolean>();
  // The last offers pull error per computer: kept apart from the status error, so a failing offers
  // request neither uses the status retry nor makes a good status pull look failed.
  private readonly offerErrors = new Map<ComputerId, string>();
  private readonly deps: DirectoryDeps;
  constructor(deps: DirectoryDeps) { this.deps = deps; }

  private identity(): CloudIdentity | undefined {
    try { return (this.deps.identity ?? (() => readActiveCloudIdentity(join(this.deps.home, 'cloud.json'))))(); } catch { return undefined; }
  }

  start(intervalMs = 15_000): void {
    this.stopped = false;
    void this.refresh();
    this.timer = setInterval(() => { void this.refresh(); }, intervalMs);
    this.timer.unref();
  }
  stop(): void {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    if (this.retry) clearTimeout(this.retry);
    this.retry = undefined;
    for (const s of this.sessions.values()) s.close();
    this.sessions.clear();
    // Connections whose handshake is through but whose status probe is still out are not in
    // `sessions` yet; close them too, now.
    for (const s of this.probing) s.close();
    this.probing.clear();
    for (const [s, timer] of this.retiring) { clearTimeout(timer); s.close(); }
    this.retiring.clear();
    this.quiet.clear();
    this.retries.clear();
    this.offerErrors.clear();
  }

  // Any request the peer signed and this computer verified says it is alive, even when the status
  // pull is late (: /api/computer/inbox carries state, reports and ledger calls). It is heard,
  // never a successful pull: the readings are still as old as they were.
  heard(id: ComputerId): void {
    // A stopped daemon says nothing and keeps nobody: no row, no log.
    if (this.stopped) return;
    const settings = readSettings(this.deps.home);
    // Turned off is off: a verified request must not build back a row refresh() just cleared.
    if (settings.enabled === false) return;
    const row = this.rows.get(id);
    // A verified request may arrive before this daemon's first poll: keep the computer known and heard.
    const known = row ? undefined : (() => {
      const self = this.identity();
      return self && !self.revoked ? rosterComputers(this.deps.home, self.device).find(c => c.id === id) : undefined;
    })();
    if (!row && !known) return;
    // The mode comes from the settings as they are now, for an existing row too: setting a computer
    // to ssh/off before the next refresh stops it counting as heard.
    const name = row?.name ?? known?.name;
    const mode = settings.mode?.[id] ?? (name !== undefined ? settings.mode?.[name] : undefined) ?? 'peer';
    if (mode !== 'peer') return;
    if (row && isQuiet(row, this.deps.now())) this.noteQuiet(id);
    if (row) row.lastHeard = this.deps.now();
    else this.rows.set(id, { id, name: known!.name, mode, lastHeard: this.deps.now() });
    this.noteQuiet(id);
  }

  // What the owner sees on the Computers page, and what placement reads.
  list(): ComputerRow[] {
    return [...this.rows.values()].map(row => ({ ...row, compatibility: this.compatibility(this.freshStatus(row.id)) }));
  }
  compatibility(status?: Parameters<typeof compatibility>[0]): Compatibility { return compatibility(status, this.deps.protocolRange); }
  freshStatus(id: string): ComputerStatus | undefined {
    const reading = this.rows.get(id)?.reading;
    const age = reading && this.deps.now() - reading.receivedAt;
    return reading && age !== undefined && age >= 0 && age <= READING_KEEP_MS ? reading.status : undefined;
  }

  private readonly sessionReadings = new WeakMap<PeerSession, Reading>();
  async checkedSession(id: string): Promise<{ session: PeerSession; status: ComputerStatus }> {
    const session = await this.session(id);
    let reading = this.sessionReadings.get(session);
    const age = reading && this.deps.now() - reading.receivedAt;
    if (!reading || age === undefined || age < 0 || age > READING_KEEP_MS) {
      const reply = await session.request('GET', '/api/computer/status', undefined, { timeoutMs: 10_000 });
      if (reply.status !== 200) throw new PeerError('status');
      const status = JSON.parse(reply.body.toString()) as ComputerStatus;
      reading = { status, receivedAt: this.deps.now() };
      this.sessionReadings.set(session, reading);
    }
    const result = this.compatibility(reading.status);
    if (result !== 'compatible') throw new ComputerProtocolError(result);
    return { session, status: reading.status };
  }
  readings(): Reading[] { return this.list().flatMap(row => row.mode === 'peer' && row.reading ? [row.reading] : []); }
  // The signing key a calling computer holds, for verifyPeer: roster host devices only.
  peerKey(device: string): PeerKey | undefined {
    const self = this.identity();
    if (!self || self.revoked) return undefined;
    const row = rosterComputers(this.deps.home, self.device).find(c => c.id === device);
    if (row) return { key: row.key, revoked: false };
    return undefined;
  }

  // 今天汇总单独执行本机开关；不改变既有配对、转交消息的验签行为。
  todayAllowed(device: string): boolean {
    const settings = readSettings(this.deps.home);
    if (settings.enabled === false) return false;
    const self = this.identity();
    const name = this.rows.get(device)?.name ?? (self && rosterComputers(this.deps.home, self.device).find(c => c.id === device)?.name);
    return (settings.mode?.[device] ?? (name ? settings.mode?.[name] : undefined) ?? 'peer') === 'peer';
  }
  providerAllowed(device: string): boolean {
    const peer = this.peerKey(device);
    if (!peer || peer.revoked || !this.todayAllowed(device) || this.rows.get(device)?.providerSyncError === 'key-changed') return false;
    const pin = this.pins()[device], key = this.sessions.get(device)?.hostKey;
    return !pin || !key || pin === key.toString('base64');
  }

  // A session to a computer, opened on first use and again after it closed.
  session(id: ComputerId): Promise<PeerSession> {
    if (this.stopped) return Promise.reject(new PeerError('stopped'));
    const open = this.sessions.get(id);
    if (open && !open.closed) return Promise.resolve(open);
    let opening = this.opening.get(id);
    if (!opening) {
      opening = this.open(id).finally(() => this.opening.delete(id));
      this.opening.set(id, opening);
    }
    return opening;
  }

  // Every relay node is tried at once and timed with one status pull; the quickest that is through carries
  // this computer's traffic (「先比较哪个中转比较快」: from Jakarta the cn node took 3–18 s a pull,
  // intl 0.05–0.12 s). None fixed ahead: the owner's two and a friend's in China each get the near one, and
  // recheck follows changes. A node whose handshake is through must not wait for its status probe:
  // it is a candidate the moment it opens and the grace starts, the first quick status answer still wins,
  // and one still probing after PROBE_GRACE_MS is taken anyway. A probe that finishes after its session was
  // chosen says nothing and never closes that session.
  private async open(id: ComputerId): Promise<PeerSession> {
    const self = this.identity();
    if (!self || self.revoked) throw new PeerError('no-account');
    const signer: Signer = { device: self.device, sign: signWith(self.deviceKey) };
    const pins = this.pins();
    const probeMs = this.deps.probeMs ?? PROBE_MS;
    type Opened = { node: string; session: PeerSession; ms: number; opened: number };
    return new Promise<PeerSession>((resolve, reject) => {
      if (!self.nodes.length) { reject(new PeerError('unreachable')); return; }
      const opened: Opened[] = [], errors: unknown[] = [];
      // Nodes reporting a changed key, by name: each is said once as the error arrives.
      const keyChanged = new Set<string>();
      // Nodes not finished yet: their handshake, or once through, their status probe.
      let waiting = self.nodes.length, settled = false, grace: NodeJS.Timeout | undefined;
      // The quickest node whose status pull answered; else the first that opened.
      const best = (): Opened | undefined =>
        opened.filter(item => Number.isFinite(item.ms)).sort((a, b) => a.ms - b.ms || a.opened - b.opened)[0] ?? opened[0];
      const choose = (candidate: Opened): void => {
        if (settled) return;
        settled = true;
        if (grace) clearTimeout(grace);
        grace = undefined;
        for (const item of opened) if (item !== candidate) { this.probing.delete(item.session); item.session.close(); }
        this.probing.delete(candidate.session);
        if (this.stopped) { candidate.session.close(); reject(new PeerError('stopped')); return; }
        if (!pins[id] && candidate.session.hostKey) this.pin(id, candidate.session.hostKey.toString('base64'));
        this.sessions.set(id, candidate.session);
        this.chosen.set(id, { node: candidate.node, at: this.deps.now() });
        this.deps.log?.(JSON.stringify({ event: 'computer-relay', computer: id.slice(0, 8), node: candidate.node,
          ms: { [candidate.node]: Number.isFinite(candidate.ms) ? candidate.ms : null } }));
        resolve(candidate.session);
      };
      const closeAll = (): void => {
        for (const item of opened) { this.probing.delete(item.session); item.session.close(); }
      };
      const last = (): void => {
        if (settled || waiting > 0) return;
        if (this.stopped) {
          settled = true;
          if (grace) clearTimeout(grace);
          closeAll();
          reject(new PeerError('stopped'));
          return;
        }
        const candidate = best();
        if (candidate) { choose(candidate); return; }
        settled = true;
        if (grace) clearTimeout(grace);
        // A changed key is not a node problem: say so over any other failure.
        const changed = errors.find(e => e instanceof PeerError && e.code === 'key-changed');
        const first = changed ?? errors[0];
        reject(first instanceof Error ? first : new PeerError('unreachable'));
      };
      const openedNode = (node: string, session: PeerSession, openedAt: number): void => {
        if (settled) { session.close(); waiting--; return; }
        if (this.stopped) { session.close(); waiting--; last(); return; }
        const candidate: Opened = { node, session, ms: Number.POSITIVE_INFINITY, opened: openedAt };
        opened.push(candidate);
        this.probing.add(session);
        // The handshake is through: a candidate now, and the grace starts without waiting for the probe.
        if (!grace) {
          grace = setTimeout(() => {
            grace = undefined;
            if (settled) return;
            const quickest = best();
            if (quickest) choose(quickest);
            else last();
          }, PROBE_GRACE_MS);
          grace.unref?.();
        }
        const started = Date.now();
        // The probe runs on its own; if another node answered 200 first, this answer only says nothing.
        void session.request('GET', '/api/computer/status', undefined, { timeoutMs: probeMs }).then(probe => {
          waiting--;
          if (settled) return;
          if (probe.status !== 200) { last(); return; }
          candidate.ms = Date.now() - started;
          choose(candidate);
        }, () => { waiting--; if (!settled) last(); });
      };
      const failed = (node: string, error: unknown): void => {
        waiting--;
        errors.push(error);
        // Logged as the error arrives, once per node, so a change found after another node was
        // chosen is still said.
        if (error instanceof PeerError && error.code === 'key-changed' && !keyChanged.has(node)) {
          keyChanged.add(node);
          const row = this.rows.get(id); if (row) row.providerSyncError = 'key-changed';
          this.deps.log?.(JSON.stringify({ event: 'computer-key-changed', computer: id.slice(0, 8), node, error: 'key-changed' }));
        }
        last();
      };
      for (const node of self.nodes) {
        const started = Date.now();
        try {
          PeerSession.open({ url: node.ws, device: id, ...(pins[id] ? { hostKey: Buffer.from(pins[id], 'base64') } : {}) }, signer,
            { ...(this.deps.dial ? { dial: this.deps.dial } : {}), now: Date.now }).then(session => {
            openedNode(node.id, session, Date.now() - started);
          }, error => failed(node.id, error));
        } catch (error) { failed(node.id, error); }
      }
    });
  }

  // Now and then the nodes are timed again; the old session closes a while after the new one takes over, so a
  // request in flight on it finishes.
  private async recheck(id: ComputerId): Promise<void> {
    const chosen = this.chosen.get(id);
    if (!chosen || this.deps.now() - chosen.at < RECHECK_MS || this.opening.has(id)) return;
    const old = this.sessions.get(id);
    this.chosen.set(id, { ...chosen, at: this.deps.now() });
    const opening = this.open(id).finally(() => this.opening.delete(id));
    this.opening.set(id, opening);
    try {
      const next = await opening;
      if (old && old !== next) {
        if (this.stopped) { old.close(); return; }
        const timer = setTimeout(() => { this.retiring.delete(old); old.close(); }, OLD_SESSION_GRACE_MS);
        timer.unref();
        this.retiring.set(old, timer);
      }
    }
    catch { if (old && !old.closed) this.sessions.set(id, old); }
  }

  private pinsPath(): string { return join(settingsDir(this.deps.home), 'known.json'); }
  private pins(): Record<string, string> {
    try { const v = JSON.parse(readFileSync(this.pinsPath(), 'utf8')) as Record<string, string>; return v && typeof v === 'object' ? v : {}; } catch { return {}; }
  }
  private pin(id: string, key: string): void {
    mkdirSync(settingsDir(this.deps.home), { recursive: true, mode: 0o700 });
    atomicWritePrivate(this.pinsPath(), `${JSON.stringify({ ...this.pins(), [id]: key }, null, 2)}\n`);
  }

  // Entering and leaving quiet is said once, not on every tick. Same rule as where.ts.
  private noteQuiet(id: ComputerId): void {
    const row = this.rows.get(id);
    if (!row || (row.lastOk === undefined && row.lastHeard === undefined)) return;
    const quiet = isQuiet(row, this.deps.now());
    const before = this.quiet.get(id);
    if (before === quiet) return;
    this.quiet.set(id, quiet);
    if (quiet) this.deps.onQuiet?.(id);
    else if (before === true) this.deps.onRecovered?.(id);
    if (quiet || before === true) this.deps.log?.(JSON.stringify({ event: 'computer-quiet', computer: id.slice(0, 8), quiet }));
  }

  // Only the computers that failed and still have a retry left are asked again; a healthy one is
  // not pulled off schedule because another one is down.
  private scheduleRetry(): void {
    if (this.stopped || this.retry) return;
    this.retry = setTimeout(() => {
      this.retry = undefined;
      if (this.stopped) return;
      // Still pulling: try again shortly after it ends rather than at the next 15 s tick.
      if (this.busy) { this.scheduleRetry(); return; }
      void this.refresh(true);
    }, this.deps.retryMs ?? RETRY_MS);
    this.retry.unref();
  }

  // `early`: an early retry, only for computers that have one left. A normal tick polls all.
  async refresh(early = false): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      const settings = readSettings(this.deps.home);
      const self = this.identity();
      const known = self && !self.revoked && settings.enabled !== false ? rosterComputers(this.deps.home, self.device) : [];
      for (const id of [...this.rows.keys()]) if (!known.some(c => c.id === id)) {
        this.rows.delete(id); this.quiet.delete(id); this.retries.delete(id); this.offerErrors.delete(id); this.sessions.get(id)?.close(); this.sessions.delete(id);
        // One still opening to a computer that left is closed once open.
        void this.opening.get(id)?.then(session => { session.close(); if (this.sessions.get(id) === session) this.sessions.delete(id); }, () => {});
      }
      const targets = early ? known.filter(computer => (this.retries.get(computer.id) ?? 0) > 0) : known;
      await Promise.all(targets.map(async computer => {
        const mode = settings.mode?.[computer.id] ?? settings.mode?.[computer.name] ?? 'peer';
        const row: ComputerRow = { ...this.rows.get(computer.id), id: computer.id, name: computer.name, mode };
        this.rows.set(computer.id, row);
        if (mode !== 'peer') { delete row.reading; delete row.error; this.quiet.delete(computer.id); this.retries.delete(computer.id); this.offerErrors.delete(computer.id); return; }
        try {
          const session = await this.session(computer.id);
          const response = await session.request('GET', '/api/computer/status', undefined, { timeoutMs: 10_000 });
          if (response.status !== 200) throw new PeerError(response.status === 404 ? 'no-support' : `http-${response.status}`);
          const status = JSON.parse(response.body.toString()) as ComputerStatus;
          if (!status || typeof status !== 'object' || typeof status.cores !== 'number') throw new PeerError('invalid');
          // The status pull is what the reading, lastOk and the retries are about. Offers are a separate
          // pull with a failure of their own, so a 500 there cannot make a good status look failed.
          const recovered = row.error !== undefined;
          // Its id on our side is its device id, whatever it calls itself.
          if (isQuiet(row, this.deps.now())) this.noteQuiet(computer.id);
          row.reading = { status: { ...status, computer: computer.id }, receivedAt: this.deps.now() };
          row.lastOk = row.reading.receivedAt;
          this.sessionReadings.set(session, row.reading);
          this.deps.onStatus?.(status, computer.id);
          delete row.error;
          // Its own pulls work again: it starts afresh, whatever the others do.
          this.retries.delete(computer.id);
          if (recovered) this.deps.log?.(JSON.stringify({ event: 'computer-pull-ok', computer: computer.id.slice(0, 8) }));
          this.noteQuiet(computer.id);
          void this.recheck(computer.id);
          if (this.compatibility(status) !== 'compatible') {
            delete row.offers; delete row.offerRev;
            if (this.deps.providers && this.providerAllowed(computer.id) && row.providerSyncError !== 'key-changed') row.providerSyncError = 'computer-protocol';
            return;
          }
          if (row.providerSyncError === 'computer-protocol') delete row.providerSyncError;
          if (this.deps.providers && this.providerAllowed(computer.id)) {
            try {
              row.providersRev = await this.deps.providers(computer.id, status, session, row.providersRev);
              if (row.providerSyncError !== 'key-changed') delete row.providerSyncError;
            } catch { if (row.providerSyncError !== 'key-changed') row.providerSyncError = 'sync-failed'; }
          }
          if (canSend(status.features, 'start-exact') && typeof status.offerRev === 'string' && status.offerRev !== row.offerRev) {
            try {
              const offers = await session.request('GET', '/api/computer/offers', undefined, { timeoutMs: 10_000 });
              if (offers.status !== 200) throw new PeerError('offers');
              const body = JSON.parse(offers.body.toString());
              if (!Array.isArray(body.offers) || body.offerRev !== status.offerRev) throw new PeerError('offers');
              row.offers = body.offers; row.offerRev = status.offerRev;
              if (this.offerErrors.delete(computer.id)) this.deps.log?.(JSON.stringify({ event: 'computer-offers-ok', computer: computer.id.slice(0, 8) }));
            } catch (error) {
              // Said once when it starts (or changes), never as a status failure: the last offers hold,
              // the status retries stay untouched, and the next 15 s tick tries again.
              const code = error instanceof PeerError ? error.code : 'offers';
              if (this.offerErrors.get(computer.id) !== code) this.deps.log?.(JSON.stringify({ event: 'computer-offers-failed', computer: computer.id.slice(0, 8), error: code }));
              this.offerErrors.set(computer.id, code);
            }
          }
        } catch (error) {
          const code = error instanceof PeerError ? error.code : 'unreachable';
          // A failed pull is said once when it starts; error codes only, never a body or a key.
          if (row.error !== code) this.deps.log?.(JSON.stringify({ event: 'computer-pull-failed', computer: computer.id.slice(0, 8), error: code }));
          row.error = code;
          if (code === 'key-changed') row.providerSyncError = code;
          // One pull lost is not the computer gone: its last reading holds until it is stale (placement STALE_MS),
          // so a slow relay hop does not make it unfit for the next task (: 4 of 62 pulls timed out).
          if (row.reading && this.deps.now() - row.reading.receivedAt > READING_KEEP_MS) delete row.reading;
          // Three early retries each, per computer; 0 stays until it answers again, so a computer
          // that was off all day is not asked twice a second just because another one is slow.
          const left = this.retries.get(computer.id) ?? MAX_RETRIES;
          if (early) this.retries.set(computer.id, left > 1 ? left - 1 : 0);
          else if (!this.retries.has(computer.id)) this.retries.set(computer.id, MAX_RETRIES);
          this.noteQuiet(computer.id);
        }
      }));
    } finally {
      this.busy = false;
      if (!this.stopped && [...this.retries.values()].some(left => left > 0)) this.scheduleRetry();
    }
  }
}
