import { materializeMigrationFiles, MigrationFormatError, probeMigrationFiles } from './file-compatibility.ts';
import { createWriteStream } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pipeline } from 'node:stream/promises';
import { createGunzip } from 'node:zlib';
import { command } from './command.ts';
import { productionNode, withWorktree } from './check.ts';
import type { Host, HostStep } from './hosts.ts';
import { Refused } from './target.ts';

function inspect(file: string) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    if (db.prepare('PRAGMA integrity_check').get()?.integrity_check !== 'ok' || db.prepare('PRAGMA foreign_key_check').get()) {
      throw new Error('备份数据库完整性检查失败');
    }
    const schema = db.prepare("SELECT name,type,sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' AND sql IS NOT NULL").all();
    return new Map(schema.map(row => {
      const name = String(row.name);
      const columns = row.type === 'table' ? db.prepare('SELECT name,type,pk FROM pragma_table_info(?)').all(name) : undefined;
      return [name, { sql: String(row.sql), columns }];
    }));
  } finally { db.close(); }
}

async function migrate(root: string, home: string, host: Host) {
  const stages = ['初始化 Store', '读取副本', '关闭 Store'];
  const result = await command(productionNode, ['--input-type=module', '-e', `
    import { Store } from './src/store/index.ts';
    const stages = ${JSON.stringify(stages)};
    let stage = 0;
    try {
      const store = new Store(process.argv[1], { owner: true });
      try {
        stage = 1;
        store.db.prepare('SELECT key,value FROM metadata LIMIT 1').all();
        store.db.prepare('SELECT id,status FROM outbox LIMIT 1').all();
      } finally {
        const previous = stage;
        stage = 2;
        store.close();
        stage = previous;
      }
    } catch {
      console.error(stages[stage]);
      process.exitCode = 1;
    }
  `, join(home, 'heya.db')], { cwd: root, timeout: 60_000,
    env: { HOME: home, HEYA_HOME: home, PATH: '/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin' } })
    .catch(() => ({ code: 125, out: '', err: '' }));
  if (result.code) {
    const stage = result.err.trimEnd().split('\n').at(-1);
    const detail = stage && stages.includes(stage) ? `，阶段 ${stage}` : '';
    throw new Error(`${host.name} Store 副本迁移：退出 ${result.code}，已接收 ${Buffer.byteLength(result.out)} 字节${detail}`);
  }
}

export async function checkCompatibility(repo: string, hosts: Host[], prev: string[], commit: string, step: HostStep, allowSchema = false, options: {
  files?: boolean; rollback?: boolean; reportProgress?: (detail: string) => void;
} = {}) {
  try {
    await withWorktree(repo, commit, async next => {
      for (const [i, host] of hosts.entries()) {
        const home = await mkdtemp(join(tmpdir(), 'heya-deploy-compat-'));
        try {
          const snapshot = (await step(host, 'status', ['snapshot'], options.reportProgress)).snapshot;
          if (!snapshot) throw new Error('一致性备份为空');
          const db = join(home, 'heya.db');
          try {
            await pipeline([Buffer.from(snapshot, 'base64')], createGunzip(), createWriteStream(db, { mode: 0o600 }));
          }
          catch { throw new Error(`${host.name} snapshot 解压失败，已接收 ${snapshot.length} 字节`); }
          const before = inspect(db);
          await migrate(next, home, host);
          if (options.files) {
            await materializeMigrationFiles(home, await step(host, 'status', ['migration-files']));
            await probeMigrationFiles(next, home, !options.rollback);
          }
          const after = inspect(db);
          for (const [name, old] of allowSchema ? [] : before) {
            const updated = after.get(name);
            if (!updated || (old.columns
              ? !old.columns.every(column => updated.columns?.some(value => JSON.stringify(value) === JSON.stringify(column)))
              : updated.sql !== old.sql)) throw new Error(`现有数据库对象不兼容：${name}`);
          }
          await withWorktree(repo, prev[i]!, async old => {
            if (options.files && !options.rollback) {
              try { await probeMigrationFiles(old, home, false); }
              catch (error) {
                if (!(error instanceof MigrationFormatError)) throw error;
                if (!allowSchema) throw new Refused(`${host.name} 旧版无法读取新版启动迁移文件：${(error as Error).message}。人工确认后可用 --allow-schema`);
              }
            }
            await migrate(old, home, host);
            inspect(db);
          }, true);
        } finally { await rm(home, { recursive: true, force: true }); }
      }
    }, true);
  } catch (error) {
    if (error instanceof Refused) throw error;
    throw new Refused(`数据迁移副本演练失败，需人工部署方案：${(error as Error).message}`);
  }
}
