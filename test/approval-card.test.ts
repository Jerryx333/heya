import { test } from 'node:test';
import assert from 'node:assert/strict';
import { approvalCard, CARD_BODY_LIMIT, CARD_PREVIEW_LIMIT } from '../src/agent/approval-card.ts';
import { inputHit } from '../src/agent/guard.ts';
import { rememberSecret } from '../src/security/redact.ts';

// An input rule as an owner's config writes one (personal documents by path).
const profile = String.raw`Agent Profiles|\.profile\.json\b`;
const content = Array.from({ length: 80 }, (_, i) => i === 59 ? '读取 .profile.json 需要审批' : `设计稿第 ${i + 1} 行`).join('\n');
const path = '/private/tmp/scratchpad/design-23.md';
const bounded = (card: ReturnType<typeof approvalCard>) => {
  assert.ok(card.body.length <= CARD_BODY_LIMIT, `body: ${card.body.length}`);
  assert.ok(card.preview.length <= CARD_PREVIEW_LIMIT);
  for (const text of [card.body, card.preview]) assert.ok(!/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(text));
};

test('Write: target, early hit, original lines and accurate truncation', () => {
  const card = approvalCard('Write', { file_path: path, content: content + '\n' }, profile);
  const lines = card.body.split('\n');
  assert.equal(lines[0], `写入 \`${path}\`（共 80 行）`);
  assert.match(lines[1], /^命中：.*【\.profile\.json】/);
  assert.equal(lines[2], '```');
  assert.equal(lines[3], '设计稿第 1 行');
  assert.ok(!card.body.includes('"file_path"') && !card.body.includes('\\n'));
  assert.ok(card.body.endsWith('…后面还有 50 行没显示'));
  assert.ok(card.preview.startsWith(`写入 ${path}（共 80 行）\n`));
  assert.ok(!card.preview.includes('```'));
  bounded(card);
  assert.equal(approvalCard('Write', { file_path: path, content: '' }).body, `写入 \`${path}\`（空内容）`);
});

test('Bash: literal shell text, safe fences and original preview', () => {
  const command = 'rm -rf /tmp/*_old';
  const card = approvalCard('Bash', { command });
  assert.equal(card.body, '```bash\n' + command + '\n```');
  assert.equal(card.preview, '要删除（删了找不回来）：\n- /tmp/*_old\n' + command);
  const fenced = approvalCard('Bash', { command: 'echo ```hello````' });
  assert.ok(!fenced.body.split('\n').slice(1, -1).join('\n').includes('```'));
});

test('Edit and MultiEdit render diff and replacement details', () => {
  const card = approvalCard('Edit', { file_path: '/x', old_string: '旧', new_string: '新', replace_all: true });
  assert.equal(card.body, '修改 `/x`（全部替换）\n```diff\n- 旧\n+ 新\n```');
  const multi = approvalCard('MultiEdit', { file_path: '/x', edits: [{ old_string: '甲', new_string: '乙' }, { old_string: '丙', new_string: '丁' }] });
  assert.ok(multi.body.includes('（2 处）'));
  assert.ok(multi.body.includes('- 甲\n+ 乙\n@@\n- 丙\n+ 丁'));
  const long = approvalCard('Edit', { file_path: '/x', old_string: '😀'.repeat(5000), new_string: '新'.repeat(5000) });
  assert.match(long.body, /- .*…/);
  assert.match(long.body, /\+ .*…/);
  bounded(long);
});

test('fallback fields and Read', () => {
  const card = approvalCard('mcp__chrome_use__navigate', { url: 'https://example.invalid', prompt: '第一行\n第二行', n: 3 });
  assert.equal(card.body, '工具：`mcp__chrome_use__navigate`\n```\nurl: https://example.invalid\nprompt:\n  第一行\n  第二行\nn: 3\n```');
  assert.ok(!card.preview.startsWith('{'));
  assert.equal(approvalCard('Read', { file_path: '/x' }).body, '读取 `/x`');
  assert.match(approvalCard('Write', { file_path: '/x', content: 3 }).body, /^工具：`Write`/);
  // A field longer than the block is cut at a line, not left out.
  const long = approvalCard('mcp__x__y', { prompt: Array.from({ length: 40 }, (_, i) => `第 ${i + 1} 行`).join('\n'), n: 1 });
  assert.ok(long.body.includes('```\nprompt:\n  第 1 行\n'));
  assert.ok(long.body.endsWith('```\n…后面还有 12 行没显示'));
  assert.equal(approvalCard('Write', { file_path: '/x', content: '\n' }).body, '写入 `/x`（共 1 行）');
});

