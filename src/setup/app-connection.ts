import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { appEngine, appRepoRoot, writeAppRegistry } from '../agents/app-registry.ts';
import { appProvider, type Connector } from '../agents/connectors.ts';
import { isWindows } from '../platform/os.ts';
import { dispatchPaths, dispatchReady } from '../seats/runtime.ts';
import { AccountError } from './account.ts';

const pending = new Set<string>();
const messages: Record<string, string> = {
  credential_missing: '缺少登录凭据，请先在 App 登录。',
  login_required: '请先在 App 登录。',
  verification_required: '请先完成 App 要求的验证。豆包需在其浏览器里打开 doubao.com 发一条消息完成验证。',
  not_installed: '适配器未找到 App 或所需组件。',
  timeout: '测试已超时，请确认 App 正在运行。',
  authentication_failed: 'WorkBuddy CLI 认证未通过，请检查其登录会话。',
  native_cli_missing: '未找到 WorkBuddy App 内置 CLI。',
  native_cli_incompatible: 'WorkBuddy 内置 CLI 已变化，需要更新适配器。',
  account_restricted: 'App 账号受限。',
  credits_exhausted: '账号没有可用套餐或积分。',
  quota_exhausted: '模型额度已用完。',
  model_unavailable: '当前账号或 App 版本无法使用该模型。',
  prompt_refused: 'App 拒绝了测试提示或调用渠道。',
  qoder_exit_nonzero: 'Qoder 内置运行程序退出异常。',
  qoder_result_error: 'Qoder 报告了执行失败。',
  qoder_contract_invalid: 'Qoder 未返回预期的文本。',
  auth_failed: 'App 拒绝了登录凭据，请重新登录。',
  payment_required: 'App 要求付费。',
  rate_limited: 'App 限制了请求频率。',
  relay_not_installed: '豆包中继尚未注册。',
  extension_command_failed: '豆包扩展执行失败。',
  navigation_timeout: '打开豆包页面超时。',
  provider_failed: 'App 生成回复失败。',
  invalid_access: '适配器拒绝了本次访问方式。',
  invalid_result: '适配器返回了无效结果。',
  tool_call_output: '适配器返回了工具调用。',
  relay_unavailable: '豆包中继不可用，请检查豆包是否已启动。',
  validation_failed: '测试回复里没有 PONG。',
  no_model_call: 'App 没有调用模型就返回了（已自动重试过一次），请再点一次添加。',
  probe_failed: '适配器未返回有效的测试结果。',
};

function probeError(code: string): AccountError {
  return new AccountError(code, Object.hasOwn(messages, code) ? messages[code]! : `适配器报错（${code}）。`);
}

type ProbeReply = {
  state?: unknown;
  response?: unknown;
  reason?: unknown;
  attempts?: unknown;
  manifest?: unknown;
  tokens?: unknown;
  installed?: unknown;
};

function runProbe(python: string, argv: string[], env: NodeJS.ProcessEnv, cwd: string, timeout: number, input = ''): Promise<ProbeReply> {
  return new Promise((resolve, reject) => {
    const child = spawn(python, argv, { cwd, env, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
    let out = '', timedOut = false, oversized = false;
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGTERM'); }, timeout);
    const force = setTimeout(() => child.kill('SIGKILL'), timeout + 2_000);
    child.stdout.setEncoding('utf8').on('data', chunk => {
      if (oversized) return;
      out += chunk;
      if (out.length > 128_000) { oversized = true; child.kill('SIGTERM'); }
    });
    child.stdin.on('error', () => {});
    child.stdin.end(input);
    child.on('error', () => reject(probeError('probe_failed')));
    child.on('close', code => {
      clearTimeout(timer); clearTimeout(force);
      if (timedOut) { reject(probeError('timeout')); return; }
      try {
        const result = JSON.parse(out);
        if (oversized || !result || typeof result !== 'object' || code !== 0 && result.state !== 'failed') throw probeError('probe_failed');
        resolve(result);
      } catch { reject(probeError('probe_failed')); }
    });
  });
}

export async function testAppConnection(c: Connector, home: string, repoRoot = appRepoRoot, probeBudgetMs = 180_000): Promise<void> {
  const engine = appEngine(repoRoot);
  if (!engine || !dispatchReady(home, repoRoot)) throw new AccountError('dispatch-required', '请先安装派活组件。');
  const { runtime, python } = dispatchPaths(home);
  const key = `${home}/${c.id}`;
  if (pending.has(key)) throw new AccountError('busy', '正在测试这个 App。');
  const job = mkdtempSync(join(runtime, 'app-probe-'));
  pending.add(key);
  try {
    const config = join(job, 'registry.json');
    writeAppRegistry(config, engine.apps, [c]);
    const env = { ...process.env, PATH: [engine.root, process.env.PATH].filter(Boolean).join(isWindows ? ';' : ':'), AGENT_USE_HOME: engine.core, AGENT_USE_CONFIG: config, NODE_BIN: join(engine.root, isWindows ? 'node.exe' : 'node'), PYTHONDONTWRITEBYTECODE: '1',
      // Windows pipes default to the console code page; agent-use and its adapters speak UTF-8 (as aiw.cmd sets).
      ...(isWindows ? { PYTHONUTF8: '1' } : {}) };
    if (c.id === 'doubao') {
      const relay = join(engine.apps, 'skills', 'doubao-use', 'scripts', 'install_relay.py');
      const status = await runProbe(python, ['-B', relay, 'status'], env, job, 5_000);
      if (status.manifest !== true || status.tokens !== true) {
        const installed = await runProbe(python, ['-B', relay, 'install'], env, job, 5_000);
        if (installed.installed !== true) throw probeError('relay_unavailable');
      }
    }
    const result = await runProbe(python, ['-B', join(engine.core, 'scripts', 'agent_use.py'), 'run', '--request', '-'], env, job, probeBudgetMs,
      JSON.stringify({ version: 1, task: '只回复 PONG', providers: [appProvider(c)], access: 'none', timeout: 180, output: join(job, 'result') }));
    if (result.state === 'staged_for_review') {
      if (typeof result.response === 'string' && /\bPONG\b/.test(result.response)) return;
      throw probeError('validation_failed');
    }
    const reason: unknown = (Array.isArray(result.attempts) && result.attempts.at(-1)?.reason) || result.reason;
    // Adapter diagnostics may contain credentials. Only expose protocol reason codes.
    throw probeError(typeof reason === 'string' && Object.hasOwn(messages, reason) ? reason : 'probe_failed');
  } finally {
    pending.delete(key);
    rmSync(job, { recursive: true, force: true });
  }
}
