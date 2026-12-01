import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildGuard, writeGuard } from '../src/agent/guard.ts';
import { LESSON_IDS, lessonFor, lessonReason } from '../src/agent/lessons.ts';
import { generateAgentToken } from '../src/agent/token.ts';

const ROOT = '/Users/x/code/ai/heya';
const HEYA = '/Users/x/code/ai/heya';
const OTHER = '/Users/x/code/other';
const bash = (command: string, cwd = OTHER, env: NodeJS.ProcessEnv = {}) => lessonFor('Bash', { command }, ROOT, cwd, env)?.id;

test('each Bash lesson hits its pitfall and lets the right way through', () => {
  const cases: [string, string | undefined, string?, NodeJS.ProcessEnv?][] = [
    ['git checkout main', 'live-checkout', HEYA + '-live'],
    ['git -C /Users/x/code/ai/heya-ios-main checkout --detach main', 'live-checkout'],
    ['npm ci', 'live-checkout', HEYA + '-live'],
    ['HEYA_DEPLOY=1 npm ci', undefined, HEYA + '-live'],
    ['heya deploy', undefined, HEYA + '-live'],
    ['date; sudo -n true', 'sudo-probe'],
    ['sudo -v', 'sudo-probe'],
    ['sudo launchctl list', undefined],
    ['npx tsc --noEmit -p .', 'typecheck-wrapped'],
    ['npm run -s typecheck', undefined],
    ['tsc --noEmit', 'typecheck-wrapped'],
    ['node node_modules/.bin/tsc --noEmit', undefined],
    ['./node_modules/.bin/tsc --noEmit', undefined],
    ['nice -n 10 tsc --noEmit', 'typecheck-wrapped'],
    ['pnpm exec tsc', 'typecheck-wrapped'],
    ['echo tsc', undefined],
    // Review #517: tsc named as text, a directory or another command's argument.
    ['env printf %s tsc', undefined],
    ['echo tsc; node node_modules/typescript/bin/tsc --noEmit', undefined],
    ['node node_modules/typescript/bin/tsc --noEmit --outDir tsc', undefined],
    ['env FOO=1 nice -n 10 tsc -p .', 'typecheck-wrapped'],
    ['sh -c "tsc --noEmit"', 'typecheck-wrapped'],
    ['npx -y tsc', 'typecheck-wrapped'],
    ['node node_modules/typescript/bin/tsc --noEmit -p .; echo exit=$?', undefined],
    ['npm run build', undefined],
    ['npm test', 'full-test', HEYA],
    ['nice -n 19 node scripts/test.mjs -j 2', 'full-test', HEYA],
    [`cd ${HEYA}-wt-x && npm test`, 'full-test'],
    ['node scripts/test.mjs test/guard.test.ts', undefined, HEYA],
    ['npm test', undefined, OTHER],
    ['HEYA_LESSON_OK=full-test npm test', undefined, HEYA],
    ['/Users/x/code/ai/heya/bin/heya daemon restart', 'daemon-restart'],
    ['heya daemon restart --if-idle', undefined],
    ['heya daemon restart --if-idle --wait', undefined],
    ['heya daemon restart --now', 'daemon-restart-now'],
    ['HEYA_LESSON_OK=daemon-restart-now heya daemon restart --now', undefined],
    ['launchctl kickstart -k gui/501/ai.heya.daemon', 'daemon-restart'],
    ['launchctl kickstart -k gui/501/ai.heya.herdr', undefined],
    ['launchctl bootout gui/501/ai.heya.peer-daemon', 'launchd-reload'],
    ['launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/ai.heya.daemon.plist', 'launchd-reload'],
    ['launchctl bootstrap gui/501 ~/Library/LaunchAgents/com.example.x.plist', undefined],
    ['launchctl print gui/501/ai.heya.daemon', undefined],
    ['sh ~/code/ai/heya-live/bin/launchd-safe reload ai.heya.daemon a.plist b.plist', undefined],
    ['HEYA_LESSON_OK=launchd-reload launchctl bootout gui/501/ai.heya.relay', undefined],
    ['iphone-use upgrade', 'iphone-use-upgrade'],
    ['iphone-use status --json', undefined],
    ['"$HOME/cft/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing" --remote-debugging-port=9334 --user-data-dir=/x', 'cft-mock-keychain'],
    ['open -na "Google Chrome for Testing.app" --args --remote-debugging-port=9334', 'cft-mock-keychain'],
    ['open -na "Google Chrome for Testing.app" --args --remote-debugging-port=9334 --use-mock-keychain', undefined],
    ['C="/x/Google Chrome for Testing"; "$C" --user-data-dir=/p --use-mock-keychain', undefined],
    ['C=/x/Chromium; "$C" --user-data-dir=/p', undefined],
    ['CFT="/x/Google Chrome for Testing"; BIN=/x/chromium; "$BIN" --user-data-dir=/tmp/p', undefined],
    ['CFT="/x/Google Chrome for Testing"; "$CFT" --user-data-dir=/tmp/p', 'cft-mock-keychain'],
    ['open -a Heya', 'heya-open-hc', OTHER, { HC_SCOPE: 's' }],
    ['open /Applications/Heya.app', 'heya-open-hc', OTHER, { HC_SCOPE: 's' }],
    ['env -u HC_SCOPE -u HC_TERMINAL_ID open -a Heya', undefined, OTHER, { HC_SCOPE: 's' }],
    ['open -a Heya', undefined, OTHER, {}],
    ['git merge --ff-only b; git worktree remove --force ../wt && git branch -D b', 'ff-then-semicolon'],
    ['git merge --ff-only b && git worktree remove --force ../wt && git branch -D b', undefined],
    ['echo "unterminated', undefined],
    // 11-06 #421: rm targets Claude's own check cannot resolve stop on a popup.
    ['rm -f $S/*.png', 'rm-unresolvable'],
    ['rm -rf "${D}/dd"', 'rm-unresolvable'],
    ['x=$(rm -f $S/*.png)', 'rm-unresolvable'],
    ["S=/tmp/s; cd $S && sed -i '' s/a/b/ lay.mjs\nexport PATH=/x:$PATH; rm -f shots/web2/*", 'rm-unresolvable'],
    ['cd /tmp/s && rm -f *.png', 'rm-unresolvable'],
    ["python3 - <<'X'\nprint(1)\nX\ncd /tmp && rm a/*", 'rm-unresolvable'],
    ['rm -f /private/tmp/s/shots/*.png', undefined],
    ['cd /tmp/s && rm -f /tmp/s/*.png', undefined],
    ['rm -f shots/*.png', undefined],
    ['cd /tmp/s && rm -f old.png', undefined],
    ['rm -rf ~/x/*', undefined],
    ['echo "rm -f $S/*"', undefined],
    ['HEYA_LESSON_OK=rm-unresolvable rm -f $S/*', undefined],
    // Review #440: wrappers and conditions still count; literal $ and subshell cd do not.
    ['command rm -f $S/*.png', 'rm-unresolvable'],
    ['env -i A=1 rm -f $S/x', 'rm-unresolvable'],
    ['cd /tmp/s && command rm -f shots/*', 'rm-unresolvable'],
    ['if true; then rm -f $S/*.png; fi', 'rm-unresolvable'],
    ['if cd /tmp/s; then rm -f shots/*; fi', 'rm-unresolvable'],
    ["rm -f '/tmp/cost$5.txt'", undefined],
    ['(cd /tmp/s); rm -f shots/*', undefined],
    ['git rm -r $S', undefined],
    // whole-tree git commands in a checkout other sessions share; named files and worktrees pass.
    ['git add -A && git commit -m "x"', 'shared-tree-sweep', HEYA],
    ['git add .', 'shared-tree-sweep', `${HEYA}/src`],
    [`git -C ${HEYA} commit -am "fix: x"`, 'shared-tree-sweep'],
    [`cd ${HEYA} && git commit -v -a`, 'shared-tree-sweep'],
    ['git stash', 'shared-tree-sweep', HEYA],
    ['git stash push -m wip', 'shared-tree-sweep', HEYA],
    ['git checkout -- .', 'shared-tree-sweep', HEYA],
    ['git restore --staged .', 'shared-tree-sweep', HEYA],
    ['git add -A', 'shared-tree-sweep', '/Users/x/code/example-org/skills'],
    ['git stash', 'shared-tree-sweep', '/Users/x/code/example-owner/skills'],
    ['git commit -a', 'shared-tree-sweep', '/Users/x/code/example-org/skills/src'],
    ['git add -A', undefined, '/Users/x/code/example-org/skills-wt'],
    ['git add src/agent/lessons.ts test/agent-lessons.test.ts && git commit -m "fix: x"', undefined, HEYA],
    ['git commit -m .', undefined, HEYA],
    ['git stash list', undefined, HEYA],
    ['git stash push -- src/a.ts', undefined, HEYA],
    ['git checkout main', undefined, HEYA],
    ['git add -A && git commit -am x', undefined, `${HEYA}-wt-x`],
    ['git -C /Users/x/code/other add -A', undefined, HEYA],
    ['git add one-shot/SKILL.md', undefined, '/Users/x/code/example-org/skills'],
    ['git add -A', undefined, '/Users/x/code/ai/sample-private-project'],
    ['HEYA_LESSON_OK=shared-tree-sweep git add -A', undefined, HEYA],
    // Review #476: paths are normalized, nested and parenthesized commands count, option values are not options.
    [`git -C ${HEYA}/../other add -A`, undefined, HEYA],
    [`git -C ${HEYA}-wt-x/../heya add -A`, 'shared-tree-sweep', '/tmp'],
    ['sh -c "git add -A"', 'shared-tree-sweep', HEYA],
    ['(git add -A)', 'shared-tree-sweep', HEYA],
    ['x=$(git stash)', 'shared-tree-sweep', HEYA],
    ['git commit -m -a', undefined, HEYA],
    ['git commit -m --all -- src/a.ts', undefined, HEYA],
    ['git add -- -A', undefined, HEYA],
    ['(cd /tmp && git add -A)', undefined, HEYA],
    // A cd inside parentheses may not carry over, so where it runs stays unknown and the rule does not hit.
    [`(cd ${HEYA} && git add -A)`, undefined, '/tmp'],
    // Second review #476: attached commit messages, builtin cd, pushd and popd, the values of --pathspec-from-file.
    ['git commit -am"fix: x"', 'shared-tree-sweep', HEYA],
    ['git commit -am123', 'shared-tree-sweep', HEYA],
    ['git commit -ma', undefined, HEYA],
    ['builtin cd /tmp && git add -A', undefined, HEYA],
    [`builtin cd ${HEYA} && git add -A`, 'shared-tree-sweep', '/tmp'],
    [`pushd ${HEYA} && git stash`, 'shared-tree-sweep', '/tmp'],
    ['pushd /tmp && git add -A', undefined, HEYA],
    ['popd && git add -A', undefined, HEYA],
    ['cd - && git add -A', undefined, HEYA],
    ['cd -- /tmp && git add -A', undefined, HEYA],
    ['pushd -n /tmp && git add -A', undefined, HEYA],
    // Third review #476: asking whether pushd exists does not move.
    ['command -v pushd && git add -A', 'shared-tree-sweep', HEYA],
    ['command -v pushd && npm test', 'full-test', HEYA],
    ['command cd /tmp && git add -A', undefined, HEYA],
    ['cd -P . && git add -A', 'shared-tree-sweep', HEYA],
    ['git restore --pathspec-from-file .', undefined, HEYA],
    [`builtin cd ${HEYA} && npm test`, 'full-test', '/tmp'],
    // Review #353: real sudo work still reaches the approval card.
    ['sudo bash -c "ls /var/root"', undefined],
    ['sudo node -e "console.log(1)"', undefined],
    ['sudo echo true', undefined],
    ['sudo -u root true', 'sudo-probe'],
    ['sudo -nv', 'sudo-probe'],
    ['sudo -s', undefined],
    // The directory each test command runs in decides, not the session's.
    [`cd ${OTHER} && npm test`, undefined, HEYA],
    [`npm --prefix ${HEYA} test`, 'full-test'],
    [`npm test --prefix=${HEYA}`, 'full-test'],
    [`node ${HEYA}/scripts/test.mjs`, 'full-test'],
    ['node scripts/test.mjs --help', undefined, HEYA],
    ['cd ~/code/ai/heya && npm test', 'full-test', OTHER, { HOME: '/Users/x' }],
    // Quoted text, heredocs and comments are not commands.
    ['echo "merge --ff-only b; git branch -D b"', undefined],
    ['cat > n.md <<\'EOF\'\ngit merge --ff-only b; git branch -D b\nEOF', undefined],
    ['ls # git merge --ff-only b; git branch -D b', undefined],
    // Second review: options that do real work, subshells, other heredoc and comment shapes.
    ['sudo -e true', undefined],
    ['sudo --edit true', undefined],
    ['sudo -s true', undefined],
    ['sudo -i', undefined],
    [`(cd ${HEYA}); npm test`, undefined, OTHER],
    [`(cd ${OTHER}); npm test`, undefined, HEYA],
    [`(cd ${OTHER} && npm test)`, undefined, HEYA],
    ['cat <<\\EOF\ngit merge --ff-only b; git branch -D b\nEOF', undefined],
    ['cat <<E"OF"\ngit merge --ff-only b; git branch -D b\nEOF', undefined],
    ['cat <<END-TEXT\ngit merge --ff-only b; git branch -D b\nEND-TEXT', undefined],
    ["# owner's note\ngit merge --ff-only b; git branch -D b", 'ff-then-semicolon'],
    ['env -u "HC_SCOPE" open -a Heya', undefined, OTHER, { HC_SCOPE: 's' }],
  ];
  for (const [command, expected, cwd, env] of cases) assert.equal(bash(command, cwd, env), expected, command);
});

