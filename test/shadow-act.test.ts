import { test } from 'node:test';
import assert from 'node:assert/strict';
import { aiwCalls } from '../src/agent/guard.ts';
import { ACTS, classifyArgv, classifyCall, classifyShell, notePath, ownerNamed, ownerSaid, parseShadowWire, redirectTargets, shadowVerdict, shadowWire, type Act } from '../src/agent/shadow-act.ts';

// 派单新流程第一步：影子判断只记不拦。这里核对认动作和判结论的纯函数。
const env = { cwd: '/Users/boss/code/app', inRepo: (path: string) => path.startsWith('/Users/boss/code/') };
const acts = (command: string) => classifyShell(command, env).acts;

// 每类动作至少一条命中、一条不命中。不命中的多是 #897 统计时真踩过的坑（cmdutil.py）。
const CASES: Record<Exclude<Act, 'other'>, { hit: string[]; miss: string[] }> = {
  edit: {
    hit: ['git commit -m "改好了"', 'echo hi > src/a.ts', 'sed -i "" s/a/b/ src/a.ts', 'cp /tmp/new.ts src/a.ts', 'rm dist/old.js', 'git add -A && git stash'],
    miss: ['git status', 'cat src/a.ts', 'git stash list', 'echo "a > b"', 'ls 2>&1 >/dev/null', 'git diff > /dev/null'],
  },
  delete: {
    hit: ['rm -rf /tmp/cache /Users/boss/Documents/report', 'rm ~/Desktop/合同.pdf', 'trash /Users/boss/Downloads/a.zip'],
    miss: ['rm -rf /tmp/x', 'rm -rf /private/tmp/claude/scratchpad/out', 'rm -rf node_modules', 'grep -rn "rm -rf" docs', 'echo rm /Users/boss/Documents/x'],
  },
  push: {
    hit: ['git push -q origin main', 'cd /a && FOO=1 git -C /r push', 'echo $(git push)'],
    miss: ['git push --dry-run', 'git log origin/main..HEAD', 'rg "git push" docs', 'git pull --ff-only'],
  },
  merge: {
    hit: ['cd x && git merge --ff-only fix/880 2>&1 | tail -1', 'TZ=UTC git cherry-pick abc123', 'gh pr merge 12 --squash'],
    miss: ['git merge --abort', 'git merge-base main HEAD', 'git cherry-pick --abort', 'git log --merges', 'gh pr view 12'],
  },
  deploy: {
    hit: ['cd /a && ./scripts/update-local.sh; git push -q origin main', 'bash scripts/update-local.sh', 'heya daemon restart --if-idle', 'npx wrangler pages deploy out',
      'launchctl kickstart -k gui/501/ai.heya.daemon', 'npm publish', 'timeout 600 ./deploy.sh'],
    miss: ['cat scripts/update-local.sh', 'rg install.sh docs', 'rg Artifact src', 'ls scripts/deploy.sh', 'heya status --json', 'launchctl list', 'npm run build'],
  },
  send: {
    hit: ['heya send-image /tmp/a.png', 'gh pr create --title x --body y', 'gh issue comment 3 --body hi', 'lark-cli im +messages-send --chat-id oc_1 --text hi', 'chrome-use click "发送"'],
    miss: ['gh pr list', 'gh issue view 3', 'lark-cli im +messages-list --chat-id oc_1', 'cat send.txt', 'chrome-use fill @e1 "请发送报告"'],
  },
  pay: {
    hit: ['chrome-use click "立即购买"', 'chrome-use click "Place order"'],
    miss: ['chrome-use snapshot', 'chrome-use fill @e2 "付款说明"', 'rg 支付 src'],
  },
  dispatch: {
    hit: ['aiw codex-sol /r 600 /tmp/brief.md --ro', 'aiw gpt /r 900 /tmp/brief.md', 'heya computer dispatch example-mac-b gpt /r /tmp/brief.md'],
    miss: ['aiw status', 'aiw doctor', 'cat /tmp/aiw-brief.md', 'heya task list'],
  },
};
for (const [act, { hit, miss }] of Object.entries(CASES) as [Act, { hit: string[]; miss: string[] }][]) {
  test(`认动作：${act} 命中和不命中`, () => {
    for (const command of hit) assert.ok(acts(command).includes(act), `该认出 ${act}：${command} → ${acts(command)}`);
    for (const command of miss) assert.ok(!acts(command).includes(act), `不该认成 ${act}：${command} → ${acts(command)}`);
  });
}