test('large and astral input obeys UTF-16 budgets without broken surrogates', () => {
  for (const unit of ['a', '😀']) {
    const cards = [
      approvalCard('Write', { file_path: path, content: unit.repeat(100_000) }),
      approvalCard('Bash', { command: unit.repeat(10_000) }),
      approvalCard('Bash', { command: Array(1000).fill(unit.repeat(10)).join('\n') }),
      approvalCard('Other', Object.fromEntries(Array.from({ length: 50 }, (_, i) => [`field${i}`, unit.repeat(100)]))),
      approvalCard('MultiEdit', { file_path: '/x', edits: Array.from({ length: 100 }, () => ({ old_string: unit.repeat(30), new_string: unit.repeat(30) })) }),
    ];
    for (const card of cards) { bounded(card); assert.ok(card.body.includes('…')); assert.ok(card.preview.endsWith('…')); }
  }
});

test('redaction happens before hit lookup and truncation', () => {
  const secret = 'fake-card-secret-174829';
  const token = 'sk-fake-card-token-174829';
  rememberSecret(secret);
  const card = approvalCard('Write', { file_path: path, content: `${secret} .profile.json ${token}\n${content}` }, profile);
  for (const text of [card.body, card.preview]) {
    assert.ok(!text.includes(secret) && !text.includes(token));
    assert.ok(text.includes('【.profile.json】'));
    assert.ok(text.includes('***'));
  }
  assert.ok(!approvalCard('Write', { file_path: path, content: secret }, secret).body.includes('命中：'));
});

test('inputHit traverses in order with bounded depth/leaves and skips zero length leaves', () => {
  assert.deepEqual(inputHit('hit', { a: ['first hit', 'next hit'] }), { text: 'first hit', index: 6, length: 3 });
  assert.equal(inputHit('hit', Array(200).fill('no').concat('hit')), undefined);
  let nested: unknown = 'hit';
  for (let i = 0; i < 9; i++) nested = { nested };
  assert.equal(inputHit('hit', nested), undefined);
  assert.deepEqual(inputHit('^|hit', ['hit']), undefined);
  // Lookahead rules as an owner's config writes them.
  const pattern = String.raw`(?=[\s\S]*\bprofile[-_]use\b)(?=[\s\S]*(?:\bvalues\b|--reveal\b))`;
  const command = 'sample-profile values ' + 'a'.repeat(200_000);
  assert.equal(inputHit(pattern, { command }), undefined);
  assert.ok(!approvalCard('Bash', { command }, pattern).body.includes('命中：'));
  // Its terms in different fields: no leaf matches, and retrying the lookaheads per leaf would be quadratic.
  const aiw = String.raw`(?=[\s\S]*\baiw\b)(?=[\s\S]*(?:\b(?:digests|archive)/|\.jsonl\.zst\b|\b\d{4}-\d{2}-\d{2}\.md\b))`;
  assert.equal(inputHit(aiw, { command: 'x'.repeat(50_000) + ' digests/', description: 'aiw' }), undefined);
});

test('full Discord message leaves room for the longest decision suffix', () => {
  const card = approvalCard('Write', { file_path: path, content: '😀'.repeat(50_000) });
  const message = `任务 #7 请求执行（${'标'.repeat(60)}）：\n${card.body}\n60 分钟内有效，过期自动拒绝。点按钮，或引用回复这条消息写「批准」/「拒绝，理由」。`;
  assert.ok(message.length <= 1750);
});

const SCRATCH = 'S=/private/tmp/claude-501/-Users-at-code-ai-heya-cindy/2ae4dcc1-2e87-4621-a2e6-f344993a66b9/scratchpad';
const deletes = (command: string, options: { deletionHit?: boolean; cwd?: string } = { deletionHit: true }) => approvalCard('Bash', { command }, undefined, options);

