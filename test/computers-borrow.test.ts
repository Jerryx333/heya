import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { Store } from '../src/store/index.ts';
import { BorrowDesk, borrowForTask, OUTPUT_MAX, readable } from '../src/computers/borrow.ts';
import { buildGuard } from '../src/agent/guard.ts';

function setup(t: TestContext, rules: { id: string; tool: string; command?: string }[] = []) {
  const dir = mkdtempSync(join(tmpdir(), 'heya-borrow-'));
  const store = new Store(join(dir, 'heya.db'));
  store.setEventOutlets({ ownerUserId: 'owner' });
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }); });
  const ran: string[][] = [];
  const guard = buildGuard({}, rules as never, 60_000);
  const desk = new BorrowDesk({ store, now: Date.now, guard: () => guard, home: dir, pollMs: 5, waitMs: 2_000,
    run: async (file, args) => { ran.push([file, ...args]); return { code: 0, stdout: `ran ${file}`, stderr: '' }; } });
  const task = store.createAgentTask({ title: '登录后台', cwd: '/tmp', kind: 'claude', model: null, effort: null, outlet: 'app', machine: 'peer:B' }, () => 'x');
  return { dir, store, desk, ran, task };
}

test('a fixed list: the tool must be the capability\'s, the task must be the one that computer runs', async t => {
  const { desk, ran, task } = setup(t);
  assert.deepEqual((await desk.handle('B', { task: task.id, capability: 'chrome', argv: ['chrome-use', 'open', 'https://example.com'] })).body, { code: 0, stdout: 'ran chrome-use', stderr: '' });
  assert.equal((await desk.handle('B', { task: task.id, capability: 'chrome', argv: ['bash', '-c', 'id'] })).status, 403);
  assert.equal((await desk.handle('B', { task: task.id, capability: 'shell', argv: ['bash'] })).status, 400);
  assert.equal((await desk.handle('C', { task: task.id, capability: 'chrome', argv: ['chrome-use'] })).status, 403, 'another computer');
  assert.equal((await desk.handle('B', { task: 999, capability: 'chrome', argv: ['chrome-use'] })).status, 403);
  assert.deepEqual(ran, [['chrome-use', 'open', 'https://example.com']]);
});

test('what this computer\'s guard asks about waits for the owner\'s card on the task', async t => {
  const { store, desk, ran, task } = setup(t, [{ id: 'msg', tool: 'Bash', command: 'message-use' }]);
  const pending = desk.handle('B', { task: task.id, capability: 'sms', argv: ['message-use', 'code', '--wait'] });
  let card: { id: string; callId: string } | undefined;
  for (let i = 0; i < 100 && !card; i++) { await new Promise(r => setTimeout(r, 5)); card = store.prepare("SELECT id, callId FROM approvals WHERE status='pending'").get() as typeof card; }
  assert.ok(card, 'a card');
  assert.equal(store.taskOfCall(card.callId), task.id, 'on the task');
  assert.deepEqual(ran, [], 'nothing runs before the owner says so');
  store.decideAppApproval(card.id, 'approve', undefined, Date.now());
  assert.equal(((await pending).body as { code: number }).code, 0);
  assert.deepEqual(ran, [['message-use', 'code', '--wait']]);
  // Rejected: nothing runs.
  const again = desk.handle('B', { task: task.id, capability: 'sms', argv: ['message-use', 'list'] });
  let second: { id: string } | undefined;
  for (let i = 0; i < 100 && !second; i++) { await new Promise(r => setTimeout(r, 5)); second = store.prepare("SELECT id FROM approvals WHERE status='pending'").get() as typeof second; }
  store.decideAppApproval(second!.id, 'reject', undefined, Date.now());
  assert.deepEqual((await again).body, { error: 'rejected' });
  assert.equal(ran.length, 1);
});

