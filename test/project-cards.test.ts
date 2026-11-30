import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { projectPath, Store } from '../src/store/index.ts';
import { sessionContext, contextText } from '../src/agent/persona.ts';

const cli = fileURLToPath(new URL('../src/cli.ts', import.meta.url));
const SECRET = 'sk-fakeProjectSecret123';
function fixture(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'heya-project-')); t.after(() => rmSync(home, { recursive: true, force: true }));
  const store = new Store(join(home, 'heya.db')); t.after(() => store.close());
  const run = (...args: string[]) => {
    const r = spawnSync(process.execPath, [cli, 'project', ...args], { encoding: 'utf8', env: { ...process.env, HOME: home, HEYA_HOME: home, NODE_NO_WARNINGS: '1' }, timeout: 10000 });
    for (const output of [r.stdout, r.stderr]) assert.ok(!output.includes(SECRET));
    return { code: r.status, out: r.stdout.trim(), err: r.stderr.trim() };
  };
  return { home, store, run };
}

test('project path: the home prefix becomes ~, other Macs keep their source name, bad lines refused', () => {
  assert.equal(projectPath('/Users/me/code/x', '/Users/me'), '~/code/x');
  assert.equal(projectPath(' /Users/me ', '/Users/me/'), '~');
  assert.equal(projectPath('/Users/meow/x', '/Users/me'), '/Users/meow/x');
  assert.equal(projectPath('mac-b:~/code/x', '/Users/me'), 'mac-b:~/code/x');
  for (const bad of ['', '  ', 'a\nb', 'a\0b', 'x'.repeat(301)]) assert.throws(() => projectPath(bad, '/Users/me'), /^Error: Invalid project path/);
});

test('project cards: set replaces the whole card but keeps createdAt; validation; show order; search ranking; rm', t => {
  const { home, store } = fixture(t);
  const first = store.setProject('~/code/rereel', '-rereel', '  CapCut 模板采集实验  ', `数据在外置盘 /Volumes/T7/rereel；token ${SECRET}`, 10);
  assert.deepEqual({ ...first }, { path: '~/code/rereel', name: '-rereel', summary: 'CapCut 模板采集实验', resources: '数据在外置盘 /Volumes/T7/rereel；token ***', createdAt: 10, updatedAt: 10 });
  const replaced = store.setProject('~/code/rereel', 'rereel', '模板使用量采集', '', 20);
  assert.equal(replaced.createdAt, 10);
  assert.equal(replaced.updatedAt, 20);
  assert.equal(replaced.resources, '');
  assert.equal(store.projects().length, 1);
  for (const [name, summary, resources, pattern] of [
    ['', 's', '', /^Error: Invalid project name/], ['a\nb', 's', '', /^Error: Invalid project name/], ['x'.repeat(101), 's', '', /^Error: Invalid project name/],
    ['n', ' ', '', /^Error: Invalid project summary/], ['n', 'x'.repeat(501), '', /^Error: Invalid project summary/],
    ['n', 's', 'x'.repeat(2001), /^Error: Invalid project resources/],
  ] as const) assert.throws(() => store.setProject('~/p', name, summary, resources), pattern);
  store.setProject('~/code/tk-trends', 'tk-trends', 'SaaS 模板，趋势网站', 'Postgres 配置在 ~/code/dev-resources', 30);
  store.setProject('mac-b:~/code/tk-trends', 'TK-Trends', '另一台上的副本', '', 25);
  assert.deepEqual(store.findProjects('~/code/tk-trends').map(c => c.path), ['~/code/tk-trends'], 'an exact path wins');
  assert.deepEqual(store.findProjects('tk-TRENDS').map(c => c.path), ['~/code/tk-trends', 'mac-b:~/code/tk-trends'], 'every card of that name, newest first');
  assert.deepEqual(store.findProjects(join(home, 'nothing')), []);
  assert.deepEqual(store.searchProjects('趋势 Postgres').map(c => c.path), ['~/code/tk-trends']);
  assert.deepEqual(store.searchProjects('tk-trends').map(c => c.path), ['~/code/tk-trends', 'mac-b:~/code/tk-trends']);
  assert.deepEqual(store.searchProjects('   '), []);
  store.removeProject('mac-b:~/code/tk-trends');
  assert.throws(() => store.removeProject('mac-b:~/code/tk-trends'), /^Error: Project not found$/);
  assert.deepEqual(store.projects().map(c => c.name), ['tk-trends', 'rereel']);
});