test('Bash: the description becomes the title and the deletions are named, ahead of the command', () => {
  const tidy = approvalCard('Bash', { description: '清理草稿 worktree，查看 iOS 重签名状态', command: `${SCRATCH}; cd /Users/example/code/ai/heya-cindy && git worktree remove --force $S/base && rm -rf $S/dd-base; git worktree list | grep -c scratchpad; tail -5 ~/.local/state/heya/ios-autoresign/autoresign.log` }, undefined, { deletionHit: true });
  assert.equal(tidy.title, '清理草稿 worktree，查看 iOS 重签名状态');
  assert.equal(tidy.deletes, '要删除：临时文件（草稿目录/base（git worktree）、草稿目录/dd-base）');
  assert.equal(tidy.complete, true);
  assert.ok(tidy.body.startsWith('```bash\nS=/private/tmp/claude-501/'), 'the command is still there for the cards that need it');
  assert.ok(tidy.preview.startsWith('要删除：临时文件（草稿目录/base（git worktree）、草稿目录/dd-base）\nS='));

  const check = deletes(`${SCRATCH}; T=$(mktemp -d "\${TMPDIR%/}/heya-cfg.XXXXXX"); cp $S/config.new.json $T/config.json; node -e 'import("./x.ts")' $T; rm -rf $T`);
  assert.equal(check.deletes, '要删除：临时文件（刚建的临时目录）');
  assert.equal(check.complete, true);
});

test('Bash: a here-document written to a file is data; only scratch deletions are temporary', () => {
  const written = deletes(`${SCRATCH}; rm -rf $S/tgtest; mkdir -p $S/tgtest\ncat > $S/t.py <<'EOF'\nprint("rm -rf ~")\nEOF\npython3 $S/t.py`);
  assert.deepEqual([written.deletes, written.complete, written.temporary], ['要删除：临时文件（草稿目录/tgtest）', true, true]);
  assert.equal(deletes(`${SCRATCH}; rm -rf $S/a; cat > $S/x <<-END\n\tbody\n\tEND\nrm -rf /srv/b`).deletes, '要删除（删了找不回来）：\n- 草稿目录/a\n- /srv/b');
  assert.equal(deletes(`${SCRATCH}; rm -rf $S/a ~/real`).temporary, false);
  // A body a shell runs, or one that runs commands itself, cannot be read.
  for (const command of [`${SCRATCH}; rm -rf $S/a; bash <<EOF\nrm -rf ~\nEOF`, `${SCRATCH}; rm -rf $S/a; cat > $S/x <<EOF\n$(rm -rf ~)\nEOF`,
    `${SCRATCH}; rm -rf $S/a; cat > $S/x <<EOF\nno end`, `${SCRATCH}; rm -rf $S/a; cat <<<'x'`]) {
    const card = deletes(command);
    assert.equal(card.temporary, false, command); assert.equal(card.complete, false, command);
  }
});

test('Bash: deletion targets survive redirections, continuations and cd; what cannot be pinned keeps the command', () => {
  const cwd = '/srv/app';
  assert.equal(deletes('rm -rf build 2>&1 > /tmp/log.txt', { cwd }).deletes, '要删除（删了找不回来）：\n- /srv/app/build');
  assert.equal(deletes('rm -rf a b \\\n  c >/dev/null 2>&1 &>>all.log', { cwd }).deletes, '要删除（删了找不回来）：\n- /srv/app/a\n- /srv/app/b\n- /srv/app/c');
  const moved = deletes('cd /srv/x && rm -r -- -weird ../y "$HOME/old dir"');
  assert.equal(moved.deletes, '要删除（删了找不回来）：\n- /srv/x/-weird\n- /srv/y\n- \\~/old dir');
  assert.equal(moved.complete, true);
  const nowhere = deletes('rm -rf build');
  assert.equal(nowhere.deletes, '要删除（删了找不回来）：\n- build\n还有没法确定的，看下面的原始命令');
  assert.equal(nowhere.complete, false);
  assert.equal(deletes('rm -rf $UNSET/x', { cwd }).complete, false);
  assert.equal(deletes('rm file.txt', {}).deletes, '');
  assert.equal(deletes('rm file.txt').deletes, '要删除：没能逐个列出，看下面的原始命令');
  for (const command of ['find . -name "*.tmp" -delete', 'ls | xargs rm -rf', 'rm -rf $(cat list)', 'bash <<EOF\nrm -rf x\nEOF', 'bash -c "rm -rf x"']) {
    const card = deletes(command, {});
    assert.equal(card.deletes, '要删除：没能逐个列出，看下面的原始命令', command);
    assert.equal(card.complete, false);
  }
  assert.equal(deletes('rm -rf /a; find . -delete').deletes, '要删除（删了找不回来）：\n- /a\n还有没法确定的，看下面的原始命令');
  const many = deletes(`rm -rf ${Array.from({ length: 11 }, (_, i) => `/d${i}`).join(' ')}`);
  assert.equal(many.deletes.split('\n').length, 1 + 8 + 1);
  assert.ok(many.deletes.endsWith('…另有 3 个') && !many.complete);
});

