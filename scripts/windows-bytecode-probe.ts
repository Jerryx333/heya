// 在 Windows x64 测试机把已打包的 JS 引擎转换为字节码副本。
// 用法：<版本目录>/engine/node.exe scripts/windows-bytecode-probe.ts <版本目录> <新输出目录> [--release [<结果文件>]]
// 依赖：输入来自 build-dist-windows.sh 的 HEYA_WINDOWS_PAYLOAD_OUT。运行中不改输入。
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, mkdtempSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { bundleName, compileCachedBundles, strayCode, stub } from './engine-bytecode.ts';
import { ENTRIES } from './engine-entries.ts';
import { engineHash, fileHashes, smokeChecks } from './windows-bytecode-receipt.ts';

async function waitFor<T>(pending: Promise<T>, timeout: number, failure: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([pending, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(failure)), timeout);
    })]);
  } finally {
    clearTimeout(timer);
  }
}

async function smokeRelease(node: string, heya: string, home: string): Promise<(typeof smokeChecks)[number][]> {
  const passed: (typeof smokeChecks)[number][] = [];
  const systemRoot = process.env.SystemRoot ?? 'C:\\Windows';
  const env = {
    SystemRoot: systemRoot, WINDIR: systemRoot, ComSpec: join(systemRoot, 'System32', 'cmd.exe'),
    PATH: join(systemRoot, 'System32'), TEMP: home, TMP: home, USERPROFILE: home, HOME: home,
    APPDATA: home, LOCALAPPDATA: home, ProgramFiles: home, HEYA_HOME: home,
  };
  mkdirSync(home);
  const bootstrap = join(heya, 'bin', 'heya-bootstrap.mjs');
  const run = (args: string[], timeout = 30_000, input = '', executable = node, childEnv: NodeJS.ProcessEnv = env) => spawnSync(executable, args, {
    cwd: heya, env: childEnv, timeout, killSignal: 'SIGKILL', input, encoding: 'utf8', windowsHide: true,
  });
  const check = (label: typeof smokeChecks[number], result: ReturnType<typeof run>, accept: boolean) => {
    if (result.error || !accept) throw new Error(`Windows 字节码冒烟失败：${label}（退出码 ${result.status}）`);
    passed.push(label);
    console.log(`Windows 字节码冒烟通过：${label}`);
  };
  const version = JSON.parse(readFileSync(join(heya, 'package.json'), 'utf8')).version;
  const launcher = run(['/d', '/c', 'bin\\heya.cmd', '--version'], 30_000, '', env.ComSpec);
  check('heya --version', launcher, launcher.status === 0 && launcher.stdout.trim() === version);
  const boot = run([bootstrap, '--version']);
  check('bootstrap', boot, boot.status === 0 && boot.stdout.trim() === version);

  const key = join(home, 'init-api-key-000000000001');
  const fixture = 'windows-bytecode-smoke-fixture';
  writeFileSync(key, fixture + '\n', { flag: 'wx' });
  const read = run([bootstrap, 'read-key-file', key]);
  check('read-key-file', read, read.status === 0 && read.stdout === fixture && !read.stderr.includes(fixture));
  rmSync(key);

  const hookHome = join(home, 'hook');
  const hook = run([join(heya, 'src', 'agent', 'hook-cli.ts'), 'SessionStart'], 30_000, '{}', node, {
    ...env, HEYA_HOME: hookHome, HEYA_AGENT_TOKEN: 'windows-bytecode-hook-fixture',
  });
  const spool = join(hookHome, 'agent', 'spool');
  check('agent-hook', hook, hook.status === 0 && hook.stderr === '' &&
    existsSync(spool) && readdirSync(spool).filter(file => file.endsWith('.json')).length === 1);
  const relay = run([join(heya, 'src', 'agent', 'remote-relay.ts'), 'smoke']);
  check('relay', relay, relay.status === 2 && relay.stderr.includes('heya-remote: machine not set up for sessions'));

  const inbox = join(home, 'inbox');
  writeFileSync(inbox, '');
  writeFileSync(join(home, 'config.json'), JSON.stringify({
    model: { provider: 'faux', responses: [] },
    discord: { transport: 'file', ownerUserId: '1', inbox, outbox: join(home, 'outbox') },
  }));
  const deadline = performance.now() + 30_000;
  const daemon = spawn(node, [bootstrap, 'daemon', '--windows-supervised'], {
    cwd: heya, env, windowsHide: true, stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
  });
  // Node may omit 'close' after the parent disconnects its own IPC channel.
  const exited = new Promise<number | null>(resolve => {
    daemon.once('exit', resolve);
    daemon.on('error', () => { if (daemon.pid === undefined) resolve(null); });
  });
  const ready = new Promise<void>((resolve, reject) => {
    void exited.then(code => reject(new Error(`daemon 未就绪即退出（${code}）`)));
    daemon.on('message', value => { if (value === 'daemon-ready') resolve(); });
  });
  try {
    await waitFor(ready, Math.max(1, deadline - performance.now()), 'daemon 在 30 秒内未就绪');
    const remaining = Math.floor(deadline - performance.now());
    if (remaining <= 0) throw new Error('daemon 状态检查超过 30 秒');
    const result = run([bootstrap, 'status', '--json'], remaining);
    let status;
    try {
      status = result.status === 0 ? JSON.parse(result.stdout) : {};
    } catch {
      throw new Error('Windows 字节码冒烟失败：daemon status 返回无效 JSON');
    }
    check('daemon status', result, status?.running === true && status.pid === daemon.pid && performance.now() <= deadline);
    // The production daemon exits with 71 when its Windows supervisor disconnects.
    if (!daemon.connected) throw new Error('daemon exit：IPC 已提前断开');
    daemon.disconnect();
    const code = await waitFor(exited, 5_000, 'daemon exit：断开 IPC 后 5 秒内未退出');
    if (code !== 71) throw new Error(`daemon exit：未按监督协议退出（${code}）`);
    passed.push('daemon exit');
    console.log('Windows 字节码冒烟通过：daemon exit');
  } finally {
    if (daemon.pid !== undefined && daemon.exitCode === null && daemon.signalCode === null) {
      try {
        daemon.kill('SIGKILL');
        await waitFor(exited, 5_000, 'daemon cleanup：强制结束后 5 秒内未收到退出事件');
      } finally {
        if (daemon.connected) daemon.disconnect();
        daemon.unref();
      }
    }
  }
  return passed;
}

