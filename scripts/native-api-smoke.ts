// 官方接口隔离验收：实际走聊天路由、守卫和持久执行器，不改生产配置。
// 运行：由密码库注入 HEYA_SMOKE_API_KEY 后执行 node scripts/native-api-smoke.ts。
// 依赖：Node 26、本仓库依赖、官方 API 密钥；会产生少量接口费用。
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Store } from '../src/store/index.ts';
import { NativeRuntime } from '../src/agent/native/runtime.ts';
import { AgentRouter } from '../src/agent/router.ts';
import { AgentHookServer } from '../src/agent/hook-server.ts';
import { buildGuard } from '../src/agent/guard.ts';
import { parseConfig } from '../src/config/index.ts';
import { nativeUsage } from '../src/store/native-usage.ts';

const key = process.env.HEYA_SMOKE_API_KEY?.trim();
// Same test as the runtime: only what pi-ai would send as a subscription token is refused; key prefixes change over time.
const credentialKind = !key ? 'missing' : key.includes('sk-ant-oat') ? 'subscription-token' : 'api-key';
if (credentialKind !== 'api-key') {
  console.error(JSON.stringify({ ok: false, stage: 'credential-preflight', credentialKind, httpAttempts: 0 }));
  process.exit(1);
}
const home = mkdtempSync(join(tmpdir(), 'heya-native-smoke-')), oldHome = process.env.HEYA_HOME;
process.env.HEYA_HOME = home;
const store = new Store(join(home, 'heya.db')), nonce = randomBytes(5).toString('hex');
const model = process.env.HEYA_SMOKE_MODEL ?? 'claude-opus-5-5';
const config = parseConfig({ app: { port: 19234 }, model: { provider: 'faux', responses: ['unused'] },
  accounts: { official: { kind: 'native-api', label: '官方接口', protocol: 'anthropic-messages', baseUrl: 'https://api.anthropic.com', apiKeyCommand: ['/usr/bin/false'] } },
  seats: { direct: { adapter: 'native-api', label: 'Claude API', account: 'official', model, private: true, cost: 'paid' } }, agent: { seat: 'direct', runtime: 'hc' } });
const gate = new AgentHookServer({ store, ownerUserId: 'app:owner', destination: () => 'app:owner', guard: buildGuard({}, [], 1000), now: Date.now, log: () => {} });
const native = await NativeRuntime.open({ home, store, config, repoRoot: process.cwd(), now: Date.now, log: () => {}, gate: () => gate,
  model: () => ({ provider: 'anthropic', modelId: model, baseUrl: 'https://api.anthropic.com', apiKeyEnv: 'HEYA_SMOKE_API_KEY', contextWindow: 200000, maxTokens: 64000, reasoning: false }) });
const forbidden = async () => { throw new Error('原生验收误入 CLI'); };
const router = new AgentRouter({ home, store, native, seats: config.seats, seat: 'direct', now: Date.now, log: () => {}, ownerUserId: 'app:owner',
  herdr: { prompt: forbidden, getAgent: async name => native.status(name) }, sessions: { ensure: forbidden } });
let stage = 'first-turn', requestId = '', httpAttempts = 0, lastHttpStatus: number | undefined;
const originalFetch = globalThis.fetch;
globalThis.fetch = async (...args) => {
  httpAttempts++;
  const response = await originalFetch(...args); lastHttpStatus = response.status; return response;
};
async function turn(id: string, content: string) {
  requestId = `app:${id}`;
  router.admit({ id, requestId: `app:${id}`, authorId: 'app:owner', content, dm: true });
  const end = Date.now() + 120000;
  for (;;) {
    await router.pump(); const status = store.agentRequest(`app:${id}`)?.status;
    if (status === 'answered') return;
    if (status === 'uncertain' || Date.now() > end) throw new Error('官方接口隔离验收未完成');
    await delay(100);
  }
}
try {
  await turn('one', `这是隔离工具验收，只在当前临时目录工作。记住验收词 ${nonce}。先用 Write 创建 smoke.txt，内容仅为该验收词，expected_sha256 填 missing；再用 Read 读取它；最后 Bash 运行 pwd。不要读其他目录，不要派单。回一句完成。`);
  stage = 'file-check';
  const session = store.currentAgentSession('main')!;
  assert.equal(readFileSync(join(session.cwd, 'smoke.txt'), 'utf8').trim(), nonce);
  stage = 'second-turn';
  await turn('two', '只回复上一轮要求记住的验收词，不要调用工具。');
  stage = 'history-check';
  const entries = store.historySession(session.id)?.native ?? [];
  assert.ok(entries.filter(entry => entry.role === '回复').at(-1)?.text.includes(nonce));
  stage = 'tools-check';
  assert.ok(native.state.calls(session.id).some(call => call.name === 'Bash' && call.status === 'done'));
  stage = 'usage-check';
  const usage = nativeUsage(store.db, session.id); assert.ok(usage?.models.some(item => item.input > 0 && item.output > 0));
  assert.equal(usage?.unknown, false);
  console.log(JSON.stringify({ ok: true, chat: true, multiTurn: true, writeReadCommand: true, usage: true, cliCalls: 0, httpAttempts, lastHttpStatus }));
} catch {
  // Only fixed categories and counters: never emit errors, prompts, arguments, headers or key material.
  const session = store.currentAgentSession('main'), state = session && native.state.get(session.id);
  console.error(JSON.stringify({ ok: false, stage, credentialKind, httpAttempts, lastHttpStatus,
    requestStatus: store.agentRequest(requestId)?.status ?? 'absent', conversationBound: state?.conversation != null,
    blocked: !!state?.blocked,
    modelRequests: Number(store.prepare('SELECT COUNT(*) AS n FROM native_requests').get()?.n ?? 0),
    completedTools: session ? native.state.calls(session.id).filter(call => call.status === 'done').length : 0 }));
  process.exitCode = 1;
} finally {
  router.close(); await router.drain(); await native.close(); store.close();
  globalThis.fetch = originalFetch;
  if (oldHome === undefined) delete process.env.HEYA_HOME; else process.env.HEYA_HOME = oldHome;
  rmSync(home, { recursive: true, force: true });
}