test('files: ordinary files need no card unless guarded, only a small single file under home, never a private place', async t => {
  const { dir, store, desk, task } = setup(t);
  mkdirSync(join(dir, 'docs')); writeFileSync(join(dir, 'docs', 'a.txt'), 'hello');
  const outside = mkdtempSync(join(tmpdir(), 'heya-borrow-outside-'));
  t.after(() => rmSync(outside, { recursive: true, force: true }));
  writeFileSync(join(outside, 'a.txt'), 'outside');
  const privatePaths = ['.ssh', '.heya', '.gnupg', 'Library/Keychains', '.config/op', 'Library/Application Support/1Password'];
  for (const path of privatePaths) {
    mkdirSync(join(dir, path), { recursive: true }); writeFileSync(join(dir, path, 'private.txt'), 'private');
  }
  symlinkSync(join(dir, '.ssh', 'private.txt'), join(dir, 'docs', 'private-link'));
  symlinkSync(join(outside, 'a.txt'), join(dir, 'docs', 'outside-link'));
  assert.ok(readable(join(dir, 'docs', 'a.txt'), dir));
  const read = (...paths: string[]) => desk.handle('B', { task: task.id, capability: 'files', argv: ['read', ...paths] });
  assert.deepEqual((await read(join(dir, 'docs', 'a.txt'))).body,
    { code: 0, stdout: Buffer.from('hello').toString('base64'), stderr: '', encoding: 'base64' });
  const limit = Math.floor(OUTPUT_MAX * 0.7);
  writeFileSync(join(dir, 'limit.bin'), Buffer.alloc(limit));
  writeFileSync(join(dir, 'large.bin'), Buffer.alloc(limit + 1));
  assert.equal(Buffer.from(((await read(join(dir, 'limit.bin'))).body as { stdout: string }).stdout, 'base64').length, limit);
  for (const path of [...privatePaths.map(p => join(dir, p, 'private.txt')), join(dir, 'docs', '..', '.ssh', 'private.txt'),
    join(outside, 'a.txt'), join(dir, 'docs', 'private-link'), join(dir, 'docs', 'outside-link'),
    join(dir, 'large.bin'), join(dir, 'docs'), join(dir, 'missing'), 'docs/a.txt']) {
    assert.equal(readable(path, dir), undefined, path);
    assert.deepEqual((await read(path)).body, { error: 'file' }, path);
  }
  assert.deepEqual((await read()).body, { error: 'file' });
  assert.deepEqual((await read(join(dir, 'docs', 'a.txt'), join(dir, 'limit.bin'))).body, { error: 'file' });
  assert.deepEqual(store.prepare('SELECT id FROM approvals').all(), [], 'no approval cards, including expired ones');
});

test('files: every sensitive path requires approval, including symlink targets', async t => {
  const { dir, store, desk, task } = setup(t);
  const paths = ['.aws/credentials', '.azure/token', '.config/gcloud/token', '.config/gh/hosts.yml',
    '.docker/config.json', '.kube/config', '.netrc', '.npmrc', '.pypirc', '.git-credentials',
    '.zsh_history', '.bash_history', '.claude/settings.json', '.codex/auth.json', '.config/claude/token',
    'Library/Cookies/cookies', 'Library/Safari/cookies', 'Library/Messages/chat.db', 'Library/Mail/mail',
    'Library/Application Support/Google/Chrome/Default/Cookies', 'Library/Application Support/Firefox/profile/cookies',
    'Library/Application Support/Microsoft Edge/Default/Cookies', 'Library/Application Support/BraveSoftware/profile/cookies'];
  for (const path of paths) {
    const file = join(dir, path);
    mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, 'before approval');
    assert.ok(readable(file, dir), 'sensitive files remain readable after approval');
  }
  const link = join(dir, 'ordinary-link');
  symlinkSync(join(dir, paths[0]!), link);
  // An exact directory-list entry can also be a regular file.
  rmSync(join(dir, '.azure'), { recursive: true }); writeFileSync(join(dir, '.azure'), 'before approval');
  paths[1] = '.azure';
  for (const path of [...paths.map(p => join(dir, p)), link]) {
    for (const decision of ['reject', 'approve'] as const) {
      const pending = desk.handle('B', { task: task.id, capability: 'files', argv: ['read', path] });
      const card = store.prepare("SELECT id, callId FROM approvals WHERE status='pending'").get() as { id: string; callId: string } | undefined;
      assert.ok(card, path);
      assert.equal(store.taskOfCall(card.callId), task.id);
      writeFileSync(path, 'after approval');
      store.decideAppApproval(card.id, decision, undefined, Date.now());
      assert.deepEqual((await pending).body, decision === 'reject' ? { error: 'rejected' } :
        { code: 0, stdout: Buffer.from('after approval').toString('base64'), stderr: '', encoding: 'base64' }, path);
      writeFileSync(path, 'before approval');
    }
  }
});

