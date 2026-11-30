import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, normalize } from 'node:path';
import { command } from './command.ts';
import { productionNode } from './check.ts';
import type { StepOut } from './hosts.ts';

const paths = {
  'migration.config.json': 'config.json',
  'migration.provider_sync.json': 'provider-sync.json',
  'migration.provider_migration.json': 'provider-migration.json',
  'migration.provider_identity_cleanup.json': 'provider-identity-cleanup.json',
  'migration.agent_tools.json': 'agent-tools.json',
  'migration.runtime_aiw_seats.json': 'runtime/aiw-seats.json',
  'migration.backup_config.agents_last_good.json': 'backup/config.agents-last-good.json',
} as const;

export async function materializeMigrationFiles(home: string, out: StepOut) {
  if (!out['migration.config.json']) throw new Error('启动迁移文件副本缺少 config.json');
  for (const [key, name] of Object.entries(paths)) {
    const payload = out[key];
    if (payload === undefined) continue;
    const path = join(home, name);
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    await writeFile(path, Buffer.from(payload, 'base64'), { mode: 0o600 });
  }
  // The guard rules file config.json names under ~, placed where the drill's HOME expects it.
  const rules = out['migration.guard_rules_path'], body = out['migration.guard_rules'];
  if (rules !== undefined && body !== undefined) {
    if (!rules || isAbsolute(rules) || normalize(rules) !== rules || rules.split('/').includes('..')) throw new Error('守卫规则文件路径无效');
    // Never over a migration file copied above, or the drill would check the wrong contents.
    // Compared by first segment and without case: the volume may be case-insensitive.
    const first = rules.split('/')[0]!.toLowerCase();
    if (first.startsWith('heya.db') || Object.values(paths).some(name => name.split('/')[0] === first)) {
      throw new Error('守卫规则文件路径和启动迁移文件重名');
    }
    const path = join(home, rules);
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    await writeFile(path, Buffer.from(body, 'base64'), { mode: 0o600 });
  }
}

export class MigrationFormatError extends Error {}

export async function probeMigrationFiles(root: string, home: string, migrate: boolean) {
  const result = await command(productionNode, ['--input-type=module', '-e', `
    import { existsSync } from 'node:fs';
    import { createRequire } from 'node:module';
    const load = createRequire(import.meta.url);
    const [home, mode] = process.argv.slice(1);
    let stage = '';
    try {
      const { readConfig } = load('./src/config/index.ts');
      stage = 'config.json';
      readConfig(home);
      stage = '';
      const keychain = { read: async () => undefined, write: async () => { throw new Error('offline'); }, delete: async () => { throw new Error('offline'); } };
      if (existsSync('./src/providers/migrate.ts')) {
        const { migrationState, migrateConfiguredProviders } = load('./src/providers/migrate.ts');
        stage = 'provider-migration.json';
        migrationState(home, true);
        if (mode === 'migrate') {
          await migrateConfiguredProviders(home, { home, applications: home, keychain });
          stage = 'config.json';
          readConfig(home);
        }
      }
      stage = '';
      if (existsSync('./src/providers/sync.ts')) {
        const { ProviderSync } = load('./src/providers/sync.ts');
        stage = 'provider-sync.json';
        new ProviderSync(home);
      }
      if (mode === 'migrate' && existsSync('./src/providers/service.ts')) {
        const { ApiProviders } = load('./src/providers/service.ts');
        stage = 'provider-identity-cleanup.json';
        const service = new ApiProviders({ heyaHome: home, keychain, changed() {},
          legacyRead: async () => ({ status: 1, stdout: '' }),
          fetch: async () => { throw new Error('offline'); } });
        try {
          await service.adoptLegacy(10_000, false);
          try { await service.migrateIdentity(10_000); }
          catch (error) {
            // A valid pending cleanup requires production keys to finish.
            if (error?.message !== 'cleanup-pending') throw error;
          }
        } finally { service.close(); }
        stage = 'config.json';
        readConfig(home);
      }
      console.log('ok');
    } catch {
      console.log(stage);
      process.exitCode = 1;
    }
  `, home, migrate ? 'migrate' : 'read'], { cwd: root, timeout: 60_000,
    env: { HOME: home, HEYA_HOME: home, PATH: '/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin' } });
  if (!result.code && result.out.trim() === 'ok') return;
  const stage = result.out.trim().split('\n').at(-1);
  if (result.code === 1 && ['config.json', 'provider-migration.json', 'provider-sync.json', 'provider-identity-cleanup.json'].includes(stage ?? '')) {
    throw new MigrationFormatError(`无法读取或迁移 ${stage}`);
  }
  throw new Error('启动迁移文件读取程序执行失败');
}
