import type { PersonalOptions } from '../agent/personal.ts';
export function personalConfig(value: Record<string, unknown>): PersonalOptions {
  const { callName, personal } = value;
  if (callName !== undefined && !(typeof callName === 'string' && /^[^\s\[\]［］{}<>`\\$\x00-\x1f\x7f-\x9f\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]{1,40}$/u.test(callName)
    && !/^(?:heya|任务|定时任务)$/i.test(callName))) throw new Error('Invalid config: agent.callName must be a short plain name');
  if (personal !== undefined && !(typeof personal === 'string' && /^(?:\/|~\/)/.test(personal) && !/[\x00-\x1f]/.test(personal))) throw new Error('Invalid config: agent.personal must be an absolute path or start with ~/');
  return { ...(callName === undefined ? {} : { callName: callName as string }), ...(personal === undefined ? {} : { personal: personal as string }) };
}
