// src/providers/legacy-magpie.ts: the list a settings page shows — keys masked, never in
// the clear; agents inferred from the endpoints; a missing file is an empty list, an
// unreadable one is an error the caller shows as「读不到连接工具的数据」. All temp.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MagpieDataError, providerKey, readProviders, summarizeProvider } from '../src/providers/legacy-magpie.ts';
import { maskKey } from '../src/providers/http.ts';

// A fresh key every run: never written into a fixture or into this file.
const key = `sk-fake-${Math.random().toString(36).slice(2)}${Math.random().toString(36).slice(2)}${Math.random().toString(36).slice(2)}`;

function configWith(t: { after: (fn: () => void) => void }, providers: unknown): string {
  const dir = mkdtempSync(join(tmpdir(), 'heya-providers-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'providers.json'), JSON.stringify({ providers }));
  return dir;
}

test('providers: keys are masked, agents are inferred, no clear key is returned', t => {
  const dir = configWith(t, [
    { id: 'a', name: 'A', key, chat: 'http://127.0.0.1:1/v1', responses: 'http://127.0.0.1:1/v1' },
    { id: 'b', name: 'B', anthropic: 'http://127.0.0.1:1/anthropic' },
    { id: 'c', name: 'C', keys: [key, 'sk-second-abcdef'], chat: 'http://127.0.0.1:1/v1' },
  ]);
  const list = readProviders(dir);
  assert.equal(list.length, 3);
  const byId = new Map(list.map(p => [p.id, p]));
  // a: chat + responses → codex only, one key.
  assert.equal(byId.get('a')!.keyMasked, maskKey(key));
  assert.equal(byId.get('a')!.keyCount, 1);
  assert.deepEqual(byId.get('a')!.agents, ['codex']);
  // b: anthropic → claude, no key on file.
  assert.equal(byId.get('b')!.keyMasked, undefined);
  assert.equal(byId.get('b')!.keyCount, 0);
  assert.deepEqual(byId.get('b')!.agents, ['claude']);
  // c: a keys[] array → masked from the first, count is the array length, chat → no agent.
  assert.equal(byId.get('c')!.keyMasked, maskKey(key));
  assert.equal(byId.get('c')!.keyCount, 2);
  assert.deepEqual(byId.get('c')!.agents, []);
  // None of the clear keys may appear anywhere in the summaries.
  const dumped = JSON.stringify(list);
  assert.ok(!dumped.includes(key), 'the clear key is not in the output');
  assert.ok(!dumped.includes('sk-second-abcdef'), 'a second key is not in the output');
});

test('providers: a missing file is an empty list and no key', t => {
  const dir = mkdtempSync(join(tmpdir(), 'heya-providers-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  assert.deepEqual(readProviders(dir), []);
  assert.equal(providerKey(dir, 'anything'), undefined);
});

test('providers: unreadable JSON or a missing providers array is a data error', t => {
  const bad = mkdtempSync(join(tmpdir(), 'heya-providers-'));
  t.after(() => rmSync(bad, { recursive: true, force: true }));
  writeFileSync(join(bad, 'providers.json'), '{not json');
  assert.throws(() => readProviders(bad), MagpieDataError);
  const noList = mkdtempSync(join(tmpdir(), 'heya-providers-'));
  t.after(() => rmSync(noList, { recursive: true, force: true }));
  writeFileSync(join(noList, 'providers.json'), '{"other":[]}');
  assert.throws(() => readProviders(noList), MagpieDataError);
});

test('providers: unknown extra fields are ignored and a missing id falls back to empty', t => {
  const dir = configWith(t, [{ id: 'x', name: 'X', catalog: 'c', website: 'https://x', icon: 'i' }]);
  const list = readProviders(dir);
  assert.equal(list.length, 1);
  assert.equal(list[0]!.id, 'x');
  assert.equal(list[0]!.preset, undefined);
  assert.deepEqual(list[0]!.endpoints, {});
  assert.equal(list[0]!.hasHeaders, false);
});

test('providers: headers are reported without their contents', t => {
  const dir = configWith(t, [{ id: 'h', name: 'H', headers: { 'x-secret': 'value' } }]);
  const list = readProviders(dir);
  assert.equal(list[0]!.hasHeaders, true);
  assert.ok(!JSON.stringify(list).includes('value'), 'header values are not returned');
});

test('providers: providerKey returns the clear key only for a known id', t => {
  const dir = configWith(t, [{ id: 'known', name: 'K', key }]);
  assert.equal(providerKey(dir, 'known'), key);
  assert.equal(providerKey(dir, 'missing'), undefined);
  mkdirSync(join(dir, 'unused'), { recursive: true });
});

test('providers: keyCount counts only nonempty supported keys', () => {
  for (const keys of [[], [''], [{ key: '' }], [{ value: '' }], [null, 1, {}]]) {
    assert.equal(summarizeProvider({ id: 'a', key: '', keys }).keyCount, 0);
  }
  const summary = summarizeProvider({ id: 'a', keys: ['', { key: '' }, key, { key }, { value: key }] });
  assert.equal(summary.keyCount, 3);
  assert.equal(summary.keyMasked, maskKey(key));
  assert.ok(!JSON.stringify(summary).includes(key));
});
