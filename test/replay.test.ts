import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { difference, digest, loadCassette, scrub, slug, validate, type Cassette } from './replay/cassette.ts';
import { expectedState, offlineDispatch, replayConfig } from './replay/flow.ts';
import { waitFor } from './prelaunch-helpers.ts';

// Recorded Claude Code / codex flows played back against the real daemon
// (docs/spec/operations.md「录制回放」): a CLI whose hooks or transcripts changed shape, or a
// heya that reads them differently, fails here. Re-record with scripts/replay-record.ts.
const DIR = join(import.meta.dirname, 'cassettes');
const cassettes = readdirSync(DIR).filter(name => name.endsWith('.json')).sort();

test('replay: the cassettes are sealed, bounded and hold no home path or secret', () => {
  assert.ok(cassettes.length >= 3);
  for (const name of cassettes) {
    const text = readFileSync(join(DIR, name), 'utf8');
    assert.doesNotMatch(text, /\/Users\//, name);
    const cassette = loadCassette(join(DIR, name));
    assert.equal(`${cassette.name}.json`, name);
    // Changing any frame breaks the seal.
    const edited = structuredClone(cassette);
    (edited.frames[0] as Record<string, unknown>).id = 'tampered';
    assert.throws(() => validate(edited, statSync(join(DIR, name)).size), /hash mismatch/);
    // So does carrying a home path, sealed or not.
    const leaky = structuredClone(cassette);
    leaky.frames.push({ t: 'owner', id: 'x', content: '/Users/someone/.ssh' });
    leaky.sha256 = digest(leaky);
    assert.throws(() => validate(leaky, 1000), /home path/);
  }
});

for (const name of cassettes) {
  test(`replay: ${name.replace(/\.json$/, '')}`, { timeout: 90_000 }, async t => {
    const cassette: Cassette = loadCassette(join(DIR, name));
    const home = mkdtempSync(join(tmpdir(), 'heya-replay-'));
    t.after(() => rmSync(home, { recursive: true, force: true }));
    mkdirSync(join(home, 'logs'));
    mkdirSync(join(home, 'home'));
    const aiw = offlineDispatch(home);
    writeFileSync(join(home, 'inbox'), '');
    writeFileSync(join(home, 'config.json'), JSON.stringify(replayConfig(home, cassette.agent)));
    let stderr = '';
    // No network, no login: HOME is empty and the agent CLIs are never started.
    const child = spawn(process.execPath, [join(import.meta.dirname, 'replay', 'player.ts'), join(DIR, name)], {
      env: { PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, TZ: process.env.TZ, LANG: 'en_US.UTF-8', NODE_ENV: 'test', HEYA_HOME: home, HOME: join(home, 'home'), HEYA_AIW_BIN: aiw },
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    child.stderr.on('data', chunk => { stderr += chunk; });
    const exited = new Promise(resolve => child.on('exit', resolve));
    t.after(async () => { child.kill('SIGKILL'); await exited; });
    const verdict = () => {
      try { return JSON.parse(readFileSync(join(home, 'replay-verdict.json'), 'utf8')) as { done: boolean; failures: string[] }; }
      catch { return undefined; }
    };
    await waitFor(() => verdict()?.done || child.exitCode !== null, 60_000).catch(() => {});
    assert.deepEqual(verdict()?.failures, [], stderr.slice(-2000));
    assert.equal(verdict()?.done, true, stderr.slice(-2000));
    // The end state in heya.db, once the last delivery has landed.
    const places: [string, string][] = [[realpathSync(home), '<HEYA_HOME>'], [home, '<HEYA_HOME>'], [join(home, 'replay-transcripts'), '<TRANSCRIPTS>'],
      [slug(home), '<HEYA_HOME_SLUG>'], [join(home, 'home'), '<HOME>']];
    const state = () => scrub(existsSync(join(home, 'heya.db')) ? expectedState(home) : {}, places);
    // Both sides masked alike: the recording's masks may predate a newer one.
    const want = scrub(cassette.expect, places);
    await waitFor(() => !difference(want, state()), 10_000).catch(() => {});
    assert.equal(difference(want, state()), undefined);
    assert.deepEqual(verdict()?.failures, []);
    child.kill('SIGTERM');
    await exited;
  });
}