test('files: sensitive and private request names cannot be bypassed by symlinks', async t => {
  const { dir, store, task } = setup(t);
  const home = join(dir, 'home'); mkdirSync(home);
  const homeLink = join(dir, 'home-link'); symlinkSync(home, homeLink);
  const desk = new BorrowDesk({ store, now: Date.now, guard: () => buildGuard({}, [], 60_000), home: homeLink, pollMs: 5, waitMs: 2_000 });
  mkdirSync(join(home, 'docs')); writeFileSync(join(home, 'docs', 'hist.txt'), 'ordinary target');
  symlinkSync('docs/hist.txt', join(home, '.zsh_history'));
  symlinkSync('docs', join(home, '.aws'));
  mkdirSync(join(home, '.ssh')); symlinkSync('../docs/hist.txt', join(home, '.ssh', 'x'));
  symlinkSync('docs', join(home, '.gnupg'));
  symlinkSync('docs/hist.txt', join(home, 'ordinary-link'));
  const read = (path: string) => desk.handle('B', { task: task.id, capability: 'files', argv: ['read', path] });
  const content = { code: 0, stdout: Buffer.from('ordinary target').toString('base64'), stderr: '', encoding: 'base64' };
  for (const root of [homeLink, realpathSync(home)]) {
    for (const name of ['.zsh_history', '.aws/hist.txt', 'docs/../.zsh_history']) {
      const path = `${root}/${name}`;
      for (const decision of ['reject', 'approve'] as const) {
        const pending = read(path);
        const card = store.prepare("SELECT id FROM approvals WHERE status='pending'").get() as { id: string } | undefined;
        assert.ok(card, path);
        store.decideAppApproval(card.id, decision, undefined, Date.now());
        assert.deepEqual((await pending).body, decision === 'reject' ? { error: 'rejected' } : content, path);
      }
    }
    const before = (store.prepare('SELECT COUNT(*) AS n FROM approvals').get() as { n: number }).n;
    for (const name of ['.ssh/x', '.gnupg/hist.txt', 'docs/../.ssh/x']) {
      const path = `${root}/${name}`;
      assert.equal(readable(path, homeLink), undefined, path);
      assert.deepEqual((await read(path)).body, { error: 'file' }, path);
    }
    for (const name of ['docs/hist.txt', 'ordinary-link']) assert.deepEqual((await read(`${root}/${name}`)).body, content);
    assert.equal((store.prepare('SELECT COUNT(*) AS n FROM approvals').get() as { n: number }).n, before);
  }
});

