import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildGuard, matchGuard } from '../src/agent/guard.ts';
import { lang, setLang, say } from '../src/l10n/index.ts';
import { repositoryApproval } from '../src/agent/repository-guard.ts';

const guard = buildGuard({}, [], 1000);
const ordinary = { ...guard, rules: guard.rules.filter(rule => rule.id !== 'github-write') };
const hit = (command: string) => matchGuard(ordinary, 'Bash', { command })?.id;

test('上线和发布经本地、包装与远程 shell 命中审批', () => {
  for (const command of [
    'heya launchd render', 'heya daemon restart', 'launchctl bootstrap gui/123 ~/Library/LaunchAgents/ai.heya.daemon.plist',
    'HEYA_SKIP_UI=1 /opt/project/scripts/update-local.sh', 'sh ./publish-dist.sh', './publish-runtime.sh', './publish-skills.sh', './update-peer.sh', './build-dist.sh', './publish-dist-windows.sh --publish',
    'vercel', 'vercel --prod', 'vercel deploy', 'npx --yes wrangler deploy', 'npx wrangler@4 pages deploy', 'bunx wrangler pages deploy',
    'wrangler publish', 'echo start && npm publish', 'echo start; pnpm publish', 'echo start | yarn npm publish',
    'gh release create v1', 'gh release upload v1 asset.zip', 'podman image push example/image',
    'pnpm dlx vercel --prod', 'pnpm exec -- vercel --prod', 'yarn dlx wrangler@4 deploy', 'yarn exec vercel --prod',
    'npm exec --package wrangler -- wrangler deploy', 'npm x -- vercel --prod', 'npm exec -c "vercel --prod"',
    "ssh host -- 'heya daemon restart'", "ssh host -p 22 -i identity -o BatchMode=yes -l user -J gateway -F config 'vercel --prod'",
    "ssh -vp22 host -vF config -P tag -- 'podman push example/image'",
     'docker image push example/image', 'docker buildx build --push .',
    'xcrun altool --upload-app', 'xcrun notarytool submit artifact.zip', 'fastlane ios beta',
    "ssh -o BatchMode=yes host 'ENV=prod /opt/bin/vercel deploy && echo done'",
  ]) assert.equal(hit(command), 'release', command);
  for (const command of ['gh release view v1', 'podman pull example/image', 'npm exec -- prettier deploy.js', 'yarn dlx wrangler whoami', 'ssh host -o RemoteCommand=none', 'docker pull example/image', 'echo "npm publish"', 'vercel inspect example', 'wrangler whoami'])
    assert.equal(hit(command), undefined, command);
});

