// Copies by default; --live requires exclusive daemon ownership. See the recovery guide.
import { copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { backup, DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { planAccountMigration, applyAccountMigration, type IdentityMigration } from '../src/agents/account-migration.ts';
import { atomicWritePrivate } from '../src/store/atomic.ts';
import type { ToolFile } from '../src/agents/private-tools.ts';
import { migrationArgs, migrationError } from '../src/agents/account-migration-cli.ts';
import { validateIdentityMigration } from '../src/agents/account-migration-state.ts';
import { acquireLock, lockHeld } from '../src/daemon/lock.ts';
const hash = (text: string) => createHash('sha256').update(text).digest('hex');

async function main() {
  const { home: input, dryRun, live: allowLive } = migrationArgs(process.argv.slice(2), process.env.HEYA_HOME);
  const home = realpathSync(resolve(input)), live = join(homedir(), '.heya');
  if (!allowLive && (home === live || existsSync(live) && home === realpathSync(live))) throw new Error('live-home-requires---live');
  const configPath = join(home, 'config.json'), toolsPath = join(home, 'agent-tools.json'), dbPath = join(home, 'heya.db');
  const journal = join(home, 'account-identity.pending.json');
  if (lockHeld(join(home, 'daemon.lock')) || lockHeld(join(home, 'daemon.lock.guard'))) throw new Error('stop-daemon-before-migration');
  const release = !dryRun ? acquireLock(join(home, 'daemon.lock')) : undefined;
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(dbPath, { readOnly: dryRun });
    let plan: IdentityMigration;
    const resuming = existsSync(journal);
    if (resuming) {
      plan = JSON.parse(readFileSync(journal, 'utf8'));
      validateIdentityMigration(db, plan);
      if (dryRun) { console.log('pending migration: rerun without --dry-run to finish'); return; }
    } else {
      const configText = readFileSync(configPath, 'utf8'), toolsText = readFileSync(toolsPath, 'utf8');
      const raw = JSON.parse(configText), tools = JSON.parse(toolsText) as ToolFile;
      plan = planAccountMigration(raw, tools, db);
      plan.files = { config: hash(configText), tools: hash(toolsText) };
      for (const warning of plan.warnings) console.warn(warning);
      console.log(plan.changes.length ? plan.changes.join('\n') : 'no changes');
      if (dryRun || !plan.changes.length) return;
      const dir = join(home, `backup/account-identity-${Date.now()}`); mkdirSync(dir, { recursive: true, mode: 0o700 });
      copyFileSync(configPath, join(dir, 'config.json')); copyFileSync(toolsPath, join(dir, 'agent-tools.json'));
      await backup(db, join(dir, 'heya.db'));
      atomicWritePrivate(journal, JSON.stringify(plan));
      console.log(`backup: ${dir}`);
    }
    const checkFiles = () => {
      for (const [file, key] of [[configPath, 'config'], [toolsPath, 'tools']] as const) {
        const current = hash(readFileSync(file, 'utf8'));
        if (plan.files && current !== plan.files[key] && current !== hash(JSON.stringify(plan[key], null, 2) + '\n')) {
          throw new Error('account-identity-source-changed');
        }
      }
    };
    const state = db.prepare("SELECT value FROM migration_state WHERE key='account-identity-v1'").get()?.value;
    const appliedSource = db.prepare("SELECT value FROM migration_state WHERE key='account-identity-v1:source'").get()?.value;
    const applied = (state === 'db-done' || state === 'done') && (plan.source ? appliedSource === plan.source : state === 'db-done');
    if (!resuming || !applied) {
      try { applyAccountMigration(db, plan, checkFiles); }
      catch (error) { if (error instanceof Error && error.message === 'account-identity-source-changed') rmSync(journal); throw error; }
    }
    checkFiles();
    atomicWritePrivate(toolsPath, JSON.stringify(plan.tools, null, 2) + '\n');
    atomicWritePrivate(configPath, JSON.stringify(plan.config, null, 2) + '\n');
    db.prepare("UPDATE migration_state SET value='done' WHERE key='account-identity-v1'").run();
    rmSync(journal);
    console.log('migration done');
  } finally { db?.close(); release?.(); }
}
main().catch(error => { console.error(`account identity migration failed (${migrationError(error)})`); process.exitCode = 1; });
