import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { ApiProviders } from '../src/providers/service.ts';
import { MemoryKeychain } from '../src/providers/keychain.ts';
import { prepareCatalog, pickOf } from './catalog-fixture.ts';
import { device, fakeRelay, type Head } from './computers-fixtures.ts';
import { ComputerRoutes } from '../src/computers/routes.ts';
import { PeerSession } from '../src/computers/peer.ts';
import { providerHandlers, pullProviders } from '../src/computers/providers.ts';
import { PROVIDER_SYNC_FEATURE } from '../src/providers/sync.ts';
import type { ComputerStatus } from '../src/computers/types.ts';
import type { AppRequest, AppResponse } from '../src/channels/app/http.ts';
import { Store } from '../src/store/index.ts';
import { due } from '../src/computers/outbox.ts';
export const target = { custom: { name: '同步测试', responses: 'https://api.example.test/v1', anthropic: 'https://api.example.test/anthropic' } };
export const statusOf = (computer: string): ComputerStatus => ({ computer, name: computer, boot: 'b', protocol: 1, cores: 2, cpuIdle: 1, memTotalMiB: 1024, memFreeMiB: 1024,
  memPressure: 0, userActive: false, onBattery: false, capacity: 2, running: 0, reserved: { cpu: 0, memMiB: 0 }, agents: [], owns: [], repos: [] });
export function fixture(t: TestContext, deviceId: string, modelIds = ['@default']) {
  const home = mkdtempSync(join(tmpdir(), 'provider-sync-')); t.after(() => rmSync(home, { recursive: true, force: true }));
  const catalog = prepareCatalog(home, { catalog: { codex: { runner: 'codex', label: 'Codex', accounts: {
    local: { label: '本机', private: true, cost: 'subscription', models: modelIds.map(id => ({ id, label: id })) },
  } } }, main: pickOf('codex', 'local', modelIds[0]!) });
  let store = catalog.store;
  t.after(() => store.close());
  due(catalog.store.db, 'peer'); // 实际 outbox schema，泄漏扫描不能漏掉这张表。
  let running = false, now = 1000, changes = 0;
  const notices: string[] = [], keys = new MemoryKeychain();
  const service = new ApiProviders({ heyaHome: home, device: deviceId, now: () => now, keychain: keys, changed: () => changes++,
    inUse: () => running, notifySync: state => { notices.push(JSON.stringify(state)); catalog.store.enqueueNotice(`sync:${state.uid}:${'state' in state ? state.state : 'warning'}`, {
      to: 'test', content: state.reason, replyTo: 'test', chunk: 0, chunks: 1 }, now); },
    fetch: async () => Response.json({ data: [{ id: 'model-1' }] }) });
  t.after(() => service.close());
  return { home, service, keys, notices, get store() { return store; }, reopen: () => { store.close(); store = new Store(join(home, 'heya.db')); return store; }, device: device(deviceId), running: (v: boolean) => { running = v; },
    time: (v: number) => { now = v; }, changes: () => changes, raw: () => JSON.parse(readFileSync(join(home, 'config.json'), 'utf8')) };
}
export function serve(routes: ComputerRoutes) {
  return async (head: Head, body: Buffer) => {
    let output = { status: 0, body: Buffer.alloc(0) };
    const response = { json: (status: number, value: unknown) => { output = { status, body: Buffer.from(JSON.stringify(value)) }; },
      error: (status: number, error: string) => { output = { status, body: Buffer.from(JSON.stringify({ error })) }; } } as AppResponse;
    await routes.handle({ method: head.method, path: head.path, pathname: head.path.split('?')[0]!, query: new URLSearchParams(),
      headers: Object.fromEntries(head.headers.map(([k, v]) => [k.toLowerCase(), v])), body } as AppRequest, response, new AbortController().signal);
    return output;
  };
}
export async function connect(t: TestContext, source: ReturnType<typeof fixture>, destination: ReturnType<typeof fixture>) {
  const sourceId = source.device.signer.device, destinationId = destination.device.signer.device;
  const status = () => ({ ...statusOf(sourceId), features: [PROVIDER_SYNC_FEATURE], providersRev: source.service.snapshot().providersRev });
  const routes = new ComputerRoutes({ status, peerKey: id => id === destinationId ? { key: destination.device.x963, revoked: false } : undefined,
    handlers: providerHandlers(source.service, sourceId, () => true) });
  const responses: string[] = [];
  const relay = fakeRelay(undefined, async (head, body) => { const out = await serve(routes)(head, body); responses.push(out.body.toString()); return out; });
  const session = await PeerSession.open({ url: 'wss://fake.invalid', device: sourceId }, destination.device.signer, { dial: relay.dial });
  t.after(() => session.close());
  let rev: string | undefined;
  return { session, responses, pull: async () => { rev = await pullProviders(destination.service, destinationId, sourceId, status(), session, rev); return rev; } };
}
