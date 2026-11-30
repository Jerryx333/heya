import { dirname, join } from 'node:path';
import { readFileSync } from 'node:fs';
import { changeConfig } from '../../setup/account.ts';
import { parseConfig } from '../../config/index.ts';
import { personalConfig } from '../../config/personal.ts';
import { configurePersonal } from '../../agent/personal.ts';
import { rememberCallName } from '../../agent/past-call-names.ts';
import { changeHabits, readHabitsState, validateHabits, habitsBase, HABITS_LIMIT } from '../../agent/habits.ts';
import { bumpSettings } from '../../store/settings-rev.ts';
import type { AppChannel } from './index.ts';
import type { AppRequest, AppResponse } from './http.ts';

// Derive home from this channel's store, never from a remote device or global config.
export function personalRequest(app: AppChannel, request: AppRequest, response: AppResponse): void {
  const home = dirname(app.store.attachmentsDir), habits = request.pathname.endsWith('/habits');
  const callNameManaged = app.options.callNameManaged !== false;
  const readName = () => personalConfig(JSON.parse(readFileSync(join(home, 'config.json'), 'utf8')).agent ?? {});
  const habitValue = (text: string) => ({ text, base: habitsBase(text), limit: HABITS_LIMIT });
  if (request.method === 'GET') {
    if (request.body.length) { response.error(400, 'invalid'); return; }
    try {
      const current = habits ? readHabitsState(home) : undefined;
      if (current?.invalid) { response.error(400, 'habits-invalid'); return; }
      response.json(200, current ? habitValue(current.text) : { callName: readName().callName ?? '', callNameManaged });
    } catch { response.error(503, 'personal-unavailable'); }
    return;
  }
  if (!habits && callNameManaged) { response.error(403, 'call-name-managed'); return; }
  let value: Record<string, unknown>;
  try {
    value = JSON.parse(request.body.toString('utf8'));
    const key = habits ? 'text' : 'callName';
    if (!value || Array.isArray(value) || Object.keys(value).some(k => ![key, ...(habits ? ['base', 'reset'] : [])].includes(k))
      || typeof value[key] !== 'string') throw new Error('invalid');
    if (habits) {
      if (value.reset !== undefined && typeof value.reset !== 'boolean') throw new Error('invalid');
      if (value.reset !== true && (typeof value.base !== 'string' || !/^[a-f0-9]{64}$/.test(value.base))) throw new Error('invalid');
      validateHabits(value.text);
    } else {
      value.callName = (value.callName as string).trim();
      const name = value.callName as string;
      if ([...name].length > 40) throw new Error('call-name-too-long');
      if (/^(heya|任务|定时任务)$/i.test(name)) throw new Error('call-name-reserved');
      try { personalConfig(name === '' ? {} : { callName: name }); }
      catch { throw new Error('call-name-invalid'); }
    }
  } catch (error) {
    const code = error instanceof Error ? error.message : '';
    response.error(400, /^(call-name-(too-long|reserved|invalid)|habits-invalid)$/.test(code) ? code : 'invalid'); return;
  }
  try {
    let result: unknown;
    if (habits) result = habitValue(changeHabits(home, () => value.text as string, value.base as string, value.reset === true));
    else {
      let next: ReturnType<typeof personalConfig> = {};
      changeConfig(home, raw => {
        const agent = { ...raw.agent };
        if (value.callName === '') delete agent.callName; else agent.callName = value.callName;
        next = personalConfig(agent);
        const updated = { ...raw, agent }; parseConfig(updated);
        if (raw.agent?.callName !== agent.callName) rememberCallName(home, personalConfig(raw.agent ?? {}).callName);
        return updated;
      });
      configurePersonal(next, home);
      result = { callName: next.callName ?? '', callNameManaged };
    }
    bumpSettings(app.store.db, app.now());
    response.json(200, result);
  } catch (error) {
    const code = error instanceof Error ? error.message : '';
    response.error(code === 'habits-changed' ? 409 : code === 'habits-invalid' ? 400 : 503,
      /^(habits-busy|habits-invalid|habits-changed)$/.test(code) ? code : 'personal-unavailable');
  }
}