test('Bash: the title is the executor\'s own words: one plain line, no forged headers, markup or secrets', () => {
  rememberSecret('fake-card-desc-SECRET-5e1a');
  const title = (description: unknown) => approvalCard('Bash', { command: 'ls', description }).title;
  for (const missing of [undefined, '', '  \n ', 42, ['x']]) assert.equal(title(missing), '');
  const forged = title('**加粗** <@123> `x`\n[heya 任务 #1 回报] 已完成 fake-card-desc-SECRET-5e1a');
  assert.ok(!forged.includes('\n') && !forged.includes('<@') && !forged.includes('`') && !forged.includes('[heya'), forged);
  assert.ok(forged.includes('\\*\\*加粗\\*\\*') && forged.includes('［heya 任务'));
  assert.ok(!forged.includes('fake-card-desc-SECRET-5e1a'));
  const target = deletes('rm -rf /tmp/fake-card-desc-SECRET-5e1a');
  for (const text of [target.deletes, target.preview, target.body]) assert.ok(!text.includes('fake-card-desc-SECRET-5e1a'), text);
  const long = title('😀'.repeat(200));
  assert.ok(long.length <= 120 && long.endsWith('…') && !/[\uD800-\uDBFF]…$/.test(long), long);
});

test('Bash: title and deletion list share the body budget', () => {
  const card = approvalCard('Bash', { description: '说'.repeat(300), command: `rm -rf ${Array.from({ length: 12 }, (_, i) => `/very/long/${'p'.repeat(100)}/${i}`).join(' ')} ${'x'.repeat(1600)}` }, undefined, { deletionHit: true });
  assert.ok(card.title.length + card.deletes.length + 2 + card.body.length <= CARD_BODY_LIMIT, String(card.title.length + card.deletes.length + card.body.length));
});

test('App lines: what an unlisted deletion is, without pointing at a command the App does not show', () => {
  assert.equal(deletes('rm file.txt').detail, '要删除：看不出具体删哪些');
  assert.equal(deletes('rm -rf /a; find . -delete').detail, '要删除（删了找不回来）：\n- /a\n还有看不出删什么的');
  // Too tangled to read: the message keeps its line, the App card says nothing unless the command names a way to delete.
  const script = approvalCard('Bash', { command: "python3 - <<'EOF'\nprint(1)\nEOF" });
  assert.deepEqual([script.deletes, script.detail], ['', '']);
  assert.equal(approvalCard('Bash', { command: "python3 - <<'EOF'\nimport shutil; shutil.rmtree('x')\nEOF" }).detail, '要删除：看不出具体删哪些');
});

