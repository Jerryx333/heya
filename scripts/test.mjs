import { clearLegacyEnvironment } from '../src/platform/legacy-brand.ts';
import { spawn } from 'node:child_process';
import { availableParallelism, setPriority } from 'node:os';
import { localProcesses } from '../src/platform/index.ts';
import { fileURLToPath } from 'node:url';

const cores = availableParallelism();
const maximum = Math.max(1, Math.floor(cores / 2));
// Kept low on purpose: the owner's machine must stay responsive while tests run.
const defaultConcurrency = Math.max(1, Math.floor(cores / 4));
let concurrency = defaultConcurrency;
let durations = false;
const files = [];
const args = process.argv.slice(2);
for (let i = 0; i < args.length; i++) {
  const arg = args[i];
  if (arg === '--durations') durations = true;
  else if (arg === '-j') {
    const value = args[++i];
    if (!value || !/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(Number(value))) {
      console.error('-j requires a positive integer');
      process.exit(2);
    }
    concurrency = Number(value);
  } else if (arg === '--help' || arg === '-h') {
    console.log('Usage: npm test -- [-j N] [--durations] [test/file.test.ts ...]\n'
      + `Default concurrency: ${defaultConcurrency}; maximum: ${maximum}. HEYA_TEST_HEAVY=1 enables heavy cases. A case without its own timeout fails after 10 minutes (30 with HEYA_TEST_HEAVY=1); HEYA_TEST_TIMEOUT_MS overrides.`);
    process.exit(0);
  } else if (arg.startsWith('-')) {
    console.error(`Unknown option: ${arg}`);
    process.exit(2);
  } else files.push(arg);
}
if (concurrency > maximum) {
  console.error(`Requested concurrency ${concurrency} exceeds CPU/2 limit ${maximum}; using ${maximum}.`);
  concurrency = maximum;
}
// Children inherit the lower priority; restricted sandboxes may reject this.
try { setPriority(0, 10); } catch { /* Best effort. */ }
// A case with no timeout of its own that hangs (a daemon child that never exits) held npm test open.
// Generous on purpose: under load slow cases take minutes; the heavy ones hold real deadlines.
const timeout = /^[1-9]\d*$/.test(process.env.HEYA_TEST_TIMEOUT_MS ?? '') ? Number(process.env.HEYA_TEST_TIMEOUT_MS) : (process.env.HEYA_TEST_HEAVY === '1' ? 30 : 10) * 60_000;
console.error(`Test concurrency: ${concurrency} (${cores} CPUs); priority target: nice 10; per-test timeout ${timeout / 1000} s.`);
// A HEYA_HOME the shell exports (a Mac with a second heya has HEYA_HOME=~/.heya-peer) is not the tests': a test that
// wants one makes its own temporary one (AGENTS.md「测试全部离线」; 待办 #6, #1270).
const { HEYA_HOME: _shellHeyaHome, ...inherited } = process.env;
clearLegacyEnvironment(inherited);
// Merge starts this script as a process-group leader and owns cancellation.
const inGateGroup = process.env.HEYA_TEST_IN_GATE_GROUP === '1';
const spawnRunner = inGateGroup ? spawn : localProcesses.spawnDetached;
const child = spawnRunner(process.execPath, [
  '--test', `--test-concurrency=${concurrency}`, `--test-timeout=${timeout}`,
  '--test-reporter', durations ? fileURLToPath(new URL('./test-reporter.mjs', import.meta.url)) : 'tap',
  ...(files.length ? files : ['test/**/*.test.ts']),
  // TZ: heya falls back to the Mac's own timezone; tests were written for one fixed zone.
], { cwd: fileURLToPath(new URL('..', import.meta.url)), stdio: ['inherit', 'pipe', 'inherit'], env: { ...inherited, TZ: process.env.TZ || 'Asia/Shanghai',
  // Test files and the node children that inherit this share bin/'s compile cache.
  NODE_COMPILE_CACHE: process.env.NODE_COMPILE_CACHE || fileURLToPath(new URL('../.node-compile-cache', import.meta.url)) } });
// The timeout fails a hung case, but what it left running (a timer, a daemon child) still holds its file's
// process open, and npm test with it (tried, #632; --test-force-exit ends it but drops piped output). So
// the output goes through here: quiet for longer than any case may run, the run is killed and fails.
// Its own process group, so the test files' processes go with it.
const QUIET_MS = timeout + 60_000, group = signal => { try { localProcesses.killTree(child.pid, signal); } catch { child.kill(signal); } };
let quiet, hung = false;
const watch = () => {
  clearTimeout(quiet);
  quiet = setTimeout(() => {
    // Whoever reads our output is not reading: the child waits on it, it is not hung (codex-sol).
    if (process.stdout.writableNeedDrain) { watch(); return; }
    console.error(`npm test: no output for ${QUIET_MS / 1000} s; a test file is hung after its cases ended or timed out. Killing the run.`);
    hung = true;
    if (inGateGroup) localProcesses.killTree(process.pid, 'SIGKILL');
    else group('SIGKILL');
  }, QUIET_MS);
};
// pipe() keeps the reader's backpressure (a slow `| grep`, aiw slot): the child waits, nothing piles up here (codex-sol).
child.stdout.pipe(process.stdout, { end: false });
child.stdout.on('data', watch);
watch();
const forward = new Map(['SIGINT', 'SIGTERM'].map(signal => [signal, () => group(signal)]));
if (!inGateGroup) for (const [signal, handler] of forward) process.on(signal, handler);
child.on('error', error => { console.error(error.message); process.exitCode = 1; });
child.on('exit', (code, signal) => {
  clearTimeout(quiet);
  for (const [name, handler] of forward) process.off(name, handler);
  if (hung) process.exitCode = 1;
  else if (signal) process.kill(process.pid, signal);
  else process.exitCode = code ?? 1;
});