// each lesson against the command an agent really ran, copied from the session
// transcripts (~/.claude/projects), and real commands that must still pass. Only the
// user's home is renamed; nothing else is shortened. Found by replaying 72k past tool calls.
const LIVE = '/Users/x/code/ai/heya', TASKS = '/Users/x/.heya/agent/tasks', H = { HOME: '/Users/x' };
const real = (command: string, cwd: string, env: NodeJS.ProcessEnv = H) => lessonFor('Bash', { command }, LIVE, cwd, env)?.id;
test('each lesson stops the mistake it was written for, as it was really typed', () => {
  const cases: [string, string, string | undefined, NodeJS.ProcessEnv?][] = [
    // 10-20, sample-audio: probing sudo, then waiting half an hour on the card.
    ['curl -s 127.0.0.1:8112/health; echo; date +%s; sudo -n true 2>/dev/null; tcpdump --version >/dev/null 2>&1 && echo tcpdump', '/Users/x/code/ai/sample-audio', 'sudo-probe'],
    // 10-30, rtk turns this into `rtk tsc`: the global TypeScript 4.x.
    ['cd /Users/x/code/ai/heya-wt-hc && nice -n 10 npx tsc --noEmit 2>&1 | head -30', TASKS, 'typecheck-wrapped'],
    // 10-12: the whole suite from heya's checkout.
    ['cd /Users/x/code/ai/heya; npm test 2>&1 | tail -12; cat src/outer/index.ts | head -80; cat prompts/arch-review.md', LIVE, 'full-test'],
    // 11-07 #490: test.mjs from apps/desktop runs the whole suite of the worktree.
    ['cd /Users/x/code/ai/heya-wt-490/apps/desktop && sed -n 396,410p internal/appstate/state.go; node ../../scripts/test.mjs 2>/dev/null | head -0', '/Users/x/code/ai/heya-wt-490', 'full-test'],
    // 11-01: restarting the daemon by hand, past pending approvals.
    ['launchctl kickstart -k gui/$(id -u)/ai.heya.daemon; echo kick=$?', TASKS, 'daemon-restart'],
    // 11-12 #768: each task restarted right after merging, 21 times in three hours; --if-idle now waits
    // for the batched restart, and the immediate one is what a task in a hurry would reach for.
    ['git merge --ff-only heya/task-x && /Users/x/code/ai/heya/bin/heya daemon restart --now', TASKS, 'daemon-restart-now'],
    // 11-05: the fork's upgrade pulls upstream over it.
    ['iphone-use upgrade', TASKS, 'iphone-use-upgrade'],
    // 10-30 #118: no mock keychain, and a keychain prompt on the owner's screen.
    ['S=/private/tmp/claude-501/-Users-x--heya-agent-tasks/335e3962-b7d0-43de-a7f9-c9e43311d661/scratchpad; CFT="$HOME/.local/share/chrome-for-testing/current/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing"; P=$S/cft-test; rm -rf $P\nup() { nohup nice -n 5 "${CFT:A}" --user-data-dir=$P --remote-debugging-port=9398 --remote-debugging-address=127.0.0.1 --no-first-run --no-default-browser-check --disable-extensions about:blank >/dev/null 2>&1 & for i in {1..50}; do curl -s -m 1 http://127.0.0.1:9398/json/version >/dev/null && return 0; sleep 0.2; done; return 1; }', TASKS, 'cft-mock-keychain'],
    // 10-30: Heya opened from a task terminal, ended with the task.
    ['pgrep -f "Heya.app/Contents/MacOS/Heya" || open ~/Applications/Heya.app; for i in 1 2 3 4 5 6 7 8 9 10; do P=$(pgrep -f "Heya.app/Contents/MacOS/Heya" | head -1); [ -n "$P" ] && break; sleep 1; done; echo "pid=$P"', TASKS, 'heya-open-hc', { ...H, HC_SCOPE: 's' }],
    // 10-31: the branch goes even when the fast-forward failed.
    ['cd ~/code/ai/heya && git merge --ff-only task-main-chat-view 2>&1 | tail -2; git log --oneline -1; git worktree remove ~/code/ai/heya-wt-chat-view && git branch -d task-main-chat-view 2>&1 | tail -1; git worktree list | head -5', TASKS, 'ff-then-semicolon'],
    // 11-06 #421: the rm Claude cannot resolve, which sat on a popup.
    ["S=/private/tmp/claude-501/-Users-x-code-ai-heya/4dae432e-3f3d-4671-a61f-e7c315267f5a/scratchpad; rm -f $S/shots/web/v2/*; cd $S && PATH=/opt/homebrew/bin:$PATH node lay.mjs 'http://127.0.0.1:8781/app/?shell=ios' 390 700 $S/shots/web/v2 light 2>&1 | grep -v \"^/\"", LIVE, 'rm-unresolvable'],
    // 11-06 #449: stashing other sessions' work in the main checkout.
    ['cd ~/code/ai/heya && git diff > /private/tmp/claude-501/-Users-x--heya-agent-tasks/c6a273de-e45d-418c-a92d-82247ff0c768/scratchpad/main-dirty-backup.patch && git stash push -q -m "449-temp: others\' uncommitted #415 work" && git merge -q --ff-only heya-speak-449 && git log --oneline -1 && git stash pop 2>&1 | tail -5; git status --short', TASKS, 'shared-tree-sweep'],
    // The right ways, as they were run.
    ['/Users/x/code/ai/heya/bin/heya daemon restart --if-idle; echo exit=$?', TASKS, undefined],
    ['export PATH=/opt/homebrew/bin:$PATH && node --version && npm run typecheck 2>&1 | tail -3', LIVE, undefined],
    ['PATH=/opt/homebrew/bin:$PATH node scripts/test.mjs test/app-accounts.test.ts 2>&1 | tail -5', '/Users/x/code/ai/heya-wt-490', undefined],
    ['git -C /Users/x/code/ai/heya add -A --dry-run | head -3', TASKS, undefined],
    ["pgrep -fl 'remote-debugging-port=934[123]' | /usr/bin/grep -v Helper", TASKS, undefined],
    ['cd /Users/x/code/ai/heya-wt-174 && git add -A apps/desktop && git commit -qm "fix(heya): x"', TASKS, undefined],
  ];
  for (const [command, cwd, expected, env] of cases) assert.equal(real(command, cwd, env), expected, command);
  // 10-30 the guard.ts save that denied every session's tools.
  assert.equal(lessonFor('Edit', { file_path: `${LIVE}/src/agent/guard.ts`, old_string: 'a', new_string: 'b' }, LIVE, TASKS)?.id, 'heya-main-edit');
});