test('files: case variants cannot bypass private or sensitive paths', async t => {
  const { dir, store, desk, task } = setup(t);
  const cases = [
    ['.ssh/id', '.SSH/id', 'private'],
    ['.aws/credentials', '.AWS/credentials', 'sensitive'],
    ['.zsh_history', '.ZSH_HISTORY', 'sensitive'],
    ['Library/Cookies/x', 'Library/cookies/x', 'sensitive'],
    ['docs/n.txt', 'docs/N.TXT', 'ordinary'],
  ] as const;
  for (const [name, variant, kind] of cases) {
    const file = join(dir, name), path = join(dir, variant);
    mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, 'case fixture');
    const before = (store.prepare('SELECT COUNT(*) AS n FROM approvals').get() as { n: number }).n;
    const pending = desk.handle('B', { task: task.id, capability: 'files', argv: ['read', path] });
    if (!existsSync(path)) {
      t.diagnostic(`${variant}: 文件系统区分大小写，异名路径不存在，应拒绝`);
      assert.deepEqual((await pending).body, { error: 'file' });
    } else if (kind === 'sensitive') {
      const card = store.prepare("SELECT id FROM approvals WHERE status='pending'").get() as { id: string } | undefined;
      assert.ok(card, variant);
      store.decideAppApproval(card.id, 'reject', undefined, Date.now());
      assert.deepEqual((await pending).body, { error: 'rejected' });
      continue;
    } else {
      assert.deepEqual((await pending).body, kind === 'private' ? { error: 'file' } :
        { code: 0, stdout: Buffer.from('case fixture').toString('base64'), stderr: '', encoding: 'base64' }, variant);
      if (kind === 'ordinary') assert.equal(readable(path, dir), realpathSync.native(file), 'canonical disk casing');
    }
    assert.equal((store.prepare('SELECT COUNT(*) AS n FROM approvals').get() as { n: number }).n, before, variant);
  }
});

test('files: mixed-case listed links and home aliases keep their restrictions', async t => {
  const { dir, store, task } = setup(t);
  // Isolate case variants from extra ancestor aliases such as macOS /var -> /private/var.
  const base = realpathSync.native(dir);
  const home = join(base, 'Home'); mkdirSync(home);
  const alias = join(base, 'Home-Link'); symlinkSync(home, alias);
  const desk = new BorrowDesk({ store, now: Date.now, guard: () => buildGuard({}, [], 60_000), home: alias, pollMs: 5, waitMs: 2_000 });
  mkdirSync(join(home, 'docs')); writeFileSync(join(home, 'docs', 'N.TXT'), 'ordinary target');
  for (const name of ['.SSH', '.AWS']) symlinkSync('docs', join(home, name));
  symlinkSync('docs/N.TXT', join(home, '.ZSH_HISTORY'));
  mkdirSync(join(home, 'Library')); symlinkSync('../docs', join(home, 'Library', 'cookies'));
  for (const root of [home, alias, join(base, 'HOME'), join(base, 'HOME-LINK')]) {
    if (!existsSync(root)) { t.diagnostic(`${root}: 文件系统区分大小写，跳过不存在的家目录异名`); continue; }
    for (const name of ['.SSH/N.TXT', '.AWS/N.TXT', '.ZSH_HISTORY', 'Library/cookies/N.TXT', 'docs/N.TXT']) {
      const pending = desk.handle('B', { task: task.id, capability: 'files', argv: ['read', join(root, name)] });
      const card = store.prepare("SELECT id FROM approvals WHERE status='pending'").get() as { id: string } | undefined;
      if (name === '.SSH/N.TXT' || name === 'docs/N.TXT') {
        assert.equal(card, undefined, name);
        assert.deepEqual((await pending).body, name.startsWith('.SSH') ? { error: 'file' } :
          { code: 0, stdout: Buffer.from('ordinary target').toString('base64'), stderr: '', encoding: 'base64' }, `${root}/${name}`);
      } else {
        assert.ok(card, `${root}/${name}`);
        store.decideAppApproval(card.id, 'reject', undefined, Date.now());
        assert.deepEqual((await pending).body, { error: 'rejected' });
      }
    }
  }
});

