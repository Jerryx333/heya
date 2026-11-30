import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { seatHealth } from '../src/team/seat-health.ts';

test('健康目录：配置优先、安装内配置兜底、运行表不冒充安装、找不到明确返回', t => {
  const previousState = process.env.AIW_STATE; delete process.env.AIW_STATE;
  t.after(() => { if (previousState === undefined) delete process.env.AIW_STATE; else process.env.AIW_STATE = previousState; });
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'heya-health-')));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const root = join(home, 'aiw'), state = join(root, 'state');
  mkdirSync(join(root, 'bin'), { recursive: true }); mkdirSync(state);
  writeFileSync(join(root, 'bin/aiw'), ''); writeFileSync(join(root, 'seats.json'), '{}');
  writeFileSync(join(root, 'seats.local.json'), '{}');
  writeFileSync(join(state, 'breaker.json'), JSON.stringify({ blocked: { reason: 'quota', until: 3600 }, expired: { until: 1 } }));
  const options = { aiwBin: join(home, 'missing'), aiwConfig: join(root, 'seats.local.json') };
  const fallback = seatHealth(undefined, 2000, options);
  assert.deepEqual(fallback.source, { kind: 'aiwConfig', stateDir: state });
  assert.match(fallback.seats.get('blocked')!, /quota/); assert.equal(fallback.seats.has('expired'), false);
  const explicit = seatHealth(home, 2000, options);
  assert.deepEqual(explicit.source, { kind: 'configured', stateDir: home }); assert.equal(explicit.seats.size, 0);
  const missing = seatHealth(join(home, 'explicit-missing'), 2000, options);
  assert.equal(missing.source.kind, 'configured'); assert.equal(missing.seats.size, 0);
  const runtime = join(home, 'runtime'); mkdirSync(runtime); mkdirSync(join(runtime, 'state'));
  writeFileSync(join(runtime, 'aiw-seats.json'), '{}');
  const unknown = seatHealth(undefined, 2000, { ...options, aiwConfig: join(runtime, 'aiw-seats.json') });
  assert.deepEqual(unknown.source, { kind: 'unavailable' }); assert.equal(unknown.seats.size, 0);
  // Exercise the installed-program discovery without looking at this Mac's aiw.
  const previous = process.env.HEYA_AIW_BIN;
  t.after(() => { if (previous === undefined) delete process.env.HEYA_AIW_BIN; else process.env.HEYA_AIW_BIN = previous; });
  process.env.HEYA_AIW_BIN = join(root, 'bin/aiw');
  const installed = seatHealth(undefined, 2000, { aiwConfig: join(runtime, 'aiw-seats.json') });
  assert.deepEqual(installed.source, { kind: 'installation', stateDir: state });
  assert.match(installed.seats.get('blocked')!, /quota/);
  process.env.HEYA_AIW_BIN = join(home, 'missing');
  assert.deepEqual(seatHealth(undefined, 2000).source, { kind: 'unavailable' });
});

test('AIW_STATE 优先于安装兜底，显式 aiwState 优先于环境；不存在也不换安装', t => {
  const home = mkdtempSync(join(tmpdir(), 'heya-health-env-')), previous = process.env.AIW_STATE;
  t.after(() => { rmSync(home, { recursive: true, force: true }); if (previous === undefined) delete process.env.AIW_STATE; else process.env.AIW_STATE = previous; });
  writeFileSync(join(home, 'breaker.json'), JSON.stringify({ blocked: { reason: 'quota', until: 3600 } }));
  process.env.AIW_STATE = home;
  const health = seatHealth(undefined, 2000, { aiwBin: '/missing' });
  assert.deepEqual(health.source, { kind: 'AIW_STATE', stateDir: home }); assert.match(health.seats.get('blocked')!, /quota/);
  assert.deepEqual(seatHealth('/explicit', 2000).source, { kind: 'configured', stateDir: '/explicit' });
  process.env.AIW_STATE = join(home, 'missing');
  assert.deepEqual(seatHealth(undefined, 2000).source, { kind: 'AIW_STATE', stateDir: process.env.AIW_STATE });
  assert.equal(seatHealth(undefined, 2000).seats.size, 0);
});