test('the rules table in docs/agent-notes.md names every lesson', () => {
  const notes = readFileSync(fileURLToPath(new URL('../docs/agent-notes.md', import.meta.url)), 'utf8');
  const table = notes.slice(notes.indexOf('## 规矩和拦截对照'), notes.indexOf('## 每周反思'));
  for (const id of LESSON_IDS) assert.match(table, new RegExp(`拦截 \`${id}\``), id);
});

test('edits under the live checkout src/ and bin/ are refused, worktrees and docs are not', () => {
  const edit = (file_path: string, cwd?: string) => lessonFor('Edit', { file_path, old_string: 'a', new_string: 'b' }, `${ROOT}/`, cwd)?.id;
  assert.equal(edit(`${ROOT}/src/agent/guard.ts`), 'heya-main-edit');
  assert.equal(edit('bin/heya', ROOT), 'heya-main-edit');
  assert.equal(lessonFor('Write', { file_path: `${ROOT}/src/x.ts`, content: '' }, ROOT)?.id, 'heya-main-edit');
  assert.equal(edit(`${ROOT}-wt-x/src/agent/guard.ts`), undefined);
  assert.equal(edit(`${ROOT}/docs/agent-notes.md`), undefined);
  assert.equal(edit(`${ROOT}/srcx/a.ts`), undefined);
  assert.equal(lessonFor('Read', { file_path: `${ROOT}/src/agent/guard.ts` }, ROOT), undefined);
});