test('files: sensitive prefixes respect directory boundaries and the real home path', async t => {
  const { dir, store, task } = setup(t);
  const homeLink = join(dir, 'home-link'); symlinkSync(dir, homeLink);
  const desk = new BorrowDesk({ store, now: Date.now, guard: () => buildGuard({}, [], 60_000), home: homeLink, pollMs: 5, waitMs: 2_000 });
  for (const path of ['.aws-backup/file', '.ssh-backup/file', 'docs/.ssh/file', '.npmrc.example', '.docker/config.json.example',
    'Library/Application Support/Google/Chrome-other/file', 'docs/.netrc']) {
    const file = join(homeLink, path); mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, 'ordinary');
    assert.deepEqual((await desk.handle('B', { task: task.id, capability: 'files', argv: ['read', file] })).body,
      { code: 0, stdout: Buffer.from('ordinary').toString('base64'), stderr: '', encoding: 'base64' });
  }
  assert.deepEqual(store.prepare('SELECT id FROM approvals').all(), []);
  const file = join(homeLink, '.netrc'); writeFileSync(file, 'sensitive');
  const pending = desk.handle('B', { task: task.id, capability: 'files', argv: ['read', file] });
  const card = store.prepare("SELECT id FROM approvals WHERE status='pending'").get() as { id: string } | undefined;
  assert.ok(card);
  store.decideAppApproval(card.id, 'reject', undefined, Date.now());
  assert.deepEqual((await pending).body, { error: 'rejected' });
});

test('files: a matching or missing guard still requires approval', async t => {
  for (const missing of [false, true]) {
    const { dir, store, desk: guarded, task } = setup(t, [{ id: 'files', tool: 'Bash', command: '^read\\b' }]);
    const desk = missing ? new BorrowDesk({ store, now: Date.now, guard: () => undefined, home: dir, pollMs: 5, waitMs: 2_000 }) : guarded;
    const path = join(dir, 'a.txt'); writeFileSync(path, 'before approval');
    for (const decision of ['reject', 'approve'] as const) {
      const pending = desk.handle('B', { task: task.id, capability: 'files', argv: ['read', path] });
      const card = store.prepare("SELECT id, callId FROM approvals WHERE status='pending'").get() as { id: string; callId: string } | undefined;
      assert.ok(card, missing ? 'missing guard' : 'matching guard');
      assert.equal(store.taskOfCall(card.callId), task.id);
      writeFileSync(path, 'after approval');
      store.decideAppApproval(card.id, decision, undefined, Date.now());
      assert.deepEqual((await pending).body, decision === 'reject' ? { error: 'rejected' } :
        { code: 0, stdout: Buffer.from('after approval').toString('base64'), stderr: '', encoding: 'base64' });
      writeFileSync(path, 'before approval');
    }
    // A private or missing file is refused at once, without a card the owner could only approve in vain.
    mkdirSync(join(dir, '.ssh')); writeFileSync(join(dir, '.ssh', 'config'), 'private');
    const before = (store.prepare('SELECT COUNT(*) AS n FROM approvals').get() as { n: number }).n;
    writeFileSync(join(dir, 'large.bin'), Buffer.alloc(Math.floor(OUTPUT_MAX * 0.7) + 1));
    for (const argv of [['read', join(dir, '.ssh', 'config')], ['read', join(dir, 'missing.txt')], ['read', join(dir, 'large.bin')],
      ['read', tmpdir()], ['read', 'a.txt'], ['read'], ['read', path, path]])
      assert.deepEqual((await desk.handle('B', { task: task.id, capability: 'files', argv })).body, { error: 'file' }, argv.join(' '));
    assert.equal((store.prepare('SELECT COUNT(*) AS n FROM approvals').get() as { n: number }).n, before, 'no card for an unreadable file');
  }
});

