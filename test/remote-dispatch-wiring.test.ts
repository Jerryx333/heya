import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildGuard, matchGuard, remoteDispatchSeat } from '../src/agent/guard.ts';
import { scanDispatch } from '../src/agent/dispatch-scan.ts';

const GH = 'ghp_FAKEfake0123456789abcdefghijklmnop';
const EMAIL = 'li.wei@acme-corp.cn';
const guard = buildGuard({}, [], 1000, { seats: true });
const match = (command: string) => matchGuard(guard, 'Bash', { command });
// Free seats are scanned; a private seat is not. Unknown seats default to scanned.
const isPrivate = (seat: string) => seat === 'codex';

function withPrompt(body: string, run: (dir: string, file: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), 'pal-remote-scan-'));
  try { const file = join(dir, 'prompt.txt'); writeFileSync(file, body); run(dir, file); }
  finally { rmSync(dir, { recursive: true, force: true }); }
}

test('remoteDispatchSeat reads the seat only from a well-formed dispatch', () => {
  assert.equal(remoteDispatchSeat(['pal', 'computer', 'dispatch', 'mac-b', 'qoder', 'ai/pal', '/tmp/p']), 'qoder');
  assert.equal(remoteDispatchSeat(['pal', 'computer', 'list']), undefined);
  assert.equal(remoteDispatchSeat(['pal', 'computer', 'dispatch', 'mac-b', '--dry-run']), undefined);
  assert.equal(remoteDispatchSeat(['aiw', 'qoder', '.', '30', 'f']), undefined);
});

test('a remote dispatch asks the owner through the same aiw-seat rule', () => {
  const hit = match('pal computer dispatch mac-b qoder ai/pal /tmp/p');
  assert.equal(hit?.id, 'aiw-seat');
  assert.deepEqual(hit?.seats, ['qoder']);
  // Piped tail is fine; a plain `pal computer list` is not a dispatch.
  assert.deepEqual(match('pal computer dispatch mac-b doubao ai/x /tmp/p | tail')?.seats, ['doubao']);
  assert.equal(match('pal computer list'), undefined);
  assert.equal(match('pal computer projects mac-b'), undefined);
});

test('a remote dispatch with a secret in its prompt is refused', () => {
  withPrompt(`修一下登录 bug，用这个 token ${GH}`, (dir, file) => {
    const scan = scanDispatch(`pal computer dispatch mac-b qoder ai/pal ${file}`, dir, isPrivate, {});
    assert.equal(scan.action, 'deny');
    assert.equal(scan.action === 'deny' && scan.result, 'dispatch-secret');
  });
});

test('a clean remote prompt passes and personal data asks the owner', () => {
  withPrompt('修一下登录页的对齐问题，只读验证', (dir, file) => {
    const scan = scanDispatch(`pal computer dispatch mac-b qoder ai/pal ${file}`, dir, isPrivate, {});
    assert.equal(scan.action, 'pass');
  });
  withPrompt(`把报告发给 ${EMAIL}`, (dir, file) => {
    const scan = scanDispatch(`pal computer dispatch mac-b qoder ai/pal ${file}`, dir, isPrivate, {});
    assert.equal(scan.action, 'approve');
  });
});

test('an unreadable remote prompt is refused, never sent unscanned', () => {
  const scan = scanDispatch('pal computer dispatch mac-b qoder ai/pal /no/such/prompt.txt', '/tmp', isPrivate, {});
  assert.equal(scan.action, 'deny');
  assert.equal(scan.action === 'deny' && scan.result, 'dispatch-unreadable');
  // Inline text (not a readable file) is refused too.
  const inline = scanDispatch('pal computer dispatch mac-b qoder ai/pal 修一下bug', '/tmp', isPrivate, {});
  assert.equal(inline.action, 'deny');
});

test('a private remote seat is not scanned; mixing with aiw is refused as shape', () => {
  withPrompt('给 codex 的私有活', (dir, file) => {
    const scan = scanDispatch(`pal computer dispatch mac-b codex ai/pal ${file}`, dir, isPrivate, {});
    assert.equal(scan.action, 'none');
  });
  withPrompt('x', (dir, file) => {
    const scan = scanDispatch(`aiw qoder . 30 ${file} ; pal computer dispatch mac-b doubao ai/x ${file}`, dir, isPrivate, {});
    assert.equal(scan.action, 'deny');
    assert.equal(scan.action === 'deny' && scan.result, 'dispatch-shape');
  });
});

test('a free remote dispatch must be the first command as written: wrappers and substitutions are refused', () => {
  withPrompt('修一下登录页的对齐问题', (dir, file) => {
    for (const command of [`env -C /tmp pal computer dispatch mac-b qoder ai/pal ${file}`, `nice pal computer dispatch mac-b qoder ai/pal ${file}`,
      `echo "$(pal computer dispatch mac-b qoder ai/pal ${file})"`, `echo \`pal computer dispatch mac-b qoder ai/pal ${file}\``, `X=1 pal computer dispatch mac-b qoder ai/pal ${file}`, `AIW_NO_FORWARD=1 pal computer dispatch mac-b qoder ai/pal ${file}`]) {
      const scan = scanDispatch(command, dir, isPrivate, {});
      assert.equal(scan.action === 'deny' && scan.result, 'dispatch-shape', command);
      assert.match(scan.action === 'deny' ? scan.reason : '', /env、nice 等包装/);
    }
    for (const command of [`pal computer dispatch mac-b qoder ai/pal ${file} | tail -20`, `/repo/bin/pal computer dispatch mac-b qoder ai/pal ${file}`])
      assert.equal(scanDispatch(command, dir, isPrivate, {}).action, 'pass', command);
    assert.equal(scanDispatch(`env -C /tmp pal computer dispatch mac-b codex ai/pal ${file}`, dir, isPrivate, {}).action, 'none');
  });
});