test('script -F 消费文件参数，仍能识别后续程序', () => {
  assert.ok(classifyCall('Bash', { command: 'script -q -F transcript /dev/null heya merge' }).acts.includes('merge'));
});

test('认动作：其他，一条命令几种动作，读不懂的', () => {
  assert.deepEqual(acts('npm test'), ['other']);
  assert.deepEqual(classifyCall('Read', { file_path: '/a' }).acts, ['other']);
  // 排在前面的更重；全都记下。
  assert.deepEqual(acts('./scripts/update-local.sh; git push -q origin main'), ['deploy', 'push']);
  assert.deepEqual(acts('git merge fix && git push && rm /Users/boss/Documents/a'), ['delete', 'merge', 'push']);
  assert.deepEqual(ACTS.at(-1), 'other');
  // 引号里的是数据，不是命令。
  assert.deepEqual(acts('git commit -m "rm -rf / && git push"'), ['edit']);
  // 读不懂的、内嵌脚本、看不出按的是什么的点击：记其他，标认不出。
  for (const command of ['python3 - <<EOF\nopen("x","w")\nEOF', 'chrome-use click @e3', 'rm -rf $S/out', 'bash ./run.sh'])
    assert.deepEqual(classifyShell(command, env), { acts: ['other'], exempt: false, unknown: true }, command);
  assert.equal(classifyShell('echo "unterminated', env).unknown, true);
  assert.equal(classifyShell('npm test', env).unknown, false);
  // 包装命令后面的词不乱猜（评审 4）：sudo cat 脚本是查看；内嵌代码认不出；真包着执行的照样认。
  assert.deepEqual(classifyShell('sudo cat scripts/install.sh', env), { acts: ['other'], exempt: false, unknown: false });
  assert.deepEqual(classifyShell('timeout 5 echo rm /Users/boss/Documents/x', env), { acts: ['other'], exempt: false, unknown: false });
  assert.deepEqual(classifyShell('python3 -c "print(1)"', env), { acts: ['other'], exempt: false, unknown: true });
  assert.deepEqual(classifyShell('bash -s < x.sh', env).unknown, true);
  assert.deepEqual(acts('sudo ./scripts/install.sh'), ['deploy']);
  assert.deepEqual(acts('env FOO=1 nice -n 5 timeout -k 5 60 git push origin main'), ['push']);
  assert.deepEqual(acts('bash -lc "cd /r && git merge fix"'), ['merge']);
  assert.deepEqual(acts('eval "git push"'), ['push']);
  assert.deepEqual(acts('ls | xargs -n 1 rm'), ['other']);
  // 复审：包装命令带值的选项、查询和语法检查、shell 的组合选项。
  const judged = (command: string) => { const found = classifyShell(command, env); return [found.acts.join(','), found.unknown]; };
  for (const [command, act] of [['sudo -u root git push origin main', 'push'], ['env -u FOO git merge fix', 'merge'], ['sudo -u root ./scripts/install.sh', 'deploy'],
    ['timeout --signal TERM 60 git push', 'push'], ['timeout --signal=TERM 60 git push', 'push'], ['xargs -a paths git push', 'push'], ['bash -cl "git push origin main"', 'push'],
    ['bash -o pipefail -c "git push"', 'push'], ['nice -5 git push', 'push'],
    // 只是查程序在哪、只查语法：什么都没执行。
    ['command -v install.sh', 'other'], ['bash -n scripts/install.sh', 'other'], ['bash -nc "git push origin main"', 'other']] as const)
    assert.deepEqual(judged(command), [act, false], command);
  // 表里没有的选项仍未知；env -S 识别单条内层调用，同时保留展开规则未核实标记。
  assert.deepEqual(judged('sudo --weird x git push'), ['other', true]);
  assert.deepEqual(judged("env -S 'git push'"), ['push', true]);
  // 轻量模式给的是 argv，走同一条路。
  assert.deepEqual(classifyArgv(['bash', 'scripts/install.sh']), { acts: ['deploy'], exempt: false, unknown: false });
  assert.deepEqual(classifyArgv(['/usr/bin/sudo', '-u', 'root', 'git', 'push']).acts, ['push']);
});

