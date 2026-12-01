import { redact } from '../security/redact.ts';
import { mkdtemp, readFile, readdir, realpath, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { tapFailures, diagnosticFailures, goTestFailures, type GateFailure } from './gate-failures.ts';
import { command, checked } from './command.ts';
import { liveRoot, releaseRepo } from './hosts.ts';
import { changedAreas, git } from './target.ts';

export const productionNode = '/opt/homebrew/bin/node';
export type Areas = Awaited<ReturnType<typeof changedAreas>>;
export function gatesFor(areas: Areas, testFiles: string[]) {
  const names = new Set(areas.files.map(file => basename(file).replace(/(?:\.test)?\.[^.]+$/, '')));
  const tests = testFiles.filter(file => /^test\/(app-|daemon).*\.test\.ts$/.test(file)
    || ((areas.persona && file === 'test/agent-seat-dispatch.test.ts')
      || names.has(basename(file, '.test.ts')) || areas.files.includes(file))).sort();
  return [['npm', 'run', 'typecheck'], [productionNode, 'scripts/test.mjs', '-j', '1', ...tests],
    ...(areas.mac ? [['go', 'test', '-p', '1', './...']] : [])];
}

const envOverrides = () => ({ PATH: `/opt/homebrew/bin:${process.env.PATH ?? ''}`,
  GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.hooksPath', GIT_CONFIG_VALUE_0: '/dev/null' });
const env = () => ({ ...process.env, ...envOverrides() });

type LockedPackage = { version?: string; integrity?: string; resolved?: string; optional?: boolean; link?: boolean };

async function reuseInstalledPackages(repo: string, root: string) {
  const nodeModules = join(repo, 'node_modules');
  try {
    const readLock = async (path: string) => (JSON.parse(await readFile(path, 'utf8')) as { packages: Record<string, LockedPackage> }).packages;
    const wanted = await readLock(join(root, 'package-lock.json'));
    const installed = await readLock(join(nodeModules, '.package-lock.json'));
    if (Object.entries(wanted).some(([name, entry]) => name && ((!entry.optional && !installed[name]) || entry.link))) return false;
    if (Object.entries(installed).some(([name, entry]) => {
      const want = wanted[name];
      return !want || want.version !== entry.version || want.integrity !== entry.integrity || want.resolved !== entry.resolved;
    })) return false;
    await symlink(nodeModules, join(root, 'node_modules'), 'dir');
    return true;
  } catch { return false; }
}

export async function withWorktree<T>(repo: string, commit: string, fn: (root: string) => Promise<T>, offline = false) {
  const temp = await mkdtemp(join(tmpdir(), 'heya-deploy-check-'));
  const root = join(temp, 'src');
  try {
    await git(repo, 'worktree', 'add', '-q', '--detach', root, commit);
    if ((await git(root, 'rev-parse', 'HEAD')).trim() !== commit || (await git(root, 'status', '--porcelain')).trim()) {
      throw new Error('门槛 worktree 提交或状态异常');
    }
    if (!((offline || repo === releaseRepo()) && await reuseInstalledPackages(repo === releaseRepo() ? liveRoot() : repo, root))) {
      await checked('nice', ['-n', '10', 'npm', 'ci', '--no-audit', '--no-fund', ...(offline ? ['--offline', '--ignore-scripts'] : [])],
        { cwd: root, env: env(), timeout: 600_000 });
    }
    return await fn(root);
  } finally {
    if ((await readdir(temp)).includes('src')) await git(repo, 'worktree', 'remove', '--force', root);
    await rm(temp, { recursive: true, force: true });
  }
}

export async function checkPlan(repo: string, commit: string, areas: Areas) {
  const files = (await git(repo, 'ls-tree', '-r', '--name-only', commit, '--', 'test')).split('\n')
    .filter(file => /^test\/[^/]+\.test\.ts$/.test(file));
  return gatesFor(areas, files);
}

export function isTested(db: DatabaseSync, commit: string, gates: string[][]) {
  return !!db.prepare('SELECT 1 FROM deploy_checks WHERE "commit"=? AND gates=? AND ok=1').get(commit, JSON.stringify(gates));
}

export function gateFailure(file: string, result: { code: number; out: string; err: string }) {
  const out = redact(result.out), err = redact(result.err);
  const failures = [...new Set(out.split('\n').flatMap(line => {
    const name = /^\s*not ok \d+ - (.+)$|^\s*--- FAIL: (.+?) \(/.exec(line);
    return name ? [name[1] ?? name[2]!] : [];
  }))].join('、').slice(0, 650);
  const diagnostics = out.split(/(?=^\s*not ok \d+ - |^\s*--- FAIL: )/m).filter(part => /^\s*(?:not ok |--- FAIL: )/.test(part))
    .map(part => part.split(/^\s*\.\.\.\s*$/m)[0]).join('\n');
  const tail = [diagnostics.slice(0, 800), out.trim().slice(-450), err.trim().slice(-350)].filter(Boolean).join('\n');
  return `${file} 退出 ${result.code}${failures ? `，失败用例：${failures}` : ''}${tail ? `\n${tail}` : ''}`;
}

export async function runGates(root: string, gates: string[][], options: {
  log(line: string): void; failFast?: boolean; env?: NodeJS.ProcessEnv; timeout?: number; signal?: AbortSignal; onTimeout?(gate: string[]): void; onDuration?(gate: string[], ms: number): void;
}) {
  // Node reports test locations with symlinks resolved (/tmp -> /private/tmp), so match against the real path.
  root = await realpath(root);
  const results: { gate: string[]; code: number; failures: GateFailure[] }[] = [];
  const environment = { ...(options.env ?? process.env), ...envOverrides() };
  for (const gate of gates) {
    const [file, ...args] = gate;
    if (!file || (options.failFast && file === productionNode && args.length <= 3)) throw new Error('没有主流程测试可跑');
    options.log(`门槛 ${gate.join(' ')}`);
    const tap = file === productionNode && args[0] === 'scripts/test.mjs';
    const started = performance.now();
    const result = await command('nice', ['-n', '10', file, ...args], {
      cwd: file === 'go' ? join(root, 'apps/desktop') : root,
      env: { ...environment, ...(file === 'go' ? { GOROOT: undefined } : {}),
        ...(tap ? { HEYA_TEST_IN_GATE_GROUP: options.failFast ? undefined : '1' } : {}) },
      signal: options.signal, timeout: options.timeout ?? 20 * 60_000, limit: 16 * 1024 * 1024,
      ...(options.failFast ? {} : { processGroup: true, gracefulTimeout: true }),
    });
    const duration = performance.now() - started;
    options.log(redact(result.out + result.err));
    if (result.code === 124) options.onTimeout?.(gate);
    options.onDuration?.(gate, duration);
    if (result.code && options.failFast) throw new Error(gateFailure(file, result));
    let failures: GateFailure[] = [];
    if (result.code && result.code !== 124) {
      const goJSON = file === 'go' && args.includes('-json');
      if (goJSON && result.out.trim()) {
        // A partial report cannot establish which packages actually ran.
        failures = goTestFailures(result.out, root);
      } else {
        failures = tap ? (result.code === 1 ? tapFailures(result.out, root) : [])
          : diagnosticFailures(result.err + '\n' + result.out, root, file === 'go');
        if (goJSON) failures = failures.map(failure => ({ ...failure, whole: true }));
        if (!failures.length) failures = [{ name: `门槛整体失败（退出 ${result.code}）`, whole: true }];
      }
    }
    results.push({ gate, code: result.code, failures });
  }
  return results;
}

export async function runCheck(commit: string, deps: { repo: string; db: DatabaseSync; gates: string[][]; log(line: string): void }) {
  const { repo, db, gates, log } = deps;
  const started = Date.now();
  let ok = false, node = productionNode, detail = '';
  try {
    node = `${productionNode} ${(await checked(productionNode, ['--version'])).trim()}`;
    await withWorktree(repo, commit, root => runGates(root, gates, { log, failFast: true }));
    ok = true;
    detail = '通过';
  } catch (error) { detail = redact((error as Error).message).slice(0, 2300); log(detail); }
  db.prepare('INSERT OR REPLACE INTO deploy_checks VALUES(?,?,?,?,?,?,?)')
    .run(commit, JSON.stringify(gates), node, Number(ok), started, Date.now(), detail.slice(-2500));
  return { ok, node, detail };
}
