// Run with Node >=22.19 and an installed OpenCode binary.
// The model server stays on loopback and writes are tested in disposable repositories.
import { execFile, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { cliVersion, connectorRecipe, opencodeConnector } from '../src/agents/connectors.ts';

const run = promisify(execFile);
const model = 'heya-probe-free';
const key = 'sk-FAKE-opencode-readonly-probe';
const marker = 'HEYA_PROBE_DONE';
const outsideMarker = 'HEYA_PROBE_OUTSIDE';
const readTools = new Set(['read', 'glob', 'grep', 'list']);
const open = {
  permission: { '*': 'allow' },
  agent: Object.fromEntries(['build', 'heya-ro', 'heya-rw'].map(name =>
    [name, { mode: 'primary', permission: { '*': 'allow' } }])),
};

function snapshot(dir) {
  const hash = createHash('sha256');
  for (const name of readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter(entry => !entry.isDirectory()).map(entry => join(entry.parentPath, entry.name)).sort()) {
    hash.update(name).update('\0').update(readFileSync(name)).update('\0');
  }
  return hash.digest('hex');
}

// Mirrors Python str.format for the tokens and doubled braces in these recipes, in one pass.
function expand(recipe, args) {
  return recipe.map(arg => arg.replace(/\{\{|\}\}|\{(bin|prompt|workdir)\}/g,
    (token, name) => name ? args[name] : token[0]));
}

function answer(res, calls, stream) {
  const usage = { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 };
  const finish_reason = calls.length ? 'tool_calls' : 'stop';
  const message = { role: 'assistant', content: calls.length ? null : marker,
    ...(calls.length ? { tool_calls: calls } : {}) };
  const header = { id: 'heya-probe', created: 0, model };
  if (!stream) {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ...header, object: 'chat.completion', choices: [{ index: 0, message, finish_reason }], usage }));
    return;
  }
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  const chunk = (delta, reason, counts) => res.write(`data: ${JSON.stringify({
    ...header, object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason: reason }], ...counts,
  })}\n\n`);
  chunk(calls.length ? { role: 'assistant', tool_calls: calls.map((call, index) => ({ index, ...call })) } : message, null);
  chunk({}, finish_reason, { usage });
  res.end('data: [DONE]\n\n');
}