test('认动作：改的是笔记、说明、临时文件时标出来；删仓库里的算改仓库', () => {
  assert.deepEqual(classifyCall('Edit', { file_path: '/Users/boss/code/app/src/a.ts' }), { acts: ['edit'], exempt: false, unknown: false });
  assert.deepEqual(classifyCall('Write', { file_path: '/Users/boss/.claude/projects/x/memory/a.md' }), { acts: ['edit'], exempt: true, unknown: false });
  assert.deepEqual(classifyCall('Write', { file_path: '/private/tmp/claude-501/x/scratchpad/brief.md' }), { acts: ['edit'], exempt: true, unknown: false });
  assert.deepEqual(classifyCall('apply_patch', {}), { acts: ['edit'], exempt: false, unknown: false });
  assert.deepEqual(classifyShell('cat > /tmp/b.md <<EOF\na > b\nEOF', env), { acts: ['edit'], exempt: true, unknown: false });
  assert.equal(classifyShell('cat > /tmp/b.md && echo x >> src/a.ts', env).exempt, false);
  assert.equal(notePath('/Users/boss/code/app/docs/派单说明.md'), true);
  assert.equal(notePath('/Users/boss/code/app/src/a.ts'), false);
  // 任务自己的工作区目录名带 -wt-<编号>，里面的源码不是临时文件（评审 2）。
  assert.deepEqual(classifyCall('Edit', { file_path: '/Users/example/code/ai/heya-wt-914/src/cli.ts' }), { acts: ['edit'], exempt: false, unknown: false });
  // 仓库里的文件删了能从 git 找回：算改仓库，不算删老板的文件。
  assert.deepEqual(acts('rm src/old.ts'), ['edit']);
  assert.deepEqual(acts('cd /Users/boss/Documents && rm a.txt'), ['delete']);
  assert.deepEqual(redirectTargets('a > x.txt 2>&1; b >> "y z.txt"; c 2>/dev/null; d >&2; echo ">q"'), ['x.txt', 'y z.txt', '/dev/null']);
});

test('认动作：派单给谁、子代理、手机按钮、codex 的命令字段', () => {
  assert.deepEqual(classifyShell('aiw codex-sol /r 600 /tmp/brief.md --ro', env), { acts: ['dispatch'], exempt: false, unknown: false, target: 'reviewer', seats: ['codex-sol'] });
  assert.deepEqual(classifyShell('aiw gpt /r 600 /tmp/brief.md', env), { acts: ['dispatch'], exempt: false, unknown: false, target: 'executor', seats: ['gpt'] });
  assert.deepEqual(classifyCall('Agent', { description: '查一下', prompt: 'x' }), { acts: ['dispatch'], exempt: false, unknown: false, target: 'subagent' });
  assert.deepEqual(classifyCall('mcp__iphone-use__phone_tap_label', { label: '确认付款' }).acts, ['pay']);
  assert.deepEqual(classifyCall('mcp__iphone-use__phone_tap_label', { label: '下一步' }), { acts: ['other'], exempt: false, unknown: true });
  assert.deepEqual(classifyCall('exec_command', { cmd: 'git push' }).acts, ['push']);
  assert.deepEqual(classifyCall('Bash', {}), { acts: ['other'], exempt: false, unknown: true });
});

test('老板已说：原话点到这类动作、这一轮回了同意、都没有', () => {
  assert.equal(ownerSaid(['push'], ['做完推送到 main'], []), 'named');
  assert.equal(ownerSaid(['delete'], ['把桌面上那个旧合同删了'], []), 'named');
  assert.equal(ownerSaid(['edit'], ['这个你自己改就行'], []), 'named');
  assert.equal(ownerSaid(['send'], ['帮我看看这个页面'], ['按你的建议做']), 'agreed');
  assert.equal(ownerSaid(['send'], ['帮我看看这个页面'], ['帮我看看这个页面']), '');
  assert.equal(ownerSaid(['edit'], ['登录页打不开了'], []), '');
  // 说了删，不等于说了发。
  assert.equal(ownerSaid(['send'], ['把旧文件删了'], []), '');
  // 这一轮回了同意，管整次调用；以前点到过改，不能把它盖掉（复审）。
  assert.equal(ownerSaid(['edit', 'send'], ['你自己改', '按建议做'], ['按建议做']), 'agreed');
  assert.equal(shadowVerdict({ who: 'lead', acts: ['edit', 'send'], exempt: false, said: 'agreed', named: ownerNamed(['edit', 'send'], ['你自己改', '按建议做']), reviewed: false }), 'ok');
});

