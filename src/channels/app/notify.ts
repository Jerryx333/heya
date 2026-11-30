import { say } from '../../l10n/index.ts';
// App-only, best-effort NotifyHub projection. No response or error text is logged.
import type { NotifyConfig } from '../../config/index.ts';
import { redact } from '../../security/redact.ts';
import { toolkitAlert } from '../../toolkit/index.ts';

export function notifyDigest(config: NotifyConfig, input: { date: string; slot: string; now: number; summary: string }, log: (line: string) => void): void {
  sendNotify(config, {
    source: config.source, event_type: `${config.source}.digest`, event_key: `heya:digest:${input.date}:${input.slot}`,
    occurred_at: new Date(input.now).toISOString(),
    audience: { mode: 'explicit', recipient_keys: config.recipients }, privacy: 'sensitive', channels: ['bark'],
    message: {
      schema_version: 'canonical-message/v1', category: 'personal', severity: 'info', state: 'pending',
      headline: say().pushDigest, summary: redact(input.summary), sections: [], disclaimers: [],
      action: { required: false, instruction: say().pushOpenHeya, deadline: null, url: 'heya://highlights' },
    },
  }, log);
}

// A Claude Code or codex upgrade whose first headless turn failed (src/agent/cli-watch.ts).
export function notifyCliProbe(config: NotifyConfig, input: { kind: string; from: string; to: string; now: number }, log: (line: string) => void): void {
  const name = input.kind === 'claude' ? 'Claude Code' : input.kind === 'agy' ? 'Antigravity' : 'Codex';
  sendNotify(config, {
    source: config.source, event_type: `${config.source}.cli_probe`, event_key: `heya:cli-probe:${input.kind}:${input.to}`,
    occurred_at: new Date(input.now).toISOString(),
    audience: { mode: 'explicit', recipient_keys: config.recipients }, privacy: 'sensitive', channels: ['bark'],
    message: {
      schema_version: 'canonical-message/v1', category: 'personal', severity: 'warning', state: 'pending',
      headline: say().pushCliFailed(name),
      summary: say().pushCliFailure(name, input.from, input.to),
      sections: [], disclaimers: [],
      action: { required: true, instruction: say().pushDoctor, deadline: null, url: 'heya://toolkit' },
    },
  }, log);
}

// Tools with a newer version on the owner's Macs (src/toolkit/index.ts): only checked, never upgraded.
export function notifyToolkit(config: NotifyConfig, input: { lines: string[]; now: number }, log: (line: string) => void): void {
  const { title, body } = toolkitAlert(input.lines);
  sendNotify(config, {
    source: config.source, event_type: `${config.source}.toolkit`, event_key: `heya:toolkit:${input.now}`,
    occurred_at: new Date(input.now).toISOString(),
    audience: { mode: 'explicit', recipient_keys: config.recipients }, privacy: 'sensitive', channels: ['bark'],
    message: {
      schema_version: 'canonical-message/v1', category: 'personal', severity: 'info', state: 'pending',
      headline: title, summary: redact(body), sections: [], disclaimers: [],
      action: { required: false, instruction: say().pushToolkitOpen, deadline: null, url: 'heya://toolkit' },
    },
  }, log);
}

export function notifyCircle(config: NotifyConfig, input: { title: string; body: string; now: number }, log: (line: string) => void): void {
  sendNotify(config, {
    source: config.source, event_type: `${config.source}.circle`, event_key: `heya:circle:${input.now}`,
    occurred_at: new Date(input.now).toISOString(),
    audience: { mode: 'explicit', recipient_keys: config.recipients }, privacy: 'sensitive', channels: ['bark'],
    message: {
      schema_version: 'canonical-message/v1', category: 'personal', severity: 'info', state: 'pending',
      headline: redact(input.title), summary: redact(input.body), sections: [], disclaimers: [],
      action: { required: false, instruction: say().pushOpenHeya, deadline: null, url: 'heya://circle' },
    },
  }, log);
}

export function notifyScheduleWatch(config: NotifyConfig, input: { key: string; title: string; body: string; now: number }, log: (line: string) => void): void {
  sendNotify(config, {
    source: config.source, event_type: `${config.source}.watching`, event_key: `heya:watching:${input.key}`,
    occurred_at: new Date(input.now).toISOString(),
    audience: { mode: 'explicit', recipient_keys: config.recipients }, privacy: 'sensitive', channels: ['bark'],
    message: {
      schema_version: 'canonical-message/v1', category: 'personal', severity: 'info', state: 'pending',
      headline: redact(input.title), summary: redact(input.body), sections: [], disclaimers: [],
      action: { required: input.key.startsWith('watch:'), instruction: say().pushOpenHeya, deadline: null, url: 'heya://highlights' },
    },
  }, log);
}

function sendNotify(config: NotifyConfig, payload: unknown, log: (line: string) => void): void {
  // Start after this synchronous store write. The caller never awaits network I/O.
  void (async () => {
    try {
      const response = await fetch(config.url, { method: 'POST', redirect: 'error',
        headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload), signal: AbortSignal.timeout(3000) });
      await response.body?.cancel();
      if (!response.ok) throw new Error('rejected');
    } catch { log('app: notify failed'); }
  })();
}