test('未知仓库、复杂命令和 GitHub 合入接口也命中审批', () => {
  for (const command of [
    'git push', 'git -C repo push origin HEAD', 'git -c remote.pushDefault=work push', '/usr/bin/git push --repo=origin',
    'git send-pack origin main', 'git subtree push --prefix sample origin main', 'git lfs push origin main',
    'git -c alias.publish=push publish', 'git -calias.publish=push publish', 'git -c Alias.Publish=push status',
    'gh repo create owner/private --source . --push', 'gh -R owner/private repo create --push',
    'gh api -X PUT repos/owner/private/contents/file -f message=test', 'gh api --method=DELETE /repos/owner/private/git/refs/heads/old',
    'gh api repos/owner/private/merge-upstream -f branch=main',
    ...['git/commits', 'git/trees', 'git/blobs', 'merges', 'branches/main/rename', 'branches/feat/x/rename', 'transfer', 'generate']
      .map(endpoint => `gh api -X POST repos/owner/private/${endpoint}`),
    'gh api graphql -F query=@query.gql', 'gh api --input request.json graphql',
    'A=1 git push origin HEAD', 'cd repo && git push', "ssh host 'git push'",
    'gh -R other/repo pr merge 12', 'gh api repos/other/repo/pulls/12/merge -X PUT', 'gh repo sync other/repo',
    'gh pr update-branch 5', 'gh api repos/other/repo/pulls/5/update-branch -X PUT',
    'gh api https://api.github.com/repos/other/repo/pulls/5/merge -X PUT',
    'gh api https://api.github.com/graphql -f "query=mutation { updatePullRequestBranch { clientMutationId } }"',
    ...['mergePullRequest', 'createCommitOnBranch', 'createRef', 'updateRef', 'updateRefs', 'deleteRef', 'mergeBranch',
      'enablePullRequestAutoMerge', 'updatePullRequestBranch', 'revertPullRequest', 'addPullRequestToMergeQueue']
      .map(field => `gh api graphql -f 'query=mutation { result: ${field}(input: {}) { clientMutationId } }'`),
    'gh api graphql --field=query=@query.gql',
    "gh api graphql -f 'query=mutation { ... on Mutation { mergePullRequest(input: {}) { clientMutationId } } }'",
    "gh api graphql -f 'query=mutation { ...Write } fragment Write on Mutation { createRef(input: {}) { clientMutationId } }'",
    'GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=alias.p GIT_CONFIG_VALUE_0=push git p',
    'env GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=Alias.p GIT_CONFIG_VALUE_0=push git p',
    'GIT_CONFIG_COUNT=1 env GIT_CONFIG_KEY_0=alias.p GIT_CONFIG_VALUE_0=push git p',
    `GIT_CONFIG_PARAMETERS="'alias.p'='push'" git p`,
    'export GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=alias.p GIT_CONFIG_VALUE_0=push; git p',
    `export GIT_CONFIG_PARAMETERS="'alias.p=push'"; git p`,
    ...['bash', 'sh', 'zsh'].map(shell => `GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=alias.p GIT_CONFIG_VALUE_0=push ${shell} -c 'git p'`),
    `export GIT_CONFIG_PARAMETERS="'alias.p'='push'"; zsh -lc 'sh -c "git p"'`,
    'git --config-env=alias.p=SOME_VAR p', 'git --config-env alias.p=SOME_VAR p',
    'npm --loglevel silent exec -- git push', 'npm --yes exec git push', 'npm --call "git push" exec', 'pnpm --dir repo exec git push', 'yarn --cwd repo dlx git push',
    'pnpm -w exec git push', 'npm -p exec git push', 'npm exec -p git push',
  ]) assert.equal(hit(command), 'repository-write', command);
  for (const command of [
    'git -c color.ui=always status', 'git lfs ls-files push', 'git subtree split --prefix push',
    'gh repo create owner/private --source .', 'gh api repos/owner/private', 'gh api -X GET repos/owner/private -F page=1',
        "gh api graphql -f 'query=query { viewer { login } }'",
    'gh api graphql -f query=@query.gql', 'gh api graphql --raw-field=query=@query.gql',
    'gh api -XPATCH repos/owner/private -F private=true',
    'gh api repos/owner/private/dispatches --input=event.json', 'gh api --method POST repos/owner/private/dispatches',
    'gh api -X POST repos/x/y/issues/1/comments -f body=hi', 'gh api --method PATCH repos/x/y/pulls/1 -f title=t',
    "gh api graphql -f 'query=mutation mergePullRequest { resolveReviewThread { clientMutationId } }'",
    "gh api graphql -f 'query=mutation { mergePullRequest: resolveReviewThread { clientMutationId } }'",
    "gh api graphql -f 'query=mutation { resolveReviewThread(input: {threadId: mergePullRequest}) { clientMutationId } }'",
    "gh api graphql -f 'query=mutation { resolveReviewThread { mergePullRequest } }'",
    'gh api -X GET repos/owner/private/git/refs/heads/main', 'gh api -X POST repos/owner/private/pulls/1/merge-extra',
    'gh api -X GET repos/owner/private/branches/feat/x/rename', 'gh api -X PUT repos/owner/private/pulls/5/update-branch-extra',
    'gh api -X GET https://api.github.com/repos/owner/private/pulls/5/merge',
    'gh api -X PUT https://api.github.com.example/repos/owner/private/pulls/5/merge',
    "gh api https://api.github.com/graphql -f 'query=mutation { updatePullRequestBranch: resolveReviewThread { clientMutationId } }'",
    'gh pr view 5',
    'gh issue comment 1 -b hi', 'gh pr edit 1 --title test',
    'GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=color.ui GIT_CONFIG_VALUE_0=always git status',
    'GIT_CONFIG_COUNT=0 GIT_CONFIG_KEY_0=alias.p GIT_CONFIG_VALUE_0=push git status',
    'GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=alias.p GIT_CONFIG_VALUE_0=push env -i git status',
    'GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=alias.p GIT_CONFIG_VALUE_0=push env -u GIT_CONFIG_COUNT git status',
    'GIT_CONFIG_COUNT=0 git log',
    `GIT_CONFIG_PARAMETERS="'color.ui'='always'" git status`,
    `GIT_CONFIG_PARAMETERS="'core.pager'='cat alias.p=push'" git status`,
    "export GIT_CONFIG_COUNT=0 GIT_CONFIG_KEY_0=alias.p; sh -c 'git log'",
    "export GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=color.ui GIT_CONFIG_VALUE_0=always; sh -c 'git status'",
    "sh -c 'export GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=alias.p GIT_CONFIG_VALUE_0=push'; git log",
    'git --config-env=color.ui=SOME_VAR status', 'git commit -m --config-env=alias.p=SOME_VAR',
    'npm --yes exec git status', 'pnpm --dir repo exec git status', 'yarn --cwd repo dlx prettier git push',
    'pnpm -w exec git status', 'npm -p exec git status', 'npm exec -p git status',
  ]) assert.equal(hit(command), undefined, command);
  for (const command of [
    'gh api -X POST repos/x/y/issues/1/comments -f body=hi', 'gh api --method PATCH repos/x/y/pulls/1 -f title=t',
    'gh api --method POST repos/x/y/dispatches', 'gh issue comment 1 -b hi', 'gh pr edit 1 --title test',
    'gh api graphql -f query=@query.gql',
    "gh api graphql -f 'query=mutation { resolveReviewThread { clientMutationId } }'",
  ]) assert.equal(matchGuard(guard, 'Bash', { command })?.id, 'github-write', command);
  assert.equal(hit('git push --force origin'), 'git-force-push');
  assert.equal(hit('git push origin && npm publish'), 'release');
  assert.equal(matchGuard(guard, 'Bash', { command: 'gh pr merge 2 -R owner/private' })?.id, 'github-write');
});

