import { isWindows, localProcesses } from '../src/platform/index.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { homeWithConfig, lines, start, waitFor } from './prelaunch-helpers.ts';
test('J4 durable model checkpoint survives kill -9 without recalling committed model step and sends one final reply', { timeout: 90_000 }, async t => {
  const home = homeWithConfig();
  const tool = join(home, 'read.mjs'), calls = join(home, 'model-calls'), release = join(home, 'release');
  writeFileSync(tool, `import { existsSync, appendFileSync } from 'node:fs';\nappendFileSync(${JSON.stringify(join(home, 'tool-calls'))}, process.pid + '\\n');\nwhile (!existsSync(${JSON.stringify(release)})) await new Promise(r => setTimeout(r, 25));\nconsole.log('read result');`);
  writeFileSync(join(home, 'config.json'), JSON.stringify({
    discord: { transport: 'file', ownerUserId: '111', inbox: join(home, 'inbox'), outbox: join(home, 'outbox') },
    model: { provider: 'faux', responses: [{ toolCall: { name: 'read_test', arguments: {} } }, 'checkpoint done'], tokensPerSecond: 0 },
    tools: { read_test: { description: 'offline read', argv: [process.execPath, tool], parameters: {}, level: 'read', timeoutMs: 120_000 } },
  }));
  // fauxBaseline is called by the faux response factory once per model request.
  const driver = join(home, 'driver.ts');
  writeFileSync(driver, `import { appendFileSync } from 'node:fs';\nimport { Store } from ${JSON.stringify(join(process.cwd(), 'src/store/index.ts'))};\nimport { daemon } from ${JSON.stringify(join(process.cwd(), 'src/daemon/index.ts'))};\nconst original = Store.prototype.fauxBaseline;\nStore.prototype.fauxBaseline = function(...args) { appendFileSync(${JSON.stringify(calls)}, 'model\\n'); return original.apply(this, args); };\nawait daemon(process.env.HEYA_HOME!);`);
  const first = start(home, driver), children = [first];
  t.after(async () => { for (const d of children) { d.child.kill('SIGKILL'); await d.exited; } if (existsSync(join(home, 'tool-calls'))) for (const pid of readFileSync(join(home, 'tool-calls'), 'utf8').trim().split('\n')) { if (isWindows && !localProcesses.alive(Number(pid))) continue; try { localProcesses.killTree(Number(pid), 'SIGKILL'); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error; } } rmSync(home, { recursive: true, force: true }); });
  appendFileSync(join(home, 'inbox'), JSON.stringify({ id: 'checkpoint', authorId: '111', dm: true, content: 'read then reply' }) + '\n');
  let checkpointId = 0;
  await waitFor(() => {
    if (first.child.exitCode !== null) throw new Error(first.stderr());
    if (!existsSync(join(home, 'state.db'))) return false;
    const db = new DatabaseSync(join(home, 'state.db'), { readOnly: true });
    try {
      const submission = db.prepare("SELECT conversation_id FROM submissions WHERE json_extract(record, '$.requestId')='discord:checkpoint'").get();
      if (!submission) return false;
      const entries = db.prepare('SELECT id, commit_seq, record FROM entries WHERE conversation_id=?').all(submission.conversation_id!);
      const checkpoint = entries.find(row => {
        const record = JSON.parse(String(row.record));
        return record.model?.some((m: { role: string; content: { type: string; name?: string }[] }) => m.role === 'assistant' && m.content.some(c => c.type === 'toolCall' && c.name === 'read_test'));
      });
      if (!checkpoint) return false;
      assert.ok(Number(checkpoint.commit_seq) > 0); checkpointId = Number(checkpoint.id); return true;
    } catch { return false; } finally { db.close(); }
  });
  await waitFor(() => existsSync(join(home, 'tool-calls')));
  assert.ok(Number(readFileSync(join(home, 'tool-calls'), 'utf8').trim()) > 0, 'tool has started in its own process group');
  assert.equal(readFileSync(calls, 'utf8'), 'model\n');
  assert.equal(lines(join(home, 'outbox')).length, 0);
  first.child.kill('SIGKILL'); assert.equal((await first.exited).signal, 'SIGKILL');
  localProcesses.killTree(Number(readFileSync(join(home, 'tool-calls'), 'utf8').trim()), 'SIGKILL');
  writeFileSync(release, 'resume');
  const second = start(home, driver); children.push(second);
  await waitFor(() => lines(join(home, 'outbox')).length === 1);
  second.child.kill('SIGTERM'); assert.equal((await second.exited).code, 0);
  assert.equal(readFileSync(calls, 'utf8'), 'model\nmodel\n', 'committed tool-call model step must not run twice');
  assert.deepEqual(lines(join(home, 'outbox')).map(row => [row.replyTo, row.content]), [['checkpoint', 'checkpoint done']]);
  const db = new DatabaseSync(join(home, 'state.db'), { readOnly: true });
  try { assert.ok(db.prepare('SELECT id FROM entries WHERE id=?').get(checkpointId)); } finally { db.close(); }
});