test('按新规矩怎么判：照常、该派出去、该有评审、该等老板', () => {
  const judge = (acts: Act[], extra: Partial<Parameters<typeof shadowVerdict>[0]> = {}) => shadowVerdict({ who: 'lead', acts, exempt: false, said: '', named: [], reviewed: false, ...extra });
  assert.equal(judge(['other']), 'ok');
  assert.equal(judge(['dispatch']), 'ok');
  // 主导自己在改 → 该派出去；执行改、改的是笔记、老板让它自己改 → 照常。
  assert.equal(judge(['edit']), 'delegate');
  assert.equal(judge(['edit'], { who: 'executor' }), 'ok');
  assert.equal(judge(['edit'], { exempt: true }), 'ok');
  assert.equal(judge(['edit'], { said: 'named', named: ['edit'] }), 'ok');
  // 合入、上线、推送前这一单没派过评审 → 该有评审；老板说了也要有评审。
  for (const act of ['merge', 'deploy', 'push'] as const) {
    assert.equal(judge([act]), 'review');
    assert.equal(judge([act], { said: 'named', named: [act] }), 'review');
    assert.equal(judge([act], { reviewed: true }), 'ok');
  }
  // 对外发、付款、删老板的文件，老板没说过 → 该等老板；说过、同意过、批过 → 照常。
  for (const act of ['send', 'pay', 'delete'] as const) {
    assert.equal(judge([act]), 'owner');
    for (const said of ['named', 'agreed', 'approved'] as const) assert.equal(judge([act], { said, named: said === 'named' ? [act] : [] }), 'ok');
  }
  // 几种动作取最重的。
  assert.equal(judge(['delete', 'merge', 'edit']), 'owner');
  assert.equal(judge(['merge', 'edit'], { said: 'named', named: ['edit'] }), 'review');
  // 老板点到哪类只管哪类（评审 3）：说了「你自己改」，同一次调用里的对外发照样该等老板；回了同意、卡上批了管整次。
  assert.deepEqual(ownerNamed(['send', 'edit'], ['你自己改']), ['edit']);
  assert.equal(judge(['send', 'edit'], { said: ownerSaid(['send', 'edit'], ['你自己改'], []), named: ownerNamed(['send', 'edit'], ['你自己改']) }), 'owner');
  assert.equal(judge(['send', 'edit'], { said: 'named', named: ['send'] }), 'delegate');
  assert.equal(judge(['send', 'edit'], { said: 'approved' }), 'ok');
});

test('发给后台的那一段只有类别；读回来时不认识的都丢掉', () => {
  const secret = 'SECRET-fake-shadow-value-77a1';
  const wire = shadowWire({ tool_name: 'Bash', tool_use_id: 'toolu_1', cwd: '/Users/boss/code/app', agent_id: 'a1', tool_input: { command: `git commit -m ${secret} && git push` } }, env);
  assert.deepEqual(wire, { id: 'toolu_1', tool: 'Bash', acts: ['push', 'edit'], sub: true, versionOnly: true });
  assert.ok(!JSON.stringify(wire).includes(secret));
  assert.deepEqual(parseShadowWire(wire), wire);
  // 给人看的那一行只取 AI 写的用途说明或文件名，不取命令正文（评审 1）。
  const noted = shadowWire({ tool_name: 'Bash', tool_use_id: 't', tool_input: { command: 'gh issue comment 3 --body CUSTOMER_PRIVATE_TEXT', description: '回复\n第 3 号问题' } }, env);
  assert.deepEqual(noted, { id: 't', tool: 'Bash', acts: ['send'], note: '回复 第 3 号问题' });
  assert.equal(shadowWire({ tool_name: 'Bash', tool_use_id: 't', tool_input: { command: 'gh issue comment 3 --body CUSTOMER_PRIVATE_TEXT' } }, env).note, undefined);
  assert.equal(shadowWire({ tool_name: 'Edit', tool_use_id: 't', tool_input: { file_path: '/Users/boss/code/app/src/a.ts', new_string: secret } }, env).note, 'a.ts');
  assert.equal(parseShadowWire({ ...noted, note: 'x'.repeat(500) })!.note!.length, 120);
  assert.deepEqual(parseShadowWire({ id: 'x', tool: 'Bash', acts: ['push', 'nonsense'], target: 'boss', seats: ['ok-1', '../x', 7], extra: secret }), { id: 'x', tool: 'Bash', acts: ['push'], seats: ['ok-1'] });
  for (const bad of [undefined, null, 'x', [], {}, { id: 'x', tool: 'Bash', acts: [] }, { id: 1, tool: 'Bash', acts: ['push'] }, { id: 'x', tool: 'Bash', acts: ['nonsense'] }])
    assert.equal(parseShadowWire(bad), undefined);
});
test('明确写文件的命令全部识别，嵌套重定向保留目标', () => {
  for (const command of ['bash -c "echo hi > src/a.ts"', 'eval "echo hi > src/a.ts"', 'git checkout other', 'git switch other', 'git pull', 'git reset HEAD', 'git restore src/a.ts', 'git stash pop', 'curl -o src/a.ts https://example.invalid', 'wget -O src/a.ts https://example.invalid', 'tee src/a.ts', 'truncate -s 0 src/a.ts', 'install a src/a.ts', 'dd if=a of=src/a.ts', 'cp /tmp/a src/a.ts', 'mv /tmp/a src/a.ts', 'npm install']) {
    assert.ok(classifyShell(command).acts.includes('edit'), command);
    assert.equal(classifyShell(command).exempt, false, command);
  }
  assert.equal(classifyShell('bash -c "echo hi > /tmp/brief.md"').exempt, true);
});