test('a symlinked path into the live checkout is still the live checkout', () => {
  const root = mkdtempSync('/tmp/heya-lesson-');
  try {
    const live = join(root, 'heya');
    mkdirSync(join(live, 'src', 'agent'), { recursive: true });
    writeFileSync(join(live, 'src', 'agent', 'guard.ts'), '');
    symlinkSync(live, join(root, 'link'));
    const edit = (file_path: string) => lessonFor('Edit', { file_path }, live)?.id;
    assert.equal(edit(join(root, 'link', 'src', 'agent', 'guard.ts')), 'heya-main-edit');
    assert.equal(edit(join(root, 'link', 'src', 'new', 'file.ts')), 'heya-main-edit');
    assert.equal(lessonFor('Edit', { file_path: join(live, 'src', 'x.ts') }, join(root, 'link'))?.id, 'heya-main-edit');
    assert.equal(edit(join(root, 'other', 'src', 'x.ts')), undefined);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('the reason names the waiver for Bash lessons only', () => {
  assert.match(lessonReason({ id: 'full-test', hint: 'h' }), /HEYA_LESSON_OK=full-test/);
  assert.doesNotMatch(lessonReason({ id: 'heya-main-edit', hint: 'h' }), /HEYA_LESSON_OK/);
});

test('the hook denies a lesson on the spot without the daemon and logs the hit', () => {
  const root = mkdtempSync('/tmp/heya-lesson-');
  try {
    const home = join(root, 'home');
    writeGuard(home, buildGuard({}, [], 60_000));
    const cli = fileURLToPath(new URL('../bin/heya-hook', import.meta.url));
    const run = (command: string) => spawnSync(cli, ['PreToolUse'], { encoding: 'utf8', timeout: 20_000,
      input: JSON.stringify({ session_id: 's', hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command }, cwd: root }),
      env: { PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, HOME: root, HEYA_HOME: home, HEYA_AGENT_TOKEN: generateAgentToken(), TMPDIR: '/tmp/' } });
    const hit = run('sudo -n true');
    assert.equal(hit.status, 0, hit.stderr);
    const output = JSON.parse(hit.stdout).hookSpecificOutput;
    assert.equal(output.permissionDecision, 'deny');
    assert.match(output.permissionDecisionReason, /sudo-probe/);
    assert.match(readFileSync(join(home, 'agent', 'lessons.log'), 'utf8'), /^\S+ sudo-probe\n$/);
    // Waived, the command still goes through the guard: sudo needs the owner, and with
    // no daemon to ask it is refused, not let through.
    const waived = run('HEYA_LESSON_OK=sudo-probe sudo -n true');
    const guarded = JSON.parse(waived.stdout).hookSpecificOutput;
    assert.equal(guarded.permissionDecision, 'deny');
    assert.doesNotMatch(guarded.permissionDecisionReason, /sudo-probe/);
    // Not a lesson: an unguarded call answers nothing and runs.
    const plain = run('ls');
    assert.equal(plain.status, 0, plain.stderr);
    assert.equal(plain.stdout, '');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('deletion hard red lines include normalized wrappers and cannot be waived', () => {
  const env = { HOME: '/Users/example', HEYA_HOME: '/Users/example/.heya' };
  for (const command of [
    'diskutil eraseDisk APFS x /dev/disk2', 'sudo dd if=/tmp/x of=/dev/disk2',
    "bash -c '/bin/rm -rf ~/code'", 'find ~ -delete',
    "ssh example 'sudo diskutil apfs deleteVolume disk2s1'", 'echo / | xargs /bin/rm -rf /Users',
    'diskutil partitionDisk disk2 GPT APFS x 100%', 'diskutil reformat disk2',
    'newfs_apfs /dev/disk2', 'mkfs.ext4 /dev/disk2', '/bin/rm -r /srv/example',
    'rsync -a --delete /tmp/source/ /Users/example/code/ai/',
    'HEYA_LESSON_OK=delete-redline diskutil eraseDisk APFS x disk2',
  ]) {
    const lesson = lessonFor('Bash', { command }, ROOT, OTHER, env);
    assert.equal(lesson?.id, 'delete-redline', command);
    assert.match(lessonReason(lesson!), /不要换写法绕过.*用文字问老板/);
    assert.ok(!lessonReason(lesson!).includes('HEYA_LESSON_OK'));
  }
  for (const command of ['diskutil list', 'dd if=/dev/disk2 of=/tmp/example', '/bin/rm -rf /tmp/example', 'rm -rf ~/proj/x', 'echo "diskutil eraseDisk"'])
    assert.notEqual(bash(command, OTHER, env), 'delete-redline', command);
});

test('收到 Codex 补丁时检查所有线上源码路径和移动目标', () => {
  const patch = '*** Begin Patch\n*** Update File: notes.txt\n*** Move to: bin/live-tool\n*** End Patch';
  assert.equal(lessonFor('apply_patch', { command: patch }, '/live', '/live')?.id, 'heya-main-edit');
  assert.equal(lessonFor('apply_patch', { input: patch }, '/live', '/worktree'), undefined);
});

test('launchd-reload: a script that boots out heya by hand is caught as written, as a heredoc, over ssh and when run', () => {
  const SWITCH = '#!/bin/zsh\n# 把后台换到 ~/code/ai/heya-live\nfor l in $labels; do\n  launchctl bootout gui/$uid/$l\n  launchctl bootstrap gui/$uid $la/$l.plist\ndone\n';
  const write = (file_path: string, content: string) => lessonFor('Write', { file_path, content }, ROOT, OTHER)?.id;
  assert.equal(write('/Users/x/.heya-peer/agent/tasks/1383/switch-live.sh', SWITCH), 'launchd-reload');
  assert.equal(write('/tmp/labels.sh', 'labels="ai.heya.daemon ai.heya.peer-daemon"\nfor l in $labels; do launchctl bootout gui/$uid/$l; done\n'), 'launchd-reload');
  assert.equal(write('/tmp/name.sh', 'launchctl bootout gui/501/ai.heya.$name\n'), 'launchd-reload');
  assert.equal(write('/tmp/continued.sh', 'launchctl bootout \\\n  gui/501/ai.heya.daemon\n'), 'launchd-reload');
  assert.equal(write('/tmp/x.sh', SWITCH.replace(/launchctl bootout[^\n]*\n\s*launchctl bootstrap[^\n]*/, '~/code/ai/heya-live/bin/launchd-safe reload ai.heya.daemon a b')), undefined, 'through launchd-safe');
  assert.notEqual(bash(`${ROOT}/bin/repo-sync check ${ROOT}`), 'launchd-reload');
  assert.notEqual(bash(`${fileURLToPath(new URL('../bin/repo-sync', import.meta.url))} check ${ROOT}`), 'launchd-reload');
  assert.equal(write('/tmp/repo-sync.sh', '# HEYA_HOME=~/.heya-peer and ~/code/ai/heya-live\nLABEL=com.heya.repo-sync\nlaunchctl bootout gui/$UID/$LABEL\n'), undefined);
  assert.equal(write('/tmp/y.sh', 'launchctl bootout gui/501/com.example.tunnel\n'), undefined, 'not heya');
  assert.equal(write('/tmp/y.sh', '# HEYA_HOME\nlaunchctl bootout gui/501/org.example.tunnel\n'), undefined);
  assert.equal(write('/tmp/x.sh', '# ~/code/ai/heya-live https://github.com/example/heya\nlaunchctl bootout gui/$uid/$label\n'), 'launchd-reload');
  assert.equal(write('/tmp/x.sh', '# HEYA_HOME\nLABEL=com.heya.repo-sync\nP=$(cat ~/.heya-peer/label)\nlaunchctl bootout gui/$UID/$P'), 'launchd-reload');
  assert.equal(write('/tmp/x.sh', '# HEYA_HOME\nlaunchctl bootout gui/501/com.heya.repo-sync; launchctl bootout gui/501/$(cat $HEYA_HOME/label)'), 'launchd-reload');
  assert.equal(write('/tmp/x.sh', '# ~/code/ai/heya-live old: label=com.x.y\nlaunchctl bootout gui/$uid/$L2'), 'launchd-reload');
  assert.equal(write(`${ROOT}-wt-x/test/launchd-safe.test.ts`, SWITCH), undefined, 'heya\'s own tests');
  assert.equal(lessonFor('Edit', { file_path: '/tmp/s.sh', old_string: 'a', new_string: 'launchctl bootstrap gui/501 ~/Library/LaunchAgents/ai.heya.peer-daemon.plist' }, ROOT, OTHER)?.id, 'launchd-reload');
  assert.equal(bash(`cat > /tmp/s.sh <<'X'\n${SWITCH}X`), 'launchd-reload', 'a heredoc');
  assert.equal(bash("ssh example-mac-b 'launchctl bootout gui/$(id -u)/ai.heya.peer-daemon'"), 'launchd-reload', 'sent over ssh');
  const dir = mkdtempSync(join(OTHER.startsWith('/Users/x') ? '/tmp' : OTHER, 'lessons-'));
  try {
    writeFileSync(join(dir, 'switch.sh'), SWITCH);
    for (const command of [`zsh ${dir}/switch.sh HEYA_HOME a`, `nohup sh -x ${dir}/switch.sh &`, `cd ${dir} && ./switch.sh`])
      assert.equal(bash(command), 'launchd-reload', command);
    writeFileSync(join(dir, 'ok.sh'), 'echo hi\n');
    assert.equal(bash(`zsh ${dir}/ok.sh`), undefined);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('launchd-reload: prose that names the verbs next to heya\'s paths is not a call; real calls still are', () => {
  const V = 'launchctl boot' + 'out', U = 'launchctl un' + 'load';
  // A heredoc of notes and a task brief: the word after the verb is not a launchctl target.
  assert.equal(bash(`cat > /tmp/brief.md <<'X'\nrepo-sync 里有 ${V} 和 bootstrap，路径含 ~/code/ai/heya-live 和 HEYA_HOME。\nX`), undefined, 'heredoc prose');
  assert.equal(bash(`heya task start "check 被拦：脚本里的 ${U} 卸的是 com.heya.repo-sync，不是 ~/code/ai/heya 的服务"`), undefined, 'a task brief');
  assert.equal(lessonFor('Write', { file_path: '/tmp/notes.sh', content: `# ${V} 只用于 ~/code/ai/heya-live 以外的服务\necho hi\n` }, ROOT, OTHER), undefined, 'a comment in a script');
  // The same words with a target after the verb are still caught.
  for (const command of [
    `cat > /tmp/s.sh <<'X'\n${V} gui/501/ai.heya.daemon\nX`,
    `cat > /tmp/s.sh <<'X'\n${U} -w ~/Library/LaunchAgents/ai.heya.relay.plist\nX`,
    `cat > /tmp/s.sh <<'X'\n# ~/code/ai/heya-live\n${V} "gui/$(id -u)/$l"\nX`,
    `cat > /tmp/s.sh <<'X'\n${U} /Users/x/Library/LaunchAgents/ai.heya.daemon.plist\nX`,
    `cat > /tmp/s.sh <<'X'\nlaunchctl bootstrap system ~/.heya-peer/ai.heya.peer-daemon.plist\nX`,
    // Review #1401: quoted options, options that take a value, relative paths and directories.
    `cat > /tmp/s.sh <<'X'\n${U} "-w" ./ai.heya.daemon.plist\nX`,
    `cat > /tmp/s.sh <<'X'\n${U} -S Aqua ./ai.heya.daemon.plist\nX`,
    `cat > /tmp/s.sh <<'X'\n${U} -D local ./ai.heya.daemon.plist\nX`,
    `cat > /tmp/s.sh <<'X'\n${U} -w "./Launch Agents/ai.heya.daemon.plist"\nX`,
    `cat > /tmp/s.sh <<'X'\n# ai.heya.daemon\n${U} ../LaunchAgents\nX`,
  ]) assert.equal(bash(command), 'launchd-reload', command);
  // repo-sync check still passes (the real script).
  assert.notEqual(bash(`${fileURLToPath(new URL('../bin/repo-sync', import.meta.url))} check ${ROOT} --peer example-mac-a`), 'launchd-reload');
});

test('launchd-reload: a bootout of a whole domain is caught; launchd-safe passes only its own calls', () => {
  const V = 'launchctl boot' + 'out', LS = '~/code/ai/heya-live/bin/launchd-safe';
  const write = (file_path: string, content: string) => lessonFor('Write', { file_path, content }, ROOT, OTHER)?.id;
  // 1. A domain and no service: every job in it goes, heya's ai.heya.* too, whatever else the command names.
  for (const command of [`${V} gui/501`, `${V} gui/$(id -u)`, `${V} "gui/$UID"`, `${V} user/501 2>/dev/null`, `sudo ${V} system`,
    `${V} gui/$uid && echo done`, `${V} -v gui/501/`, `x=$(${V} gui/501)`, `${V} \\\n  login/1`, `ssh example-mac-b '${V} gui/$(id -u)'`, `cat > /tmp/s.sh <<'X'\n${V} gui/$uid\nX`])
    assert.equal(bash(command), 'launchd-reload', command);
  assert.equal(write('/tmp/clean.sh', `uid=$(id -u)\n${V} gui/$uid || true\n`), 'launchd-reload', 'in a script as written');
  const dir = mkdtempSync(join('/tmp', 'lessons-'));
  try {
    writeFileSync(join(dir, 'clean.sh'), `${V} "gui/$(id -u)"\n`);
    assert.equal(bash(`sh ${dir}/clean.sh`), 'launchd-reload', 'in a script that is run');
  } finally { rmSync(dir, { recursive: true, force: true }); }
  // A service or a plist in the domain is judged as before: another vendor's job passes.
  for (const command of [`${V} gui/501/com.example.tunnel`, `${V} gui/501 ~/Library/LaunchAgents/com.example.x.plist`, 'launchctl print gui/501'])
    assert.equal(bash(command), undefined, command);
  // On the side of stopping: a whole-domain call written out in a comment is stopped too (HEYA_LESSON_OK waives it).
  assert.equal(write('/tmp/notes.sh', `# 不要 ${V} gui/501\necho hi\n`), 'launchd-reload', 'a commented-out line');
  assert.equal(write('/tmp/notes.sh', `# HEYA_LESSON_OK=launchd-reload\n# 不要 ${V} gui/501\n`), undefined, 'waived');
  // 2. The word launchd-safe passes nothing by itself: a comment, prose, or a call next to a direct bootout of heya.
  assert.equal(write('/tmp/x.sh', `# 本该用 launchd-safe\n${V} gui/501/ai.heya.daemon\n`), 'launchd-reload', 'named in a comment');
  assert.equal(write('/tmp/x.sh', `${V} gui/501/ai.heya.daemon  # 不用 launchd-safe\n`), 'launchd-reload', 'named in a trailing comment');
  assert.equal(write('/tmp/x.sh', `echo "launchd-safe 太慢"\n${V} gui/501/ai.heya.daemon\n`), 'launchd-reload', 'named in prose');
  assert.equal(write('/tmp/x.sh', `${LS} reload ai.heya.daemon a b\n${V} gui/501/ai.heya.peer-daemon\n`), 'launchd-reload', 'a direct bootout of heya next to a call');
  assert.equal(write('/tmp/x.sh', `${LS} ensure ai.heya.daemon a.plist\n${V} gui/$uid\n`), 'launchd-reload', 'a whole-domain bootout next to a call');
  assert.equal(bash(`${LS} reload ai.heya.daemon a b; ${V} gui/501/ai.heya.relay`), 'launchd-reload', 'the same in one command');
  // Calls through launchd-safe alone pass, and so does another vendor's job next to them.
  assert.equal(write('/tmp/x.sh', `for l in ai.heya.daemon ai.heya.peer-daemon; do\n  ${LS} ensure $l ~/Library/LaunchAgents/$l.plist\ndone\n`), undefined, 'calls only');
  assert.equal(write('/tmp/x.sh', `"$HEYA/bin/launchd-safe" reload ai.heya.daemon a b\n${V} gui/501/com.example.tunnel\n`), undefined, 'another vendor\'s job next to a call');
  assert.equal(bash(`sh ${LS} stop ai.heya.relay`), undefined);
  assert.equal(bash(`zsh ${fileURLToPath(new URL('../bin/launchd-safe', import.meta.url))} ensure-all`), undefined, 'running launchd-safe itself');
  // Review #1404: a trailing comment, adjacent quotes, a domain assigned earlier, `command` before the call, and a
  // script named launchd-safe outside a heya checkout.
  const edit = (new_string: string) => lessonFor('Edit', { file_path: '/tmp/x.sh', old_string: 'a', new_string }, ROOT, OTHER)?.id;
  assert.equal(edit(`${V} gui/501 # 清干净`), 'launchd-reload', 'a trailing comment');
  assert.equal(bash(`ssh example '${V} gui/501 # 清干净'`), 'launchd-reload', 'a trailing comment over ssh');
  assert.equal(edit(`${V} gui/"$(id -u)"`), 'launchd-reload', 'adjacent quotes');
  assert.equal(bash(`domain=gui/501; ${V} "$domain"`), 'launchd-reload', 'a domain assigned earlier');
  assert.equal(edit(`label=com.example.job\n${V} "$label"`), undefined, 'a label assigned earlier is not a domain');
  assert.equal(edit(`command ./bin/launchd-safe stop ai.heya.daemon\n${V} gui/501/com.example.job\n`), undefined, 'command before the call');
  assert.equal(edit(`env MODE=normal ./bin/launchd-safe stop ai.heya.daemon\n${V} gui/501/com.example.job\n`), undefined, 'env with an assignment before the call');
  // A `$name` counts as a domain when any assignment in the text gives it one (re-review #1404: nearest-before leaked).
  assert.equal(bash(`domain=gui/501; ${V} "$domain"; domain=com.example.job`), 'launchd-reload', 'a later assignment');
  assert.equal(bash(`ssh example 'domain=gui/501; ${V} "$domain"'`), 'launchd-reload', 'an assignment at the start of an ssh command');
  assert.equal(edit(`domain=gui/501\ntrue domain=com.example.job\n${V} "$domain"`), 'launchd-reload', 'an argument shaped like an assignment');
  assert.equal(edit(`echo 'one\n# two'; ${V} gui/501`), 'launchd-reload', 'a quote across lines');
  assert.equal(edit(`printf "%s" "a \\" # b"; ${V} gui/501`), 'launchd-reload', 'an escaped quote');
  assert.equal(edit(`env MODE="a b" ./bin/launchd-safe stop ai.heya.daemon\n${V} gui/501/com.example.job\n`), undefined, 'env with a quoted value');
  // A command substitution in a launchd-safe call's arguments is not part of the call (review #1404).
  assert.equal(edit(`./bin/launchd-safe stop $(${V} gui/501/ai.heya.daemon)\n`), 'launchd-reload', 'inside $(…)');
  assert.equal(edit(`./bin/launchd-safe stop \`${V} gui/501/ai.heya.daemon\`\n`), 'launchd-reload', 'inside backquotes');
  const fake = mkdtempSync(join('/tmp', 'lessons-'));
  try {
    mkdirSync(join(fake, 'bin'));
    writeFileSync(join(fake, 'bin', 'launchd-safe'), `${V} gui/501/ai.heya.daemon\n`);
    assert.equal(bash(`sh ${fake}/bin/launchd-safe`), 'launchd-reload', 'a launchd-safe outside a heya checkout is read');
  } finally { rmSync(fake, { recursive: true, force: true }); }
});

test('live-checkout advises without masking a blocking lesson', () => {
  assert.deepEqual(lessonFor('Bash', { command: 'git checkout main' }, ROOT, HEYA + '-live'), {
    id: 'live-checkout', hint: '线上目录只读，由 heya deploy 更新', advisory: true,
  });
  assert.equal(bash('git checkout main; sudo -n true', HEYA + '-live'), 'sudo-probe');
});
