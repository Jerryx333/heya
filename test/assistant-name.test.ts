// Assistant display name: CLI and Mac share one local preference, with no agent identity changes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { macLocalCli, readMacLocal } from '../src/settings/mac-local.ts';

test('assistant name persists, resets, and rejects invalid input without changing the saved name', t => {
  const dir = mkdtempSync(join(tmpdir(), 'heya-assistant-'));
  const before = process.env.HEYA_CONFIG_DIR;
  process.env.HEYA_CONFIG_DIR = dir;
  t.after(() => { if (before === undefined) delete process.env.HEYA_CONFIG_DIR; else process.env.HEYA_CONFIG_DIR = before; rmSync(dir, { recursive: true, force: true }); });
  const out: string[] = [], errors: string[] = [];
  const io = { out: (s: string) => out.push(s), err: (s: string) => errors.push(s) };
  assert.equal(readMacLocal().assistantName, 'Heya');
  assert.equal(macLocalCli(['assistant-name', ' 小禾 '], io), 0);
  assert.equal(readMacLocal().assistantName, '小禾');
  assert.equal(macLocalCli(['assistant-name', '😀'.repeat(40)], io), 0);
  for (const bad of ['😀'.repeat(41), 'A\nB', '\nAlice', 'A\u0000', 'A\u202eB', 'A\u2028B']) {
    assert.equal(macLocalCli(['assistant-name', bad], io), 1);
    assert.equal(readMacLocal().assistantName, '😀'.repeat(40));
  }
  assert.equal(macLocalCli(['assistant-name', '   '], io), 0);
  assert.equal(readMacLocal().assistantName, 'Heya');
  mkdirSync(join(dir, 'assistant-name'));
  const count = out.length;
  assert.equal(macLocalCli(['assistant-name', '小禾'], io), 1);
  assert.equal(out.length, count, 'failed save must not claim success');
  assert.match(errors.at(-1)!, /保存失败/);
});
