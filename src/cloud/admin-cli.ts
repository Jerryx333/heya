// The owner's side of who may have a Heya account (heya-relay cloud/admin.go): make
// invite codes, list them, switch an account off or back on. Signed by this Mac's cloud
// device; the node accepts it only from an account in its HEYA_ADMINS.
import type { CloudIdentity } from './identity.ts';
import { signedFetch } from './cli.ts';

export const ADMIN_USAGE = `heya app cloud invite [--days <天数>] [备注…] | invites | disable <账号> | enable <账号>`;

type Fetch = typeof fetch;

// The first node that answers; a refusal is an answer.
async function first(fetcher: Fetch, identity: CloudIdentity, method: string, path: string, body?: unknown): Promise<{ status: number; json: Record<string, unknown> }> {
  let last: unknown;
  for (const node of identity.nodes) {
    try {
      const res = await signedFetch(fetcher, identity, node, method, path, body);
      let json: Record<string, unknown> = {};
      try { json = await res.json() as Record<string, unknown>; } catch {}
      return { status: res.status, json };
    } catch (error) { last = error; }
  }
  throw last instanceof Error ? last : new Error('no node answered');
}

const refused = (what: string, res: { status: number; json: Record<string, unknown> }) =>
  `${what}失败：${res.status === 403 && res.json.error === 'forbidden' ? '这个账号不是管理员（节点的 HEYA_ADMINS 里没有它）' : String(res.json.error ?? res.status)}`;

export async function adminCommand(identity: CloudIdentity, sub: string, args: string[], fetcher: Fetch = fetch): Promise<number> {
  if (sub === 'invite') {
    let days = 14;
    const note: string[] = [];
    for (let i = 0; i < args.length; i++) {
      if (args[i] === '--days') { days = Number(args[++i]); continue; }
      // `invite --help` once made a code noted "--help": an option it does not know is a mistake.
      if (args[i]!.startsWith('-')) { console.error(ADMIN_USAGE); return 1; }
      note.push(args[i]!);
    }
    if (!Number.isInteger(days) || days < 1 || days > 90) { console.error('--days 要 1 到 90 的整数'); return 1; }
    const res = await first(fetcher, identity, 'POST', '/v1/admin/invites', { days, note: note.join(' ') });
    if (res.status !== 200) { console.error(refused('发邀请码', res)); return 1; }
    const until = new Date(Number(res.json.expires) * 1000).toISOString().slice(0, 10);
    console.log(`邀请码 ${String(res.json.code)}（只能用一次，${until} 前有效）`);
    return 0;
  }
  if (sub === 'invites' && !args.length) {
    const res = await first(fetcher, identity, 'GET', '/v1/admin/invites');
    if (res.status !== 200) { console.error(refused('列邀请码', res)); return 1; }
    const now = Date.now() / 1000;
    for (const inv of (res.json.invites ?? []) as { note?: string; expires: number; usedBy?: string }[]) {
      const state = inv.usedBy ? `已用：${inv.usedBy}` : inv.expires < now ? '已过期' : `未用，${new Date(inv.expires * 1000).toISOString().slice(0, 10)} 前有效`;
      console.log(`${inv.note || '（没写备注）'}　${state}`);
    }
    return 0;
  }
  if ((sub === 'disable' || sub === 'enable') && args.length === 1 && /^u_[A-Za-z0-9_-]{22}$/.test(args[0]!)) {
    const res = await first(fetcher, identity, 'POST', `/v1/admin/accounts/${args[0]}/status`, { disabled: sub === 'disable' });
    if (res.status !== 204) { console.error(refused(sub === 'disable' ? '停用' : '恢复', res)); return 1; }
    console.log(sub === 'disable' ? `已停用 ${args[0]}：它的设备都被移出账号，Heya 一分钟内停下` : `已恢复 ${args[0]}：重新登录就能用`);
    return 0;
  }
  console.error(ADMIN_USAGE);
  return 1;
}
