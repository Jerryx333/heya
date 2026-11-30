import { autopilotDefaultOn, setAutopilotDefault } from '../../agent/autopilot-default.ts';
import { dirname } from 'node:path';
import { hostname } from 'node:os';
import { handsoffOn, setHandsoff } from '../../agent/handsoff-flag.ts';
import { shadowOn } from '../../agent/shadow-flag.ts';
import { privacyMaskOn, setPrivacyMask } from '../../security/outbound.ts';
import { recordHandsoff } from '../../store/task-handsoff.ts';
import { bumpSettings } from '../../store/settings-rev.ts';
import type { AppChannel } from './index.ts';
import type { AppRequest, AppResponse } from './http.ts';

// Only AppChannel's active, signed device route calls this; no hook/peer entry.
export function switchesRequest(app: AppChannel, request: AppRequest, response: AppResponse): void {
  const home = dirname(app.store.attachmentsDir);
  const setters = { handsoff: setHandsoff, privacyMask: setPrivacyMask, autopilotDefault: setAutopilotDefault };
  type Switch = keyof typeof setters;
  const read = () => ({ handsoff: handsoffOn(home), privacyMask: privacyMaskOn(home), autopilotDefault: autopilotDefaultOn(home), shadow: shadowOn(home),
    machine: app.options.computers?.name?.() || hostname() });
  if (request.method === 'GET') {
    if (request.body.length) response.error(400, 'invalid'); else response.json(200, read());
    return;
  }
  let patch: Partial<Record<Switch, boolean>>;
  try {
    patch = JSON.parse(request.body.toString('utf8'));
    if (!patch || typeof patch !== 'object' || Array.isArray(patch) || !Object.keys(patch).length
      || Object.entries(patch).some(([key, value]) => !Object.hasOwn(setters, key) || typeof value !== 'boolean')) throw new Error('invalid');
  } catch { response.error(400, 'invalid'); return; }
  const before = read(), changed: Switch[] = [];
  const set = (key: Switch, on: boolean) => setters[key](home, on);
  try {
    app.store.db.exec('BEGIN IMMEDIATE');
    for (const key of Object.keys(setters) as Switch[]) {
      if (patch[key] === undefined || patch[key] === before[key]) continue;
      set(key, patch[key]); changed.push(key);
      recordHandsoff(app.store.db, 0, patch[key] ? 'switch-on' : 'switch-off', key === 'handsoff' ? '' : key, app.now());
    }
    bumpSettings(app.store.db, app.now());
    app.store.db.exec('COMMIT');
  } catch {
    try { if (app.store.db.isTransaction) app.store.db.exec('ROLLBACK'); }
    finally {
      // Restore successful file changes if a later file or database write failed.
      try { for (const key of changed.reverse()) set(key, before[key]); }
      finally { response.error(503, 'switches-unavailable'); }
    }
    return;
  }
  response.json(200, read());
}
