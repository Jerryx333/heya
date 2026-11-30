import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSecurity, keyCommand, MemoryKeychain, SecurityKeychain, type SecurityRunner } from '../src/providers/keychain.ts';

test('钥匙串：密钥只走 stdin，允许 security 读取，覆盖后读回核验', async () => {
  const key = randomUUID(), calls: Array<{ argv: string[]; input?: string }> = [];
  const run: SecurityRunner = async (argv, input) => {
    calls.push({ argv, input });
    return { status: 0, stdout: argv.includes('-w') ? key + '\n' : '' };
  };
  const store = new SecurityKeychain({ run, service: 'test service' });
  await store.write('sample', key);
  assert.deepEqual(calls[0].argv, ['/usr/bin/security', '-i']);
  assert.equal(calls[0].input, `add-generic-password -U -a "sample" -s "test service" -T /usr/bin/security -w "${key}"\n`);
  assert.deepEqual(calls[1].argv, keyCommand('sample', 'test service'));
  await store.delete('sample');
  assert.deepEqual(calls[2].argv, ['/usr/bin/security', 'delete-generic-password', '-s', 'test service', '-a', 'sample']);
  assert.ok(calls.every(call => !JSON.stringify(call.argv).includes(key)));
});

test('钥匙串：写回不一致、进程失败、非法输入均报错且不泄漏', async () => {
  const key = randomUUID();
  await assert.rejects(new SecurityKeychain({ run: async () => ({ status: 0, stdout: 'different\n' }) }).write('sample', key), /读回不一致/);
  const failed = new SecurityKeychain({ run: async () => { throw new Error(key); } });
  await assert.rejects(failed.write('sample', key), error => !String(error).includes(key));
  for (const bad of ['a\nb', 'a"b', 'a\\b', 'a\0b', '']) {
    const store = new SecurityKeychain({ run: async () => { assert.fail('非法输入不可调用 security'); } });
    await assert.rejects(store.write('sample', bad));
  }
});

test('钥匙串：找不到可重复删除，其他失败不得当成不存在；内存替身可覆盖', async () => {
  const missing = new SecurityKeychain({ run: async () => ({ status: 44, stdout: '' }) });
  assert.equal(await missing.read('sample'), undefined);
  await missing.delete('sample');
  const locked = new SecurityKeychain({ run: async () => ({ status: 1, stdout: '' }) });
  await assert.rejects(locked.read('sample'));
  await assert.rejects(locked.delete('sample'));
  const fake = new MemoryKeychain();
  await fake.write('sample', 'first');
  await fake.write('sample', 'second');
  assert.equal(await fake.read('sample'), 'second');
  await fake.delete('sample');
  await fake.delete('sample');
  assert.equal(await fake.read('sample'), undefined);
});

test('钥匙串命令正好 7 段，service 支持环境隔离', () => {
  const old = process.env.HEYA_KEYCHAIN_SERVICE;
  try {
    delete process.env.HEYA_KEYCHAIN_SERVICE;
    assert.deepEqual(keyCommand('one'), ['/usr/bin/security', 'find-generic-password', '-s', 'Heya API key', '-a', 'one', '-w']);
    process.env.HEYA_KEYCHAIN_SERVICE = 'isolated test';
    assert.equal(keyCommand('one')[3], 'isolated test');
  } finally {
    if (old === undefined) delete process.env.HEYA_KEYCHAIN_SERVICE;
    else process.env.HEYA_KEYCHAIN_SERVICE = old;
  }
});


test('迁移期限取消正在执行的钥匙串命令；迟到进程不能继续写入', async t => {
  const home = mkdtempSync(join(tmpdir(), 'keychain-cancel-')), file = join(home, 'late');
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const controller = new AbortController();
  // 用 Node 子进程模拟等待钥匙串；绝不执行真实 security。
  const call = runSecurity([process.execPath, '-e', "setTimeout(() => require('node:fs').writeFileSync(process.argv[1], 'late'), 200)", file], undefined, controller.signal);
  const timer = setTimeout(() => controller.abort(), 20);
  try { await assert.rejects(call, /钥匙串命令执行失败/); } finally { clearTimeout(timer); }
  await new Promise(resolve => setTimeout(resolve, 250));
  assert.equal(existsSync(file), false);
  await assert.rejects(runSecurity([process.execPath, '-e', "throw Error('must not run')"], undefined, controller.signal), /钥匙串命令执行失败/);
});
