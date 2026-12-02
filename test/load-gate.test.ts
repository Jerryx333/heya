import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LoadGate } from '../src/agent/load-gate.ts';

function fixture(t: TestContext, body: string) {
  const home = mkdtempSync(join(tmpdir(), 'load-gate-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const command = join(home, 'aiw'), calls = join(home, 'calls');
  writeFileSync(command, `#!${process.execPath}\nconst fs = require('node:fs');\nfs.appendFileSync(${JSON.stringify(calls)}, '1');\nif (JSON.stringify(process.argv.slice(2)) !== '["slot","--check","--json"]') process.exit(2);\n${body}`, { mode: 0o700 });
  let now = 0, pokes = 0;
  let done!: () => void;
  let refreshed = new Promise<void>(resolve => { done = resolve; });
  const gate = new LoadGate({ command, now: () => now, poke: () => { pokes++; done(); } });
  return { gate, command, calls, pokes: () => pokes, wait: () => refreshed,
    advance: (ms: number) => { now += ms; refreshed = new Promise<void>(resolve => { done = resolve; }); } };
}

test('load gate: synchronous cache, one in-flight check, 30 seconds from completion, refresh pokes', async t => {
  const f = fixture(t, 'setTimeout(() => { console.log(JSON.stringify({overloaded:true, reason:"swap"})); process.exit(75); }, 50);');
  for (let i = 0; i < 20; i++) assert.deepEqual(f.gate.overloaded(), { overloaded: false });
  await f.wait();
  assert.deepEqual(f.gate.overloaded(), { overloaded: true, reason: 'swap' });
  f.advance(29_999);
  f.gate.overloaded();
  assert.equal(readFileSync(f.calls, 'utf8'), '1');
  assert.equal(f.pokes(), 1);
  writeFileSync(f.command, `#!${process.execPath}\nconsole.log('{"overloaded":false}');`, { mode: 0o700 });
  f.advance(1);
  assert.equal(f.gate.overloaded().overloaded, true);
  await f.wait();
  assert.deepEqual(f.gate.overloaded(), { overloaded: false });
  assert.equal(f.pokes(), 2);
});

for (const [name, body] of [
  ['healthy', 'console.log(\'{"overloaded":false}\');'],
  ['failure', 'console.log(\'{"overloaded":true}\'); process.exit(1);'],
  ['bad JSON', 'console.log("bad"); process.exit(75);'],
  ['invalid shape', 'console.log(\'{"overloaded":"true"}\');'],
  ['missing command', ''],
  ['timeout', 'console.log(\'{"overloaded":true}\'); setInterval(() => {}, 1000);'],
]) test(`load gate: ${name} fails open`, { timeout: 10_000 }, async t => {
  const f = fixture(t, body);
  if (name === 'missing command') rmSync(f.command);
  assert.deepEqual(f.gate.overloaded(), { overloaded: false });
  await f.wait();
  assert.deepEqual(f.gate.overloaded(), { overloaded: false });
  assert.equal(f.pokes(), 1);
});
