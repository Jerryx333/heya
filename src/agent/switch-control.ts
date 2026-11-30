import type { AgentRequest, AgentSession, Store } from '../store/index.ts';
import { requestProvenance } from '../store/index.ts';
import { reportParts } from './report-parts.ts';
import { handsoffOn, setHandsoff } from './handsoff-flag.ts';
import { privacyMaskOn, setPrivacyMask } from '../security/outbound.ts';
import { recordHandsoff } from '../store/task-handsoff.ts';
import { bumpSettings } from '../store/settings-rev.ts';
import { storeHome } from './task-orders.ts';
import { ownerSaid } from './shadow-act.ts';
import type { HookResponse } from './hook-socket.ts';

export type SwitchChange = { name: 'handsoff' | 'privacy-mask'; on: boolean };
const NEGATED = /不要|别|不用|不许|先不|暂不|算了|取消|放弃|don't|do not|never|cancel/i;
function namedChange(text: string, change: SwitchChange, question = false): boolean {
  if (NEGATED.test(text) || !question && /[?？]/.test(text)) return false;
  const name = change.name === 'handsoff' ? /主导不动手|\bhandsoff\b/i : /隐私遮罩|送出前隐私处理|\bprivacy-mask\b/i;
  const on = /打开|开启|启用|\bon\b|\benable\b/i, off = /关闭|关掉|停用|禁用|\boff\b|\bdisable\b/i;
  const parts = text.split(/[，,。；;\n]/).filter(part => name.test(part));
  return parts.some(part => (change.on ? on : off).test(part)) && !parts.some(part => (change.on ? off : on).test(part));
}
function proposedChange(text: string, change: SwitchChange): boolean {
  // Completed actions and quoted examples are not a proposal to the owner.
  let decisionSection = false;
  const proposals = text.split('\n').map(line => {
    if (/^[#*\s]*要你定[：:]/.test(line)) decisionSection = true;
    else if (!line.trim() || /^\s*(?:#|要你做[：:]|已做[：:]|结果[：:]|下一步[：:])/.test(line)) decisionSection = false;
    return decisionSection ? `要你定：${line}` : line;
  });
  return proposals.flatMap(line => line.split(/[。；;]/)).some(part => /要你定|建议|是否|要不要|可以.*[?？]|请.*批准/.test(part)
    && !/已经|已打开|已关闭|完成|例如|比如/.test(part) && namedChange(part.replace(/要不要/g, '是否'), change, true));
}
// Deliberately accept one literal command only. Wrappers and writes to flags
// stay protected; do not turn arbitrary shell text into an approval capability.
export function switchCommand(payload: Record<string, unknown>): SwitchChange | undefined {
  if (!['Bash', 'shell', 'exec_command', 'local_shell'].includes(String(payload.tool_name))) return;
  const input = payload.tool_input as Record<string, unknown> | undefined;
  const command = input?.command ?? input?.cmd;
  if (typeof command !== 'string') return;
  const match = /^(?:[\w./-]+\/)?heya +(handsoff|privacy-mask) +(on|off)$/.exec(command.trim());
  return match ? { name: match[1] as SwitchChange['name'], on: match[2] === 'on' } : undefined;
}

export class SwitchPermits {
  private readonly permits = new Map<string, { expires: number; turn: string; source: string }>();
  private readonly store: Store;
  private readonly now: () => number;
  constructor(store: Store, now: () => number) { this.store = store; this.now = now; }
  private requests(session: AgentSession): AgentRequest[] {
    const current = this.store.inFlightAgentRequests(session.logical);
    // Include newly queued corrections in the permit fingerprint, never a finished turn.
    const ids = new Set([...current, ...this.store.queuedAgentRequests(session.logical)].map(r => r.requestId));
    return (this.store.prepare("SELECT * FROM agent_requests WHERE logical=? AND status IN ('queued','sending','sent') ORDER BY rowid")
      .all(session.logical) as AgentRequest[]).filter(r => ids.has(r.requestId));
  }
  turn(session: AgentSession): string {
    return JSON.stringify(this.requests(session).map(r => [r.requestId, r.batchId, r.status]).sort());
  }
  ownerApproved(session: AgentSession, change: SwitchChange): boolean {
    const latest = this.requests(session).at(-1);
    if (!latest || !(session.logical === 'main' ? requestProvenance(latest)?.kind === 'owner' : latest.origin === 'owner' || latest.originalText != null)
      || this.store.prepare('SELECT 1 FROM task_handoffs WHERE requestId=?').get(latest.requestId)) return false;
    const words = this.store.ownerRequestText(latest);
    if (ownerSaid([], [], [words]) !== 'agreed') return namedChange(words, change);
    // Assent only answers the immediately preceding report in this conversation.
    if (session.logical === 'main') {
      const inbound = this.store.prepare('SELECT id FROM conversation_events WHERE key=?').get(`in:${latest.requestId}`);
      const previous = this.store.prepare(`SELECT text FROM conversation_events WHERE kind='out' AND json_valid(data)
        AND json_extract(data,'$.type')='reply' AND (key LIKE 'out:agent:%' OR key LIKE 'out:native:%')
        AND ${inbound ? 'id<?' : 'createdAt<?'} ORDER BY id DESC LIMIT 1`).get(inbound ? Number(inbound.id) : latest.createdAt);
      return !!previous && proposedChange(String(previous.text), change);
    }
    const task = Number(session.logical.slice(5));
    const previous = this.store.prepare(`SELECT content FROM agent_requests WHERE logical='main' AND json_valid(provenance)
      AND json_extract(provenance,'$.kind')='task' AND json_extract(provenance,'$.task')=?
      AND json_extract(provenance,'$.event')='report' AND rowid<(SELECT rowid FROM agent_requests WHERE requestId=?)
      ORDER BY rowid DESC LIMIT 1`).get(task, latest.requestId);
    return !!previous && proposedChange(reportParts(task, String(previous.content))[0], change);
  }
  private key(session: AgentSession, change: SwitchChange): string { return `${session.id}:${change.name}:${change.on}`; }
  permit(session: AgentSession, change: SwitchChange, turn: string, source: string): HookResponse {
    if (this.store.openAgentInterrupt(session.logical) || this.turn(session) !== turn) return { decision: 'deny', reason: '这一轮已改变，请按老板最新的话处理。' };
    for (const [key, value] of this.permits) if (value.expires <= this.now()) this.permits.delete(key);
    this.permits.set(this.key(session, change), { expires: this.now() + 120_000, turn, source });
    return { decision: 'allow', via: source === 'handoff' ? 'app' : source };
  }
  consume(session: AgentSession, payload: Record<string, unknown>): HookResponse {
    if (!['handsoff', 'privacy-mask'].includes(String(payload.name)) || typeof payload.on !== 'boolean') return { ok: false, error: 'invalid-switch' };
    const change = payload as SwitchChange, key = this.key(session, change), permit = this.permits.get(key);
    this.permits.delete(key);
    if (!permit || permit.expires <= this.now() || permit.turn !== this.turn(session) || this.store.openAgentInterrupt(session.logical)) return { ok: false, error: 'switch-not-approved' };
    const home = storeHome(this.store), read = change.name === 'handsoff' ? handsoffOn : privacyMaskOn;
    const set = change.name === 'handsoff' ? setHandsoff : setPrivacyMask;
    const before = read(home);
    if (before !== change.on) {
      this.store.db.exec('SAVEPOINT switch_change');
      try {
        set(home, change.on);
        recordHandsoff(this.store.db, 0, change.on ? 'switch-on' : 'switch-off',
          `${change.name === 'privacy-mask' ? 'privacyMask ' : ''}老板批准：${permit.source}`, this.now());
        bumpSettings(this.store.db, this.now());
        this.store.db.exec('RELEASE switch_change');
      } catch (error) {
        try { this.store.db.exec('ROLLBACK TO switch_change; RELEASE switch_change'); }
        finally { set(home, before); }
        throw error;
      }
    }
    return { ok: true };
  }
}
