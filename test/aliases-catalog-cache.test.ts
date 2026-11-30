import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, renameSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store/index.ts';
import { resolveName } from '../src/agents/aliases.ts';

// The parsed catalog is kept between calls, but a changed config.json is read again at once.
test('seat names follow a config change at once though the catalog is kept between calls', t => {
  const home = mkdtempSync(join(tmpdir(), 'heya-alias-cache-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const store = new Store(join(home, 'heya.db'));
  t.after(() => store.close());
  const write = (canonical: string) => {
    const agents = { codex: { runner: 'codex', accounts: { [canonical]: { label: 'x', cost: 'subscription', private: false, models: ['m'], aliases: ['old'] } } } };
    writeFileSync(join(home, 'next.json'), JSON.stringify({ agents }));
    renameSync(join(home, 'next.json'), join(home, 'config.json'));
  };
  write('first');
  assert.equal(resolveName(store, 'codex/old:m', 'main')?.pick.account, 'first');
  assert.equal(resolveName(store, 'codex/old:m', 'main')?.pick.account, 'first');
  write('second');
  assert.equal(resolveName(store, 'codex/old:m', 'main')?.pick.account, 'second');
  rmSync(join(home, 'config.json'));
  assert.equal(resolveName(store, 'codex/old:m', 'main')?.pick.account, 'old');
});
