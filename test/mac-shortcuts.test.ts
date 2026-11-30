import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { macLocalCli } from '../src/settings/mac-local.ts';
import { parseShortcut, readShortcuts, SHORTCUTS, validShortcuts } from '../src/settings/mac-shortcuts.ts';

test('Mac shortcut aliases, modifiers, duplicates, and whole-file fallback', () => {
  assert.deepEqual(SHORTCUTS.map(item => item.key), ['CmdOrCtrl+N', 'CmdOrCtrl+J', 'CmdOrCtrl+1', 'CmdOrCtrl+2', 'CmdOrCtrl+E', 'CmdOrCtrl+0', 'CmdOrCtrl+K', 'CmdOrCtrl+F', 'CmdOrCtrl+,', 'Alt+A']);
  for (const input of ['Cmd+Shift+K', 'commandorcontrol+shift+k', 'SHIFT+Meta+K'])
    assert.deepEqual(validShortcuts({ search: input }), { search: 'CmdOrCtrl+Shift+K' });
  for (const values of [{ search: 'Super+n' }, { newTask: 'Alt+A' }, { search: 'Shift+K' },
    { globalOpenHeya: 'H' }, { globalOpenHeya: 'Shift+H' }, { search: 'Cmd+NotAKey' },
    { search: 'Cmd++K' }, { search: 'Cmd+\nK' }, { search: '' }, { unknown: 'Cmd+K' }]) assert.throws(() => validShortcuts(values));
  for (const input of ['Cmd++', 'Ctrl+Alt+F24', 'Option+Shift+Space', 'Cmd+Num9', 'Cmd+Return']) assert.ok(parseShortcut(input));
  assert.equal(parseShortcut('Cmd+plus').key, parseShortcut('Cmd++').key);
  for (const input of ['null', '[]', '{', '{"search":2}', '{"search":null}', '{"search":"Cmd+N"}', '{"search":"Cmd+Shift+K","oops":"Cmd+Q"}'])
    assert.deepEqual(readShortcuts(input), {});
  assert.deepEqual(validShortcuts({ newTask: 'Meta+n', globalOpenHeya: 'option+A' }), {}, 'only changed entries persist');
});

test('heya app shortcut lists, writes, rejects without writes, and resets through the real CLI entry', t => {
  const dir = mkdtempSync(join(tmpdir(), 'heya-shortcut-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const config = join(dir, 'heya'), file = join(config, 'shortcuts.json');
  const cli = (...args: string[]) => spawnSync(process.execPath, ['src/cli.ts', 'app', 'shortcut', ...args], {
    encoding: 'utf8', env: { ...process.env, HEYA_CONFIG_DIR: config, HEYA_HOME: join(dir, 'heya') }, timeout: 30_000,
  });
  let result = cli('list');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim().split('\n').length, 10);
  for (const item of SHORTCUTS) assert.ok(result.stdout.includes(`${item.id}\t${item.name}\t${item.key}\t${item.key}`));
  result = cli('set', 'newTask', 'Cmd+Shift+N');
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { newTask: 'CmdOrCtrl+Shift+N' });
  const before = readFileSync(file, 'utf8');
  for (const args of [['set', 'newTask', 'Cmd+J'], ['set', 'globalOpenHeya', 'Shift+J'], ['set', 'search', 'Shift+K'],
    ['set', 'search', 'Alt+A'], ['set', 'unknown', 'Cmd+M'], ['set', 'search', 'Cmd+Unknown'], ['reset', 'unknown'],
    ['list', 'extra'], ['set', 'search'], ['reset', 'search', 'extra']]) {
    const failed = cli(...args);
    assert.equal(failed.status, 1, args.join(' '));
    assert.equal(readFileSync(file, 'utf8'), before);
  }
  assert.match(cli('list').stdout, /newTask\t新任务\tCmdOrCtrl\+Shift\+N\tCmdOrCtrl\+N/);
  assert.equal(cli('set', 'search', 'Cmd+N').status, 0, 'freed default may be reused');
  assert.equal(cli('reset', 'newTask').status, 1, 'single reset must not introduce a conflict');
  assert.equal(cli('reset').status, 0);
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), {});
  assert.equal(cli('set', 'search', 'Control+Shift+K').status, 0);
  assert.equal(cli('reset', 'search').status, 0);
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), {});
  writeFileSync(file, 'broken');
  assert.match(cli('list').stdout, /search\t搜索\tCmdOrCtrl\+K\tCmdOrCtrl\+K/);
});

test('macLocalCli reports a failed save without claiming success', t => {
  const dir = mkdtempSync(join(tmpdir(), 'heya-shortcut-fail-'));
  const before = process.env.HEYA_CONFIG_DIR;
  process.env.HEYA_CONFIG_DIR = dir;
  t.after(() => { if (before === undefined) delete process.env.HEYA_CONFIG_DIR; else process.env.HEYA_CONFIG_DIR = before; rmSync(dir, { recursive: true, force: true }); });
  mkdirSync(join(dir, 'shortcuts.json'));
  const out: string[] = [], errors: string[] = [];
  assert.equal(macLocalCli(['shortcut', 'set', 'search', 'Cmd+Shift+K'], { out: s => out.push(s), err: s => errors.push(s) }), 1);
  assert.deepEqual(out, []);
  assert.match(errors.at(-1)!, /保存失败/);
});

test('Mac shortcut keys macOS keeps and non-ASCII keys are refused as shortcuts.go refuses them', () => {
  for (const key of ['Cmd+Q', 'Cmd+W', 'Cmd+H', 'Cmd+Alt+H', 'Cmd+M', 'Cmd+C', 'Cmd+V', 'Cmd+Shift+Z', 'Cmd+Space', 'Cmd+Tab', 'Cmd+`'])
    assert.throws(() => validShortcuts({ search: key }), /系统保留/);
  for (const key of ['Cmd+İ', 'Cmd+é', 'Cmd+中']) assert.throws(() => parseShortcut(key));
  assert.equal(parseShortcut('Cmd+p').key, 'CmdOrCtrl+P');
});

test('one of ⌘ ⌃ ⌥ is enough for any shortcut, and the global one starts as ⌥A', () => {
  assert.deepEqual(validShortcuts({ search: 'Alt+K', globalOpenHeya: 'Ctrl+X' }), { search: 'Alt+K', globalOpenHeya: 'Ctrl+X' });
  assert.deepEqual(validShortcuts({ globalOpenHeya: 'Option+a' }), {});
  for (const key of ['H', 'Shift+H']) assert.throws(() => validShortcuts({ globalOpenHeya: key }), /至少要带/);
});

test('a file that gave ⌘2 away keeps every key; 今天 moves to ⌘⌥2', () => {
  const values = readShortcuts('{"english":"CmdOrCtrl+2"}');
  assert.equal(values.english, 'CmdOrCtrl+2');
  assert.equal(values.today, 'CmdOrCtrl+Alt+2');
});