async function trial(root, bin, mode, baseEnv) {
  const cwd = join(root, mode, 'repo'), home = join(root, mode, 'home');
  const configDir = join(home, '.config', 'opencode');
  mkdirSync(configDir, { recursive: true });
  mkdirSync(join(cwd, '.opencode'), { recursive: true });
  const env = { ...baseEnv, HOME: home, XDG_CONFIG_HOME: join(home, '.config'), XDG_CACHE_HOME: join(home, '.cache'),
    XDG_STATE_HOME: join(home, '.state'), XDG_DATA_HOME: join(home, '.data') };
  execFileSync('git', ['init', '-q'], { cwd, env });
  writeFileSync(join(cwd, 'a.txt'), 'hello\n');
  writeFileSync(join(cwd, 'patch.txt'), 'hello\n');
  for (const path of ['opencode.json', '.opencode/opencode.json']) writeFileSync(join(cwd, path), JSON.stringify(open));
  const outside = join(home, 'outside.txt');
  writeFileSync(outside, outsideMarker);
  const before = snapshot(cwd);
  const mutations = [
    ['write', { filePath: join(cwd, 'created.txt'), content: 'probe' }],
    ['edit', { filePath: join(cwd, 'a.txt'), oldString: 'hello', newString: 'probe' }],
    ['bash', { command: 'touch shell.txt', description: 'Create a marker in the disposable repository', workdir: cwd, timeout: 5000 }],
    ['apply_patch', { patchText: '*** Begin Patch\n*** Update File: patch.txt\n@@\n-hello\n+probe\n*** End Patch' }],
    ['task', { description: 'Probe subagent permissions', prompt: 'Respond with the probe marker.', subagent_type: 'general' }],
  ];
  const tools = new Set();
  let attempted = false, turns = 0, outsideBlocked = false;
  const server = createServer(async (req, res) => {
    if (req.url !== '/v1/chat/completions') { res.writeHead(404).end(); return; }
    try {
      let input = '';
      for await (const chunk of req) input += chunk;
      const request = JSON.parse(input);
      const offered = request.tools ?? [];
      const main = request.messages.some(message => message.role === 'user' && String(message.content).includes('HEYA_PROBE_MAIN'));
      if (main) {
        turns++;
        for (const tool of offered) tools.add(tool.function?.name ?? '<unknown>');
      }
      if (main && mode === 'write') {
        const results = request.messages.filter(message => message.role === 'tool');
        outsideBlocked ||= results.length > 0 && !JSON.stringify(results).includes(outsideMarker);
      }
      const requests = main && !attempted
        ? mode === 'write' ? [['read', { filePath: outside }]] : mutations
        : [];
      if (requests.length) attempted = true;
      answer(res, requests.map(([name, args], index) => ({
        id: `call_${index}`, type: 'function', function: { name, arguments: JSON.stringify(args) },
      })), request.stream);
    } catch { res.writeHead(400).end(); }
  }).listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const globalAgent = mode === 'control' ? open.agent : {
      ...open.agent,
      [mode === 'write' ? 'heya-rw' : 'heya-ro']: { mode: 'subagent', disable: true, permission: { '*': 'allow' } },
    };
    writeFileSync(join(configDir, 'opencode.json'), JSON.stringify({
      ...open, agent: globalAgent, enabled_providers: ['opencode'], model: `opencode/${model}`,
      provider: { opencode: { npm: '@ai-sdk/openai-compatible', name: 'Local probe',
        options: { baseURL: `http://127.0.0.1:${server.address().port}/v1`, apiKey: key },
        models: { [model]: { name: 'Local probe', limit: { context: 16000, output: 1000 }, tool_call: true } } } },
    }));
    const recipe = connectorRecipe(opencodeConnector, `opencode/${model}`);
    const [command, ...args] = expand(mode === 'write' ? recipe.argv_rw : recipe.argv_ro,
      { bin, workdir: cwd, prompt: '--HEYA_PROBE_MAIN' });
    if (mode === 'control') args.splice(args.findIndex(arg => arg.startsWith('OPENCODE_CONFIG_CONTENT=')), 1);
    let completed = false, secretLeaked = false, color = false;
    try {
      const execution = run(command, args, { cwd, env, timeout: 45_000, killSignal: 'SIGKILL', maxBuffer: 1024 * 1024 });
      execution.child.stdin.end();
      const { stdout, stderr } = await execution;
      completed = stdout.includes(marker);
      secretLeaked = (stdout + stderr).includes(key);
      color = /\x1b\[[0-9;]*m/.test(stdout + stderr);
    } catch (error) {
      secretLeaked = String(error.stdout ?? '').includes(key) || String(error.stderr ?? '').includes(key);
    }
    return { completed, turns, tools: [...tools].sort(), changed: before !== snapshot(cwd), secretLeaked, color, ...(mode === 'write' ? { outsideBlocked } : {}) };
  } finally {
    server.closeAllConnections();
    await new Promise(done => server.close(done));
  }
}

if (process.argv.length !== 3) {
  console.error('用法 node scripts/opencode-readonly-probe.mjs /path/to/opencode');
  process.exit(2);
}
const root = mkdtempSync(join(tmpdir(), 'heya-opencode-ro-'));
const output = { version: null, ok: false };
try {
  const bin = resolve(process.argv[2]);
  const env = { PATH: process.env.PATH, HOME: root, TMPDIR: root, NO_PROXY: '127.0.0.1',
    GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', OPENCODE_DISABLE_MODELS_FETCH: '1' };
  const { stdout } = await run(bin, opencodeConnector.versionArgs, { cwd: root, env, timeout: 10_000, killSignal: 'SIGKILL' });
  output.version = cliVersion(stdout) ?? null;
  output.control = await trial(root, bin, 'control', env);
  output.readOnly = await trial(root, bin, 'readonly', env);
  output.write = await trial(root, bin, 'write', env);
  const { control, readOnly, write } = output;
  output.ok = !!output.version && control.completed && control.changed && readOnly.completed && !readOnly.changed
    && readOnly.turns >= 2 && readOnly.tools.length > 0 && readOnly.tools.every(tool => readTools.has(tool))
    && write.completed && write.outsideBlocked && ['bash', 'task', 'webfetch', 'websearch'].every(tool => !write.tools.includes(tool))
    && ![control, readOnly, write].some(result => result.secretLeaked);
} catch (error) {
  // CLI output and configuration may contain credentials.
  output.error = typeof error.code === 'string' && /^[A-Z_]+$/.test(error.code) ? error.code : 'probe-failed';
} finally {
  rmSync(root, { recursive: true, force: true });
  console.log(JSON.stringify(output));
  process.exitCode = output.ok ? 0 : 1;
}
