import assert from 'node:assert/strict';
import test from 'node:test';
import { stopIndependentHc } from '../src/platform/windows-hc-service.ts';

const address = String.raw`\\.\pipe\installed-hc`;
const session = 'heya-test';
const executable = String.raw`C:\Users\测试 用户\AppData\Local\Programs\herdr-core\herdr-core.exe`;

test('Windows hc stop addresses the installed session and waits for the pipe to close', async () => {
  let probes = 0;
  let calls = 0;
  assert.equal(await stopIndependentHc(address, session, async () => executable, {
    async probe(actual) {
      assert.equal(actual, address);
      return ++probes < 3;
    },
    run(file, args, options) {
      calls++;
      assert.equal(file, executable);
      assert.deepEqual(args, ['server', 'stop', '--json']);
      assert.equal(options.env.HC_SOCKET, address);
      assert.equal(options.env.HC_SESSION, session);
      return { status: 0, signal: null };
    },
    sleep: async () => {},
  }), true);
  assert.equal(calls, 1);
  assert.equal(probes, 3);
});

for (const code of ['ENOENT', 'ECONNREFUSED', 'EBUSY', undefined]) {
  test(`Windows hc stop skips a failed initial probe (${code ?? 'no code'})`, async () => {
    const error = code ? Object.assign(new Error('probe failed'), { code }) : new Error('probe failed');
    assert.equal(await stopIndependentHc(address, session, async () => assert.fail('resolved executable'), {
      probe: async () => { throw error; },
      run: () => assert.fail('ran stop'),
    }), false);
  });
}

test('Windows hc stop reports denied pipe access', async () => {
  for (const code of ['EPERM', 'EACCES']) {
    await assert.rejects(stopIndependentHc(address, session, async () => assert.fail('resolved executable'), {
      probe: async () => { throw Object.assign(new Error('access denied'), { code }); },
      run: () => assert.fail('ran stop'),
    }), /hc 管道拒绝访问，需要提权停止/);
  }
});

for (const code of ['EPERM', 'EBUSY']) {
  test(`Windows hc stop handles ${code} while waiting for the pipe to close`, async () => {
    let stopped = false;
    const result = stopIndependentHc(address, session, async () => executable, {
      probe: async () => {
        if (!stopped) return true;
        throw Object.assign(new Error('probe failed'), { code });
      },
      run: () => {
        stopped = true;
        return { status: 0, signal: null };
      },
    });
    if (code === 'EPERM') {
      await assert.rejects(result, /hc 管道拒绝访问，需要提权停止/);
    } else {
      assert.equal(await result, true);
    }
    assert.equal(stopped, true);
  });
}

test('Windows hc stop reports failure when its pipe stays open', async () => {
  let now = 0;
  await assert.rejects(stopIndependentHc(address, session, async () => executable, {
    probe: async () => true,
    run(_file, _args, options) {
      assert.equal(options.timeout, 10_000);
      now += 8_000;
      return { status: 2, signal: null };
    },
    now: () => now,
    sleep: async ms => { now += ms; },
  }), /管道仍可连（10 秒）：退出码 2/);
  assert.equal(now, 10_000);
});