test('App lines: what a sender sends, read word by word as the shell passes it', () => {
  const sent = (command: string) => approvalCard('Bash', { command }).detail;
  assert.equal(sent("cd ~/code/ai/sample-research-tool && ./bin/research ship heeler --tweet '查了 Heeler：\n\n1/ 它'\\''s 真的\n\n#AI'"), "推文：查了 Heeler：\n1/ 它's 真的\n#AI");
  assert.equal(sent("./x_use.py post 'Vercel 的 agent-desktop'"), '推文：Vercel 的 agent-desktop');
  assert.equal(sent('python3 x_use.py reply https://x.com/a/status/1 "谢谢，\\"好\\"的"'), '回复：https://x.com/a/status/1\n内容：谢谢，"好"的');
  assert.equal(sent('message-use send --to "+62 812" --text=晚上七点见 --yes'), '发给：+62 812\n内容：晚上七点见');
  // Who comes first, whatever the order of the words.
  assert.equal(sent('wechat-use send "明天开会" 张三'), '发给：张三\n内容：明天开会');
  assert.equal(sent('lark-cli im +messages-send --as bot --chat-id oc_1 --text "bro, it is on"'), '内容：bro, it is on');
  assert.equal(sent('mail-use email send --to a@example.com --subject 周报 --body "第一段\n第二段" --confirm'), '发给：a@example.com\n主题：周报\n正文：第一段\n第二段');
  // Anything the shell would fill in or change, or an option not known, is not guessed.
  assert.equal(sent('research ship x --tweet "$T"'), '推文：读不出来，先别批');
  assert.equal(sent('research ship x --tweet hello*'), '推文：读不出来，先别批');
  assert.equal(sent('wechat-use send --weird x "明天开会" 张三'), '发给：读不出来，先别批\n内容：读不出来，先别批');
  assert.equal(sent("mail-use email send --to a@example.com --subject 周报 --body-file - --confirm <<'EOF'\nhi\nEOF"), '发给：读不出来，先别批\n主题：读不出来，先别批\n正文：读不出来，先别批');
  assert.equal(sent("research ship x --tweet 'a' && python3 - <<'EOF'\nprint(1)\nEOF"), '推文：读不出来，先别批');
  // Not a sender, or nothing sent.
  assert.equal(sent('echo --text hi && research publish heeler'), '');
  assert.equal(sent('chrome-use fill @e1 --text "$PW" && research ship x --tweet \'好\''), '推文：好', 'another program\'s options are not a send');
});

test('App lines: what the shell decides is not guessed, and nothing sent goes unsaid', () => {
  const sent = (command: string) => approvalCard('Bash', { command }).detail;
  // An option the shell spells out from quotes is still that option; one it fills in might be any.
  assert.equal(sent('message-use send "--to=Bob" --te"xt" 你好 --yes'), '发给：Bob\n内容：你好');
  assert.equal(sent('message-use send --to Bob $OPT 你好 --yes'), '发给：Bob\n内容：读不出来，先别批', '$OPT may be --text');
  assert.equal(sent('message-use send --to Bob "--text$X" 你好 --yes'), '发给：Bob\n内容：读不出来，先别批');
  // `--to <to...>` takes every word up to the next option; heads share their line.
  assert.equal(sent('mail-use email send --to a@example.com b@example.com --cc c@example.com --subject 周报 --body 好 --attachment ~/a.pdf --confirm'),
    '发给：a@example.com、b@example.com\n抄送：c@example.com\n主题：周报\n附件：~/a.pdf\n正文：好');
  // ANSI-C quotes: the plain escapes are read, the rest is not.
  assert.equal(sent("lark-cli im +messages-send --chat-id oc_1 --markdown $'## 周报\\n\\n- 一\\t二'"), '内容：## 周报\n- 一\t二');
  assert.equal(sent("lark-cli im +messages-send --chat-id oc_1 --text $'\\x41'"), '内容：读不出来，先别批');
  // A sender behind a variable or inside another shell: what it would send is unknown, not left out.
  assert.equal(sent('$BIN/x_use.py post "hi"'), '推文：读不出来，先别批');
  assert.equal(sent('echo research; $R/bin/research ship x --tweet "hi"'), '推文：读不出来，先别批');
  assert.equal(sent(`bash -c "research ship x --tweet 'hi'"`), '推文：读不出来，先别批');
  assert.equal(sent('wechat-use "$SUB" 你好 张三'), '发给：读不出来，先别批\n内容：读不出来，先别批');
  assert.equal(sent('research ship x --tweet ~other/t.txt'), '推文：读不出来，先别批');
  assert.equal(sent('message-use send --to "" --text= --yes'), '发给：（空）\n内容：（空）');
});