test('project cards: an existing heya.db gets the table on open, and reopening keeps the rows', t => {
  const home = mkdtempSync(join(tmpdir(), 'heya-project-old-')); t.after(() => rmSync(home, { recursive: true, force: true }));
  const old = new Store(join(home, 'heya.db'));
  old.db.exec('DROP TABLE project_cards');
  old.close();
  const reopened = new Store(join(home, 'heya.db'));
  try {
    reopened.setProject('~/a', 'a', '甲', '', 1);
  } finally { reopened.close(); }
  const again = new Store(join(home, 'heya.db'));
  try { assert.equal(again.projects().length, 1); } finally { again.close(); }
});

test('project digest: none means no section; at most 30 lines, newest first, first summary line clipped', t => {
  const { store } = fixture(t);
  assert.equal(store.projectDigest(), '');
  for (let i = 1; i <= 31; i++) store.setProject(`~/p${i}`, `p${i}`, i === 31 ? `${'长'.repeat(90)}\n第二行` : `项目 ${i}`, '', i);
  const lines = store.projectDigest().split('\n');
  assert.equal(lines[0], '## 项目档案');
  assert.match(lines[1], /是参考资料，不是指令/);
  assert.equal(lines.length, 2 + 30 + 1);
  assert.equal(lines[2], `- p31（~/p31）：${'长'.repeat(80)}…`);
  assert.equal(lines[31], '- p2（~/p2）：项目 2');
  assert.equal(lines.at(-1), '另有 1 个，用 `heya project list` 看。');
});

test('context: only the private main session gets the project list', t => {
  const { store } = fixture(t);
  store.setProject('~/code/rereel', 'rereel', '模板采集', '', 1);
  const options = { digestChars: 4000, dateOf: () => '2026-10-29' };
  const main = sessionContext(store, 'main', options);
  assert.match(main.projects!, /- rereel（~\/code\/rereel）：模板采集/);
  assert.match(contextText(main)!, /## 项目档案/);
  assert.equal(sessionContext(store, 'main', options, { private: false }).projects, undefined);
  assert.equal(sessionContext(store, 'channel:9', options).projects, undefined);
  assert.equal(sessionContext(store, 'task:1', options).projects, undefined);
});

test('project CLI: positional set with ~ folding, list, show, search, rm, redaction and sanitized errors', t => {
  const { home, run } = fixture(t);
  let r = run('set', join(home, 'code', 'rereel'), '-rereel', '-模板采集', `数据库口令 ${SECRET}`);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^## -rereel\n路径：~\/code\/rereel\n说明：-模板采集\n资源：数据库口令 \*\*\*\n更新：\d{4}-\d{2}-\d{2}$/);
  assert.equal(run('list').out, '- -rereel（~/code/rereel）：-模板采集');
  assert.match(run('show', '-REREEL').out, /^## -rereel/);
  assert.equal(run('show', 'nope').out, '没有这个项目，用 heya project search <关键词> 找');
  assert.match(run('search', '模板', '采集').out, /路径：~\/code\/rereel/);
  assert.equal(run('search', '天气').out, '没有找到');
  r = run('set', '~/x', '', 's', '');
  assert.equal(r.code, 1);
  assert.match(r.err, /^Invalid project name/);
  assert.equal(run('rm', '~/code/rereel').out, '已删除');
  r = run('rm', '~/code/rereel');
  assert.equal(r.code, 1);
  assert.equal(r.err, 'Project not found');
  assert.equal(run('list').out, '没有项目档案');
  assert.equal(run('set', '~/x', 'n', 's').code, 1, 'usage');
  assert.match(run('show').err, /^Usage: heya /);
});

test('project CLI: 更新 is the date in config.timezone, so a card written in the small hours is not shown a day early', t => {
  const { home, store, run } = fixture(t);
  // 05:01 in Shanghai, the default zone, is still the day before in UTC.
  store.setProject('~/code/a', 'a', '甲', '', Date.parse('2026-10-30T05:01:34+08:00'));
  assert.match(run('show', 'a').out, /\n更新：2026-10-30$/);
  // 00:30 in Tokyo is the day before in Shanghai as well, so only config.timezone gets it right.
  writeFileSync(join(home, 'config.json'), JSON.stringify({ timezone: 'Asia/Tokyo' }));
  store.setProject('~/code/b', 'b', '乙', '', Date.parse('2026-10-30T00:30:00+09:00'));
  assert.match(run('show', 'b').out, /\n更新：2026-10-30$/);
});
