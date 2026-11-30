import type { Host, HostStep } from './hosts.ts';
import type { AppRow } from '../store/deploys.ts';

export const setIosTarget = (h: Host, id: number, commit: string, step: HostStep) => step(h, 'ios-target', [String(id), commit]);

export async function phoneStatus(h: Host, commit: string, step: HostStep, now = Date.now()): Promise<AppRow[]> {
  const data = await step(h, 'status', ['phones']);
  // The host keeps one target; reasons read there belong to it, not to an older deploy being looked up.
  const current = data.phoneTarget;
  const superseded = current && current !== commit ? `主机目标已换成 ${current.slice(0, 7)}，这次的版本不再补装` : undefined;
  const rows: AppRow[] = [];
  for (const [key, value] of Object.entries(data)) {
    if (!/^phone\.[a-f0-9]{16}$/.test(key)) continue;
    const [installed, detail] = value.split('|');
    rows.push({ kind: 'ios', host: h.name, device: key.slice(6), at: now, commit: installed || null,
      status: installed === commit ? 'done' : 'pending', ...(installed !== commit && (superseded ?? detail) ? { detail: superseded ?? detail } : {}) });
  }
  return rows.length ? rows : [{ kind: 'ios', host: h.name, device: '', at: now, commit: null, status: 'pending', detail: '设备清单不可用' }];
}
