import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

// Match exact source lines, not entire files: a new contraction in an allowed file must fail too.
const allowed: [string, string, string][] = [
  ["src/agents/cli.ts", "store.db.exec(`DROP TABLE IF EXISTS ${table}`); store.db.exec(sql);", "explicit reset command"],
  ["src/store/agents.ts", "db.exec('DROP TABLE IF EXISTS seat_roles; DROP TABLE IF EXISTS seat_models;');", "owner startup or explicit catalog cutover"],
  ["src/store/agents.ts", "for (const column of ['fallback', 'fallbackOwned', 'migrated']) if (present.has(column)) db.exec(`ALTER TABLE team_policy DROP COLUMN ${column}`);", "owner startup or explicit catalog cutover"],
  ["src/store/agents.ts", "if (table(db, 'team_policy') && columns(db, 'team_policy').has('preference')) db.exec('ALTER TABLE team_policy DROP COLUMN preference');", "owner-only startup cleanup"],
  ["src/store/agents.ts", "if (table(db, 'task_order_runs') && columns(db, 'task_order_runs').has('strength')) db.exec('ALTER TABLE task_order_runs DROP COLUMN strength');", "owner-only startup cleanup"],
  ["src/store/index.ts", "DROP TABLE outbox;", "existing same-name table rebuild"],
  ["src/store/index.ts", "ALTER TABLE outbox_migration RENAME TO outbox;`);", "existing same-name table rebuild"],
  ["src/store/index.ts", "if (options.owner) this.db.exec('DROP TABLE IF EXISTS agent_resends; DROP TABLE IF EXISTS app_task_reviews;');", "owner-only startup cleanup"],
  ["src/store/index.ts", "DROP TABLE ${table};", "existing same-name table rebuild"],
  ["src/store/index.ts", "ALTER TABLE ${table}_migration RENAME TO ${table};`);", "existing same-name table rebuild"],
  ["src/store/shadow.ts", "db.exec('DROP TABLE shadow_calls');", "existing same-name table rebuild"],
  ["src/deploy/target.ts", "const dropTable = /^DROP TABLE (?:IF EXISTS )?\\S+/;", "deploy gate pattern that detects contractions, not SQL"],
  ["src/deploy/target.ts", "const alterTable = /^ALTER TABLE (?:\"[^\"]+\"|`[^`]+`|\\[[^\\]]+\\]|\\S+) ((?:DROP COLUMN|RENAME TO) \\S+)/;", "deploy gate pattern that detects contractions, not SQL"],
  ["src/team/policy.ts", "if (owner && db.prepare('PRAGMA table_info(source_prefs)').all().some(row => row.name === 'creditsMode')) db.exec('ALTER TABLE source_prefs DROP COLUMN creditsMode');", "owner-only startup cleanup"],
];
test('schema contractions require a reviewed owner gate or explicit migration exemption', () => {
  const root = join(import.meta.dirname, '..');
  const remaining = new Map(allowed.map(([path, line, reason]) => [`${path}:${line}`, reason]));
  const unexpected: string[] = [];
  const scan = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) { scan(path); continue; }
      if (!entry.name.endsWith('.ts')) continue;
      const lines = readFileSync(path, 'utf8').split('\n');
      // Also detect SQL split across lines.
      const text = lines.join('\n'), pattern = /\b(?:DROP\s+(?:COLUMN|TABLE)|RENAME\s+(?:COLUMN|TO))\b/gi;
      const matched = new Set<number>();
      for (const match of text.matchAll(pattern)) matched.add(text.slice(0, match.index).split('\n').length - 1);
      for (const index of matched) {
        const file = relative(root, path), line = lines[index]!.trim();
        if (!remaining.delete(`${file}:${line}`)) unexpected.push(`${file}:${index + 1}: ${line}`);
      }
    }
  };
  scan(join(root, 'src'));
  assert.deepEqual(unexpected, [], 'New schema contraction: gate startup cleanup behind Store owner, or document an explicit command/same-name rebuild exemption, then add the exact line and reason to this allowlist.');
  assert.deepEqual([...remaining.keys()], [], 'Remove or update stale schema contraction exemptions.');
});