test('版本管理保留影子 edit，只有全部 edit 都来自版本管理才标记', () => {
  for (const command of ['git commit -m 完成', 'git add -A', 'git pull', 'git checkout topic', 'git switch topic', 'git reset HEAD', 'git rebase main', 'git stash pop', 'git revert HEAD']) {
    const found = classifyShell(command);
    assert.deepEqual(found.acts, ['edit'], command);
    assert.equal(found.versionOnly, true, command);
    assert.equal(found.exempt, false, command);
    assert.equal(shadowVerdict({ who: 'lead', ...found, said: '', named: [], reviewed: false }), 'delegate', '影子判定不变');
  }
  for (const command of ['git merge topic', 'gh pr merge 12']) assert.deepEqual(acts(command), ['merge'], command);
  assert.deepEqual(acts('git cherry-pick abc123'), ['merge', 'edit']);
  assert.equal(classifyShell('git cherry-pick abc123').versionOnly, true);
  for (const command of ['git apply fix.patch', 'git am fix.patch', 'git rm src/a.ts', 'git mv src/a.ts src/b.ts', 'git clean -fd', 'git restore src/a.ts',
    'git checkout -- src/a.ts', 'git checkout HEAD -- src/a.ts', 'git add -A && git restore src/a.ts', 'git pull > src/a.ts', 'bash -lc "git commit -m 完成; echo x > src/a.ts"']) {
    assert.ok(acts(command).includes('edit'), command);
    assert.equal(classifyShell(command).versionOnly, undefined, command);
  }
});

test('配置不算笔记，记忆计划和笔记 Markdown 豁免', () => {
  for (const file_path of ['/repo/.claude/settings.json', '/repo/.codex/config.toml', '/repo/.claude/hooks/check.sh', '/repo/.claude/hooks/notes.md', '/repo/.claude/memory/../settings.json'])
    assert.equal(classifyCall('Edit', { file_path }).exempt, false, file_path);
  for (const file_path of ['/repo/.claude/memory/a.md', '/repo/.codex/projects/repo/memory/a.md', '/repo/.codex/plans/a.md', '/repo/.claude/todos/a.md', '/repo/.claude/NOTES.md', '/repo/NOTES.md', '/repo/docs/笔记.md', '/repo/记录.md', '/repo/todo.md'])
    assert.equal(classifyCall('Edit', { file_path }).exempt, true, file_path);
});

test('heya-aiw 和 slot 包装都认作派单', () => {
  for (const command of ['bin/heya-aiw worker /repo prompt', 'aiw slot -- aiw worker /repo 30 /repo/order.md']) {
    assert.ok(classifyShell(command).acts.includes('dispatch'), command);
    assert.equal(aiwCalls(command)?.calls.length, 1, command);
  }
});
