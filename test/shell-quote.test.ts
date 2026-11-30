import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { loginShell, shellQuote } from '../src/security/shell.ts';

// 复审: every word goes into the -c line as one single-quoted word. Run the
// line in the real shells heya uses and read the arguments back unchanged.
const WORDS = ['', "it's", '"double"', 'line\nbreak', '$HOME', '`id`', '--dash'];

test('shellQuote survives a real zsh -f -c and bash -c, word for word', () => {
  for (const [shell, flags] of [['/bin/zsh', ['-f']], ['/bin/bash', []]] as const) {
    const script = `printf '%s\\0' ${WORDS.map(shellQuote).join(' ')}`;
    const out = execFileSync(shell, [...flags, '-c', script], { encoding: 'utf8' });
    assert.deepEqual(out.split('\0').slice(0, -1), WORDS, shell);
  }
});

test('loginShell uses only an absolute path to a known POSIX shell, else /bin/zsh', () => {
  assert.equal(loginShell({ SHELL: '/usr/local/bin/zsh' }), '/usr/local/bin/zsh');
  assert.equal(loginShell({ SHELL: '/bin/bash' }), '/bin/bash');
  assert.equal(loginShell({ SHELL: '/bin/dash' }), '/bin/dash');
  assert.equal(loginShell({ SHELL: 'zsh' }), '/bin/zsh');
  assert.equal(loginShell({ SHELL: './zsh' }), '/bin/zsh');
  assert.equal(loginShell({ SHELL: '/usr/local/bin/fish' }), '/bin/zsh');
  assert.equal(loginShell({}), '/bin/zsh');
});
