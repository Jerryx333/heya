import { callName } from '../agent/personal.ts';
import { say } from '../l10n/index.ts';
// `heya doctor | setup | migrate`: moving heya to another Mac (docs/deploy.md「换电脑」);
// `heya init`: the starter config of a Mac new to heya (Heya's first-run guide).
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { doctor, exportBundle, formatChecks, importBundle, machine, setup } from './index.ts';
import { init, type InitOptions } from './init.ts';
import { isFreeSource } from '../free/sources.ts';
const USAGE = '用法 heya doctor [--json] | heya setup [--dry-run] [--start] [--from <包>] | heya migrate export <包> | heya migrate import <包> | heya init --agent claude|codex|agy [--port <端口>] [--api-base <地址> [--model <模型>] [--small-model <模型>] --api-key-stdin | --free xhz]';

export function parseSetupOptions(args: string[]): { dryRun?: boolean; start?: boolean; from?: string } | undefined {
  const options: { dryRun?: boolean; start?: boolean; from?: string } = {};
  for (let i = 1; i < args.length; i++) {
    if (args[i] === '--dry-run') options.dryRun = true;
    else if (args[i] === '--start') options.start = true;
    else if (args[i] === '--from' && args[i + 1]) options.from = resolve(args[++i]!);
    else return;
  }
  return options;
}

// The key comes on standard input, never as an argument (ps would show it).
// claudeSignedIn: whether Claude Code says it is signed in, asked after `init --agent claude` writes a Claude
// subscription config, which it does not stop (: the guide signs in first); not given, not asked.
export function setupCli(heyaHome: string, args: string[], out = console.log, err = console.error, stdin = () => readFileSync(0, 'utf8'),
  claudeSignedIn?: () => boolean | null, restoreWatchdog = false): number {
  // Owner-only: these install software, write the keychain and LaunchAgents.
  if (process.env.HEYA_AGENT_TOKEN && args[0] !== 'doctor' && !(args[0] === 'setup' && args.includes('--dry-run') && !args.includes('--from'))) { err(`setup: 只能由${callName()}在终端里跑`); return 1; }
  if (args[0] === 'init') {
    const words = initWords(args.slice(1));
    if (!words) { err(`setup: ${USAGE}`); return 1; }
    try {
      const { apiBase, model, smallModel, ...options } = words;
      const api = apiBase === undefined ? undefined : { baseUrl: apiBase, key: stdin(), ...(model === undefined ? {} : { model }), ...(smallModel === undefined ? {} : { smallModel }) };
      out(init(heyaHome, { ...options, home: homedir(), ...(api ? { api } : {}) }));
      if (options.agent === 'claude' && !api && !options.free && claudeSignedIn?.() === false) err(say().setupInitClaudeSignedOut);
      return 0;
    } catch (error) { err(error instanceof Error && error.message.startsWith('init: ') ? error.message : say().setupInitWriteFailed); return 1; }
  }
  const m = machine(heyaHome);
  try {
    if (args[0] === 'doctor' && (args.length === 1 || (args.length === 2 && args[1] === '--json'))) {
      const checks = doctor(m);
      out(args[1] === '--json' ? JSON.stringify({ checks }) : formatChecks(checks));
      return checks.every(check => check.ok) ? 0 : 1;
    }
    if (args[0] === 'setup') {
      const options = parseSetupOptions(args);
      if (!options) { err(`setup: ${USAGE}`); return 1; }
      return setup(m, { ...options, restoreWatchdog }, out);
    }
    if (args[0] === 'migrate' && args.length === 3 && args[1] === 'export') {
      const { items } = exportBundle(m, resolve(args[2]!));
      out(`已打包 ${items.length} 项到 ${resolve(args[2]!)}（只有你能读）。新电脑上：heya setup --from <这个包>。打包后请停掉这台的 daemon，同一个 Discord 机器人不能两台一起跑。`);
      return 0;
    }
    if (args[0] === 'migrate' && args.length === 3 && args[1] === 'import') {
      const { rewrote } = importBundle(m, resolve(args[2]!));
      out(rewrote ? '已导入，配置里的旧路径（和换了的用户名）已改成这台的' : '已导入');
      return 0;
    }
  } catch (error) {
    // Our own messages only start with "migrate: "; anything else stays generic.
    const message = error instanceof Error && error.message.startsWith('migrate: ') ? error.message : say().setupOperationFailed;
    err(message);
    return 1;
  }
  err(`setup: ${USAGE}`);
  return 1;
}

// --agent, then any of --port, --api-base (with --api-key-stdin, and --model and
// --small-model only with it), each once.
type InitWords = Omit<InitOptions, 'home' | 'api'> & { apiBase?: string; model?: string; smallModel?: string };
function initWords(args: string[]): InitWords | undefined {
  const values = new Map<string, string>();
  let keyStdin = false;
  for (let i = 0; i < args.length; i++) {
    const flag = args[i]!;
    if (flag === '--api-key-stdin' && !keyStdin) { keyStdin = true; continue; }
    if (!['--agent', '--port', '--api-base', '--model', '--small-model', '--free'].includes(flag) || values.has(flag) || args[i + 1] === undefined) return undefined;
    values.set(flag, args[++i]!);
  }
  const agent = values.get('--agent'), port = values.has('--port') ? Number(values.get('--port')) : undefined;
  const apiBase = values.get('--api-base'), model = values.get('--model'), smallModel = values.get('--small-model');
  if (agent !== 'claude' && agent !== 'codex' && agent !== 'agy') return undefined;
  if (port !== undefined && !(Number.isSafeInteger(port) && port > 0 && port < 65536)) return undefined;
  if (agent === 'agy' && apiBase !== undefined) return undefined;
  if ((apiBase !== undefined) !== keyStdin || (apiBase === undefined && (model !== undefined || smallModel !== undefined))) return undefined;
  // A free source  takes no key and no model of the friend's: it is one or the other.
  const free = values.get('--free');
  if (free !== undefined && (!isFreeSource(free) || apiBase !== undefined || agent !== 'claude')) return undefined;
  return { agent, ...(port === undefined ? {} : { port }), ...(apiBase === undefined ? {} : { apiBase }), ...(free === undefined ? {} : { free }),
    ...(model === undefined ? {} : { model }), ...(smallModel === undefined ? {} : { smallModel }) };
}