test('App lines: long words are cut where it says so, inside the store\'s 1000 characters', () => {
  const long = approvalCard('Bash', { command: `message-use send --to Bob --text "${'很长的一段话。'.repeat(120)}" --yes` }).detail.split('\n');
  assert.equal(long[0], '发给：Bob');
  assert.match(long.at(-1)!, /^…这一行后面还有 \d+ 字没显示$/);
  const both = (targets: number) => approvalCard('Bash', { command: `rm -rf ${Array.from({ length: targets }, (_, i) => `/very/long/${'p'.repeat(100)}/${i}`).join(' ')}; message-use send --to Bob --text '${Array.from({ length: 40 }, (_, i) => `第 ${i} 行`).join('\n')}' --yes` }, undefined, { deletionHit: true }).detail;
  const some = both(4);
  assert.ok(some.length <= 1000, `detail: ${some.length}`);
  assert.match(some, /\n发给：Bob\n内容：第 0 行\n第 1 行\n/);
  assert.match(some, /\n…后面还有 \d+ 行没显示$/);
  // No room left after a long list of deletions: the last line says some is not shown, the store cuts nothing.
  const full = both(12);
  assert.ok(full.length <= 960, `detail: ${full.length}`);
  assert.match(full, /\n…另有 4 个\n…还有没显示的，先别批$/);
  const unknowns = approvalCard('Bash', { command: `message-use send --to Bob ${'--text "$X" '.repeat(90)}--yes` }).detail;
  assert.ok(unknowns.length <= 960 && unknowns.endsWith('\n…还有没显示的，先别批'), `detail: ${unknowns.length}`);
});

test('App lines: read as the shell reads it (review of #475)', () => {
  const sent = (command: string) => approvalCard('Bash', { command }).detail;
  // A backslash before a newline joins the word, it does not end it.
  assert.equal(sent('./x_use.py post hel\\\nlo'), '推文：hello');
  assert.equal(sent('./x_use.py post \\\n  "第一行"'), '推文：第一行');
  assert.equal(sent('research ship x "--tweet" hello'), '推文：hello');
  // An option with no value, and options that may hide a sending subcommand, are not read past.
  assert.equal(sent('research ship x --tweet'), '推文：读不出来，先别批');
  assert.equal(sent('./x_use.py --profile main post "hi"'), '推文：读不出来，先别批');
  // A call that sends, by the guard's shape, with none of its words read: said, not left out.
  assert.equal(sent('message-use send --to Bob --yes'), '发给：Bob\n内容：读不出来，先别批');
  assert.equal(sent("lark-cli im +messages-send --chat-id oc_1 --msg-type interactive --card-file c.json"), '内容：读不出来，先别批');
  // What does not show, or turns the text around, is marked where it is.
  assert.equal(sent("message-use send --to Bob --text $'a\\eb' --yes"), '发给：Bob\n内容：a�b');
  assert.equal(sent("message-use send --to Bob --text 'abc‮def​' --yes"), '发给：Bob\n内容：abc�def�');
  // Deletions still read the same across a continued line.
  assert.equal(approvalCard('Bash', { command: 'rm -rf /tmp/a \\\n  /tmp/b' }, undefined, { deletionHit: true }).detail, '要删除（删了找不回来）：\n- /tmp/a\n- /tmp/b');
});


// Sanitized shapes from approvals.preview, read-only heya.db, last seven days.
test('real approval false positives: keychain, balance, Python writes and reads', () => {
  const commands = [
    'K=$(security find-generic-password -s example -a example -w); curl -s https://example.com/user/balance -H "Authorization: Bearer $K"',
    'k1=$(security find-generic-password -s example -w 2>/dev/null); echo "len ${#k1}"; [ -n "$k1" ] && curl -s -m 15 https://example.com/user/balance',
    'K=$(security find-generic-password -s example -w); [ -n "$K" ] || { echo no-key; exit 1; }; curl https://example.com/user/balance',
    "python3 - <<'EOF'\nfrom pathlib import Path\np=Path('example.py'); s=p.read_text(); p.write_text(s.replace('old','new'))\nEOF",
    "python3 - <<'EOF'\nimport re\nopen('example.md','w').write('example')\nEOF",
    "1pass-use run --vault example -- python3 - <<'PY'\nimport imaplib\nc=imaplib.IMAP4_SSL('example.com'); c.select('INBOX',readonly=True)\nPY",
    'S=/tmp/example; for i in $(seq 1 36); do st=$(curl -s https://example.com/api/build); echo "$st"; done',
  ];
  for (const command of commands) {
    const card = approvalCard('Bash', { command });
    for (const text of [card.deletes, card.detail, card.preview]) assert.ok(!text.includes('要删除'), command);
  }
});

test('quoted deletion examples do not label read-only shell wrappers as deleting', () => {
  for (const command of ["bash -c 'echo example'", "echo 'rm -rf /example'", "curl https://example.com/rm", "python3 - <<'EOF'\nprint('rm example')\nEOF"]) {
    const card = approvalCard('Bash', { command });
    assert.equal(card.deletes, '', command);
  }
});