test('归属须同时确认 GitHub 登录、私有、个人所有且非 fork，短缓存会过期', async () => {
  let url = 'git@github.com:owner/private.git', clock = 10, reads = 0, offline = false, recurse = '';
  let metadata = { owner: { login: 'Owner', type: 'User' }, full_name: 'Owner/private', private: true, fork: false };
  const approve = repositoryApproval(async (program, args) => {
    if (program === 'git') {
      if (args[0] === 'symbolic-ref') return 'main';
      if (args[0] === 'config') return args[2] === 'remote.pushDefault' ? 'origin' : args[2] === 'push.recurseSubmodules' ? recurse : '';
      assert.deepEqual(args, ['remote', 'get-url', '--push', '--all', 'origin']);
      return url;
    }
    if (args[0] === 'pr') {
      assert.deepEqual(args, ['pr', 'view', '5', '--json', 'url', '--jq', '.url']);
      return 'https://github.com/owner/private/pull/5';
    }
    reads++;
    if (offline) throw new Error('offline');
    if (args.at(-1) === 'user') return '{"login":"owner"}';
    assert.equal(args.at(-1), 'repos/owner/private');
    return JSON.stringify(metadata);
  }, () => clock);
  const run = (command: string) => approve(command.split(' '), '/repo');
  assert.equal(await run('git push origin HEAD'), true);
  assert.equal(await run('git push'), true);
  assert.equal(await run('git -C repo push -u origin HEAD'), true);
  assert.equal(await run('gh pr merge 12 -R owner/private'), true);
  assert.equal(await run('gh api repos/owner/private/pulls/12/merge -X PUT'), true);
  assert.equal(reads, 10);
  recurse = 'on-demand';
  assert.equal(await run('git push origin'), false);
  assert.equal(reads, 10);
  recurse = '';
  assert.equal(await run('gh pr update-branch 5'), true);
  assert.equal(await run('gh pr update-branch 5 -R owner/private'), true);
  assert.equal(await run('gh api https://api.github.com/repos/owner/private/pulls/12/merge -X PUT'), true);
  for (const untrusted of ['http://gitlab.example/owner/private', '', 'git@github.com:owner/private.git\nhttps://gitlab.example/other/repo'])
    { url = untrusted; assert.equal(await run('git push origin'), false); }
  url = 'git@github.com:owner/private.git';
  for (const result of [
    { ...metadata, private: false }, { ...metadata, fork: true },
    { ...metadata, owner: { login: 'other', type: 'User' } },
    { ...metadata, owner: { login: 'owner', type: 'Organization' } },
    { ...metadata, full_name: 'owner/renamed' },
  ]) {
    clock += 16_000;
    metadata = result;
    assert.equal(await run('git push origin'), false);
    assert.equal(await run('gh pr merge 12 -R owner/private'), false);
    assert.equal(await run('gh pr update-branch 5 -R owner/private'), false);
    assert.equal(await run('gh pr update-branch 5'), false);
  }
  clock += 16_000;
  metadata = { owner: { login: 'Owner', type: 'User' }, full_name: 'Owner/private', private: true, fork: false };
  assert.equal(await run('git push origin'), true);
  offline = true;
  assert.equal(await run('git push origin'), false);
  assert.equal(await run('gh pr merge 12 -R owner/private'), false);
  assert.equal(await run('gh pr merge 12 -R owner/private -R outside/public'), false);
});

