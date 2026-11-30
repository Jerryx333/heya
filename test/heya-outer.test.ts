import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const wrapper = fileURLToPath(new URL('../bin/heya-outer', import.meta.url));
function fixture(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'heya-outer-test-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const root = join(home, 'repos');
  for (const repo of ['aiw', 'agent-use', 'heya']) mkdirSync(join(root, repo), { recursive: true });
  const aiw = join(home, 'aiw');
  writeFileSync(aiw, `#!${process.execPath}
import { readFileSync, statSync, writeFileSync } from 'node:fs';
const args = process.argv.slice(2);
writeFileSync(${JSON.stringify(join(home, 'call.json'))}, JSON.stringify({ args, mode: statSync(args[3]).mode & 0o777, prompt: readFileSync(args[3], 'utf8') }));
process.stdout.write('原样输出\\n' + 'x'.repeat(21000));
process.stderr.write('原样错误\\n');
process.exit(Number(readFileSync(${JSON.stringify(join(home, 'exit'))}, 'utf8')));
`, { mode: 0o700 });
  writeFileSync(join(home, 'exit'), '0');
  const run = (args = ['arch-review', 'heya'], bin = aiw, extra: Record<string, string> = {}) => spawnSync(wrapper, args, {
    env: { ...process.env, HEYA_HOME: home, HEYA_OUTER_ROOT: root, HEYA_AIW_BIN: bin, HEYA_OUTER_REPOS: 'aiw,agent-use,heya', HEYA_OUTER_SEAT: 'codex-sol', ...extra }, encoding: 'utf8',
    timeout: 60_000, // Hang guard only. Node startup can take seconds under full-suite load.
  });
  return { home, root, run };
}

test('repository whitelist rejects paths and invalid arguments before calling aiw', t => {
  const f = fixture(t);
  for (const repo of ['../heya', '/tmp/heya', 'heya/../agent-use', 'unknown', '--heya']) {
    assert.equal(f.run(['arch-review', repo]).status, 64);
  }
  for (const args of [[], ['arch-review'], ['wrong', 'heya'], ['arch-review', 'heya', 'extra']]) assert.equal(f.run(args).status, 64);
  // The whitelist and seat come from the config; without them nothing is reviewed.
  for (const extra of [{ HEYA_OUTER_REPOS: '' }, { HEYA_OUTER_REPOS: 'aiw' }, { HEYA_OUTER_SEAT: '' }, { HEYA_OUTER_SEAT: 'x y' }] as Record<string, string>[])
    assert.equal(f.run(undefined, undefined, extra).status, 64, JSON.stringify(extra));
  rmSync(join(f.root, 'heya'), { recursive: true });
  assert.equal(f.run().status, 64);
  assert.equal(existsSync(join(f.home, 'call.json')), false);
});

for (const code of [0, 7, 75]) test(`correct aiw arguments, template, 0600 cleanup and output/exit passthrough (${code})`, t => {
  const f = fixture(t);
  writeFileSync(join(f.home, 'exit'), String(code));
  for (const repo of ['aiw', 'agent-use', 'heya']) {
    const result = f.run(['arch-review', repo]);
    assert.equal(result.status, code, `signal: ${result.signal}, stderr: ${result.stderr}`);
    assert.equal(result.stdout, '原样输出\n' + 'x'.repeat(21000));
    assert.equal(result.stderr, '原样错误\n');
    const call = JSON.parse(readFileSync(join(f.home, 'call.json'), 'utf8'));
    assert.deepEqual(call.args, ['codex-sol', join(f.root, repo), '900', call.args[3], '--ro', '--no-findings', '--no-fallback']);
    assert.equal(call.mode, 0o600);
    const template = readFileSync(new URL('../prompts/arch-review.md', import.meta.url), 'utf8');
    assert.equal(call.prompt, template.replaceAll('{repo}', repo));
    assert.equal(existsSync(call.args[3]), false);
    assert.equal(existsSync(join(call.args[3], '..')), false);
  }
});

test('aiw failure deletes the prompt directory and missing executable returns failure', t => {
  const f = fixture(t);
  // Record the prompt path before the fake aiw exits with a failure.
  const aiw = join(f.home, 'fail-aiw');
  writeFileSync(aiw, `#!${process.execPath}
import { writeFileSync } from 'node:fs';
writeFileSync(${JSON.stringify(join(f.home, 'prompt-path'))}, process.argv[5]);
process.exit(126);
`, { mode: 0o700 });
  const result = f.run(undefined, aiw);
  assert.equal(result.status, 126);
  assert.equal(existsSync(readFileSync(join(f.home, 'prompt-path'), 'utf8')), false);
  assert.equal(f.run(undefined, join(f.home, 'missing-aiw')).status, 126);
});