test('files: approval cannot bypass limits or redirect the checked real target', async t => {
  for (const change of ['private', 'sensitive', 'oversized'] as const) {
    const { dir, store, desk, task } = setup(t);
    const file = join(dir, '.netrc'); writeFileSync(file, 'before approval');
    const pending = desk.handle('B', { task: task.id, capability: 'files', argv: ['read', file] });
    const card = store.prepare("SELECT id FROM approvals WHERE status='pending'").get() as { id: string } | undefined;
    assert.ok(card);
    if (change === 'oversized') writeFileSync(file, Buffer.alloc(Math.floor(OUTPUT_MAX * 0.7) + 1));
    else {
      const target = join(dir, change === 'private' ? '.ssh' : '.aws', 'credentials');
      mkdirSync(dirname(target)); writeFileSync(target, 'must not be returned');
      rmSync(file); symlinkSync(target, file);
    }
    store.decideAppApproval(card.id, 'approve', undefined, Date.now());
    assert.deepEqual((await pending).body, { error: 'file' }, change);
  }
});

test('secrets: always asks even without a matching guard', async t => {
  const { store, desk, ran, task } = setup(t);
  for (const decision of ['reject', 'approve'] as const) {
    const pending = desk.handle('B', { task: task.id, capability: 'secrets', argv: ['1pass-use', 'list'] });
    const card = store.prepare("SELECT id, callId FROM approvals WHERE status='pending'").get() as { id: string; callId: string } | undefined;
    assert.ok(card);
    assert.equal(store.taskOfCall(card.callId), task.id);
    assert.deepEqual(ran, [], 'nothing runs before approval');
    store.decideAppApproval(card.id, decision, undefined, Date.now());
    assert.deepEqual((await pending).body, decision === 'reject' ? { error: 'rejected' } : { code: 0, stdout: 'ran 1pass-use', stderr: '' });
  }
  assert.deepEqual(ran, [['1pass-use', 'list']]);
});

test('where the task runs: only a hosted task borrows, from where it came', async t => {
  const { store } = setup(t);
  assert.deepEqual(await borrowForTask(store, 1, { capability: 'chrome', argv: ['chrome-use'] }, async () => ({ status: 200, body: {} })), { ok: false, error: 'not-moved' });
  store.db.exec('CREATE TABLE IF NOT EXISTS computer_hosted (task INTEGER PRIMARY KEY, origin TEXT NOT NULL, originTask INTEGER NOT NULL, epoch INTEGER NOT NULL, sent TEXT, at INTEGER NOT NULL)');
  store.prepare('INSERT INTO computer_hosted VALUES (1, ?, 42, 0, NULL, 0)').run('A');
  const calls: unknown[] = [];
  const result = await borrowForTask(store, 1, { capability: 'chrome', argv: ['chrome-use', 'snap'] }, async (origin, body) => { calls.push([origin, body]); return { status: 200, body: { code: 3, stdout: 'x', stderr: 'y' } }; });
  assert.deepEqual(calls, [['A', { task: 42, capability: 'chrome', argv: ['chrome-use', 'snap'] }]]);
  assert.deepEqual(result, { ok: true, result: { code: 3, stdout: 'x', stderr: 'y' } });
});

test('review P5-1: no local path and no file-moving browser subcommand goes through any capability but files', async t => {
  const { desk, ran, task } = setup(t);
  for (const argv of [['chrome-use', 'upload', 'input[type=file]', '/Users/x/.ssh/id_ed25519'], ['chrome-use', 'open', 'file:///etc/passwd'],
    ['chrome-use', 'screenshot', '--out=~/Desktop/a.png'], ['iphone-use', 'push', '../secret'], ['chrome-use', 'upload', 'input', 'a.txt']]) {
    assert.equal((await desk.handle('B', { task: task.id, capability: argv[0] === 'iphone-use' ? 'iphone' : 'chrome', argv })).status, 403, argv.join(' '));
  }
  assert.deepEqual(ran, []);
  assert.equal(((await desk.handle('B', { task: task.id, capability: 'chrome', argv: ['chrome-use', 'open', 'https://example.com/a/b'] })).body as { code: number }).code, 0);
});