const [sourceArg, destinationArg, mode, resultPath, ...extra] = process.argv.slice(2);
const releaseBuild = mode === '--release';
if (process.platform !== 'win32' || process.arch !== 'x64' || !sourceArg || !destinationArg || (mode !== undefined && !releaseBuild) || extra.length) {
  throw new Error('请用输入版本自带的 Windows x64 node.exe 运行，并传入版本目录和新输出目录。');
}
const source = realpathSync(sourceArg);
const destination = join(realpathSync(dirname(resolve(destinationArg))), basename(resolve(destinationArg)));
const engineNode = join(source, 'engine', 'node.exe');
if (realpathSync(process.execPath).toLowerCase() !== realpathSync(engineNode).toLowerCase() ||
    existsSync(destination) || destination.toLowerCase().startsWith(source.toLowerCase() + sep)) {
  throw new Error('请使用输入版本自带的 Node，并选择源版本目录之外的新输出目录。');
}
const release = JSON.parse(readFileSync(join(source, 'release.json'), 'utf8'));
const engine = JSON.parse(readFileSync(join(source, 'engine', 'engine.json'), 'utf8'));
const sourceFiles = Object.fromEntries(await fileHashes(source, true));
if (release.channel !== 'friend' || release.platform !== 'win-x64' || engine.arch !== 'win-x64' ||
    engine.bytecode !== false || engine.heya.commit !== release.commit || engine.node !== process.versions.node ||
    Object.keys(sourceFiles).length !== Object.keys(release.files).length ||
    Object.entries(sourceFiles).some(([file, digest]) => digest !== release.files[file])) {
  throw new Error('输入版本、引擎或发行文件散列不匹配。');
}
const work = mkdtempSync(join(dirname(destination), '.heya-bytecode-'));
try {
  const output = join(work, 'release');
  cpSync(source, output, { recursive: true, errorOnExist: true, force: false });
  const heya = join(output, 'engine', 'heya');
  const dist = join(heya, 'dist');
  // V8 serializes both the output filename and values affected by its random seed.
  const nodeArgs = ['--random-seed=42'];
  compileCachedBundles(engineNode, ENTRIES, dist, '.cjs', '.', { cwd: dist, nodeArgs });
  if (releaseBuild) {
    const repeat = join(work, 'repeat');
    mkdirSync(repeat);
    compileCachedBundles(engineNode, ENTRIES, dist, '.cjs', '.', { cwd: repeat, nodeArgs });
    for (const entry of ENTRIES) {
      const file = bundleName(entry) + '.jsc';
      if (!readFileSync(join(dist, file)).equals(readFileSync(join(repeat, file)))) {
        throw new Error(`Windows 字节码重建结果不一致：${file}`);
      }
    }
    rmSync(repeat, { recursive: true });
    console.log('Windows 字节码重建逐文件一致');
  }
  for (const entry of ENTRIES) {
    rmSync(join(dist, bundleName(entry) + '.cjs'));
    writeFileSync(join(heya, entry), stub(entry));
  }
  const stubs = [...ENTRIES, 'bin/heya-bootstrap.mjs'];
  const stray = strayCode(heya, stubs);
  if (stray.length || readdirSync(dist).some(file => file !== 'load.cjs' && !file.endsWith('.jsc'))) {
    throw new Error(`字节码目录含意外文件 ${stray.join(', ')}`);
  }
  let smoke: (typeof smokeChecks)[number][] | undefined;
  if (releaseBuild) {
    smoke = await smokeRelease(join(output, 'engine', 'node.exe'), heya, join(work, 'smoke-home'));
    engine.bytecode = true;
  } else {
    const env = { ...process.env, HEYA_HOME: join(work, 'probe-home'), NODE_OPTIONS: '' };
    const bootstrap = join(heya, 'bin', 'heya-bootstrap.mjs');
    execFileSync(engineNode, [bootstrap, '--version'], { cwd: heya, env, timeout: 30_000, stdio: 'inherit' });
    // Exercise the bundled key dispatch without ever reading a user's key.
    const keyProbe = spawnSync(engineNode, [bootstrap, 'read-key-file', '--help'], {
      cwd: heya, env, timeout: 30_000, encoding: 'utf8',
    });
    if (keyProbe.error || keyProbe.status !== 1 || keyProbe.stdout ||
        !keyProbe.stderr.includes('无法读取初始化密钥文件。')) {
      throw new Error('密钥读取入口未返回预期的拒绝。');
    }
    engine.windowsBytecodeProbe = true;
  }
  writeFileSync(join(output, 'engine', 'engine.json'), JSON.stringify(engine, null, 2) + '\n');
  release.files = Object.fromEntries(await fileHashes(output, true));
  writeFileSync(join(output, 'release.json'), JSON.stringify(release, null, 2) + '\n');
  if (smoke && resultPath) {
    writeFileSync(resultPath, JSON.stringify({
      engineSha256: await engineHash(join(output, 'engine')), smoke,
    }) + '\n');
  }
  renameSync(output, destination);
  console.log(destination);
} finally {
  rmSync(work, { recursive: true, force: true });
}
