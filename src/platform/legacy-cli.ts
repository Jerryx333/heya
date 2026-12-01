import { homedir } from 'node:os';
import { join } from 'node:path';
import { isDarwin } from './host.ts';
import { isWindows, heyaStateHome } from './index.ts';
import { redact } from '../security/redact.ts';
import { guardLegacyWindowsTasks, legacyLaunchConfigHome, legacyWindowsTaskKeys, migrateEnvironment, migrateStateHome, preflightStateMigration, removeLegacyLaunchAgents, sameStatePath } from './legacy-brand.ts';

export async function migrateLegacyCli(args: string[]) {
  migrateEnvironment();
  const setupOptions = isDarwin && args[0] === 'setup' ? (await import('../setup/cli.ts')).parseSetupOptions(args) : undefined;
  let legacyLaunchMigration: ReturnType<typeof removeLegacyLaunchAgents> | undefined;
  const home = heyaStateHome();
  const readOnly = ['--version', 'help'].includes(args[0] ?? '') || (args[0] === 'setup' && args.includes('--dry-run'));
  const migrate = !readOnly && !(isWindows && args[0] === 'service');
  const startingSetup = Boolean(setupOptions && setupOptions.start && !process.env.HEYA_AGENT_TOKEN);
  const needsMigration = migrate && preflightStateMigration(home, process.env, homedir(), isWindows, startingSetup);
  const canSwapLaunchAgents = setupOptions && !process.env.HEYA_AGENT_TOKEN
    && (needsMigration || sameStatePath(home, heyaStateHome({}, homedir(), false)));
  if (isDarwin && migrate && (canSwapLaunchAgents || needsMigration)) {
    const { launchAgents, machine, run } = await import('../setup/index.ts');
    const { LAUNCHD_SAFE } = await import('../daemon/launchd-safe.ts');
    const directory = join(homedir(), 'Library', 'LaunchAgents');
    const start = Boolean(canSwapLaunchAgents && setupOptions.start);
    const setupLabels = start ? launchAgents(machine(legacyLaunchConfigHome(home))).map(agent => agent.label) : [];
    if (setupLabels.length) setupLabels.push('ai.heya.watchdog');
    legacyLaunchMigration = removeLegacyLaunchAgents({ directory, uid: process.getuid?.() ?? 0, run,
      unloadScript: LAUNCHD_SAFE, setupLabels, start, peerWatchdogSetup: start ? (await import('../agent/remote-setup.ts')).peerWatchdogSetup : undefined,
      warn: line => console.error(redact(line)) });
  }
  if (isWindows && needsMigration) {
    const { windowsCurrentSid } = await import('./windows-private.ts');
    const { windowsTaskScheduler } = await import('./windows-task.ts');
    guardLegacyWindowsTasks(windowsTaskScheduler(), legacyWindowsTaskKeys(home, windowsCurrentSid()));
  }
  if (migrate) {
    try {
      if (legacyLaunchMigration?.stopped && needsMigration)
        preflightStateMigration(home, process.env, homedir(), isWindows, true);
      migrateStateHome(home, process.env, homedir(), isWindows, line => console.error(redact(line)));
    } catch (error) {
      if (legacyLaunchMigration?.stopped)
        console.error('旧 LaunchAgent 已停。确认数据已回到旧目录后，将 ~/Library/LaunchAgents 内对应的 .plist.retired 改回 .plist，再用原启动方式加载旧服务。');
      throw error;
    }
  }
  return legacyLaunchMigration;
}
