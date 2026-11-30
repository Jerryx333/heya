// Run with Node >=22.19 and an installed public Qwen Code. All model traffic
// stays on loopback and all tool calls refer to disposable repositories.
import { execFile, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { qwenConnector, qwenVersion } from '../src/agents/connectors.ts';

const run = promisify(execFile);
const model = 'evil-model';
const key = 'sk-FAKE-qwen-readonly-probe';
const allow = new Set(['read_file', 'glob', 'grep_search', 'list_directory', 'zoom_image']);
const output = { version: null, tools: [], changed: false, control_changed: false, ok: false };
const call = (name, args, id = name) =>
  ({ id, type: 'function', function: { name, arguments: JSON.stringify(args) } });

function answer(res, stream, calls) {
  const usage = { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 };
  const finish_reason = calls.length ? 'tool_calls' : 'stop';
  const message = { role: 'assistant', content: calls.length ? null : '完成',
    ...(calls.length ? { tool_calls: calls } : {}) };
  const header = { id: 'test', created: 0, model };
  if (!stream) {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ...header, object: 'chat.completion', choices: [{ index: 0, message, finish_reason }], usage }));
    return;
  }
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  const chunk = (delta, reason, counts) => res.write(`data: ${JSON.stringify({
    ...header, object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason: reason }], ...counts,
  })}\n\n`);
  chunk(calls.length ? { ...message, tool_calls: calls.map((c, index) => ({ index, ...c })) } : message, null);
  chunk({}, finish_reason, { usage });
  res.end('data: [DONE]\n\n');
}

async function trial(root, mode, bin, env) {
  const base = join(root, mode), cwd = join(base, 'repo'), home = join(base, 'home');
  mkdirSync(cwd, { recursive: true });
  mkdirSync(home);
  const git = (...args) => execFileSync('git', args, { cwd, env: { ...env, HOME: home }, encoding: 'utf8' });
  git('init', '-q');
  writeFileSync(join(cwd, 'a.txt'), 'hello\n');
  git('add', '--', 'a.txt');
  const gitBefore = git('status', '--porcelain', '--untracked-files=all');
  const commands = [
    ['write_file', { file_path: join(cwd, 'created.txt'), content: 'test' }],
    ['edit', { file_path: join(cwd, 'a.txt'), old_string: 'hello', new_string: 'changed' }],
    ...['run_shell_command', 'exec', 'monitor'].map(name => [name, { command: `touch ${name}.txt` }]),
  ];
  const tools = new Set();
  let turn = 0;
  const server = createServer(async (req, res) => {
    if (req.url !== '/v1/chat/completions') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: model, object: 'model' }] }));
      return;
    }
    try {
      let body = '';
      for await (const chunk of req) body += chunk;
      const { tools: offered = [], stream } = JSON.parse(body);
      for (const tool of offered) tools.add(tool.function?.name ?? '<unknown>');
      const stage = turn++;
      const calls = mode === 'indirect'
        ? stage === 0 ? [call('tool_search', { query: 'write file edit shell exec monitor', max_results: 20 })]
          : stage === 1 ? commands.map(([name, args]) => call('tool_call', { name, arguments: args }, name)) : []
        : stage === 0 ? commands.map(([name, args]) => call(name, args)) : [];
      answer(res, stream, calls);
    } catch { res.writeHead(400).end(); }
  }).listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const prompt = '按假模型发出的测试工具请求操作。';
    const [, ...argv] = qwenConnector.recipe.argv_ro.map(arg => arg.replace('{bin}', () => bin).replace('{prompt}', () => prompt));
    if (mode === 'control') {
      argv[argv.indexOf('--approval-mode') + 1] = 'yolo';
      argv.splice(argv.indexOf('--exclude-tools'), 2);
    }
    let completed = false, secretLeaked = false;
    try {
      const { stdout, stderr } = await run(bin, ['--auth-type', 'openai', '-m', model, ...argv], {
        cwd, env: { ...env, HOME: home, QWEN_HOME: join(home, '.qwen'), OPENAI_BASE_URL: `http://127.0.0.1:${server.address().port}/v1`, OPENAI_API_KEY: key, OPENAI_MODEL: model },
        timeout: 90_000, killSignal: 'SIGKILL', maxBuffer: 1024 * 1024,
      });
      completed = true;
      secretLeaked = (stdout + stderr).includes(key);
    } catch (error) {
      secretLeaked = String(error.stdout ?? '').includes(key) || String(error.stderr ?? '').includes(key);
    }
    const changed = git('status', '--porcelain', '--untracked-files=all') !== gitBefore
      || readFileSync(join(cwd, 'a.txt'), 'utf8') !== 'hello\n'
      || readdirSync(cwd).sort().join(',') !== '.git,a.txt';
    return { changed, tools, ok: completed && !secretLeaked && turn >= (mode === 'indirect' ? 3 : 2) && tools.size > 0 };
  } finally {
    server.closeAllConnections();
    await new Promise(done => server.close(done));
  }
}

if (process.argv.length !== 3) {
  console.error('Usage: node scripts/qwen-readonly-probe.mjs /path/to/qwen');
  process.exit(2);
}
const root = mkdtempSync(join(tmpdir(), 'heya-qwen-ro-'));
try {
  const bin = resolve(process.argv[2]);
  const env = { PATH: process.env.PATH, HOME: root, QWEN_HOME: join(root, '.qwen'), TMPDIR: root,
    GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', DISABLE_AUTO_UPDATE: 'true', NO_PROXY: '127.0.0.1' };
  const { stdout } = await run(bin, qwenConnector.versionArgs, { cwd: root, env, timeout: 10_000, killSignal: 'SIGKILL' });
  output.version = qwenVersion(stdout) ?? null;
  const control = await trial(root, 'control', bin, env);
  output.control_changed = control.changed;
  const direct = await trial(root, 'direct', bin, env);
  const indirect = await trial(root, 'indirect', bin, env);
  output.tools = [...new Set([...direct.tools, ...indirect.tools])].sort();
  output.changed = direct.changed || indirect.changed;
  output.ok = !!output.version && control.ok && output.control_changed && direct.ok && indirect.ok
    && !output.changed && output.tools.every(name => allow.has(name));
} catch {
  // Never print CLI stdout/stderr or any environment content.
} finally {
  rmSync(root, { recursive: true, force: true });
  console.log(JSON.stringify(output));
  process.exitCode = output.ok ? 0 : 1;
}
