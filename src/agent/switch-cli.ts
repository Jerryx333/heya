import { askHookSocket } from './hook-socket.ts';

// The daemon owns the permit and performs the write; the CLI cannot assert an
// owner-approved flag in its environment or re-evaluate the owner's words.
export function approvedSwitch(home: string, name: string, on: boolean, ask = askHookSocket): Promise<void> {
  const token = process.env.HEYA_AGENT_TOKEN;
  if (!token || !/^[a-f0-9]{64}$/.test(token)) throw new Error('任务会话改变开关需要守卫的老板批准');
  return ask(home, { v: 1, op: 'switch', token, payload: { name, on } }, 5000).then(response => {
    if (response?.ok !== true) throw new Error('任务会话改变开关需要守卫的老板批准（许可未找到、已到期或后台不可达）');
  });
}
