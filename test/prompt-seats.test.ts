import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store/index.ts';
import { registerRoster } from '../src/team/context.ts';
import { verifiedPromptAllow } from '../src/team/prompt-seats.ts';
import { taskAllowLine } from '../src/agent/task-paragraphs.ts';

test('名单排除未登记、停用、能力未核实的座位并说明空栏', t => {
  const home = mkdtempSync(join(tmpdir(), 'heya-prompt-seats-'));
  const store = new Store(join(home, 'heya.db'));
  const previous = process.env.HEYA_AIW_BIN;
  t.after(() => {
    if (previous === undefined) delete process.env.HEYA_AIW_BIN;
    else process.env.HEYA_AIW_BIN = previous;
    store.close(); rmSync(home, { recursive: true, force: true });
  });
  const binDir = join(home, 'bin');
  mkdirSync(binDir);
  const bin = join(binDir, 'aiw');
  writeFileSync(bin, '');
  process.env.HEYA_AIW_BIN = bin;
  const local = join(home, 'local.json');
  const cli = { kind: 'cli', adapter: 'codex' };
  writeFileSync(join(home, 'seats.json'), JSON.stringify({
    seats: { ready: cli, off: { ...cli, disabled_by_user: true }, unknown: { kind: 'cli' }, readonly: { ...cli, ro_only: true } },
    fallback: {},
  }));
  writeFileSync(local, '{}');
  registerRoster(store, { aiwConfig: local });
  const allow = verifiedPromptAllow(store, { write: 'missing+off+readonly+ready', review: 'off+unknown', draft: 'unknown+ready' });
  // 写代码要核实能写；评审和起草与 heya task pick 一样不另要能力，能力未核实的 unknown 留着（DeepSeek 评审 #1337）。
  assert.deepEqual(allow, { write: 'ready', review: 'unknown', draft: 'unknown+ready' });
  const empty = verifiedPromptAllow(store, { write: 'missing+off+readonly', review: 'off+missing', draft: null });
  assert.deepEqual(empty, { write: null, review: null, draft: null });
  assert.match(taskAllowLine(empty), /本机无可派座位，自己做.*本机无可用评审座位：按清单自查，回报写明缺独立评审/);
});
