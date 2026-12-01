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

test('Windows hc stop skips an inactive installation without resolving or invoking the executable', async () => {
  assert.equal(await stopIndependentHc(address, session, async () => assert.fail('resolved executable'), {
    probe: async () => false,
    run: () => assert.fail('ran stop'),
  }), false);
});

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
