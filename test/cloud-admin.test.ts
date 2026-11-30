import { test } from 'node:test';
import assert from 'node:assert/strict';
import { adminCommand } from '../src/cloud/admin-cli.ts';
import { newKeys, type CloudIdentity } from '../src/cloud/identity.ts';

const identity = (): CloudIdentity => ({ account: 'u_aaaaaaaaaaaaaaaaaaaaaa', device: 'd_aaaaaaaaaaaaaaaaaaaaaa', ...newKeys(),
  nodes: [{ id: 'intl', api: 'https://intl.example.com', ws: 'wss://intl.example.com' }, { id: 'cn', api: 'https://cn.example.com', ws: 'wss://cn.example.com' }] });

test('admin commands sign their requests, fall over to the next node and say what the node said', async t => {
  const calls: { url: string; method: string; body: unknown; signed: boolean }[] = [];
  let intlDown = true;
  const fetcher = (async (url: string, init: RequestInit) => {
    if (url.startsWith('https://intl.') && intlDown) throw new Error('down');
    const headers = new Headers(init.headers);
    calls.push({ url, method: init.method!, body: init.body ? JSON.parse(String(init.body)) : undefined, signed: headers.has('X-Heya-Signature') });
    if (url.endsWith('/v1/admin/invites') && init.method === 'POST') return Response.json({ code: 'ABCDE-FGHJK', expires: 1_900_000_000 });
    if (url.endsWith('/status')) return new Response(null, { status: url.includes('u_bbbb') ? 204 : 403 });
    return Response.json({ error: 'forbidden' }, { status: 403 });
  }) as typeof fetch;
  const out: string[] = [];
  t.mock.method(console, 'log', (line: string) => out.push(line));
  t.mock.method(console, 'error', (line: string) => out.push(line));
  assert.equal(await adminCommand(identity(), 'invite', ['--days', '7', '小王'], fetcher), 0);
  assert.deepEqual(calls[0], { url: 'https://cn.example.com/v1/admin/invites', method: 'POST', body: { days: 7, note: '小王' }, signed: true });
  assert.match(out.at(-1)!, /邀请码 ABCDE-FGHJK/);
  intlDown = false;
  assert.equal(await adminCommand(identity(), 'disable', ['u_bbbbbbbbbbbbbbbbbbbbbb'], fetcher), 0);
  assert.deepEqual(calls.at(-1)!.body, { disabled: true });
  assert.equal(calls.at(-1)!.url, 'https://intl.example.com/v1/admin/accounts/u_bbbbbbbbbbbbbbbbbbbbbb/status');
  assert.equal(await adminCommand(identity(), 'invites', [], fetcher), 1);
  assert.match(out.at(-1)!, /不是管理员/);
  assert.equal(await adminCommand(identity(), 'disable', ['not-an-account'], fetcher), 1);
  assert.equal(await adminCommand(identity(), 'invite', ['--days', '0'], fetcher), 1);
  const made = calls.filter(c => c.method === 'POST' && c.url.endsWith('/v1/admin/invites')).length;
  assert.equal(await adminCommand(identity(), 'invite', ['--help'], fetcher), 1);
  assert.equal(await adminCommand(identity(), 'invite', ['小王', '-h'], fetcher), 1);
  assert.equal(calls.filter(c => c.method === 'POST' && c.url.endsWith('/v1/admin/invites')).length, made, '--help 不该发出邀请码');
  assert.match(out.at(-1)!, /heya app cloud invite/);
});
