import { jsonHelp, LEDGER_ERRORS, MOVED_HERE, taskEventsUsage, taskUsage } from './cli-text.ts';
import { taskStartHint } from './agent/owner-labels.ts';
import { callName, useLocalPersonal } from './agent/personal.ts';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, dirname } from 'node:path';
import { isDarwin } from './platform/host.ts';
import { isWindows, manualDaemon, heyaStateHome } from './platform/index.ts';
import { fileURLToPath } from 'node:url';
import { redact } from './security/redact.ts';
import { hasLegacyDefaultState, legacyLaunchConfigHome, migrateEnvironment, migrateStateHome, removeLegacyLaunchAgents, sameStatePath } from './platform/legacy-brand.ts';
const args = process.argv.slice(2);
try {
  migrateEnvironment();
  const setupOptions = isDarwin && args[0] === 'setup' ? (await import('./setup/cli.ts')).parseSetupOptions(args) : undefined;
  let legacyLaunchMigration: ReturnType<typeof removeLegacyLaunchAgents> | undefined;
  const home = heyaStateHome();
  const readOnly = ['--version', 'help'].includes(args[0] ?? '') || (args[0] === 'setup' && args.includes('--dry-run'));
  const canSwapLaunchAgents = setupOptions && !process.env.HEYA_AGENT_TOKEN && sameStatePath(home, heyaStateHome({}, homedir(), false));
  if (isDarwin && !readOnly && (canSwapLaunchAgents || hasLegacyDefaultState(home))) {
    const { launchAgents, machine, run } = await import('./setup/index.ts');
    const { LAUNCHD_SAFE } = await import('./daemon/launchd-safe.ts');
    const directory = join(homedir(), 'Library', 'LaunchAgents');
    const start = Boolean(canSwapLaunchAgents && setupOptions.start);
    const setupLabels = start ? launchAgents(machine(legacyLaunchConfigHome(home))).map(agent => agent.label) : [];
    if (setupLabels.length) setupLabels.push('ai.heya.watchdog');
    legacyLaunchMigration = removeLegacyLaunchAgents({ directory, uid: process.getuid?.() ?? 0, run,
      unloadScript: LAUNCHD_SAFE, setupLabels, start, peerWatchdogSetup: start ? (await import('./agent/remote-setup.ts')).peerWatchdogSetup : undefined,
      warn: line => console.error(redact(line)) });
  }
  if (!readOnly && !(isWindows && args[0] === 'service')) migrateStateHome(home, process.env, homedir(), isWindows,
    line => console.error(redact(line)));
  // First of all, before anything loads: Claude Code's apiKeyHelper and Codex's
  // auth.command run this on every session start, so it must not pull in the config.
  if (args[0] === 'magpie') {
    const { magpieKeyCli } = await import('./providers/legacy-magpie.ts');
    process.exitCode = await magpieKeyCli(args.slice(1));
  } else if (args[0] === 'read-secret') {
    const { readSecretCli } = await import('./providers/file-keys.ts');
    process.exitCode = readSecretCli(heyaStateHome(), args.slice(1));
  } else if (args[0] === 'read-key-file') {
    const { readInitKeyCli } = await import('./setup/init-key.ts');
    process.exitCode = readInitKeyCli(heyaStateHome(), args.slice(1));
  } else if (isWindows && args[0] === 'desktop-credentials' && args.length === 3) {
    const { windowsDesktopCredentials } = await import('./setup/windows-desktop-credentials.ts');
    process.exitCode = windowsDesktopCredentials(args[1], args[2]);
  } else if (isWindows && args[0] === 'setup' && args[1] === 'windows') {
    const { windowsSetupCli } = await import('./setup/windows-setup.ts');
    process.exitCode = await windowsSetupCli(heyaStateHome(), args.slice(2));
  } else {
  const { heyaHome, readConfig, readSearchSettings } = await import('./config/index.ts');
  // A moved task uses the receiving computer's personal settings. Key reads need neither.
  useLocalPersonal(heyaHome());
  if (args[0] === 'provider' && args[1] === 'migrate' && args.length === 2) {
    const { migrateProviders, notifyMigration } = await import('./providers/migrate.ts');
    const { Store } = await import('./store/index.ts');
    const { defaultOutlet, APP_OUTLET } = await import('./channels/outlet.ts');
    const home = heyaHome(), config = readConfig(home), store = new Store(join(home, 'heya.db'));
    try {
      const result = await migrateProviders({ heyaHome: home, notify: failure => notifyMigration(store, config.app ? APP_OUTLET : defaultOutlet(config.discord), failure) });
      if (result.migrated.length) (await import('./settings/notify.ts')).settingsChanged(home, { restart: true });
      console.log(JSON.stringify(result));
      if (result.failed.length) process.exitCode = 1;
    } finally { store.close(); }
  } else if (args.length === 1 && args[0] === '--version') {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string };
    console.log(redact(pkg.version));
  } else if (args[0] === 'trash') {
    try { await (await import('./agent/trash.ts')).trashCli(heyaHome(), args.slice(1)); }
    catch (error) { console.error(redact((error as Error).message)); process.exitCode = 1; }
  } else if (isWindows && args[0] === 'service') {
    try { process.exitCode = await (await import('./daemon/windows-service.ts')).windowsService(heyaHome(), args.slice(1)); }
    catch (error) { console.error(redact(`heya service ${args[1] === 'run' ? 'run' : args[1] === 'install' ? 'install' : 'uninstall'}：${(error as Error).message}`)); process.exitCode = 1; }
  } else if (isWindows && args[0] === 'daemon' && args[1] === 'restart') {
    process.exitCode = await (await import('./daemon/windows-service.ts')).restartWindowsDaemon(heyaHome(), args.slice(2));
  } else if (args[0] === 'daemon' && (args.length === 1 || (isWindows && args.length === 2 && args[1] === '--windows-supervised' && process.send))) {
    const supervised = isWindows && args.length === 2;
    const disconnected = () => process.exit(71);
    if (supervised) process.once('disconnect', disconnected);
    if (isWindows && !supervised) process.once('exit', (await import('./daemon/windows-service.ts')).enterManualWindowsDaemon(heyaHome()));
    const { clearStandbyYield, markCleanStop, standbyAfterRestart, yieldToStandby } = await import('./daemon/standby.ts');
    // Right after a clean stop the standby is asked in the background; holding the marker, it stops this one again.
    // Before daemon has its SIGTERM handler, a signal would kill it and launchd would start it again: exit 0 then (codex-sol).
    let yielded = false;
    const later = standbyAfterRestart(heyaHome(), undefined, undefined, undefined, undefined, process.env.XPC_SERVICE_NAME);
    void later?.then(holds => {
      if (!holds) { clearStandbyYield(heyaHome()); return; }
      yielded = true;
      if (process.listenerCount('SIGTERM') > 0) process.kill(process.pid, 'SIGTERM'); else process.exit(0);
    });
    if (isWindows || later || !yieldToStandby(heyaHome(), undefined, undefined, process.env.XPC_SERVICE_NAME)) {
      if (!later) clearStandbyYield(heyaHome());
      // A main thread stuck in native code runs no timers: the watchdog is a thread.
      const watchdog = (await import('./daemon/watchdog.ts')).startWatchdog(heyaHome(), { armed: false }); // armed by daemon() once the store is open
      // Before anything dials out: every fetch of this process stays on HTTP/1.1 (core/http1.ts).
      (await import('./core/http1.ts')).fetchOverHttp1();
      // Context sizes from Codex's own catalog: this process only, never tests or one-off scripts that load daemon.
      const context = await import('./models/context-window.ts'); context.useCodexContextSource(context.readCodexContextWindows);
      // macOS dials early; Windows checks the private state in daemon first.
      const relay = isWindows ? undefined : (await import('./daemon/relay-fallback.ts')).startDaemonRelay(heyaHome());
      // Every way out stops the links and lets relay.lock go, a module that does not load too (codex-sol).
      try {
        const { daemon } = await import('./daemon/index.ts');
        await daemon(heyaHome(), { ...(relay ? { relay } : {}), ...(supervised ? {
          windowsActiveChanged: (await import('./daemon/windows-activation.ts')).hostedWindowsActivation(heyaHome())?.releaseForUpdate,
          windowsService: (ready: boolean) => { if (process.connected) process.send?.(ready ? 'daemon-ready' : 'daemon-stopping', () => {}); },
        } : {}) });
        // Only a stop that was not a step aside, nor one with an exit code, lets the next start skip the wait.
        // A batched restart (restart-queue.ts RESTART_DUE) is a clean stop too, like a kickstart's SIGTERM.
        if (!yielded && (!process.exitCode || process.exitCode === 77)) markCleanStop(heyaHome());
      } finally {
        relay?.stop();
        // The standby still being asked gets its answer first (ssh's own 15 s bound): holding, it steps aside.
        await later?.catch(() => false);
        watchdog.stop();
        if (supervised) { process.off('disconnect', disconnected); if (process.connected) process.disconnect?.(); }
        // Stopped is stopped: a handle left open must not keep this process, and launchd's next start, waiting.
        (await import('./daemon/exit.ts')).exitWhenStuck();
      }
    }
  } else if (isWindows && (args[0] === 'launchd' || args[0] === 'relay')) {
    console.error(manualDaemon);
    process.exitCode = 1;
  } else if (args.length === 1 && args[0] === 'relay') {
    // The relay service, launchd's ai.heya.relay (docs/design/relay-service.md): holds the phones'
    // sessions while the daemon restarts. Stepping aside for the standby, or stopped: exit 0.
    const { runRelayService } = await import('./relay/service.ts');
    const stop = new AbortController();
    const quit = () => stop.abort();
    process.on('SIGTERM', quit); process.on('SIGINT', quit);
    await runRelayService(heyaHome(), { signal: stop.signal });
    process.exit(0);
  } else if (args[0] === 'daemon' && args[1] === 'restart' && ['--if-idle', '--if-idle --wait', '--now'].includes(args.slice(2).join(' '))) {
    // --if-idle: record a request; the daemon restarts once for all of them, at least 15 minutes
    // after it started and idle (src/daemon/restart-queue.ts); --wait until that restart is done.
    // --now: the immediate restart, for incidents; it still checks idle like Rex's server.stop if_idle.
    const { execFileSync } = await import('node:child_process');
    const { daemonJobFor, launchdJobPid } = await import('./daemon/launchd.ts');
    const printJob = (label: string) => {
      try { return execFileSync('launchctl', ['print', `gui/${process.getuid!()}/${label}`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); } catch { return null; }
    };
    let dbPid: string | null = null;
    try {
      const { DatabaseSync } = await import('node:sqlite');
      const db = new DatabaseSync(join(heyaHome(), 'heya.db'), { readOnly: true });
      try { const v = (db.prepare("SELECT value FROM metadata WHERE key='pid'").get() as { value?: string } | undefined)?.value; dbPid = v ? String(JSON.parse(v)) : null; }
      finally { db.close(); }
    } catch { /* No heya.db: the restart says the daemon is not running. */ }
    const label = daemonJobFor(dbPid, printJob), job = `gui/${process.getuid!()}/${label}`;
    const launchdPid = () => launchdJobPid(printJob(label));
    const out = (line: string) => console.log(line), err = (line: string) => console.error(line);
    if (args[2] === '--now') {
      const { restartIfIdle } = await import('./daemon/restart.ts');
      process.exitCode = await restartIfIdle(heyaHome(), { now: () => Date.now(), launchdPid, label,
        kickstart: () => { execFileSync('launchctl', ['kickstart', '-k', job], { stdio: 'inherit' }); }, out, err });
    } else {
      const { requestRestart } = await import('./daemon/restart-queue.ts');
      let timeZone: string | undefined;
      try { timeZone = readConfig(heyaHome()).timezone; } catch { /* The machine's own clock then. */ }
      const clock = (ms: number) => new Date(ms).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false, ...(timeZone ? { timeZone } : {}) });
      process.exitCode = await requestRestart(heyaHome(), { now: () => Date.now(), launchdPid, label, clock, token: process.env.HEYA_AGENT_TOKEN, out, err }, args[3] === '--wait');
    }
  } else if (args[0] === 'merge') {
    process.exitCode = await (await import('./merge/cli.ts')).runMergeCli(args.slice(1), heyaHome());
  } else if (args[0] === 'deploy') {
    process.exitCode = await (await import('./deploy/cli.ts')).runDeployCli(args.slice(1), heyaHome());
  } else if (args.length === 2 && args[0] === 'status' && args[1] === '--json') {
    const { status } = await import('./daemon/status.ts');
    const result = status(heyaHome());
    const windows = isWindows ? await (await import('./daemon/windows-service.ts')).windowsServiceStatus(heyaHome()) : undefined;
    console.log(redact(JSON.stringify({ ...result, ...(windows ? { windows } : {}) })));
  } else if (args[0] === 'launchd' && args[1] === 'render' && args[2] !== 'hc') {
    const renderArgs = args.slice(2);
    const kind = ['relay', 'watchdog', 'peer-watchdog', 'deploy', 'merge'].includes(renderArgs[0] ?? '') ? renderArgs.shift() : undefined;
    if (renderArgs.length && !(renderArgs.length === 2 && renderArgs[0] === '--checkout' && renderArgs[1])) {
      throw new Error('Usage: heya launchd render [relay|watchdog|peer-watchdog|deploy|merge] [--checkout <dir>]');
    }
    const { launchdNode, renderDeployAgent, renderMergeAgent, renderLaunchAgent, renderRelayAgent, renderWatchdogAgent } = await import('./daemon/launchd.ts');
    const { renderCheckout } = await import('./daemon/checkout.ts');
    const relay = kind === 'relay', explicit = renderArgs.length === 2;
    const checkout = renderCheckout(explicit ? args.at(-1)! : process.cwd(), explicit);
    const cli = join(checkout, 'src', 'cli.ts');
    const home = heyaHome();
    const config = existsSync(join(home, 'config.json')) ? readConfig(home) : undefined;
    if (!relay && config?.discord.transport === 'file') {
      throw new Error('Invalid config: file 传输仅用于测试，不能生成 launchd 部署模板');
    }
    const executable = launchdNode(`ai.heya.${kind ?? 'daemon'}`, { configured: config?.launchd?.node });
    if (kind === 'deploy' || kind === 'merge') {
      const { readDeployConfig } = await import('./deploy/config.ts');
      if (!readDeployConfig(home).peer) throw new Error(`仅编排机可生成 ai.heya.${kind}`);
      process.stdout.write((kind === 'merge' ? renderMergeAgent : renderDeployAgent)(home, executable, cli, config?.launchd?.path));
    } else if (kind === 'watchdog' || kind === 'peer-watchdog') {
      process.stdout.write(renderWatchdogAgent(home, {
        checkout, executable, peer: kind === 'peer-watchdog', path: config?.launchd?.path,
      }));
    } else process.stdout.write((relay ? renderRelayAgent : renderLaunchAgent)(home, executable, cli, config?.launchd?.path));
  } else if (args.length === 3 && args[0] === 'launchd' && args[1] === 'render' && args[2] === 'hc') {
    const { renderHcLaunchAgent } = await import('./daemon/launchd.ts');
    const { homedir } = await import('node:os');
    const home = heyaHome();
    const config = existsSync(join(home, 'config.json')) ? readConfig(home) : undefined;
    // Defaults match validateAgent, so herdr-core can be installed before `agent` is enabled.
    process.stdout.write(renderHcLaunchAgent(home, {
      hcBin: config?.agent?.hcBin ?? join(homedir(), '.local', 'bin', 'herdr-core'), session: config?.agent?.herdrSession ?? 'heya',
      ...(config?.launchd?.path === undefined ? {} : { path: config.launchd.path }),
    }));
  } else if (args[0] === 'outbox' &&
    ((args.length === 3 && args[1] === 'list' && args[2] === '--json') || (args.length === 4 && args[1] === 'resolve'))) {
    if (args[1] === 'resolve' && (!/^[1-9]\d*$/.test(args[2]) || !Number.isSafeInteger(Number(args[2])) || !['retry', 'sent', 'drop'].includes(args[3]))) {
      throw new Error('Invalid outbox action: expected a positive id and retry, sent or drop');
    }
    const { Store } = await import('./store/index.ts');
    const store = new Store(join(heyaHome(), 'heya.db'));
    try {
      if (args[1] === 'list') console.log(JSON.stringify(store.list()));
      else store.resolve(Number(args[2]), args[3]);
    } finally { store.close(); }
  } else if (args[0] === 'habits') {
    const { habitsCli } = await import('./habits-cli.ts');
    await habitsCli(heyaHome(), args.slice(1), { stdin: () => readFileSync(0, 'utf8'), out: text => process.stdout.write(text) });
  } else if (args[0] === 'memory' && (((args.length >= 5 && args.length <= 8) && args[1] === 'add') || (args.length === 3 && args[1] === 'list' && args[2] === '--json')
    || (args.length === 7 && args[1] === 'edit') || (args.length >= 3 && args[1] === 'search') || (args.length === 3 && ['archive', 'rm'].includes(args[1]))
    || ((args.length === 4 || args.length === 5) && args[1] === 'tag') || (args.length === 2 && args[1] === 'profile'))) {
    // Positional only: subject and content may begin with a dash.
    if (['archive', 'rm', 'edit', 'tag'].includes(args[1]) && (!/^[1-9]\d*$/.test(args[2]) || !Number.isSafeInteger(Number(args[2])))) {
      throw new Error('Invalid memory id: expected a positive integer');
    }
    const { Store } = await import('./store/index.ts');
    const { checkTagWriter, memoryArea, memoryOrigin, profileDigest, tagCard, withTags, writeTag } = await import('./store/profile.ts');
    const store = new Store(join(heyaHome(), 'heya.db'));
    try {
      // Area and origin (docs/design/memory.md「越用越了解老板」) are checked before the card is written.
      // A tag puts a card into private tasks' openings (corrected ones first), so only the owner or a
      // session on a private seat may set one ( codex-sol review: a free seat could plant a「correction」).
      const tagging = (args[1] === 'add' && args[6] !== undefined) || args[1] === 'tag';
      if (tagging) checkTagWriter(store, process.env.HEYA_AGENT_TOKEN, () => existsSync(join(heyaHome(), 'config.json')) ? JSON.parse(readFileSync(join(heyaHome(), 'config.json'), 'utf8')) : undefined);
      if (args[1] === 'add') {
        if (args[6] !== undefined) { memoryArea(args[6]); memoryOrigin(args[7] ?? 'said'); }
        const now = Date.now();
        const id = store.addCard(args[2], args[3], args[4], now, args[5], args[6] === undefined ? undefined : card => writeTag(store.db, card, args[6]!, args[7] ?? 'said', now));
        (await import('./computers/owner-writes.ts')).forwardOwnerWrite(store, process.env.HEYA_AGENT_TOKEN, { what: 'memory', kind: args[2], subject: args[3], content: args[4], recallWhen: args[5] }, now);
        console.log(JSON.stringify({ id }));
      }
      else if (args[1] === 'tag') { const tag = tagCard(store.db, Number(args[2]), args[3], args[4]); console.log(JSON.stringify({ id: Number(args[2]), ...tag })); }
      else if (args[1] === 'profile') console.log(redact(profileDigest(store.db) || '（还没有记忆）'));
      else if (args[1] === 'edit') {
        store.editCard(Number(args[2]), { kind: args[3] as import('./store/index.ts').MemoryKind, subject: args[4], content: args[5], recallWhen: args[6] });
        console.log(JSON.stringify({ id: Number(args[2]) }));
      }
      else if (args[1] === 'list') console.log(redact(JSON.stringify(withTags(store.db, store.cards()))));
      else if (args[1] === 'search') {
        // Several words may come as separate arguments; aliases come from config.memory.aliases.
        const found = store.searchCards(args.slice(2).join(' '), 20, readSearchSettings(heyaHome()).aliases);
        store.noteCardHits(found.map(card => card.id));
        console.log(redact(JSON.stringify(withTags(store.db, found))));
      }
      else if (args[1] === 'archive') { store.archiveCard(Number(args[2])); console.log(JSON.stringify({ id: Number(args[2]), archived: true })); }
      else { store.removeCard(Number(args[2])); console.log(JSON.stringify({ id: Number(args[2]), removed: true })); }
    } finally { store.close(); }
  } else if (args[0] === 'project' && ((args.length === 2 && args[1] === 'list') || (args.length === 3 && ['show', 'rm'].includes(args[1]))
    || (args.length >= 3 && args[1] === 'search') || (args.length === 6 && args[1] === 'set'))) {
    // Project cards (docs/design.md「跨项目找上下文」); positional only, like `memory`.
    const { Store } = await import('./store/index.ts');
    const { localDate } = await import('./review/parse.ts');
    const store = new Store(join(heyaHome(), 'heya.db'));
    // The day in config.timezone, not UTC: a card written in the small hours is not a day early.
    const day = (ms: number) => localDate(ms, readSearchSettings(heyaHome()).timezone);
    const full = (card: import('./store/index.ts').ProjectCard) =>
      `## ${card.name}\n路径：${card.path}\n说明：${card.summary}\n资源：${card.resources || '（没记）'}\n更新：${day(card.updatedAt)}`;
    try {
      if (args[1] === 'list') {
        const cards = store.projects();
        console.log(redact(cards.length ? cards.map(card => `- ${card.name}（${card.path}）：${card.summary.replace(/\s+/g, ' ')}`).join('\n') : '没有项目档案'));
      } else if (args[1] === 'show' || args[1] === 'search') {
        const cards = args[1] === 'show' ? store.findProjects(args[2]) : store.searchProjects(args.slice(2).join(' '), 5, readSearchSettings(heyaHome()).aliases);
        console.log(redact(cards.length ? cards.map(full).join('\n\n') : args[1] === 'show' ? '没有这个项目，用 heya project search <关键词> 找' : '没有找到'));
      } else if (args[1] === 'set') console.log(redact(full(store.setProject(args[2], args[3], args[4], args[5]))));
      else { store.removeProject(args[2]); console.log('已删除'); }
    } finally { store.close(); }
  } else if (args[0] === 'plugins' && (args.length === 1 || (args.length === 2 && args[1] === '--json'))) {
    // Where the App's features listen (docs/spec.md「随包插件与 AI 单次调用」): read-only, so a
    // session asked to use one (the English course builder, say) looks the port up here
    // instead of guessing it. `--json` for reading, a tab-separated line for a person.
    const { ENGINE_FILE } = await import('./daemon/engine.ts');
    const { pluginAddresses } = await import('./plugins/runtime.ts');
    const home = heyaHome();
    const config = existsSync(join(home, 'config.json')) ? readConfig(home) : undefined;
    const plugins = pluginAddresses(dirname(ENGINE_FILE), config?.app?.plugins);
    if (args[1] === '--json') console.log(redact(JSON.stringify({ plugins })));
    else if (plugins.length === 0) console.log('没有功能模块');
    else for (const plugin of plugins) console.log(redact(`${plugin.name}\t${plugin.title ?? plugin.name}\t${plugin.url}`));
  } else if (args[0] === 'where' && args.length === 1) {
    // Which Heya device the owner last wrote from, and whether someone is at this computer.
    const { Store } = await import('./store/index.ts');
    const { presenceText } = await import('./store/owner-presence.ts');
    const { execFileSync } = await import('node:child_process');
    const { hostname } = await import('node:os');
    let idle: number | undefined;
    try {
      const out = execFileSync('/usr/sbin/ioreg', ['-c', 'IOHIDSystem', '-d', '4'], { encoding: 'utf8', timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'] });
      const ns = /"HIDIdleTime" = (\d+)/.exec(out)?.[1];
      if (ns) idle = Math.floor(Number(ns) / 1e9);
    } catch { /* Not a Mac, or ioreg failed: said so. */ }
    const store = new Store(join(heyaHome(), 'heya.db'));
    try { console.log(redact(presenceText(store.ownerPresence(), hostname().replace(/\.local$/, ''), idle, Date.now(), store.phoneFences()))); } finally { store.close(); }
  } else if (args[0] === 'decision' && (((args.length === 5 || args.length === 6) && args[1] === 'add') || (args.length === 2 && args[1] === 'list')
    || (args.length >= 3 && args[1] === 'search') || (args.length === 3 && args[1] === 'archive'))) {
    // What the owner settled or turned down (docs/design.md「确定过的事」); positional only, like `memory`.
    if (args[1] === 'archive' && (!/^[1-9]\d*$/.test(args[2]) || !Number.isSafeInteger(Number(args[2])))) throw new Error('Invalid decision id: expected a positive integer');
    const { Store } = await import('./store/index.ts');
    const { localDate } = await import('./review/parse.ts');
    const store = new Store(join(heyaHome(), 'heya.db'));
    const settings = readSearchSettings(heyaHome());
    const full = (row: import('./store/index.ts').OwnerDecision) =>
      `#${row.id} ${row.verdict === 'do' ? '定了要做' : '定了不做'}：${row.subject}（${localDate(row.createdAt, settings.timezone)}${row.source ? `，${row.source}` : ''}）\n${row.content}`;
    try {
      if (args[1] === 'add') {
        const id = store.addDecision(args[2], args[3], args[4], args[5]);
        // A task run here for another computer: the owner's decision goes there too (computers/owner-writes.ts).
        (await import('./computers/owner-writes.ts')).forwardOwnerWrite(store, process.env.HEYA_AGENT_TOKEN, { what: 'decision', verdict: args[2], subject: args[3], content: args[4], source: args[5] });
        console.log(JSON.stringify({ id }));
      }
      else if (args[1] === 'archive') { store.archiveDecision(Number(args[2])); console.log(JSON.stringify({ id: Number(args[2]), archived: true })); }
      else {
        const rows = args[1] === 'list' ? store.decisions() : store.searchDecisions(args.slice(2).join(' '), 10, settings.aliases);
        console.log(redact(rows.length ? rows.map(full).join('\n\n') : args[1] === 'list' ? '还没有记下的决定' : `没有找到，${callName()}没定过这件事`));
      }
    } finally { store.close(); }
  } else if (args[0] === 'history' && ((args[1] === 'search' && args.length >= 3) || (args[1] === 'show' && args.length === 4) || (args[1] === 'task' && args.length === 3) || (args[1] === 'trace' && (args.length === 3 || args.length === 4)))) {
    // Old main-session transcripts, read in place or from heya's copy, and a task's sessions;
    // positional except `--session <id>` or `--task <n>` right after `search`.
    const { Store } = await import('./store/index.ts');
    const history = await import('./agent/history.ts');
    const home = heyaHome();
    const { transcriptArchiveDir } = await import('./agent/transcript-archive.ts');
    const settings = { ...readSearchSettings(home), archiveDir: transcriptArchiveDir(home) };
    const id = (value: string | undefined) => {
      if (value === undefined || !/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(Number(value))) throw new Error('history: expected a session id and an entry number');
      return Number(value);
    };
    const store = new Store(join(home, 'heya.db'));
    try {
      const token = process.env.HEYA_AGENT_TOKEN;
      const config = token && existsSync(join(home, 'config.json')) ? readConfig(home) : undefined;
      // A locked task  is read by the owner alone, never by a session.
      const shown = args[1] === 'show' && /^[1-9]\d*$/.test(args[2] ?? '') ? (store.db.prepare('SELECT logical FROM agent_sessions WHERE id=?').get(Number(args[2])) as { logical: string } | undefined)?.logical : undefined;
      const target = args[1] === 'task' || args[1] === 'trace' ? args[2] : args[1] === 'search' && args[2] === '--task' ? args[3] : shown?.startsWith('task:') ? shown.slice(5) : undefined;
      const checkAccess = target !== undefined && /^[1-9]\d*$/.test(target) ? history.checkTaskHistoryAccess : history.checkHistoryAccess;
      checkAccess(store, token, config?.seats, config?.agent?.seat);
      const { taskLock } = await import('./store/task-locks.ts');
      if (token && target !== undefined && /^[1-9]\d*$/.test(target) && taskLock(store.db, Number(target))) throw new Error('history: a locked task is the owner\'s alone');
      if (args[1] === 'search') {
        const scope = args[2] === '--session' ? 'session' : args[2] === '--task' ? 'task' : undefined;
        const words = args.slice(scope === undefined ? 2 : 4);
        console.log(history.searchHistory(store, words.join(' '), { ...settings, ...(scope === undefined ? {} : { [scope]: id(args[3]) }) }));
      } else if (args[1] === 'task') console.log(history.taskHistory(store, id(args[2]), settings));
      else if (args[1] === 'trace') console.log(history.taskTrace(store, id(args[2]), { ...settings, ...(args[3] === undefined ? {} : { count: id(args[3]) }) }));
      else console.log(history.showHistory(store, id(args[2]), args[3] === '交接' ? '交接' : id(args[3]), settings));
    } finally { store.close(); }
  } else if (args[0] === 'reflect' && (args.length === 1 || (args.length === 3 && args[1] === '--days'))) {
    // The weekly reflection's evidence: reads every session's owner words, so like `heya history`
    // only the owner or the main session on a private seat; it gathers, it changes nothing.
    const days = args.length === 3 ? Number(args[2]) : 7;
    if (!/^[1-9]\d{0,2}$/.test(args[2] ?? '7') || days > 90) throw new Error('reflect: --days expects 1 to 90');
    const { Store } = await import('./store/index.ts');
    const { checkHistoryAccess } = await import('./agent/history.ts');
    const { reflectEvidence } = await import('./agent/reflect.ts');
    const { defaultTimezone } = await import('./config/index.ts');
    const home = heyaHome(), store = new Store(join(home, 'heya.db'));
    try {
      const token = process.env.HEYA_AGENT_TOKEN, config = existsSync(join(home, 'config.json')) ? readConfig(home) : undefined;
      checkHistoryAccess(store, token, config?.seats, config?.agent?.seat);
      console.log(reflectEvidence(store, home, { now: Date.now(), days, timezone: config?.timezone ?? defaultTimezone() }));
    } finally { store.close(); }
  } else if (args[0] === 'privacy-mask') {
    const { privacyMaskCli } = await import('./security/outbound.ts');
    console.log(await privacyMaskCli(args.slice(1), heyaHome()));
  } else if (args[0] === 'handsoff') {
    const { handsoffCli } = await import('./agent/handsoff-flag.ts');
    console.log(await handsoffCli(args.slice(1), heyaHome()));
  } else if (args[0] === 'shadow') {
    // 派单新流程第一步：影子判断的开关和只读汇总，只记不拦。
    if (args[1] === 'rework') {
      // 返工率：交回后老板的下一句话交给 Claude Haiku 归类。
      const { shadowReworkCli } = await import('./agent/shadow-rework.ts');
      console.log(redact(await shadowReworkCli(args.slice(2), heyaHome(), process.env.HEYA_AGENT_TOKEN)));
    } else {
      const { shadowCli } = await import('./agent/shadow-report.ts');
      console.log(redact(shadowCli(args.slice(1), heyaHome(), process.env.HEYA_AGENT_TOKEN)));
    }
  } else if (args[0] === 'alert') {
    // The owner's background scripts' alerts into 待处理 on Heya's 要事 page: written
    // into heya.db here, no daemon socket or port; only who can write ~/.heya can call it.
    // Exit 0 queued or deduped with the daemon up; 2 queued but the daemon is not running
    // (shown once it is back; the caller may notify another way); 3 too frequent, not queued.
    const usage = 'alert: 用法 heya alert <类别键> <标题> (<正文>|-) [--task <n>] [--action open-task]（类别键须为小写字母、数字、.-_，最多 40 个）';
    if (args.length < 4 || args.length % 2 !== 0) throw new Error(usage);
    let task: number | undefined, openTask = false;
    for (let i = 4; i < args.length; i += 2) {
      const value = args[i + 1];
      if (args[i] === '--task' && task === undefined && /^[1-9]\d*$/.test(value) && Number.isSafeInteger(Number(value))) task = Number(value);
      else if (args[i] === '--action' && value === 'open-task' && !openTask) openTask = true;
      else throw new Error(usage);
    }
    if (openTask && task === undefined) throw new Error(usage);
    const { Store } = await import('./store/index.ts');
    const { enqueueLocalAlert, privateHome, TITLE_MAX, BODY_MAX } = await import('./store/local-alerts.ts');
    const { APP_OUTLET, defaultOutlet } = await import('./channels/outlet.ts');
    const { lockHeld } = await import('./daemon/lock.ts');
    const home = heyaHome();
    if (!existsSync(join(home, 'config.json'))) throw new Error('alert: heya 还没有配置，没有发送');
    if (!privateHome(home)) throw new Error('alert: heya 的状态目录不是只有本人能读写（应为本人所有、权限 700），没有发送');
    const config = readConfig(home);
    let body = args[3];
    if (body === '-') { const chunks: Buffer[] = []; for await (const chunk of process.stdin) chunks.push(chunk as Buffer); body = Buffer.concat(chunks).toString('utf8'); }
    const homeChannelId = config.discord.transport === 'discord' ? config.discord.homeChannelId : undefined;
    // Where heya's own notices go (as the Feishu watcher's): the App when configured.
    const outlet = config.app ? APP_OUTLET : defaultOutlet({ ownerUserId: config.discord.ownerUserId, homeChannelId });
    const store = new Store(join(home, 'heya.db'));
    try {
      store.setEventOutlets({ ownerUserId: config.discord.ownerUserId, homeChannelId });
      if (task !== undefined && !store.agentTask(task)) throw new Error('alert: 任务不存在，没有发送');
      const result = enqueueLocalAlert(store, { key: args[1], title: args[2], body, outlet, task, actions: openTask ? ['open-task'] : undefined });
      const daemon = lockHeld(join(home, 'daemon.lock'));
      if (result.status === 'invalid') {
        const why = { key: '类别键须为小写字母、数字、.-_，最多 40 个', title: `标题须为一行，1–${TITLE_MAX} 字`, body: `正文须为 1–${BODY_MAX} 字` }[result.reason];
        throw new Error(`alert: ${why}，没有发送`);
      }
      if (result.status === 'rate-limited') {
        console.error(`alert: 太频繁，没有发送（${result.reason === 'key' ? '同一类别 10 分钟内只发一条' : '所有类别一小时最多 20 条'}，约 ${Math.ceil(result.retryAfterMs / 60_000)} 分钟后可再发）`);
        process.exitCode = 3;
      } else {
        console.log(JSON.stringify({ ...(result.status === 'queued' ? { queued: true } : { deduped: true, ...(result.eventId === undefined ? {} : { eventId: result.eventId }) }), daemon }));
        if (!daemon) { console.error('alert: heya daemon 没在运行，告警已存下，daemon 起来后才会出现'); process.exitCode = 2; }
      }
    } finally { store.close(); }
  } else if (args[0] === 'feedback') {
    // Heya for friends: the agent drafts feedback, Heya shows it on a card and only the
    // friend's 「发给开发者」 sends it. Written into heya.db here, like `heya alert`.
    const usage = 'feedback: 用法 heya feedback draft --what <发生了什么> [--quote <用户原话>] [--task <编号>]';
    const flags = new Map<string, string>();
    for (let i = 2; i < args.length; i += 2) {
      if (!['--what', '--quote', '--task'].includes(args[i]!) || args[i + 1] === undefined || flags.has(args[i]!)) throw new Error(usage);
      flags.set(args[i]!, args[i + 1]!);
    }
    if (args[1] !== 'draft' || !flags.has('--what')) throw new Error(usage);
    const { Store } = await import('./store/index.ts');
    const { draftFeedback, feedbackEnabled, WHAT_MAX, QUOTE_MAX, PENDING_MAX } = await import('./store/feedback.ts');
    const { privateHome } = await import('./store/local-alerts.ts');
    const { rememberSecret } = await import('./security/redact.ts');
    const home = heyaHome();
    if (!existsSync(join(home, 'config.json')) || !privateHome(home)) throw new Error('feedback: heya 的状态目录不对，没有起草');
    // The model keys a friend gave Heya (heya init, heya account add) never go, even pasted into the words.
    for (const account of Object.values(readConfig(home).accounts ?? {})) {
      const keyCommand = account.kind === 'api' ? account.apiKeyCommand : undefined;
      if (keyCommand?.[0] === '/bin/cat' && keyCommand[1]) { try { rememberSecret(readFileSync(keyCommand[1], 'utf8').trim()); } catch { /* no key file: nothing to hide */ } }
    }
    const task = flags.get('--task');
    const store = new Store(join(home, 'heya.db'));
    try {
      if (!feedbackEnabled(store)) throw new Error('feedback: 只有 Heya 朋友版能起草反馈');
      const result = draftFeedback(store, { what: flags.get('--what')!, ...(flags.has('--quote') ? { quote: flags.get('--quote')! } : {}),
        ...(task === undefined ? {} : { task: /^[1-9]\d{0,15}$/.test(task) ? Number(task) : -1 }) });
      if (result.status === 'invalid') throw new Error(`feedback: ${{ what: `--what 须为 1–${WHAT_MAX} 字`, quote: `--quote 最多 ${QUOTE_MAX} 字`, task: '没有这个任务' }[result.reason]}，没有起草`);
      if (result.status === 'too-many') throw new Error(`feedback: ${result.reason === 'pending' ? `已有 ${PENDING_MAX} 份反馈等用户处理` : '一小时内起草得太多了'}，没有起草`);
      console.log(`已起草反馈 #${result.id}：Heya 会弹出一张卡给用户看全文，用户点「发给开发者」才会发出，点「不发」就不发。卡上的全文：\n\n${result.text}`);
    } finally { store.close(); }
  } else if (args[0] === 'send-image' && (args.length === 2 || args.length === 3)) {
    // Only inside an agent session: the daemon finds the session by its token.
    const token = process.env.HEYA_AGENT_TOKEN;
    if (!token) throw new Error('send-image: only available inside a heya agent session');
    const { askHookSocket } = await import('./agent/hook-socket.ts');
    const { resolve } = await import('node:path');
    const answer = await askHookSocket(heyaHome(), { v: 1, op: 'attach', token, payload: { file: resolve(args[1]), caption: args[2] ?? '' } }, 30_000);
    const errors: Record<string, string> = {
      'outlet-not-private': `这一轮不是${callName()}私聊或${callName()}频道，图片没有发送`, 'not-main': '任务里不用 send-image：把图片的绝对路径写进回复，Heya 会在回复下面显示这张图', 'too-large': '图片超过 8 MiB，没有发送',
      'not-an-image': '只能发 PNG、JPEG、GIF、WebP 图片', 'not-a-file': '不是普通文件', 'caption-too-long': '说明超过 1000 字',
    };
    if (answer?.ok === true) console.log(JSON.stringify({ queued: true, id: answer.id }));
    else {
      console.error(answer === undefined ? 'send-image: heya daemon 没有响应，图片没有发送'
        : `send-image: ${errors[String(answer.error)] ?? '图片无法读取或请求无效，没有发送'}`);
      process.exitCode = 1;
    }
  } else if (args[0] === 'schedule') {
    const { scheduleArgs } = await import('./agent/schedules.ts');
    const payload = scheduleArgs(args.slice(1));
    if (!payload) throw new Error('schedule: 用法 heya schedule add --title <标题> --at|--daily|--weekdays|--weekly <时间>|--after <任务编号> [--until <条件> --days <天数>] <要做的事> | heya schedule list | heya schedule cancel|resume <编号> | heya schedule result <运行编号> unchanged|changed|found <说明或依据>');
    const token = process.env.HEYA_AGENT_TOKEN;
    if (!token) throw new Error('schedule: only available inside a heya agent session');
    const { askHookSocket } = await import('./agent/hook-socket.ts');
    const answer = await askHookSocket(heyaHome(), { v: 1, op: 'schedule', token, payload }, 30_000);
    const errors: Record<string, string> = { ...LEDGER_ERRORS, 'pick-inactive': '本任务未启用 handsoff，沿用原分工', 'pick-invalid': '挑人参数无效', 'run-invalid': '请登记实际座位和绝对运行目录', 'run-required': '先登记当前工作单版本的运行再验收', 'result-invalid': '失败须写明哪条验收未过', 'result-conflict': '该次运行已记过不同结果，请新运行后再验收', 'run-conflict': '该运行目录已关联不同记录', 'moved-here': MOVED_HERE, 'not-asked': `${callName()}这一轮没在这个任务里发话，任务不能排定时事项`, 'not-main': '只有主会话能管理定时事项', 'needs-approval': `需要${callName()}先批准，许可可能已过期或已用过`,
      'too-many': '未取消未完成的定时事项最多 50 条', until: '停止条件须为一行，1–1000 字', days: '天数须为 1–90 的整数，且必须带 --until', 'watch-repeat': '--until 只用于周期定时', 'watch-result': '结果须为 unchanged/changed/found，并带 1–4000 字说明', 'watch-evidence': '盯到了须附链接或原文摘录：…', 'watch-run': '只能报告当前定时轮次的结果', 'watch-conflict': '本轮已报过不同结果', title: '标题须为一行，1–100 字', prompt: '要做的事须为 1–2000 字', time: '时间无效，一次性须在未来 365 天内', after: '--after 要写一个还开着的任务编号', 'no-schedule': '没有这个未取消的定时事项', 'not-own': '这条不是本任务排的，任务只能取消自己排的定时事项' };
    if (answer?.ok === true) console.log(redact(typeof answer.text === 'string' ? answer.text : JSON.stringify({ id: answer.id })));
    else { console.error(`schedule: ${answer === undefined ? 'heya daemon 没有响应，没有执行' : errors[String(answer.error)] ?? '请求无效，没有执行'}`); process.exitCode = 1; }
  } else if (args[0] === 'task' && args[1] === 'move') {
    process.exitCode = await (await import('./computers/borrow-cli.ts')).moveCommand(heyaHome(), process.env.HEYA_AGENT_TOKEN, args.slice(2));
  } else if (args[0] === 'borrow') {
    // Only in a task run here for another computer: `heya borrow <能力> -- <命令…>` runs there (computers/borrow.ts).
    process.exitCode = await (await import('./computers/borrow-cli.ts')).borrowCommand(heyaHome(), process.env.HEYA_AGENT_TOKEN, args.slice(1));
  } else if (args.length === 2 && args[0] === 'help' && args[1] === 'json') {
    process.stdout.write(jsonHelp);
  } else if (args[0] === 'events' || (args[0] === 'task' && args[1] === 'wait')) {
    process.exitCode = await (await import('./agent/task-events.ts')).taskEventsCli(heyaHome(), args);
  } else if (args[0] === 'task' && args[1] === 'audit' && (args.length === 3 || (args.length === 4 && args[3] === '--json')) && /^[1-9]\d*$/.test(args[2]!)) {
    // Which models a task's work went to: the owner's terminal only, never a session.
    if (process.env.HEYA_AGENT_TOKEN) throw new Error('task audit: only the owner runs it, from a terminal');
    const { Store } = await import('./store/index.ts');
    const { auditTask, auditText } = await import('./agent/task-audit.ts');
    const home = heyaHome(), config = existsSync(join(home, 'config.json')) ? readConfig(home) : undefined;
    const store = new Store(join(home, 'heya.db'));
    try {
      const audit = auditTask(store, Number(args[2]), { seats: config?.seats, aiwState: config?.app?.aiwState });
      console.log(process.argv.includes('--json') ? JSON.stringify(audit) : auditText(audit));
    } finally { store.close(); }
  } else if (args[0] === 'task' && args[1] === 'rules') {
    const { taskRules, taskRuleTopics } = await import('./agent/task-rules.ts');
    const { heyaBin } = await import('./agent/task-paragraphs.ts');
    let timezone: string | undefined;
    if (args.length === 3 && args[2] === 'schedule') {
      try { timezone = readConfig(heyaHome()).timezone; } catch { /* Fall back to the machine clock. */ }
    }
    const rules = args.length === 3 ? taskRules(args[2]!, heyaBin, timezone) : undefined;
    if (!rules) throw new Error(`task: rules 可用主题 ${taskRuleTopics}`);
    console.log(redact(rules));
  } else if (args[0] === 'task' && args.length === 2 && ['--help', '-h'].includes(args[1])) {
    console.log(`${taskUsage}\n${taskStartHint}`);
  } else if (args[0] === 'task' && ['start', 'send', 'list', 'close', 'reopen', 'title', 'allow', 'web', 'plan', 'tier', 'end', 'order', 'pick', 'self', 'autopilot', 'requeue-expired'].includes(args[1] ?? '')) {
    // Task operations authenticate with the daemon; it checks the current turn for task start.
    const token = process.env.HEYA_AGENT_TOKEN;
    if (!token) throw new Error('task: only available inside a heya agent session');
    const usage = taskUsage;
    const stdin = async () => { const chunks: Buffer[] = []; for await (const chunk of process.stdin) chunks.push(chunk as Buffer); return Buffer.concat(chunks).toString('utf8'); };
    const text = async (value: string | undefined) => value === '-' ? await stdin() : value;
    let payload: Record<string, unknown> = { action: args[1] };
    if (args[1] === 'requeue-expired') {
      if (args.length > 3 || args.length === 3 && args[2] !== '--send') throw new Error(usage);
      payload.send = args[2] === '--send';
    } else if (args[1] === 'pick') {
      const pick = (await import('./team/pick-work.ts')).pickArgs(args.slice(2));
      if (!pick) throw new Error(usage);
      payload = pick;
    } else if (args[1] === 'order') {
      const order = (await import('./store/task-orders.ts')).orderArgs(args.slice(2));
      if (!order) throw new Error(usage);
      payload = order;
    } else if (args[1] === 'self') {
      payload.reason = args.slice(2).join(' ');
    } else if (args[1] === 'tier') {
      if (args.length !== 4) throw new Error('task: 用法 heya task tier small|simple|complex "<一句理由>"');
      payload = { action: 'tier', tier: args[2], reason: args[3], cwd: process.cwd() };
    } else if (args[1] === 'plan') {
      const plan = (await import('./store/task-plans.ts')).planArgs(args.slice(2));
      if (!plan) throw new Error(usage);
      payload = plan;
    } else if (args[1] === 'end') {
      // 每轮结束报这一轮的去向：done、ask、do，或排好定时后在等外面的 external。
      const destination = args[2];
      const requiredItem = 'task: ask/do 必须带 --item "<事项>"，请写清用户本人必须做或决定的那件事';
      const rest = args.slice(3);
      const flags = rest.flatMap((arg, index) => arg === '--item' || arg.startsWith('--item=') ? [index] : []);
      if (flags.length > 1) throw new Error(usage);
      const pos = flags[0];
      let item = '';
      if (pos !== undefined) {
        if (!['ask', 'do'].includes(destination ?? '')) throw new Error('task: --item 只用于 ask/do');
        const inline = rest[pos]!.startsWith('--item=');
        if (!inline && rest[pos + 1] === undefined) throw new Error(requiredItem);
        item = (inline ? rest[pos]!.slice('--item='.length) : rest[pos + 1]!).trim();
        rest.splice(pos, inline ? 1 : 2);
        if (!item) throw new Error('task: 事项不能为空');
        if (Array.from(item).length > 1000) throw new Error('task: 事项最多 1000 字');
      }
      if (['ask', 'do'].includes(destination ?? '') && pos === undefined) throw new Error(requiredItem);
      const note = rest.join(' ').trim();
      if (!['done', 'ask', 'do', 'external'].includes(destination ?? '') || Array.from(note).length > 1000) throw new Error(usage);
      payload = { action: 'end', destination, ...(note ? { note } : {}), ...(item ? { item } : {}) };
    } else if (args[1] === 'autopilot') {
      if (args[2] === 'off' && args.length === 4 && args[3].trim()) payload = { action: 'autopilot', mode: 'off', reason: args[3] };
      else if (args[2] === 'log' && (args.length === 3 || args.length === 4 && /^[1-9]\d{0,8}$/.test(args[3]))) payload = { action: 'autopilot', mode: 'log', id: args[3] ? Number(args[3]) : undefined };
      else throw new Error('task: autopilot off "<原因>" | autopilot log [<编号>]');
    } else if (args[1] === 'start') {
      const { taskStartArgs } = await import('./agent/task-start-args.ts');
      const start = taskStartArgs(args.slice(2), process.cwd());
      if (!start) throw new Error(usage);
      payload = { ...start, prompt: await text(String(start.prompt)) };
    } else if (args[1] === 'send' || args[1] === 'close') {
      if (!/^[1-9]\d{0,8}$/.test(args[2] ?? '') || (args[1] === 'send' ? args.length !== 4 : args.length < 3)) throw new Error(usage);
      payload.id = Number(args[2]);
      if (args[1] === 'send') payload.text = await text(args[3]);
      // The owner already saw the reason in the approval, taken from the command itself.
      else payload.reason = args.slice(3).join(' ').trim();
    } else if (args[1] === 'reopen') {
      if (!/^[1-9]\d{0,8}$/.test(args[2] ?? '') || args.length > 4) throw new Error(usage);
      payload.id = Number(args[2]);
      if (args.length === 4) payload.text = await text(args[3]);
    } else if (args[1] === 'allow') {
      if (!/^[1-9]\d{0,8}$/.test(args[2] ?? '') || args.length !== 4) throw new Error(usage);
      payload.id = Number(args[2]); payload.allow = args[3];
    } else if (args[1] === 'title') {
      if (args.length < 3) throw new Error(usage);
      payload.title = args.slice(2).join(' ');
    } else if (args.length !== 2) throw new Error(usage);
    const { askHookSocket } = await import('./agent/hook-socket.ts');
    const answer = await askHookSocket(heyaHome(), { v: 1, op: 'task', token, payload }, 30_000);
    const errors: Record<string, string> = { ...LEDGER_ERRORS, 'pick-inactive': '本任务未启用 handsoff，沿用原分工', 'pick-invalid': '挑人参数无效', 'pick-dir-invalid': '--dir 须是已存在的派单工作目录绝对路径', 'run-invalid': '请登记实际座位和绝对运行目录', 'run-required': '先登记当前工作单版本的运行再验收', 'result-invalid': '失败须写明哪条验收未过', 'result-conflict': '该次运行已记过不同结果，请新运行后再验收', 'run-conflict': '该运行目录已关联不同记录', 'moved-here': MOVED_HERE, 'self-reason': '自己做的原因要 1–2000 字', 'order-invalid': '工作单需要做什么、不做什么、现状、验收和 low|medium|high 风险', 'order-not-found': '本任务没有这张工作单', 'order-write': '工作单说明文件写入失败，没有保存',
      'tier-invalid': '档位须为 small、simple 或 complex，理由须为 1–1000 字的一行',
      'not-main': `当前会话不能执行 heya task ${args[1]}，请由 Main chat 执行。${taskStartHint}`, 'not-asked': `任务会话只能在${callName()}这一轮在本任务里发话时开新任务；${callName()}没让就别做`, 'too-many-sends': `这一小时自己补话已到 6 条，先停下，要继续就在回报里问${callName()}`, self: '不能给自己这个任务补话', locked: '本任务或目标任务已锁定，不能补话或在锁定任务里开新任务', 'not-task': ['order', 'pick', 'self'].includes(args[1] ?? '') ? '只有任务会话能报自己的工作单或自己做的原因' : args[1] === 'web' ? '只有任务会话能给自己打开网页工具' : args[1] === 'tier' ? '只有任务会话能报自己的工作档位' : args[1] === 'plan' ? '只有任务会话能报自己的计划清单' : args[1] === 'end' ? '只有任务会话能报自己的去向' : '只有任务会话能给自己起标题', steps: `清单要 1–12 步，每步一行字`, step: '没有这一步：步骤从 1 数起', 'no-plan': '还没报过清单：先 heya task plan <步骤>…', destination: '去向只能是 done、ask、do、external', note: '说明最多 1000 字', 'item': '事项最多 1000 字', 'external-no-schedule': 'external 在等外面的结果：派了执行方或后台命令在跑就直接报；没有后台活时先 heya schedule add 排好再看的定时。Codex 任务要先排定时', 'web-on': '这个任务的网页工具已经打开过了；会话重开后才带上，等这一轮结束', named: '这个任务的标题已经定了', title: '标题要 1–100 字、不能换行', prompt: '说明（或补充的话）不能为空，也不能超过 50000 字',
      cwd: '目录要是已存在的绝对路径', 'cwd-private': '不能在 heya 自己的状态目录里开任务（默认的任务目录除外）', model: '模型名无效', effort: '档位只能是 low、medium、high、xhigh、max、ultra', kind: 'kind 只能是 claude 或 codex',
      seat: '座位无效', 'seat-lead': '这个座位不能主导任务', 'seat-disabled': `这个座位已被${callName()}停用，不能主导任务或写进派单名单`, allow: '派单名单无效', 'seat-kind-conflict': 'seat 和 kind 不能同时给',
      'kind-unsupported': '这种 agent 现在还不能用来跑任务', 'model-kind': '这个模型不能在所选底座上跑（Claude 的模型用 claude，GPT 的用 codex）', id: '任务编号无效', 'no-task': '没有这个任务', closed: '任务已经关闭或停止', 'task-state': '任务正在关闭或停止，等它关完再重新打开', 'dir-free': '--ro 和 --worktree 只能给一个', 'machine-account': '这个座位要用这台电脑上的账号或模型连接，不能派到别的电脑',
      'machine-ssh': '新任务不再经 SSH 直连到别的电脑跑：给那台装上 Heya、登录同一账号，它就能整单接任务，停下卡和提问也会回到这台；或者不写 --machine，在这台跑。已经在那台跑的任务不受影响',
      'autopilot-owner': '只有老板能开启自动驾驶', 'autopilot-local': '自动驾驶任务须在本机运行',
      'needs-approval': args[1] === 'start' ? '开启自动驾驶需要老板批准，请单独运行 heya task start --autopilot ...' : `关任务要先经${callName()}批准：单独运行 heya task close <编号> <一句理由>，heya 会先发审批问${callName()}`,
      'prompt-secret': '主导这个任务的是免费座位，说明里不能有密钥，没有发出',
      'prompt-personal': `主导这个任务的是免费座位，说明里不能有个人信息或${callName()}列的敏感词，没有发出（这条路没有审批）；去掉后再发，或改用私密座位`,
      'prompt-check': 'heya 检查说明时出错，没有发出',
    };
    if (args[1] === 'tier' && answer?.ok === true) {
      const { isTaskTier } = await import('./store/task-tiers.ts');
      if (!isTaskTier(answer.tier)) throw new Error('task: 后台返回无效档位');
      const { tierSteps } = await import('./agent/task-rules.ts');
      const { heyaBin } = await import('./agent/task-paragraphs.ts');
      console.log(redact(tierSteps(answer.tier, heyaBin, typeof answer.handsOff === 'boolean' ? answer.handsOff : undefined)));
    } else if (answer?.ok === true) { delete answer.ok;
      const endNote = args[1] === 'end' && typeof answer.note === 'string' ? answer.note : undefined;
      if (endNote !== undefined) delete answer.note;
      const { orderOutput } = await import('./agent/task-orders.ts'); console.log(['order', 'self'].includes(args[1]!) ? orderOutput(answer) : JSON.stringify(answer));
      if (endNote !== undefined) console.log(endNote);
      if (args[1] === 'end' && (payload.destination === 'ask' || payload.destination === 'do')) {
        const item = typeof payload.item === 'string' ? redact(payload.item).trim() : '';
        console.log(`这单会放进需要你，${callName()}要${payload.destination === 'do' ? '做' : '定'}的是：${item}。如果其实不用${callName()}动手/拿主意，改报 external 或 done。`);
      } }
    else {
      // `found` names kinds and hints only, never a value.
      const found = typeof answer?.found === 'string' ? `：${answer.found}` : '';
      // 老板：补话的对象已关时，告诉任务在本任务里建议另开，不绕主会话。
      const reopen = args[1] === 'send' && answer?.error === 'closed' ? `；Main chat 要接着做就运行 heya task reopen <编号> [补的话] 重新打开它；任务会话里用「要你定：」建议另开，${callName()}点「按建议做」后自己运行 heya task start` : '';
      // A refusal that says why in words (reopen of a task whose model cannot run here) says it instead.
      const said = typeof answer?.note === 'string' ? answer.note : undefined;
      console.error(answer === undefined ? 'task: heya daemon 没有响应' : `task: ${said ?? errors[String(answer.error)] ?? '请求无效'}${found}${reopen}`);
      process.exitCode = 1;
    }
  } else if (args[0] === 'owner-hook') {
    const { ownerHook } = await import('./owner-hook.ts');
    console.log(await ownerHook(args.slice(1)));
  } else if (args[0] === 'review' || args[0] === 'todo') {
    const { reviewCli } = await import('./review/cli.ts');
    process.exitCode = await reviewCli(heyaHome(), args[0], args.slice(1));
  } else if (args[0] === 'agents') { process.exitCode = (await import('./agents/cli.ts')).agentsCli(heyaHome(), args.slice(1), line => console.log(redact(line)));
  } else if (args[0] === 'settings' || args[0] === 'team' || args[0] === 'ai' || args[0] === 'dispatch') {
    // Heya's settings pages as commands, for a task's AI as much as the owner.
    const { settingsCli } = await import('./settings/cli.ts');
    process.exitCode = await settingsCli(heyaHome(), args[0], args.slice(1), { out: line => console.log(redact(line)), err: line => console.error(redact(line)) });
  } else if (args[0] === 'skills') {
    // Heya's skills page as commands. The other programs' folders and Heya's own
    //: the engine's skills are in use when this Node is the engine's.
    const { skillsCli } = await import('./skills/cli.ts');
    const { ELSEWHERE_ROOTS } = await import('./skills/home.ts');
    const { ENGINE_FILE, runsFromEngine } = await import('./daemon/engine.ts');
    const builtin = runsFromEngine(ENGINE_FILE) ? fileURLToPath(new URL('../skills', import.meta.url)) : null;
    process.exitCode = await skillsCli(heyaHome(), args.slice(1), { out: line => console.log(redact(line)), err: line => console.error(redact(line)) }, { elsewhere: ELSEWHERE_ROOTS(), builtin });
  } else if (args[0] === 'privacy' && args[1] === 'open' && args.length === 3) {
    const { openPrivacyPane } = await import('./settings/mac-local.ts');
    process.exitCode = openPrivacyPane(args[2]!, { out: line => console.log(line), err: line => console.error(line) });
  } else if (args[0] === 'app' && (args[1] === 'theme' || args[1] === 'language' || args[1] === 'crash-reports' || args[1] === 'task-page' || args[1] === 'assistant-name' || args[1] === 'shortcut')) {
    const { macLocalCli } = await import('./settings/mac-local.ts');
    process.exitCode = macLocalCli(args.slice(1), { out: line => console.log(line), err: line => console.error(line) });
  } else if (args[0] === 'privacy' && (args.length === 1 || (args.length === 2 && args[1] === '--json'))) {
    // What macOS grants heya's long-running processes, as each last recorded it.
    const { formatPrivacy, readPrivacy } = await import('./setup/privacy.ts');
    const records = readPrivacy(heyaHome());
    console.log(args[1] === '--json' ? JSON.stringify({ records }) : formatPrivacy(records));
  } else if (args[0] === 'doctor' && args.includes('--heya')) {
    // Heya's checkup: the same ten checks Heya's Checkup area runs, for asking a friend to paste one line.
    const { heyaDoctorCli } = await import('./setup/heya-doctor.ts');
    process.exitCode = await heyaDoctorCli(heyaHome(), args.slice(1));
  } else if (args[0] === 'doctor' || args[0] === 'setup' || args[0] === 'migrate' || args[0] === 'init') {
    // Moving to another Mac: check, install, carry the state over; a new Mac's starter config.
    const { setupCli } = await import('./setup/cli.ts');
    const { claudeSignedInNow } = await import('./setup/local-cli.ts');
    if (isWindows && args[0] === 'doctor' && (args.length === 1 || (args.length === 2 && args[1] === '--json'))) {
      const { windowsDoctorPercentPathIssue } = await import('./setup/windows-doctor-paths.ts');
      const issue = windowsDoctorPercentPathIssue(heyaHome());
      if (issue) {
        console.log(args[1] === '--json' ? JSON.stringify({ checks: [{ id: 'windows-path', ok: false, detail: issue }] }) : issue);
        process.exitCode = 1;
      } else {
        const { windowsTaskInstallAccess } = await import('./platform/windows-task.ts');
        const { windowsServiceStatus, windowsServiceDoctorFailed } = await import('./daemon/windows-service.ts');
        const windows = { ...await windowsServiceStatus(heyaHome()), installAccess: windowsTaskInstallAccess(true) };
        process.exitCode = setupCli(heyaHome(), args, line => {
          if (args[1] === '--json') console.log(redact(JSON.stringify({ ...JSON.parse(line), windows })));
          else console.log(line + '\nWindows 服务：' + redact(JSON.stringify(windows, null, 2)));
        });
        if (windowsServiceDoctorFailed(windows)) process.exitCode = 1;
      }
    } else {
      const json = args[1] === '--json';
      const resources = isDarwin && args[0] === 'doctor' && (args.length === 1 || (json && args.length === 2))
        ? await (await import('./daemon/resources.ts')).collectResources(heyaHome()) : undefined;
      const resourceCheck = resources && (await import('./daemon/resource-doctor.ts')).resourceDoctor(resources);
      process.exitCode = setupCli(heyaHome(), args, line => {
        if (!resourceCheck) console.log(line);
        else if (json) console.log(redact(JSON.stringify({ ...JSON.parse(line), resources })));
        else console.log(line + '\n' + redact(resourceCheck.text));
      }, console.error, undefined, () => claudeSignedInNow(heyaHome()), legacyLaunchMigration?.watchdog);
      if (legacyLaunchMigration?.installFailed) process.exitCode = 1;
      if (resourceCheck?.failed) process.exitCode = 1;
    }
  } else if (args[0] === 'free') {
    // The first-run guide's「试一下」for a free source: a real file task, checked.
    const { freeCli } = await import('./free/probe.ts');
    process.exitCode = await freeCli(heyaHome(), args.slice(1));
  } else if (args[0] === 'account') {
    // The accounts sessions run as: ChatGPT sign-ins side by side, one Claude, relays.
    const { accountCli } = await import('./setup/account.ts');
    const { spawnSync } = await import('node:child_process');
    const { localProgram } = await import('./platform/index.ts');
    const { askSecretOnScreen } = await import('./setup/secret-dialog.ts');
    const { claudeSignedInNow } = await import('./setup/local-cli.ts');
    process.exitCode = args[1] === 'add' && args[3] === 'tool'
      ? await (await import('./setup/tool-account.ts')).toolAccountCli(heyaHome(), args.slice(2))
      : accountCli(heyaHome(), args.slice(1), { out: line => console.log(line), err: line => console.error(line),
      stdin: () => readFileSync(0, 'utf8'), agent: !!process.env.HEYA_AGENT_TOKEN, askKey: prompt => askSecretOnScreen(prompt),
      run: (argv, env) => spawnSync(isWindows ? localProgram(argv[0]!) : argv[0]!, argv.slice(1), { stdio: 'inherit', env: { ...process.env, ...env, ...(isWindows ? { DISABLE_UPDATES: '1' } : {}) } }).status ?? 1,
      claudeSignedIn: () => claudeSignedInNow(heyaHome()) });
    // A changed account is the daemon's at its next start, Heya's at once.
    if (process.exitCode === 0 && args[1] !== 'list') (await import('./settings/notify.ts')).settingsChanged(heyaHome(), { restart: args[1] !== 'rename' });
  } else if (args[0] === 'claude-token') {
    // Claude Code's long-lived token: into the keychain, its expiry noted.
    const { claudeTokenCli, readSecret } = await import('./setup/claude-token.ts');
    process.exitCode = await claudeTokenCli(heyaHome(), args.slice(1), { read: () => readSecret('粘贴 claude setup-token 打印的令牌（不显示）：'),
      out: line => console.log(line), err: line => console.error(line), now: () => Date.now() });
  } else if (args[0] === 'triage') {
    process.exitCode = await (await import('./triage/cli.ts')).triageCli(heyaHome(), args.slice(1));
  } else if (args[0] === 'feishu') {
    // The Feishu group watcher: the owner's pause switch, its log, a trial run.
    const { feishuCli } = await import('./feishu/cli.ts');
    process.exitCode = await feishuCli(heyaHome(), args.slice(1));
  } else if (args[0] === 'seat') {
    // The owner's seat switch: aiw's local override, logged to logs/seats.log.
    const { seatCli } = await import('./seats/cli.ts');
    process.exitCode = seatCli(heyaHome(), args.slice(1));
  } else if (args[0] === 'app') {
    // heya App devices: pairing and management, straight on heya.db.
    const { appCli } = await import('./app/cli.ts');
    process.exitCode = await appCli(heyaHome(), args.slice(1));
  } else if (args[0] === 'toolkit' && (args.length === 1 || (args.length === 2 && (args[1] === '--json' || args[1] === 'check')))) {
    // The tool family on each Mac: the daemon checks daily; `check` checks now. Never upgrades.
    const { readToolkit, runToolkitCheck, toolkitText } = await import('./toolkit/index.ts');
    const toolkit = args[1] === 'check' ? await runToolkitCheck(heyaHome()) : readToolkit(heyaHome());
    console.log(redact(args[1] === '--json' ? JSON.stringify(toolkit ?? null) : toolkitText(toolkit)));
  } else if (args[0] === 'computer' && args[1] === 'settings') {
    // All of this computer's synced settings stamped anew, so the account's other computers are set as this one.
    if (args[2] !== 'push' || args.length !== 3) throw new Error('computer: 用法 heya computer settings push');
    const { stampSettings } = await import('./computers/settings-sync.ts'), { syncItems } = await import('./settings/sync-items.ts');
    const { Store } = await import('./store/index.ts');
    const store = new Store(join(heyaHome(), 'heya.db'));
    try {
      const count = stampSettings(store, syncItems({ store, home: heyaHome(), config: () => readConfig(heyaHome()) }), Date.now(), line => console.error(line));
      console.log(`已记下这台的 ${count} 项设置；后台 5 秒内发给能同步的电脑，对方按这台改，改了什么、哪项因为没有对应的工具或模型没跟着改，记在对方的 logs/seats.log`);
    } finally { store.close(); }
  } else if (args[0] === 'computer' && args[1] === 'pauses') {
    // All of this computer's on/off switches stamped anew, so the account's other computers are set as this one.
    if (args[2] !== 'push' || args.length !== 3) throw new Error('computer: 用法 heya computer pauses push');
    const { stampAll } = await import('./computers/pause-sync.ts');
    const config = readConfig(heyaHome());
    if (config.agentCatalogVersion !== 1 || !config.agents) throw new Error('computer: 这台还没用 Agent 名录，没有可同步的开关');
    const { Store } = await import('./store/index.ts');
    const store = new Store(join(heyaHome(), 'heya.db'));
    try { const done = stampAll(store, config.agents, Date.now(), config.accounts); console.log(`已记下这台的 ${done.switches} 个开关（关着 ${done.off} 个）；后台 5 秒内发给能同步的电脑，对方两边都有的按这台对齐，改了什么记在对方的 logs/seats.log`); }
    finally { store.close(); }
  } else if (args[0] === 'computer') {
    // Cross-machine control: another Mac running heya, reached over SSH. Additive and
    // CLI-only — it does not go through the daemon.
    const { runComputer, configuredAiwSeats } = await import('./seats/remote.ts');
    const { readDispatch } = await import('./seats/dispatch.ts');
    // The owner's local dispatch switch (aiw off), read the way the daemon does;
    // best-effort, so a missing or unreadable config never blocks the command.
    const dispatchOff = () => { try { return readDispatch(readConfig(heyaHome()).app?.aiwState, Date.now()).off; } catch { return false; } };
    const { setupSessions } = await import('./agent/remote-setup.ts');
    let aiwSeats: string | undefined;
    try { aiwSeats = configuredAiwSeats(readConfig(heyaHome()).tools); } catch { /* dispatch then refuses with a hint */ }
    console.log(redact(await runComputer(args, { home: heyaHome(), dispatchOff, ...(aiwSeats === undefined ? {} : { aiwSeats }), setupSessions: (computer, back) => setupSessions(computer, back) })));
  } else {
    console.error(redact(`Usage: heya trash list|restore <条目> | owner-hook install|uninstall [--host <ssh 主机>] | --version | service install|uninstall [--stop-hc]（Windows，仅 uninstall） | daemon | daemon restart --if-idle [--wait]|--now | status --json | deploy [ref]|check|status|rollback | merge [<分支|worktree>]|status|--local | privacy-mask on|off|status|consent reset <来源> | handsoff on|off|status | shadow on|off|status|summary [--days N] [--json]|rework [--days N] [--json]|list|drop | launchd render [relay|watchdog|peer-watchdog|deploy|merge] [--checkout <dir>] | launchd render hc | relay | outbox list --json | outbox resolve <id> retry|sent|drop | habits show|add <一句>|rm <第几条>|set - | memory add <kind> <subject> <content> [<recall-when> [<area> [said|corrected|inferred]]] | memory tag <id> <area> [said|corrected|inferred] | memory profile | memory edit <id> <kind> <subject> <content> <when> | memory list --json | memory search <word>... | memory archive <id> | memory rm <id> | project list | project show <name-or-path> | project search <word>... | project set <path> <name> <summary> <resources> | project rm <path> | decision add do|dont <subject> <content> [<source>] | decision list | decision search <word>... | decision archive <id> | history search [--session <id>|--task <n>] <word>... | reflect [--days N] | history show <session> <entry>|交接 | history task <n> | history trace <n> [<steps>] | alert <key> <title> (<body>|-) | feedback draft --what <text> [--quote <text>] [--task <n>] | send-image <file> [caption] | task start|send|list|close|reopen|title|allow|plan|tier|rules|order|self|web|audit … | schedule add|list|cancel … | review collect [<YYYY-MM-DD>] | review status --json | review pending --json | review search [--days N] <word>... | review done <source> <date> | todo add <title> <detail> [<origin>] | todo list --json | todo update <id> <detail> [<title>] | todo close <id> <note> | todo rm <id> | doctor [--json] | doctor --heya [--json] [--answer] | privacy [--json] | privacy open full-disk|screen|accessibility | settings [--json] | team … | ai … | dispatch on|off … | app theme … | app language [system|zh-Hans|en] | app assistant-name [<名字>] | app shortcut list|set <id> <按键>|reset [<id>] | app task-page open-in-terminal show|hide | app crash-reports on|off|ask | setup [--dry-run] [--start] [--from <bundle>] | init --agent claude|codex [--port <port>] | migrate export|import <bundle> | agents migrate --dry-run [--json] [--aiw-local <path>] | seat list [--json] | seat off <seat> | seat on <seat> | app pair | app devices | app revoke <device> | app relay | app cloud … | where | account … | claude-token set|status | triage status|log|pause|resume|try|poll|propose|duty | feishu pause|resume|status|log|try|crop | toolkit [--json] | toolkit check | computer list | computer pauses push | computer settings push | computer add <name> <ssh-host> [--root <dir>] | computer rm <name> | computer projects <name> | computer dispatch <name> <seat> <project> (<prompt>|-) [--dry-run] | ${taskEventsUsage.replaceAll("heya ", "")} | help json`)); process.exitCode = 1;
  }
  }
} catch (error) {
  // Only our deliberately sanitized diagnostics may reach the terminal.
  const message = error instanceof Error ? error.message : '';
  console.error(redact(/^(Agent 名录|Heya 没在运行，暂时记不了$|habits-(?:permit-required|busy|invalid|changed|denied)|habit-not-found|invalid-habit|Usage: heya habits|owner-hook: |review: |todo: |review collect already running$|Invalid outbox action:|Outbox item not found|Outbox resolve rejected:|Invalid memory |Invalid project |Project not found|Invalid decision |Decision not found|Memory card (?:not found|archived)|Memory content too long|Model key unavailable|Discord token unavailable|Discord authentication failed: please check token|Discord connection failed|Discord connection lost|Invalid config:|send-image:|alert: |feedback: |history: |shadow: |handsoff: |privacy-mask: |reflect: |task:|schedule:|computer: |Cannot read valid config.json|daemon already running|旧 LaunchAgent (?:未停止|备份已存在)|检测到旧 LaunchAgent，请运行 heya setup --start 换装$|无法迁移状态目录|迁移配置备份已存在|新旧状态库文件同时存在|新状态目录已存在|state.db requires)/.test(message) ? message : 'heya operation failed'));
  // A deliberate stop that cannot fix itself exits 0: launchd's KeepAlive (SuccessfulExit=false)
  // would otherwise start the same failing daemon again every ThrottleInterval ('s loop).
  process.exitCode = (error as { stopWithoutRestart?: boolean } | null)?.stopWithoutRestart ? 0 : 1;
}