test('发布和仓库写入审批跟随界面语言', () => {
  const before = lang();
  try {
    for (const language of ['zh-Hans', 'en'] as const) {
      setLang(language);
      const { rules } = buildGuard({}, [], 1000);
      assert.equal(rules.find(rule => rule.id === 'release')?.label, say().approvalReleaseLabel);
      assert.equal(rules.find(rule => rule.id === 'release')?.why, say().approvalReleaseWhy);
      assert.equal(rules.find(rule => rule.id === 'repository-write')?.label, say().approvalRepositoryWriteLabel);
      assert.equal(rules.find(rule => rule.id === 'repository-write')?.why, say().approvalRepositoryWriteWhy);
    }
  } finally { setLang(before); }
});

test('归属核验拒绝直写 URL、身份不符和自定义 SSH 或远端接收命令', async t => {
  const overrides: Record<string, string> = {};
  const approve = repositoryApproval(async (program, args) => {
    if (program === 'git') return args[0] === 'config' ? overrides[args[2]] ?? '' : 'git@github.com:owner/private.git';
    return args.at(-1) === 'user' ? '{"login":"owner"}' : '{"owner":{"login":"owner","type":"User"},"full_name":"owner/private","private":true,"fork":false}';
  });
  const run = (remote = 'origin', login?: string) => approve(['git', 'push', remote, 'main'], '/repo', login);
  assert.equal(await run('https://github.com/owner/private'), false);
  assert.equal(await run('origin', 'another-user'), false);
  assert.equal(await run('origin', 'Owner'), true);
  assert.equal(await run(), true);
  for (const key of ['core.sshCommand', 'remote.origin.receivepack', 'remote.origin.vcs']) {
    overrides[key] = 'custom';
    assert.equal(await run(), false, key);
    delete overrides[key];
  }
  for (const key of ['GIT_SSH', 'GIT_SSH_COMMAND']) {
    const before = process.env[key];
    t.after(() => { if (before === undefined) delete process.env[key]; else process.env[key] = before; });
    process.env[key] = 'custom';
    assert.equal(await run(), false, key);
    delete process.env[key];
  }
  assert.equal(await run(), true);
  for (const command of [
    'gh repo create owner/private --push', 'gh api repos/owner/private/contents/file -X PUT',
    'gh api graphql -F query=@request.gql', 'git -c alias.publish=push publish',
  ]) assert.equal(await approve(command.split(' '), '/repo', 'owner'), false, command);
});

test('安装自定义发布规则后，私有脚本可继续经本地和 SSH 命中审批', () => {
  const local = buildGuard({}, [{ id: 'private-release', label: '私有发布', tool: '^Bash$',
    command: String.raw`^(?:example-release\.sh(?:\s|$)|ssh\b.*[\s/]example-release\.sh(?:\s|$))` }], 1000);
  for (const command of ['sh ./example-release.sh', "ssh host -p 22 -- 'sh ./ops/example-release.sh --prod'"]) {
    assert.equal(hit(command), undefined, command);
    assert.equal(matchGuard(local, 'Bash', { command })?.id, 'private-release', command);
  }
  assert.equal(matchGuard(local, 'Bash', { command: 'sh ./example-release-check.sh' }), undefined);
});
