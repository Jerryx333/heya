import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Store } from '../store/index.ts';
import { resetFreeSourceConsent } from './privacy-state.ts';
import { knownSecrets } from './redact.ts';
import { firstLongest, secretSpans, querySecretSpans } from './secrets.ts';
import { scanText, type Finding, type ScanOptions } from './scan.ts';
import { approvedSwitch } from '../agent/switch-cli.ts';
import { taskAncestor } from '../agent/task-ancestor.ts';
import { recordHandsoff } from '../store/task-handsoff.ts';

export const privacyMaskOn = (home: string): boolean => existsSync(join(home, 'agent', 'privacy-mask-on'));
// Legacy admission callers can supply only a database-backed Store facade.
// Without an explicit state directory they have not opted in; never consult
// the process's HEYA_HOME (which could belong to a different Store).
export const privacyEnabled = (store: Partial<Pick<Store, 'attachmentsDir'>>): boolean =>
  typeof store.attachmentsDir === 'string' && privacyMaskOn(dirname(store.attachmentsDir));
export function setPrivacyMask(home: string, on: boolean): void {
  const path = join(home, 'agent', 'privacy-mask-on');
  if (on) { mkdirSync(dirname(path), { recursive: true, mode: 0o700 }); if (!existsSync(path)) writeFileSync(path, '', { flag: 'wx', mode: 0o600 }); }
  if (!on) rmSync(path, { force: true });
}
export function privacyMaskCli(args: readonly ['status'], home: string): string;
export function privacyMaskCli(args: readonly string[], home: string, ancestor?: (home: string) => boolean, approve?: typeof approvedSwitch): string | Promise<string>;
export function privacyMaskCli(args: readonly string[], home: string, ancestor: (home: string) => boolean = taskAncestor, approve = approvedSwitch): string | Promise<string> {
  if (args.length === 3 && args[0] === 'consent' && args[1] === 'reset' && args[2]?.trim()) {
    const store = new Store(join(home, 'heya.db'));
    try { resetFreeSourceConsent(store, args[2]); } finally { store.close(); }
    return '免费来源同意记录已清除，下次使用时重新说明。';
  }
  if (args.length !== 1 || !['on', 'off', 'status'].includes(args[0]!)) throw new Error('privacy-mask: 用法 heya privacy-mask on|off|status | consent reset <来源>');
  if (args[0] !== 'status') {
    if (process.env.HEYA_AGENT_TOKEN !== undefined) return approve(home, 'privacy-mask', args[0] === 'on').then(() => privacyMaskCli(['status'], home));
    if (ancestor(home)) throw new Error('privacy-mask: 任务会话改变开关需要守卫的老板批准');
    const on = args[0] === 'on';
    if (on !== privacyMaskOn(home)) {
      mkdirSync(home, { recursive: true, mode: 0o700 });
      const store = new Store(join(home, 'heya.db'));
      try { setPrivacyMask(home, on); recordHandsoff(store.db, 0, on ? 'switch-on' : 'switch-off', 'privacyMask 老板批准：terminal'); }
      finally { store.close(); }
    }
  }
  return privacyMaskOn(home) ? '送出前隐私处理已开启。' : '送出前隐私处理已关闭，沿用原行为。';
}

export type OutboundTarget = { source: string; ownerMain?: boolean };
// Numbering belongs to one outgoing payload (including its files), never to a
// process-global map. Neither the report nor persistent state contains values.
export function prepareOutbound(text: string, target: OutboundTarget, options: ScanOptions & { enabled: boolean },
  numbers = new Map<string, number>()): { text: string; source: string; findings: Finding[] } {
  if (!options.enabled || target.ownerMain) return { text, source: target.source, findings: [] };
  const query = querySecretSpans(text);
  // A named-field rule may consume '&'; query values have their own boundaries.
  const spans = [...query, ...secretSpans(text).filter(span => !query.some(q => span.start >= q.start && span.start < q.end))];
  const values = new Set([...knownSecrets(), ...numbers.keys(), ...spans.map(span => text.slice(span.start, span.end))]);
  for (const secret of values) for (let at = text.indexOf(secret); secret && at >= 0; at = text.indexOf(secret, at + secret.length))
    spans.push({ start: at, end: at + secret.length, kind: 'SECRET' });
  let masked = '', last = 0;
  let next = Math.max(0, ...numbers.values(), ...Array.from(text.matchAll(/\[密钥已遮住#(\d+)\]/g), m => Number(m[1])).filter(Number.isSafeInteger));
  for (const span of firstLongest(spans)) {
    const value = text.slice(span.start, span.end);
    if (!numbers.has(value)) numbers.set(value, ++next);
    masked += text.slice(last, span.start) + `[密钥已遮住#${numbers.get(value)}]`; last = span.end;
  }
  // allow can exempt personal examples, never exempt a credential from masking.
  return { text: masked + text.slice(last), source: target.source, findings: scanText(text, { ...options, allow: [] }) };
}
